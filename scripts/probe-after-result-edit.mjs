// Throwaway probe: choose the next tool after a successful read.
const BASE = process.env.LM_STUDIO_URL || 'http://127.0.0.1:1234';
const MODEL = process.env.LM_STUDIO_MODEL || 'claude-toolcall-slm-2b-safetensors';

const system = `你是 Potato，一个使用工具操作文件的 Agent。只能根据真实的工具结果回答，不能假装执行或编造结果。
调用工具时只输出一行，不要代码块、不要解释：
<tool_call>{"name":"工具名","arguments":{参数}}</tool_call>
工具列表：
- list_files {"path":"."} 列出目录
- read_file {"path":"文件"} 读文件
- write_file {"path":"文件","content":"完整内容"} 新建或覆盖文件
- edit_file {"path":"文件","old":"原文","new":"新文"} 把文件里唯一出现的原文替换成新文
- delete_file {"path":"文件"} 删除文件
- run_powershell {"command":"命令"} 运行 PowerShell
- load_skill {"name":"名称"} 加载 Skill
一次只能调用一个工具。收到工具结果后，不要重复已经成功的操作。任务完成时直接用中文简短回答。`;

const task = '把 notes.txt 里的「苹果」都改成「橙子」。';
const result = '{"ok":true,"path":"notes.txt","content":"1|苹果派的做法\\n2|准备苹果、面粉和糖。"}';
const variants = [
  {
    name: 'zh-strong',
    input: `用户任务：${task}\n\n已成功执行：read_file {"path":"notes.txt"}\n工具结果：${result}\n\n注意：read_file 已经成功，绝不能再次调用 read_file。用户要求修改文件，所以如果还没修改，就调用合适的修改工具；只输出一个 <tool_call>，不要输出任何工具结果。`,
  },
  {
    name: 'zh-next-step',
    input: `用户任务：${task}\n已完成：read_file（成功）。\n文件内容（来自 read_file）：\n${result}\n下一步：read_file 成功且不要重复。还没完成用户任务，请只输出一个下一步的 <tool_call>。`,
  },
  {
    name: 'zh-checklist',
    input: `任务：${task}\n\n进度：\n1. 已读取 notes.txt（成功），内容：${result}\n\n请继续完成任务。不要重复第 1 步。现在只输出一个 <tool_call> 调用修改文件的工具；不要输出工具结果。`,
  },
  {
    name: 'en-strong',
    input: `Task: Replace every 苹果 in notes.txt with 橙子.\n\nStep 1 is DONE and SUCCEEDED: read_file returned:\n${result}\n\nDo NOT call read_file again. The file has not been edited yet. Output exactly one <tool_call> for the next tool needed to finish the task. Do not write any tool result.`,
  },
];

for (const v of variants) {
  const res = await fetch(`${BASE}/api/v1/chat`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    signal: AbortSignal.timeout(120000),
    body: JSON.stringify({ model: MODEL, system_prompt: system, input: v.input, temperature: 0.05, max_output_tokens: 220, store: false }),
  });
  const data = await res.json();
  const text = res.ok ? (data.output || []).filter(x => x.type === 'message').map(x => x.content).join('\n') : JSON.stringify(data);
  console.log(`\n===== ${v.name} (${res.status}, ${data.stats?.input_tokens} in / ${data.stats?.total_output_tokens} out) =====\n${text}`);
}
