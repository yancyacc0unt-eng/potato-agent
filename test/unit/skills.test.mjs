import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { SkillsService, parseFrontmatter, serializeSkillFile, skillFromMarkdown, SkillError } from '../../src/skills.mjs';
import { makeTempDir, rmDir } from './helpers.mjs';

test('SkillsService creates, edits, reads and deletes reusable skills', (t) => {
  const dir = makeTempDir('potato-skills-');
  t.after(() => rmDir(dir));
  const skills = new SkillsService({ dir });
  assert.deepEqual(skills.list(), []);

  const created = skills.create({ name: 'Changelog Writer', description: '写清晰的更新日志', content: '## 步骤\n1. 读变更。\n2. 按类别归纳。' });
  assert.match(created.id, /^changelog-writer/);
  assert.equal(created.name, 'Changelog Writer');
  assert.match(fs.readFileSync(path.join(dir, created.id, 'SKILL.md'), 'utf8'), /^---\n/);
  assert.equal(skills.list().length, 1);
  assert.equal(skills.get('Changelog Writer').id, created.id);

  assert.throws(() => skills.create({ name: 'Changelog Writer', content: '重复' }), SkillError);
  const updated = skills.update(created.id, { description: '新的说明', content: '只做一件事：总结。' });
  assert.equal(updated.description, '新的说明');
  assert.equal(updated.content, '只做一件事：总结。');
  assert.equal(skills.summaries()[0].content, undefined);

  skills.remove(created.id);
  assert.equal(skills.list().length, 0);
  assert.throws(() => skills.update(created.id, { name: 'x' }), SkillError);
});

test('frontmatter parsing tolerates CRLF, quotes and markdown without frontmatter', () => {
  const raw = '---\r\nname: "中文 Skill"\r\ndescription: \'带冒号: 的说明\'\r\n---\r\n\r\n正文第一行\r\n正文第二行';
  const parsed = parseFrontmatter(raw);
  assert.equal(parsed.fields.name, '中文 Skill');
  assert.equal(parsed.fields.description, '带冒号: 的说明');
  assert.match(parsed.body, /正文第一行\n正文第二行/);
  const imported = skillFromMarkdown(raw, 'fallback');
  assert.equal(imported.name, '中文 Skill');
  const round = parseFrontmatter(serializeSkillFile({ name: 'A "quoted" name', description: 'desc', content: 'body' }));
  assert.equal(round.fields.name, 'A "quoted" name');
});

test('validates size and names', (t) => {
  const dir = makeTempDir('potato-skills-');
  t.after(() => rmDir(dir));
  const skills = new SkillsService({ dir });
  assert.throws(() => skills.create({ name: '', content: 'x' }), SkillError);
  assert.throws(() => skills.create({ name: 'bad/name', content: 'x' }), SkillError);
  assert.throws(() => skills.create({ name: 'ok', content: '' }), SkillError);
  assert.throws(() => skills.create({ name: 'ok', content: 'x'.repeat(30001) }), SkillError);
});
