// Throwaway probe: align tool names/arguments with the Claude Code traces the 2B model learned.
const BASE = process.env.LM_STUDIO_URL || 'http://127.0.0.1:1234';
const MODEL = process.env.LM_STUDIO_MODEL || 'claude-toolcall-slm-2b-safetensors';

const system = `你是一个本地文件 Agent，在 Windows 工作区中帮助用户。
需要调用工具时，只输出一行：
<tool_call>{"name":"工具名","arguments":{参数JSON}}</tool_call>
一次只能调用一个工具。系统会执行工具并把结果给你。
可用工具：
- Read：读取文本文件，参数 {"file_path":"notes.txt"}。
- Write：创建或完整覆盖文件，参数 {"file_path":"hello.txt","content":"完整内容"}。
- Edit：替换已存在文件中的文字，参数 {"file_path":"notes.txt","old_string":"原文","new_string":"新文","replace_all":false}。
- Delete：删除文件，参数 {"file_path":"old.txt"}。
- PowerShell：运行 PowerShell 命令，参数 {"command":"Get-ChildItem"}。
- ListFiles：列出文件，参数 {"path":"."}。
规则：新建文件用 Write；修改或删除已有文件之前先用 Read 读取。任务完成后用中文简短回答，不要调用工具。不要自己编造工具结果。`;

async function ask(messages, label) {
  const res = await fetch(`${BASE}/v1/chat/completions`, {
    method: 'POST', headers: { 'content-type': 'application/json' }, signal: AbortSignal.timeout(120000),
    body: JSON.stringify({ model: MODEL, messages, temperature: 0.05, max_tokens: 280 }),
  });
  const data = await res.json();
  console.log(`\n===== ${label} (${res.status}, ${data.usage?.prompt_tokens} in / ${data.usage?.completion_tokens} out) =====`);
  console.log(res.ok ? data.choices[0].message.content : JSON.stringify(data));
  return res.ok ? data.choices[0].message.content : '';
}

let messages = [
  { role: 'system', content: system },
  { role: 'user', content: '请读取 notes.txt，然后告诉我里面写了什么。不要修改文件。' },
];
let out = await ask(messages, 'initial read');
messages.push({ role: 'assistant', content: '<tool_call>{"name":"Read","arguments":{"file_path":"notes.txt"}}</tool_call>' });
messages.push({ role: 'tool', name: 'Read', content: '1\t苹果派的做法\n2\t准备苹果、面粉和糖。' });
out = await ask(messages, 'after read (tool role)');

messages = [
  { role: 'system', content: system },
  { role: 'user', content: '把 notes.txt 里的「苹果」都改成「橙子」。' },
];
out = await ask(messages, 'initial edit task');
messages.push({ role: 'assistant', content: '<tool_call>{"name":"Read","arguments":{"file_path":"notes.txt"}}</tool_call>' });
messages.push({ role: 'tool', name: 'Read', content: '1\t苹果派的做法\n2\t准备苹果、面粉和糖。\n3\t苹果很甜。' });
out = await ask(messages, 'after read -> edit');

messages = [
  { role: 'system', content: system },
  { role: 'user', content: '在工作区创建 greeting.txt，内容分两行：第一行“你好，欢迎使用 Potato Agent！”；第二行“这是一个测试文件。”' },
];
out = await ask(messages, 'initial create task');

messages = [
  { role: 'system', content: system },
  { role: 'user', content: '运行 PowerShell 命令 Get-ChildItem，列出当前目录里的文件。' },
];
out = await ask(messages, 'initial powershell task');
