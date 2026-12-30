import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createHarness, waitFor } from './helpers.mjs';
import { createRuntime, PROJECT_ROOT } from '../../src/runtime.mjs';

async function createThread(h, mode = 'review') {
  const res = await h.api('/api/threads', { method: 'POST', body: { mode } });
  assert.equal(res.status, 201, JSON.stringify(res.data));
  return res.data.thread;
}

function waitForStatus(h, id, status) {
  return waitFor(() => {
    const thread = h.runtime.store.getThread(id);
    return thread && thread.status === status ? thread : null;
  }, { message: `thread ${id} never reached status ${status}` });
}

async function send(h, id, content) {
  const res = await h.api(`/api/threads/${id}/messages`, { method: 'POST', body: { content } });
  assert.equal(res.status, 202, JSON.stringify(res.data));
  return res.data.thread;
}

test('HTTP security: token protection, CSP and bootstrap model discovery', async (t) => {
  const h = await createHarness();
  t.after(() => h.close());
  const page = await fetch(h.url + '/');
  assert.equal(page.status, 200);
  const html = await page.text();
  assert.match(html, /<meta name="potato-token" content="unit-test-token">/);
  assert.match(html, /id="setting-max-steps" type="number" min="1" max="256"/);
  assert.match(page.headers.get('content-security-policy'), /frame-ancestors 'none'/);
  assert.equal((await h.api('/api/bootstrap', { auth: false })).status, 401);
  const boot = await h.api('/api/bootstrap');
  assert.equal(boot.status, 200);
  assert.equal(boot.data.lm.ok, true);
  assert.equal(boot.data.lm.models[0].key, 'fake-model');
  assert.equal(boot.data.lm.models[0].loaded, true);
  assert.equal(boot.data.settings.model, 'fake-model');
  assert.equal(boot.data.limits.maxSteps, 256);
  assert.equal(boot.data.modes.length, 3);
  assert.equal((await h.api('/api/nope')).status, 404);
});

test('agent runs Read, records a clean transcript, and finishes with an answer', async (t) => {
  const h = await createHarness({ files: { 'notes.txt': '苹果派的做法\n准备苹果、面粉和糖。\n' } });
  t.after(() => h.close());
  const thread = await createThread(h, 'review');
  h.lm.enqueueTool('Read', { file_path: 'notes.txt' });
  h.lm.enqueue('notes.txt 写的是苹果派的做法，以及要准备苹果、面粉和糖。');
  await send(h, thread.id, '读取 notes.txt，告诉我里面写了什么。不要修改。');
  const done = await h.runtime.agent.waitForIdle(thread.id, { timeoutMs: 6000 });
  assert.equal(done.status, 'idle');
  const tools = done.events.filter((e) => e.type === 'tool');
  assert.equal(tools.length, 1);
  assert.equal(tools[0].name, 'Read');
  assert.equal(tools[0].status, 'success');
  assert.equal(tools[0].requiresApproval, false);
  const final = done.events[done.events.length - 1];
  assert.equal(final.type, 'assistant');
  assert.match(final.content, /苹果派/);
  assert.equal(h.lm.requests.length, 2);
  assert.equal(h.lm.requests[0].messages[0].role, 'system');
  assert.equal(h.lm.requests[0].messages.at(-1).role, 'user');
  assert.ok(h.lm.requests[1].messages.some((m) => m.role === 'tool' && m.name === 'Read' && m.content.includes('苹果派')));
  assert.equal(h.lm.requests[1].messages.at(-1).role, 'tool');
  assert.match(h.lm.requests[1].messages.at(-1).content, /\[应用提示\] Read 已成功/);
});

