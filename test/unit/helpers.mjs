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

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

function splitTextForStream(text, chunkSize) {
  const s = String(text ?? '');
  const size = Math.max(1, Number(chunkSize) || 128);
  const chunks = [];
  for (let i = 0; i < s.length; i += size) chunks.push(s.slice(i, i + size));
  return chunks;
}

function fakeScriptChunks(script) {
  if (Array.isArray(script.chunks)) {
    return script.chunks.map((item) => {
      if (typeof item === 'string') return { channel: 'content', text: item };
      return {
        channel: item?.channel === 'reasoning' ? 'reasoning' : 'content',
        text: String(item?.text ?? ''),
        delayMs: item?.delayMs,
      };
    });
  }
  const reasoningChunks = Array.isArray(script.reasoningChunks)
    ? script.reasoningChunks
    : splitTextForStream(script.reasoning ?? '', script.reasoningChunkSize);
  const contentChunks = Array.isArray(script.contentChunks)
    ? script.contentChunks
    : splitTextForStream(script.content ?? '', script.contentChunkSize);
  return [
    ...reasoningChunks.map((text) => ({ channel: 'reasoning', text: String(text) })),
    ...contentChunks.map((text) => ({ channel: 'content', text: String(text) })),
  ];
}

// The fake model counts one UTF-16 code unit as one token. That makes the
// streaming/length tests completely deterministic: max_tokens and usage are
// measured in characters, so they can exercise long reasoning and long content
// without a real tokenizer.
function applyFakeTokenBudget(chunks, maxTokens, honor = true) {
  if (!honor || !Number.isFinite(maxTokens) || maxTokens <= 0) return { chunks, truncated: false };
  let remaining = Math.floor(maxTokens);
  const out = [];
  let truncated = false;
  for (const chunk of chunks) {
    if (remaining <= 0) { truncated = true; break; }
    const text = chunk.text;
    if (text.length <= remaining) {
      out.push(chunk);
      remaining -= text.length;
    } else {
      if (remaining > 0) out.push({ ...chunk, text: text.slice(0, remaining) });
      remaining = 0;
      truncated = true;
      break;
    }
  }
  return { chunks: out, truncated };
}

function buildFakeUsage(streamedChunks, script) {
  const reasoningText = streamedChunks.filter((c) => c.channel === 'reasoning').map((c) => c.text).join('');
  const contentText = streamedChunks.filter((c) => c.channel === 'content').map((c) => c.text).join('');
  const reasoningTokens = Number.isFinite(script.reasoningTokens) ? script.reasoningTokens : reasoningText.length;
  const outputTokens = Number.isFinite(script.outputTokens) ? script.outputTokens : contentText.length;
  const promptTokens = Number.isFinite(script.promptTokens) ? script.promptTokens : 120;
  return {
    prompt_tokens: promptTokens,
    completion_tokens: reasoningTokens + outputTokens,
    total_tokens: promptTokens + reasoningTokens + outputTokens,
    completion_tokens_details: { reasoning_tokens: reasoningTokens },
    ...(script.usage || {}),
  };
}

