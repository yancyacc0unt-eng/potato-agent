import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawn, spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const INSPECTOR_PATH = path.join(__dirname, 'ps-inspect.ps1');

export const MAX_PS_TIMEOUT_SECONDS = 120;
export const DEFAULT_PS_TIMEOUT_SECONDS = 30;
export const PS_OUTPUT_LIMIT_BYTES = 64 * 1024;

function powershellExe() {
  const systemRoot = process.env.SystemRoot || process.env.WINDIR || 'C:\\Windows';
  const full = path.join(systemRoot, 'System32', 'WindowsPowerShell', 'v1.0', 'powershell.exe');
  return fs.existsSync(full) ? full : 'powershell.exe';
}

export function sanitizeEnv(source = process.env) {
  const out = {};
  for (const [key, value] of Object.entries(source)) {
    if (typeof value !== 'string') continue;
    if (/^(DSH_|POTATO_)/i.test(key)) continue;
    if (/(KEY|TOKEN|SECRET|PASS(?:WORD|WD)?|CREDENTIAL|COOKIE|AUTH|SESSION)/i.test(key)) continue;
    out[key] = value;
  }
  return out;
}

function dangerousRemoveTarget(text) {
  const s = String(text).trim().replace(/^["']|["']$/g, '').toLowerCase();
  if (!s) return false;
  if (s === '~' || s === '$home' || s.startsWith('$home\\') || s.startsWith('$home/')) return true;
  if (/\$env:(systemroot|windir|systemdrive|programfiles|programfiles\(x86\)|programdata|userprofile|home)\b/i.test(s)) return true;
  if (s === 'c:\\users' || s === 'c:/users' || s === 'c:\\users\\*' || s === 'c:/users/*') return true;
  if (/^[a-z]:[\\/]*\*?$/.test(s)) return true;
  if (/^[a-z]:[\\/](windows|program files|program files \(x86\)|programdata)(?:[\\/].*)?$/i.test(s)) return true;
  if (/^[a-z]:[\\/]users[\\/][^\\/]+(?:[\\/].*)?$/i.test(s)) {
    // Removing any user's profile directory itself (or a wildcard below it) is treated as catastrophic.
    const rest = s.replace(/^[a-z]:[\\/]users[\\/][^\\/]+/i, '').replace(/^[\\/]+/, '');
    if (rest === '' || rest === '*' || rest === '.*') return true;
  }
  if (/^(hklm|hkcu|hkey_local_machine|hkey_current_user):?[\\/](system|sam|security|software[\\/]microsoft[\\/]windows)\b/i.test(s)) return true;
  if (/\\registry\\machine\\(system|sam|security|software\\microsoft\\windows)\b/i.test(s)) return true;
  return false;
}

const CATASTROPHIC_COMMANDS = new Set([
  'format-volume', 'clear-disk', 'initialize-disk', 'remove-partition', 'resize-partition',
  'set-partition', 'new-partition', 'diskpart', 'bcdedit', 'bootrec', 'bootcfg', 'bootsect',
  'shutdown', 'stop-computer', 'restart-computer', 'logoff', 'set-executionpolicy',
  'clear-recyclebin', 'vssadmin', 'wbadmin', 'cipher', 'invoke-expression', 'iex',
]);

const REMOVE_COMMANDS = new Set(['remove-item', 'ri', 'rm', 'del', 'erase', 'rd', 'rmdir']);
const REMOVEALIASES = /(?:\bremove-item\b|\bri\b|\brm\b|\bdel\b|\berase\b|\brd\b|\brmdir\b)/i;

/**
 * Inspect a command without executing it. Returns safety findings derived from the PowerShell AST.
 * This is a pragmatic guardrail for accidental destruction, not a hardened OS sandbox.
 */
export function evaluatePowerShellInspection(command, inspection) {
  if (!inspection?.valid) {
    const details = Array.isArray(inspection?.errors) ? inspection.errors.join('；') : '无法解析命令';
    return { allowed: false, blocked: false, syntaxError: true, reason: `PowerShell 语法错误：${details}` };
  }

  const commands = Array.isArray(inspection.commands) ? inspection.commands : [];
  const lowered = commands.map((c) => String(c.name || '').toLowerCase());
  for (const name of lowered) {
    if (CATASTROPHIC_COMMANDS.has(name)) {
      return { allowed: false, blocked: true, syntaxError: false, reason: `命令 "${name}" 属于高风险操作，Potato 的硬安全阀禁止执行。` };
    }
  }

  // Block obvious dynamic/obfuscated execution patterns that can hide catastrophic commands.
  const compact = String(command).replace(/\s+/g, ' ');
  if (/\b(?:powershell|pwsh)(?:\.exe)?\b[^\r\n]*(?:-enc(?:odedcommand)?\b|-e\s+[A-Za-z0-9+/=]{20,})/i.test(compact)) {
    return { allowed: false, blocked: true, syntaxError: false, reason: '不允许通过编码参数启动嵌套 PowerShell（可能绕过安全检查）。' };
  }
  if (/\breg(?:\.exe)?\s+delete\s+[^\r\n]*(?:hklm|hkey_local_machine)\\(?:system|sam|security|software\\microsoft\\windows)\b/i.test(compact)) {
    return { allowed: false, blocked: true, syntaxError: false, reason: '不允许修改 Windows 关键注册表配置。' };
  }
  if (/\b(?:format(?:\.com)?\s+[a-z]:|diskpart(?:\.exe)?\b|bcdedit(?:\.exe)?\b)/i.test(compact)) {
    return { allowed: false, blocked: true, syntaxError: false, reason: '命令涉及格式化磁盘或修改启动/分区配置，已被硬安全阀拦截。' };
  }
  if (/\b(?:set|add)-mppreference\b[^\r\n]*(?:disable|exclusion)/i.test(compact)) {
    return { allowed: false, blocked: true, syntaxError: false, reason: '不允许关闭或绕过 Microsoft Defender 防护。' };
  }

  for (let i = 0; i < commands.length; i++) {
    const c = commands[i];
    const name = lowered[i];
    if (REMOVE_COMMANDS.has(name)) {
      const targets = (c.args || []).filter((a) => typeof a === 'string' && !a.trim().startsWith('-'));
      if (targets.some(dangerousRemoveTarget)) {
        return { allowed: false, blocked: true, syntaxError: false, reason: '该删除命令的目标是系统目录、磁盘根目录或用户主目录等关键位置，已被硬安全阀拦截。' };
      }
    }
  }

  if (REMOVEALIASES.test(compact) && /(?:\$env:(?:systemroot|windir|systemdrive|programfiles|programfiles\(x86\)|programdata|userprofile|home)\b|\$home\b|["']?[a-z]:[\\/](?:\*|windows\b|program files\b|programdata\b))/i.test(compact)) {
    return { allowed: false, blocked: true, syntaxError: false, reason: '删除命令涉及系统目录、磁盘根目录或用户主目录等关键位置，已被硬安全阀拦截。' };
  }

  return { allowed: true, blocked: false, syntaxError: false, reason: null };
}

function runInspector(command) {
  return new Promise((resolve) => {
    const env = sanitizeEnv();
    env.POTATO_CHECK_B64 = Buffer.from(command, 'utf8').toString('base64');
    let child;
    try {
      child = spawn(powershellExe(), ['-NoLogo', '-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-File', INSPECTOR_PATH], {
        windowsHide: true,
        env,
        stdio: ['ignore', 'pipe', 'pipe'],
      });
    } catch (error) {
      resolve({ valid: false, errors: [error.message], commands: [] });
      return;
    }
    const out = [];
    const err = [];
    let settled = false;
    const finish = (value) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      resolve(value);
    };
    const timer = setTimeout(() => {
      try { killProcessTree(child.pid); } catch {}
      finish({ valid: false, errors: ['安全检查超时'], commands: [] });
    }, 12000);
    child.stdout.on('data', (d) => out.push(d));
    child.stderr.on('data', (d) => err.push(d));
    child.on('error', (error) => finish({ valid: false, errors: [`无法启动 PowerShell 安全检查：${error.message}`], commands: [] }));
    child.on('close', () => {
      const text = Buffer.concat(out).toString('utf8').trim();
      try {
        const start = text.indexOf('{');
        const end = text.lastIndexOf('}');
        if (start >= 0 && end >= start) {
          finish(JSON.parse(text.slice(start, end + 1)));
        } else {
          finish({ valid: false, errors: [Buffer.concat(err).toString('utf8').trim() || '安全检查没有返回结果'], commands: [] });
        }
      } catch (error) {
        finish({ valid: false, errors: [`无法读取安全检查结果：${error.message}`], commands: [] });
      }
    });
  });
}

export async function inspectPowerShell(command) {
  const inspection = await runInspector(command);
  return { inspection, ...evaluatePowerShellInspection(command, inspection) };
}

function killProcessTree(pid) {
  if (!pid) return;
  if (process.platform === 'win32') {
    try {
      spawnSync('taskkill.exe', ['/PID', String(pid), '/T', '/F'], { windowsHide: true, stdio: 'ignore', timeout: 5000 });
    } catch {}
  } else {
    try { process.kill(pid, 'SIGKILL'); } catch {}
  }
}

function buildRunnerScript() {
  return [
    "$ErrorActionPreference = 'Stop'",
    "$ProgressPreference = 'SilentlyContinue'",
    "try { [Console]::OutputEncoding = [System.Text.UTF8Encoding]::new($false); $OutputEncoding = [Console]::OutputEncoding } catch {}",
    'try {',
    "  $__potato_code = [Text.Encoding]::UTF8.GetString([Convert]::FromBase64String($env:POTATO_PS_RUN_B64))",
    "  Remove-Item Env:POTATO_PS_RUN_B64 -ErrorAction SilentlyContinue",
    '  $global:LASTEXITCODE = 0',
    '  & ([ScriptBlock]::Create($__potato_code))',
    '  if ($null -ne $LASTEXITCODE -and $LASTEXITCODE -ne 0) { exit [int]$LASTEXITCODE }',
    '  exit 0',
    '} catch {',
    '  [Console]::Error.WriteLine($_.Exception.Message)',
    '  exit 1',
    '}',
  ].join('\n');
}

/**
 * Run a PowerShell command after the safety inspection. Never executes a blocked command.
 */
export async function runPowerShell(command, { cwd, timeoutSeconds = DEFAULT_PS_TIMEOUT_SECONDS, signal } = {}) {
  const timeout = Math.max(1, Math.min(MAX_PS_TIMEOUT_SECONDS, Number(timeoutSeconds) || DEFAULT_PS_TIMEOUT_SECONDS));
  const inspected = await inspectPowerShell(command);
  if (!inspected.allowed) {
    return {
      ok: false,
      blocked: !!inspected.blocked,
      syntax_error: !!inspected.syntaxError,
      exit_code: null,
      timed_out: false,
      cancelled: false,
      duration_ms: 0,
      stdout: '',
      stderr: '',
      error: inspected.reason,
    };
  }
  if (signal?.aborted) {
    return { ok: false, blocked: false, exit_code: null, timed_out: false, cancelled: true, duration_ms: 0, stdout: '', stderr: '', error: '任务已取消。' };
  }

  const env = sanitizeEnv();
  env.POTATO_PS_RUN_B64 = Buffer.from(command, 'utf8').toString('base64');
  const encodedWrapper = Buffer.from(buildRunnerScript(), 'utf16le').toString('base64');
  const started = Date.now();

  return await new Promise((resolve) => {
    let child;
    try {
      child = spawn(powershellExe(), ['-NoLogo', '-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-EncodedCommand', encodedWrapper], {
        cwd,
        env,
        windowsHide: true,
        stdio: ['ignore', 'pipe', 'pipe'],
      });
    } catch (error) {
      resolve({ ok: false, blocked: false, exit_code: null, timed_out: false, cancelled: false, duration_ms: 0, stdout: '', stderr: '', error: error.message });
      return;
    }

    const outChunks = [];
    const errChunks = [];
    let outBytes = 0;
    let errBytes = 0;
    let outTruncated = false;
    let errTruncated = false;
    let timedOut = false;
    let cancelled = false;
    let finished = false;
    let timeoutTimer;

    const terminate = () => {
      try { killProcessTree(child.pid); } catch {}
      try { child.kill(); } catch {}
    };
    const onAbort = () => {
      cancelled = true;
      terminate();
    };
    const finish = (code, spawnError = null) => {
      if (finished) return;
      finished = true;
      clearTimeout(timeoutTimer);
      signal?.removeEventListener('abort', onAbort);
      const stdout = Buffer.concat(outChunks).toString('utf8').trimEnd();
      const stderr = Buffer.concat(errChunks).toString('utf8').trimEnd();
      const exitCode = typeof code === 'number' ? code : null;
      const ok = exitCode === 0 && !timedOut && !cancelled && !spawnError;
      resolve({
        ok,
        blocked: false,
        exit_code: exitCode,
        timed_out: timedOut,
        cancelled,
        duration_ms: Date.now() - started,
        stdout,
        stderr,
        stdout_truncated: outTruncated,
        stderr_truncated: errTruncated,
        error: spawnError ? spawnError.message : timedOut ? `命令超过 ${timeout} 秒，已终止。` : cancelled ? '任务已取消，命令已终止。' : null,
      });
    };

    child.stdout.on('data', (chunk) => {
      if (outBytes >= PS_OUTPUT_LIMIT_BYTES) { outTruncated = true; return; }
      const remaining = PS_OUTPUT_LIMIT_BYTES - outBytes;
      if (chunk.length > remaining) { outTruncated = true; outChunks.push(chunk.subarray(0, remaining)); outBytes += remaining; }
      else { outChunks.push(chunk); outBytes += chunk.length; }
    });
    child.stderr.on('data', (chunk) => {
      if (errBytes >= PS_OUTPUT_LIMIT_BYTES) { errTruncated = true; return; }
      const remaining = PS_OUTPUT_LIMIT_BYTES - errBytes;
      if (chunk.length > remaining) { errTruncated = true; errChunks.push(chunk.subarray(0, remaining)); errBytes += remaining; }
      else { errChunks.push(chunk); errBytes += chunk.length; }
    });
    child.on('error', (error) => finish(null, error));
    child.on('close', (code) => finish(code));
    signal?.addEventListener('abort', onAbort, { once: true });
    timeoutTimer = setTimeout(() => { timedOut = true; terminate(); }, timeout * 1000);
  });
}