test('review mode waits for approval: reject does not write; approve writes and resumes', async (t) => {
  const h = await createHarness();
  t.after(() => h.close());
  const thread = await createThread(h, 'review');
  const target = path.join(h.workspaceDir, 'new.txt');

  h.lm.enqueueTool('Write', { file_path: 'new.txt', content: '第一行\n第二行' });
  await send(h, thread.id, '创建 new.txt，写入两行内容。');
  let waiting = await waitForStatus(h, thread.id, 'waiting_approval');
  const pending = waiting.events.find((e) => e.type === 'tool' && e.status === 'awaiting_approval');
  assert.ok(pending);
  assert.equal(pending.requiresApproval, true);
  assert.equal(pending.preview.kind, 'diff');
  assert.equal(fs.existsSync(target), false);

  h.lm.enqueue('好的，已取消创建 new.txt，没有修改任何文件。');
  const rejected = await h.api(`/api/threads/${thread.id}/reject`, { method: 'POST', body: { stepId: pending.id, reason: '不想创建' } });
  assert.equal(rejected.status, 200);
  let done = await h.runtime.agent.waitForIdle(thread.id, { timeoutMs: 6000 });
  assert.equal(fs.existsSync(target), false);
  assert.equal(done.events.find((e) => e.id === pending.id).status, 'denied');
  assert.match(done.events.at(-1).content, /取消/);

  h.lm.enqueueTool('Write', { file_path: 'new.txt', content: '第一行\n第二行' });
  await send(h, thread.id, '再试一次，创建 new.txt。');
  waiting = await waitForStatus(h, thread.id, 'waiting_approval');
  const pending2 = waiting.events.filter((e) => e.type === 'tool' && e.status === 'awaiting_approval').at(-1);
  h.lm.enqueue('已成功创建 new.txt，写入了两行。');
  const approved = await h.api(`/api/threads/${thread.id}/approve`, { method: 'POST', body: { stepId: pending2.id } });
  assert.equal(approved.status, 200);
  done = await h.runtime.agent.waitForIdle(thread.id, { timeoutMs: 6000 });
  assert.equal(fs.readFileSync(target, 'utf8'), '第一行\n第二行');
  assert.equal(done.events.find((e) => e.id === pending2.id).status, 'success');
  assert.match(done.events.at(-1).content, /已成功创建/);
});

test('workspace-write auto-executes file tools, but PowerShell still waits for approval', async (t) => {
  const h = await createHarness();
  t.after(() => h.close());
  const thread = await createThread(h, 'workspace');
  h.lm.enqueueTool('Write', { file_path: 'auto.txt', content: '自动写入' });
  h.lm.enqueue('已创建 auto.txt。');
  await send(h, thread.id, '创建 auto.txt。');
  let done = await h.runtime.agent.waitForIdle(thread.id, { timeoutMs: 6000 });
  assert.equal(fs.readFileSync(path.join(h.workspaceDir, 'auto.txt'), 'utf8'), '自动写入');
  assert.equal(done.events.find((e) => e.type === 'tool').requiresApproval, false);

  h.lm.enqueueTool('PowerShell', { command: 'Get-ChildItem | Select-Object -First 2' });
  await send(h, thread.id, '列出工作区里的文件。');
  const waiting = await waitForStatus(h, thread.id, 'waiting_approval');
  const step = waiting.events.find((e) => e.type === 'tool' && e.status === 'awaiting_approval');
  assert.equal(step.name, 'PowerShell');
  assert.equal(step.preview.kind, 'command');
  assert.match(step.preview.warning || '', /PowerShell/);
  h.lm.enqueue('PowerShell 已列出文件。');
  await h.api(`/api/threads/${thread.id}/approve`, { method: 'POST', body: { stepId: step.id } });
  done = await h.runtime.agent.waitForIdle(thread.id, { timeoutMs: 8000 });
  assert.equal(done.events.find((e) => e.id === step.id).status, 'success');
  assert.match(done.events.find((e) => e.id === step.id).result.modelContent, /auto\.txt/);
});

