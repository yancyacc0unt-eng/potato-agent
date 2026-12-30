import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { chatCompletion } from '../../src/lmstudio.mjs';
import { createHarness, startFakeLM, waitFor } from './helpers.mjs';

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

async function createThread(h, mode = 'workspace') {
  const res = await h.api('/api/threads', { method: 'POST', body: { mode } });
  assert.equal(res.status, 201, JSON.stringify(res.data));
  return res.data.thread;
}

async function send(h, id, content) {
  const res = await h.api(`/api/threads/${id}/messages`, { method: 'POST', body: { content } });
  assert.equal(res.status, 202, JSON.stringify(res.data));
  return res.data.thread;
}

test('chatCompletion streams reasoning and content incrementally with separate token usage', async (t) => {
  const lm = await startFakeLM();
  t.after(() => lm.close());
  lm.enqueue({
    chunks: [
      { channel: 'reasoning', text: '想', delayMs: 35 },
      { channel: 'reasoning', text: '一', delayMs: 35 },
      { channel: 'reasoning', text: '想', delayMs: 35 },
      { channel: 'content', text: '答', delayMs: 35 },
      { channel: 'content', text: '案', delayMs: 35 },
    ],
  });
  const snapshots = [];
  const result = await chatCompletion({
    baseUrl: lm.url,
    model: lm.model,
    messages: [{ role: 'user', content: 'test' }],
    maxTokens: 800,
    onProgress: (snapshot) => snapshots.push(snapshot),
  });

  assert.equal(result.text, '答案');
  assert.equal(result.reasoning, '想一想');
  assert.equal(result.finishReason, 'stop');
  assert.equal(result.usage.reasoningTokens, 3);
  assert.equal(result.usage.outputTokens, 2);
  assert.equal(result.usage.completionTokens, 5);
  assert.equal(lm.requests[0].stream, true);
  assert.deepEqual(lm.requests[0].stream_options, { include_usage: true });
  assert.equal(lm.requests[0].max_tokens, 800);

  assert.ok(snapshots.length >= 3, `expected several progressive snapshots, got ${snapshots.length}`);
  assert.ok(snapshots.some((s) => s.reasoning === '想' && s.text === ''));
  assert.ok(snapshots.some((s) => s.reasoning === '想一想' && s.text === ''));
  assert.ok(snapshots.some((s) => s.reasoning === '想一想' && s.text === '答'));
  assert.equal(snapshots.at(-1).text, '答案');
});

test('chatCompletion reassembles inline think tags that are split across stream chunks', async (t) => {
  const lm = await startFakeLM();
  t.after(() => lm.close());
  lm.enqueue({
    chunks: [
      { channel: 'content', text: '<thi' },
      { channel: 'content', text: 'nk>想' },
      { channel: 'content', text: '法</think>' },
      { channel: 'content', text: '答' },
      { channel: 'content', text: '案' },
    ],
  });
  const result = await chatCompletion({
    baseUrl: lm.url,
    model: lm.model,
    messages: [{ role: 'user', content: 'test' }],
    maxTokens: 800,
  });
  assert.equal(result.reasoning, '想法');
  assert.equal(result.text, '答案');
});

