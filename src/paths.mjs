import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const CASE_INSENSITIVE = process.platform === 'win32';

export class PathSafetyError extends Error {
  constructor(message) {
    super(message);
    this.name = 'PathSafetyError';
  }
}

function cmp(value) {
  const resolved = path.resolve(value);
  return CASE_INSENSITIVE ? resolved.toLowerCase() : resolved;
}

export function isWithin(root, target, { allowEqual = false } = {}) {
  const rel = path.relative(cmp(root), cmp(target));
  if (rel === '') return allowEqual;
  return rel !== '..' && !rel.startsWith(`..${path.sep}`) && !path.isAbsolute(rel);
}

export function samePath(a, b) {
  return cmp(a) === cmp(b);
}

function realOrNull(p) {
  try {
    return fs.realpathSync.native(p);
  } catch {
    return null;
  }
}

function lstatOrNull(p) {
  try {
    return fs.lstatSync(p);
  } catch {
    return null;
  }
}

function deepestExisting(abs) {
  let cur = abs;
  while (true) {
    if (lstatOrNull(cur)) return cur;
    const parent = path.dirname(cur);
    if (parent === cur) return cur;
    cur = parent;
  }
}

function toPosix(p) {
  return p.split(path.sep).join('/');
}

function looksLikeReservedDevice(abs) {
  if (!CASE_INSENSITIVE) return false;
  return path.basename(abs).split('.')[0].match(/^(con|prn|aux|nul|com[1-9]|lpt[1-9])$/i) !== null;
}

/**
 * Resolve a path argument relative to the workspace and enforce containment when requested.
 * Throws PathSafetyError with a model-readable explanation on unsafe input.
 */
export function resolveAgentPath(workspaceRoot, rawPath, { allowOutside = false, dataDir = null } = {}) {
  if (typeof rawPath !== 'string') throw new PathSafetyError('路径必须是字符串。');
  const raw = rawPath.trim();
  if (!raw) throw new PathSafetyError('路径不能为空。请给出相对于工作区的文件路径，例如 "notes.txt"。');
  if (raw.includes('\0')) throw new PathSafetyError('路径中包含非法字符。');
  if (raw.length > 900) throw new PathSafetyError('路径过长。请使用工作区内的相对路径。');

  const rootReal = realOrNull(workspaceRoot);
  if (!rootReal) throw new PathSafetyError('配置的工作区目录不存在，请先在设置中修正工作区路径。');
  const candidate = path.isAbsolute(raw) ? path.resolve(raw) : path.resolve(rootReal, raw);
  if (looksLikeReservedDevice(candidate)) throw new PathSafetyError('不能使用 Windows 保留设备名作为文件路径。');

  const leafStat = lstatOrNull(candidate);
  const exists = !!leafStat;
  const ancestor = deepestExisting(candidate);
  const ancestorReal = realOrNull(ancestor) ?? ancestor;
  const realLeaf = exists ? realOrNull(candidate) : null;
  const virtualReal = realLeaf ?? path.join(ancestorReal, path.relative(ancestor, candidate));

  if (!allowOutside) {
    if (!isWithin(rootReal, candidate, { allowEqual: true })) {
      throw new PathSafetyError('只能操作工作区内的路径。请使用工作区内的相对路径，例如 "notes.txt"。');
    }
    if (!isWithin(rootReal, virtualReal, { allowEqual: true })) {
      throw new PathSafetyError('这个路径通过符号链接或快捷方式指向工作区之外，已被拦截。');
    }
  }

  if (leafStat?.isSymbolicLink()) {
    throw new PathSafetyError('不支持通过符号链接操作文件。请改用工作区中的真实文件路径。');
  }

  if (dataDir) {
    const dataReal = realOrNull(dataDir);
    if (dataReal && (isWithin(dataReal, virtualReal, { allowEqual: true }) || isWithin(dataReal, candidate, { allowEqual: true }))) {
      throw new PathSafetyError('应用的数据目录受保护，文件工具不能读取或修改其中的内容。');
    }
  }

  const insideRoot = isWithin(rootReal, candidate, { allowEqual: true });
  const rel = insideRoot ? toPosix(path.relative(rootReal, candidate)) : candidate;
  return {
    workspaceReal: rootReal,
    abs: candidate,
    canonical: virtualReal,
    rel,
    insideRoot,
    exists,
    isDirectory: !!leafStat?.isDirectory(),
    isFile: !!leafStat?.isFile(),
    size: leafStat?.size ?? 0,
    mtimeMs: leafStat?.mtimeMs ?? null,
  };
}