test('repeated successful tool calls are allowed and count toward maxSteps', async (t) => {
  const h = await createHarness({ files: { 'a.txt': 'AAA' } });
  t.after(() => h.close());
  const thread = await createThread(h, 'workspace');
  h.lm.enqueue(`<tool_call>{"name":"Read","arguments":{"file_path":"a.txt"}}</tool_call>\n<tool_call>{"name":"Read","arguments":{"file_path":"a.txt"}}</tool_call>`);
  h.lm.enqueueTool('Read', { file_path: 'a.txt' });
  h.lm.enqueue('a.txt 的内容是 AAA。');
  await send(h, thread.id, '读取 a.txt 并告诉我内容。');
  const done = await h.runtime.agent.waitForIdle(thread.id, { timeoutMs: 6000 });
  const tools = done.events.filter((e) => e.type === 'tool');
  assert.equal(tools.length, 3, 'both calls in the first reply and the later repeat must all execute');
  assert.ok(tools.every((s) => s.status === 'success'));
  assert.ok(tools.every((s) => s.name === 'Read'));
  assert.equal(h.lm.requests.length, 3);
  assert.match(done.events.at(-1).content, /AAA/);
  assert.equal(done.events.some((e) => e.type === 'notice' && /重复|停止继续调用工具/.test(e.content)), false);
});

test('a known tool with bad arguments is reported back to the model as a failed step', async (t) => {
  const h = await createHarness({ files: { 'notes.txt': '苹果派' } });
  t.after(() => h.close());
  const thread = await createThread(h, 'workspace');
  h.lm.enqueueTool('Edit', { file_path: 'notes.txt', new_string: '橙子' });
  h.lm.enqueueTool('Read', { file_path: 'notes.txt' });
  h.lm.enqueue('文件里写的是苹果派。');
  await send(h, thread.id, '看看 notes.txt 写了什么。');
  const done = await h.runtime.agent.waitForIdle(thread.id, { timeoutMs: 6000 });
  const steps = done.events.filter((e) => e.type === 'tool');
  assert.equal(steps[0].status, 'error');
  assert.match(steps[0].result.modelContent, /old_string/);
  assert.equal(steps[1].name, 'Read');
  assert.equal(steps[1].status, 'success');
  assert.equal(fs.readFileSync(path.join(h.workspaceDir, 'notes.txt'), 'utf8'), '苹果派');
  const secondRequest = h.lm.requests[1].messages;
  assert.ok(secondRequest.some((m) => m.role === 'tool' && m.name === 'Edit' && m.content.includes('old_string')));
});

test('when the model calls Edit before Read, the harness auto-reads and lets it retry safely', async (t) => {
  const h = await createHarness({ files: { 'notes.txt': '苹果派\n苹果很甜\n' } });
  t.after(() => h.close());
  const thread = await createThread(h, 'workspace');
  const edit = { file_path: 'notes.txt', old_string: '苹果', new_string: '橙子', replace_all: true };
  h.lm.enqueueTool('Edit', edit);
  h.lm.enqueue('已将 notes.txt 里的苹果全部改成橙子。');
  await send(h, thread.id, '把 notes.txt 里的「苹果」都改成「橙子」。');
  const done = await h.runtime.agent.waitForIdle(thread.id, { timeoutMs: 6000 });
  const steps = done.events.filter((e) => e.type === 'tool');
  assert.equal(steps.length, 2);
  assert.equal(steps[0].name, 'Read');
  assert.equal(steps[0].auto, true);
  assert.equal(steps[0].status, 'success');
  assert.equal(steps[1].name, 'Edit');
  assert.equal(steps[1].status, 'success');
  assert.equal(fs.readFileSync(path.join(h.workspaceDir, 'notes.txt'), 'utf8'), '橙子派\n橙子很甜\n');
  assert.ok(done.events.some((e) => e.type === 'notice' && /已自动读取/.test(e.content)));
  assert.equal(h.lm.requests.length, 2);
  assert.match(h.lm.requests[1].messages.at(-1).content, /修改已成功保存/);
});

