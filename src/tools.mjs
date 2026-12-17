import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { resolveAgentPath, PathSafetyError, mutationSafetyReason, isWithin } from './paths.mjs';
import { buildDiff } from './diff.mjs';
import { runPowerShell, inspectPowerShell, MAX_PS_TIMEOUT_SECONDS, DEFAULT_PS_TIMEOUT_SECONDS } from './powershell.mjs';
import { parseJsonish } from './protocol.mjs';
import { truncate, oneLine, stableStringify, safeJson, nowIso } from './util.mjs';

export class ProtocolCallError extends Error {
  constructor(message) {
    super(message);
    this.name = 'ProtocolCallError';
  }
}

export class ToolInputError extends Error {
  constructor(message) {
    super(message);
    this.name = 'ToolInputError';
  }
}

export class ToolBlockedError extends Error {
  constructor(message) {
    super(message);
    this.name = 'ToolBlockedError';
  }
}

export const TOOL_NAMES = ['Read', 'Write', 'Edit', 'Delete', 'PowerShell', 'ListFiles', 'LoadSkill'];

const ALIASES = new Map();
function addAliases(canonical, names) {
  for (const name of [canonical, ...names]) ALIASES.set(name.toLowerCase().replace(/[^a-z0-9]/g, ''), canonical);
}
addAliases('Read', ['read_file', 'readfile', 'read_text_file', 'open_file', 'view_file', 'view', 'cat', 'file_read']);
addAliases('Write', ['write_file', 'writefile', 'create_file', 'createfile', 'save_file', 'file_write']);
addAliases('Edit', ['edit_file', 'editfile', 'replace', 'replace_in_file', 'str_replace', 'str_replace_editor', 'modify_file', 'patch_file', 'file_edit']);
addAliases('Delete', ['delete_file', 'deletefile', 'remove_file', 'removefile', 'remove', 'file_delete']);
addAliases('PowerShell', ['run_powershell', 'powershell', 'shell', 'bash', 'run_shell', 'execute_command', 'exec_command', 'run_command', 'terminal', 'runpowershell']);
addAliases('ListFiles', ['list_files', 'listfiles', 'list', 'ls', 'list_directory', 'list_dir', 'glob', 'inspect_directory']);
addAliases('LoadSkill', ['load_skill', 'loadskill', 'use_skill', 'read_skill', 'get_skill', 'skill']);

export function canonicalToolName(rawName) {
  const key = String(rawName ?? '').trim().toLowerCase().replace(/[^a-z0-9]/g, '');
  return ALIASES.get(key) ?? null;
}

function intValue(value, fallback) {
  if (value === undefined || value === null || value === '') return fallback;
  if (typeof value === 'number' && Number.isFinite(value)) return Math.trunc(value);
  if (typeof value === 'string' && /^-?\d+$/.test(value.trim())) return Number(value.trim());
  return value; // Let individual validators produce a useful explanation.
}

function boolValue(value, fallback = false) {
  if (value === undefined || value === null || value === '') return fallback;
  if (typeof value === 'boolean') return value;
  if (typeof value === 'string') return /^(true|1|yes|是)$/i.test(value.trim());
  return Boolean(value);
}

function withoutUndefined(obj) {
  return Object.fromEntries(Object.entries(obj).filter(([, v]) => v !== undefined));
}