function protectedRoots(dataDir) {
  const roots = [];
  const add = (p, mode, label) => {
    if (!p) return;
    const r = realOrNull(p) ?? path.resolve(p);
    roots.push({ path: r, mode, label });
  };
  const home = os.homedir();
  const systemRoot = process.env.SystemRoot || process.env.WINDIR || 'C:\\Windows';
  add(systemRoot, 'subtree', 'Windows 系统目录');
  add(path.join(systemRoot, 'System32'), 'subtree', 'Windows 系统目录');
  add(process.env.ProgramFiles || 'C:\\Program Files', 'subtree', 'Program Files 目录');
  add(process.env['ProgramFiles(x86)'] || 'C:\\Program Files (x86)', 'subtree', 'Program Files 目录');
  add(process.env.ProgramData || 'C:\\ProgramData', 'subtree', 'ProgramData 目录');
  add(home, 'exact', '用户主目录本身');
  add(path.dirname(home), 'exact', '用户目录的上级目录');
  add(dataDir, 'subtree', 'Potato 的应用数据目录');
  return roots;
}

/**
 * Returns a human-readable reason if a mutation must be blocked even in fully-trusted mode.
 * This is a last-resort guard against catastrophic paths, not a substitute for OS permissions.
 */
export function mutationSafetyReason(absPath, { dataDir = null } = {}) {
  const absolute = path.resolve(absPath);
  const parsed = path.parse(absolute);
  if (samePath(absolute, parsed.root)) return '不能修改或删除磁盘根目录。';
  const existingAncestor = deepestExisting(absolute);
  const ancestorReal = realOrNull(existingAncestor) ?? existingAncestor;
  const leafReal = realOrNull(absolute);
  const virtual = leafReal ?? path.join(ancestorReal, path.relative(existingAncestor, absolute));

  for (const root of protectedRoots(dataDir)) {
    const hit = root.mode === 'subtree'
      ? isWithin(root.path, absolute, { allowEqual: true }) || isWithin(root.path, virtual, { allowEqual: true })
      : samePath(root.path, absolute) || samePath(root.path, virtual);
    if (hit) {
      if (root.label === 'Potato 的应用数据目录') {
        return '应用数据目录（设置、Skills、会话记录）受保护，工具不能修改它。';
      }
      if (root.label === '用户主目录本身' || root.label === '用户目录的上级目录') {
        return `不能修改或删除${root.label}，请指定其中的具体文件或子目录。`;
      }
      return `不能修改或删除${root.label}中的内容。这是所有权限模式下都生效的安全阀；如确有需要，请由你手动处理。`;
    }
  }
  return null;
}

export function validateWorkspaceDirectory(candidate, { dataDir }) {
  if (typeof candidate !== 'string' || !candidate.trim()) throw new Error('工作区路径不能为空。');
  if (!path.isAbsolute(candidate)) throw new Error('工作区路径必须是绝对路径，例如 D:\\Projects\\my-app。');
  const absolute = path.resolve(candidate);
  let stat;
  try {
    stat = fs.statSync(absolute);
  } catch {
    throw new Error('工作区目录不存在。请先创建文件夹，再填写它的绝对路径。');
  }
  if (!stat.isDirectory()) throw new Error('工作区路径必须指向一个文件夹。');
  const real = realOrNull(absolute);
  if (!real) throw new Error('无法解析工作区目录。');
  const dataReal = realOrNull(dataDir) ?? path.resolve(dataDir);
  if (isWithin(real, dataReal, { allowEqual: true })) throw new Error('工作区不能是应用数据目录，也不能包含应用数据目录。请另选一个文件夹。');
  const reason = mutationSafetyReason(real, { dataDir: null });
  if (reason) throw new Error(`不能把此目录设为工作区：${reason}`);
  return real;
}