test('agent thread exposes live reasoning and content before the model finishes', async (t) => {
  const h = await createHarness();
  t.after(() => h.close());
  const thread = await createThread(h);
  h.lm.enqueue({
    chunks: [
      { channel: 'reasoning', text: '先看', delayMs: 60 },
      { channel: 'reasoning', text: '一下', delayMs: 60 },
      { channel: 'content', text: '最终', delayMs: 60 },
      { channel: 'content', text: '答案', delayMs: 60 },
    ],
    finishDelayMs: 80,
  });
  await send(h, thread.id, '先想一想再回答。');

  let sawStreaming = false;
  let sawReasoningOnly = false;
  let sawPartialContent = false;
  const started = Date.now();
  while (Date.now() - started < 5000) {
    const res = await h.api(`/api/threads/${thread.id}`);
    const current = res.data.thread;
    const model = current.events.find((e) => e.type === 'model');
    if (model?.streaming) {
      sawStreaming = true;
      if (model.reasoning && !model.content) sawReasoningOnly = true;
      if (model.reasoning && model.content && model.content !== '最终答案') sawPartialContent = true;
    }
    if (current.status !== 'running') break;
    await sleep(15);
  }
  const done = await h.runtime.agent.waitForIdle(thread.id, { timeoutMs: 6000 });
  const model = done.events.find((e) => e.type === 'model');
  assert.ok(sawStreaming, 'expected to observe a streaming model event over HTTP');
  assert.ok(sawReasoningOnly, 'expected to observe reasoning before the answer started');
  assert.ok(sawPartialContent, 'expected to observe a partial answer before completion');
  assert.equal(model.streaming, false);
  assert.equal(model.reasoning, '先看一下');
  assert.equal(model.content, '最终答案');
  assert.equal(model.usage.reasoningTokens, 4);
  assert.equal(model.usage.outputTokens, 4);
  assert.equal(model.budget.reasoning, 400);
  assert.equal(model.budget.output, 400);
  assert.equal(model.budget.request, 800);
  assert.equal(done.events.at(-1).type, 'assistant');
  assert.equal(done.events.at(-1).content, '最终答案');
  assert.equal(h.lm.requests[0].stream, true);
});

test('reasoning and output use separate budgets: combined output may exceed the one-channel setting', async (t) => {
  const h = await createHarness();
  t.after(() => h.close());
  h.runtime.updateSettings({ maxOutputTokens: 300 });
  const thread = await createThread(h);
  const reasoning = '思'.repeat(250);
  const answer = '答'.repeat(250);
  h.lm.enqueue({ reasoning, content: answer, reasoningChunkSize: 64, contentChunkSize: 64 });

  await send(h, thread.id, '请先思考再回答。');
  const done = await h.runtime.agent.waitForIdle(thread.id, { timeoutMs: 6000 });
  const model = done.events.find((e) => e.type === 'model');
  assert.equal(h.lm.requests[0].max_tokens, 600, 'request budget must be 2 × the per-channel setting');
  assert.equal(model.reasoning, reasoning);
  assert.equal(model.finishReason, 'stop');
  assert.equal(model.usage.reasoningTokens, 250);
  assert.equal(model.usage.outputTokens, 250);
  assert.equal(model.usage.completionTokens, 500);
  assert.equal(model.budget.request, 600);
  assert.equal(done.events.at(-1).type, 'assistant');
  assert.equal(done.events.at(-1).content, answer);
});

test('a successful mutation does not end the turn and does not truncate a long follow-up answer', async (t) => {
  const h = await createHarness();
  t.after(() => h.close());
  h.runtime.updateSettings({ maxOutputTokens: 8192 });
  const thread = await createThread(h);
  const reasoning = '思考。'.repeat(300);
  const longAnswer = '这是完整的最终回答。'.repeat(800) + '【结束】';
  h.lm.enqueueTool('Write', { file_path: 'new.txt', content: 'hello' });
  h.lm.enqueue({ reasoning, content: longAnswer });

  await send(h, thread.id, '在工作区创建 new.txt，写入 hello，然后详细汇报结果。');
  const done = await h.runtime.agent.waitForIdle(thread.id, { timeoutMs: 8000 });
  const tools = done.events.filter((e) => e.type === 'tool');
  assert.deepEqual(tools.map((s) => s.name), ['Write']);
  assert.equal(tools[0].status, 'success');
  assert.equal(fs.readFileSync(path.join(h.workspaceDir, 'new.txt'), 'utf8'), 'hello');
  assert.equal(h.lm.requests.length, 2);
  assert.equal(h.lm.requests[1].max_tokens, 16384, 'no lower hard-coded token cap may be applied');
  assert.equal(done.events.at(-1).type, 'assistant');
  assert.equal(done.events.at(-1).content, longAnswer);
  assert.ok(done.events.at(-1).content.endsWith('【结束】'));
  const models = done.events.filter((e) => e.type === 'model');
  assert.equal(models.length, 2);
  assert.equal(models[1].content, longAnswer);
  assert.equal(models[1].reasoning, reasoning);
  assert.equal(models[1].finishReason, 'stop');
  assert.equal(models[1].usage.outputTokens, longAnswer.length);
  assert.equal(models[1].usage.reasoningTokens, reasoning.length);
  assert.equal(models[1].budget.request, 16384);
});

