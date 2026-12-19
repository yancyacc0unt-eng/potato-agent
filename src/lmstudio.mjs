import http from 'node:http';
import https from 'node:https';

export class LMStudioError extends Error {
  constructor(message, { status = null, code = 'lm_error', details = null } = {}) {
    super(message);
    this.name = 'LMStudioError';
    this.status = status;
    this.code = code;
    this.details = details;
  }
}

export function normalizeBaseUrl(raw) {
  let url;
  try {
    url = new URL(String(raw ?? '').trim());
  } catch {
    throw new LMStudioError('LM Studio 地址格式不正确，例如 http://127.0.0.1:1234。', { code: 'invalid_base_url' });
  }
  if (!['http:', 'https:'].includes(url.protocol)) throw new LMStudioError('LM Studio 地址只支持 http:// 或 https://。', { code: 'invalid_base_url' });
  if (url.username || url.password) throw new LMStudioError('LM Studio 地址中不要包含用户名或密码。', { code: 'invalid_base_url' });
  if (url.search || url.hash) throw new LMStudioError('LM Studio 地址不要包含查询参数或 # 片段。', { code: 'invalid_base_url' });
  const pathname = url.pathname.replace(/\/+$/, '');
  if (pathname && pathname !== '') {
    // A path prefix is allowed (e.g. a reverse proxy), but trim trailing slash.
  }
  return `${url.origin}${pathname}`;
}

function authHeaders(extra = {}) {
  const token = process.env.LMSTUDIO_API_KEY || process.env.LM_API_TOKEN;
  return token ? { ...extra, authorization: `Bearer ${token}` } : extra;
}

function errorMessageFromBody(body, status) {
  if (body && typeof body === 'object') {
    const e = body.error;
    if (typeof e === 'string') return e;
    if (e && typeof e === 'object') return e.message || e.type || JSON.stringify(e);
    if (typeof body.message === 'string') return body.message;
  }
  if (typeof body === 'string' && body.trim()) return body.trim().slice(0, 500);
  return `HTTP ${status}`;
}

function postJson(url, body, { headers, signal }) {
  const target = new URL(url);
  const transport = target.protocol === 'https:' ? https : http;
  return new Promise((resolve, reject) => {
    const request = transport.request(target, {
      method: 'POST',
      headers: { ...headers, 'content-length': Buffer.byteLength(body) },
      signal,
    }, (response) => {
      const chunks = [];
      response.on('data', (chunk) => chunks.push(chunk));
      response.once('end', () => {
        resolve({
          ok: response.statusCode >= 200 && response.statusCode < 300,
          status: response.statusCode ?? 0,
          text: Buffer.concat(chunks).toString('utf8'),
        });
      });
      response.once('aborted', () => reject(new Error('LM Studio closed the response before it was complete.')));
      response.once('error', reject);
      response.once('close', () => {
        if (!response.complete) reject(new Error('LM Studio closed the response before it was complete.'));
      });
    });
    request.once('error', reject);
    request.end(body);
  });
}

