import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { truncate, oneLine } from './util.mjs';

export class SkillError extends Error {
  constructor(message, status = 400) {
    super(message);
    this.name = 'SkillError';
    this.status = status;
  }
}

export function parseFrontmatter(raw) {
  const text = String(raw ?? '').replace(/^\uFEFF/, '').replace(/\r\n/g, '\n');
  if (text.startsWith('---\n')) {
    const close = text.indexOf('\n---', 4);
    if (close !== -1) {
      const header = text.slice(4, close);
      const body = text.slice(close + 4).replace(/^\n/, '');
      const fields = {};
      for (const line of header.split('\n')) {
        const m = line.match(/^([A-Za-z_][\w-]*):\s*(.*)$/);
        if (!m) continue;
        let value = m[2].trim();
        if ((value.startsWith('"') && value.endsWith('"')) || (value.startsWith("'") && value.endsWith("'"))) {
          try {
            value = value.startsWith('"') ? JSON.parse(value) : value.slice(1, -1).replace(/''/g, "'");
          } catch {
            value = value.slice(1, -1);
          }
        }
        fields[m[1]] = value;
      }
      return { fields, body };
    }
  }
  return { fields: {}, body: text };
}

export function serializeSkillFile({ name, description, content }) {
  return [
    '---',
    `name: ${JSON.stringify(name)}`,
    `description: ${JSON.stringify(description || '')}`,
    '---',
    '',
    String(content ?? '').replace(/\r\n/g, '\n').trim(),
    '',
  ].join('\n');
}

function slugBase(name) {
  const ascii = String(name).normalize('NFKD').replace(/[\u0300-\u036f]/g, '')
    .toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 36);
  return ascii || 'skill';
}

export class SkillsService {
  constructor({ dir }) {
    this.dir = path.resolve(dir);
    fs.mkdirSync(this.dir, { recursive: true });
  }

  _validate({ name, description = '', content }) {
    const n = String(name ?? '').trim();
    const d = String(description ?? '').replace(/\s+/g, ' ').trim();
    const c = String(content ?? '').replace(/\r\n/g, '\n').trim();
    if (!n) throw new SkillError('Skill 名称不能为空。');
    if (n.length > 60) throw new SkillError('Skill 名称不能超过 60 个字符。');
    if (/[\\/:*?"<>|\u0000-\u001f]/.test(n)) throw new SkillError('Skill 名称不能包含路径符号或控制字符。');
    if (d.length > 240) throw new SkillError('一句话说明不能超过 240 个字符。');
    if (!c) throw new SkillError('Skill 内容不能为空。');
    if (c.length > 30000) throw new SkillError('Skill 内容不能超过 30,000 个字符。');
    return { name: n, description: d || oneLine(c, 100), content: c };
  }

  _file(id) {
    if (!/^[a-z0-9][a-z0-9-]{0,49}$/.test(id)) throw new SkillError('无效的 Skill 标识。', 404);
    return path.join(this.dir, id, 'SKILL.md');
  }

  _read(id) {
    const file = this._file(id);
    let raw;
    try { raw = fs.readFileSync(file, 'utf8'); } catch { return null; }
    const parsed = parseFrontmatter(raw);
    const stat = fs.statSync(file);
    const name = String(parsed.fields.name || id).trim() || id;
    return {
      id,
      name,
      description: String(parsed.fields.description || oneLine(parsed.body, 120)).trim(),
      content: parsed.body.trim(),
      createdAt: stat.birthtime.toISOString(),
      updatedAt: stat.mtime.toISOString(),
    };
  }

  list() {
    let entries = [];
    try { entries = fs.readdirSync(this.dir, { withFileTypes: true }); } catch { return []; }
    const skills = [];
    for (const entry of entries) {
      if (!entry.isDirectory()) continue;
      const skill = this._read(entry.name);
      if (skill) skills.push(skill);
    }
    return skills.sort((a, b) => a.name.localeCompare(b.name, 'zh-CN'));
  }

  summaries() {
    return this.list().map(({ content, ...meta }) => ({ ...meta, size: content.length }));
  }

  get(idOrName) {
    const key = String(idOrName ?? '').trim();
    if (!key) return null;
    const lower = key.toLowerCase();
    if (/^[a-z0-9][a-z0-9-]{0,49}$/.test(lower)) {
      const byId = this._read(lower);
      if (byId) return byId;
    }
    const target = key.toLowerCase();
    return this.list().find((s) => s.name.toLowerCase() === target) ?? null;
  }

  _nextId(name) {
    const base = slugBase(name);
    for (let i = 0; i < 20; i++) {
      const suffix = i === 0 ? '' : `-${crypto.randomBytes(2).toString('hex')}`;
      const id = `${base}${suffix}`.slice(0, 50);
      if (!fs.existsSync(path.join(this.dir, id))) return id;
    }
    return `skill-${crypto.randomBytes(5).toString('hex')}`;
  }

  _write(id, data) {
    const dir = path.join(this.dir, id);
    fs.mkdirSync(dir, { recursive: true });
    const file = path.join(dir, 'SKILL.md');
    const tmp = `${file}.${process.pid}.${crypto.randomBytes(3).toString('hex')}.tmp`;
    fs.writeFileSync(tmp, serializeSkillFile(data), 'utf8');
    fs.renameSync(tmp, file);
  }

  create(input) {
    if (this.list().length >= 50) throw new SkillError('最多保存 50 个 Skill。请先删除不再使用的 Skill。');
    const data = this._validate(input);
    if (this.list().some((s) => s.name.toLowerCase() === data.name.toLowerCase())) {
      throw new SkillError('已有同名 Skill。请换一个名称，或直接编辑已有的那个。', 409);
    }
    const id = this._nextId(data.name);
    this._write(id, data);
    return this._read(id);
  }

  update(id, input) {
    const existing = this._read(id);
    if (!existing) throw new SkillError('Skill 不存在或已被删除。', 404);
    const data = this._validate({
      name: input.name ?? existing.name,
      description: input.description ?? existing.description,
      content: input.content ?? existing.content,
    });
    if (this.list().some((s) => s.id !== id && s.name.toLowerCase() === data.name.toLowerCase())) {
      throw new SkillError('已有同名 Skill。请换一个名称。', 409);
    }
    this._write(id, data);
    return this._read(id);
  }

  remove(id) {
    const existing = this._read(id);
    if (!existing) throw new SkillError('Skill 不存在或已被删除。', 404);
    fs.rmSync(path.join(this.dir, id), { recursive: true, force: true });
    return { ok: true };
  }
}

export function skillFromMarkdown(raw, fallbackName = '导入的 Skill') {
  const parsed = parseFrontmatter(raw);
  const name = String(parsed.fields.name || fallbackName).trim();
  return {
    name,
    description: String(parsed.fields.description || '').trim(),
    content: parsed.body.trim(),
  };
}
