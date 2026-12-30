import http from 'node:http';
import https from 'node:https';

export class LMStudioError extends Error {
  constructor(message, { status = null, code = 'lm_error', details = null } = {}) {
    super(message);
    this.name = 'LMStudioError';
    this.status = status;
    this.code = code;
    this.details = details;
  }
}

export function normalizeBaseUrl(raw) {
  let url;
  try {
    url = new URL(String(raw ?? '').trim());
  } catch {
    throw new LMStudioError('LM Studio 地址格式不正确，例如 http://127.0.0.1:1234。', { code: 'invalid_base_url' });
  }
  if (!['http:', 'https:'].includes(url.protocol)) throw new LMStudioError('LM Studio 地址只支持 http:// 或 https://。', { code: 'invalid_base_url' });
  if (url.username || url.password) throw new LMStudioError('LM Studio 地址中不要包含用户名或密码。', { code: 'invalid_base_url' });
  if (url.search || url.hash) throw new LMStudioError('LM Studio 地址不要包含查询参数或 # 片段。', { code: 'invalid_base_url' });
  const pathname = url.pathname.replace(/\/+$/, '');
  if (pathname && pathname !== '') {
    // A path prefix is allowed (e.g. a reverse proxy), but trim trailing slash.
  }
  return `${url.origin}${pathname}`;
}

function authHeaders(extra = {}) {
  const token = process.env.LMSTUDIO_API_KEY || process.env.LM_API_TOKEN;
  return token ? { ...extra, authorization: `Bearer ${token}` } : extra;
}

function errorMessageFromBody(body, status) {
  if (body && typeof body === 'object') {
    const e = body.error;
    if (typeof e === 'string') return e;
    if (e && typeof e === 'object') return e.message || e.type || JSON.stringify(e);
    if (typeof body.message === 'string') return body.message;
  }
  if (typeof body === 'string' && body.trim()) return body.trim().slice(0, 500);
  return `HTTP ${status}`;
}

function postJson(url, body, { headers, signal }) {
  const target = new URL(url);
  const transport = target.protocol === 'https:' ? https : http;
  return new Promise((resolve, reject) => {
    const request = transport.request(target, {
      method: 'POST',
      headers: { ...headers, 'content-length': Buffer.byteLength(body) },
      signal,
    }, (response) => {
      const chunks = [];
      response.on('data', (chunk) => chunks.push(chunk));
      response.once('end', () => {
        resolve({
          ok: response.statusCode >= 200 && response.statusCode < 300,
          status: response.statusCode ?? 0,
          text: Buffer.concat(chunks).toString('utf8'),
        });
      });
      response.once('aborted', () => reject(new Error('LM Studio closed the response before it was complete.')));
      response.once('error', reject);
      response.once('close', () => {
        if (!response.complete) reject(new Error('LM Studio closed the response before it was complete.'));
      });
    });
    request.once('error', reject);
    request.end(body);
  });
}

export async function listModels(baseUrl, { timeoutMs = 5000 } = {}) {
  const base = normalizeBaseUrl(baseUrl);
  let res;
  let text;
  try {
    res = await fetch(`${base}/api/v1/models`, {
      headers: authHeaders({ accept: 'application/json' }),
      signal: AbortSignal.timeout(timeoutMs),
    });
    text = await res.text();
  } catch (error) {
    if (error?.name === 'TimeoutError' || error?.name === 'AbortError') {
      throw new LMStudioError('连接 LM Studio 超时。请确认本地服务器正在运行。', { code: 'unreachable' });
    }
    throw new LMStudioError(`无法连接 LM Studio（${base}）。请确认 LM Studio 的 Developer → Local Server 已启动。`, { code: 'unreachable', details: error?.cause?.code || error?.message });
  }
  if (!res.ok) {
    let body = text;
    try { body = JSON.parse(text); } catch {}
    throw new LMStudioError(`LM Studio 返回错误：${errorMessageFromBody(body, res.status)}`, { status: res.status, code: 'models_failed' });
  }
  let data;
  try { data = JSON.parse(text); } catch {
    throw new LMStudioError('LM Studio 的模型列表不是有效 JSON。', { code: 'models_failed' });
  }
  const rawModels = Array.isArray(data.models) ? data.models : Array.isArray(data.data) ? data.data : [];
  const models = rawModels
    .filter((m) => !m.type || m.type === 'llm')
    .map((m) => {
      const instances = Array.isArray(m.loaded_instances) ? m.loaded_instances : [];
      const instance = instances[0] || null;
      const key = m.key ?? m.id ?? m.name ?? '';
      return {
        key,
        displayName: m.display_name ?? m.name ?? key,
        publisher: m.publisher ?? '',
        loaded: instances.length > 0,
        loadedInstanceId: instance?.id ?? null,
        contextLength: instance?.config?.context_length ?? m.max_context_length ?? null,
        maxContext: m.max_context_length ?? instance?.config?.context_length ?? null,
        architecture: m.architecture ?? null,
        params: m.params_string ?? null,
      };
    })
    .filter((m) => m.key);
  return models;
}

