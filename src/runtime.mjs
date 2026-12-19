import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { fileURLToPath } from 'node:url';
import { StateStore, MODES } from './store.mjs';
import { SkillsService, SkillError, skillFromMarkdown } from './skills.mjs';
import { ToolService } from './tools.mjs';
import { AgentService, AgentError } from './agent.mjs';
import { listModels, normalizeBaseUrl, LMStudioError } from './lmstudio.mjs';
import { validateWorkspaceDirectory } from './paths.mjs';
import { MODE_INFO } from './prompts.mjs';
import { createHttpServer } from './http.mjs';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
export const PROJECT_ROOT = path.resolve(__dirname, '..');
export const APP_VERSION = '1.1.0';

export const DEFAULT_SETTINGS = {
  baseUrl: 'http://127.0.0.1:1234',
  model: 'claude-toolcall-slm-2b-safetensors',
  workspace: '',
  temperature: 0.05,
  maxOutputTokens: 650,
  maxSteps: 12,
};

export class SettingsError extends Error {
  constructor(message) {
    super(message);
    this.name = 'SettingsError';
    this.status = 400;
    this.code = 'invalid_settings';
  }
}

function integerInRange(value, name, min, max) {
  if (!Number.isInteger(value) || value < min || value > max) throw new SettingsError(`${name} 必须是 ${min} 到 ${max} 之间的整数。`);
  return value;
}

