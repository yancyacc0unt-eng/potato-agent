import fs from 'node:fs';
import http from 'node:http';
import path from 'node:path';
import { AgentError } from './agent.mjs';
import { SkillError, skillFromMarkdown } from './skills.mjs';
import { LMStudioError } from './lmstudio.mjs';
import { MODES } from './store.mjs';
import { newId, nowIso, truncate } from './util.mjs';

class HttpError extends Error {
  constructor(status, code, message) {
    super(message);
    this.status = status;
    this.code = code;
  }
}

const SECURITY_HEADERS = {
  'x-content-type-options': 'nosniff',
  'x-frame-options': 'DENY',
  'referrer-policy': 'no-referrer',
  'cross-origin-resource-policy': 'same-origin',
  'content-security-policy': "default-src 'self'; script-src 'self'; style-src 'self'; img-src 'self' data:; connect-src 'self'; font-src 'self'; base-uri 'none'; form-action 'self'; frame-ancestors 'none'",
};

const STATIC_FILES = {
  '/app.js': ['app.js', 'text/javascript; charset=utf-8'],
  '/styles.css': ['styles.css', 'text/css; charset=utf-8'],
  '/favicon.svg': ['favicon.svg', 'image/svg+xml'],
  '/manifest.webmanifest': ['manifest.webmanifest', 'application/manifest+json'],
};

function sendJson(res, status, data, extraHeaders = {}) {
  const body = JSON.stringify(data);
  res.writeHead(status, {
    ...SECURITY_HEADERS,
    'content-type': 'application/json; charset=utf-8',
    'cache-control': 'no-store',
    'content-length': Buffer.byteLength(body),
    ...extraHeaders,
  });
  res.end(body);
}

function sendText(res, status, body, type = 'text/plain; charset=utf-8') {
  res.writeHead(status, {
    ...SECURITY_HEADERS,
    'content-type': type,
    'cache-control': 'no-store',
    'content-length': Buffer.byteLength(body),
  });
  res.end(body);
}

function readJson(req, maxBytes = 1_500_000) {
  return new Promise((resolve, reject) => {
    let size = 0;
    const chunks = [];
    req.on('data', (chunk) => {
      size += chunk.length;
      if (size > maxBytes) {
        reject(new HttpError(413, 'payload_too_large', '请求内容过大。'));
        req.destroy();
        return;
      }
      chunks.push(chunk);
    });
    req.on('end', () => {
      if (chunks.length === 0) { resolve({}); return; }
      try {
        const text = Buffer.concat(chunks).toString('utf8');
        const value = JSON.parse(text);
        if (!value || typeof value !== 'object' || Array.isArray(value)) {
          reject(new HttpError(400, 'bad_json', '请求体必须是 JSON 对象。'));
          return;
        }
        resolve(value);
      } catch {
        reject(new HttpError(400, 'bad_json', '请求体不是合法的 JSON。'));
      }
    });
    req.on('error', (error) => reject(error));
  });
}

function safeDecode(parts) {
  try { return parts.map((p) => decodeURIComponent(p)); } catch { throw new HttpError(400, 'bad_url', 'URL 格式不正确。'); }
}

function threadIdFromParts(parts) {
  if (parts.length < 3 || parts[0] !== 'api' || parts[1] !== 'threads') return null;
  return parts[2];
}

