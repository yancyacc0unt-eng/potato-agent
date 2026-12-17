import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { inspectPowerShell, runPowerShell, sanitizeEnv } from '../../src/powershell.mjs';
import { makeTempDir, rmDir } from './helpers.mjs';

test('sanitizeEnv strips likely secrets and application variables', () => {
  const env = sanitizeEnv({ PATH: 'C:\\x', OPENAI_API_KEY: 'secret', MY_TOKEN: 't', PASSWORD: 'p', DSH_HOME: 'x', POTATO_PS_RUN_B64: 'y', NORMAL: 'ok' });
  assert.equal(env.PATH, 'C:\\x');
  assert.equal(env.NORMAL, 'ok');
  assert.equal(env.OPENAI_API_KEY, undefined);
  assert.equal(env.MY_TOKEN, undefined);
  assert.equal(env.PASSWORD, undefined);
  assert.equal(env.DSH_HOME, undefined);
  assert.equal(env.POTATO_PS_RUN_B64, undefined);
});

test('safety inspection allows ordinary commands and blocks catastrophic ones without running them', async () => {
  const safe = await inspectPowerShell('Get-ChildItem | Select-Object -First 5');
  assert.equal(safe.allowed, true);
  const bad = [
    'Format-Volume -DriveLetter C',
    'Remove-Item -Recurse -Force C:\\Windows',
    'Remove-Item -Recurse -Force $env:USERPROFILE',
    'Remove-Item -Recurse -Force C:\\',
    'Stop-Computer -Force',
    'Restart-Computer',
    'bcdedit /set bootmgr timeout 0',
    'Invoke-Expression "Remove-Item C:\\Windows"',
    'reg delete HKLM\\SYSTEM /f',
    'Set-MpPreference -DisableRealtimeMonitoring $true',
  ];
  for (const cmd of bad) {
    const result = await inspectPowerShell(cmd);
    assert.equal(result.allowed, false, `${cmd} should be blocked`);
    assert.equal(result.blocked, true, `${cmd} should report a policy block`);
  }
  const syntax = await inspectPowerShell('if (');
  assert.equal(syntax.allowed, false);
  assert.equal(syntax.syntaxError, true);
});

test('runs safe PowerShell in the requested cwd, captures UTF-8 output and isolates secrets', async (t) => {
  const cwd = makeTempDir('potato-ps-');
  t.after(() => rmDir(cwd));
  process.env.POTATO_TEST_SECRET = 'should-not-leak';
  t.after(() => { delete process.env.POTATO_TEST_SECRET; });
  const r = await runPowerShell("[Console]::WriteLine('你好，Potato'); (Get-Location).Path; Write-Output ('[' + $env:POTATO_TEST_SECRET + ']')", { cwd, timeoutSeconds: 20 });
  assert.equal(r.ok, true, JSON.stringify(r));
  assert.equal(r.exit_code, 0);
  assert.match(r.stdout, /你好，Potato/);
  assert.ok(r.stdout.toLowerCase().includes(cwd.toLowerCase()));
  assert.match(r.stdout, /\[\]/);
});

test('captures native failures and enforces timeout with process-tree cleanup', async (t) => {
  const cwd = makeTempDir('potato-ps-');
  t.after(() => rmDir(cwd));
  const fail = await runPowerShell('cmd /c exit 7', { cwd, timeoutSeconds: 15 });
  assert.equal(fail.ok, false);
  assert.equal(fail.exit_code, 7);
  const started = Date.now();
  const slow = await runPowerShell('Start-Sleep -Seconds 8', { cwd, timeoutSeconds: 1 });
  assert.equal(slow.ok, false);
  assert.equal(slow.timed_out, true);
  assert.ok(Date.now() - started < 7000, 'timed-out command should be killed promptly');
});

test('blocked commands never execute', async (t) => {
  const cwd = makeTempDir('potato-ps-');
  t.after(() => rmDir(cwd));
  const target = path.join(cwd, 'should-stay.txt');
  fs.writeFileSync(target, 'safe');
  const r = await runPowerShell(`Remove-Item -Recurse -Force C:\\Windows; Set-Content '${target}' 'pwned'`, { cwd, timeoutSeconds: 10 });
  assert.equal(r.blocked, true);
  assert.equal(r.ok, false);
  assert.equal(fs.readFileSync(target, 'utf8'), 'safe');
});