export function normalizeCall(rawName, rawArgs) {
  const canonical = canonicalToolName(rawName);
  if (!canonical) {
    throw new ProtocolCallError(`未知工具 “${String(rawName ?? '').slice(0, 60)}”。可用工具只有：${TOOL_NAMES.join('、')}。`);
  }
  let args = rawArgs;
  if (typeof args === 'string') {
    const parsed = parseJsonish(args);
    if (!parsed.ok) throw new ProtocolCallError('arguments 不是合法的 JSON 对象。');
    args = parsed.value;
  }
  if (args === null || args === undefined) args = {};
  if (typeof args !== 'object' || Array.isArray(args)) throw new ProtocolCallError('arguments 必须是一个 JSON 对象，例如 {"file_path":"notes.txt"}。');

  let out;
  switch (canonical) {
    case 'Read': {
      const start = intValue(args.offset ?? args.start_line ?? args.line ?? args.start, 1);
      let limit = args.limit ?? args.line_count ?? args.count;
      if (limit === undefined && args.end_line !== undefined) {
        const end = intValue(args.end_line, undefined);
        limit = typeof start === 'number' && typeof end === 'number' ? end - start + 1 : undefined;
      }
      out = withoutUndefined({
        file_path: args.file_path ?? args.path ?? args.file ?? args.filename,
        offset: start,
        limit: intValue(limit, 120),
      });
      break;
    }
    case 'Write':
      out = withoutUndefined({
        file_path: args.file_path ?? args.path ?? args.file ?? args.filename,
        content: args.content ?? args.text ?? args.new_string,
      });
      break;
    case 'Edit':
      out = withoutUndefined({
        file_path: args.file_path ?? args.path ?? args.file ?? args.filename,
        old_string: args.old_string ?? args.old ?? args.search ?? args.find ?? args.old_text,
        new_string: args.new_string ?? args.new ?? args.replacement ?? args.replace ?? args.new_text,
        replace_all: boolValue(args.replace_all ?? args.all ?? false, false),
      });
      break;
    case 'Delete':
      out = withoutUndefined({ file_path: args.file_path ?? args.path ?? args.file ?? args.filename });
      break;
    case 'PowerShell':
      out = withoutUndefined({
        command: args.command ?? args.script ?? args.cmd,
        timeout_seconds: intValue(args.timeout_seconds ?? args.timeout_seconds ?? args.timeoutSeconds ?? args.timeout, DEFAULT_PS_TIMEOUT_SECONDS),
      });
      break;
    case 'ListFiles':
      out = withoutUndefined({
        path: args.path ?? args.directory ?? args.dir ?? args.file_path ?? '.',
        depth: intValue(args.depth, 2),
      });
      break;
    case 'LoadSkill':
      out = withoutUndefined({ name: args.name ?? args.skill ?? args.skill_name ?? args.id });
      break;
    default:
      out = { ...args };
  }
  return { name: canonical, args: out };
}

export function callSignature(name, args) {
  return `${name}:${stableStringify(args ?? {})}`;
}

export function requiresApproval(name, mode) {
  if (mode === 'trusted') return false;
  if (name === 'PowerShell') return true;
  if (mode === 'review' && ['Write', 'Edit', 'Delete'].includes(name)) return true;
  return false;
}

function fileKey(absPath) {
  return process.platform === 'win32' ? absPath.toLowerCase() : absPath;
}

function hashBuffer(buf) {
  return crypto.createHash('sha256').update(buf).digest('hex');
}

function readText(absPath) {
  const stat = fs.statSync(absPath);
  if (stat.size > 1_200_000) return { ok: false, code: 'too_large', error: '文件大于 1.2 MB，Read 无法一次展示。请用 PowerShell 读取其中的片段。' };
  const buf = fs.readFileSync(absPath);
  if (buf.includes(0)) return { ok: false, code: 'binary', error: '这个文件看起来是二进制文件，不能用 Read 读取。' };
  let text;
  try {
    text = new TextDecoder('utf-8', { fatal: true }).decode(buf);
  } catch {
    return { ok: false, code: 'encoding', error: '这个文件不是有效的 UTF-8 文本。请用 PowerShell 处理它。' };
  }
  return { ok: true, buf, hash: hashBuffer(buf), size: stat.size, text, viewText: text.replace(/\r\n/g, '\n').replace(/\r/g, '\n') };
}

function writeAtomic(absPath, content) {
  const parent = path.dirname(absPath);
  fs.mkdirSync(parent, { recursive: true });
  const tmp = path.join(parent, `.potato-${process.pid}-${crypto.randomBytes(4).toString('hex')}.tmp`);
  try {
    fs.writeFileSync(tmp, content, 'utf8');
    fs.renameSync(tmp, absPath);
  } catch (error) {
    try { fs.rmSync(tmp, { force: true }); } catch {}
    throw error;
  }
}

