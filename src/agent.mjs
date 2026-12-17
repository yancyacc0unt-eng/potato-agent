import { newId, nowIso, safeJson, truncate, oneLine, sleep } from './util.mjs';
import { parseModelOutput } from './protocol.mjs';
import {
  normalizeCall,
  callSignature,
  ProtocolCallError,
  ToolInputError,
  ToolBlockedError,
} from './tools.mjs';
import {
  buildAgentMessages,
  continuationReminder,
  buildFinalizerMessages,
  finalFallbackFromSteps,
  isSuspiciousFinal,
  titleFromTask,
  taskWantsMutation,
} from './prompts.mjs';
import { chatCompletion, LMStudioError } from './lmstudio.mjs';

export class AgentError extends Error {
  constructor(message, status = 409, code = 'agent_error') {
    super(message);
    this.name = 'AgentError';
    this.status = status;
    this.code = code;
  }
}

const BUSY_STATUSES = new Set(['running', 'waiting_approval']);

export class AgentService {
  constructor({ store, skills, tools, getSettings }) {
    this.store = store;
    this.skills = skills;
    this.tools = tools;
    this.getSettings = getSettings;
    this.active = new Map();
    this._recoverStaleRuns();
  }

  _recoverStaleRuns() {
    let changed = false;
    for (const thread of this.store.threads) {
      thread.activeRunId = null;
      thread.pendingStepId = null;
      if (BUSY_STATUSES.has(thread.status)) {
        for (const ev of thread.events) {
          if (ev.type === 'tool' && ['awaiting_approval', 'running'].includes(ev.status)) {
            ev.status = 'cancelled';
            ev.finishedAt = nowIso();
            ev.error = '应用退出，操作未执行';
            ev.result = { ok: false, summary: '应用退出，操作未执行', modelContent: JSON.stringify({ ok: false, error: '应用上次退出时任务被中断，该操作没有执行。' }) };
          }
        }
        thread.status = 'idle';
        thread.lastError = null;
        thread.events.push({
          id: newId('evt'),
          type: 'notice',
          turnId: null,
          level: 'warn',
          content: '应用上次退出时任务被中断；未完成的操作没有自动执行，等待确认的操作也已取消。',
          createdAt: nowIso(),
        });
        thread.updatedAt = nowIso();
        changed = true;
      }
    }
    if (changed) this.store.save();
  }

  isBusy(thread) {
    return this.active.has(thread.id) || BUSY_STATUSES.has(thread.status);
  }

  hasActiveRuns() {
    return this.active.size > 0;
  }

  toPublicThread(thread) {
    if (!thread) return null;
    const { knownFiles, ...rest } = thread;
    return rest;
  }

  getThreadOrThrow(threadId) {
    const thread = this.store.getThread(threadId);
    if (!thread) throw new AgentError('找不到这个任务，它可能已被删除。', 404, 'thread_not_found');
    return thread;
  }

  getPublicThread(threadId) {
    return this.toPublicThread(this.getThreadOrThrow(threadId));
  }

  threadSummary(thread) {
    let preview = '';
    for (let i = thread.events.length - 1; i >= 0; i--) {
      const ev = thread.events[i];
      if (ev.type === 'user' || ev.type === 'assistant') { preview = oneLine(ev.content, 72); break; }
    }
    return {
      id: thread.id,
      title: thread.title,
      mode: thread.mode,
      status: thread.status,
      createdAt: thread.createdAt,
      updatedAt: thread.updatedAt,
      preview,
      pendingStepId: thread.pendingStepId ?? null,
    };
  }

  listSummaries() {
    return this.store.threads
      .slice()
      .sort((a, b) => String(b.updatedAt).localeCompare(String(a.updatedAt)))
      .map((t) => this.threadSummary(t));
  }

  clearKnownFiles() {
    for (const thread of this.store.threads) thread.knownFiles = {};
  }

  _turnSteps(thread, turnId) {
    return thread.events.filter((e) => e.type === 'tool' && e.turnId === turnId);
  }

  _addNotice(thread, run, level, content) {
    thread.events.push({
      id: newId('evt'),
      type: 'notice',
      turnId: run?.turnId ?? null,
      level,
      content,
      createdAt: nowIso(),
    });
  }