export async function listModels(baseUrl, { timeoutMs = 5000 } = {}) {
  const base = normalizeBaseUrl(baseUrl);
  let res;
  let text;
  try {
    res = await fetch(`${base}/api/v1/models`, {
      headers: authHeaders({ accept: 'application/json' }),
      signal: AbortSignal.timeout(timeoutMs),
    });
    text = await res.text();
  } catch (error) {
    if (error?.name === 'TimeoutError' || error?.name === 'AbortError') {
      throw new LMStudioError('连接 LM Studio 超时。请确认本地服务器正在运行。', { code: 'unreachable' });
    }
    throw new LMStudioError(`无法连接 LM Studio（${base}）。请确认 LM Studio 的 Developer → Local Server 已启动。`, { code: 'unreachable', details: error?.cause?.code || error?.message });
  }
  if (!res.ok) {
    let body = text;
    try { body = JSON.parse(text); } catch {}
    throw new LMStudioError(`LM Studio 返回错误：${errorMessageFromBody(body, res.status)}`, { status: res.status, code: 'models_failed' });
  }
  let data;
  try { data = JSON.parse(text); } catch {
    throw new LMStudioError('LM Studio 的模型列表不是有效 JSON。', { code: 'models_failed' });
  }
  const rawModels = Array.isArray(data.models) ? data.models : Array.isArray(data.data) ? data.data : [];
  const models = rawModels
    .filter((m) => !m.type || m.type === 'llm')
    .map((m) => {
      const instances = Array.isArray(m.loaded_instances) ? m.loaded_instances : [];
      const instance = instances[0] || null;
      const key = m.key ?? m.id ?? m.name ?? '';
      return {
        key,
        displayName: m.display_name ?? m.name ?? key,
        publisher: m.publisher ?? '',
        loaded: instances.length > 0,
        loadedInstanceId: instance?.id ?? null,
        contextLength: instance?.config?.context_length ?? m.max_context_length ?? null,
        maxContext: m.max_context_length ?? instance?.config?.context_length ?? null,
        architecture: m.architecture ?? null,
        params: m.params_string ?? null,
      };
    })
    .filter((m) => m.key);
  return models;
}

export async function chatCompletion({ baseUrl, model, messages, temperature = 0.1, maxTokens = 650, signal }) {
  const base = normalizeBaseUrl(baseUrl);
  if (!model) throw new LMStudioError('还没有选择模型。请在设置中选择一个已加载的 LM Studio 模型。', { code: 'no_model' });
  const requestBody = JSON.stringify({
    model,
    messages,
    temperature,
    max_tokens: maxTokens,
    stream: false,
  });
  const headers = authHeaders({ 'content-type': 'application/json', accept: 'application/json' });
  let res;
  let rawText;
  let requestError;
  for (let attempt = 0; attempt < 2; attempt += 1) {
    try {
      const response = await postJson(`${base}/v1/chat/completions`, requestBody, { headers, signal });
      res = response;
      rawText = response.text;
      requestError = null;
      break;
    } catch (error) {
      if (signal?.aborted || error?.name === 'AbortError') throw error;
      requestError = error;
    }
  }
  if (requestError) {
    throw new LMStudioError(`与 LM Studio 的推理请求中断（${base}）。服务可能仍在运行，请稍后重试。`, {
      code: 'request_interrupted',
      details: requestError?.cause?.code || requestError?.message,
    });
  }
  let data;
  try { data = JSON.parse(rawText); } catch {
    throw new LMStudioError(`LM Studio 返回了无法解析的响应（HTTP ${res.status}）。`, { status: res.status, code: 'bad_response' });
  }
  if (!res.ok) {
    const message = errorMessageFromBody(data, res.status);
    const lower = `${message} ${JSON.stringify(data?.error ?? '')}`.toLowerCase();
    let code = 'chat_failed';
    let human = `LM Studio 返回错误：${message}`;
    if (res.status === 404 || /model.*not found|no.*model|model.*not loaded|no models/i.test(lower)) {
      code = 'model_not_found';
      human = `模型 “${model}” 不可用。请在 LM Studio 中加载它，并在设置中选择已加载的模型。`;
    } else if (/context|maximum.*length|token.*limit|too long|exceed/i.test(lower)) {
      code = 'context_length';
      human = '这次请求超出了模型的上下文长度。可以新建对话、缩短任务，或在设置中减少最大回答 tokens。';
    }
    throw new LMStudioError(human, { status: res.status, code, details: message });
  }
  const choice = data?.choices?.[0];
  const content = choice?.message?.content ?? '';
  const text = typeof content === 'string'
    ? content
    : Array.isArray(content) ? content.map((part) => (typeof part === 'string' ? part : part?.text ?? '')).join('') : '';
  const usage = data?.usage || {};
  return {
    text,
    finishReason: choice?.finish_reason ?? null,
    usage: {
      promptTokens: Number(usage.prompt_tokens) || 0,
      completionTokens: Number(usage.completion_tokens) || 0,
      totalTokens: Number(usage.total_tokens) || 0,
    },
    raw: data,
  };
}
