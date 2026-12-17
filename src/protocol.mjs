// Tolerant parsing of the plain-text tool protocol used with small models.
// The canonical form is:
//   <tool_call>{"name":"Read","arguments":{"file_path":"notes.txt"}}</tool_call>
// We also accept the common `tool`/`args` variants and arrays emitted by some checkpoints.

function escapeControlCharsInStrings(input) {
  let out = '';
  let inString = false;
  let quote = '';
  let escaped = false;
  for (const ch of input) {
    if (!inString) {
      if (ch === '"' || ch === "'") {
        inString = true;
        quote = ch;
      }
      out += ch;
      continue;
    }
    if (escaped) {
      out += ch;
      escaped = false;
      continue;
    }
    if (ch === '\\') {
      out += ch;
      escaped = true;
      continue;
    }
    if (ch === quote) {
      inString = false;
      out += ch;
      continue;
    }
    if (ch === '\n') out += '\\n';
    else if (ch === '\r') out += '\\r';
    else if (ch === '\t') out += '\\t';
    else if (ch.codePointAt(0) < 0x20) out += `\\u${ch.codePointAt(0).toString(16).padStart(4, '0')}`;
    else out += ch;
  }
  return out;
}

function singleToDoubleQuotes(input) {
  // Small, string-aware conversion of JSON-ish single-quoted literals.
  let out = '';
  let i = 0;
  while (i < input.length) {
    const ch = input[i];
    if (ch !== "'") {
      out += ch;
      i += 1;
      continue;
    }
    out += '"';
    i += 1;
    let closed = false;
    while (i < input.length) {
      const c = input[i];
      if (c === '\\') {
        const n = input[i + 1];
        if (n === "'") out += "'";
        else if (n === '"') out += '\\"';
        else out += `\\${n ?? ''}`;
        i += 2;
        continue;
      }
      if (c === '"') {
        out += '\\"';
        i += 1;
        continue;
      }
      if (c === "'") {
        out += '"';
        i += 1;
        closed = true;
        break;
      }
      out += c;
      i += 1;
    }
    if (!closed) return null;
  }
  return out;
}

export function parseJsonish(input) {
  if (typeof input !== 'string') return { ok: true, value: input };
  let s = input.trim();
  if (!s) return { ok: false, error: 'JSON 为空' };
  s = s.replace(/^```(?:json)?\s*/i, '').replace(/\s*```$/i, '').trim();
  const attempts = [];
  attempts.push(s);
  const cleaned = escapeControlCharsInStrings(s)
    .replace(/,\s*([}\]])/g, '$1')
    .replace(/[“”]/g, '"');
  attempts.push(cleaned);
  const single = singleToDoubleQuotes(cleaned);
  if (single) attempts.push(single.replace(/,\s*([}\]])/g, '$1'));
  let lastError = '无法解析 JSON';
  for (const candidate of attempts) {
    try {
      return { ok: true, value: JSON.parse(candidate) };
    } catch (error) {
      lastError = error.message;
    }
  }
  return { ok: false, error: lastError };
}

// Extract the first balanced {...} or [...] value starting at/after `start`.
export function extractJsonValue(text, start = 0) {
  for (let i = start; i < text.length; i++) {
    const first = text[i];
    if (first !== '{' && first !== '[') continue;
    const stack = [];
    let inString = false;
    let quote = '';
    let escaped = false;
    for (let j = i; j < text.length; j++) {
      const ch = text[j];
      if (inString) {
        if (escaped) escaped = false;
        else if (ch === '\\') escaped = true;
        else if (ch === quote) inString = false;
        continue;
      }
      if (ch === '"' || ch === "'") {
        inString = true;
        quote = ch;
        continue;
      }
      if (ch === '{' || ch === '[') stack.push(ch);
      else if (ch === '}' || ch === ']') {
        const open = stack.pop();
        if ((ch === '}' && open !== '{') || (ch === ']' && open !== '[')) break;
        if (stack.length === 0) return text.slice(i, j + 1);
      }
    }
  }
  return null;
}

function callFromObject(obj) {
  if (Array.isArray(obj)) return obj.flatMap(callFromObject);
  if (!obj || typeof obj !== 'object') return [];
  const fn = obj.function && typeof obj.function === 'object' ? obj.function : null;
  const name = obj.name ?? obj.tool ?? obj.tool_name ?? fn?.name;
  let args = obj.arguments ?? obj.args ?? obj.input ?? obj.parameters ?? fn?.arguments ?? fn?.parameters ?? {};
  if (typeof args === 'string') {
    const parsed = parseJsonish(args);
    args = parsed.ok ? parsed.value : args;
  }
  if (args === null || args === undefined) args = {};
  if (typeof name !== 'string' || !name.trim()) return [];
  return [{ name: name.trim(), rawArguments: args }];
}

function parseCallBlock(inner) {
  const s = inner.trim().replace(/^```(?:json)?\s*/i, '').replace(/\s*```$/i, '').trim();
  if (!s) return { calls: [], errors: ['工具调用为空'] };
  let parsed = parseJsonish(s);
  if (!parsed.ok) {
    const json = extractJsonValue(s);
    if (json) parsed = parseJsonish(json);
  }
  if (!parsed.ok) return { calls: [], errors: [`工具调用不是合法 JSON：${parsed.error}`] };
  const calls = callFromObject(parsed.value);
  if (calls.length === 0) return { calls: [], errors: ['工具调用缺少 name/tool 字段'] };
  return { calls, errors: [] };
}

/**
 * @returns {{text:string, calls:Array<{name:string, rawArguments:any}>, blocks:number, malformed:boolean, errors:string[]}}
 */
export function parseModelOutput(raw) {
  const source = String(raw ?? '');
  const calls = [];
  const errors = [];
  let text = source;
  let blocks = 0;
  let malformed = false;

  const tagPattern = /<(tool_call|tool_use)>\s*([\s\S]*?)\s*<\/\1>/gi;
  const matches = [...source.matchAll(tagPattern)];
  if (matches.length > 0) {
    for (const match of matches) {
      blocks += 1;
      const parsedBlock = parseCallBlock(match[2]);
      calls.push(...parsedBlock.calls);
      errors.push(...parsedBlock.errors);
    }
    text = source.replace(tagPattern, '').trim();
    if (calls.length === 0 && errors.length > 0) malformed = true;
  } else {
    const open = source.match(/<(tool_call|tool_use)>\s*([\s\S]*)$/i);
    if (open) {
      blocks += 1;
      const json = extractJsonValue(open[2]);
      if (json) {
        const parsedBlock = parseCallBlock(json);
        calls.push(...parsedBlock.calls);
        errors.push(...parsedBlock.errors);
      } else {
        errors.push('工具调用缺少结束标签，且没有可解析的 JSON');
      }
      text = source.slice(0, open.index).trim();
      malformed = calls.length === 0;
    }
  }

  return { text: text.trim(), calls, blocks, malformed, errors };
}

export function stripToolMarkup(text) {
  return String(text ?? '').replace(/<(tool_call|tool_use)>[\s\S]*?<\/\1>/gi, '').trim();
}