  _addStep(thread, run, call, status, extra = {}) {
    const step = {
      id: newId('step'),
      type: 'tool',
      turnId: run.turnId,
      name: call.name,
      args: call.args,
      status,
      requiresApproval: !!extra.requiresApproval,
      summary: extra.summary ?? '',
      preview: extra.preview ?? null,
      result: null,
      error: extra.error ?? null,
      createdAt: nowIso(),
      startedAt: null,
      finishedAt: null,
    };
    thread.events.push(step);
    thread.updatedAt = nowIso();
    return step;
  }

  _completeRun(thread, run, finalText) {
    if (run.cancelled) return;
    thread.events.push({
      id: newId('evt'),
      type: 'assistant',
      turnId: run.turnId,
      content: String(finalText ?? '').trim() || '（模型没有返回内容）',
      createdAt: nowIso(),
    });
    thread.status = 'idle';
    thread.lastError = null;
    thread.updatedAt = nowIso();
    run.finalized = true;
    this.store.save();
  }

  _failRun(thread, run, error) {
    if (run.cancelled) return;
    let message;
    if (error instanceof LMStudioError) message = error.message;
    else if (error?.name === 'TimeoutError') message = '操作超时。';
    else message = `运行中断：${error?.message || String(error)}`;
    this._addNotice(thread, run, 'error', message);
    thread.status = 'error';
    thread.lastError = message;
    thread.updatedAt = nowIso();
    run.error = message;
    run.finalized = true;
    this.store.save();
  }

  _finishCancelled(thread, run) {
    if (run.finalized) return;
    for (const ev of thread.events) {
      if (ev.type === 'tool' && ev.turnId === run.turnId && ['awaiting_approval', 'running'].includes(ev.status)) {
        ev.status = 'cancelled';
        ev.finishedAt = nowIso();
        ev.error = '任务已停止';
        if (!ev.result) ev.result = { ok: false, summary: '任务已停止，操作未完成', modelContent: JSON.stringify({ ok: false, error: '任务已取消。' }) };
      }
    }
    this._addNotice(thread, run, 'warn', '任务已停止。' + (run.cancelled ? ' 正在运行的命令已终止，待确认的操作没有执行。' : ''));
    thread.status = 'idle';
    thread.lastError = null;
    thread.updatedAt = nowIso();
    run.finalized = true;
    this.store.save();
  }

  async sendMessage(threadId, content) {
    const thread = this.getThreadOrThrow(threadId);
    if (this.isBusy(thread)) throw new AgentError('当前任务还在运行或等待确认。请先确认/拒绝，或点击“停止”后再发送。', 409, 'thread_busy');
    const text = String(content ?? '').trim();
    if (!text) throw new AgentError('请输入任务内容。', 400, 'empty_message');
    if (text.length > 8000) throw new AgentError('任务内容过长（最多 8,000 个字符）。请分几次发送。', 400, 'message_too_long');

    const settings = this.getSettings();
    if (!settings.workspace) throw new AgentError('还没有设置工作区目录。请先在设置中填写一个存在的文件夹。', 400, 'no_workspace');

    const turnId = newId('turn');
    const firstUser = !thread.events.some((e) => e.type === 'user');
    thread.events.push({
      id: newId('evt'),
      type: 'user',
      turnId,
      content: text,
      createdAt: nowIso(),
    });
    if (firstUser) thread.title = titleFromTask(text);
    thread.status = 'running';
    thread.lastError = null;
    thread.pendingStepId = null;
    thread.updatedAt = nowIso();
    const run = {
      id: newId('run'),
      threadId,
      turnId,
      abort: new AbortController(),
      cancelled: false,
      pendingStepId: null,
      approvalResolvers: new Map(),
      finalized: false,
      error: null,
      createdAt: nowIso(),
    };
    thread.activeRunId = run.id;
    this.active.set(threadId, run);
    this.store.save();

    this._runTurn(thread, run).catch((error) => {
      try {
        if (run.cancelled) this._finishCancelled(thread, run);
        else this._failRun(thread, run, error);
      } catch {}
    }).finally(() => {
      this._cleanupRun(thread, run);
    }).catch(() => {});
    return this.toPublicThread(thread);
  }

