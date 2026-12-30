import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { ToolService, normalizeCall, canonicalToolName, requiresApproval, callSignature, ToolInputError, ToolBlockedError } from '../../src/tools.mjs';
import { SkillsService } from '../../src/skills.mjs';
import { makeTempDir, rmDir } from './helpers.mjs';

function makeTools(t) {
  const root = makeTempDir('potato-tools-');
  const workspace = path.join(root, 'workspace');
  const dataDir = path.join(root, 'data');
  fs.mkdirSync(workspace, { recursive: true });
  fs.mkdirSync(dataDir, { recursive: true });
  const skills = new SkillsService({ dir: path.join(dataDir, 'skills') });
  const tools = new ToolService({ getWorkspace: () => workspace, getDataDir: () => dataDir, skills });
  t.after(() => rmDir(root));
  return { root, workspace, dataDir, skills, tools };
}

function thread() { return { knownFiles: {} }; }

async function call(tools, th, rawName, rawArgs, { mode = 'workspace', workspace, signal } = {}) {
  const call = normalizeCall(rawName, rawArgs);
  const prepared = await tools.prepare(call.name, call.args, { mode, thread: th });
  const exec = await tools.execute(prepared, { mode, thread: th, workspace, signal });
  return { call, prepared, exec };
}

test('normalizes aliases and common small-model argument variants', () => {
  assert.equal(canonicalToolName('read_file'), 'Read');
  assert.equal(canonicalToolName('Read'), 'Read');
  assert.equal(canonicalToolName('run_powershell'), 'PowerShell');
  assert.equal(canonicalToolName('create_file'), 'Write');
  assert.equal(canonicalToolName('nope'), null);
  assert.deepEqual(normalizeCall('Read', { path: 'a.txt', offset: '2', limit: '3' }).args, { file_path: 'a.txt', offset: 2, limit: 3 });
  assert.deepEqual(normalizeCall('Read', { file_path: 'a', start_line: 2, end_line: 4 }).args, { file_path: 'a', offset: 2, limit: 3 });
  assert.deepEqual(normalizeCall('Edit', { file_path: 'a', old: 'x', new: 'y', replace_all: 'true' }).args, { file_path: 'a', old_string: 'x', new_string: 'y', replace_all: true });
  assert.equal(requiresApproval('Read', 'review'), false);
  assert.equal(requiresApproval('Write', 'review'), true);
  assert.equal(requiresApproval('Write', 'workspace'), false);
  assert.equal(requiresApproval('PowerShell', 'workspace'), true);
  assert.equal(requiresApproval('PowerShell', 'trusted'), false);
  assert.equal(callSignature('Write', { b: 2, a: 1 }), callSignature('Write', { a: 1, b: 2 }));
});

test('Write creates a file, Read sees it, Edit works and Delete removes it', async (t) => {
  const { workspace, tools } = makeTools(t);
  const th = thread();
  const created = await call(tools, th, 'Write', { file_path: 'notes.txt', content: '苹果派\n苹果很甜\n' }, { workspace });
  assert.equal(created.prepared.requiresApproval, false);
  assert.equal(created.prepared.preview.kind, 'diff');
  assert.equal(created.exec.ok, true);
  assert.equal(fs.readFileSync(path.join(workspace, 'notes.txt'), 'utf8'), '苹果派\n苹果很甜\n');

  const read = await call(tools, th, 'Read', { file_path: 'notes.txt' }, { workspace });
  assert.equal(read.exec.ok, true);
  const parsed = JSON.parse(read.exec.modelContent);
  assert.match(parsed.content, /苹果派/);
  assert.equal(parsed.total_lines, 3);
  assert.equal(read.prepared.requiresApproval, false);

  const edit = await call(tools, th, 'Edit', { file_path: 'notes.txt', old_string: '苹果很甜', new_string: '橙子很甜' }, { workspace });
  assert.equal(edit.exec.ok, true);
  assert.equal(fs.readFileSync(path.join(workspace, 'notes.txt'), 'utf8'), '苹果派\n橙子很甜\n');
  await call(tools, th, 'Read', { file_path: 'notes.txt' }, { workspace });
  const del = await call(tools, th, 'Delete', { file_path: 'notes.txt' }, { workspace });
  assert.equal(del.exec.ok, true);
  assert.equal(fs.existsSync(path.join(workspace, 'notes.txt')), false);
});

