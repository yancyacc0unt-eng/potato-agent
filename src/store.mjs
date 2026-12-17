import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { newId, nowIso } from './util.mjs';

export const MODES = ['review', 'workspace', 'trusted'];

export class StateStore {
  constructor({ dataDir, defaultSettings }) {
    this.dataDir = path.resolve(dataDir);
    this.file = path.join(this.dataDir, 'state.json');
    fs.mkdirSync(this.dataDir, { recursive: true });
    this.defaultSettings = { ...defaultSettings };
    this.state = this._load();
  }

  _initial() {
    return {
      version: 1,
      settings: { ...this.defaultSettings },
      threads: [],
      createdAt: nowIso(),
      updatedAt: nowIso(),
    };
  }

  _load() {
    if (!fs.existsSync(this.file)) return this._initial();
    let parsed;
    try {
      parsed = JSON.parse(fs.readFileSync(this.file, 'utf8'));
    } catch (error) {
      throw new Error(`无法读取应用状态文件 ${this.file}：${error.message}。为避免覆盖旧数据，应用不会自动清空它；请先备份并修复或移走该文件。`);
    }
    if (!parsed || typeof parsed !== 'object' || !Array.isArray(parsed.threads)) {
      throw new Error(`应用状态文件 ${this.file} 的格式不正确。请先备份并修复或移走该文件。`);
    }
    parsed.version = 1;
    parsed.settings = { ...this.defaultSettings, ...(parsed.settings || {}) };
    parsed.threads = parsed.threads.filter((t) => t && typeof t.id === 'string');
    for (const thread of parsed.threads) this._normalizeThread(thread);
    return parsed;
  }

  _normalizeThread(thread) {
    thread.events ??= [];
    thread.knownFiles ??= {};
    thread.usage ??= { calls: 0, promptTokens: 0, completionTokens: 0 };
    thread.pendingStepId ??= null;
    thread.status ??= 'idle';
    thread.title ||= '新对话';
    if (!MODES.includes(thread.mode)) thread.mode = 'review';
    thread.createdAt ||= nowIso();
    thread.updatedAt ||= thread.createdAt;
  }

  save() {
    this.state.updatedAt = nowIso();
    const tmp = `${this.file}.${process.pid}.${crypto.randomBytes(3).toString('hex')}.tmp`;
    fs.writeFileSync(tmp, JSON.stringify(this.state, null, 2), 'utf8');
    fs.renameSync(tmp, this.file);
  }

  get settings() { return this.state.settings; }
  set settings(value) { this.state.settings = value; }
  get threads() { return this.state.threads; }

  listThreads() { return this.state.threads; }

  getThread(id) { return this.state.threads.find((t) => t.id === id) ?? null; }

  createThread({ mode = 'review', title = '新对话' } = {}) {
    const time = nowIso();
    const thread = {
      id: newId('thr'),
      title,
      mode: MODES.includes(mode) ? mode : 'review',
      status: 'idle',
      events: [],
      pendingStepId: null,
      activeRunId: null,
      lastError: null,
      knownFiles: {},
      usage: { calls: 0, promptTokens: 0, completionTokens: 0 },
      createdAt: time,
      updatedAt: time,
    };
    this.state.threads.unshift(thread);
    this.save();
    return thread;
  }

  deleteThread(id) {
    const before = this.state.threads.length;
    this.state.threads = this.state.threads.filter((t) => t.id !== id);
    if (this.state.threads.length === before) return false;
    this.save();
    return true;
  }

  recoveryNotice() {
    return '应用上次退出时任务被中断；未完成的操作没有自动执行，等待确认的操作也已取消。';
  }
}
