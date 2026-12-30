(() => {
  'use strict';

  const token = document.querySelector('meta[name="potato-token"]')?.content || '';
  const $ = (id) => document.getElementById(id);

  const state = {
    token,
    boot: null,
    settings: null,
    modes: {},
    skills: [],
    skillsFull: [],
    threads: [],
    lm: null,
    currentThread: null,
    draftMode: 'review',
    toolOverrides: {},
    modelOverrides: {},
    modelAutoOpen: {},
    animateNextTimeline: true,
    lastAnnouncement: '',
    pendingDecisionStep: null,
    sending: false,
    cancelling: false,
    pollTimer: null,
    pollSeq: 0,
    forceScroll: false,
    editingSkillId: null,
    settingsProbeModels: null,
    settingsProbeLm: null,
    timelineKey: '',
    skillsOpen: false,
  };

  const ICONS = {
    plus: '<path d="M12 5v14M5 12h14"/>',
    shield: '<path d="M12 3 4.7 6v5.3c0 4.4 3 8 7.3 9.7 4.3-1.7 7.3-5.3 7.3-9.7V6L12 3Z"/><path d="m9 12 2.1 2.1L15.2 10"/>',
    shieldCheck: '<path d="M12 3 4.7 6v5.3c0 4.4 3 8 7.3 9.7 4.3-1.7 7.3-5.3 7.3-9.7V6L12 3Z"/><path d="m9 12 2.1 2.1L15.2 10"/>',
    folder: '<path d="M3.5 7.5h6l1.8 2h9.2v8.7a1.8 1.8 0 0 1-1.8 1.8H5.3a1.8 1.8 0 0 1-1.8-1.8V7.5Z"/>',
    folderCheck: '<path d="M3.5 7.5h6l1.8 2h9.2v8.7a1.8 1.8 0 0 1-1.8 1.8H5.3a1.8 1.8 0 0 1-1.8-1.8V7.5Z"/><path d="m8.5 14.2 2.5 2.3 4.8-5"/>',
    bolt: '<path d="M13.2 2.8 5 13.4h5.8l-.9 7.8L19 10.6h-5.8l.9-7.8Z"/>',
    read: '<path d="M5 4.5h9.5L19 9v10.5H5V4.5Z"/><path d="M14 4.5V9h5M8.2 13h7.6M8.2 16.2h5.4"/>',
    write: '<path d="M5 4.5h9.5L19 9v10.5H5V4.5Z"/><path d="M14 4.5V9h5M9 13h6M12 10v6"/>',
    edit: '<path d="m4.5 19.5 4-.9L19.4 7.7a1.8 1.8 0 0 0 0-2.6l-.5-.5a1.8 1.8 0 0 0-2.6 0L5.4 15.5l-.9 4Z"/><path d="m14.5 6.5 3 3"/>',
    delete: '<path d="M4.5 7h15M9.2 7V5.2h5.6V7M6.7 7l.9 12.1h8.8l.9-12.1M10 10.7v5.4M14 10.7v5.4"/>',
    terminal: '<rect x="3.5" y="5" width="17" height="14" rx="2.2"/><path d="m7 9 3.2 3L7 15M12.5 15H17"/>',
    list: '<path d="M8.5 6.5h11M8.5 12h11M8.5 17.5h11"/><circle cx="4.6" cy="6.5" r="1"/><circle cx="4.6" cy="12" r="1"/><circle cx="4.6" cy="17.5" r="1"/>',
    skill: '<path d="m12 3 2.2 4.4L19 8.5l-3.4 3.3.8 4.7-4.4-2.3-4.4 2.3.8-4.7L5 8.5l4.8-1.1L12 3Z"/>',
    check: '<path d="m5 12.5 4.2 4L19 7"/>',
    x: '<path d="m6 6 12 12M18 6 6 18"/>',
    checkCircle: '<circle cx="12" cy="12" r="9"/><path d="m8 12.2 2.7 2.6 5.4-5.5"/>',
    xCircle: '<circle cx="12" cy="12" r="9"/><path d="m9 9 6 6M15 9l-6 6"/>',
    alert: '<path d="M12 4 3 20h18L12 4Z"/><path d="M12 10v4M12 17.2v.1"/>',
    info: '<circle cx="12" cy="12" r="9"/><path d="M12 11v5M12 8v.1"/>',
    thought: '<path d="M12 3.2a5.7 5.7 0 0 0-3.7 10.1c.7.6 1.1 1.4 1.1 2.2v1.3h5.2v-1.3c0-.8.4-1.6 1.1-2.2A5.7 5.7 0 0 0 12 3.2Z"/><path d="M9.8 19.8h4.4M10.9 22h2.2"/>',
    lock: '<rect x="5" y="10" width="14" height="10" rx="2.5"/><path d="M8.2 10V7.5a3.8 3.8 0 0 1 7.6 0V10"/>',
    chevron: '<path d="m6 9 6 6 6-6"/>',
    sendArrow: '<path d="M5 12h14M13 6l6 6-6 6"/>',
  };

  const TOOL_META = {
    Read: { label: '读取文件', icon: 'read', cls: 'read' },
    Write: { label: '写入文件', icon: 'write', cls: 'write' },
    Edit: { label: '编辑文件', icon: 'edit', cls: 'edit' },
    Delete: { label: '删除文件', icon: 'delete', cls: 'delete' },
    PowerShell: { label: '运行 PowerShell', icon: 'terminal', cls: 'powershell' },
    ListFiles: { label: '列出文件', icon: 'list', cls: 'listfiles' },
    LoadSkill: { label: '加载 Skill', icon: 'skill', cls: 'loadskill' },
  };

  const STATUS_LABEL = {
    awaiting_approval: '等待你的确认',
    running: '执行中…',
    success: '已完成',
    error: '未成功',
    denied: '已拒绝',
    blocked: '已拦截',
    cancelled: '已取消',
  };

  const MODEL_PURPOSE_LABEL = {
    agent: '任务推理',
    final: '整理最终答复',
    skill: 'Skill 作答',
    mutation: '修改说明',
  };

  const MODE_ICON = { review: 'shieldCheck', workspace: 'folderCheck', trusted: 'bolt' };
  const MODE_SHORT = { review: '人工审查', workspace: '工作区修改', trusted: '完全信任' };
  const SKILL_EXAMPLE = {
    name: '会议纪要整理',
    description: '把零散的会议记录整理成带负责人和待办事项的会议纪要',
    content: '## 何时使用\n当用户提供会议记录、讨论要点或语音转写稿，并要求整理时使用。\n\n## 步骤\n1. 用一句话概括会议主题。\n2. 按“已决定 / 待确认 / 待办”三类归纳。\n3. 每个待办都写清负责人和时间；原文没有写的，标注“未指定”，不要编造。\n4. 最后列出仍然存在的风险或分歧。\n\n## 输出格式\n- 使用小标题和短列表。\n- 待办用 Markdown 表格：事项 | 负责人 | 截止时间。\n- 只依据用户提供的材料，不补充没有出现的事实。',
  };

  document.addEventListener('DOMContentLoaded', init);

  async function init() {
    bindEvents();
    try {
      await refreshBootstrap();
      const hash = location.hash.replace(/^#/, '');
      if (hash && hash !== 'new' && state.threads.some((t) => t.id === hash)) {
        await selectThread(hash, { fromInit: true });
      } else if (hash === 'new' || state.threads.length === 0) {
        enterDraft('review', { fromInit: true });
      } else {
        await selectThread(state.threads[0].id, { fromInit: true });
      }
    } catch (error) {
      showToast(`加载失败：${error.message}`, 'error', 8000);
      $('mode-banner-text').textContent = '无法连接应用服务，请刷新页面重试。';
    }
  }

  // ---------------------------------------------------------------------------
  // Network + small helpers
  // ---------------------------------------------------------------------------

  async function api(path, { method = 'GET', body } = {}) {
    const headers = { 'x-potato-token': state.token };
    if (body !== undefined) headers['content-type'] = 'application/json';
    let response;
    try {
      response = await fetch(path, { method, headers, body: body === undefined ? undefined : JSON.stringify(body) });
    } catch {
      throw new Error('无法连接 Potato 本地服务，请确认应用仍在运行。');
    }
    const text = await response.text();
    let data = null;
    try { data = text ? JSON.parse(text) : null; } catch { data = text; }
    if (!response.ok) {
      const message = data?.error?.message || (typeof data === 'string' && data.trim()) || `请求失败（HTTP ${response.status}）`;
      throw new Error(message);
    }
    return data;
  }

  function escapeHtml(value) {
    return String(value ?? '').replace(/[&<>"']/g, (ch) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[ch]));
  }

  function icon(name, className = '') {
    return `<svg viewBox="0 0 24 24" aria-hidden="true"${className ? ` class="${className}"` : ''}>${ICONS[name] || ''}</svg>`;
  }

  function isBusy(thread) {
    return !!thread && (thread.status === 'running' || thread.status === 'waiting_approval');
  }

  function hasStreamingModel(thread) {
    return !!thread?.events?.some((ev) => ev.type === 'model' && ev.streaming);
  }

  function pollDelayFor(thread) {
    if (!thread) return 650;
    if (hasStreamingModel(thread)) return 120;
    if (thread.status === 'running') return 250;
    return 650;
  }

  function timeAgo(iso) {
    const then = new Date(iso).getTime();
    if (!Number.isFinite(then)) return '';
    const sec = Math.max(0, Math.floor((Date.now() - then) / 1000));
    if (sec < 45) return '刚刚';
    const min = Math.floor(sec / 60);
    if (min < 60) return `${Math.max(1, min)} 分钟前`;
    const hr = Math.floor(min / 60);
    if (hr < 24) return `${hr} 小时前`;
    const day = Math.floor(hr / 24);
    if (day < 7) return `${day} 天前`;
    const d = new Date(then);
    return `${d.getMonth() + 1} 月 ${d.getDate()} 日`;
  }

  function clockTime(iso) {
    const d = new Date(iso);
    if (!Number.isFinite(d.getTime())) return '';
    return `${String(d.getHours()).padStart(2, '0')}:${String(d.getMinutes()).padStart(2, '0')}`;
  }

  function formatDurationMs(ms) {
    const value = Number(ms);
    if (!Number.isFinite(value) || value < 0) return '';
    if (value < 1000) return `${Math.round(value)} 毫秒`;
    const totalSeconds = value / 1000;
    if (totalSeconds < 60) return `${totalSeconds.toFixed(totalSeconds < 10 ? 1 : 0)} 秒`;
    const rounded = Math.round(totalSeconds);
    const minutes = Math.floor(rounded / 60);
    const seconds = rounded % 60;
    return `${minutes} 分 ${seconds} 秒`;
  }

  function oneLinePreview(text, max = 120) {
    const s = String(text ?? '').replace(/\s+/g, ' ').trim();
    if (!s) return '';
    return s.length > max ? `${s.slice(0, Math.max(0, max - 1))}…` : s;
  }

  function baseName(p) {
    const parts = String(p || '').split(/[\\/]+/).filter(Boolean);
    return parts[parts.length - 1] || String(p || '');
  }

  function activeMode() {
    return state.currentThread?.mode || state.draftMode;
  }

  function modeLabel(mode) {
    return state.modes?.[mode]?.label || MODE_SHORT[mode] || mode;
  }

  function showToast(message, level = 'info', timeout = 4200) {
    const host = $('toasts');
    if (!host) return;
    while (host.children.length >= 4) host.firstElementChild?.remove();
    const el = document.createElement('div');
    el.className = `toast${level === 'error' ? ' error' : ''}`;
    const text = document.createElement('span');
    text.textContent = message;
    const close = document.createElement('button');
    close.type = 'button';
    close.setAttribute('aria-label', '关闭提示');
    close.textContent = '×';
    close.addEventListener('click', () => el.remove());
    el.append(text, close);
    host.append(el);
    if (timeout > 0) window.setTimeout(() => el.remove(), timeout);
  }

  function closeSidebar() {
    $('app').classList.remove('sidebar-open');
  }

  function openSidebar() {
    $('app').classList.add('sidebar-open');
  }

  // ---------------------------------------------------------------------------
  // Bootstrap + chrome rendering
  // ---------------------------------------------------------------------------

  async function refreshBootstrap() {
    const data = await api('/api/bootstrap');
    state.boot = data;
    state.settings = data.settings;
    state.modes = Object.fromEntries(data.modes.map((m) => [m.id, m]));
    state.skills = data.skills || [];
    state.threads = data.threads || [];
    state.lm = data.lm;
    renderAll();
  }

  function renderAll() {
    if (!state.boot) return;
    renderThreadList();
    renderHeaderAndMode();
    renderWorkspace();
    renderTimeline();
    syncComposer();
    renderLmStatus();
    updateSideCounts();
  }

  function upsertThreadSummary(thread) {
    let preview = '';
    for (let i = thread.events.length - 1; i >= 0; i--) {
      const ev = thread.events[i];
      if (ev.type === 'user' || ev.type === 'assistant') {
        preview = String(ev.content || '').replace(/\s+/g, ' ').trim().slice(0, 72);
        break;
      }
    }
    const summary = {
      id: thread.id,
      title: thread.title,
      mode: thread.mode,
      status: thread.status,
      createdAt: thread.createdAt,
      updatedAt: thread.updatedAt,
      preview,
      pendingStepId: thread.pendingStepId ?? null,
    };
    const existing = state.threads.find((t) => t.id === thread.id);
    if (existing) Object.assign(existing, summary);
    else state.threads.unshift(summary);
    state.threads.sort((a, b) => String(b.updatedAt).localeCompare(String(a.updatedAt)));
  }

  function renderThreadList() {
    const list = $('thread-list');
    const sorted = [...state.threads].sort((a, b) => String(b.updatedAt).localeCompare(String(a.updatedAt)));
    state.threads = sorted;
    list.innerHTML = sorted.map((t) => {
      const active = state.currentThread?.id === t.id;
      let stateText = '';
      if (t.status === 'waiting_approval') stateText = '<span class="thread-state">等待确认</span>';
      else if (t.status === 'running') stateText = '<span class="thread-state">进行中</span>';
      const statePart = stateText ? `<span class="sep">·</span>${stateText}` : '';
      return `<div class="thread-item${active ? ' active' : ''}">
        <button class="thread-main" type="button" data-thread-id="${escapeHtml(t.id)}" aria-label="打开任务：${escapeHtml(t.title)}">
          <span class="thread-mode-dot mode-${escapeHtml(t.mode)}"></span>
          <span class="thread-copy">
            <span class="thread-title">${escapeHtml(t.title)}</span>
            <span class="thread-meta"><span>${escapeHtml(timeAgo(t.updatedAt))}</span><span class="sep">·</span><span>${escapeHtml(MODE_SHORT[t.mode] || t.mode)}</span>${statePart}</span>
          </span>
        </button>
        <button class="thread-delete" type="button" data-delete-thread="${escapeHtml(t.id)}" aria-label="删除任务：${escapeHtml(t.title)}" title="删除任务">${icon('delete')}</button>
      </div>`;
    }).join('');
    $('thread-count').textContent = String(sorted.length);
    $('thread-empty').hidden = sorted.length !== 0;
  }

  function updateSideCounts() {
    $('skill-count').textContent = String(state.skills.length);
  }

  function renderHeaderAndMode() {
    const thread = state.currentThread;
    const busy = isBusy(thread);
    const mode = activeMode();
    const info = state.modes[mode];
    $('thread-title').textContent = thread ? thread.title : '新对话';
    document.title = `${thread ? thread.title : '新对话'} · Potato Agent`;
    for (const btn of $('mode-switch').querySelectorAll('.mode-btn')) {
      btn.setAttribute('aria-checked', btn.dataset.mode === mode ? 'true' : 'false');
      btn.disabled = busy;
    }
    const banner = $('mode-banner');
    banner.classList.toggle('is-trusted', mode === 'trusted');
    $('mode-banner-icon').innerHTML = icon(MODE_ICON[mode] || 'shieldCheck');
    $('mode-banner-text').textContent = info?.description || '';
    $('composer-mode-mini').textContent = `权限：${modeLabel(mode)}`;
  }

  function renderWorkspace() {
    const path = state.settings?.workspace || '未设置';
    $('workspace-name').textContent = baseName(path);
    $('workspace-pill').title = `工作区：${path}（点击修改）`;
  }

  function renderLmStatus() {
    const lm = state.lm;
    const dot = $('lm-dot');
    const label = $('lm-label');
    const modelEl = $('lm-model');
    if (!lm) {
      dot.className = 'lm-dot checking';
      label.textContent = '正在检查 LM Studio…';
      modelEl.textContent = state.settings?.model || '—';
      return;
    }
    const current = lm.models?.find((m) => m.key === state.settings?.model);
    let okState = lm.ok && current?.loaded;
    dot.className = `lm-dot${okState ? '' : ' offline'}`;
    if (!lm.ok) label.textContent = 'LM Studio 未连接';
    else if (!current) label.textContent = '当前模型不在列表';
    else if (!current.loaded) label.textContent = '模型尚未加载';
    else label.textContent = 'LM Studio 已连接';
    modelEl.textContent = lm.ok ? (state.settings?.model || '—') : '点击设置检查地址';
    $('lm-card').title = lm.ok
      ? `已连接 ${lm.baseUrl} · 发现 ${lm.models.filter((m) => m.loaded).length} 个已加载模型`
      : lm.error || 'LM Studio 未连接';
  }

  // ---------------------------------------------------------------------------
  // Thread lifecycle
  // ---------------------------------------------------------------------------

  function stopPolling() {
    if (state.pollTimer) window.clearTimeout(state.pollTimer);
    state.pollTimer = null;
    state.pollSeq += 1;
  }

  function schedulePoll(delay = 600) {
    if (state.pollTimer) window.clearTimeout(state.pollTimer);
    const threadId = state.currentThread?.id;
    if (!threadId) return;
    state.pollTimer = window.setTimeout(() => { void pollCurrent(); }, delay);
  }

  async function pollCurrent() {
    const thread = state.currentThread;
    if (!thread) return;
    const id = thread.id;
    const seq = ++state.pollSeq;
    try {
      const res = await api(`/api/threads/${id}`);
      if (seq !== state.pollSeq || state.currentThread?.id !== id) return;
      applyThread(res.thread);
    } catch (error) {
      if (state.currentThread?.id === id) {
        showToast(error.message, 'error');
        schedulePoll(1500);
      }
    }
  }

  function applyThread(thread) {
    state.currentThread = thread;
    upsertThreadSummary(thread);
    renderThreadList();
    renderHeaderAndMode();
    renderTimeline();
    syncComposer();
    if (isBusy(thread)) schedulePoll(pollDelayFor(thread));
    else stopPolling();
  }

  function enterDraft(mode = 'review', { fromInit = false } = {}) {
    stopPolling();
    state.currentThread = null;
    state.draftMode = mode;
    state.toolOverrides = {};
    state.modelOverrides = {};
    state.pendingDecisionStep = null;
    state.timelineKey = '';
    state.animateNextTimeline = true;
    state.lastAnnouncement = '';
    state.forceScroll = true;
    if (!fromInit) history.replaceState(null, '', '#new');
    closeSidebar();
    renderAll();
    if (!fromInit) window.setTimeout(() => $('prompt').focus(), 50);
  }

  async function selectThread(id, { fromInit = false } = {}) {
    if (state.sending) return;
    stopPolling();
    try {
      const res = await api(`/api/threads/${id}`);
      state.currentThread = res.thread;
      state.toolOverrides = {};
      state.modelOverrides = {};
      state.pendingDecisionStep = null;
      state.timelineKey = '';
      state.animateNextTimeline = true;
      state.lastAnnouncement = '';
      state.forceScroll = true;
      upsertThreadSummary(res.thread);
      history.replaceState(null, '', `#${id}`);
      closeSidebar();
      renderAll();
      if (isBusy(res.thread)) schedulePoll(pollDelayFor(res.thread));
      if (!fromInit) window.setTimeout(() => $('prompt').focus(), 50);
    } catch (error) {
      showToast(error.message, 'error');
      if (error.message.includes('找不到')) {
        state.threads = state.threads.filter((t) => t.id !== id);
        enterDraft('review');
      }
    }
  }

  async function sendTask(rawContent, { fromComposer = false } = {}) {
    const content = String(rawContent ?? '').trim();
    if (!content || state.sending) return;
    const current = state.currentThread;
    if (current && isBusy(current)) return;
    state.sending = true;
    syncComposer();
    const promptEl = $('prompt');
    const previousValue = promptEl.value;
    try {
      let thread = current;
      if (!thread) {
        const created = await api('/api/threads', { method: 'POST', body: { mode: state.draftMode } });
        thread = created.thread;
        state.currentThread = thread;
        upsertThreadSummary(thread);
      }
      const res = await api(`/api/threads/${thread.id}/messages`, { method: 'POST', body: { content } });
      state.sending = false;
      if (fromComposer) {
        promptEl.value = '';
        autoResizePrompt();
      }
      history.replaceState(null, '', `#${res.thread.id}`);
      state.forceScroll = true;
      applyThread(res.thread);
      window.setTimeout(() => $('prompt').focus(), 50);
    } catch (error) {
      state.sending = false;
      if (fromComposer) promptEl.value = previousValue;
      showToast(error.message, 'error');
      syncComposer();
    } finally {
      state.sending = false;
      syncComposer();
    }
  }

  async function changeMode(mode) {
    if (state.currentThread && isBusy(state.currentThread)) return;
    if (state.currentThread) {
      const thread = state.currentThread;
      if (thread.mode === mode) return;
      stopPolling();
      try {
        const res = await api(`/api/threads/${thread.id}`, { method: 'PATCH', body: { mode } });
        if (state.currentThread?.id === thread.id) applyThread(res.thread);
        showToast(`权限已切换为「${modeLabel(mode)}」。`, 'info', 2800);
      } catch (error) {
        showToast(error.message, 'error');
        if (state.currentThread?.id === thread.id) applyThread(thread);
      }
    } else {
      state.draftMode = mode;
      renderHeaderAndMode();
      syncComposer();
    }
  }

  async function decideApproval(stepId, approve) {
    const thread = state.currentThread;
    if (!thread || state.pendingDecisionStep) return;
    stopPolling();
    state.pendingDecisionStep = stepId;
    state.toolOverrides[stepId] = true;
    renderTimeline();
    try {
      const res = await api(`/api/threads/${thread.id}/${approve ? 'approve' : 'reject'}`, { method: 'POST', body: { stepId } });
      if (state.currentThread?.id === thread.id) applyThread(res.thread);
      showToast(approve ? '已批准。Potato 会继续执行。' : '已拒绝。这一步不会执行。', 'info', 3000);
    } catch (error) {
      showToast(error.message, 'error');
      await pollCurrent();
    } finally {
      state.pendingDecisionStep = null;
      if (state.currentThread?.id === thread.id) {
        renderTimeline();
        syncComposer();
      }
    }
  }

  async function cancelTask() {
    const thread = state.currentThread;
    if (!thread || !isBusy(thread) || state.cancelling) return;
    state.cancelling = true;
    syncComposer();
    try {
      await api(`/api/threads/${thread.id}/cancel`, { method: 'POST', body: {} });
      showToast('正在停止…', 'info', 1800);
      await pollCurrent();
    } catch (error) {
      showToast(error.message, 'error');
    } finally {
      state.cancelling = false;
      syncComposer();
    }
  }

  async function deleteThread(id) {
    const item = state.threads.find((t) => t.id === id);
    if (!item) return;
    if (!window.confirm(`删除任务「${item.title}」的记录吗？\n\n工作区里由它修改过的文件不会被还原。`)) return;
    try {
      await api(`/api/threads/${id}`, { method: 'DELETE' });
      state.threads = state.threads.filter((t) => t.id !== id);
      if (state.currentThread?.id === id) enterDraft('review');
      else renderThreadList();
      showToast('任务记录已删除。', 'info', 2600);
    } catch (error) {
      showToast(error.message, 'error');
    }
  }

  // ---------------------------------------------------------------------------
  // Composer
  // ---------------------------------------------------------------------------

  function autoResizePrompt() {
    const el = $('prompt');
    el.style.height = 'auto';
    el.style.height = `${Math.min(el.scrollHeight, 168)}px`;
  }

  function syncComposer() {
    const thread = state.currentThread;
    const busy = isBusy(thread);
    const waiting = thread?.status === 'waiting_approval';
    const running = thread?.status === 'running';
    const promptEl = $('prompt');
    const blocked = busy || state.sending;
    promptEl.disabled = blocked;
    promptEl.placeholder = waiting
      ? '等待你处理上方的操作确认…'
      : running
        ? 'Potato 正在执行任务…'
        : '告诉 Potato 你想完成什么…';
    $('send-btn').disabled = blocked || !promptEl.value.trim();
    $('send-label').textContent = state.sending
      ? '发送中…'
      : busy
        ? (waiting ? '等待确认' : '执行中')
        : (thread?.events?.some((e) => e.type === 'user') ? '发送' : '开始');
    const cancel = $('cancel-btn');
    cancel.hidden = !busy;
    cancel.disabled = state.cancelling;
    $('cancel-label').textContent = state.cancelling ? '正在停止…' : '停止';
    const lockbar = $('composer-lockbar');
    if (waiting) {
      lockbar.className = 'composer-lockbar';
      lockbar.hidden = false;
      lockbar.innerHTML = `${icon('lock')}<span>有一个操作正在等待你的确认。请在对话中批准或拒绝后继续；批准前它不会执行。</span>`;
    } else if (running) {
      lockbar.className = 'composer-lockbar';
      lockbar.hidden = false;
      lockbar.innerHTML = `<span class="spinner" aria-hidden="true"></span><span>Potato 正在按步骤处理任务。你可以随时点“停止”，正在运行的命令也会被终止。</span>`;
    } else if (thread?.status === 'error' && thread.lastError) {
      lockbar.className = 'composer-lockbar error';
      lockbar.hidden = false;
      lockbar.innerHTML = `${icon('alert')}<span>上次运行中断：${escapeHtml(thread.lastError)} 可以检查设置后重新发送任务。</span>`;
    } else {
      lockbar.hidden = true;
      lockbar.innerHTML = '';
    }
  }

  // ---------------------------------------------------------------------------
  // Timeline
  // ---------------------------------------------------------------------------

  function timelineRenderKey(thread) {
    if (!thread) return 'draft';
    // Streaming content/reasoning/duration updates are applied in place so the
    // timeline never fades or loses focus during a live answer. Only structural
    // changes trigger a full rebuild.
    const events = thread.events.map((ev) => {
      if (ev.type !== 'model') return ev;
      const { content, reasoning, durationMs, ...stable } = ev;
      return { ...stable, content: '', reasoning: '', durationMs: 0 };
    });
    return JSON.stringify({
      id: thread.id,
      status: thread.status,
      pendingStepId: thread.pendingStepId || '',
      toolOverrides: state.toolOverrides,
      modelOverrides: state.modelOverrides,
      pendingDecisionStep: state.pendingDecisionStep,
      events,
    });
  }

  function scrollTimelineToBottom() {
    const scroller = $('chat-scroll');
    window.requestAnimationFrame(() => {
      if (typeof scroller.scrollTo === 'function') scroller.scrollTo({ top: scroller.scrollHeight, behavior: 'instant' });
      else scroller.scrollTop = scroller.scrollHeight;
    });
  }

  function setTimelineScroll(top) {
    const scroller = $('chat-scroll');
    if (typeof scroller.scrollTo === 'function') scroller.scrollTo({ top, behavior: 'instant' });
    else scroller.scrollTop = top;
  }

  function captureTimelineFocus() {
    const active = document.activeElement;
    if (!active || !$('timeline').contains(active)) return null;
    for (const attr of ['data-model-toggle', 'data-tool-toggle', 'data-approve', 'data-reject']) {
      const value = active.getAttribute(attr);
      if (value) return `[${attr}="${CSS.escape(value)}"]`;
    }
    return null;
  }

  function restoreTimelineFocus(selector) {
    if (!selector) return;
    const target = $('timeline').querySelector(selector);
    if (target) target.focus({ preventScroll: true });
  }

  function announceThreadState(thread) {
    if (!thread || !$('timeline-status')) return;
    let message = '';
    let key = '';
    if (thread.status === 'waiting_approval') {
      message = '有一个操作等待你的确认';
      key = `approval:${thread.pendingStepId || ''}`;
    } else if (hasStreamingModel(thread)) {
      const streaming = [...thread.events].reverse().find((ev) => ev.type === 'model' && ev.streaming);
      message = '模型开始输出';
      key = `stream:${streaming?.id || ''}`;
    } else if (thread.status === 'error') {
      message = '模型输出出错';
      key = `error:${thread.id}:${thread.updatedAt || ''}`;
    } else {
      const last = thread.events[thread.events.length - 1];
      if (last?.type === 'assistant') {
        message = '模型输出完成';
        key = `done:${last.id}`;
      } else if (last?.type === 'notice' && /任务已停止/.test(last.content || '')) {
        message = '任务已停止';
        key = `stop:${last.id}`;
      }
    }
    if (!message || !key || key === state.lastAnnouncement) return;
    state.lastAnnouncement = key;
    $('timeline-status').textContent = message;
  }

  function renderTimeline() {
    const thread = state.currentThread;
    if (thread) {
      for (const ev of thread.events) {
        if (ev.type === 'model' && ev.streaming) state.modelAutoOpen[ev.id] = true;
      }
    }
    const hasEvents = !!(thread && thread.events.length > 0);
    $('welcome').hidden = hasEvents;
    $('timeline').hidden = !hasEvents;
    const typing = $('typing-row');
    const showTyping = thread?.status === 'running';
    typing.hidden = !showTyping;
    if (showTyping) {
      const streamingModel = [...thread.events].reverse().find((e) => e.type === 'model' && e.streaming);
      const last = [...thread.events].reverse().find((e) => e.type === 'tool');
      if (streamingModel) {
        $('typing-text').textContent = 'Potato 正在一边生成一边显示输出…';
      } else if (last && last.status === 'running') {
        $('typing-text').textContent = `正在执行 ${TOOL_META[last.name]?.label || last.name}…`;
      } else {
        $('typing-text').textContent = 'Potato 正在想下一步…';
      }
    }
    announceThreadState(thread);

    const key = timelineRenderKey(thread);
    if (!hasEvents) {
      if (key !== state.timelineKey) {
        state.timelineKey = key;
        $('timeline').innerHTML = '';
        $('timeline').classList.remove('no-entry-anim');
      }
      return;
    }

    const scroller = $('chat-scroll');
    if (key === state.timelineKey) {
      // Same structure: update only the live model cards, leaving the rest of
      // the DOM (hover/focus/scroll state) untouched.
      const wasNearBottom = scroller.scrollHeight - scroller.scrollTop - scroller.clientHeight < 150;
      const changed = syncLiveModelCards(thread);
      if (state.forceScroll || (changed && wasNearBottom)) {
        state.forceScroll = false;
        scrollTimelineToBottom();
      }
      return;
    }

    const previousTop = scroller.scrollTop;
    const wasNearBottom = scroller.scrollHeight - scroller.scrollTop - scroller.clientHeight < 150;
    const focusSelector = captureTimelineFocus();
    // Never animate a live/active task: a streaming card must be readable
    // immediately, and re-toggling it while output is growing must not fade.
    const animate = state.animateNextTimeline && thread.status !== 'running' && thread.status !== 'waiting_approval';
    state.animateNextTimeline = false;
    $('timeline').classList.toggle('no-entry-anim', !animate);
    $('timeline').innerHTML = thread.events.map((ev) => renderEvent(ev, thread)).join('');
    state.timelineKey = key;
    restoreTimelineFocus(focusSelector);
    if (state.forceScroll || wasNearBottom) {
      state.forceScroll = false;
      scrollTimelineToBottom();
    } else {
      setTimelineScroll(previousTop);
    }
  }

  function renderEvent(ev, thread) {
    if (ev.type === 'user') {
      return `<div class="event event-user"><div class="user-bubble">${escapeHtml(ev.content)}</div><div class="avatar avatar-user" aria-hidden="true">你</div></div>`;
    }
    if (ev.type === 'assistant') {
      return `<div class="event event-assistant">
        <span class="avatar avatar-potato" aria-hidden="true">${potatoSvg()}</span>
        <div class="assistant-main">
          <div class="event-meta"><strong>Potato</strong><span>·</span><span>${escapeHtml(clockTime(ev.createdAt))}</span></div>
          <div class="assistant-bubble"><div class="markdown">${renderMarkdown(ev.content)}</div></div>
        </div>
      </div>`;
    }
    if (ev.type === 'notice') {
      const iconName = ev.level === 'error' ? 'xCircle' : ev.level === 'warn' ? 'alert' : 'info';
      return `<div class="event event-notice"><span class="notice-pill ${escapeHtml(ev.level || 'info')}">${icon(iconName)}<span>${escapeHtml(ev.content)}</span></span></div>`;
    }
    if (ev.type === 'model') return renderModelEvent(ev);
    if (ev.type === 'tool') return renderToolEvent(ev, thread);
    return '';
  }

  function potatoSvg() {
    return `<svg viewBox="0 0 48 48"><path class="logo-leaf" d="M25 14c-1-6 3-10 9-11 1 6-2 10-9 11Z"/><path class="logo-body" d="M25 12c9-3 17 3 17 12 0 9-9 15-19 15C12 39 5 32 6 22c1-8 9-12 19-10Z"/><ellipse class="logo-cheek" cx="14" cy="27" rx="2.8" ry="1.7"/><ellipse class="logo-cheek" cx="34" cy="25" rx="2.8" ry="1.7"/><circle class="logo-eye" cx="20" cy="23" r="1.7"/><circle class="logo-eye" cx="29" cy="22" r="1.7"/><path d="M22 28c1.5 1.5 3.5 1.5 5 0" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round"/></svg>`;
  }

  function isToolOpen(ev) {
    if (ev.status === 'awaiting_approval') return true;
    if (Object.prototype.hasOwnProperty.call(state.toolOverrides, ev.id)) return !!state.toolOverrides[ev.id];
    return ev.status === 'error' || ev.status === 'blocked';
  }

  function isModelOpen(ev) {
    if (Object.prototype.hasOwnProperty.call(state.modelOverrides, ev.id)) return !!state.modelOverrides[ev.id];
    return !!ev.streaming || !!state.modelAutoOpen[ev.id];
  }

  function modelStatsText(ev) {
    const reasoning = String(ev.reasoning ?? '').trim();
    const content = String(ev.content ?? '').trim();
    const stats = [];
    if (reasoning) stats.push(`思维链 ${reasoning.length.toLocaleString('zh-CN')} 字符`);
    if (content) stats.push(`输出 ${content.length.toLocaleString('zh-CN')} 字符`);
    const duration = formatDurationMs(ev.durationMs);
    if (duration) stats.push(`用时 ${duration}`);
    return stats.join(' · ');
  }

  function modelPreviewText(ev) {
    return oneLinePreview(String(ev.reasoning ?? '').trim() || String(ev.content ?? '').trim(), 140);
  }

  function modelBodySignature(ev) {
    const reasoning = String(ev.reasoning ?? '').trim();
    const content = String(ev.content ?? '').trim();
    const cancelled = !!ev.cancelled || ev.finishReason === 'cancelled';
    const failed = !!ev.error && !cancelled;
    return [
      reasoning.length > 0 ? 1 : 0,
      content.length > 0 ? 1 : 0,
      ev.streaming ? 1 : 0,
      cancelled ? 1 : 0,
      failed ? 1 : 0,
      ev.finishReason || '',
      Array.isArray(ev.budgetExceeded) ? ev.budgetExceeded.join(',') : '',
    ].join('|');
  }

  function modelBodyHtml(ev) {
    const reasoning = String(ev.reasoning ?? '').trim();
    const content = String(ev.content ?? '').trim();
    const hasReasoning = reasoning.length > 0;
    const hasContent = content.length > 0;
    const streaming = !!ev.streaming;
    const cancelled = !!ev.cancelled || ev.finishReason === 'cancelled';
    const failed = !!ev.error && !cancelled;
    const budget = ev.budget && typeof ev.budget === 'object' ? ev.budget : {};

    const sections = [];
    if (hasReasoning) {
      sections.push(`<div class="model-section">
        <div class="model-section-head"><span class="detail-label">思维链</span><span class="model-section-meta" data-model-count="reasoning">${reasoning.length.toLocaleString('zh-CN')} 字符</span></div>
        <pre class="model-thought">${escapeHtml(reasoning)}</pre>
      </div>`);
    }
    if (hasContent) {
      sections.push(`<div class="model-section${hasReasoning ? ' model-section-gap' : ''}">
        <div class="model-section-head"><span class="detail-label">模型输出（不含思维链）</span><span class="model-section-meta" data-model-count="content">${content.length.toLocaleString('zh-CN')} 字符</span></div>
        <pre class="code-block model-raw">${escapeHtml(content)}</pre>
      </div>`);
    }
    if (streaming && !hasReasoning && !hasContent) {
      sections.push('<p class="model-waiting"><span class="spinner" aria-hidden="true"></span><span>模型正在思考，等待第一段输出…</span></p>');
    } else if (streaming && hasReasoning && !hasContent) {
      sections.push('<p class="model-waiting model-section-gap"><span class="spinner" aria-hidden="true"></span><span>思维链正在输出，等待正文…</span></p>');
    } else if (!streaming && !hasReasoning && !hasContent) {
      sections.push('<p class="model-empty">模型这次没有返回任何文本内容。</p>');
    }
    if (failed) {
      sections.push(`<p class="model-error">${icon('alert')}<span>模型输出失败：${escapeHtml(ev.error)}</span></p>`);
    }
    if (cancelled) {
      sections.push(`<p class="model-note">${icon('info')}<span>已手动停止输出；以上是停止前收到的内容。</span></p>`);
    }
    if (ev.finishReason === 'length' && !cancelled) {
      const limit = Number.isFinite(Number(budget.request)) ? `（合计 ${Number(budget.request).toLocaleString('zh-CN')} tokens）` : '';
      sections.push(`<p class="model-truncated">${icon('alert')}<span>已达到本次请求的 token 上限${limit}，模型输出可能不完整。</span></p>`);
    }
    if (Array.isArray(ev.budgetExceeded) && ev.budgetExceeded.length) {
      const labels = ev.budgetExceeded.map((key) => (key === 'reasoning' ? '思维链' : '输出')).join(' 和 ');
      sections.push(`<p class="model-note">${icon('alert')}<span>${escapeHtml(labels)}超过单路预算，占用了本次请求的共享额度。</span></p>`);
    }

    const footer = [];
    if (streaming) footer.push('正在流式输出');
    const reasoningTokens = ev.usage?.reasoningTokens;
    const outputTokens = ev.usage?.outputTokens;
    const hasSplitTokens = (typeof reasoningTokens === 'number' && Number.isFinite(reasoningTokens))
      || (typeof outputTokens === 'number' && Number.isFinite(outputTokens));
    if (typeof reasoningTokens === 'number' && Number.isFinite(reasoningTokens)) {
      footer.push(`思维链 tokens：${reasoningTokens.toLocaleString('zh-CN')}${Number.isFinite(Number(budget.reasoning)) && Number(budget.reasoning) > 0 ? ` / ${Number(budget.reasoning).toLocaleString('zh-CN')}` : ''}`);
    }
    if (typeof outputTokens === 'number' && Number.isFinite(outputTokens)) {
      footer.push(`输出 tokens：${outputTokens.toLocaleString('zh-CN')}${Number.isFinite(Number(budget.output)) && Number(budget.output) > 0 ? ` / ${Number(budget.output).toLocaleString('zh-CN')}` : ''}`);
    }
    const completionTokens = Number(ev.usage?.completionTokens) || 0;
    if (!hasSplitTokens && completionTokens > 0) footer.push(`总输出 tokens（未分项）：${completionTokens.toLocaleString('zh-CN')}`);
    if (ev.finishReason) footer.push(`结束原因：${ev.finishReason}`);
    const footerHtml = footer.length ? `<div class="model-foot">${escapeHtml(footer.join(' · '))}</div>` : '';
    return `${sections.join('')}${footerHtml}`;
  }

  function renderModelEvent(ev) {
    const reasoning = String(ev.reasoning ?? '').trim();
    const hasReasoning = reasoning.length > 0;
    const streaming = !!ev.streaming;
    const cancelled = !!ev.cancelled || ev.finishReason === 'cancelled';
    const open = isModelOpen(ev);
    const purposeLabel = MODEL_PURPOSE_LABEL[ev.purpose] || '';
    const statsText = modelStatsText(ev);
    const previewText = modelPreviewText(ev);
    const bodyId = `model-body-${ev.id}`;
    const bodySig = modelBodySignature(ev);

    return `<article class="event event-model" data-event-id="${escapeHtml(ev.id)}" data-model-body-sig="${escapeHtml(bodySig)}">
      <div class="model-card${open ? ' open' : ''}${streaming ? ' streaming' : ''}${cancelled ? ' cancelled' : ''}">
        <button class="model-head" type="button" data-model-toggle="${escapeHtml(ev.id)}" aria-label="模型输出，展开或收起详情" aria-expanded="${open ? 'true' : 'false'}" aria-controls="${escapeHtml(bodyId)}">
          <span class="model-icon" aria-hidden="true">${icon('thought')}</span>
          <span class="model-title-wrap">
            <span class="model-title-line">
              <span class="model-name">模型输出</span>
              ${streaming ? '<span class="model-live"><i></i>输出中</span>' : ''}
              <span class="model-reasoning-badge"${hasReasoning ? '' : ' hidden'}>思维链</span>
              ${purposeLabel ? `<span class="model-purpose">${escapeHtml(purposeLabel)}</span>` : ''}
              <span class="model-stats">${escapeHtml(statsText)}</span>
            </span>
            <span class="model-preview"${previewText ? '' : ' hidden'}>${escapeHtml(previewText)}</span>
          </span>
          <span class="model-chevron" aria-hidden="true">${icon('chevron')}</span>
        </button>
        <div class="model-body" id="${escapeHtml(bodyId)}">${modelBodyHtml(ev)}</div>
      </div>
    </article>`;
  }

  function syncLiveModelCards(thread) {
    const articles = [...$('timeline').querySelectorAll('.event-model')];
    let changed = false;
    for (const ev of thread.events) {
      if (ev.type !== 'model') continue;
      const article = articles.find((node) => node.dataset.eventId === ev.id);
      if (!article) continue;
      const statsEl = article.querySelector('.model-stats');
      const statsText = modelStatsText(ev);
      if (statsEl && statsEl.textContent !== statsText) statsEl.textContent = statsText;
      const previewText = modelPreviewText(ev);
      const previewEl = article.querySelector('.model-preview');
      if (previewEl) {
        if (previewEl.textContent !== previewText) { previewEl.textContent = previewText; changed = true; }
        const hidePreview = !previewText;
        if (previewEl.hidden !== hidePreview) { previewEl.hidden = hidePreview; changed = true; }
      }
      const badge = article.querySelector('.model-reasoning-badge');
      if (badge) {
        const hideBadge = !String(ev.reasoning ?? '').trim();
        if (badge.hidden !== hideBadge) { badge.hidden = hideBadge; changed = true; }
      }
      const body = article.querySelector('.model-body');
      if (!body) continue;
      const sig = modelBodySignature(ev);
      if (article.dataset.modelBodySig !== sig) {
        body.innerHTML = modelBodyHtml(ev);
        article.dataset.modelBodySig = sig;
        changed = true;
        continue;
      }
      const reasoning = String(ev.reasoning ?? '').trim();
      const content = String(ev.content ?? '').trim();
      if (reasoning) {
        const pre = body.querySelector('.model-thought');
        if (pre && pre.textContent !== reasoning) { pre.textContent = reasoning; changed = true; }
        const meta = body.querySelector('[data-model-count="reasoning"]');
        if (meta) meta.textContent = `${reasoning.length.toLocaleString('zh-CN')} 字符`;
      }
      if (content) {
        const pre = body.querySelector('.model-raw');
        if (pre && pre.textContent !== content) { pre.textContent = content; changed = true; }
        const meta = body.querySelector('[data-model-count="content"]');
        if (meta) meta.textContent = `${content.length.toLocaleString('zh-CN')} 字符`;
      }
    }
    return changed;
  }

  function toolSubject(ev) {
    const args = ev.args || {};
    if (ev.name === 'PowerShell') return String(args.command || '').replace(/\s+/g, ' ').trim();
    if (ev.name === 'LoadSkill') return String(args.name || '');
    if (ev.name === 'ListFiles') return `${args.path || '.'} · 深度 ${args.depth ?? 2}`;
    return String(args.file_path || args.path || '');
  }

  function renderToolEvent(ev, thread) {
    const meta = TOOL_META[ev.name] || { label: ev.name, icon: 'terminal', cls: 'powershell' };
    const open = isToolOpen(ev);
    const isPending = ev.status === 'awaiting_approval' && thread.pendingStepId === ev.id;
    const statusClass = `st-${['awaiting_approval', 'running', 'success', 'error', 'denied', 'blocked', 'cancelled'].includes(ev.status) ? ev.status : 'error'}`;
    const subject = toolSubject(ev);
    const innerHead = `<span class="tool-icon tool-${meta.cls}" aria-hidden="true">${icon(meta.icon)}</span>
      <span class="tool-title-wrap">
        <span class="tool-title-line"><span class="tool-name">${escapeHtml(meta.label)}</span><span class="tool-status ${statusClass}">${escapeHtml(STATUS_LABEL[ev.status] || ev.status)}</span></span>
        <span class="tool-subject">${escapeHtml(subject)}</span>
      </span>
      ${isPending ? '' : `<span class="tool-chevron" aria-hidden="true">${icon('chevron')}</span>`}`;
    const head = isPending
      ? `<div class="tool-head static">${innerHead}</div>`
      : `<button class="tool-head" type="button" data-tool-toggle="${escapeHtml(ev.id)}" aria-expanded="${open ? 'true' : 'false'}">${innerHead}</button>`;

    const parts = [];
    if (isPending) parts.push(renderApprovalPanel(ev));
    if (ev.result?.summary) {
      const ok = ev.status === 'success';
      const cls = ok ? 'ok' : ev.status === 'denied' ? '' : 'bad';
      parts.push(`<div class="tool-outcome ${cls}">${icon(ok ? 'checkCircle' : ev.status === 'denied' ? 'info' : 'alert')}<span>${escapeHtml(ev.result.summary)}</span></div>`);
    }
    const argsText = clipText(JSON.stringify(ev.args ?? {}, null, 2), 2600);
    let resultHtml = '';
    if (ev.result?.modelContent) {
      const resultText = formatResultForDisplay(ev.result.modelContent, 3800);
      if (resultText) resultHtml = `<span class="detail-label detail-label-spaced">执行结果</span><pre class="code-block">${escapeHtml(resultText)}</pre>`;
    }
    parts.push(`<div class="tool-details"><span class="detail-label">请求参数</span><pre class="code-block">${escapeHtml(argsText)}</pre>${resultHtml}</div>`);

    return `<article class="event event-tool" data-event-id="${escapeHtml(ev.id)}">
      <div class="tool-card ${escapeHtml(ev.status)}${open ? ' open' : ''}">${head}<div class="tool-body">${parts.join('')}</div></div>
    </article>`;
  }

  function clipText(text, max) {
    const s = String(text ?? '');
    if (s.length <= max) return s;
    return `${s.slice(0, Math.max(0, max - 32))}\n…（内容较长，显示已截断）`;
  }

  function formatResultForDisplay(modelContent, max) {
    let obj;
    try { obj = JSON.parse(modelContent); } catch { return clipText(modelContent, max); }
    if (!obj || typeof obj !== 'object') return clipText(modelContent, max);
    if (typeof obj.content === 'string') {
      const { content, ...meta } = obj;
      const head = JSON.stringify(meta, null, 2);
      return clipText(`${head}\n\n— content —\n${content}`, max);
    }
    if (typeof obj.stdout === 'string' || typeof obj.stderr === 'string') {
      const { stdout = '', stderr = '', ...meta } = obj;
      let text = JSON.stringify(meta, null, 2);
      if (stdout) text += `\n\n— stdout —\n${stdout}`;
      if (stderr) text += `\n\n— stderr —\n${stderr}`;
      return clipText(text, max);
    }
    return clipText(JSON.stringify(obj, null, 2), max);
  }

  function renderApprovalPanel(ev) {
    const p = ev.preview || {};
    const deciding = state.pendingDecisionStep === ev.id;
    let previewHtml = '';
    let guidance = '';
    let kindIcon = 'lock';
    if (p.kind === 'diff') {
      kindIcon = 'edit';
      guidance = '确认下面的差异符合预期后再批准。批准前不会改动文件。';
      const lines = Array.isArray(p.diff?.lines) ? p.diff.lines : [];
      previewHtml = `<div class="diff-view">${lines.map(renderDiffLine).join('')}</div>
        <div class="diff-meta"><span class="diff-stat-add">+${Number(p.diff?.additions) || 0}</span><span class="diff-stat-del">−${Number(p.diff?.deletions) || 0}</span><span>${p.diff?.truncated ? '差异预览已截断' : `旧 ${p.diff?.oldLineCount ?? 0} 行 → 新 ${p.diff?.newLineCount ?? 0} 行`}</span></div>`;
    } else if (p.kind === 'command') {
      kindIcon = 'terminal';
      guidance = 'Potato 想运行下面的 PowerShell 命令。它会在工作区目录中启动，但 PowerShell 本身可以访问电脑上的其他位置；请只批准你理解并信任的命令。';
      previewHtml = `<pre class="command-preview">${escapeHtml(p.command || '')}</pre><div class="approval-warning">${icon('alert')}<span>${escapeHtml(p.warning || 'PowerShell 可能修改工作区之外的内容，请仔细确认。')}</span></div>`;
    } else if (p.kind === 'delete') {
      kindIcon = 'delete';
      guidance = 'Potato 想删除下面的文件。这会把文件从磁盘移除，应用内无法撤销。';
      previewHtml = `<div class="delete-preview"><strong>${escapeHtml(p.summary || '删除文件')}</strong>${p.excerpt ? `<pre>${escapeHtml(p.excerpt)}</pre>` : ''}</div>`;
    } else {
      previewHtml = `<p class="approval-guidance">${escapeHtml(p.summary || '确认执行这个操作？')}</p>`;
    }
    const actions = deciding
      ? `<button class="btn btn-approve btn-small" type="button" disabled><span class="spinner" aria-hidden="true"></span>处理中…</button><button class="btn btn-reject btn-small" type="button" disabled>拒绝</button>`
      : `<button class="btn btn-approve btn-small" type="button" data-approve="${escapeHtml(ev.id)}">${icon('check')}批准执行</button><button class="btn btn-reject btn-small" type="button" data-reject="${escapeHtml(ev.id)}">${icon('x')}拒绝</button>`;
    return `<div class="approval-panel">
      <div class="approval-kicker">${icon(kindIcon)}<span>等待你的决定</span></div>
      <div class="approval-title">${escapeHtml(p.title || '确认操作')}${p.path ? ` · ${escapeHtml(p.path)}` : ''}</div>
      <p class="approval-guidance">${escapeHtml(guidance)}</p>
      ${previewHtml}
      <div class="approval-actions">${actions}<span class="approval-note">批准前不会执行${p.kind === 'command' ? '命令' : '修改'}</span></div>
    </div>`;
  }

  function renderDiffLine(line) {
    if (!line || line.type === 'skip') return `<div class="diff-line skip">${escapeHtml(line?.text || '…')}</div>`;
    const type = ['add', 'del', 'same'].includes(line.type) ? line.type : 'same';
    const sign = type === 'add' ? '+' : type === 'del' ? '−' : ' ';
    const no = type === 'add' ? line.newNo : line.oldNo;
    return `<div class="diff-line ${type}"><span class="diff-no">${no ?? ''}</span><span class="diff-sign">${sign}</span><span class="diff-text">${escapeHtml(line.text)}</span></div>`;
  }

  // ---------------------------------------------------------------------------
  // Safe, small Markdown renderer (all raw text is escaped first)
  // ---------------------------------------------------------------------------

  function renderInlineMarkdown(raw) {
    const codeSpans = [];
    let s = escapeHtml(raw);
    s = s.replace(/`([^`\n]+)`/g, (_, code) => {
      const idx = codeSpans.push(`<code>${code}</code>`) - 1;
      return `\uE000IC${idx}\uE001`;
    });
    s = s.replace(/\[([^\]\n]+)\]\((https?:\/\/[^\s)]+)\)/g, (_, label, url) => `<a href="${url}" target="_blank" rel="noopener noreferrer">${label}</a>`);
    s = s.replace(/\*\*([^*\n]+)\*\*/g, '<strong>$1</strong>');
    s = s.replace(/__([^_\n]+)__/g, '<strong>$1</strong>');
    s = s.replace(/(^|[^\w*])\*([^*\n]+)\*(?!\*)/g, '$1<em>$2</em>');
    s = s.replace(/\uE000IC(\d+)\uE001/g, (_, i) => codeSpans[Number(i)] ?? '');
    return s;
  }

  function renderMarkdown(text) {
    const source = String(text ?? '').replace(/\r\n/g, '\n');
    const codeBlocks = [];
    const withPlaceholders = source.replace(/```([^\n`]*)\n?([\s\S]*?)```/g, (_, lang, code) => {
      const idx = codeBlocks.push(code.replace(/\n$/, '')) - 1;
      return `\n\n\uE000CODE${idx}\uE001\n\n`;
    });
    const lines = withPlaceholders.split('\n');
    let html = '';
    let paragraph = [];
    let list = null;
    let listType = 'ul';
    let quote = [];
    const flushParagraph = () => {
      if (paragraph.length) {
        html += `<p>${paragraph.map(renderInlineMarkdown).join('<br>')}</p>`;
        paragraph = [];
      }
    };
    const flushList = () => {
      if (list) {
        html += `<${listType}>${list.map((item) => `<li>${renderInlineMarkdown(item)}</li>`).join('')}</${listType}>`;
        list = null;
      }
    };
    const flushQuote = () => {
      if (quote.length) {
        html += `<blockquote><p>${quote.map(renderInlineMarkdown).join('<br>')}</p></blockquote>`;
        quote = [];
      }
    };
    const flushAll = () => { flushParagraph(); flushList(); flushQuote(); };

    for (const line of lines) {
      const codeMatch = line.match(/^\uE000CODE(\d+)\uE001$/);
      if (codeMatch) {
        flushAll();
        html += `<pre><code>${escapeHtml(codeBlocks[Number(codeMatch[1])] ?? '')}</code></pre>`;
        continue;
      }
      if (!line.trim()) { flushAll(); continue; }

      const heading = line.match(/^(#{1,4})\s+(.+?)\s*#*\s*$/);
      if (heading) {
        flushAll();
        const level = heading[1].length;
        html += `<h${level}>${renderInlineMarkdown(heading[2])}</h${level}>`;
        continue;
      }
      if (/^\s*(?:-{3,}|\*{3,}|_{3,})\s*$/.test(line)) {
        flushAll();
        html += '<hr>';
        continue;
      }
      const quoteMatch = line.match(/^>\s?(.*)$/);
      if (quoteMatch) {
        flushParagraph(); flushList();
        quote.push(quoteMatch[1]);
        continue;
      }
      flushQuote();
      const ulMatch = line.match(/^\s*[-*+]\s+(.+)$/);
      const olMatch = line.match(/^\s*\d+[.)]\s+(.+)$/);
      if (ulMatch || olMatch) {
        flushParagraph();
        const type = ulMatch ? 'ul' : 'ol';
        if (list && listType !== type) flushList();
        listType = type;
        if (!list) list = [];
        list.push(ulMatch ? ulMatch[1] : olMatch[1]);
        continue;
      }
      if (list) flushList();
      paragraph.push(line.trim());
    }
    flushAll();
    return html;
  }

  // ---------------------------------------------------------------------------
  // Skills dialog
  // ---------------------------------------------------------------------------

  function openDialog(dialog) {
    closeSidebar();
    if (dialog.open) return;
    if (typeof dialog.showModal === 'function') dialog.showModal();
    else dialog.setAttribute('open', '');
  }

  function closeDialog(dialog) {
    if (!dialog.open) return;
    if (typeof dialog.close === 'function') dialog.close();
    else dialog.removeAttribute('open');
  }

  async function openSkillsDialog() {
    openDialog($('skills-dialog'));
    state.skillsOpen = true;
    renderSkillsList();
    startNewSkill();
    try {
      await loadSkillsFull();
      if (!state.editingSkillId) {
        if (state.skillsFull.length > 0) selectSkillForEdit(state.skillsFull[0].id, { fill: true });
        renderSkillsList();
      }
    } catch (error) {
      showToast(error.message, 'error');
    }
  }

  async function loadSkillsFull() {
    const res = await api('/api/skills');
    state.skillsFull = res.skills || [];
    state.skills = state.skillsFull.map(({ content, ...meta }) => meta);
    updateSideCounts();
    renderSkillsList();
  }

  function renderSkillsList() {
    const listEl = $('skills-list');
    const emptyEl = $('skills-empty');
    const items = state.skillsFull || [];
    $('skills-count-label').textContent = `${items.length} 个 Skill`;
    emptyEl.hidden = items.length !== 0;
    listEl.hidden = items.length === 0;
    listEl.innerHTML = items.map((s) => `<div class="skill-item${s.id === state.editingSkillId ? ' selected' : ''}" role="button" tabindex="0" data-skill-select="${escapeHtml(s.id)}" aria-label="编辑 Skill：${escapeHtml(s.name)}">
      <div class="skill-item-top"><span class="skill-item-name">${escapeHtml(s.name)}</span></div>
      <div class="skill-item-desc">${escapeHtml(s.description || '没有说明')}</div>
      <div class="skill-item-foot"><span>${s.content ? `${s.content.length.toLocaleString('zh-CN')} 字符` : '点击编辑'}</span><button class="skill-delete" type="button" data-skill-delete="${escapeHtml(s.id)}">删除</button></div>
    </div>`).join('');
  }

  function updateSkillCharCount() {
    $('skill-char-count').textContent = `${$('skill-content').value.length.toLocaleString('zh-CN')} / 30,000`;
  }

  function fillSkillForm(skill) {
    $('skill-id').value = skill?.id || '';
    $('skill-name').value = skill?.name || '';
    $('skill-desc').value = skill?.description || '';
    $('skill-content').value = skill?.content || '';
    $('skill-form-title').textContent = skill ? '编辑 Skill' : '新建 Skill';
    $('skill-cancel-btn').hidden = !skill;
    $('skill-save-btn').textContent = skill ? '保存修改' : '保存 Skill';
    updateSkillCharCount();
  }

  function startNewSkill() {
    state.editingSkillId = null;
    fillSkillForm(null);
    renderSkillsList();
  }

  function selectSkillForEdit(id, { fill = true } = {}) {
    const skill = state.skillsFull.find((s) => s.id === id);
    if (!skill) return;
    state.editingSkillId = id;
    if (fill) fillSkillForm(skill);
    renderSkillsList();
  }

  function parseSkillMarkdownClient(raw) {
    const text = String(raw || '').replace(/^\uFEFF/, '').replace(/\r\n/g, '\n');
    if (text.startsWith('---\n')) {
      const close = text.indexOf('\n---', 4);
      if (close !== -1) {
        const header = text.slice(4, close);
        const fields = {};
        for (const line of header.split('\n')) {
          const m = line.match(/^([A-Za-z_][\w-]*):\s*(.*)$/);
          if (!m) continue;
          let value = m[2].trim();
          if ((value.startsWith('"') && value.endsWith('"')) || (value.startsWith("'") && value.endsWith("'"))) {
            try { value = value.startsWith('"') ? JSON.parse(value) : value.slice(1, -1).replace(/''/g, "'"); } catch { value = value.slice(1, -1); }
          }
          fields[m[1]] = value;
        }
        return { name: fields.name || '', description: fields.description || '', content: text.slice(close + 4).replace(/^\n/, '').trim() };
      }
    }
    return { name: '', description: '', content: text.trim() };
  }

  function fillSkillExample() {
    const hasSomething = $('skill-name').value.trim() || $('skill-content').value.trim();
    if (hasSomething && !window.confirm('用示例内容替换当前表单吗？')) return;
    state.editingSkillId = null;
    fillSkillForm(SKILL_EXAMPLE);
    $('skill-save-btn').textContent = '保存 Skill';
    renderSkillsList();
    $('skill-name').focus();
  }

  async function saveSkill(event) {
    event.preventDefault();
    const id = $('skill-id').value;
    const name = $('skill-name').value.trim();
    const description = $('skill-desc').value.trim();
    const content = $('skill-content').value.trim();
    if (!name) { showToast('请填写 Skill 名称。', 'error'); $('skill-name').focus(); return; }
    if (!content) { showToast('请填写 Skill 内容。', 'error'); $('skill-content').focus(); return; }
    if (content.length > 30000) { showToast('Skill 内容不能超过 30,000 个字符。', 'error'); return; }
    const btn = $('skill-save-btn');
    btn.disabled = true;
    const oldText = btn.textContent;
    btn.textContent = '保存中…';
    try {
      let res;
      if (id) res = await api(`/api/skills/${encodeURIComponent(id)}`, { method: 'PUT', body: { name, description, content } });
      else res = await api('/api/skills', { method: 'POST', body: { name, description, content } });
      await loadSkillsFull();
      state.editingSkillId = res.skill.id;
      fillSkillForm(res.skill);
      renderSkillsList();
      showToast(id ? 'Skill 已更新。' : 'Skill 已添加，Potato 现在可以在任务中加载它。', 'info', 3200);
      if (state.boot) state.boot.skills = state.skills;
    } catch (error) {
      showToast(error.message, 'error');
    } finally {
      btn.disabled = false;
      btn.textContent = $('skill-id').value ? '保存修改' : '保存 Skill';
    }
  }

  async function deleteSkill(id) {
    const skill = state.skillsFull.find((s) => s.id === id);
    if (!skill) return;
    if (!window.confirm(`删除 Skill「${skill.name}」吗？\n\n这不会影响已经保存在对话里的结果。`)) return;
    try {
      await api(`/api/skills/${encodeURIComponent(id)}`, { method: 'DELETE' });
      if (state.editingSkillId === id) state.editingSkillId = null;
      await loadSkillsFull();
      if (state.skillsFull.length > 0 && !state.editingSkillId) selectSkillForEdit(state.skillsFull[0].id, { fill: true });
      else if (state.skillsFull.length === 0) startNewSkill();
      showToast('Skill 已删除。', 'info', 2600);
    } catch (error) {
      showToast(error.message, 'error');
    }
  }

  async function handleSkillFile(file) {
    if (!file) return;
    if (file.size > 120000) { showToast('这个 Markdown 文件太大了（最大约 120 KB）。', 'error'); return; }
    try {
      const text = await file.text();
      if (text.length > 30000) { showToast('Skill 内容不能超过 30,000 个字符。', 'error'); return; }
      const parsed = parseSkillMarkdownClient(text);
      state.editingSkillId = null;
      $('skill-id').value = '';
      $('skill-name').value = (parsed.name || file.name.replace(/\.[^.]+$/, '')).slice(0, 60);
      $('skill-desc').value = parsed.description.slice(0, 240);
      $('skill-content').value = parsed.content;
      $('skill-form-title').textContent = '导入 Skill（新）';
      $('skill-cancel-btn').hidden = true;
      $('skill-save-btn').textContent = '保存导入的 Skill';
      updateSkillCharCount();
      renderSkillsList();
      showToast('已读入 Markdown，请确认名称、说明和内容后保存。', 'info', 3200);
    } catch (error) {
      showToast(`无法读取文件：${error.message}`, 'error');
    } finally {
      $('skill-file').value = '';
    }
  }

  // ---------------------------------------------------------------------------
  // Settings dialog
  // ---------------------------------------------------------------------------

  function settingsModelsForUi() {
    if (state.settingsProbeModels) return state.settingsProbeModels;
    return state.lm?.models || [];
  }

  function renderSettingsLmBadge() {
    const lm = state.settingsProbeLm || state.lm;
    const badge = $('settings-lm-badge');
    if (!lm) { badge.className = 'status-badge checking'; badge.textContent = '检查中…'; return; }
    const models = state.settingsProbeModels || lm.models || [];
    if (lm.ok) {
      badge.className = 'status-badge';
      badge.textContent = `已连接 · ${models.length} 个模型`;
    } else {
      badge.className = 'status-badge offline';
      badge.textContent = '未连接';
    }
  }

  function renderModelOptions(selectedKey, { allowMissing = true } = {}) {
    const select = $('setting-model');
    const models = settingsModelsForUi();
    const seen = new Set();
    const sorted = [...models].sort((a, b) => Number(b.loaded) - Number(a.loaded) || String(a.displayName).localeCompare(String(b.displayName)));
    const options = [];
    let found = false;
    for (const m of sorted) {
      if (!m.key || seen.has(m.key)) continue;
      seen.add(m.key);
      const isSelected = m.key === selectedKey;
      if (isSelected) found = true;
      const detail = `${m.loaded ? '已加载' : '未加载'}${m.contextLength ? ` · ${Number(m.contextLength).toLocaleString('zh-CN')} tokens` : ''}`;
      options.push(`<option value="${escapeHtml(m.key)}"${isSelected ? ' selected' : ''}>${escapeHtml(m.displayName || m.key)} — ${escapeHtml(detail)}</option>`);
    }
    if (!found && allowMissing && selectedKey) {
      options.unshift(`<option value="${escapeHtml(selectedKey)}" selected>${escapeHtml(selectedKey)}（当前设置，不在已发现列表）</option>`);
      found = true;
    }
    if (options.length === 0) options.push('<option value="">没有发现可用模型，请检查 LM Studio 或点击“刷新模型列表”</option>');
    select.innerHTML = options.join('');
    if (found && selectedKey) select.value = selectedKey;
    else if (options.length > 0 && select.options.length > 0) select.selectedIndex = 0;
    updateSettingsModelHelp();
  }

  function updateSettingsModelHelp() {
    const lm = state.settingsProbeLm || state.lm;
    const models = settingsModelsForUi();
    const key = $('setting-model').value;
    const help = $('setting-model-help');
    if (!lm || !lm.ok) {
      help.textContent = lm?.error || '无法连接 LM Studio。请检查地址和本地服务器是否已启动。';
      return;
    }
    const found = models.find((m) => m.key === key);
    if (!found) help.textContent = '当前模型不在列表中。请选择一个已加载的模型，或在 LM Studio 中加载它。';
    else if (!found.loaded) help.textContent = `模型在列表中但尚未加载（上下文上限 ${found.contextLength || found.maxContext || '未知'} tokens）。请先在 LM Studio 的 Developer 页面加载它，否则发送任务会报错。`;
    else help.textContent = `已加载 · 上下文 ${Number(found.contextLength || found.maxContext || 0).toLocaleString('zh-CN')} tokens${found.publisher ? ` · ${found.publisher}` : ''}`;
  }

  function openSettingsDialog() {
    const settings = state.settings;
    if (!settings) return;
    state.settingsProbeModels = null;
    state.settingsProbeLm = null;
    $('setting-base-url').value = settings.baseUrl;
    $('setting-workspace').value = settings.workspace;
    $('setting-temperature').value = String(settings.temperature);
    $('setting-temperature-out').textContent = Number(settings.temperature).toFixed(2);
    $('setting-max-tokens').value = String(settings.maxOutputTokens);
    $('setting-max-steps').value = String(settings.maxSteps);
    $('settings-footnote').textContent = isBusy(state.currentThread)
      ? '当前任务正在运行；请先完成或停止它，才能保存设置。'
      : `状态会保存在本机的 data 目录中。默认工作区：${state.boot?.app?.defaultWorkspace || 'workspace'}`;
    renderModelOptions(settings.model);
    renderSettingsLmBadge();
    openDialog($('settings-dialog'));
  }

  async function refreshModelsForSettings() {
    const btn = $('refresh-models-btn');
    if (btn.disabled) return;
    const probeUrl = $('setting-base-url').value.trim();
    const current = $('setting-model').value || state.settings.model;
    btn.disabled = true;
    const oldText = btn.textContent;
    btn.textContent = '刷新中…';
    $('settings-lm-badge').className = 'status-badge checking';
    $('settings-lm-badge').textContent = '检查中…';
    try {
      const lm = await api(`/api/models?baseUrl=${encodeURIComponent(probeUrl)}`);
      state.settingsProbeLm = lm;
      state.settingsProbeModels = lm.models || [];
      if (lm.ok) state.lm = lm;
      const keys = new Set((lm.models || []).map((m) => m.key));
      let preferred = current;
      if (!keys.has(preferred) && lm.ok) {
        const loaded = lm.models.find((m) => m.loaded);
        preferred = loaded?.key || lm.models[0]?.key || '';
      }
      if (keys.has(preferred) || !lm.ok) renderModelOptions(preferred, { allowMissing: true });
      else renderModelOptions(preferred, { allowMissing: false });
      renderSettingsLmBadge();
      renderLmStatus();
      showToast(lm.ok ? `发现 ${lm.models.length} 个模型。` : (lm.error || '无法连接 LM Studio。'), lm.ok ? 'info' : 'error', 3000);
    } catch (error) {
      $('settings-lm-badge').className = 'status-badge offline';
      $('settings-lm-badge').textContent = '检查失败';
      showToast(error.message, 'error');
    } finally {
      btn.disabled = false;
      btn.textContent = oldText;
      updateSettingsModelHelp();
    }
  }

  async function saveSettings(event) {
    event.preventDefault();
    const btn = $('settings-save-btn');
    if (btn.disabled) return;
    const baseUrl = $('setting-base-url').value.trim();
    const model = $('setting-model').value;
    const workspace = $('setting-workspace').value.trim();
    const temperature = Number($('setting-temperature').value);
    const maxOutputTokens = Number($('setting-max-tokens').value);
    const maxSteps = Number($('setting-max-steps').value);
    if (!baseUrl) { showToast('请填写 LM Studio 地址。', 'error'); return; }
    if (!model) { showToast('请选择一个模型，或先点击“刷新模型列表”。', 'error'); return; }
    if (!workspace) { showToast('请填写工作区目录。', 'error'); return; }
    if (!Number.isInteger(maxOutputTokens) || maxOutputTokens < 64 || maxOutputTokens > 8192) { showToast('单路最大 tokens 必须是 64–8192 的整数。', 'error'); return; }
    if (!Number.isInteger(maxSteps) || maxSteps < 1 || maxSteps > 256) { showToast('单轮最多工具步数必须是 1–256 的整数。', 'error'); return; }
    btn.disabled = true;
    const oldText = btn.textContent;
    btn.textContent = '保存中…';
    try {
      const res = await api('/api/settings', { method: 'PATCH', body: { baseUrl, model, workspace, temperature, maxOutputTokens, maxSteps } });
      state.settings = res.settings;
      closeDialog($('settings-dialog'));
      await refreshBootstrap();
      if (state.currentThread) {
        try {
          const fresh = await api(`/api/threads/${state.currentThread.id}`);
          state.currentThread = fresh.thread;
          state.timelineKey = '';
          applyThread(fresh.thread);
        } catch {}
      }
      showToast(res.workspaceChanged ? '设置已保存，工作区已切换。' : '设置已保存。', 'info', 3000);
    } catch (error) {
      showToast(error.message, 'error');
    } finally {
      btn.disabled = false;
      btn.textContent = oldText;
    }
  }

  async function manualRefreshLm() {
    const btn = $('lm-refresh-btn');
    if (btn.disabled) return;
    btn.disabled = true;
    $('lm-dot').className = 'lm-dot checking';
    $('lm-label').textContent = '正在检查 LM Studio…';
    try {
      const lm = await api('/api/models');
      state.lm = lm;
      renderLmStatus();
      showToast(lm.ok ? `LM Studio 已连接，发现 ${lm.models.length} 个模型。` : (lm.error || 'LM Studio 未连接。'), lm.ok ? 'info' : 'error', 3200);
    } catch (error) {
      showToast(error.message, 'error');
    } finally {
      btn.disabled = false;
    }
  }

  // ---------------------------------------------------------------------------
  // Event wiring
  // ---------------------------------------------------------------------------

  function bindEvents() {
    $('new-thread-btn').addEventListener('click', () => enterDraft('review'));
    $('menu-btn').addEventListener('click', openSidebar);
    $('sidebar-close').addEventListener('click', closeSidebar);
    $('sidebar-backdrop').addEventListener('click', closeSidebar);
    $('skills-open-btn').addEventListener('click', () => { void openSkillsDialog(); });
    $('settings-open-btn').addEventListener('click', openSettingsDialog);
    $('workspace-pill').addEventListener('click', openSettingsDialog);
    $('lm-refresh-btn').addEventListener('click', () => { void manualRefreshLm(); });
    $('mode-switch').addEventListener('click', (event) => {
      const btn = event.target.closest('.mode-btn');
      if (btn) void changeMode(btn.dataset.mode);
    });
    $('thread-list').addEventListener('click', (event) => {
      const del = event.target.closest('[data-delete-thread]');
      if (del) { event.stopPropagation(); void deleteThread(del.dataset.deleteThread); return; }
      const main = event.target.closest('[data-thread-id]');
      if (main) void selectThread(main.dataset.threadId);
    });
    $('starter-grid').addEventListener('click', (event) => {
      const card = event.target.closest('.starter-card');
      if (card) void sendTask(card.dataset.prompt || '');
    });
    $('timeline').addEventListener('click', (event) => {
      const approve = event.target.closest('[data-approve]');
      if (approve) { void decideApproval(approve.dataset.approve, true); return; }
      const reject = event.target.closest('[data-reject]');
      if (reject) { void decideApproval(reject.dataset.reject, false); return; }
      const modelToggle = event.target.closest('[data-model-toggle]');
      if (modelToggle) {
        const id = modelToggle.dataset.modelToggle;
        const ev = state.currentThread?.events.find((e) => e.id === id && e.type === 'model');
        if (!ev) return;
        const open = !isModelOpen(ev);
        state.modelOverrides[id] = open;
        // Toggle in place (instead of rebuilding the whole timeline) so opening
        // a card never jumps the scroll position or drops keyboard focus.
        const card = modelToggle.closest('.model-card');
        if (card) {
          card.classList.toggle('open', open);
          modelToggle.setAttribute('aria-expanded', open ? 'true' : 'false');
        }
        state.timelineKey = timelineRenderKey(state.currentThread);
        return;
      }
      const toggle = event.target.closest('[data-tool-toggle]');
      if (toggle) {
        const id = toggle.dataset.toolToggle;
        const ev = state.currentThread?.events.find((e) => e.id === id);
        if (!ev || ev.status === 'awaiting_approval') return;
        state.toolOverrides[id] = !isToolOpen(ev);
        renderTimeline();
      }
    });
    $('composer').addEventListener('submit', (event) => {
      event.preventDefault();
      void sendTask($('prompt').value, { fromComposer: true });
    });
    $('prompt').addEventListener('input', () => { autoResizePrompt(); syncComposer(); });
    $('prompt').addEventListener('keydown', (event) => {
      if (event.key === 'Enter' && !event.shiftKey && !event.isComposing) {
        event.preventDefault();
        if (!$('send-btn').disabled) $('composer').requestSubmit();
      }
    });
    $('cancel-btn').addEventListener('click', () => { void cancelTask(); });

    document.querySelectorAll('[data-close-dialog]').forEach((btn) => {
      btn.addEventListener('click', () => closeDialog(btn.closest('dialog')));
    });
    document.querySelectorAll('dialog.modal').forEach((dialog) => {
      dialog.addEventListener('click', (event) => {
        if (event.target !== dialog) return;
        const r = dialog.getBoundingClientRect();
        if (event.clientX < r.left || event.clientX > r.right || event.clientY < r.top || event.clientY > r.bottom) closeDialog(dialog);
      });
      dialog.addEventListener('close', () => {
        if (dialog.id === 'skills-dialog') state.skillsOpen = false;
      });
    });

    // Skills
    $('new-skill-btn').addEventListener('click', () => { startNewSkill(); $('skill-name').focus(); });
    $('skill-example-btn').addEventListener('click', fillSkillExample);
    $('skill-cancel-btn').addEventListener('click', () => {
      if (state.skillsFull.length > 0) selectSkillForEdit(state.skillsFull[0].id, { fill: true });
      else startNewSkill();
    });
    $('skill-form').addEventListener('submit', (event) => { void saveSkill(event); });
    $('skill-content').addEventListener('input', updateSkillCharCount);
    $('skill-import-btn').addEventListener('click', () => $('skill-file').click());
    $('skill-file').addEventListener('change', (event) => { void handleSkillFile(event.target.files?.[0]); });
    $('skills-list').addEventListener('click', (event) => {
      const del = event.target.closest('[data-skill-delete]');
      if (del) { event.stopPropagation(); void deleteSkill(del.dataset.skillDelete); return; }
      const item = event.target.closest('[data-skill-select]');
      if (item) selectSkillForEdit(item.dataset.skillSelect);
    });
    $('skills-list').addEventListener('keydown', (event) => {
      if ((event.key === 'Enter' || event.key === ' ') && event.target.matches('[data-skill-select]')) {
        event.preventDefault();
        selectSkillForEdit(event.target.dataset.skillSelect);
      }
    });

    // Settings
    $('settings-form').addEventListener('submit', (event) => { void saveSettings(event); });
    $('setting-temperature').addEventListener('input', () => {
      $('setting-temperature-out').textContent = Number($('setting-temperature').value).toFixed(2);
    });
    $('setting-model').addEventListener('change', updateSettingsModelHelp);
    $('setting-base-url').addEventListener('input', () => { updateSettingsModelHelp(); });
    $('refresh-models-btn').addEventListener('click', () => { void refreshModelsForSettings(); });
    $('default-workspace-btn').addEventListener('click', () => {
      if (state.boot?.app?.defaultWorkspace) $('setting-workspace').value = state.boot.app.defaultWorkspace;
    });

    window.addEventListener('keydown', (event) => {
      if ((event.ctrlKey || event.metaKey) && event.key.toLowerCase() === 'k') {
        event.preventDefault();
        for (const dialog of document.querySelectorAll('dialog.modal[open]')) closeDialog(dialog);
        enterDraft('review');
      }
      if (event.key === 'Escape' && $('app').classList.contains('sidebar-open')) closeSidebar();
    });
    document.addEventListener('visibilitychange', () => {
      if (!document.hidden && isBusy(state.currentThread)) schedulePoll(100);
    });
  }
})();
