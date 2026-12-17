// Throwaway probe for LM Studio's OpenAI-compatible tool-call handling.
const BASE = process.env.LM_STUDIO_URL || 'http://127.0.0.1:1234';
const MODEL = process.env.LM_STUDIO_MODEL || 'claude-toolcall-slm-2b-safetensors';

const tools = [
  {
    type: 'function',
    function: {
      name: 'list_files',
      description: '列出当前工作区中的文件。',
      parameters: {
        type: 'object',
        properties: { path: { type: 'string', description: '相对目录，通常为 .' } },
        required: ['path'],
      },
    },
  },
  {
    type: 'function',
    function: {
      name: 'read_file',
      description: '读取工作区里的文本文件。',
      parameters: {
        type: 'object',
        properties: {
          path: { type: 'string', description: '相对路径' },
          start_line: { type: 'integer' },
          end_line: { type: 'integer' },
        },
        required: ['path'],
      },
    },
  },
  {
    type: 'function',
    function: {
      name: 'write_file',
      description: '创建或完整覆盖一个文本文件。',
      parameters: {
        type: 'object',
        properties: { path: { type: 'string' }, content: { type: 'string' } },
        required: ['path', 'content'],
      },
    },
  },
  {
    type: 'function',
    function: {
      name: 'edit_file',
      description: '在文本文件中把一段原文替换成新文本。',
      parameters: {
        type: 'object',
        properties: {
          path: { type: 'string' },
          old: { type: 'string' },
          new: { type: 'string' },
        },
        required: ['path', 'old', 'new'],
      },
    },
  },
];

const messages = [
  { role: 'system', content: '你叫 Potato，是一个只通过工具读写文件的本地 Agent。不能假装执行了操作。任务完成后用中文简短回答。' },
  { role: 'user', content: '请读取 notes.txt，然后告诉我里面写了什么。不要修改文件。' },
];

async function chat() {
  const res = await fetch(`${BASE}/v1/chat/completions`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    signal: AbortSignal.timeout(120000),
    body: JSON.stringify({ model: MODEL, messages, tools, tool_choice: 'auto', temperature: 0.1, max_tokens: 500 }),
  });
  const data = await res.json();
  console.log(`\n=== HTTP ${res.status} (${data.usage?.prompt_tokens} in / ${data.usage?.completion_tokens} out) ===`);
  console.log(JSON.stringify(data, null, 2));
  return data;
}

let r = await chat();
if (r.choices?.[0]?.message?.tool_calls?.length) {
  const m = r.choices[0].message;
  messages.push({ role: 'assistant', content: m.content || '', tool_calls: m.tool_calls });
  for (const c of m.tool_calls) {
    messages.push({
      role: 'tool',
      tool_call_id: c.id,
      content: JSON.stringify({ ok: true, path: 'notes.txt', content: '1|苹果派的做法\n2|准备苹果、面粉和糖。' }),
    });
  }
  r = await chat();
}

messages.push({ role: 'user', content: '很好。现在把 notes.txt 里的「苹果」都改成「橙子」。' });
r = await chat();
if (r.choices?.[0]?.message?.tool_calls?.length) {
  const m = r.choices[0].message;
  messages.push({ role: 'assistant', content: m.content || '', tool_calls: m.tool_calls });
  for (const c of m.tool_calls) {
    messages.push({ role: 'tool', tool_call_id: c.id, content: JSON.stringify({ ok: true, path: 'notes.txt', message: '已将 2 处「苹果」替换为「橙子」' }) });
  }
  r = await chat();
}

console.log('\n--- messages ---');
console.log(JSON.stringify(messages, null, 2));
