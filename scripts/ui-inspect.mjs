// Ad-hoc CDP helper for inspecting the local UI in headless Edge.
import fs from 'node:fs';
import path from 'node:path';
const PORT = process.env.CDP_PORT || '9333';
const out = process.env.UI_OUT || 'test/.tmp/ui.png';
const actions = process.argv[2] || 'initial';

const pages = await (await fetch(`http://127.0.0.1:${PORT}/json/list`)).json();
const page = pages.find((p) => p.type === 'page' && p.url.includes('127.0.0.1:4317')) || pages.find((p) => p.type === 'page');
if (!page) throw new Error('no page target');
const ws = new WebSocket(page.webSocketDebuggerUrl);
let seq = 0;
const pending = new Map();
const logs = [];
ws.addEventListener('message', (event) => {
  const msg = JSON.parse(event.data);
  if (msg.id && pending.has(msg.id)) {
    const p = pending.get(msg.id);
    pending.delete(msg.id);
    if (msg.error) p.reject(new Error(JSON.stringify(msg.error)));
    else p.resolve(msg.result);
  } else if (msg.method === 'Runtime.exceptionThrown') {
    logs.push('EXCEPTION ' + (msg.params.exceptionDetails?.exception?.description || msg.params.exceptionDetails?.text));
  } else if (msg.method === 'Runtime.consoleAPICalled' && ['error', 'warning'].includes(msg.params.type)) {
    logs.push('CONSOLE ' + msg.params.type + ' ' + msg.params.args.map((a) => a.value ?? a.description).join(' '));
  } else if (msg.method === 'Log.entryAdded' && ['error', 'warning'].includes(msg.params.entry.level)) {
    logs.push('LOG ' + msg.params.entry.level + ' ' + msg.params.entry.text);
  }
});
await new Promise((resolve, reject) => { ws.addEventListener('open', resolve); ws.addEventListener('error', reject); });
function send(method, params = {}) {
  return new Promise((resolve, reject) => {
    const id = ++seq;
    pending.set(id, { resolve, reject });
    ws.send(JSON.stringify({ id, method, params }));
  });
}
async function evaluate(expression) {
  const res = await send('Runtime.evaluate', { expression, awaitPromise: true, returnByValue: true });
  if (res.exceptionDetails) throw new Error(res.exceptionDetails.exception?.description || res.exceptionDetails.text);
  return res.result.value;
}
await send('Runtime.enable');
await send('Log.enable');
await send('Page.enable');
await new Promise((r) => setTimeout(r, 800));

if (actions === 'reload') {
  await send('Page.reload', { ignoreCache: true });
  await new Promise((r) => setTimeout(r, 1600));
} else if (actions.startsWith('eval:')) {
  console.log('EVAL RESULT:', JSON.stringify(await evaluate(actions.slice(5)), null, 2));
  await new Promise((r) => setTimeout(r, 700));
}

const info = await evaluate(`(() => {
  const $ = (s) => document.querySelector(s);
  const rect = (s) => { const e = $(s); if (!e) return null; const r = e.getBoundingClientRect(); return {x:r.x,y:r.y,w:r.width,h:r.height,visible:!e.hidden && r.width>0 && r.height>0}; };
  return {
    title: document.title, hash: location.hash,
    ready: document.readyState,
    welcome: rect('#welcome'), timeline: rect('#timeline'),
    threadTitle: $('#thread-title')?.textContent,
    mode: [...document.querySelectorAll('.mode-btn')].map(b => ({mode:b.dataset.mode, checked:b.getAttribute('aria-checked'), disabled:b.disabled})),
    banner: $('#mode-banner-text')?.textContent,
    lm: $('#lm-label')?.textContent, lmModel: $('#lm-model')?.textContent,
    workspace: $('#workspace-name')?.textContent, workspaceTitle: $('#workspace-pill')?.title,
    threads: [...document.querySelectorAll('.thread-item')].map(e => e.querySelector('.thread-title')?.textContent),
    skills: $('#skill-count')?.textContent,
    promptDisabled: $('#prompt')?.disabled, sendDisabled: $('#send-btn')?.disabled, sendLabel: $('#send-label')?.textContent,
    lockbar: $('#composer-lockbar')?.hidden ? null : $('#composer-lockbar')?.textContent,
    scrollHeight: $('#chat-scroll')?.scrollHeight, clientHeight: $('#chat-scroll')?.clientHeight,
    docWidth: document.documentElement.scrollWidth, docHeight: document.documentElement.scrollHeight,
    cards: [...document.querySelectorAll('.starter-card')].map(e => ({w: e.getBoundingClientRect().width, h: e.getBoundingClientRect().height})),
    dialogOpen: document.querySelector('dialog[open]')?.id || null,
  };
})()`);
console.log(JSON.stringify(info, null, 2));
const shot = await send('Page.captureScreenshot', { format: 'png', captureBeyondViewport: false });
fs.mkdirSync(path.dirname(out), { recursive: true });
fs.writeFileSync(out, Buffer.from(shot.data, 'base64'));
console.log('screenshot:', out);
if (logs.length) console.log('LOGS:\n' + logs.join('\n'));
else console.log('LOGS: none');
ws.close();