test('the harness fixes a forgotten replace_all only when the task explicitly says all', async (t) => {
  const h = await createHarness({ files: { 'notes.txt': '苹果派\n苹果很甜\n' } });
  t.after(() => h.close());
  const thread = await createThread(h, 'workspace');
  h.lm.enqueueTool('Edit', { file_path: 'notes.txt', old_string: '苹果', new_string: '橙子', replace_all: false });
  h.lm.enqueue('已将两个苹果都改成橙子。');
  await send(h, thread.id, '把 notes.txt 里的「苹果」都改成「橙子」。');
  const done = await h.runtime.agent.waitForIdle(thread.id, { timeoutMs: 6000 });
  const steps = done.events.filter((e) => e.type === 'tool');
  assert.equal(steps.length, 2);
  assert.equal(steps[1].name, 'Edit');
  assert.equal(steps[1].status, 'success');
  assert.equal(steps[1].args.replace_all, true);
  assert.equal(fs.readFileSync(path.join(h.workspaceDir, 'notes.txt'), 'utf8'), '橙子派\n橙子很甜\n');
  assert.ok(done.events.some((e) => e.type === 'notice' && /replace_all 自动设为 true/.test(e.content)));
});

test('the harness retries a fabricated tool claim and fills a missing LoadSkill name from the task', async (t) => {
  const h = await createHarness({ files: { 'a.txt': 'hello' } });
  t.after(() => h.close());
  const createdSkill = await h.api('/api/skills', {
    method: 'POST',
    body: { name: '回答格式', description: '统一回答开头', content: '## 要求\n最终回答只写：已按格式完成：<一句中文概括>。' },
  });
  assert.equal(createdSkill.status, 201);
  const thread = await createThread(h, 'review');
  h.lm.enqueue('PowerShell 已执行：\nPS C:\\workspace> Get-ChildItem\na.txt');
  h.lm.enqueueTool('LoadSkill', {});
  h.lm.enqueue('已按格式完成：测试通过。');
  await send(h, thread.id, '请加载「回答格式」Skill，并按照它的要求告诉我：测试通过。');
  const done = await h.runtime.agent.waitForIdle(thread.id, { timeoutMs: 6000 });
  const steps = done.events.filter((e) => e.type === 'tool');
  assert.equal(steps.length, 1);
  assert.equal(steps[0].name, 'LoadSkill');
  assert.equal(steps[0].status, 'success');
  assert.deepEqual(steps[0].args, { name: '回答格式' });
  assert.match(done.events.at(-1).content, /^已按格式完成：/);
  assert.equal(h.lm.requests.length, 3);
  assert.match(h.lm.requests[1].messages.at(-1).content, /还没有调用任何工具/);
  assert.match(h.lm.requests[2].messages[0].content, /## 要求/);
  assert.ok(done.events.some((e) => e.type === 'notice' && /自动补全 Skill 名称/.test(e.content)));
});

test('cancel while waiting for approval closes the pending action and never writes', async (t) => {
  const h = await createHarness();
  t.after(() => h.close());
  const thread = await createThread(h, 'review');
  h.lm.enqueueTool('Write', { file_path: 'never.txt', content: 'no' });
  await send(h, thread.id, '创建 never.txt。');
  const waiting = await waitForStatus(h, thread.id, 'waiting_approval');
  const step = waiting.events.find((e) => e.type === 'tool');
  const cancel = await h.api(`/api/threads/${thread.id}/cancel`, { method: 'POST', body: {} });
  assert.equal(cancel.status, 200);
  const done = await h.runtime.agent.waitForIdle(thread.id, { timeoutMs: 6000 });
  assert.equal(fs.existsSync(path.join(h.workspaceDir, 'never.txt')), false);
  assert.equal(done.events.find((e) => e.id === step.id).status, 'cancelled');
  assert.ok(done.events.some((e) => e.type === 'notice' && /任务已停止/.test(e.content)));
  const stale = await h.api(`/api/threads/${thread.id}/approve`, { method: 'POST', body: { stepId: step.id } });
  assert.equal(stale.status, 409);
});

test('Skills API and settings API work and settings cannot be changed during a pending approval', async (t) => {
  const h = await createHarness();
  t.after(() => h.close());
  const created = await h.api('/api/skills', { method: 'POST', body: { name: '总结助手', description: '把内容总结成三点', content: '## 步骤\n用三个要点总结。' } });
  assert.equal(created.status, 201);
  assert.equal(created.data.skill.name, '总结助手');
  const list = await h.api('/api/skills');
  assert.equal(list.data.skills.length, 1);

  const updated = await h.api(`/api/skills/${created.data.skill.id}`, { method: 'PUT', body: { name: '总结助手', description: '更新说明', content: '更新内容' } });
  assert.equal(updated.status, 200);
  assert.equal(updated.data.skill.description, '更新说明');
  assert.equal((await h.api('/api/settings', { method: 'PATCH', body: { maxSteps: 257 } })).status, 400);
  assert.equal((await h.api('/api/settings', { method: 'PATCH', body: { workspace: path.join(h.root, 'missing') } })).status, 400);

  const thread = await createThread(h, 'review');
  h.lm.enqueueTool('Write', { file_path: 'x.txt', content: 'x' });
  await send(h, thread.id, '创建 x.txt。');
  await waitForStatus(h, thread.id, 'waiting_approval');
  assert.equal((await h.api('/api/settings', { method: 'PATCH', body: { temperature: 0.2 } })).status, 409);
  assert.equal((await h.api(`/api/threads/${thread.id}`, { method: 'PATCH', body: { mode: 'trusted' } })).status, 409);
  const removed = await h.api(`/api/skills/${created.data.skill.id}`, { method: 'DELETE' });
  assert.equal(removed.status, 200);
  assert.equal((await h.api('/api/skills')).data.skills.length, 0);
});

test('startup recovery cancels stale pending actions and never executes them', async (t) => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'potato-recovery-'));
  const dataDir = path.join(root, 'data');
  const workspaceDir = path.join(root, 'workspace');
  fs.mkdirSync(workspaceDir, { recursive: true });
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));

  const first = await createRuntime({ rootDir: PROJECT_ROOT, dataDir, workspaceDir, port: 0, token: 'a' });
  const thread = first.store.createThread({ mode: 'review' });
  thread.events.push({ id: 'evt_u', type: 'user', turnId: 'turn_old', content: '创建旧文件', createdAt: new Date().toISOString() });
  thread.events.push({
    id: 'step_old', type: 'tool', turnId: 'turn_old', name: 'Write', args: { file_path: 'old.txt' },
    status: 'awaiting_approval', requiresApproval: true, summary: '创建文件 old.txt', preview: null, result: null,
    error: null, createdAt: new Date().toISOString(), startedAt: null, finishedAt: null,
  });
  thread.events.push({
    id: 'evt_model_stream', type: 'model', turnId: 'turn_old', purpose: 'agent',
    content: '部分输出', reasoning: '部分思考', finishReason: null, usage: null,
    budget: { reasoning: 650, output: 650, request: 1300 }, durationMs: 0, streaming: true,
    createdAt: new Date().toISOString(),
  });
  thread.status = 'waiting_approval';
  thread.pendingStepId = 'step_old';
  thread.activeRunId = 'run_old';
  first.store.save();

  const second = await createRuntime({ rootDir: PROJECT_ROOT, dataDir, workspaceDir, port: 0, token: 'b' });
  try {
    const recovered = second.store.getThread(thread.id);
    assert.equal(recovered.status, 'idle');
    assert.equal(recovered.pendingStepId, null);
    assert.equal(recovered.activeRunId, null);
    assert.equal(recovered.events.find((e) => e.id === 'step_old').status, 'cancelled');
    const interruptedModel = recovered.events.find((e) => e.id === 'evt_model_stream');
    assert.equal(interruptedModel.streaming, false);
    assert.equal(!!interruptedModel.cancelled, false);
    assert.equal(interruptedModel.finishReason, 'interrupted');
    assert.match(interruptedModel.error, /应用退出/);
    assert.equal(interruptedModel.content, '部分输出');
    assert.ok(recovered.events.some((e) => e.type === 'notice' && /上次退出时任务被中断/.test(e.content)));
    assert.equal(fs.existsSync(path.join(workspaceDir, 'old.txt')), false);
  } finally {
    await second.close();
    await first.close();
  }
});