test('Edit requires a fresh Read, handles multiple occurrences and supports replace_all', async (t) => {
  const { workspace, tools } = makeTools(t);
  fs.writeFileSync(path.join(workspace, 'notes.txt'), '苹果派\n苹果很甜\n', 'utf8');
  const th = thread();

  await assert.rejects(
    tools.prepare('Edit', { file_path: 'notes.txt', old_string: '苹果', new_string: '橙子', replace_all: false }, { mode: 'workspace', thread: th }),
    ToolInputError,
  );
  await assert.rejects(
    tools.prepare('Write', { file_path: 'notes.txt', content: 'x' }, { mode: 'workspace', thread: th }),
    ToolInputError,
  );
  await call(tools, th, 'Read', { file_path: 'notes.txt' }, { workspace });
  await assert.rejects(
    tools.prepare('Edit', { file_path: 'notes.txt', old_string: '苹果', new_string: '橙子', replace_all: false }, { mode: 'workspace', thread: th }),
    /出现了 2 次/,
  );
  const prep = await tools.prepare('Edit', { file_path: 'notes.txt', old_string: '苹果', new_string: '橙子', replace_all: true }, { mode: 'workspace', thread: th });
  assert.equal(prep.preview.kind, 'diff');
  assert.equal(prep.preview.diff.additions, 2);
  assert.equal(prep.requiresApproval, false);
  const exec = await tools.execute(prep, { mode: 'workspace', thread: th, workspace });
  assert.equal(exec.ok, true);
  assert.equal(fs.readFileSync(path.join(workspace, 'notes.txt'), 'utf8'), '橙子派\n橙子很甜\n');
  assert.match(exec.modelContent, /"replaced":2/);
});

test('Review mode asks for approval, trusted allows outside writes, all modes protect dataDir and escapes', async (t) => {
  const { root, workspace, dataDir, tools } = makeTools(t);
  const th = thread();
  fs.writeFileSync(path.join(workspace, 'a.txt'), 'hello');
  await call(tools, th, 'Read', { file_path: 'a.txt' }, { workspace });
  const pending = await tools.prepare('Edit', { file_path: 'a.txt', old_string: 'hello', new_string: 'hi', replace_all: false }, { mode: 'review', thread: th });
  assert.equal(pending.requiresApproval, true);
  assert.equal(fs.readFileSync(path.join(workspace, 'a.txt'), 'utf8'), 'hello');

  await assert.rejects(tools.prepare('Write', { file_path: '../escape.txt', content: 'x' }, { mode: 'workspace', thread: th }), ToolBlockedError);
  assert.equal(fs.existsSync(path.join(root, 'escape.txt')), false);
  await assert.rejects(tools.prepare('Read', { file_path: path.join(dataDir, 'never.txt') }, { mode: 'trusted', thread: th }), ToolBlockedError);
  const outside = path.join(root, 'outside.txt');
  fs.writeFileSync(outside, 'outside');
  await assert.rejects(tools.prepare('Read', { file_path: outside }, { mode: 'workspace', thread: th }), ToolBlockedError);
  const trustedRead = await tools.prepare('Read', { file_path: outside }, { mode: 'trusted', thread: th });
  assert.equal(trustedRead.requiresApproval, false);
  const trustedWrite = await tools.prepare('Write', { file_path: path.join(root, 'created-outside.txt'), content: 'ok' }, { mode: 'trusted', thread: th });
  assert.equal(trustedWrite.requiresApproval, false);
  const trustedExec = await tools.execute(trustedWrite, { mode: 'trusted', thread: th, workspace });
  assert.equal(trustedExec.ok, true);
  assert.equal(fs.readFileSync(path.join(root, 'created-outside.txt'), 'utf8'), 'ok');
});

