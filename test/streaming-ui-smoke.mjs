// Optional browser smoke test for live model output.
// Requires Microsoft Edge on Windows. Runs against the real frontend + backend
// with the deterministic fake LM Studio server (no real model needed).
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import net from 'node:net';
import { spawn } from 'node:child_process';
import { createHarness } from './unit/helpers.mjs';

const EDGE_PATHS = [
  'C:\\Program Files (x86)\\Microsoft\\Edge\\Application\\msedge.exe',
  'C:\\Program Files\\Microsoft\\Edge\\Application\\msedge.exe',
];
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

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
    await this.send('Page.enable');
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
    const started = Date.now();
    while (Date.now() - started < timeoutMs) {
      if (await this.eval(expression)) return;
      await sleep(20);
    }
    const text = await this.eval('document.body?.innerText?.slice(0, 2000) || ""').catch(() => '');
    throw new Error(`Timed out waiting for ${label}.\nPage text:\n${text}`);
  }
  close() { try { this.ws.close(); } catch {} }
}

async function main() {
  const edgePath = EDGE_PATHS.find((p) => fs.existsSync(p));
  if (!edgePath) throw new Error('Microsoft Edge not found; this optional UI smoke test needs Edge.');
  const h = await createHarness();
  const profile = fs.mkdtempSync(path.join(os.tmpdir(), 'potato-edge-'));
  const debugPort = await freePort();
  const edge = spawn(edgePath, [
    '--headless=new',
    `--remote-debugging-port=${debugPort}`,
    `--user-data-dir=${profile}`,
    '--remote-allow-origins=*',
    '--no-first-run',
    '--no-default-browser-check',
    '--disable-gpu',
    '--hide-scrollbars',
    'about:blank',
  ], { stdio: 'ignore', windowsHide: true });
  let cdp = null;
  try {
    let page = null;
    for (let i = 0; i < 100 && !page; i += 1) {
      try {
        const list = await (await fetch(`http://127.0.0.1:${debugPort}/json/list`)).json();
        page = list.find((t) => t.type === 'page' && t.webSocketDebuggerUrl);
      } catch {}
      if (!page) await sleep(100);
    }
    if (!page) throw new Error('Could not connect to Edge DevTools.');
    cdp = new CDP(page.webSocketDebuggerUrl);
    await cdp.open();
    await cdp.send('Page.navigate', { url: h.url });
    await cdp.waitFor('document.readyState === "complete" && !!document.getElementById("send-btn")', 10000, 'app page');
    await cdp.waitFor('!!document.getElementById("prompt") && !document.getElementById("prompt").disabled', 10000, 'composer');

    const reasoning = '第一步先确认问题，再组织答案。';
    const answer = '这是实时显示的完整最终答案。';
    h.lm.enqueue({
      chunks: [
        { channel: 'reasoning', text: '第一步', delayMs: 80 },
        { channel: 'reasoning', text: '先确认问题，', delayMs: 80 },
        { channel: 'reasoning', text: '再组织答案。', delayMs: 80 },
        { channel: 'content', text: '这是', delayMs: 300 },
        { channel: 'content', text: '实时显示的', delayMs: 300 },
        { channel: 'content', text: '完整最终答案。', delayMs: 300 },
      ],
      finishDelayMs: 400,
    });

    await cdp.eval(`(() => {
      const p = document.getElementById('prompt');
      p.value = '请先思考，再给我一个完整回答。';
      p.dispatchEvent(new Event('input', { bubbles: true }));
      document.getElementById('send-btn').click();
      return true;
    })()`);

    let sawLive = false;
    let sawLiveOpen = false;
    let sawThoughtPartial = false;
    let sawAnswerPartial = false;
    let shot = null;
    let liveFocusResult = null;
    let minUserOpacity = 1;
    let minBodyOpacity = 1;
    let userNodeStable = true;
    const started = Date.now();
    while (Date.now() - started < 8000) {
      const snap = await cdp.eval(`(() => {
        const card = document.querySelector('.event-model .model-card');
        const userEl = document.querySelector('.event-user');
        if (!window.__smokeUserNode && userEl) window.__smokeUserNode = userEl;
        return {
          live: !!card && card.classList.contains('streaming'),
          open: !!card && card.classList.contains('open'),
          thought: document.querySelector('.model-thought')?.textContent || '',
          raw: document.querySelector('.model-raw')?.textContent || '',
          assistant: document.querySelector('.event-assistant .markdown')?.innerText || '',
          done: !document.querySelector('.model-card.streaming') && !!document.querySelector('.event-assistant'),
          userOpacity: userEl ? Number(getComputedStyle(userEl).opacity) : 1,
          bodyOpacity: document.querySelector('.model-body') ? Number(getComputedStyle(document.querySelector('.model-body')).opacity) : 1,
          sameUserNode: !window.__smokeUserNode || window.__smokeUserNode === userEl,
        };
      })()`);
      if (snap.live) {
        sawLive = true;
        if (snap.open) sawLiveOpen = true;
        if (snap.thought.length > 0 && snap.thought.length < reasoning.length) sawThoughtPartial = true;
        if (sawAnswerPartial) {
          minUserOpacity = Math.min(minUserOpacity, snap.userOpacity);
          if (snap.open) minBodyOpacity = Math.min(minBodyOpacity, snap.bodyOpacity);
          if (!snap.sameUserNode) userNodeStable = false;
        }
        if (snap.raw.length > 0 && snap.raw.length < answer.length) {
          sawAnswerPartial = true;
          if (!shot) {
            shot = await cdp.send('Page.captureScreenshot', { format: 'png' });
          }
          if (!liveFocusResult) {
            const before = await cdp.eval(`(() => {
              const btn = document.querySelector('.model-head');
              btn.focus({ preventScroll: true });
              window.__smokeLiveBtn = btn;
              btn.click();
              return {
                closed: !document.querySelector('.event-model .model-card').classList.contains('open'),
                focused: document.activeElement === btn,
              };
            })()`);
            assert.equal(before.closed, true);
            assert.equal(before.focused, true);
            await sleep(300);
            const after = await cdp.eval(`(() => {
              const btn = window.__smokeLiveBtn;
              const card = document.querySelector('.event-model .model-card');
              const result = {
                sameButton: !!btn && btn.isConnected,
                focused: document.activeElement === btn,
                closed: !card.classList.contains('open'),
                stillStreaming: card.classList.contains('streaming'),
              };
              btn.click();
              result.reopened = card.classList.contains('open');
              return result;
            })()`);
            liveFocusResult = after;
          }
        }
      }
      if (snap.done) break;
      await sleep(30);
    }
    assert.ok(sawLive, 'expected a live .model-card.streaming while the fake model is streaming');
    assert.ok(sawLiveOpen, 'expected the streaming model card to auto-open');
    assert.ok(sawThoughtPartial, 'expected partial reasoning inside an open model card before completion');
    assert.ok(sawAnswerPartial, 'expected partial answer text while streaming');
    assert.ok(liveFocusResult, 'expected to exercise focus/toggle while the stream was still active');
    assert.deepEqual(liveFocusResult, { sameButton: true, focused: true, closed: true, stillStreaming: true, reopened: true });
    assert.equal(userNodeStable, true, 'streaming updates must not rebuild the existing user message node');
    assert.ok(minUserOpacity >= 0.95, `user bubble faded during streaming (min opacity ${minUserOpacity})`);
    assert.ok(minBodyOpacity >= 0.95, `live model body faded during streaming (min opacity ${minBodyOpacity})`);

    await cdp.waitFor('!!document.querySelector(".event-assistant .markdown") && !document.querySelector(".model-card.streaming")', 10000, 'final answer');
    const finalState = await cdp.eval(`(() => {
      const card = document.querySelector('.event-model .model-card');
      const thought = document.querySelector('.model-thought');
      const raw = document.querySelector('.model-raw');
      return {
        thought: thought?.textContent || '',
        raw: raw?.textContent || '',
        assistant: document.querySelector('.event-assistant .markdown')?.innerText || '',
        open: !!card && card.classList.contains('open'),
        foot: document.querySelector('.model-foot')?.textContent || '',
        thoughtMaxHeight: thought ? getComputedStyle(thought).maxHeight : '',
        rawMaxHeight: raw ? getComputedStyle(raw).maxHeight : '',
      };
    })()`);
    assert.equal(finalState.thought, reasoning);
    assert.equal(finalState.raw, answer);
    assert.match(finalState.assistant, /这是实时显示的完整最终答案。/);
    assert.equal(finalState.open, true);
    assert.match(finalState.foot, /思维链 tokens：\d+ \/ 400/);
    assert.match(finalState.foot, new RegExp(`输出 tokens：${answer.length} \\/ 400`));
    assert.equal(finalState.thoughtMaxHeight, 'none');
    assert.equal(finalState.rawMaxHeight, 'none');

    // Toggling must be in place: open state changes without resetting scroll/focus.
    const toggleState = await cdp.eval(`(() => {
      const scroller = document.getElementById('chat-scroll');
      scroller.style.scrollBehavior = 'auto';
      scroller.scrollTop = Math.min(50, Math.max(0, scroller.scrollHeight - scroller.clientHeight));
      const scrollBefore = scroller.scrollTop;
      const btn = document.querySelector('.model-head');
      btn.focus({ preventScroll: true });
      btn.click();
      const closed = !document.querySelector('.event-model .model-card').classList.contains('open');
      const expandedAfterClose = btn.getAttribute('aria-expanded');
      btn.click();
      const reopened = document.querySelector('.event-model .model-card').classList.contains('open');
      return { closed, expandedAfterClose, reopened, scrollBefore, scrollAfter: scroller.scrollTop, focused: document.activeElement === btn };
    })()`);
    assert.equal(toggleState.closed, true);
    assert.equal(toggleState.expandedAfterClose, 'false');
    assert.equal(toggleState.reopened, true);
    assert.equal(toggleState.scrollAfter, toggleState.scrollBefore);
    assert.equal(toggleState.focused, true);
    assert.deepEqual(cdp.issues, [], `browser console/runtime issues: ${cdp.issues.join('; ')}`);

    if (shot) {
      const shotPath = path.join(os.tmpdir(), 'potato-live-streaming.png');
      fs.writeFileSync(shotPath, Buffer.from(shot.data, 'base64'));
      console.log(`Live screenshot: ${shotPath}`);
    }
    await cdp.eval('document.getElementById("chat-scroll").scrollTop = 0; true');
    const finalShot = await cdp.send('Page.captureScreenshot', { format: 'png' });
    const finalShotPath = path.join(os.tmpdir(), 'potato-live-final.png');
    fs.writeFileSync(finalShotPath, Buffer.from(finalShot.data, 'base64'));
    console.log(`Final screenshot: ${finalShotPath}`);
    console.log('STREAMING UI SMOKE OK');
  } finally {
    cdp?.close();
    try { edge.kill(); } catch {}
    await sleep(200);
    await h.close();
    try { fs.rmSync(profile, { recursive: true, force: true }); } catch {}
  }
}

await main();
