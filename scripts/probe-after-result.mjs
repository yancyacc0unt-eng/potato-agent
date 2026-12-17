// Throwaway probe: how to make the 2B model move on after a successful tool result.
const BASE = process.env.LM_STUDIO_URL || 'http://127.0.0.1:1234';
const MODEL = process.env.LM_STUDIO_MODEL || 'claude-toolcall-slm-2b-safetensors';

const system = `你是 Potato，一个使用工具操作文件的 Agent。只能根据系统给出的工具结果回答，不能假装执行或编造结果。
调用工具时只输出一行：<tool_call>{"name":"工具名","arguments":{参数}}</tool_call>
可用工具：list_files {"path":"."}；read_file {"path":"文件"}；write_file {"path":"文件","content":"内容"}；edit_file {"path":"文件","old":"原文","new":"新文"}；delete_file {"path":"文件"}；run_powershell {"command":"命令"}；load_skill {"name":"名称"}。
一次只能调用一个工具。任务完成时直接用中文简短回答，不要调用工具。`;

const task = '请读取 notes.txt，然后告诉我里面写了什么。不要修改文件。';
const result = '{"ok":true,"path":"notes.txt","content":"1|苹果派的做法\\n2|准备苹果、面粉和糖。"}';
const variants = [
  {
    name: 'direct-continue',
    input: `用户任务：${task}\n\nread_file 已执行成功。下面是它返回的真实结果：\n${result}\n\n这是已经完成的步骤，不要再调用 read_file。现在如果任务已完成，就直接用中文回答用户。`,
  },
  {
    name: 'decision-line',
    input: `用户任务：${task}\n\n已成功执行：read_file {"path":"notes.txt"}\n返回结果：\n${result}\n\n请选择下一步：\n- 信息已足够：以“答复：”开头，直接回答用户。\n- 还需要操作：只输出一个 <tool_call>。\n不要重复已经成功的 read_file，不要输出“工具结果”。`,
  },
  {
    name: 'english-direct',
    input: `User task: ${task}\n\nThe tool read_file was ALREADY executed successfully with path notes.txt. Its result is:\n${result}\n\nDo not call read_file again. Now answer the user in Chinese based on the result above. Do not output any tool result.`,
  },
  {
    name: 'answer-first',
    input: `根据下面的用户任务和工具结果，写出给用户的最终中文回答。不要调用工具，不要重复工具结果。\n\n用户任务：${task}\n工具：read_file notes.txt\n结果：${result}`,
  },
  {
    name: 'next-different-tool',
    input: `用户任务：${task}\n\n已成功执行：read_file notes.txt\n结果：${result}\n\nread_file 已经成功，不要再次调用它。现在请继续：如果已完成就用中文回答；如果未完成就调用下一个需要的工具。`,
  },
];

for (const v of variants) {
  const res = await fetch(`${BASE}/api/v1/chat`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    signal: AbortSignal.timeout(120000),
    body: JSON.stringify({ model: MODEL, system_prompt: system, input: v.input, temperature: 0.05, max_output_tokens: 360, store: false }),
  });
  const data = await res.json();
  const text = res.ok ? (data.output || []).filter(x => x.type === 'message').map(x => x.content).join('\n') : JSON.stringify(data);
  console.log(`\n===== ${v.name} (${res.status}, ${data.stats?.input_tokens} in / ${data.stats?.total_output_tokens} out) =====\n${text}`);
}