test('a successful file mutation no longer blocks further tool calls in the same turn', async (t) => {
  const h = await createHarness();
  t.after(() => h.close());
  const thread = await createThread(h);
  h.lm.enqueueTool('Write', { file_path: 'new.txt', content: 'hello' });
  h.lm.enqueueTool('Read', { file_path: 'new.txt' });
  h.lm.enqueue('已创建并读取 new.txt。');

  await send(h, thread.id, '创建 new.txt 写入 hello，然后读取它确认。');
  const done = await h.runtime.agent.waitForIdle(thread.id, { timeoutMs: 6000 });
  const tools = done.events.filter((e) => e.type === 'tool');
  assert.deepEqual(tools.map((s) => s.name), ['Write', 'Read']);
  assert.ok(tools.every((s) => s.status === 'success'));
  assert.equal(h.lm.requests.length, 3);
  assert.equal(fs.readFileSync(path.join(h.workspaceDir, 'new.txt'), 'utf8'), 'hello');
  assert.equal(done.events.at(-1).type, 'assistant');
  assert.match(done.events.at(-1).content, /new\.txt/);
});

test('multiple tool calls in one reply are all executed and count toward maxSteps', async (t) => {
  const h = await createHarness({ files: { 'a.txt': 'AAA', 'b.txt': 'BBB' } });
  t.after(() => h.close());
  const thread = await createThread(h);
  h.lm.enqueue(
    '<tool_call>{"name":"Read","arguments":{"file_path":"a.txt"}}</tool_call>\n'
    + '<tool_call>{"name":"Read","arguments":{"file_path":"b.txt"}}</tool_call>',
  );
  h.lm.enqueue('a.txt 是 AAA，b.txt 是 BBB。');

  await send(h, thread.id, '同时读取 a.txt 和 b.txt。');
  const done = await h.runtime.agent.waitForIdle(thread.id, { timeoutMs: 6000 });
  const tools = done.events.filter((e) => e.type === 'tool');
  assert.deepEqual(tools.map((s) => [s.name, s.status]), [['Read', 'success'], ['Read', 'success']]);
  assert.equal(h.lm.requests.length, 2);
  const toolMessages = h.lm.requests[1].messages.filter((m) => m.role === 'tool');
  assert.equal(toolMessages.length, 2);
  assert.ok(toolMessages.some((m) => m.content.includes('AAA')));
  assert.ok(toolMessages.some((m) => m.content.includes('BBB')));
  assert.match(done.events.at(-1).content, /AAA/);
});

test('repeated successful tool calls continue until maxSteps is reached', async (t) => {
  const h = await createHarness({ files: { 'a.txt': 'AAA' } });
  t.after(() => h.close());
  h.runtime.updateSettings({ maxSteps: 2 });
  const thread = await createThread(h);
  h.lm.enqueueTool('Read', { file_path: 'a.txt' });
  h.lm.enqueueTool('Read', { file_path: 'a.txt' });
  h.lm.enqueue('已读取两次，按步骤上限暂停。');

  await send(h, thread.id, '反复读取 a.txt。');
  const done = await h.runtime.agent.waitForIdle(thread.id, { timeoutMs: 6000 });
  const tools = done.events.filter((e) => e.type === 'tool');
  assert.equal(tools.length, 2);
  assert.ok(tools.every((s) => s.name === 'Read' && s.status === 'success'));
  assert.ok(done.events.some((e) => e.type === 'notice' && /最多 2 个工具步骤/.test(e.content)));
  assert.equal(done.events.some((e) => e.type === 'notice' && /重复/.test(e.content)), false);
  assert.equal(h.lm.requests.length, 3, 'two tool calls plus the final summary request');
  assert.equal(done.events.at(-1).type, 'assistant');
});