export async function startFakeLM({ model = 'fake-model' } = {}) {
  const queue = [];
  const requests = [];

  const handleRequest = async (req, res, rawChunks) => {
    const url = new URL(req.url, 'http://localhost');
    if (req.method === 'GET' && url.pathname === '/api/v1/models') {
      res.writeHead(200, { 'content-type': 'application/json' });
      res.end(JSON.stringify({
        models: [{
          type: 'llm', key: model, display_name: 'Fake Small Model', publisher: 'test', params_string: '2B',
          loaded_instances: [{ id: model, config: { context_length: 8192 } }],
          max_context_length: 8192,
        }],
      }));
      return;
    }
    if (req.method !== 'POST' || url.pathname !== '/v1/chat/completions') {
      res.writeHead(404, { 'content-type': 'application/json' });
      res.end(JSON.stringify({ error: 'not found' }));
      return;
    }
    let body;
    try { body = JSON.parse(Buffer.concat(rawChunks).toString('utf8')); } catch {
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
    try {
      const raw = typeof next === 'function' ? next(body) : next;
      const script = typeof raw === 'string' ? { content: raw } : raw;
      if (!script || typeof script !== 'object') throw new Error('fake LM handler returned no content');
      const allChunks = fakeScriptChunks(script);
      const requestedMax = Number(body.max_tokens);
      const limited = script.honorMaxTokens === false
        ? { chunks: allChunks, truncated: false }
        : applyFakeTokenBudget(allChunks, requestedMax);
      const streamed = limited.chunks;
      const reasoningText = streamed.filter((c) => c.channel === 'reasoning').map((c) => c.text).join('');
      const contentText = streamed.filter((c) => c.channel === 'content').map((c) => c.text).join('');
      const reasoningField = script.reasoningField === 'reasoning' ? 'reasoning' : 'reasoning_content';
      const finishReason = limited.truncated ? 'length' : (script.finishReason || 'stop');
      const usage = buildFakeUsage(streamed, script);

      if (body.stream !== true) {
        const message = { role: 'assistant', content: contentText };
        if (reasoningText) message[reasoningField] = reasoningText;
        res.writeHead(200, { 'content-type': 'application/json' });
        res.end(JSON.stringify({
          id: 'chatcmpl-test', object: 'chat.completion', created: 0, model,
          choices: [{ index: 0, message, finish_reason: finishReason }],
          usage,
        }));
        return;
      }

      res.writeHead(200, { 'content-type': 'text/event-stream; charset=utf-8', 'cache-control': 'no-cache' });
      res.flushHeaders?.();
      let closed = false;
      res.on('close', () => { closed = true; });
      res.on('error', () => { closed = true; });
      const send = (payload) => {
        if (closed || res.writableEnded || res.destroyed) return false;
        res.write(`data: ${JSON.stringify(payload)}\n\n`);
        return true;
      };
      const base = { id: 'chatcmpl-test', object: 'chat.completion.chunk', created: 0, model };
      if (script.initialDelayMs) await sleep(script.initialDelayMs);
      for (const chunk of streamed) {
        const delayMs = chunk.delayMs ?? script.chunkDelayMs ?? script.delayMs ?? 0;
        if (delayMs > 0) await sleep(delayMs);
        if (closed) return;
        const delta = chunk.channel === 'reasoning'
          ? { [reasoningField]: chunk.text }
          : { content: chunk.text };
        send({ ...base, choices: [{ index: 0, delta, finish_reason: null }] });
      }
      if (script.closeWithoutFinish) {
        if (!closed) res.end();
        return;
      }
      if (script.finishDelayMs) await sleep(script.finishDelayMs);
      if (closed) return;
      send({ ...base, choices: [{ index: 0, delta: {}, finish_reason: finishReason }] });
      send({ ...base, choices: [], usage });
      if (!closed && !res.writableEnded) res.write('data: [DONE]\n\n');
      if (!closed) res.end();
    } catch (error) {
      if (!res.headersSent) {
        res.writeHead(500, { 'content-type': 'application/json' });
        res.end(JSON.stringify({ error: { message: error?.message || 'fake LM failed' } }));
      } else {
        try { res.end(); } catch {}
      }
    }
  };

  const server = http.createServer((req, res) => {
    const chunks = [];
    req.on('data', (c) => chunks.push(c));
    req.on('end', () => { void handleRequest(req, res, chunks); });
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
    enqueueTool(name, args = {}, options = {}) {
      queue.push({ content: `<tool_call>${JSON.stringify({ name, arguments: args })}</tool_call>`, ...options });
    },
    enqueueReasoning(reasoning, content, options = {}) {
      queue.push({ reasoning, content, ...options });
    },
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