  _cleanupRun(thread, run) {
    if (run.cancelled) this._finishCancelled(thread, run);
    for (const ev of thread.events) {
      if (ev.type === 'tool' && ev.turnId === run.turnId && ['awaiting_approval', 'running'].includes(ev.status)) {
        ev.status = 'cancelled';
        ev.finishedAt = nowIso();
        ev.error = ev.error || '任务已停止';
        if (!ev.result) ev.result = { ok: false, summary: '任务已停止，操作未完成', modelContent: JSON.stringify({ ok: false, error: '任务已取消。' }) };
      }
    }
    if (this.active.get(thread.id) === run) this.active.delete(thread.id);
    thread.activeRunId = null;
    thread.pendingStepId = null;
    run.pendingStepId = null;
    for (const resolver of run.approvalResolvers.values()) {
      try { resolver(false); } catch {}
    }
    run.approvalResolvers.clear();
    if (BUSY_STATUSES.has(thread.status)) thread.status = run.error ? 'error' : 'idle';
    thread.updatedAt = nowIso();
    this.store.save();
  }

  _waitForApproval(run, stepId) {
    return new Promise((resolve) => {
      run.approvalResolvers.set(stepId, resolve);
    });
  }

  _assertRunActive(run) {
    if (run.cancelled || run.abort.signal.aborted) throw new AgentError('任务已停止。', 409, 'cancelled');
  }

  _usage(result) {
    return {
      promptTokens: result.usage?.promptTokens ?? 0,
      completionTokens: result.usage?.completionTokens ?? 0,
      totalTokens: result.usage?.totalTokens ?? 0,
    };
  }

  async _chat(thread, run, messages, { maxTokens, temperature } = {}) {
    const settings = this.getSettings();
    const result = await chatCompletion({
      baseUrl: settings.baseUrl,
      model: settings.model,
      messages,
      temperature: temperature ?? settings.temperature,
      maxTokens: maxTokens ?? settings.maxOutputTokens,
      signal: run.abort.signal,
    });
    thread.usage.calls += 1;
    thread.usage.promptTokens += result.usage.promptTokens;
    thread.usage.completionTokens += result.usage.completionTokens;
    thread.updatedAt = nowIso();
    this.store.save();
    return result;
  }

  async _generateFinal(thread, run, task, steps) {
    const settings = this.getSettings();
    let lastError = null;
    for (let attempt = 0; attempt < 2; attempt++) {
      if (run.cancelled) return null;
      const messages = buildFinalizerMessages({ task, steps, compact: attempt > 0 });
      try {
        const result = await this._chat(thread, run, messages, {
          maxTokens: Math.min(Math.max(settings.maxOutputTokens, 160), 500),
          temperature: 0.05,
        });
        const parsed = parseModelOutput(result.text);
        let candidate = parsed.text.trim();
        if (parsed.calls.length === 0 && !parsed.malformed && candidate && !isSuspiciousFinal(candidate)) {
          candidate = candidate.replace(/^(?:最终答复|答复)\s*[:：]\s*/u, '').trim() || candidate;
          return truncate(candidate, 6000);
        }
        lastError = new Error('模型没有给出可用的最终答复');
      } catch (error) {
        if (run.cancelled || error?.name === 'AbortError') return null;
        lastError = error;
        if (error instanceof LMStudioError && error.code === 'context_length') continue;
        break;
      }
    }
    return finalFallbackFromSteps({ task, steps });
  }

  async _finishWithFinal(thread, run, error) {
    if (run.cancelled) return;
    const userEvent = [...thread.events].reverse().find((e) => e.type === 'user' && e.turnId === run.turnId);
    const steps = this._turnSteps(thread, run.turnId);
    const finalText = await this._generateFinal(thread, run, userEvent?.content || '', steps);
    if (run.cancelled || finalText === null) return;
    if (error) this._addNotice(thread, run, 'warn', error);
    this._completeRun(thread, run, finalText);
  }

  _reminderAfterStep(step, wantsMutation = true) {
    let extra = '';
    if (step.status === 'blocked') extra = `上一步被安全策略拦截，没有执行：${step.result?.summary || step.error || ''}。不要尝试绕过安全策略。`;
    else if (step.status === 'error') extra = `上一步没有成功，工具返回了错误：${truncate(step.result?.summary || step.error || '', 300)}。请读懂错误后修正，不要原样重试。`;
    else if (step.status === 'denied') extra = '用户拒绝了这个操作，它没有执行。不要重复它，请说明未执行或提出替代方案。';
    return continuationReminder({
      extra,
      includeEditHint: wantsMutation && (step.name === 'Read' || step.name === 'Edit'),
      readOnly: !wantsMutation,
      lastStep: step,
    });
  }

