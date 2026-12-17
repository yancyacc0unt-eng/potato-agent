import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import http from 'node:http';
import { fileURLToPath } from 'node:url';
import { createRuntime } from '../../src/runtime.mjs';

export const PROJECT_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..');

export function makeTempDir(prefix = 'potato-test-') {
  return fs.mkdtempSync(path.join(os.tmpdir(), prefix));
}

export function rmDir(dir) {
  try { fs.rmSync(dir, { recursive: true, force: true }); } catch {}
}

export async function startFakeLM({ model = 'fake-model' } = {}) {
  const queue = [];
  const requests = [];
  const server = http.createServer((req, res) => {
    const chunks = [];
    req.on('data', (c) => chunks.push(c));
    req.on('end', () => {
      const url = new URL(req.url, 'http://localhost');
      if (req.method === 'GET' && url.pathname === '/api/v1/models') {
        const body = JSON.stringify({
          models: [{
            type: 'llm', key: model, display_name: 'Fake Small Model', publisher: 'test', params_string: '2B',
            loaded_instances: [{ id: model, config: { context_length: 8192 } }],
            max_context_length: 8192,
          }],
        });
        res.writeHead(200, { 'content-type': 'application/json' });
        res.end(body);
        return;
      }
      if (req.method === 'POST' && url.pathname === '/v1/chat/completions') {
        let body;
        try { body = JSON.parse(Buffer.concat(chunks).toString('utf8')); } catch {
          res.writeHead(400, { 'content-type': 'application/json' });
          res.end(JSON.stringify({ error: { message: 'bad json' } }));
          return;
        }
        requests.push(body);
        const next = queue.shift();
        if (next === undefined) {
          res.writeHead(500, { 'content-type': 'application/json' });
          res.end(JSON.stringify({ error: { message: 'fake LM has no queued response' } }));
          return;
        }
        const content = typeof next === 'function' ? next(body) : next;
        if (typeof content !== 'string') {
          res.writeHead(500, { 'content-type': 'application/json' });
          res.end(JSON.stringify({ error: { message: 'fake LM handler returned no content' } }));
          return;
        }
        res.writeHead(200, { 'content-type': 'application/json' });
        res.end(JSON.stringify({
          id: 'chatcmpl-test', object: 'chat.completion', created: 0, model,
          choices: [{ index: 0, message: { role: 'assistant', content }, finish_reason: 'stop' }],
          usage: { prompt_tokens: 120, completion_tokens: 24, total_tokens: 144 },
        }));
        return;
      }
      res.writeHead(404, { 'content-type': 'application/json' });
      res.end(JSON.stringify({ error: 'not found' }));
    });
  });
  await new Promise((resolve, reject) => {
    server.once('error', reject);
    server.listen(0, '127.0.0.1', () => { server.off('error', reject); resolve(); });
  });
  const port = server.address().port;
  return {
    url: `http://127.0.0.1:${port}`,
    model,
    requests,
    enqueue(...items) { queue.push(...items); },
    enqueueTool(name, args = {}) { queue.push(`<tool_call>${JSON.stringify({ name, arguments: args })}</tool_call>`); },
    enqueueMany(count, text) { for (let i = 0; i < count; i++) queue.push(text); },
    get pending() { return queue.length; },
    async close() {
      await new Promise((resolve) => { server.closeAllConnections?.(); server.close(() => resolve()); });
    },
  };
}

export async function createHarness({ files = {}, token = 'unit-test-token' } = {}) {
  const root = makeTempDir('potato-harness-');
  const workspaceDir = path.join(root, 'workspace');
  const dataDir = path.join(root, 'data');
  fs.mkdirSync(workspaceDir, { recursive: true });
  for (const [rel, content] of Object.entries(files)) {
    const abs = path.join(workspaceDir, rel);
    fs.mkdirSync(path.dirname(abs), { recursive: true });
    fs.writeFileSync(abs, content, 'utf8');
  }
  const lm = await startFakeLM();
  const runtime = await createRuntime({
    rootDir: PROJECT_ROOT,
    dataDir,
    workspaceDir,
    port: 0,
    host: '127.0.0.1',
    token,
    silent: true,
  });
  runtime.updateSettings({ baseUrl: lm.url, model: lm.model, temperature: 0, maxOutputTokens: 400, maxSteps: 8 });
  const url = await runtime.listen({ port: 0, host: '127.0.0.1' });

  async function api(pathname, { method = 'GET', body, auth = true } = {}) {
    const headers = {};
    if (auth) headers['x-potato-token'] = runtime.token;
    if (body !== undefined) headers['content-type'] = 'application/json';
    const res = await fetch(`${url}${pathname}`, { method, headers, body: body === undefined ? undefined : JSON.stringify(body) });
    const text = await res.text();
    let data = null;
    try { data = text ? JSON.parse(text) : null; } catch { data = text; }
    return { status: res.status, data };
  }

  return {
    root, workspaceDir, dataDir, lm, runtime, url, api,
    async close() {
      await runtime.close();
      await lm.close();
      rmDir(root);
    },
  };
}

export async function waitFor(predicate, { timeoutMs = 8000, intervalMs = 25, message = 'condition timed out' } = {}) {
  const start = Date.now();
  while (Date.now() - start < timeoutMs) {
    const value = await predicate();
    if (value) return value;
    await new Promise((resolve) => setTimeout(resolve, intervalMs));
  }
  throw new Error(message);
}