const REASONING_FIELDS = ['reasoning_content', 'reasoning', 'thinking', 'analysis', 'reasoning_details', 'reasoning_summary'];

function textFromValue(value, depth = 0) {
  if (typeof value === 'string') return value;
  if (value === null || value === undefined || depth > 4) return '';
  if (Array.isArray(value)) {
    return value.map((item) => textFromValue(item, depth + 1)).filter(Boolean).join('');
  }
  if (typeof value === 'object') {
    for (const key of ['text', 'content', 'reasoning_content', 'reasoning', 'thinking', 'thought', 'summary', 'value']) {
      const candidate = value[key];
      if (typeof candidate === 'string' && candidate) return candidate;
    }
  }
  return '';
}

function uniqueTextParts(parts) {
  const out = [];
  const seen = new Set();
  for (const raw of parts) {
    const text = String(raw ?? '').trim();
    if (!text) continue;
    const key = text.replace(/\s+/g, ' ');
    if (seen.has(key)) continue;
    seen.add(key);
    out.push(text);
  }
  return out;
}

function isReasoningPart(part) {
  if (!part || typeof part !== 'object') return false;
  if (part.thought === true) return true;
  return /(?:reason|think|thought|analysis)/i.test(String(part.type ?? ''));
}

function normalizeForReasoningMatch(text) {
  return String(text ?? '').replace(/\s+/g, ' ').trim();
}

function buildKnownReasoning(knownReasoning) {
  const rawParts = Array.isArray(knownReasoning) ? knownReasoning : [knownReasoning];
  const values = [];
  const seen = new Set();
  const add = (value) => {
    const normalized = normalizeForReasoningMatch(value);
    if (!normalized || seen.has(normalized)) return;
    seen.add(normalized);
    values.push(normalized);
  };
  for (const part of rawParts) add(part);
  if (rawParts.length > 1) add(rawParts.map(normalizeForReasoningMatch).filter(Boolean).join(' '));
  return { values, hasKnown: values.length > 0 };
}

function reasoningMatchesKnown(text, knownValues) {
  const value = normalizeForReasoningMatch(text);
  if (!value) return false;
  for (const known of knownValues) {
    if (value === known) return true;
    const shorter = value.length <= known.length ? value : known;
    const longer = value.length <= known.length ? known : value;
    // Allow an inline copy that differs only by a small prefix/suffix, but never
    // treat a short ordinary answer prefix as the reasoning field.
    if (shorter.length >= 24 && longer.startsWith(shorter) && shorter.length / longer.length >= 0.9) return true;
  }
  return false;
}

/**
 * Protected spans are built only from *balanced* pairs. An unmatched mention
 * such as "use <tool_call> for tools" is ordinary prose and must not hide the
 * real reasoning delimiter; only a complete tool call or a matched code fence
 * can contain a literal closing tag that should be ignored.
 */
function isIndexInsideSpans(index, spans) {
  return spans.some((span) => index >= span.start && index < span.end);
}

