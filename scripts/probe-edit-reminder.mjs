// Throwaway probe: reminder placed after the tool result.
const BASE = process.env.LM_STUDIO_URL || 'http://127.0.0.1:1234';
const MODEL = process.env.LM_STUDIO_MODEL || 'claude-toolcall-slm-2b-safetensors';
const system = `你是 Windows 工作区里的文件 Agent。需要工具时只输出一个：
<tool_call>{"name":"工具名","arguments":{参数JSON}}</tool_call>
可用工具：
- Read {"file_path":"notes.txt"} 读取文本文件。
- Edit {"file_path":"notes.txt","old_string":"原文","new_string":"新文","replace_all":false} 替换已有文件的文字。
- Write {"file_path":"new.txt","content":"内容"} 新建或覆盖。
- Delete {"file_path":"old.txt"} 删除文件。
- PowerShell {"command":"命令"} 运行 PowerShell。
- ListFiles {"path":"."} 列出文件。
只输出一个 <tool_call>。任务完成后用中文简短回答。不要重复已成功的步骤，不要编造工具结果。`;

const contexts = [
  {
    name: 'reminder-edit-precision',
    context: `1\t苹果派的做法\n2\t准备苹果、面粉和糖。\n3\t苹果很甜。`,
    tail: `\n\n特别注意：Edit 的 old_string 和 new_string 只写发生变化的最短文字，把相同的字去掉。要表达「把苹果改成橙子」，应该用 old_string="苹果"、new_string="橙子"，绝不能用 "苹果派的做法" 和 "橙子派的做法"。`,
  },
  {
    name: 'no-tail',
    context: `1\t苹果派的做法\n2\t准备苹果、面粉和糖。\n3\t苹果很甜。`,
    tail: '',
  },
  {
    name: 'plain-content',
    context: `苹果派的做法\n准备苹果、面粉和糖。\n苹果很甜。`,
    tail: `\n\n请只替换“苹果”两个字。`,
  },
];

for (const c of contexts) {
  const messages = [
    { role: 'system', content: system },
    { role: 'user', content: '把 notes.txt 里的「苹果」都改成「橙子」。' },
    { role: 'assistant', content: '<tool_call>{"name":"Read","arguments":{"file_path":"notes.txt"}}</tool_call>' },
    { role: 'tool', name: 'Read', content: c.context + c.tail },
  ];
  const res = await fetch(`${BASE}/v1/chat/completions`, {
    method: 'POST', headers: { 'content-type': 'application/json' }, signal: AbortSignal.timeout(120000),
    body: JSON.stringify({ model: MODEL, messages, temperature: 0.05, max_tokens: 240 }),
  });
  const data = await res.json();
  console.log(`\n===== ${c.name} =====\n${res.ok ? data.choices[0].message.content : JSON.stringify(data)}`);
}
