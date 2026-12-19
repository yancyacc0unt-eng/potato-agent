import test from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import { chatCompletion } from '../../src/lmstudio.mjs';

async function withServer(handler, run) {
  const server = http.createServer(handler);
  await new Promise((resolve, reject) => {
    server.once('error', reject);
    server.listen(0, '127.0.0.1', resolve);
  });
  try {
    await run(`http://127.0.0.1:${server.address().port}`);
  } finally {
    server.closeAllConnections();
    await new Promise((resolve) => server.close(resolve));
  }
}

function sendCompletion(res, text) {
  res.writeHead(200, { 'content-type': 'application/json' });
  res.end(JSON.stringify({ choices: [{ message: { content: text } }] }));
}

test('chat completion waits for a delayed response without imposing a timeout', async () => {
  await withServer((_req, res) => {
    setTimeout(() => sendCompletion(res, 'ok'), 8000);
  }, async (baseUrl) => {
    const result = await chatCompletion({
      baseUrl,
      model: 'test-model',
      messages: [{ role: 'user', content: 'test' }],
    });
    assert.equal(result.text, 'ok');
  });
});

test('chat completion retries once when the inference connection drops', async () => {
  let calls = 0;
  await withServer((req, res) => {
    calls += 1;
    req.resume();
    req.once('end', () => {
      if (calls === 1) res.destroy();
      else sendCompletion(res, 'recovered');
    });
  }, async (baseUrl) => {
    const result = await chatCompletion({
      baseUrl,
      model: 'test-model',
      messages: [{ role: 'user', content: 'test' }],
    });
    assert.equal(result.text, 'recovered');
    assert.equal(calls, 2);
  });
});

test('chat completion reports an interrupted inference request after one retry', async () => {
  let calls = 0;
  await withServer((req, res) => {
    calls += 1;
    req.resume();
    req.once('end', () => res.destroy());
  }, async (baseUrl) => {
    await assert.rejects(
      chatCompletion({
        baseUrl,
        model: 'test-model',
        messages: [{ role: 'user', content: 'test' }],
      }),
      (error) => {
        assert.equal(error.code, 'request_interrupted');
        assert.match(error.message, /推理请求中断/);
        assert.doesNotMatch(error.message, /无法连接 LM Studio/);
        return true;
      },
    );
    assert.equal(calls, 2);
  });
});

test('chat completion does not retry an intentional cancellation', async () => {
  const controller = new AbortController();
  let calls = 0;
  let markReceived;
  const received = new Promise((resolve) => { markReceived = resolve; });
  await withServer((req) => {
    calls += 1;
    req.resume();
    req.once('end', markReceived);
  }, async (baseUrl) => {
    const request = chatCompletion({
      baseUrl,
      model: 'test-model',
      messages: [{ role: 'user', content: 'test' }],
      signal: controller.signal,
    });
    await received;
    controller.abort();
    await assert.rejects(
      request,
      { name: 'AbortError' },
    );
    assert.equal(calls, 1);
  });
});