function findFencedCodeSpans(source) {
  const spans = [];
  let open = null;
  let offset = 0;
  for (const line of source.split('\n')) {
    const fenceMatch = /^\s*(`{3,}|~{3,})/.exec(line);
    if (fenceMatch) {
      const marker = fenceMatch[1];
      if (!open) {
        open = { start: offset, char: marker[0], length: marker.length };
      } else if (marker[0] === open.char && marker.length >= open.length) {
        spans.push({ start: open.start, end: offset + line.length });
        open = null;
      }
    }
    offset += line.length + 1;
  }
  return spans;
}

function findToolCallSpans(source, fenceSpans) {
  const spans = [];
  const stack = [];
  const tokenPattern = /<(\/?)(tool_call|tool_use)\b[^>]*>/gi;
  let token;
  while ((token = tokenPattern.exec(source))) {
    if (isIndexInsideSpans(token.index, fenceSpans)) continue;
    const tag = token[2].toLowerCase();
    if (token[1] === '/') {
      for (let i = stack.length - 1; i >= 0; i -= 1) {
        if (stack[i].tag !== tag) continue;
        spans.push({ start: stack[i].start, end: token.index + token[0].length });
        stack.length = i;
        break;
      }
    } else if (!token[0].endsWith('/>')) {
      stack.push({ tag, start: token.index });
    }
  }
  return spans;
}

function findInlineReasoningCloseTag(source, tagName = null) {
  const closePattern = tagName ? `</${tagName}\\s*>` : '</(?:thinking|think|reasoning)\\s*>';
  const closePatternGlobal = new RegExp(closePattern, 'gi');
  const fenceSpans = findFencedCodeSpans(source);
  const protectedSpans = [...fenceSpans, ...findToolCallSpans(source, fenceSpans)];
  let close;
  while ((close = closePatternGlobal.exec(source))) {
    if (!isIndexInsideSpans(close.index, protectedSpans)) {
      return { index: close.index, length: close[0].length };
    }
  }
  return null;
}

// Content may be a plain string or an array of typed parts. Some servers place
// reasoning in the content array (type: "thinking"/"reasoning"); keep those
// separate so they never get confused with a tool call or a final answer.
function contentAndReasoningFromContent(content) {
  if (typeof content === 'string') return { text: content, reasoning: [] };
  if (Array.isArray(content)) {
    let text = '';
    const reasoning = [];
    for (const part of content) {
      if (typeof part === 'string') { text += part; continue; }
      if (!part || typeof part !== 'object') continue;
      if (isReasoningPart(part)) {
        const value = textFromValue(part);
        if (value) reasoning.push(value);
        continue;
      }
      // Unknown non-reasoning parts are kept as visible text so no output is
      // silently lost when a server uses a new content-part type.
      text += textFromValue(part);
    }
    return { text, reasoning };
  }
  return { text: content == null ? '' : textFromValue(content), reasoning: [] };
}

/**
 * Pull inline chain-of-thought out of content while preserving the rest of the
 * model output verbatim. Handles the common `<think>...</think>` form as well
 * as the Qwen3 style where the prompt already opened `<think>` and the
 * completion only contains the closing `</think>`.
 */
export function splitReasoningFromContent(content, { knownReasoning = [] } = {}) {
  const source = String(content ?? '');
  if (!source) return { content: '', reasoning: '' };
  const known = buildKnownReasoning(knownReasoning);
  // Only treat leading think blocks as reasoning. A literal <think> inside a
  // Write argument or a code sample must stay part of the tool call / answer.
  if (/^\s*<(?:thinking|think|reasoning)\b[^>]*>/i.test(source)) {
    const parts = [];
    let cursor = 0;
    let guard = 0;
    while (cursor < source.length && guard < 64) {
      guard += 1;
      const open = /^\s*<(thinking|think|reasoning)\b[^>]*>/i.exec(source.slice(cursor));
      if (!open) break;
      const tag = open[1].toLowerCase();
      const bodyStart = cursor + open[0].length;
      const remainder = source.slice(bodyStart);
      // Use the same fence/tool-aware scanner for a leading block so a quoted
      // tool call (or a fenced literal </think>) inside the thought cannot end
      // the reasoning block early.
      const close = findInlineReasoningCloseTag(remainder, tag);
      if (!close) {
        // A raw closing tag that the scanner protected is likely literal text
        // inside a balanced tool call or code fence. Preserve everything rather
        // than swallowing the rest of the response as chain-of-thought.
        if (new RegExp(`</${tag}\\s*>`, 'i').test(remainder)) {
          return { content: source, reasoning: '' };
        }
        parts.push(remainder);
        cursor = source.length;
        break;
      }
      parts.push(source.slice(bodyStart, bodyStart + close.index));
      cursor = bodyStart + close.index + close.length;
    }
    // When LM Studio already supplied a dedicated reasoning field, only strip
    // a leading block that repeats that reasoning; otherwise it is literal
    // content (for example an answer explaining the <think> tag).
    const combined = uniqueTextParts(parts).join('\n\n');
    if (!known.hasKnown || !combined || reasoningMatchesKnown(combined, known.values)) {
      return { content: source.slice(cursor), reasoning: uniqueTextParts(parts).join('\n\n') };
    }
  }

  // Qwen3-style prompts may prefill "<think>", so the completion can start
  // directly with reasoning and only emit "</think>".
  const closeTag = findInlineReasoningCloseTag(source);
  const before = closeTag ? source.slice(0, closeTag.index) : '';
  const beforeMatches = closeTag && before.trim() && reasoningMatchesKnown(before, known.values);
  if (closeTag && (!known.hasKnown || beforeMatches)) {
    return {
      content: source.slice(closeTag.index + closeTag.length),
      reasoning: uniqueTextParts([before]).join('\n\n'),
    };
  }
  return { content: source, reasoning: '' };
}

export async function chatCompletion({ baseUrl, model, messages, temperature = 0.1, maxTokens = 650, signal }) {
  const base = normalizeBaseUrl(baseUrl);
  if (!model) throw new LMStudioError('还没有选择模型。请在设置中选择一个已加载的 LM Studio 模型。', { code: 'no_model' });
  const requestBody = JSON.stringify({
    model,
    messages,
    temperature,
    max_tokens: maxTokens,
    stream: false,
  });
  const headers = authHeaders({ 'content-type': 'application/json', accept: 'application/json' });
  let res;
  let rawText;
  let requestError;
  for (let attempt = 0; attempt < 2; attempt += 1) {
    try {
      const response = await postJson(`${base}/v1/chat/completions`, requestBody, { headers, signal });
      res = response;
      rawText = response.text;
      requestError = null;
      break;
    } catch (error) {
      if (signal?.aborted || error?.name === 'AbortError') throw error;
      requestError = error;
    }
  }
  if (requestError) {
    throw new LMStudioError(`与 LM Studio 的推理请求中断（${base}）。服务可能仍在运行，请稍后重试。`, {
      code: 'request_interrupted',
      details: requestError?.cause?.code || requestError?.message,
    });
  }
  let data;
  try { data = JSON.parse(rawText); } catch {
    throw new LMStudioError(`LM Studio 返回了无法解析的响应（HTTP ${res.status}）。`, { status: res.status, code: 'bad_response' });
  }
  if (!res.ok) {
    const message = errorMessageFromBody(data, res.status);
    const lower = `${message} ${JSON.stringify(data?.error ?? '')}`.toLowerCase();
    let code = 'chat_failed';
    let human = `LM Studio 返回错误：${message}`;
    if (res.status === 404 || /model.*not found|no.*model|model.*not loaded|no models/i.test(lower)) {
      code = 'model_not_found';
      human = `模型 “${model}” 不可用。请在 LM Studio 中加载它，并在设置中选择已加载的模型。`;
    } else if (/context|maximum.*length|token.*limit|too long|exceed/i.test(lower)) {
      code = 'context_length';
      human = '这次请求超出了模型的上下文长度。可以新建对话、缩短任务，或在设置中减少最大回答 tokens。';
    }
    throw new LMStudioError(human, { status: res.status, code, details: message });
  }
  const choice = data?.choices?.[0] ?? null;
  const message = choice?.message && typeof choice.message === 'object' ? choice.message : {};
  const contentParts = contentAndReasoningFromContent(message.content);
  const separateReasoning = [];
  for (const source of [message, choice]) {
    if (!source || typeof source !== 'object') continue;
    for (const field of REASONING_FIELDS) {
      if (!Object.prototype.hasOwnProperty.call(source, field)) continue;
      const value = source[field];
      if (value === null || value === undefined || typeof value === 'boolean') continue;
      const text = textFromValue(value);
      if (text.trim()) separateReasoning.push(text);
    }
  }
  const knownReasoning = [...separateReasoning, ...contentParts.reasoning];
  const inlineReasoning = splitReasoningFromContent(contentParts.text, { knownReasoning });
  const reasoning = uniqueTextParts([
    ...knownReasoning,
    inlineReasoning.reasoning,
  ]).join('\n\n');
  // `text` contains the complete non-reasoning output (including any raw
  // <tool_call> markup); `reasoning` holds the chain-of-thought. Neither is
  // dropped, and the reasoning is never sent back to the model in later turns.
  const text = inlineReasoning.content;
  const usage = data?.usage || {};
  return {
    text,
    reasoning,
    rawContent: contentParts.text,
    finishReason: choice?.finish_reason ?? null,
    usage: {
      promptTokens: Number(usage.prompt_tokens) || 0,
      completionTokens: Number(usage.completion_tokens) || 0,
      totalTokens: Number(usage.total_tokens) || 0,
    },
    raw: data,
  };
}
