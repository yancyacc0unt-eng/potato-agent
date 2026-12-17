// End-to-end test of the packaged WebView2 desktop app.
// Requires: a completed build (build.cmd) and a running LM Studio with the model loaded.
// The test launches the packaged exe with isolated data/workspace folders, connects to its
// WebView2 page through a temporary CDP port, clicks a starter card, verifies the live answer,
// closes the window, and verifies the bundled backend process is gone.
import assert from 'node:assert/strict';
import { spawn, spawnSync } from 'node:child_process';
import fs from 'node:fs';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const EXE = process.env.POTATO_DESKTOP_EXE
  ? path.resolve(process.env.POTATO_DESKTOP_EXE)
  : path.join(ROOT, 'dist', 'PotatoAgent', 'PotatoAgent.exe');
const TEST_ROOT = fs.mkdtempSync(path.join(os.tmpdir(), 'potato-desktop-smoke-'));
const APPDATA = path.join(TEST_ROOT, 'appdata');
const WORKSPACE = path.join(TEST_ROOT, 'workspace');
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

if (!fs.existsSync(EXE)) {
  console.error('Desktop package is missing. Run build.cmd first.');
  process.exit(1);
}

function freePort() {
  return new Promise((resolve, reject) => {
    const server = net.createServer();
    server.once('error', reject);
    server.listen(0, '127.0.0.1', () => {
      const port = server.address().port;
      server.close(() => resolve(port));
    });
  });
}

function taskkill(pid, force = false) {
  const args = ['/PID', String(pid), '/T'];
  if (force) args.push('/F');
  return spawnSync('taskkill.exe', args, { windowsHide: true, stdio: 'ignore' });
}

class CDP {
  constructor(wsUrl) {
    this.ws = new WebSocket(wsUrl);
    this.seq = 0;
    this.pending = new Map();
    this.issues = [];
    this.ws.addEventListener('message', (event) => {
      const msg = JSON.parse(event.data);
      if (msg.id && this.pending.has(msg.id)) {
        const p = this.pending.get(msg.id);
        this.pending.delete(msg.id);
        if (msg.error) p.reject(new Error(JSON.stringify(msg.error)));
        else p.resolve(msg.result);
      } else if (msg.method === 'Runtime.exceptionThrown') {
        this.issues.push('EXCEPTION ' + (msg.params.exceptionDetails?.exception?.description || msg.params.exceptionDetails?.text));
      } else if (msg.method === 'Runtime.consoleAPICalled' && msg.params.type === 'error') {
        this.issues.push('CONSOLE ' + msg.params.args.map((a) => a.value ?? a.description).join(' '));
      } else if (msg.method === 'Log.entryAdded' && msg.params.entry.level === 'error') {
        this.issues.push('LOG ' + msg.params.entry.text);
      }
    });
  }
  async open() {
    await new Promise((resolve, reject) => {
      this.ws.addEventListener('open', resolve, { once: true });
      this.ws.addEventListener('error', reject, { once: true });
    });
    await this.send('Runtime.enable');
    await this.send('Log.enable');
  }
  send(method, params = {}) {
    return new Promise((resolve, reject) => {
      const id = ++this.seq;
      this.pending.set(id, { resolve, reject });
      this.ws.send(JSON.stringify({ id, method, params }));
    });
  }
  async eval(expression) {
    const res = await this.send('Runtime.evaluate', { expression, awaitPromise: true, returnByValue: true });
    if (res.exceptionDetails) throw new Error(res.exceptionDetails.exception?.description || res.exceptionDetails.text);
    return res.result.value;
  }
  async waitFor(expression, timeoutMs, label) {
    const start = Date.now();
    while (Date.now() - start < timeoutMs) {
      if (await this.eval(expression)) return;
      await sleep(250);
    }
    const text = await this.eval('document.body?.innerText?.slice(0, 1500) || ""').catch(() => '');
    throw new Error(`Timed out waiting for ${label}.\nPage text:\n${text}`);
  }
  close() { try { this.ws.close(); } catch {} }
}

let child = null;
let cdp = null;
let pageUrl = '';

