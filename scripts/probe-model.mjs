// Throwaway protocol probe for the loaded LM Studio model.
const BASE = process.env.LM_STUDIO_URL || 'http://127.0.0.1:1234';
const MODEL = process.env.LM_STUDIO_MODEL || 'claude-toolcall-slm-2b-safetensors';

const variants = [
  {
    name: 'potato-json',
    system: [
      '你是一个只能通过工具操作文件的 Agent。一次只调用一个工具。',
      '需要调用工具时，只输出下面这种格式，不要代码块、不要解释：',
      '<tool_call>{"tool":"list_files","args":{"path":"."}}</tool_call>',
      '可用工具：list_files，用于列出当前工作区文件。参数 {"path":"."}。',
      '如果不需要工具，直接用中文简短回答。',
    ].join('\n'),
    user: '请列出当前工作区的文件。',
  },
  {
    name: 'claude-style',
    system: [
      'You are an agent that operates files only through tools. Call one tool at a time.',
      'To call a tool, output exactly:',
      '<tool_use>{"name":"list_files","input":{"path":"."}}</tool_use>',
      'Available tool: list_files({"path":"."}) lists files in the workspace.',
      'When finished, answer briefly in Chinese.',
    ].join('\n'),
    user: '请列出当前工作区的文件。',
  },
  {
    name: 'qwen-style',
    system: [
      '你是一个只能通过工具操作文件的 Agent。一次只调用一个工具。',
      '调用工具时只输出：<tool_call>{"name":"list_files","arguments":{"path":"."}}</tool_call>',
      '可用工具：list_files，用于列出当前工作区文件，参数 {"path":"."}。',
      '任务完成时直接用中文简短回答。',
    ].join('\n'),
    user: '请列出当前工作区的文件。',
  },
  {
    name: 'json-fence',
    system: [
      '你是一个只能通过工具操作文件的 Agent。',
      '需要工具时，只输出一个 JSON 代码块：',
      '```json',
      '{"tool":"list_files","args":{"path":"."}}',
      '```',
      '可用工具：list_files(path=".")，列出当前工作区文件。',
      '任务完成时直接用中文回答。',
    ].join('\n'),
    user: '请列出当前工作区的文件。',
  },
];

for (const v of variants) {
  const started = Date.now();
  try {
    const res = await fetch(`${BASE}/api/v1/chat`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      signal: AbortSignal.timeout(90000),
      body: JSON.stringify({
        model: MODEL,
        system_prompt: v.system,
        input: v.user,
        temperature: 0.1,
        max_output_tokens: 320,
        store: false,
      }),
    });
    const text = await res.text();
    let data;
    try { data = JSON.parse(text); } catch { data = text; }
    console.log(`\n===== ${v.name} (${res.status}, ${Date.now() - started}ms) =====`);
    console.log(JSON.stringify(data, null, 2));
  } catch (error) {
    console.log(`\n===== ${v.name} FAILED =====\n${error.stack || error}`);
  }
}
