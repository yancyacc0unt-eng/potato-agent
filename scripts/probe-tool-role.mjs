// Throwaway probe: tool-role results vs user-role results after a sanitized assistant call.
const BASE = process.env.LM_STUDIO_URL || 'http://127.0.0.1:1234';
const MODEL = process.env.LM_STUDIO_MODEL || 'claude-toolcall-slm-2b-safetensors';

const system = `你叫 Potato，是一个本地文件 Agent。需要工具时只输出一行：
<tool_call>{"name":"工具名","arguments":{参数}}</tool_call>
可用工具：list_files {"path":"."}；read_file {"path":"notes.txt"}；write_file {"path":"文件","content":"完整内容"}；edit_file {"path":"文件","old":"原文","new":"新文"}；delete_file {"path":"文件"}；run_powershell {"command":"命令"}。
一次只能调用一个工具。根据工具结果继续，任务完成后用中文简短回答；不要编造工具结果，不要重复已经成功的操作。`;

const task = '请读取 notes.txt，然后告诉我里面写了什么。不要修改文件。';
const call = '<tool_call>{"name":"read_file","arguments":{"path":"notes.txt"}}</tool_call>';
const result = '{"ok":true,"path":"notes.txt","content":"1|苹果派的做法\\n2|准备苹果、面粉和糖。"}';

const variants = [
  { name: 'tool-role', resultMessage: { role: 'tool', name: 'read_file', content: result } },
  { name: 'tool-role-prefixed', resultMessage: { role: 'tool', name: 'read_file', content: '工具结果：' + result } },
  { name: 'user-role-tag', resultMessage: { role: 'user', content: '<tool_result>\n' + result + '\n</tool_result>' } },
  { name: 'user-role-plain', resultMessage: { role: 'user', content: result } },
];

for (const v of variants) {
  const messages = [
    { role: 'system', content: system },
    { role: 'user', content: task },
    { role: 'assistant', content: call },
    v.resultMessage,
  ];
  const res = await fetch(`${BASE}/v1/chat/completions`, {
    method: 'POST', headers: { 'content-type': 'application/json' }, signal: AbortSignal.timeout(120000),
    body: JSON.stringify({ model: MODEL, messages, temperature: 0.05, max_tokens: 250 }),
  });
  const data = await res.json();
  console.log(`\n===== ${v.name} (${res.status}, ${data.usage?.prompt_tokens} in / ${data.usage?.completion_tokens} out) =====`);
  console.log(res.ok ? data.choices[0].message.content : JSON.stringify(data));
}

// Next-tool test after read: role tool.
{
  const task2 = '把 notes.txt 里的「苹果」都改成「橙子」。';
  const result2 = '{"ok":true,"path":"notes.txt","content":"1|苹果派的做法\\n2|准备苹果、面粉和糖。\\n3|苹果很甜。"}';
  const messages = [
    { role: 'system', content: system },
    { role: 'user', content: task2 },
    { role: 'assistant', content: call },
    { role: 'tool', name: 'read_file', content: result2 },
  ];
  const res = await fetch(`${BASE}/v1/chat/completions`, {
    method: 'POST', headers: { 'content-type': 'application/json' }, signal: AbortSignal.timeout(120000),
    body: JSON.stringify({ model: MODEL, messages, temperature: 0.05, max_tokens: 250 }),
  });
  const data = await res.json();
  console.log(`\n===== edit-with-tool-role (${res.status}) =====`);
  console.log(res.ok ? data.choices[0].message.content : JSON.stringify(data));
}