test('Delete requires a fresh Read and rejects directories', async (t) => {
  const { workspace, tools } = makeTools(t);
  const th = thread();
  fs.writeFileSync(path.join(workspace, 'old.txt'), 'obsolete');
  await assert.rejects(tools.prepare('Delete', { file_path: 'old.txt' }, { mode: 'workspace', thread: th }), ToolInputError);
  await call(tools, th, 'Read', { file_path: 'old.txt' }, { workspace });
  const prep = await tools.prepare('Delete', { file_path: 'old.txt' }, { mode: 'workspace', thread: th });
  assert.equal(prep.preview.kind, 'delete');
  assert.equal(prep.requiresApproval, false);
  const exec = await tools.execute(prep, { mode: 'workspace', thread: th, workspace });
  assert.equal(exec.ok, true);
  assert.equal(fs.existsSync(path.join(workspace, 'old.txt')), false);
  fs.mkdirSync(path.join(workspace, 'folder'));
  await assert.rejects(tools.prepare('Delete', { file_path: 'folder' }, { mode: 'workspace', thread: th }), /不能删除目录/);
});

test('Read paginates and ListFiles lists without following symlinks', async (t) => {
  const { root, workspace, tools } = makeTools(t);
  const th = thread();
  fs.writeFileSync(path.join(workspace, 'big.txt'), Array.from({ length: 250 }, (_, i) => `line ${i + 1}`).join('\n'));
  fs.mkdirSync(path.join(workspace, '.git'));
  fs.mkdirSync(path.join(workspace, 'src'));
  fs.writeFileSync(path.join(workspace, 'src', 'a.js'), 'export const a = 1;');
  const page = await call(tools, th, 'Read', { file_path: 'big.txt', offset: 100, limit: 5 }, { workspace });
  const data = JSON.parse(page.exec.modelContent);
  assert.equal(data.content, 'line 100\nline 101\nline 102\nline 103\nline 104');
  assert.equal(data.has_more, true);
  assert.equal(data.total_lines, 250);

  const listed = await call(tools, th, 'ListFiles', { path: '.', depth: 2 }, { workspace });
  const listing = JSON.parse(listed.exec.modelContent);
  assert.ok(listing.entries.some((e) => e.path === 'src/a.js' && e.size === Buffer.byteLength('export const a = 1;')));
  assert.ok(listing.entries.some((e) => e.path === '.git/' && e.skipped));

  // A directory junction inside the workspace must not become an escape hatch.
  const outsideDir = path.join(root, 'outside-dir');
  fs.mkdirSync(outsideDir);
  fs.writeFileSync(path.join(outsideDir, 'secret.txt'), 'secret');
  let linked = false;
  try {
    fs.symlinkSync(outsideDir, path.join(workspace, 'link-out'), 'junction');
    linked = true;
  } catch {}
  if (linked) {
    await assert.rejects(tools.prepare('Read', { file_path: 'link-out/secret.txt' }, { mode: 'workspace', thread: th }), ToolBlockedError);
  }
});

test('Read accepts valid UTF-8 text containing NUL and still rejects binary data', async (t) => {
  const { workspace, tools } = makeTools(t);
  const th = thread();
  fs.writeFileSync(path.join(workspace, 'text.txt'), Buffer.from('before\0after', 'utf8'));
  fs.writeFileSync(path.join(workspace, 'binary.dat'), Buffer.from([0xff, 0x00]));

  const read = await call(tools, th, 'Read', { file_path: 'text.txt' }, { workspace });
  assert.equal(read.exec.ok, true);
  assert.equal(JSON.parse(read.exec.modelContent).content, 'before\0after');
  await assert.rejects(tools.prepare('Read', { file_path: 'binary.dat' }, { mode: 'workspace', thread: th }), /二进制文件/);
});

test('LoadSkill returns full skill content and rejects unknown names', async (t) => {
  const { skills, tools, workspace } = makeTools(t);
  skills.create({ name: '周报助手', description: '把零散记录整理成周报', content: '## 步骤\n1. 归类完成、进行中、阻塞。\n2. 每项不超过两行。' });
  const th = thread();
  const prep = await tools.prepare('LoadSkill', { name: '周报助手' }, { mode: 'workspace', thread: th });
  const exec = await tools.execute(prep, { mode: 'workspace', thread: th, workspace });
  assert.equal(exec.ok, true);
  assert.match(JSON.parse(exec.modelContent).content, /归类完成/);
  await assert.rejects(tools.prepare('LoadSkill', { name: '不存在' }, { mode: 'workspace', thread: th }), /可用 Skills/);
});
