// Throwaway probe: fresh state-snapshot prompting for several common actions.
const BASE = process.env.LM_STUDIO_URL || 'http://127.0.0.1:1234';
const MODEL = process.env.LM_STUDIO_MODEL || 'claude-toolcall-slm-2b-safetensors';

const system = `你是 Potato，一个在用户 Windows 电脑上工作的本地 Agent。你只能使用下面列出的工具；只有真实成功的工具步骤才算完成，绝不能假装或编造操作结果。

# 调用格式
需要工具时，只输出一行工具调用，前后不要有其他文字，不要用代码块：
<tool_call>{"name":"工具名","arguments":{参数JSON}}</tool_call>
一次只能调用一个工具。系统会执行它，并在下一次输入里给出真实结果。绝不要自己输出“工具结果”，也不要代替系统编造结果。

# 工具
- list_files：列出文件，参数 {"path":"."}
- read_file：读取文本，参数 {"path":"notes.txt"}（可加 start_line、end_line）
- write_file：创建或覆盖文本文件，参数 {"path":"文件","content":"完整内容"}
- edit_file：替换文件中的原文，参数 {"path":"文件","old":"原文","new":"新文"}；全部替换可加 "replace_all":true
- delete_file：删除文件，参数 {"path":"文件"}；只能删文件，不能删目录
- run_powershell：在 Windows 运行 PowerShell，参数 {"command":"命令"}；可加 timeout_seconds
- load_skill：加载用户 Skill，参数 {"name":"名称"}

# 规则
1. 读取用 read_file；新建文件直接用 write_file；修改或删除已存在的文件前，必须先 read_file。不要用 PowerShell 代替文件工具，除非文件工具做不到。
2. 用户要求修改时，只有真的调用了 edit_file/write_file/delete_file 才算完成；“读取成功”不是完成。
3. 绝不重复已经成功的同一个操作。绝不能再次调用刚刚已经成功的那一步。
4. 任务完成时，直接用中文简短回答，不要调用工具。不要编造未执行的操作。`;

async function ask(task, steps, lastResult) {
  let input = `用户任务：${task}\n\n`;
  input += steps.length ? `已成功的步骤（不要重复）：\n${steps.map((s, i) => `${i + 1}. ${s}`).join('\n')}\n\n` : '已成功的步骤：无\n\n';
  if (lastResult) input += `最近一次工具返回的真实结果：\n${lastResult}\n\n`;
  input += steps.length
    ? '请继续。先对照用户任务检查是否真的完成：如果完成，直接用中文回答用户，不要调用工具；如果还没完成，只输出一个下一步的 <tool_call>。不要重复已成功的操作，不要自己输出工具结果或“工具结果”。'
    : '请开始。需要工具时，只输出一个 <tool_call>；不要自己输出工具结果。';
  const res = await fetch(`${BASE}/api/v1/chat`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    signal: AbortSignal.timeout(120000),
    body: JSON.stringify({ model: MODEL, system_prompt: system, input, temperature: 0.05, max_output_tokens: 300, store: false }),
  });
  const data = await res.json();
  const text = res.ok ? (data.output || []).filter(x => x.type === 'message').map(x => x.content).join('\n') : JSON.stringify(data);
  console.log(`\n--- ${data.stats?.input_tokens} in / ${data.stats?.total_output_tokens} out ---\n${text}`);
  return text;
}

console.log('\n######## CREATE ########');
await ask('在工作区创建 greeting.txt，内容分两行：第一行“你好，欢迎使用 Potato Agent！”；第二行“这是一个测试文件。”', [], null);
await ask('在工作区创建 greeting.txt，内容分两行：第一行“你好，欢迎使用 Potato Agent！”；第二行“这是一个测试文件。”', [
  'write_file {"path":"greeting.txt","content":"你好，欢迎使用 Potato Agent！\\n这是一个测试文件。"} — 成功',
], '{"ok":true,"path":"greeting.txt","message":"已创建文件，共 2 行"}');

console.log('\n######## DELETE ########');
await ask('删除工作区里的 obsolete.txt。', ['read_file {"path":"obsolete.txt"} — 成功'], '{"ok":true,"path":"obsolete.txt","content":"这是一份已经过时的草稿。"}');

console.log('\n######## POWERSHELL ########');
await ask('运行 PowerShell 命令 Get-ChildItem，列出工作区里的文件。', [], null);

console.log('\n######## EDIT AFTER READ ########');
await ask('把 notes.txt 里的「苹果」都改成「橙子」。', ['read_file {"path":"notes.txt"} — 成功'], '{"ok":true,"path":"notes.txt","content":"1|苹果派的做法\\n2|准备苹果、面粉和糖。\\n3|苹果很甜。"}');

console.log('\n######## ANSWER QUESTION WITHOUT TOOL ########');
await ask('用一句话解释什么是文本文件。', [], null);