test('repeated failed tool calls are not cut short before maxSteps either', async (t) => {
  const h = await createHarness({ files: { 'a.txt': 'AAA' } });
  t.after(() => h.close());
  const thread = await createThread(h);
  h.lm.enqueueTool('Read', { file_path: 'missing.txt' });
  h.lm.enqueueTool('Read', { file_path: 'missing.txt' });
  h.lm.enqueueTool('Read', { file_path: 'missing.txt' });
  h.lm.enqueueTool('Read', { file_path: 'a.txt' });
  h.lm.enqueue('缺失文件读取失败；a.txt 的内容是 AAA。');

  await send(h, thread.id, '读取 a.txt；如果文件不存在可以重试。');
  const done = await h.runtime.agent.waitForIdle(thread.id, { timeoutMs: 6000 });
  const tools = done.events.filter((e) => e.type === 'tool');
  assert.equal(tools.length, 4);
  assert.deepEqual(tools.map((s) => s.status), ['error', 'error', 'error', 'success']);
  assert.equal(h.lm.requests.length, 5);
  assert.equal(done.events.some((e) => e.type === 'notice' && /重复提交了同一个失败/.test(e.content)), false);
  assert.equal(done.events.at(-1).type, 'assistant');
});

test('cancel stops an active stream and keeps the partial output that already arrived', async (t) => {
  const h = await createHarness();
  t.after(() => h.close());
  const thread = await createThread(h);
  h.lm.enqueue({
    chunks: [
      { channel: 'reasoning', text: '已经想过的内容', delayMs: 40 },
      { channel: 'reasoning', text: '继续'.repeat(20), delayMs: 500 },
      { channel: 'content', text: '不会到达的正文', delayMs: 500 },
    ],
  });
  await send(h, thread.id, '请慢慢思考。');

  let partial;
  await waitFor(async () => {
    const res = await h.api(`/api/threads/${thread.id}`);
    partial = res.data.thread.events.find((e) => e.type === 'model' && e.streaming && e.reasoning.includes('已经想过的内容'));
    return partial || null;
  }, { timeoutMs: 5000, intervalMs: 15 });
  const cancel = await h.api(`/api/threads/${thread.id}/cancel`, { method: 'POST', body: {} });
  assert.equal(cancel.status, 200);
  const done = await h.runtime.agent.waitForIdle(thread.id, { timeoutMs: 5000 });

  const model = done.events.find((e) => e.type === 'model');
  assert.equal(model.streaming, false);
  assert.equal(model.cancelled, true);
  assert.match(model.reasoning, /已经想过的内容/);
  assert.equal(done.events.some((e) => e.type === 'assistant'), false);
  assert.ok(done.events.some((e) => e.type === 'notice' && /任务已停止/.test(e.content)));
});

test('chatCompletion rejects a stream that ends cleanly without finish_reason or [DONE]', async (t) => {
  const lm = await startFakeLM();
  t.after(() => lm.close());
  lm.enqueue({ content: '只有一半的输出', closeWithoutFinish: true });
  const snapshots = [];
  await assert.rejects(
    chatCompletion({
      baseUrl: lm.url,
      model: lm.model,
      messages: [{ role: 'user', content: 'test' }],
      maxTokens: 800,
      onProgress: (snapshot) => snapshots.push(snapshot),
    }),
    (error) => {
      assert.equal(error.code, 'stream_interrupted');
      assert.match(error.message, /没有收到结束标记/);
      return true;
    },
  );
  assert.equal(lm.requests.length, 1, 'a partial output must not be silently retried');
  assert.ok(snapshots.some((s) => s.text === '只有一半的输出'));
});

test('agent keeps partial output and reports an error when a stream ends without an end marker', async (t) => {
  const h = await createHarness();
  t.after(() => h.close());
  const thread = await createThread(h);
  h.lm.enqueue({ content: '收到一半就断开了', closeWithoutFinish: true });
  await send(h, thread.id, '请回答。');
  const done = await h.runtime.agent.waitForIdle(thread.id, { timeoutMs: 5000 });
  const model = done.events.find((e) => e.type === 'model');
  assert.equal(done.status, 'error');
  assert.equal(model.streaming, false);
  assert.equal(model.content, '收到一半就断开了');
  assert.match(model.error, /没有收到结束标记/);
  assert.equal(done.events.some((e) => e.type === 'assistant'), false);
  assert.ok(done.events.some((e) => e.type === 'notice' && e.level === 'error'));
});