async function main() {
  const debugPort = await freePort();
  console.log(`Launching ${EXE}`);
  console.log(`Isolated test data: ${TEST_ROOT}`);
  child = spawn(EXE, [], {
    env: {
      ...process.env,
      POTATO_APP_DATA_DIR: APPDATA,
      POTATO_APP_WORKSPACE_DIR: WORKSPACE,
      WEBVIEW2_ADDITIONAL_BROWSER_ARGUMENTS: `--remote-debugging-port=${debugPort} --remote-allow-origins=*`,
    },
    stdio: 'ignore',
    windowsHide: false,
  });
  child.on('error', (error) => console.error('spawn error:', error.message));

  let target = null;
  const deadline = Date.now() + 45000;
  while (Date.now() < deadline) {
    try {
      const res = await fetch(`http://127.0.0.1:${debugPort}/json/list`, { signal: AbortSignal.timeout(1000) });
      const pages = await res.json();
      target = pages.find((p) => p.type === 'page' && /^http:\/\/127\.0\.0\.1:\d+\//.test(p.url));
      if (target) break;
    } catch {}
    if (child.exitCode !== null) throw new Error(`Desktop wrapper exited early (${child.exitCode}). See ${path.join(APPDATA, 'logs', 'server.log')}`);
    await sleep(250);
  }
  if (!target) throw new Error('WebView2 page did not become reachable through CDP in 45 seconds.');
  pageUrl = target.url;
  console.log(`WebView2 page: ${target.url} (${target.title})`);

  cdp = new CDP(target.webSocketDebuggerUrl);
  await cdp.open();
  await cdp.waitFor(`document.readyState === 'complete' && document.querySelectorAll('.mode-btn').length === 3 && document.querySelector('#welcome') && !document.querySelector('#welcome').hidden`, 15000, 'welcome page');
  await cdp.waitFor(`/已连接|未连接|模型尚未加载|当前模型不在列表/.test(document.getElementById('lm-label')?.textContent || '')`, 15000, 'LM Studio status');

  const info = await cdp.eval(`(() => ({
    title: document.title,
    width: innerWidth, height: innerHeight,
    docWidth: document.documentElement.scrollWidth,
    welcomeVisible: !document.getElementById('welcome').hidden,
    modes: [...document.querySelectorAll('.mode-btn')].map(b => b.textContent.trim()),
    banner: document.getElementById('mode-banner-text').textContent,
    lm: document.getElementById('lm-label').textContent,
    model: document.getElementById('lm-model').textContent,
    threads: document.querySelectorAll('.thread-item').length,
    starterCards: document.querySelectorAll('.starter-card').length,
    health: null,
  }))()`);
  info.health = await cdp.eval(`fetch('/api/health').then(r => r.json())`);
  console.log('Page info:', JSON.stringify(info, null, 2));
  assert.match(info.title, /Potato Agent/);
  assert.equal(info.welcomeVisible, true);
  assert.deepEqual(info.modes, ['人工审查', '工作区内修改', '完全信任']);
  assert.equal(info.starterCards, 3);
  assert.equal(info.health.ok, true);
  assert.ok(info.docWidth <= info.width, `horizontal overflow: ${info.docWidth} > ${info.width}`);
  assert.match(info.lm, /LM Studio 已连接/, `LM Studio is not connected in the desktop UI: ${info.lm}`);

  // First-run workspace seeding and log file.
  const seededNotes = path.join(WORKSPACE, 'notes.txt');
  const seededReadme = path.join(WORKSPACE, 'README.md');
  assert.ok(fs.existsSync(seededNotes), 'notes.txt was not seeded on first run');
  assert.ok(fs.existsSync(seededReadme), 'README.md was not seeded on first run');
  assert.match(fs.readFileSync(seededNotes, 'utf8'), /苹果/);
  const logPath = path.join(APPDATA, 'logs', 'server.log');
  assert.ok(fs.existsSync(logPath), 'server.log missing');

  // Real-model UI interaction inside the packaged WebView2 window: click the first starter card.
  console.log('Clicking the first starter card (Read notes.txt) in the packaged WebView2 window...');
  await cdp.eval(`document.querySelectorAll('.starter-card')[0].click(); 'clicked'`);
  await cdp.waitFor(`!document.getElementById('timeline').hidden && !!document.querySelector('.event-assistant') && document.getElementById('cancel-btn').hidden`, 120000, 'live Read task to finish');
  const result = await cdp.eval(`(() => ({
    statuses: [...document.querySelectorAll('.tool-status')].map(e => e.textContent),
    assistant: document.querySelector('.event-assistant .markdown')?.innerText || '',
    notices: [...document.querySelectorAll('.notice-pill')].map(e => e.innerText),
    threads: document.querySelectorAll('.thread-item').length,
    sendLabel: document.getElementById('send-label').textContent,
    title: document.title,
  }))()`);
  console.log('Live UI result:', JSON.stringify(result, null, 2));
  assert.deepEqual(result.statuses, ['已完成']);
  assert.match(result.assistant, /苹果/);
  assert.equal(result.threads, 1);
  assert.equal(result.sendLabel, '发送');
  assert.equal(cdp.issues.length, 0, 'Console/runtime issues: ' + cdp.issues.join('\n'));

  // Persisted state belongs to the isolated appdata directory, not the developer data/ folder.
  assert.ok(fs.existsSync(path.join(APPDATA, 'data', 'state.json')), 'app did not persist state under isolated appdata');
  const state = JSON.parse(fs.readFileSync(path.join(APPDATA, 'data', 'state.json'), 'utf8'));
  assert.equal(state.settings.workspace, WORKSPACE);
  assert.equal(state.threads.length, 1);
  assert.equal(state.threads[0].events.some((e) => e.type === 'tool' && e.name === 'Read' && e.status === 'success'), true);

  // Close the window gracefully (WM_CLOSE) and verify the bundled backend is stopped.
  console.log('Closing the desktop window and checking backend cleanup...');
  cdp.close();
  cdp = null;
  // taskkill without /F does not reliably send WM_CLOSE to a GUI process; CloseMainWindow does.
  spawnSync('powershell.exe', [
    '-NoLogo', '-NoProfile', '-NonInteractive', '-Command',
    `$p = Get-Process -Id ${child.pid} -ErrorAction SilentlyContinue; if ($p) { $p.CloseMainWindow() | Out-Null }`,
  ], { windowsHide: true, stdio: 'ignore' });
  const exited = await Promise.race([
    new Promise((resolve) => child.once('exit', () => resolve(true))),
    sleep(10000).then(() => false),
  ]);
  if (!exited) {
    taskkill(child.pid, true);
    throw new Error('Desktop window did not close gracefully within 10 seconds.');
  }
  await sleep(500);
  let backendStillUp = false;
  try {
    const res = await fetch(pageUrl + 'api/health', { signal: AbortSignal.timeout(1000) });
    backendStillUp = res.ok;
  } catch {}
  assert.equal(backendStillUp, false, 'bundled backend is still reachable after the window closed');
  const logText = fs.readFileSync(logPath, 'utf8');
  assert.match(logText, /Backend healthy at http:\/\/127\.0\.0\.1:/);
  assert.match(logText, /Desktop window closed; stopping bundled backend\./);

  console.log('\nDESKTOP SMOKE OK: packaged WebView2 app launched, seeded its workspace, completed a real-model task, and cleaned up its backend.');
}

try {
  await main();
} catch (error) {
  console.error('\nDesktop smoke test failed:', error.stack || error.message);
  if (cdp?.issues?.length) console.error('Page issues:\n' + cdp.issues.join('\n'));
  process.exitCode = 1;
} finally {
  try { cdp?.close(); } catch {}
  if (child && child.exitCode === null) {
    taskkill(child.pid, true);
    await sleep(800);
  }
  try {
    fs.rmSync(TEST_ROOT, { recursive: true, force: true, maxRetries: 5, retryDelay: 300 });
  } catch (error) {
    console.error(`Could not remove test temp folder ${TEST_ROOT}: ${error.message}`);
  }
}
setTimeout(() => process.exit(process.exitCode || 0), 100);