function ensureFreshRead(thread, target, currentHash) {
  const rec = thread.knownFiles[fileKey(target.abs)];
  if (!rec) throw new ToolInputError(`“${target.rel}”是已存在的文件。修改或删除它之前，请先调用 Read 读取它。`);
  if (rec.hash !== currentHash) throw new ToolInputError(`“${target.rel}”在上次 Read 之后发生了变化。请重新调用 Read，然后根据最新内容修改。`);
}

function rememberFile(thread, absPath, buf) {
  thread.knownFiles[fileKey(absPath)] = { hash: hashBuffer(buf), size: buf.length, readAt: nowIso() };
}

function forgetFile(thread, absPath) {
  delete thread.knownFiles[fileKey(absPath)];
}

const SKIP_DIRS = new Set(['.git', 'node_modules', '.venv', 'venv', '__pycache__', '.cache']);

function jsonPreviewLine(value) {
  return { ...value, text: truncate(value.text, 500) };
}

export class ToolService {
  constructor({ getWorkspace, getDataDir, skills }) {
    this.getWorkspace = getWorkspace;
    this.getDataDir = getDataDir;
    this.skills = skills;
  }

  _context() {
    return { workspace: this.getWorkspace(), dataDir: this.getDataDir() };
  }

  _resolve(rawPath, mode, dataDir) {
    const workspace = this.getWorkspace();
    try {
      return resolveAgentPath(workspace, rawPath, { allowOutside: mode === 'trusted', dataDir });
    } catch (error) {
      if (error instanceof PathSafetyError) throw new ToolBlockedError(error.message);
      throw error;
    }
  }