export function createHttpServer(runtime) {
  const handler = async (req, res) => {
    try {
      const parsed = new URL(req.url, 'http://localhost');
      const pathname = parsed.pathname;
      const method = req.method || 'GET';
      const rawParts = pathname.split('/').filter(Boolean);

      if (pathname === '/api/health' && method === 'GET') {
        sendJson(res, 200, { ok: true, name: 'Potato Agent', version: runtime.version || '1.0.0' });
        return;
      }

      if (pathname === '/' || pathname === '/index.html') {
        if (!['GET', 'HEAD'].includes(method)) throw new HttpError(405, 'method_not_allowed', '不支持的请求方法。');
        const file = path.join(runtime.publicDir, 'index.html');
        let html = fs.readFileSync(file, 'utf8');
        html = html.replaceAll(runtime.token_meta_placeholder, runtime.token);
        res.writeHead(200, {
          ...SECURITY_HEADERS,
          'content-type': 'text/html; charset=utf-8',
          'cache-control': 'no-store',
          'content-length': Buffer.byteLength(html),
        });
        res.end(method === 'HEAD' ? undefined : html);
        return;
      }

      if (STATIC_FILES[pathname]) {
        if (!['GET', 'HEAD'].includes(method)) throw new HttpError(405, 'method_not_allowed', '不支持的请求方法。');
        const [file, type] = STATIC_FILES[pathname];
        const full = path.join(runtime.publicDir, file);
        let stat;
        try { stat = fs.statSync(full); } catch { throw new HttpError(404, 'not_found', '资源不存在。'); }
        res.writeHead(200, {
          ...SECURITY_HEADERS,
          'content-type': type,
          'cache-control': 'no-cache',
          'content-length': stat.size,
        });
        if (method === 'HEAD') { res.end(); return; }
        fs.createReadStream(full).pipe(res);
        return;
      }

      if (!pathname.startsWith('/api/')) throw new HttpError(404, 'not_found', '页面不存在。');
      const provided = req.headers['x-potato-token'];
      if (typeof provided !== 'string' || provided !== runtime.token) {
        throw new HttpError(401, 'unauthorized', '缺少或错误的应用令牌。请从应用首页打开。');
      }

      const parts = safeDecode(rawParts);

      // Bootstrap + settings + models
      if (pathname === '/api/bootstrap' && method === 'GET') {
        sendJson(res, 200, await runtime.bootstrap());
        return;
      }
      if (pathname === '/api/models' && method === 'GET') {
        sendJson(res, 200, await runtime.lmStatus(3500, parsed.searchParams.get('baseUrl')));
        return;
      }
      if (pathname === '/api/settings' && method === 'PATCH') {
        const body = await readJson(req);
        const allowed = ['baseUrl', 'model', 'workspace', 'temperature', 'maxOutputTokens', 'maxSteps'];
        const patch = {};
        for (const key of allowed) if (body[key] !== undefined) patch[key] = body[key];
        const result = runtime.updateSettings(patch);
        sendJson(res, 200, result);
        return;
      }

      // Skills
      if (parts[1] === 'skills') {
        if (parts.length === 2 && method === 'GET') {
          sendJson(res, 200, { skills: runtime.skills.list() });
          return;
        }
        if (parts.length === 2 && method === 'POST') {
          const body = await readJson(req);
          let skill;
          if (typeof body.markdown === 'string') {
            const fallback = typeof body.filename === 'string' ? path.basename(body.filename, path.extname(body.filename)) : '导入的 Skill';
            skill = runtime.skills.create(skillFromMarkdown(body.markdown, fallback));
          } else {
            skill = runtime.skills.create({ name: body.name, description: body.description, content: body.content });
          }
          sendJson(res, 201, { skill });
          return;
        }
        if (parts.length === 3) {
          const id = parts[2];
          if (method === 'PUT') {
            const body = await readJson(req);
            const skill = runtime.skills.update(id, { name: body.name, description: body.description, content: body.content });
            sendJson(res, 200, { skill });
            return;
          }
          if (method === 'DELETE') {
            runtime.skills.remove(id);
            sendJson(res, 200, { ok: true });
            return;
          }
        }
      }

      // Threads
      if (parts[1] === 'threads') {
        if (parts.length === 2 && method === 'GET') {
          sendJson(res, 200, { threads: runtime.agent.listSummaries() });
          return;
        }
        if (parts.length === 2 && method === 'POST') {
          const body = await readJson(req);
          runtime.validateThreadMode(body.mode);
          const mode = MODES.includes(body.mode) ? body.mode : 'review';
          let title = '新对话';
          if (body.title !== undefined) {
            if (typeof body.title !== 'string' || !body.title.trim() || body.title.length > 80) throw new HttpError(400, 'invalid_title', '标题长度必须在 1 到 80 个字符之间。');
            title = body.title.trim();
          }
          const thread = runtime.store.createThread({ mode, title });
          sendJson(res, 201, { thread: runtime.agent.toPublicThread(thread) });
          return;
        }
        if (parts.length === 3) {
          const threadId = parts[2];
          if (method === 'GET') {
            sendJson(res, 200, { thread: runtime.agent.getPublicThread(threadId) });
            return;
          }
          if (method === 'PATCH') {
            const body = await readJson(req);
            const thread = runtime.agent.getThreadOrThrow(threadId);
            if (runtime.agent.isBusy(thread)) throw new AgentError('任务正在运行或等待确认，暂时不能修改标题或权限模式。请先确认/拒绝，或停止任务。', 409, 'thread_busy');
            runtime.validateThreadMode(body.mode);
            if (body.title === undefined && body.mode === undefined) throw new HttpError(400, 'empty_patch', '没有需要修改的内容。');
            if (body.title !== undefined) {
              if (typeof body.title !== 'string' || !body.title.trim() || body.title.length > 80) throw new HttpError(400, 'invalid_title', '标题长度必须在 1 到 80 个字符之间。');
              thread.title = body.title.trim();
            }
            if (body.mode !== undefined) thread.mode = body.mode;
            thread.updatedAt = nowIso();
            runtime.store.save();
            sendJson(res, 200, { thread: runtime.agent.toPublicThread(thread) });
            return;
          }
          if (method === 'DELETE') {
            const thread = runtime.agent.getThreadOrThrow(threadId);
            if (runtime.agent.isBusy(thread)) throw new AgentError('任务正在运行或等待确认。请先停止它，再删除对话。', 409, 'thread_busy');
            runtime.store.deleteThread(threadId);
            sendJson(res, 200, { ok: true });
            return;
          }
        }
        if (parts.length === 4 && method === 'POST') {
          const threadId = parts[2];
          const action = parts[3];
          const body = await readJson(req);
          if (action === 'messages') {
            if (typeof body.content !== 'string') throw new HttpError(400, 'invalid_content', 'content 必须是字符串。');
            const thread = await runtime.agent.sendMessage(threadId, body.content);
            sendJson(res, 202, { thread });
            return;
          }
          if (action === 'approve' || action === 'reject') {
            if (typeof body.stepId !== 'string' || !body.stepId) throw new HttpError(400, 'missing_step_id', '缺少 stepId。');
            const thread = runtime.agent.decideApproval(threadId, body.stepId, action === 'approve', body.reason);
            sendJson(res, 200, { thread });
            return;
          }
          if (action === 'cancel') {
            const thread = runtime.agent.cancel(threadId);
            sendJson(res, 200, { thread });
            return;
          }
        }
      }

      throw new HttpError(404, 'not_found', '接口不存在。');
    } catch (error) {
      if (res.headersSent) {
        try { res.end(); } catch {}
        return;
      }
      let status = 500;
      let code = 'internal_error';
      let message = '服务器内部错误。';
      if (error instanceof HttpError || error instanceof AgentError || error instanceof SkillError) {
        status = error.status || 400;
        code = error.code || 'request_failed';
        message = error.message;
      } else if (error instanceof LMStudioError) {
        status = 502;
        code = error.code;
        message = error.message;
      } else if (error?.status && Number.isInteger(error.status)) {
        status = error.status;
        code = error.code || 'request_failed';
        message = error.message;
      } else {
        console.error('[potato-agent] request error:', error);
      }
      sendJson(res, status, { error: { code, message } });
    }
  };

  return http.createServer((req, res) => { void handler(req, res); });
}
