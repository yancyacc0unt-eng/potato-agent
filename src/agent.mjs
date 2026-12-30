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
  taskRequestsReplaceAll,
  looksLikeClaimedAction,
  inferSkillNameFromTask,
  buildLoadedSkillMessages,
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

  async _chat(thread, run, messages, { maxTokens, temperature, purpose = 'agent' } = {}) {
    const settings = this.getSettings();
    const startedAt = Date.now();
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
    // Keep every model response (including intermediate thinking and raw
    // tool-call markup) in the thread so the user can inspect all output.
    thread.events.push({
      id: newId('evt'),
      type: 'model',
      turnId: run.turnId,
      purpose,
      content: String(result.text ?? ''),
      reasoning: String(result.reasoning ?? ''),
      finishReason: result.finishReason ?? null,
      usage: this._usage(result),
      durationMs: Math.max(0, Date.now() - startedAt),
      createdAt: nowIso(),
    });
    thread.updatedAt = nowIso();
    this.store.save();
    return result;
  }

  async _generateFinal(thread, run, task, steps) {
    const settings = this.getSettings();
    // If nothing succeeded, a deterministic explanation is safer than letting the
    // small model invent a "final answer" while looking at error records.
    if (!steps.some((s) => s.status === 'success')) return finalFallbackFromSteps({ task, steps });
    let lastError = null;
    for (let attempt = 0; attempt < 2; attempt++) {
      if (run.cancelled) return null;
      const messages = buildFinalizerMessages({ task, steps, compact: attempt > 0 });
      try {
        const result = await this._chat(thread, run, messages, {
          maxTokens: Math.min(Math.max(settings.maxOutputTokens, 160), 500),
          temperature: 0.05,
          purpose: 'final',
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

  _nextStepGuidance(step, wantsMutation = true) {
    if (step.status === 'success') {
      if (step.name === 'Read' && !wantsMutation) {
        return {
          reminder: null,
          lastToolHint: 'Read 已成功，结果就是上面给出的真实文件内容。请直接用中文回答用户的问题，不要再调用 Read 或任何其他工具。',
        };
      }
      if (step.name === 'PowerShell' && !wantsMutation) {
        return {
          reminder: 'The PowerShell tool succeeded. Its real output is above. Answer the user concisely in Chinese. Do not call any tools.',
          lastToolHint: null,
        };
      }
      if (step.name === 'ListFiles' && !wantsMutation) {
        return {
          reminder: 'The ListFiles tool succeeded. Its real output is above. Answer the user concisely in Chinese. Do not call any tools.',
          lastToolHint: null,
        };
      }
      if (step.name === 'Read' && wantsMutation) {
        return {
          reminder: null,
          lastToolHint: 'Read 已成功，文件还没有被修改。请调用 Edit 或 Write 继续完成修改；不要再次调用 Read。',
        };
      }
      if (['Write', 'Edit', 'Delete'].includes(step.name)) {
        return { reminder: '修改已成功保存。请直接告诉用户修改结果，不要再调用工具。', lastToolHint: null };
      }
      if (step.name === 'LoadSkill') {
        return { reminder: 'Skill 已成功加载，完整说明就在上面的工具结果里。请按它的说明继续完成用户任务，不要重复加载同一个 Skill。', lastToolHint: null };
      }
      return { reminder: '工具已成功执行。请继续完成用户任务；如果已经完成，直接用中文简短回答，不要再调用工具。', lastToolHint: null };
    }
    if (step.status === 'denied') {
      return { reminder: `用户拒绝了上一步 ${step.name}，它没有执行。不要重复这个操作；请简短告诉用户这一步没有执行，或提出替代方案。`, lastToolHint: null };
    }
    if (step.status === 'blocked') {
      return { reminder: '上一步被安全策略拦截，没有执行。不要尝试绕过安全策略；请向用户说明，或换一种允许的做法。', lastToolHint: null };
    }
    if (step.status === 'error') {
      const errorSummary = truncate(step.result?.summary || step.error || '工具返回了错误', 220);
      const editHint = step.name === 'Edit'
        ? ' 如果是 old_string 找不到或出现多次：请重新 Read 文件，再复制要改的文字，或提供更长的唯一片段；全部替换时设 replace_all=true。'
        : '';
      return { reminder: `上一步 ${step.name} 没有成功：${errorSummary}。请读懂错误后修正，不要原样重复同一次调用。${editHint}`, lastToolHint: null };
    }
    return { reminder: null, lastToolHint: null };
  }

  async _runTurn(thread, run) {
    const userEvent = [...thread.events].reverse().find((e) => e.type === 'user' && e.turnId === run.turnId);
    if (!userEvent) throw new Error('内部错误：找不到本轮用户消息。');
    const wantsMutation = taskWantsMutation(userEvent.content);
    let stepsUsed = 0;
    let reminder = null;
    let lastToolHint = null;
    let formatRetries = 0;
    let duplicateRetries = 0;
    let compactUsed = false;
    let prematureClaimRetries = 0;
    const autoReadTried = new Set();

    while (true) {
      if (run.cancelled) return;
      const settings = this.getSettings();
      if (stepsUsed >= settings.maxSteps) {
        this._addNotice(thread, run, 'warn', `已达到单轮最多 ${settings.maxSteps} 个工具步骤，任务在这里暂停。可以发送“继续”接着做。`);
        await this._finishWithFinal(thread, run, null);
        return;
      }

      const skills = this.skills.list();
      let messages = buildAgentMessages({ thread, workspace: settings.workspace, mode: thread.mode, skills, reminder, lastToolHint, compact: compactUsed });
      let result;
      try {
        result = await this._chat(thread, run, messages, { purpose: 'agent' });
      } catch (error) {
        if (run.cancelled) return;
        if (error instanceof LMStudioError && error.code === 'context_length' && !compactUsed) {
          compactUsed = true;
          messages = buildAgentMessages({ thread, workspace: settings.workspace, mode: thread.mode, skills, reminder, lastToolHint, compact: true });
          try {
            result = await this._chat(thread, run, messages, { purpose: 'agent' });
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
            reminder = '上一条工具调用格式无效，系统没有执行。请只输出一个合法的单行调用 <tool_call>{"name":"工具名","arguments":{...}}</tool_call>，或直接给出最终答复。';
            lastToolHint = null;
            continue;
          }
          await this._finishWithFinal(thread, run, '模型连续返回了无法解析的工具格式。');
          return;
        }
        const candidate = parsed.text.trim();
        if (!candidate) {
          formatRetries += 1;
          if (formatRetries <= 3) {
            reminder = '请给出中文最终答复，或输出一个下一步的 <tool_call>。';
            lastToolHint = null;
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
        if (this._turnSteps(thread, run.turnId).length === 0 && looksLikeClaimedAction(candidate)) {
          prematureClaimRetries += 1;
          if (prematureClaimRetries <= 2) {
            reminder = '你还没有调用任何工具，不能声称已经执行、读取或完成了操作；用普通文字写 LoadSkill=... 或 Read(...) 不算调用工具。请只输出一个真正的 <tool_call>{"name":"工具名","arguments":{...}}</tool_call>，例如加载 Skill 用 <tool_call>{"name":"LoadSkill","arguments":{"name":"技能名"}}</tool_call>。不要编造执行结果。';
            lastToolHint = null;
            continue;
          }
          this._addNotice(thread, run, 'warn', '模型没有调用工具，却声称已经执行了操作；系统没有采信或执行任何内容。');
          await this._finishWithFinal(thread, run, null);
          return;
        }
        this._completeRun(thread, run, candidate);
        return;
      }

      if (normalizeError) {
        formatRetries += 1;
        if (formatRetries <= 3) {
          reminder = `上一条调用没有执行：${normalizeError} 请只使用可用的工具名，并给出正确的 JSON 参数。`;
          lastToolHint = null;
          continue;
        }
        await this._finishWithFinal(thread, run, '模型多次调用不存在的工具。');
        return;
      }
      formatRetries = 0;
      let call = normalized[0];
      if (call.name === 'LoadSkill' && (typeof call.args.name !== 'string' || !call.args.name.trim())) {
        const inferredSkill = inferSkillNameFromTask(userEvent.content, this.skills.list());
        if (inferredSkill) {
          call = { name: 'LoadSkill', args: { ...call.args, name: inferredSkill } };
          this._addNotice(thread, run, 'info', `已根据任务自动补全 Skill 名称：${inferredSkill}。`);
          this.store.save();
        }
      }
      const multiCallNote = normalized.length > 1 ? '你刚才一次输出了多个不同的工具调用，系统只处理了第一个。一次只能调用一个工具。' : '';
      const steps = this._turnSteps(thread, run.turnId);
      let sig = callSignature(call.name, call.args);
      const prior = [...steps].reverse().find((s) =>
        callSignature(s.name, s.args) === sig && ['success', 'running', 'awaiting_approval', 'denied', 'blocked'].includes(s.status),
      );

      if (prior) {
        if (parsed.text.trim() && !(prior.name === 'Read' && prior.status === 'success' && !wantsMutation)) {
          await this._finishWithFinal(thread, run, null);
          return;
        }
        const priorMutation = ['Write', 'Edit', 'Delete', 'PowerShell'].includes(prior.name);
        // Repeating a successful mutation is dangerous; never run it twice. A repeated
        // read after the task has clearly moved on also means the small model is stuck.
        if ((prior.status === 'success' && priorMutation) || duplicateRetries >= 1) {
          await this._finishWithFinal(thread, run, prior.status === 'success'
            ? '模型重复了已成功的步骤，系统已停止继续调用工具。'
            : '模型重复了不可执行的步骤，系统已停止继续调用工具。');
          return;
        }
        duplicateRetries += 1;
        if (prior.status === 'success' && prior.name === 'Read' && !wantsMutation) {
          // The cleanest continuation for a finished read-only lookup is a short instruction
          // carried by the tool message itself. We do not add another user message here.
          reminder = null;
          lastToolHint = 'Read 已成功，结果就是上面给出的真实文件内容。请直接用中文回答用户的问题，不要再调用 Read 或任何其他工具。';
        } else if (prior.status === 'success' && prior.name === 'Read' && wantsMutation) {
          reminder = '你刚才重复了已经成功的 Read，系统没有执行它。文件还没有被修改；请调用 Edit 或 Write 完成用户任务，不要再调用 Read。';
          lastToolHint = null;
        } else if (prior.status === 'denied') {
          reminder = `用户已经拒绝了 ${prior.name}，不要再次请求它。请简短说明这一步没有执行，或提出替代方案。`;
          lastToolHint = null;
        } else if (prior.status === 'blocked') {
          reminder = `${prior.name} 已经被安全策略拦截，不要再次尝试相同操作。请换一种允许的做法，或向用户说明。`;
          lastToolHint = null;
        } else {
          reminder = `你刚才重复了已经成功的 ${prior.name}，系统没有执行它。不要重复这个操作；如果任务已完成就直接回答，否则调用下一步需要的其他工具。`;
          lastToolHint = null;
        }
        this.store.save();
        continue;
      }

      const failedSame = steps.filter((s) => s.status === 'error' && callSignature(s.name, s.args) === sig);
      if (failedSame.length >= 2) {
        this._addNotice(thread, run, 'warn', `模型重复提交了同一个失败的 ${call.name} 调用，已停止继续尝试。`);
        await this._finishWithFinal(thread, run, null);
        return;
      }

      let prepared = null;
      let prepError = null;
      try {
        prepared = await this.tools.prepare(call.name, call.args, { mode: thread.mode, thread });
      } catch (error) {
        prepError = error;
      }

      if (!prepared
        && prepError instanceof ToolInputError
        && ['Edit', 'Delete', 'Write'].includes(call.name)
        && /请先调用 Read|请重新调用 Read/.test(prepError.message)) {
        const autoKey = `${call.name}:${String(call.args.file_path ?? '').toLowerCase()}`;
        if (!autoReadTried.has(autoKey)) {
          autoReadTried.add(autoKey);
          const autoStep = await this._autoReadForModify(thread, run, call.args.file_path);
          if (run.cancelled) return;
          if (autoStep) {
            stepsUsed += 1;
            duplicateRetries = 0;
            formatRetries = 0;
            this.store.save();
            if (autoStep.status === 'success') {
              // Re-validate and continue the *same* requested mutation now that the harness
              // has supplied the real file contents. This avoids asking a 2B model to
              // reproduce the call after seeing the Read result, where it often gets stuck.
              try {
                prepared = await this.tools.prepare(call.name, call.args, { mode: thread.mode, thread });
                prepError = null;
              } catch (retryError) {
                prepError = retryError;
              }
            } else {
              ({ reminder, lastToolHint } = this._nextStepGuidance(autoStep, wantsMutation));
              continue;
            }
          }
        }
      }
      if (run.cancelled) return;

      // Small models often forget replace_all=true even when the user explicitly says
      // "都/全部". Only when the file really has multiple matches and the task mentions
      // both the old and new text (plus an all-quantifier) do we fix the flag for them.
      if (!prepared
        && prepError instanceof ToolInputError
        && call.name === 'Edit'
        && call.args.replace_all !== true
        && /出现了 \d+ 次[\s\S]*replace_all/.test(prepError.message)
        && taskRequestsReplaceAll(userEvent.content, call.args.old_string, call.args.new_string)) {
        call = { name: 'Edit', args: { ...call.args, replace_all: true } };
        sig = callSignature(call.name, call.args);
        try {
          prepared = await this.tools.prepare(call.name, call.args, { mode: thread.mode, thread });
          prepError = null;
          this._addNotice(thread, run, 'info', '任务要求替换全部匹配项，已将 Edit 的 replace_all 自动设为 true。');
        } catch (retryError) {
          prepError = retryError;
        }
      }
      if (run.cancelled) return;

      if (!prepared) {
        if (prepError instanceof ToolInputError || prepError instanceof ToolBlockedError) {
          const blocked = prepError instanceof ToolBlockedError;
          const step = this._addStep(thread, run, call, blocked ? 'blocked' : 'error', {
            requiresApproval: false,
            summary: oneLine(prepError.message, 110),
            error: prepError.message,
          });
          step.finishedAt = nowIso();
          step.result = {
            ok: false,
            summary: prepError.message,
            modelContent: JSON.stringify({ ok: false, blocked: blocked || undefined, error: prepError.message }),
          };
          stepsUsed += 1;
          duplicateRetries = 0;
          formatRetries = 0;
          this.store.save();
          ({ reminder, lastToolHint } = this._nextStepGuidance(step, wantsMutation));
          continue;
        }
        throw prepError;
      }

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
          ({ reminder, lastToolHint } = this._nextStepGuidance(step, wantsMutation));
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
      autoReadTried.clear();
      this.store.save();

      if (exec.ok && ['Write', 'Edit', 'Delete'].includes(step.name)) {
        await this._finishAfterMutation(thread, run, userEvent, this._turnSteps(thread, run.turnId));
        return;
      }
      if (exec.ok && step.name === 'LoadSkill' && !wantsMutation) {
        const allSteps = this._turnSteps(thread, run.turnId);
        const skill = this.skills.get(prepared.args.name);
        if (skill) {
          await this._finishWithLoadedSkill(thread, run, userEvent, allSteps, skill);
          return;
        }
      }

      ({ reminder, lastToolHint } = this._nextStepGuidance(step, wantsMutation));
    }
  }

  async _finishWithLoadedSkill(thread, run, userEvent, steps, skill) {
    const settings = this.getSettings();
    let finalText = null;
    try {
      // Start from a clean user turn with the loaded Skill in the system prompt. This 2B
      // model tends to keep calling LoadSkill when shown the raw tool-role transcript.
      const messages = buildLoadedSkillMessages({
        workspace: settings.workspace,
        mode: thread.mode,
        skills: this.skills.list(),
        task: userEvent.content,
        steps,
        skill,
      });
      const result = await this._chat(thread, run, messages, {
        temperature: Math.min(Number(settings.temperature) || 0, 0.05),
        maxTokens: Math.min(Math.max(Number(settings.maxOutputTokens) || 650, 160), 500),
        purpose: 'skill',
      });
      if (run.cancelled) return;
      const parsed = parseModelOutput(result.text);
      // This call is a final-answer-only call: any tool-call markup the small model
      // still emits is ignored, never executed. If it wrote an answer after the markup,
      // keep only that tail so the asked-for output format stays clean.
      const tailAfterCall = result.text.replace(/^[\s\S]*<\/(?:tool_call|tool_use)>/i, '').trim();
      const candidate = tailAfterCall || parsed.text.trim();
      if (candidate && !isSuspiciousFinal(candidate)) {
        finalText = truncate(candidate, 3000);
      }
    } catch (error) {
      if (run.cancelled || error?.name === 'AbortError') return;
    }
    if (run.cancelled) return;
    if (!finalText) finalText = finalFallbackFromSteps({ task: userEvent.content, steps });
    this._completeRun(thread, run, finalText);
  }

  async _finishAfterMutation(thread, run, userEvent, steps) {
    // A successful file change ends the turn. We give the model one chance to phrase a
    // short reply, but we never execute another tool call after a mutation: this 2B
    // checkpoint tends to "undo" an edit or loop when shown a succeeded Write/Edit.
    const settings = this.getSettings();
    let finalText = null;
    try {
      const messages = buildAgentMessages({
        thread,
        workspace: settings.workspace,
        mode: thread.mode,
        skills: this.skills.list(),
        reminder: '修改已成功保存。请直接告诉用户修改结果，不要再调用工具。',
        lastToolHint: null,
        compact: false,
      });
      const result = await this._chat(thread, run, messages, {
        temperature: Math.min(Number(settings.temperature) || 0, 0.05),
        maxTokens: Math.min(Math.max(Number(settings.maxOutputTokens) || 650, 160), 320),
        purpose: 'mutation',
      });
      if (run.cancelled) return;
      const parsed = parseModelOutput(result.text);
      const candidate = parsed.text.trim();
      if (parsed.calls.length === 0 && !parsed.malformed && candidate && !isSuspiciousFinal(candidate)) {
        finalText = truncate(candidate, 2500);
      }
    } catch (error) {
      if (run.cancelled || error?.name === 'AbortError') return;
      // The file operation already succeeded and is saved; do not turn a follow-up
      // model failure into a misleading "task failed" message.
    }
    if (run.cancelled) return;
    if (!finalText) finalText = finalFallbackFromSteps({ task: userEvent.content, steps });
    this._completeRun(thread, run, finalText);
  }

  async _autoReadForModify(thread, run, rawPath) {
    if (typeof rawPath !== 'string' || !rawPath.trim()) return null;
    let prepared;
    try {
      prepared = await this.tools.prepare('Read', { file_path: rawPath, offset: 1, limit: 120 }, { mode: thread.mode, thread });
    } catch {
      return null;
    }
    if (run.cancelled) return null;
    const step = this._addStep(thread, run, { name: 'Read', args: prepared.args }, 'running', {
      requiresApproval: false,
      summary: prepared.summary,
      preview: null,
    });
    step.auto = true;
    step.startedAt = nowIso();
    this.store.save();
    let exec;
    try {
      exec = await this.tools.execute(prepared, {
        mode: thread.mode,
        thread,
        workspace: this.getSettings().workspace,
        signal: run.abort.signal,
      });
    } catch (error) {
      if (run.cancelled || error?.name === 'AbortError') return null;
      exec = {
        ok: false,
        summary: `自动读取失败：${error.message}`,
        modelContent: JSON.stringify({ ok: false, error: error.message }),
      };
    }
    if (run.cancelled) return null;
    step.finishedAt = nowIso();
    step.result = {
      ok: !!exec.ok,
      summary: exec.summary || (exec.ok ? '已完成' : '执行失败'),
      modelContent: exec.modelContent ?? JSON.stringify({ ok: !!exec.ok }),
    };
    if (exec.blocked) step.status = 'blocked';
    else step.status = exec.ok ? 'success' : 'error';
    step.error = exec.ok ? null : (exec.summary || '执行失败');
    if (exec.ok) {
      this._addNotice(thread, run, 'info', `已自动读取 ${prepared.args.file_path}，供修改前检查。`);
    }
    this.store.save();
    return step;
  }

  decideApproval(threadId, stepId, approved, reason = '') {
    const thread = this.getThreadOrThrow(threadId);
    const run = this.active.get(threadId);
    if (run?.cancelled) throw new AgentError('任务正在停止，不能再确认这个操作。', 409, 'cancelled');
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