  async _runTurn(thread, run) {
    const userEvent = [...thread.events].reverse().find((e) => e.type === 'user' && e.turnId === run.turnId);
    if (!userEvent) throw new Error('内部错误：找不到本轮用户消息。');
    const wantsMutation = taskWantsMutation(userEvent.content);
    let stepsUsed = 0;
    let reminder = null;
    let formatRetries = 0;
    let duplicateRetries = 0;
    let compactUsed = false;

    while (true) {
      if (run.cancelled) return;
      const settings = this.getSettings();
      if (stepsUsed >= settings.maxSteps) {
        this._addNotice(thread, run, 'warn', `已达到单轮最多 ${settings.maxSteps} 个工具步骤，任务在这里暂停。可以发送“继续”接着做。`);
        await this._finishWithFinal(thread, run, null);
        return;
      }

      const skills = this.skills.list();
      let messages = buildAgentMessages({ thread, workspace: settings.workspace, mode: thread.mode, skills, reminder, compact: compactUsed });
      let result;
      try {
        result = await this._chat(thread, run, messages);
      } catch (error) {
        if (run.cancelled) return;
        if (error instanceof LMStudioError && error.code === 'context_length' && !compactUsed) {
          compactUsed = true;
          messages = buildAgentMessages({ thread, workspace: settings.workspace, mode: thread.mode, skills, reminder, compact: true });
          try {
            result = await this._chat(thread, run, messages);
          } catch (retryError) {
            if (run.cancelled) return;
            throw retryError;
          }
        } else {
          throw error;
        }
      }
      if (run.cancelled) return;
      compactUsed = false;

      const parsed = parseModelOutput(result.text);
      // Parse and normalize all calls, deduplicating identical repeated blocks from the small model.
      const normalized = [];
      const seenSignatures = new Set();
      let normalizeError = null;
      for (const rawCall of parsed.calls) {
        try {
          const c = normalizeCall(rawCall.name, rawCall.rawArguments);
          const sig = callSignature(c.name, c.args);
          if (!seenSignatures.has(sig)) {
            seenSignatures.add(sig);
            normalized.push(c);
          }
        } catch (error) {
          if (error instanceof ProtocolCallError) { normalizeError = error.message; break; }
          throw error;
        }
      }

      if (parsed.calls.length === 0) {
        if (parsed.malformed) {
          formatRetries += 1;
          if (formatRetries <= 3) {
            reminder = continuationReminder({
              extra: `上一条回复的工具调用格式无效，系统没有执行：${truncate(parsed.errors.join('；'), 260)}。请只输出一个合法的 <tool_call>{"name":"工具名","arguments":{...}}</tool_call>，或直接给最终答复。`,
              readOnly: !wantsMutation,
            });
            continue;
          }
          await this._finishWithFinal(thread, run, '模型连续返回了无法解析的工具格式。');
          return;
        }
        const candidate = parsed.text.trim();
        if (!candidate) {
          formatRetries += 1;
          if (formatRetries <= 3) {
            reminder = continuationReminder({ extra: '你刚才没有输出任何内容。请根据任务继续：只输出一个下一步的 <tool_call>，或直接给出中文最终答复。', readOnly: !wantsMutation });
            continue;
          }
          await this._finishWithFinal(thread, run, '模型没有返回可解析的文本。');
          return;
        }
        if (isSuspiciousFinal(candidate)) {
          const finalText = await this._generateFinal(thread, run, userEvent.content, this._turnSteps(thread, run.turnId));
          if (run.cancelled || finalText === null) return;
          this._completeRun(thread, run, finalText);
          return;
        }
        this._completeRun(thread, run, candidate);
        return;
      }

      if (normalizeError) {
        formatRetries += 1;
        if (formatRetries <= 3) {
          reminder = continuationReminder({ extra: `上一条工具调用没有执行：${normalizeError}\n请只使用可用的工具名和正确的 JSON 参数，一次只调用一个工具。`, readOnly: !wantsMutation });
          continue;
        }
        await this._finishWithFinal(thread, run, '模型多次调用不存在的工具。');
        return;
      }
      formatRetries = 0;
      const call = normalized[0];
      const multiCallNote = normalized.length > 1 ? '你刚才一次输出了多个不同的工具调用，系统只处理了第一个。一次只能调用一个工具。' : '';
      const steps = this._turnSteps(thread, run.turnId);
      const sig = callSignature(call.name, call.args);
      const prior = [...steps].reverse().find((s) =>
        callSignature(s.name, s.args) === sig && ['success', 'running', 'awaiting_approval', 'denied', 'blocked'].includes(s.status),
      );

      if (prior) {
        duplicateRetries += 1;
        if (parsed.text.trim()) {
          await this._finishWithFinal(thread, run, null);
          return;
        }
        if (duplicateRetries <= 3) {
          const stateText = prior.status === 'success' ? '已经成功'
            : prior.status === 'denied' ? '已被用户拒绝'
              : prior.status === 'blocked' ? '已被安全策略拦截' : '正在等待确认';
          this._addNotice(thread, run, 'info', `已拦下重复调用 ${call.name}（未重复执行）`);
          reminder = continuationReminder({
            extra: `${multiCallNote}${multiCallNote ? '\n' : ''}系统没有执行你刚才的重复调用：${call.name} ${oneLine(safeJson(call.args, 0), 120)} ${stateText}。不要重复该操作。`,
            includeEditHint: wantsMutation && (call.name === 'Read' || call.name === 'Edit'),
            readOnly: !wantsMutation,
          });
          this.store.save();
          continue;
        }
        await this._finishWithFinal(thread, run, '模型反复尝试重复已完成的步骤，已停止继续调用工具。');
        return;
      }

      const failedSame = steps.filter((s) => s.status === 'error' && callSignature(s.name, s.args) === sig);
      if (failedSame.length >= 2) {
        this._addNotice(thread, run, 'warn', `模型重复提交了同一个失败的 ${call.name} 调用，已停止继续尝试。`);
        await this._finishWithFinal(thread, run, null);
        return;
      }

      let prepared;
      try {
        prepared = await this.tools.prepare(call.name, call.args, { mode: thread.mode, thread });
      } catch (error) {
        if (error instanceof ToolInputError || error instanceof ToolBlockedError) {
          const blocked = error instanceof ToolBlockedError;
          const step = this._addStep(thread, run, call, blocked ? 'blocked' : 'error', {
            requiresApproval: false,
            summary: oneLine(error.message, 110),
            error: error.message,
          });
          step.finishedAt = nowIso();
          step.result = {
            ok: false,
            summary: error.message,
            modelContent: JSON.stringify({ ok: false, blocked: blocked || undefined, error: error.message }),
          };
          stepsUsed += 1;
          duplicateRetries = 0;
          formatRetries = 0;
          this.store.save();
          reminder = this._reminderAfterStep(step, wantsMutation);
          continue;
        }
        throw error;
      }
      if (run.cancelled) return;

      const canonicalCall = { name: prepared.name, args: prepared.args };
      const step = this._addStep(thread, run, canonicalCall, prepared.requiresApproval ? 'awaiting_approval' : 'running', {
        requiresApproval: prepared.requiresApproval,
        summary: prepared.summary,
        preview: prepared.preview,
      });
      this.store.save();

      if (prepared.requiresApproval) {
        thread.status = 'waiting_approval';
        thread.pendingStepId = step.id;
        run.pendingStepId = step.id;
        thread.updatedAt = nowIso();
        this.store.save();
        const approved = await this._waitForApproval(run, step.id);
        run.approvalResolvers.delete(step.id);
        if (run.cancelled) return;
        thread.pendingStepId = null;
        run.pendingStepId = null;
        thread.status = 'running';
        if (!approved) {
          step.status = 'denied';
          step.finishedAt = nowIso();
          step.result = {
            ok: false,
            summary: '用户拒绝了此操作，未执行',
            modelContent: JSON.stringify({ ok: false, denied: true, error: '用户拒绝了这个操作，它没有执行。不要重复这个操作；请尊重用户决定，说明未执行或提出替代方案。' }),
          };
          stepsUsed += 1;
          duplicateRetries = 0;
          this.store.save();
          reminder = this._reminderAfterStep(step, wantsMutation);
          continue;
        }
      }

      step.status = 'running';
      step.startedAt = nowIso();
      this.store.save();
      let exec;
      try {
        exec = await this.tools.execute(prepared, {
          mode: thread.mode,
          thread,
          workspace: settings.workspace,
          signal: run.abort.signal,
        });
      } catch (error) {
        if (run.cancelled || error?.name === 'AbortError') return;
        exec = {
          ok: false,
          summary: `${step.name} 执行出错：${error.message}`,
          modelContent: JSON.stringify({ ok: false, error: `工具执行时出错：${error.message}` }),
        };
      }
      if (run.cancelled) return;
      step.finishedAt = nowIso();
      step.result = {
        ok: !!exec.ok,
        summary: exec.summary || (exec.ok ? '已完成' : '执行失败'),
        modelContent: exec.modelContent ?? JSON.stringify({ ok: !!exec.ok }),
      };
      if (exec.blocked) step.status = 'blocked';
      else step.status = exec.ok ? 'success' : 'error';
      step.error = exec.ok ? null : (exec.summary || '执行失败');
      stepsUsed += 1;
      duplicateRetries = 0;
      formatRetries = 0;
      this.store.save();

      reminder = continuationReminder({
        extra: exec.ok ? '' : (exec.blocked
          ? `这一步被安全策略拦截，没有执行：${truncate(exec.summary || '', 300)}。不要尝试绕过它。`
          : `上一步没有成功（${truncate(exec.summary || '', 300)}）。请读懂错误后修正，不要原样重试。`),
        includeEditHint: wantsMutation && (step.name === 'Read' || step.name === 'Edit'),
        readOnly: !wantsMutation,
        lastStep: step,
      });
    }
  }

