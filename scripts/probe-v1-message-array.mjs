// Probe whether /api/v1/chat accepts a role-structured message array.
const BASE = process.env.LM_STUDIO_URL || 'http://127.0.0.1:1234';
const MODEL = process.env.LM_STUDIO_MODEL || 'claude-toolcall-slm-2b-safetensors';
const system = `你是一个文件 Agent。工具调用只输出 <tool_call>{"name":"工具名","arguments":{}}</tool_call>。任务完成后用中文回答。`;
const history = [
  { role: 'user', content: '请读取 notes.txt，然后告诉我里面写了什么。不要修改文件。' },
  { role: 'assistant', content: '<tool_call>{"name":"Read","arguments":{"file_path":"notes.txt"}}</tool_call>' },
  { role: 'tool', name: 'Read', content: '1|苹果派的做法\n2|准备苹果、面粉和糖。' },
];
for (const [label, input] of [
  ['raw roles', history],
  ['typed items with role', history.map(m => ({ ...m, type: 'text' }))],
  ['multiline text', history.map(m => `${m.role}: ${m.content}`).join('\n')],
]) {
  const res = await fetch(`${BASE}/api/v1/chat`, {
    method: 'POST', headers: { 'content-type': 'application/json' }, signal: AbortSignal.timeout(120000),
    body: JSON.stringify({ model: MODEL, system_prompt: system, input, temperature: 0.05, max_output_tokens: 160, store: false }),
  });
  const text = await res.text();
  console.log(`\n===== ${label} (${res.status}) =====\n${text.slice(0, 2200)}`);
}