  async prepare(name, rawArgs, { mode, thread }) {
    const { dataDir } = this._context();
    const args = rawArgs ?? {};
    const display = (target) => target.rel;

    if (name === 'Read') {
      if (typeof args.file_path !== 'string' || !args.file_path.trim()) throw new ToolInputError('Read 需要参数 {"file_path":"文件路径"}。');
      const offsetArg = args.offset ?? 1;
      const limitArg = args.limit ?? 120;
      if (!Number.isInteger(offsetArg) || offsetArg < 1) throw new ToolInputError('Read 的 offset（起始行）必须是从 1 开始的整数。');
      if (!Number.isInteger(limitArg) || limitArg < 1) throw new ToolInputError('Read 的 limit（行数）必须是正整数。');
      const limit = Math.min(limitArg, 240);
      const target = this._resolve(args.file_path, mode, dataDir);
      if (!target.exists) throw new ToolInputError(`文件不存在："${args.file_path.trim()}"。可以先用 ListFiles 查看工作区中有哪些文件。`);
      if (target.isDirectory) throw new ToolInputError(`"${args.file_path.trim()}" 是目录；请用 ListFiles 列出目录内容。`);
      if (!target.isFile) throw new ToolInputError('目标不是普通文件。');
      const read = readText(target.abs);
      if (!read.ok) throw new ToolInputError(read.error);
      const lines = read.viewText.split('\n');
      const totalLines = lines.length;
      const offset = Math.min(offsetArg, Math.max(1, totalLines));
      const selected = [];
      let chars = 0;
      const HARD_CHAR_LIMIT = 5000;
      for (let i = offset - 1; i < lines.length && selected.length < limit; i++) {
        const piece = `${lines[i]}${i < lines.length - 1 ? '\n' : ''}`;
        if (selected.length > 0 && chars + piece.length > HARD_CHAR_LIMIT) break;
        selected.push(lines[i]);
        chars += piece.length;
      }
      const shownEnd = offset + selected.length - 1;
      const content = selected.join('\n');
      return {
        name,
        args: { file_path: args.file_path, offset, limit },
        requiresApproval: false,
        summary: display(target),
        preview: null,
        data: { target, read, offset, selected, shownEnd, totalLines, content, limit },
      };
    }

    if (name === 'Write') {
      if (typeof args.file_path !== 'string' || !args.file_path.trim()) throw new ToolInputError('Write 需要参数 {"file_path":"文件路径","content":"完整内容"}。');
      if (typeof args.content !== 'string') throw new ToolInputError('Write 的 content 必须是字符串，并包含完整的文件内容。');
      if (args.content.length > 200_000) throw new ToolInputError('Write 的内容超过 200,000 个字符，太大了，请拆分为较小的文件。');
      const target = this._resolve(args.file_path, mode, dataDir);
      if (target.exists && target.isDirectory) throw new ToolInputError(`“${display(target)}”是目录，不能写入文件。`);
      if (target.exists && !target.isFile) throw new ToolInputError('目标不是普通文件。');
      if (mode === 'trusted') {
        const reason = mutationSafetyReason(target.abs, { dataDir });
        if (reason) throw new ToolBlockedError(reason);
      }
      let oldText = '';
      let baseHash = null;
      if (target.exists) {
        const old = readText(target.abs);
        if (!old.ok) throw new ToolInputError(old.error);
        ensureFreshRead(thread, target, old.hash);
        oldText = old.viewText;
        baseHash = old.hash;
      }
      const content = args.content;
      const diff = buildDiff(oldText, content, { maxLines: 400, context: 2 });
      diff.lines = diff.lines.map(jsonPreviewLine);
      const summary = target.exists ? `覆盖文件 ${target.rel}` : `创建文件 ${target.rel}`;
      return {
        name,
        args: { file_path: args.file_path, content },
        requiresApproval: requiresApproval('Write', mode),
        summary,
        preview: {
          kind: 'diff',
          title: target.exists ? '写入并覆盖文件' : '创建新文件',
          path: target.rel,
          summary,
          diff,
        },
        data: { target, exists: target.exists, oldText, baseHash, content },
      };
    }

    if (name === 'Edit') {
      if (typeof args.file_path !== 'string' || !args.file_path.trim()) throw new ToolInputError('Edit 需要参数 {"file_path":"文件路径","old_string":"要替换的原文","new_string":"新文字"}。');
      if (typeof args.old_string !== 'string' || args.old_string.length === 0) throw new ToolInputError('Edit 需要非空的 old_string，并且要从 Read 结果中逐字复制。');
      if (typeof args.new_string !== 'string') throw new ToolInputError('Edit 需要字符串 new_string。');
      if (args.old_string.length > 20_000) throw new ToolInputError('old_string 太长。Edit 只适合局部替换；大改请用 Write。');
      if (args.old_string === args.new_string) throw new ToolInputError('old_string 和 new_string 完全相同，没有需要修改的内容。');
      const target = this._resolve(args.file_path, mode, dataDir);
      if (!target.exists) throw new ToolInputError(`文件不存在：“${display(target)}”。请先用 ListFiles / Read 确认路径。`);
      if (!target.isFile) throw new ToolInputError('Edit 只能修改普通文本文件。');
      if (mode === 'trusted') {
        const reason = mutationSafetyReason(target.abs, { dataDir });
        if (reason) throw new ToolBlockedError(reason);
      }
      const old = readText(target.abs);
      if (!old.ok) throw new ToolInputError(old.error);
      ensureFreshRead(thread, target, old.hash);

      let rawText = old.text.replace(/\r\n/g, '\n').replace(/\r/g, '\n');
      let oldString = args.old_string.replace(/\r\n/g, '\n');
      let newString = args.new_string.replace(/\r\n/g, '\n');
      let count = rawText.split(oldString).length - 1;
      let usedCrlf = false;
      if (count === 0) {
        const rawOld = old.text;
        const rawOldString = args.old_string.replace(/\r?\n/g, '\r\n');
        const rawNewString = args.new_string.replace(/\r?\n/g, '\r\n');
        const crlfCount = rawOld.split(rawOldString).length - 1;
        if (crlfCount > 0) {
          rawText = rawOld;
          oldString = rawOldString;
          newString = rawNewString;
          count = crlfCount;
          usedCrlf = true;
        }
      }
      if (count === 0) {
        throw new ToolInputError('old_string 在文件中找不到。请从 Read 结果中逐字复制要替换的文字，不要加入行号，也不要把没变的文字包含进去。');
      }
      const replaceAll = args.replace_all === true;
      if (count > 1 && !replaceAll) {
        throw new ToolInputError(`old_string 在文件中出现了 ${count} 次。请提供包含前后文的更具体片段，只替换一处；如果要全部替换，请加上 "replace_all":true。`);
      }
      const newRaw = replaceAll ? rawText.split(oldString).join(newString) : rawText.replace(oldString, newString);
      const newView = newRaw.replace(/\r\n/g, '\n').replace(/\r/g, '\n');
      const diff = buildDiff(old.viewText, newView, { maxLines: 400, context: 2 });
      diff.lines = diff.lines.map(jsonPreviewLine);
      const summary = `编辑 ${target.rel} · 替换 ${count} 处`;
      return {
        name,
        args: { file_path: args.file_path, old_string: args.old_string, new_string: args.new_string, replace_all: replaceAll },
        requiresApproval: requiresApproval('Edit', mode),
        summary,
        preview: {
          kind: 'diff',
          title: '编辑文件',
          path: target.rel,
          summary,
          diff,
        },
        data: { target, baseHash: old.hash, newRaw, count, usedCrlf, replaceAll },
      };
    }

    if (name === 'Delete') {
      if (typeof args.file_path !== 'string' || !args.file_path.trim()) throw new ToolInputError('Delete 需要参数 {"file_path":"文件路径"}。');
      const target = this._resolve(args.file_path, mode, dataDir);
      if (!target.exists) throw new ToolInputError(`文件不存在：“${display(target)}”。`);
      if (target.isDirectory) throw new ToolInputError('Delete 只能删除文件，不能删除目录。');
      if (!target.isFile) throw new ToolInputError('只能删除普通文件。');
      if (mode === 'trusted') {
        const reason = mutationSafetyReason(target.abs, { dataDir });
        if (reason) throw new ToolBlockedError(reason);
      }
      const read = readText(target.abs);
      if (!read.ok) throw new ToolInputError(read.error);
      ensureFreshRead(thread, target, read.hash);
      const summary = `删除文件 ${target.rel}`;
      return {
        name,
        args: { file_path: args.file_path },
        requiresApproval: requiresApproval('Delete', mode),
        summary,
        preview: {
          kind: 'delete',
          title: '删除文件',
          path: target.rel,
          summary: `删除 ${target.rel}（${read.size} 字节）`,
          size: read.size,
          excerpt: truncate(read.viewText, 1000),
        },
        data: { target, baseHash: read.hash, size: read.size },
      };
    }

    if (name === 'PowerShell') {
      if (typeof args.command !== 'string' || !args.command.trim()) throw new ToolInputError('PowerShell 需要参数 {"command":"要运行的命令"}。');
      const command = args.command.trim();
      if (command.length > 8000) throw new ToolInputError('PowerShell 命令过长（最多 8,000 个字符）。请拆分为几步。');
      const timeoutSeconds = args.timeout_seconds ?? DEFAULT_PS_TIMEOUT_SECONDS;
      if (!Number.isInteger(timeoutSeconds) || timeoutSeconds < 1 || timeoutSeconds > MAX_PS_TIMEOUT_SECONDS) {
        throw new ToolInputError(`timeout_seconds 必须是 1 到 ${MAX_PS_TIMEOUT_SECONDS} 之间的整数。`);
      }
      const inspected = await inspectPowerShell(command);
      if (inspected.syntaxError) throw new ToolInputError(inspected.reason);
      if (!inspected.allowed) throw new ToolBlockedError(inspected.reason);
      const summary = oneLine(command, 110);
      return {
        name,
        args: { command, timeout_seconds: timeoutSeconds },
        requiresApproval: requiresApproval('PowerShell', mode),
        summary,
        preview: {
          kind: 'command',
          title: '运行 PowerShell',
          command,
          timeoutSeconds,
          summary,
          warning: 'PowerShell 以工作区为当前目录，但它并不受工作区沙箱限制，可以访问电脑上的其他位置。请只批准你理解并信任的命令。',
        },
        data: { command },
      };
    }

    if (name === 'ListFiles') {
      const listPath = args.path ?? '.';
      const depth = args.depth ?? 2;
      if (typeof listPath !== 'string' || !listPath.trim()) throw new ToolInputError('ListFiles 的 path 必须是目录路径，通常为 "."。');
      if (!Number.isInteger(depth) || depth < 1 || depth > 4) throw new ToolInputError('ListFiles 的 depth 必须是 1 到 4 之间的整数。');
      const target = this._resolve(listPath, mode, dataDir);
      if (!target.exists) throw new ToolInputError(`目录不存在："${listPath.trim()}"。`);
      if (!target.isDirectory) throw new ToolInputError('ListFiles 的 path 必须指向目录。');
      return { name, args: { path: listPath, depth }, requiresApproval: false, summary: `列出 ${display(target)}`, preview: null, data: { target, depth, dataDir } };
    }

    if (name === 'LoadSkill') {
      if (typeof args.name !== 'string' || !args.name.trim()) throw new ToolInputError('LoadSkill 需要参数 {"name":"Skill 名称"}。');
      const skill = this.skills.get(args.name);
      if (!skill) {
        const names = this.skills.list().map((s) => s.name);
        throw new ToolInputError(names.length
          ? `找不到名为 “${args.name}” 的 Skill。可用 Skills：${names.join('、')}。`
          : `找不到名为 “${args.name}” 的 Skill；当前还没有添加任何 Skill。`);
      }
      return { name, args: { name: skill.name }, requiresApproval: false, summary: `加载 Skill「${skill.name}」`, preview: null, data: { skill } };
    }

    throw new ProtocolCallError(`未知工具 “${name}”。`);
  }