test('auto-read is a harness step and does not consume maxSteps or block the requested Edit', async (t) => {
  const h = await createHarness({ files: { 'notes.txt': '苹果\n' } });
  t.after(() => h.close());
  h.runtime.updateSettings({ maxSteps: 1 });
  const thread = await createThread(h);
  h.lm.enqueueTool('Edit', { file_path: 'notes.txt', old_string: '苹果', new_string: '橙子' });
  h.lm.enqueue('已把 notes.txt 里的苹果改成橙子。');

  await send(h, thread.id, '把 notes.txt 里的苹果改成橙子。');
  const done = await h.runtime.agent.waitForIdle(thread.id, { timeoutMs: 6000 });
  const tools = done.events.filter((e) => e.type === 'tool');
  assert.deepEqual(tools.map((s) => [s.name, s.auto ? 'auto' : 'model', s.status]), [
    ['Read', 'auto', 'success'],
    ['Edit', 'model', 'success'],
  ]);
  assert.equal(fs.readFileSync(path.join(h.workspaceDir, 'notes.txt'), 'utf8'), '橙子\n');
  assert.ok(done.events.some((e) => e.type === 'notice' && /最多 1 个工具步骤/.test(e.content)));
  assert.equal(done.events.at(-1).type, 'assistant');
  assert.match(done.events.at(-1).content, /苹果改成橙子/);
});

test('maxSteps overflow reports skipped calls and tells the finalizer not to claim them', async (t) => {
  const h = await createHarness({ files: { 'a.txt': 'AAA', 'b.txt': 'BBB' } });
  t.after(() => h.close());
  h.runtime.updateSettings({ maxSteps: 1 });
  const thread = await createThread(h);
  h.lm.enqueue(
    '<tool_call>{"name":"Read","arguments":{"file_path":"a.txt"}}</tool_call>\n'
    + '<tool_call>{"name":"Read","arguments":{"file_path":"b.txt"}}</tool_call>',
  );
  h.lm.enqueue('已读取 a.txt。');

  await send(h, thread.id, '同时读取 a.txt 和 b.txt。');
  const done = await h.runtime.agent.waitForIdle(thread.id, { timeoutMs: 6000 });
  const tools = done.events.filter((e) => e.type === 'tool');
  assert.equal(tools.length, 1);
  assert.equal(tools[0].args.file_path, 'a.txt');
  const limitNotice = done.events.find((e) => e.type === 'notice' && /最多 1 个工具步骤/.test(e.content));
  assert.ok(limitNotice);
  assert.match(limitNotice.content, /剩余 1 个工具调用没有执行：Read/);
  const finalizerRequest = h.lm.requests[1].messages;
  assert.ok(finalizerRequest.some((m) => m.role === 'user' && /重要提示：.*剩余 1 个工具调用.*没有执行.*不要声称/.test(m.content)));
  assert.equal(done.events.at(-1).type, 'assistant');
});

test('reasoning overrun is flagged when the shared request budget starves the answer', async (t) => {
  const h = await createHarness();
  t.after(() => h.close());
  h.runtime.updateSettings({ maxOutputTokens: 300 });
  const thread = await createThread(h);
  h.lm.enqueue({ reasoning: '思'.repeat(500), content: '答'.repeat(250), reasoningChunkSize: 64, contentChunkSize: 64 });
  await send(h, thread.id, '请先思考再回答。');
  const done = await h.runtime.agent.waitForIdle(thread.id, { timeoutMs: 6000 });
  const model = done.events.find((e) => e.type === 'model');
  assert.equal(h.lm.requests[0].max_tokens, 600);
  assert.equal(model.finishReason, 'length');
  assert.equal(model.usage.reasoningTokens, 500);
  assert.equal(model.usage.outputTokens, 100);
  assert.deepEqual(model.budgetExceeded, ['reasoning']);
  assert.equal(done.events.at(-1).content.length, 100);
});
