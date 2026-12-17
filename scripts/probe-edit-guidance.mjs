// Throwaway probe: stronger edit guidance with Claude-style tool names.
const BASE = process.env.LM_STUDIO_URL || 'http://127.0.0.1:1234';
const MODEL = process.env.LM_STUDIO_MODEL || 'claude-toolcall-slm-2b-safetensors';

const base = `你是一个在 Windows 工作区里工作的文件 Agent。需要工具时，只输出一个工具调用，前后不要有文字：
<tool_call>{"name":"工具名","arguments":{参数JSON}}</tool_call>
只输出一个 <tool_call> 块，绝对不要重复输出工具调用。
可用工具：
- Read {"file_path":"notes.txt"}：读取文本文件。
- Write {"file_path":"hello.txt","content":"完整内容"}：新建或覆盖文件。
- Edit {"file_path":"notes.txt","old_string":"原文","new_string":"新文","replace_all":false}：替换已有文件中的原文。
- Delete {"file_path":"old.txt"}：删除文件。
- PowerShell {"command":"Get-ChildItem"}：运行 PowerShell。
- ListFiles {"path":"."}：列出文件。
修改或删除已有文件前必须先 Read。任务完成后直接用中文简短回答，不要调用工具。不要编造工具结果。`;

const extra = `

# Edit 的特别要求
- old_string 只放用户要替换的最短原文，新文字只改用户指定的部分；不要扩大替换范围，不要改无关的字。
- 用户说“所有 / 都 / 全部”时，replace_all 必须是 true；只改一处时是 false。
- 例子：用户说“把「苹果」都改成「橙子」”，应调用 Edit，old_string 是 "苹果"，new_string 是 "橙子"，replace_all 是 true。`;

async function ask(messages, label) {
  const res = await fetch(`${BASE}/v1/chat/completions`, {
    method: 'POST', headers: { 'content-type': 'application/json' }, signal: AbortSignal.timeout(120000),
    body: JSON.stringify({ model: MODEL, messages, temperature: 0.05, max_tokens: 260 }),
  });
  const data = await res.json();
  console.log(`\n===== ${label} (${res.status}) =====\n${res.ok ? data.choices[0].message.content : JSON.stringify(data)}`);
}

for (const [label, system] of [['base', base], ['extra', base + extra]]) {
  let messages = [
    { role: 'system', content: system },
    { role: 'user', content: '把 notes.txt 里的「苹果」都改成「橙子」。' },
  ];
  await ask(messages, label + ' initial edit');
  messages = [
    { role: 'system', content: system },
    { role: 'user', content: '把 notes.txt 里的「苹果」都改成「橙子」。' },
    { role: 'assistant', content: '<tool_call>{"name":"Read","arguments":{"file_path":"notes.txt"}}</tool_call>' },
    { role: 'tool', name: 'Read', content: '1\t苹果派的做法\n2\t准备苹果、面粉和糖。\n3\t苹果很甜。' },
  ];
  await ask(messages, label + ' after read edit');
}
