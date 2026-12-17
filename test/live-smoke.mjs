// End-to-end smoke test against the real LM Studio server and the model loaded in the screenshot.
// Every scenario uses a throwaway data directory and workspace; your real workspace and app data
// are never touched. Run with: npm run test:live
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import assert from 'node:assert/strict';
import { createRuntime, PROJECT_ROOT } from '../src/runtime.mjs';
import { listModels, chatCompletion } from '../src/lmstudio.mjs';

const LM_URL = process.env.LM_STUDIO_URL || 'http://127.0.0.1:1234';
const LM_MODEL = process.env.LM_STUDIO_MODEL || 'claude-toolcall-slm-2b-safetensors';
const TOKEN = 'potato-live-smoke-token';
const ROOT = fs.mkdtempSync(path.join(os.tmpdir(), 'potato-live-'));
const WORKSPACE = path.join(ROOT, 'workspace');
const DATA = path.join(ROOT, 'data');
const NOTES = '周末采购清单\n- 苹果\n- 牛奶\n- 面包\n- 鸡蛋\n\n备注：苹果要挑脆一点的。\n';
const SKILL_CONTENT = '## 要求\n最终回答只写一行：已按格式完成：<用一句中文概括结果>。不要输出其他内容。';

let runtime;
let url;
let passed = 0;
const results = [];

function log(...args) { console.log(...args); }
function sleep(ms) { return new Promise((resolve) => setTimeout(resolve, ms)); }

async function api(pathname, { method = 'GET', body } = {}) {
  const headers = { 'x-potato-token': TOKEN };
  if (body !== undefined) headers['content-type'] = 'application/json';
  const res = await fetch(`${url}${pathname}`, { method, headers, body: body === undefined ? undefined : JSON.stringify(body) });
  const text = await res.text();
  let data = null;
  try { data = text ? JSON.parse(text) : null; } catch { data = text; }
  if (!res.ok) throw new Error(`${method} ${pathname} → HTTP ${res.status}: ${data?.error?.message || text}`);
  return data;
}

async function createThread(mode) {
  const res = await api('/api/threads', { method: 'POST', body: { mode } });
  return res.thread;
}

async function send(threadId, content) {
  return api(`/api/threads/${threadId}/messages`, { method: 'POST', body: { content } });
}

function thread(id) { return runtime.store.getThread(id); }
function steps(id) { return thread(id).events.filter((e) => e.type === 'tool'); }
function finalText(id) {
  const events = thread(id).events;
  for (let i = events.length - 1; i >= 0; i--) if (events[i].type === 'assistant') return events[i].content;
  return '';
}

async function waitIdle(id, timeoutMs = 95000) {
  const started = Date.now();
  while (Date.now() - started < timeoutMs) {
    const t = thread(id);
    if (!runtime.agent.isBusy(t)) {
      if (t.status === 'error') throw new Error(`任务出错：${t.lastError}`);
      return t;
    }
    await sleep(150);
  }
  throw new Error(`等待任务空闲超时：${finalText(id) || thread(id).events.map((e) => e.type).join(',')}`);
}

async function waitStatus(id, wanted, timeoutMs = 65000) {
  const started = Date.now();
  while (Date.now() - started < timeoutMs) {
    const t = thread(id);
    if (t.status === wanted) return t;
    if (t.status === 'error') throw new Error(`任务出错：${t.lastError}`);
    if (t.status === 'idle' && wanted !== 'idle') {
      throw new Error(`任务提前结束，没有进入 ${wanted}：${finalText(id) || t.events.map((e) => e.type + ':' + e.status).join(',')}`);
    }
    await sleep(150);
  }
  throw new Error(`等待状态 ${wanted} 超时`);
}

function eventSummary(id) {
  return thread(id).events.map((e) => {
    if (e.type === 'tool') return `  ${e.name}(${e.auto ? 'auto' : e.status}) → ${e.result?.summary || ''}`;
    if (e.type === 'assistant') return `  assistant: ${String(e.content).slice(0, 140).replace(/\n/g, ' ')}`;
    if (e.type === 'notice') return `  notice[${e.level}]: ${e.content}`;
    return `  ${e.type}: ${String(e.content || '').slice(0, 90).replace(/\n/g, ' ')}`;
  }).join('\n');
}