  decideApproval(threadId, stepId, approved, reason = '') {
    const thread = this.getThreadOrThrow(threadId);
    const run = this.active.get(threadId);
    if (!run || !run.pendingStepId || run.pendingStepId !== stepId) {
      throw new AgentError('这个操作已经不在等待确认，可能已被处理或取消。', 409, 'no_pending_approval');
    }
    const resolver = run.approvalResolvers.get(stepId);
    if (!resolver) throw new AgentError('这个操作已经不在等待确认。', 409, 'no_pending_approval');
    const step = thread.events.find((e) => e.type === 'tool' && e.id === stepId);
    if (!step || step.status !== 'awaiting_approval') throw new AgentError('这个操作已经不在等待确认。', 409, 'no_pending_approval');
    if (!approved) {
      step.decisionReason = truncate(String(reason ?? '').trim(), 300);
    }
    // Reflect the decision immediately in the HTTP response. The running turn will
    // re-check `run.cancelled` after it resumes and has the final say on execution.
    thread.pendingStepId = null;
    run.pendingStepId = null;
    thread.status = 'running';
    if (approved) {
      step.status = 'running';
      step.startedAt = nowIso();
    } else {
      step.status = 'denied';
      step.finishedAt = nowIso();
      step.result = {
        ok: false,
        summary: '用户拒绝了此操作，未执行',
        modelContent: JSON.stringify({ ok: false, denied: true, error: '用户拒绝了这个操作，它没有执行。不要重复这个操作；请尊重用户决定，说明未执行或提出替代方案。' }),
      };
    }
    thread.updatedAt = nowIso();
    run.approvalResolvers.delete(stepId);
    resolver(!!approved);
    return this.toPublicThread(thread);
  }

  cancel(threadId) {
    const thread = this.getThreadOrThrow(threadId);
    const run = this.active.get(threadId);
    if (!run) return this.toPublicThread(thread);
    run.cancelled = true;
    try { run.abort.abort(); } catch {}
    for (const resolver of run.approvalResolvers.values()) {
      try { resolver(false); } catch {}
    }
    return this.toPublicThread(thread);
  }

  async waitForIdle(threadId, { timeoutMs = 300000, pollMs = 80 } = {}) {
    const started = Date.now();
    while (Date.now() - started < timeoutMs) {
      const thread = this.store.getThread(threadId);
      if (!thread) throw new Error('thread not found');
      if (!this.isBusy(thread)) return this.toPublicThread(thread);
      await sleep(pollMs);
    }
    throw new Error('等待任务空闲超时');
  }

  async shutdown() {
    for (const [id, run] of this.active) {
      run.cancelled = true;
      try { run.abort.abort(); } catch {}
      for (const resolver of run.approvalResolvers.values()) {
        try { resolver(false); } catch {}
      }
    }
  }
}
