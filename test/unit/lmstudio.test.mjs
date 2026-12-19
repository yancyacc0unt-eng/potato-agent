import test from 'node:test';
import assert from 'node:assert/strict';
import { chatCompletion } from '../../src/lmstudio.mjs';

test('chat completion does not impose a response timeout', async () => {
  const originalFetch = globalThis.fetch;
  let requestOptions;
  globalThis.fetch = async (_url, options) => {
    requestOptions = options;
    return new Response(JSON.stringify({ choices: [{ message: { content: 'ok' } }] }), {
      status: 200,
      headers: { 'content-type': 'application/json' },
    });
  };
  try {
    const result = await chatCompletion({
      baseUrl: 'http://127.0.0.1:1234',
      model: 'test-model',
      messages: [{ role: 'user', content: 'test' }],
    });
    assert.equal(result.text, 'ok');
    assert.equal(requestOptions.signal, undefined);
  } finally {
    globalThis.fetch = originalFetch;
  }
});

test('chat completion retries once when the inference connection drops', async () => {
  const originalFetch = globalThis.fetch;
  let calls = 0;
  globalThis.fetch = async () => {
    calls += 1;
    if (calls === 1) throw new TypeError('socket disconnected');
    return new Response(JSON.stringify({ choices: [{ message: { content: 'recovered' } }] }), {
      status: 200,
      headers: { 'content-type': 'application/json' },
    });
  };
  try {
    const result = await chatCompletion({
      baseUrl: 'http://127.0.0.1:1234',
      model: 'test-model',
      messages: [{ role: 'user', content: 'test' }],
    });
    assert.equal(result.text, 'recovered');
    assert.equal(calls, 2);
  } finally {
    globalThis.fetch = originalFetch;
  }
});

test('chat completion reports an interrupted inference request after one retry', async () => {
  const originalFetch = globalThis.fetch;
  let calls = 0;
  globalThis.fetch = async () => {
    calls += 1;
    throw new TypeError('socket disconnected');
  };
  try {
    await assert.rejects(
      chatCompletion({
        baseUrl: 'http://127.0.0.1:1234',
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
  } finally {
    globalThis.fetch = originalFetch;
  }
});

test('chat completion does not retry an intentional cancellation', async () => {
  const originalFetch = globalThis.fetch;
  const controller = new AbortController();
  let calls = 0;
  globalThis.fetch = async () => {
    calls += 1;
    throw new DOMException('The operation was aborted', 'AbortError');
  };
  try {
    await assert.rejects(
      chatCompletion({
        baseUrl: 'http://127.0.0.1:1234',
        model: 'test-model',
        messages: [{ role: 'user', content: 'test' }],
        signal: controller.signal,
      }),
      { name: 'AbortError' },
    );
    assert.equal(calls, 1);
  } finally {
    globalThis.fetch = originalFetch;
  }
});
