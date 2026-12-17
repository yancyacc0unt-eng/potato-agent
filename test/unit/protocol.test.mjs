import test from 'node:test';
import assert from 'node:assert/strict';
import { parseModelOutput, parseJsonish, extractJsonValue } from '../../src/protocol.mjs';

test('parses the canonical Claude-style tool call', () => {
  const parsed = parseModelOutput('<tool_call>{"name":"Read","arguments":{"file_path":"notes.txt"}}</tool_call>');
  assert.equal(parsed.calls.length, 1);
  assert.equal(parsed.calls[0].name, 'Read');
  assert.deepEqual(parsed.calls[0].rawArguments, { file_path: 'notes.txt' });
  assert.equal(parsed.text, '');
  assert.equal(parsed.malformed, false);
});

test('accepts tool/args variants, arrays and code fences', () => {
  const parsed = parseModelOutput('```\n<tool_call>```json\n{"tool":"read_file","args":{"path":"a.txt"}}\n```</tool_call>\n```');
  assert.equal(parsed.calls[0].name, 'read_file');
  assert.deepEqual(parsed.calls[0].rawArguments, { path: 'a.txt' });
  const arr = parseModelOutput('<tool_call>[{"name":"Read","arguments":{"file_path":"x"}},{"name":"ListFiles","arguments":{}}]</tool_call>');
  assert.equal(arr.calls.length, 2);
  assert.equal(arr.calls[1].name, 'ListFiles');
});

test('is tolerant of raw newlines and trailing commas inside arguments', () => {
  const raw = '<tool_call>{"name":"Write","arguments":{"file_path":"a.txt","content":"第一行\n第二行",}}</tool_call>';
  const parsed = parseModelOutput(raw);
  assert.equal(parsed.calls.length, 1);
  assert.equal(parsed.calls[0].rawArguments.content, '第一行\n第二行');
});

test('keeps final text outside the tool block and handles malformed blocks', () => {
  const parsed = parseModelOutput('先看看。<tool_call>{"name":"Read","arguments":{"file_path":"a"}}</tool_call>\n然后再说。');
  assert.match(parsed.text, /先看看/);
  assert.match(parsed.text, /然后再说/);
  const bad = parseModelOutput('<tool_call>{"name": "Read", "arguments": {broken</tool_call>');
  assert.equal(bad.calls.length, 0);
  assert.equal(bad.malformed, true);
  assert.ok(bad.errors.length > 0);
});

test('handles a missing closing tag when the JSON is complete', () => {
  const parsed = parseModelOutput('<tool_call>{"name":"ListFiles","arguments":{"path":"."}}');
  assert.equal(parsed.calls.length, 1);
  assert.equal(parsed.calls[0].name, 'ListFiles');
});

test('parseJsonish handles single quotes and extractJsonValue returns a balanced object', () => {
  const parsed = parseJsonish("{'name':'Read','arguments':{'file_path':'notes.txt',}}");
  assert.equal(parsed.ok, true);
  assert.equal(parsed.value.arguments.file_path, 'notes.txt');
  assert.equal(extractJsonValue('prefix {"a":{"b":"}"}} suffix'), '{"a":{"b":"}"}}');
});