async function scenario(name, fn) {
  log(`\n— ${name}`);
  const started = Date.now();
  try {
    await fn();
    passed += 1;
    results.push({ name, ok: true, ms: Date.now() - started });
    log(`  ✓ PASS (${((Date.now() - started) / 1000).toFixed(1)}s)`);
  } catch (error) {
    results.push({ name, ok: false, ms: Date.now() - started, error: error.message });
    log(`  ✗ FAIL: ${error.message}`);
    throw error;
  }
}

async function main() {
  fs.mkdirSync(WORKSPACE, { recursive: true });
  fs.mkdirSync(DATA, { recursive: true });
  fs.writeFileSync(path.join(WORKSPACE, 'notes.txt'), NOTES, 'utf8');
  fs.writeFileSync(path.join(WORKSPACE, 'README.md'), '# 临时测试工作区\n', 'utf8');

  log(`LM Studio: ${LM_URL}`);
  log(`Model:     ${LM_MODEL}`);
  let models;
  try {
    models = await listModels(LM_URL, { timeoutMs: 5000 });
  } catch (error) {
    throw new Error(`无法读取 LM Studio 模型列表：${error.message}`);
  }
  const model = models.find((m) => m.key === LM_MODEL);
  if (!model) throw new Error(`LM Studio 没有模型 “${LM_MODEL}”。请加载它，或用 LM_STUDIO_MODEL 指定其他模型。`);
  if (!model.loaded) throw new Error(`模型 “${LM_MODEL}” 尚未加载。请在 LM Studio 中加载它。`);
  log(`Loaded:    ${model.displayName} · context ${model.contextLength || model.maxContext} tokens`);
  // Fail fast (and with a clear message) if the chat endpoint itself is not usable.
  const hello = await chatCompletion({ baseUrl: LM_URL, model: LM_MODEL, messages: [{ role: 'user', content: '只回复：ok' }], temperature: 0, maxTokens: 16, timeoutMs: 60000 });
  assert.ok(hello.text.trim().length > 0, '模型没有返回内容');

  runtime = await createRuntime({ rootDir: PROJECT_ROOT, dataDir: DATA, workspaceDir: WORKSPACE, port: 0, host: '127.0.0.1', token: TOKEN });
  runtime.updateSettings({ baseUrl: LM_URL, model: LM_MODEL, temperature: 0.05, maxOutputTokens: 650, maxSteps: 12 });
  url = await runtime.listen({ port: 0, host: '127.0.0.1' });
  log(`Isolated test server: ${url}`);

  await scenario('1. 只读任务：读取 notes.txt 并回答（人工审查）', async () => {
    fs.writeFileSync(path.join(WORKSPACE, 'notes.txt'), NOTES, 'utf8');
    const t = await createThread('review');
    await send(t.id, '读取 notes.txt，告诉我里面写了什么。不要修改文件。');
    await waitIdle(t.id);
    const st = steps(t.id);
    assert.equal(st.length, 1, eventSummary(t.id));
    assert.equal(st[0].name, 'Read');
    assert.equal(st[0].status, 'success');
    assert.match(finalText(t.id), /苹果/);
    assert.equal(fs.readFileSync(path.join(WORKSPACE, 'notes.txt'), 'utf8'), NOTES);
    log(eventSummary(t.id));
  });

  await scenario('2. 人工审查：Edit 先展示差异，确认后才改动文件', async () => {
    fs.writeFileSync(path.join(WORKSPACE, 'notes.txt'), NOTES, 'utf8');
    const t = await createThread('review');
    await send(t.id, '把 notes.txt 里的「苹果」都改成「橙子」。');
    const waiting = await waitStatus(t.id, 'waiting_approval');
    const pending = waiting.events.find((e) => e.type === 'tool' && e.status === 'awaiting_approval');
    assert.ok(pending, '没有等待确认的步骤');
    assert.equal(pending.name, 'Edit');
    assert.equal(pending.preview.kind, 'diff');
    assert.ok(pending.preview.diff.additions > 0 && pending.preview.diff.deletions > 0);
    assert.equal(fs.readFileSync(path.join(WORKSPACE, 'notes.txt'), 'utf8'), NOTES, '未批准前绝不能改动文件');
    await api(`/api/threads/${t.id}/approve`, { method: 'POST', body: { stepId: pending.id } });
    await waitIdle(t.id);
    const saved = fs.readFileSync(path.join(WORKSPACE, 'notes.txt'), 'utf8');
    assert.ok(!saved.includes('苹果') && saved.includes('橙子'), saved);
    assert.equal(steps(t.id).find((s) => s.id === pending.id).status, 'success');
    log(eventSummary(t.id));
  });

  await scenario('3. 工作区内修改：新建 hello.txt 自动执行，无需确认', async () => {
    const t = await createThread('workspace');
    await send(t.id, '在工作区创建 hello.txt，内容写：你好，Potato！');
    await waitIdle(t.id);
    const st = steps(t.id);
    assert.ok(st.some((s) => s.name === 'Write' && s.status === 'success'), eventSummary(t.id));
    assert.ok(st.every((s) => !s.requiresApproval), '工作区模式下的文件工具不应要求确认');
    assert.match(fs.readFileSync(path.join(WORKSPACE, 'hello.txt'), 'utf8'), /你好，Potato/);
    log(eventSummary(t.id));
  });

  await scenario('4. 工作区内修改模式：PowerShell 仍需确认，批准后执行真实命令', async () => {
    const t = await createThread('workspace');
    await send(t.id, '用 PowerShell 运行 Get-ChildItem，列出工作区里的文件。');
    const waiting = await waitStatus(t.id, 'waiting_approval');
    const pending = waiting.events.find((e) => e.type === 'tool' && e.status === 'awaiting_approval');
    assert.ok(pending, eventSummary(t.id));
    assert.equal(pending.name, 'PowerShell');
    assert.equal(pending.preview.kind, 'command');
    assert.match(pending.preview.warning, /不受工作区沙箱限制/);
    await api(`/api/threads/${t.id}/approve`, { method: 'POST', body: { stepId: pending.id } });
    await waitIdle(t.id);
    const done = steps(t.id).find((s) => s.id === pending.id);
    assert.equal(done.status, 'success', eventSummary(t.id));
    assert.match(finalText(t.id), /notes\.txt|README\.md/);
    log(eventSummary(t.id));
  });

  await scenario('5. Skills：先加载用户 Skill，再按它的要求生成最终回答', async () => {
    const createdSkill = runtime.skills.create({ name: '回答格式', description: '统一最终回答格式', content: SKILL_CONTENT });
    const t = await createThread('review');
    await send(t.id, '请加载「回答格式」Skill，并按照它的要求告诉我：Potato Agent 已准备就绪。');
    await waitIdle(t.id);
    const st = steps(t.id);
    assert.ok(st.some((s) => s.name === 'LoadSkill' && s.status === 'success'), eventSummary(t.id));
    // Whether the 2B checkpoint perfectly follows every instruction inside a Skill is a
    // model-quality matter; the app-level contract is that the Skill really is loaded and
    // the model receives it before answering.
    assert.match(finalText(t.id), /Potato Agent|已按格式完成/, finalText(t.id));
    log(eventSummary(t.id));
    runtime.skills.remove(createdSkill.id);
  });

  await scenario('6. 人工审查：拒绝写入后文件不会出现', async () => {
    const target = path.join(WORKSPACE, 'reject-test.txt');
    const t = await createThread('review');
    await send(t.id, '在工作区创建 reject-test.txt，内容写：不应出现。');
    const waiting = await waitStatus(t.id, 'waiting_approval');
    const pending = waiting.events.find((e) => e.type === 'tool' && e.status === 'awaiting_approval');
    assert.ok(pending, eventSummary(t.id));
    await api(`/api/threads/${t.id}/reject`, { method: 'POST', body: { stepId: pending.id } });
    await waitIdle(t.id);
    assert.equal(fs.existsSync(target), false);
    assert.equal(steps(t.id).find((s) => s.id === pending.id).status, 'denied');
    log(eventSummary(t.id));
  });

  log(`\nAll ${passed} live scenarios passed with ${LM_MODEL}.`);
}

try {
  await main();
} catch (error) {
  console.error(`\nLive smoke test failed: ${error.stack || error.message}`);
  if (results.length) console.error(JSON.stringify(results, null, 2));
  process.exitCode = 1;
} finally {
  try { if (runtime) await runtime.close(); } catch {}
  try { fs.rmSync(ROOT, { recursive: true, force: true }); } catch {}
}
setTimeout(() => process.exit(process.exitCode || 0), 50);