export async function createRuntime({
  rootDir = PROJECT_ROOT,
  dataDir = null,
  workspaceDir = null,
  host = '127.0.0.1',
  port = 4317,
  token = null,
  silent = false,
} = {}) {
  rootDir = path.resolve(rootDir);
  dataDir = path.resolve(dataDir || path.join(rootDir, 'data'));
  workspaceDir = path.resolve(workspaceDir || path.join(rootDir, 'workspace'));
  fs.mkdirSync(dataDir, { recursive: true });
  fs.mkdirSync(workspaceDir, { recursive: true });
  const accessToken = token || crypto.randomBytes(24).toString('hex');
  const defaultSettings = {
    ...DEFAULT_SETTINGS,
    workspace: workspaceDir,
  };

  const store = new StateStore({ dataDir, defaultSettings });
  // A state file moved from another machine may point at a workspace that no longer exists.
  // We keep the setting and surface a clear error to the model/user rather than silently changing it.
  const skills = new SkillsService({ dir: path.join(dataDir, 'skills') });
  const tools = new ToolService({
    getWorkspace: () => store.settings.workspace,
    getDataDir: () => dataDir,
    skills,
  });
  const agent = new AgentService({ store, skills, tools, getSettings: () => store.settings });

  async function lmStatus(timeoutMs = 3500, baseUrlOverride = null) {
    const settings = store.settings;
    let probeBaseUrl = settings.baseUrl;
    if (baseUrlOverride !== null && baseUrlOverride !== undefined) {
      try { probeBaseUrl = normalizeBaseUrl(baseUrlOverride); }
      catch (error) {
        return {
          ok: false, baseUrl: String(baseUrlOverride), models: [], error: error.message,
          selectedAvailable: false, selectedLoaded: false, checkedAt: new Date().toISOString(),
        };
      }
    }
    try {
      const models = await listModels(probeBaseUrl, { timeoutMs });
      const selected = models.find((m) => m.key === settings.model) ?? null;
      return {
        ok: true,
        baseUrl: probeBaseUrl,
        models,
        error: null,
        selectedAvailable: !!selected,
        selectedLoaded: !!selected?.loaded,
        checkedAt: new Date().toISOString(),
      };
    } catch (error) {
      return {
        ok: false,
        baseUrl: probeBaseUrl,
        models: [],
        error: error instanceof LMStudioError ? error.message : String(error?.message || error),
        selectedAvailable: false,
        selectedLoaded: false,
        checkedAt: new Date().toISOString(),
      };
    }
  }

  async function bootstrap() {
    return {
      app: { name: 'Potato Agent', version: APP_VERSION, defaultWorkspace: path.join(rootDir, 'workspace') },
      settings: { ...store.settings },
      modes: MODES.map((id) => ({ ...MODE_INFO[id], id })),
      skills: skills.summaries(),
      threads: agent.listSummaries(),
      lm: await lmStatus(),
      limits: { maxSkillContent: 30000, maxSkills: 50, maxSteps: 256, maxMessage: 8000 },
    };
  }

  function updateSettings(patch) {
    if (!patch || typeof patch !== 'object' || Array.isArray(patch)) throw new SettingsError('设置内容格式不正确。');
    if (agent.hasActiveRuns()) throw new AgentError('有任务正在运行或等待确认。请先完成或停止它，再修改设置。', 409, 'thread_busy');
    const next = { ...store.settings };
    let workspaceChanged = false;

    if (patch.baseUrl !== undefined) {
      try { next.baseUrl = normalizeBaseUrl(patch.baseUrl); }
      catch (error) { throw new SettingsError(error.message); }
    }
    if (patch.model !== undefined) {
      if (typeof patch.model !== 'string' || !patch.model.trim() || patch.model.length > 200) throw new SettingsError('模型标识不正确。');
      next.model = patch.model.trim();
    }
    if (patch.workspace !== undefined) {
      try {
        const validated = validateWorkspaceDirectory(patch.workspace, { dataDir });
        if (validated.toLowerCase() !== path.resolve(next.workspace).toLowerCase()) workspaceChanged = true;
        next.workspace = validated;
      } catch (error) {
        throw new SettingsError(error.message);
      }
    }
    if (patch.temperature !== undefined) {
      const t = Number(patch.temperature);
      if (!Number.isFinite(t) || t < 0 || t > 1) throw new SettingsError('温度必须在 0 到 1 之间。');
      next.temperature = Math.round(t * 100) / 100;
    }
    if (patch.maxOutputTokens !== undefined) {
      const value = Number(patch.maxOutputTokens);
      integerInRange(value, '最大回答 tokens', 64, 8192);
      next.maxOutputTokens = value;
    }
    if (patch.maxSteps !== undefined) {
      const value = Number(patch.maxSteps);
      integerInRange(value, '单轮最多工具步数', 1, 256);
      next.maxSteps = value;
    }
    if (workspaceChanged) {
      agent.clearKnownFiles();
      addNoticeToThreads(`工作区已切换到 ${next.workspace}；已有对话中的“已读取”记录已清空，修改文件前需要重新 Read。`);
    }
    store.settings = next;
    store.save();
    return { settings: { ...next }, workspaceChanged };
  }

  function validateThreadMode(mode) {
    if (mode !== undefined && !MODES.includes(mode)) throw new SettingsError('权限模式只能是 review、workspace 或 trusted。');
  }

  function addNoticeToThreads(content, level = 'info') {
    for (const thread of store.threads) {
      const time = new Date().toISOString();
      thread.events.push({
        id: `evt_${crypto.randomBytes(8).toString('hex')}`,
        type: 'notice',
        turnId: null,
        level,
        content,
        createdAt: time,
      });
      thread.updatedAt = time;
    }
    store.save();
  }

  const runtime = {
    version: APP_VERSION,
    rootDir,
    dataDir,
    publicDir: path.join(rootDir, 'public'),
    token: accessToken,
    host,
    port,
    store,
    skills,
    tools,
    agent,
    lmStatus,
    bootstrap,
    updateSettings,
    validateThreadMode,
    token_meta_placeholder: '__POTATO_TOKEN__',
    server: null,
    url: null,
    silent,
    async listen({ port: p = port, host: h = host } = {}) {
      const server = createHttpServer(runtime);
      runtime.server = server;
      runtime.host = h;
      await new Promise((resolve, reject) => {
        server.once('error', reject);
        server.listen(p, h, () => { server.off('error', reject); resolve(); });
      });
      const addr = server.address();
      runtime.port = typeof addr === 'object' && addr ? addr.port : p;
      const displayHost = h === '127.0.0.1' || h === '::1' ? h : (h === '0.0.0.0' ? '127.0.0.1' : h);
      runtime.url = `http://${displayHost}:${runtime.port}`;
      return runtime.url;
    },
    async close() {
      await agent.shutdown();
      if (runtime.server) {
        try { runtime.server.closeAllConnections?.(); } catch {}
        await new Promise((resolve) => runtime.server.close(() => resolve()));
        runtime.server = null;
      }
      // Give aborted runs one tick to persist their final state before returning.
      await new Promise((resolve) => setTimeout(resolve, 30));
    },
  };
  return runtime;
}