  async execute(prepared, { mode, thread, workspace, signal }) {
    const { dataDir } = this._context();
    const { name, data } = prepared;
    const okJson = (obj) => JSON.stringify(obj);

    if (name === 'Read') {
      const read = readText(data.target.abs);
      if (!read.ok) throw new Error(read.error);
      const lines = read.viewText.split('\n');
      const totalLines = lines.length;
      const offset = Math.min(data.offset, Math.max(1, totalLines));
      const selected = [];
      let chars = 0;
      for (let i = offset - 1; i < lines.length && selected.length < data.limit; i++) {
        const piece = `${lines[i]}${i < lines.length - 1 ? '\n' : ''}`;
        if (selected.length > 0 && chars + piece.length > 5000) break;
        selected.push(lines[i]);
        chars += piece.length;
      }
      const endLine = offset + selected.length - 1;
      const content = selected.join('\n');
      rememberFile(thread, data.target.abs, read.buf);
      const hasMore = endLine < totalLines;
      const model = {
        ok: true,
        path: data.target.rel,
        offset,
        end_line: endLine,
        total_lines: totalLines,
        content,
        has_more: hasMore,
      };
      if (hasMore) model.note = `还有更多内容，下一次可用 Read 参数 offset=${endLine + 1} 继续读取。`;
      return {
        ok: true,
        summary: `${data.target.rel} · 第 ${offset}–${endLine} 行，共 ${totalLines} 行`,
        modelContent: okJson(model),
      };
    }

    if (name === 'Write') {
      const target = data.target;
      const existsNow = fs.existsSync(target.abs);
      let currentHash = null;
      if (existsNow) {
        const cur = readText(target.abs);
        if (!cur.ok) return { ok: false, summary: '写入失败：当前文件无法安全读取', modelContent: okJson({ ok: false, error: cur.error }) };
        currentHash = cur.hash;
        const known = thread.knownFiles[fileKey(target.abs)];
        if (!data.exists) {
          return { ok: false, summary: `${target.rel} 在确认期间被创建`, modelContent: okJson({ ok: false, error: `文件 “${target.rel}” 在等待确认期间被其他操作创建了。为避免覆盖，Write 没有执行；请先 Read 它，再决定是否覆盖。` }) };
        }
        if (currentHash !== data.baseHash || !known || known.hash !== currentHash) {
          return { ok: false, summary: `${target.rel} 在确认期间发生变化`, modelContent: okJson({ ok: false, error: `文件 “${target.rel}” 在确认期间发生了变化。Write 没有执行；请重新 Read 最新内容后再修改。` }) };
        }
      } else if (data.exists) {
        return { ok: false, summary: `${target.rel} 已不存在`, modelContent: okJson({ ok: false, error: `文件 “${target.rel}” 在确认期间被删除或移动。Write 没有执行。` }) };
      }
      writeAtomic(target.abs, data.content);
      const buf = Buffer.from(data.content, 'utf8');
      rememberFile(thread, target.abs, buf);
      return {
        ok: true,
        summary: `${data.exists ? '已覆盖' : '已创建'} ${target.rel}（${buf.length} 字节）`,
        modelContent: okJson({ ok: true, path: target.rel, message: data.exists ? '文件已成功覆盖并保存。' : '文件已成功创建并保存。', bytes: buf.length }),
      };
    }

    if (name === 'Edit') {
      const target = data.target;
      if (!fs.existsSync(target.abs)) return { ok: false, summary: `${target.rel} 已不存在`, modelContent: okJson({ ok: false, error: '文件在确认期间被删除，Edit 没有执行。' }) };
      const cur = readText(target.abs);
      if (!cur.ok) return { ok: false, summary: '编辑失败：当前文件无法安全读取', modelContent: okJson({ ok: false, error: cur.error }) };
      const known = thread.knownFiles[fileKey(target.abs)];
      if (cur.hash !== data.baseHash || !known || known.hash !== cur.hash) {
        return { ok: false, summary: `${target.rel} 在确认期间发生变化`, modelContent: okJson({ ok: false, error: `文件 “${target.rel}” 在确认期间发生了变化。Edit 没有执行；请重新 Read 最新内容后再修改。` }) };
      }
      writeAtomic(target.abs, data.newRaw);
      rememberFile(thread, target.abs, Buffer.from(data.newRaw, 'utf8'));
      return {
        ok: true,
        summary: `已编辑 ${target.rel} · 替换 ${data.count} 处`,
        modelContent: okJson({ ok: true, path: target.rel, replaced: data.count, replace_all: data.replaceAll, message: `已成功替换 ${data.count} 处并保存。如果用户要求确认结果，可以重新 Read 该文件。` }),
      };
    }

    if (name === 'Delete') {
      const target = data.target;
      if (!fs.existsSync(target.abs)) return { ok: false, summary: `${target.rel} 已不存在`, modelContent: okJson({ ok: false, error: '文件在确认期间已被删除，Delete 没有执行。' }) };
      const cur = readText(target.abs);
      if (cur.ok) {
        const known = thread.knownFiles[fileKey(target.abs)];
        if (cur.hash !== data.baseHash || !known || known.hash !== cur.hash) {
          return { ok: false, summary: `${target.rel} 在确认期间发生变化`, modelContent: okJson({ ok: false, error: `文件 “${target.rel}” 在确认期间发生了变化，Delete 没有执行。请重新 Read 后再决定。` }) };
        }
      } else if (fs.statSync(target.abs).mtimeMs !== target.mtimeMs) {
        return { ok: false, summary: `${target.rel} 在确认期间发生变化`, modelContent: okJson({ ok: false, error: '文件在确认期间发生变化，Delete 没有执行。' }) };
      }
      fs.unlinkSync(target.abs);
      forgetFile(thread, target.abs);
      return { ok: true, summary: `已删除 ${target.rel}`, modelContent: okJson({ ok: true, path: target.rel, message: '文件已成功删除。' }) };
    }

    if (name === 'PowerShell') {
      const result = await runPowerShell(data.command, {
        cwd: this.getWorkspace(),
        timeoutSeconds: prepared.args.timeout_seconds,
        signal,
      });
      const modelObj = {
        ok: result.ok,
        exit_code: result.exit_code,
        timed_out: result.timed_out,
        cancelled: result.cancelled,
        duration_ms: result.duration_ms,
        stdout: truncate(result.stdout || '', 4500),
        stderr: truncate(result.stderr || '', 2500),
      };
      if (result.stdout_truncated) modelObj.stdout_truncated = true;
      if (result.stderr_truncated) modelObj.stderr_truncated = true;
      if (result.blocked) modelObj.blocked = true;
      if (result.error) modelObj.error = result.error;
      const ok = result.ok;
      let summary;
      if (result.cancelled) summary = '命令已取消，进程树已终止';
      else if (result.blocked) summary = `已拦截：${oneLine(result.error, 80)}`;
      else if (result.timed_out) summary = `执行超时，进程树已终止（${prepared.args.timeout_seconds} 秒）`;
      else summary = `已运行 PowerShell · 退出码 ${result.exit_code ?? '无'}`;
      return { ok, blocked: !!result.blocked, summary, modelContent: okJson(modelObj) };
    }

    if (name === 'ListFiles') {
      const rootTarget = data.target;
      const out = [];
      let truncated = false;
      const LIMIT = 200;
      const visit = (dirAbs, level) => {
        let entries;
        try { entries = fs.readdirSync(dirAbs, { withFileTypes: true }); } catch (error) {
          out.push({ path: this._displayEntry(rootTarget, dirAbs, workspace) + ' (无法读取)', type: 'error', error: error.code || error.message });
          return;
        }
        entries.sort((a, b) => Number(b.isDirectory()) - Number(a.isDirectory()) || a.name.localeCompare(b.name));
        for (const entry of entries) {
          if (out.length >= LIMIT) { truncated = true; return; }
          const abs = path.join(dirAbs, entry.name);
          const rel = this._displayEntry(rootTarget, abs, workspace);
          if (entry.isSymbolicLink()) {
            out.push({ path: rel, type: 'symlink' });
            continue;
          }
          if (entry.isDirectory()) {
            if (SKIP_DIRS.has(entry.name)) {
              out.push({ path: `${rel}/`, type: 'dir', skipped: true });
              continue;
            }
            if (data.dataDir && isWithin(data.dataDir, abs, { allowEqual: true })) continue;
            out.push({ path: `${rel}/`, type: 'dir' });
            if (level < data.depth) visit(abs, level + 1);
          } else if (entry.isFile()) {
            let size = 0;
            try { size = fs.statSync(abs).size; } catch {}
            out.push({ path: rel, type: 'file', size });
          }
        }
      };
      visit(rootTarget.abs, 1);
      return {
        ok: true,
        summary: `列出 ${rootTarget.rel} · ${out.length} 项${truncated ? '（已截断）' : ''}`,
        modelContent: okJson({ ok: true, path: rootTarget.rel, depth: data.depth, entries: out, truncated }),
      };
    }

    if (name === 'LoadSkill') {
      const skill = data.skill;
      return {
        ok: true,
        summary: `已加载 Skill「${skill.name}」`,
        modelContent: okJson({ ok: true, name: skill.name, description: skill.description, content: truncate(skill.content, 9000) }),
      };
    }

    throw new Error(`无法执行未知工具 ${name}。`);
  }

  _displayEntry(rootTarget, abs, workspace) {
    if (this._context().workspace && isWithin(workspace, abs)) {
      return path.relative(workspace, abs).split(path.sep).join('/') || '.';
    }
    return abs;
  }
}
