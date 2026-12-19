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
