import crypto from 'node:crypto';
import { buildMarkerCmd } from './pty-runner.js';
import { appendBuffer, matchCmdMarker, stripAnsi, STALL_LOG_EVERY } from './workflow-marker.js';
import { expandGroupSteps, expandAllSteps } from '@devflow/shared/workflow-group';
import { GroupRun } from './workflow-group-run.js';
import { t } from './i18n.js';
import { waitForAgentReady, waitForAgentTurnReady, DEFAULT_AGENT_READY_TIMEOUT_MS, DEFAULT_AGENT_READY_QUIET_MS, DEFAULT_AGENT_READY_CHECK_MS, DEFAULT_AGENT_READY_SETTLE_MS, DEFAULT_AGENT_READY_IDLE_MS, DEFAULT_AGENT_TURN_QUIET_MS, DEFAULT_AGENT_TURN_MAX_MS } from './agent-ready.js';

export const DEFAULT_HEARTBEAT_MS = 2 * 60 * 1000;

const runId = () => 'run_' + crypto.randomBytes(4).toString('hex');

class Run {
  constructor(runner, workflow, session) {
    this.runner = runner;
    this.runId = runId();
    this.workflow = workflow;
    this.sessionId = session.id;
    this.status = 'running';
    this.currentIndex = 0;
    this.errorMessage = null;
    this.steps = workflow.steps.map((s) => ({ ...s, status: 'waiting', startedAt: null, finishedAt: null }));
    this._buf = '';
    this._stall = 0;
    this._cancelReady = null;
    this._turnReadyCancel = null;
  }
  _cancelReadyWait() {
    if (!this._cancelReady) return;
    const fn = this._cancelReady;
    this._cancelReady = null;
    try { fn(); } catch { /* ignore */ }
  }
  _cancelTurnWait() {
    if (!this._turnReadyCancel) return;
    const fn = this._turnReadyCancel;
    this._turnReadyCancel = null;
    try { fn(); } catch { /* ignore */ }
  }
  _startFrom(i) {
    this._cancelTurnWait();
    if (i >= this.steps.length) { this._finish(); return; }
    this.status = 'running';
    this.runner._afterStepReady(this, this.sessionId, () => {
      if (this.status !== 'running') return;
      if (i >= this.steps.length) { this._finish(); return; }
      if (this.steps[i].advance === 'manual') this._beginManual();
      else this._beginStep(i);
    });
  }
  _resetBuf() { this._buf = ''; this._stall = 0; }
  _maybeStallLog() {
    this._stall += 1;
    if (this._stall % STALL_LOG_EVERY !== 0) return;
    this.runner.log?.debug?.(`[wf] marker not seen: run=${this.runId} step=${this.currentIndex} tail=${JSON.stringify(stripAnsi(this._buf).slice(-200))}`);
  }
  snapshot() {
    return { runId: this.runId, workflowId: this.workflow.id, workflowName: this.workflow.name,
      sessionId: this.sessionId, status: this.status, currentIndex: this.currentIndex,
      steps: this.steps, errorMessage: this.errorMessage, updatedAt: Date.now() };
  }
  _emit() { this.runner._emit(this); }
  _current() { return this.steps[this.currentIndex]; }
  _marker(i) { return `\x1b]777;dfdone;${this.runId}_${i}\x07`; }
  _beginStep(i) {
    const step = this.steps[i];
    step.status = 'running';
    step.startedAt = Date.now();
    this.status = 'running';
    this._resetBuf();
    const session = this.runner.sm.get(this.sessionId);
    if (!session || !session.alive) { this._fail('session exited'); return; }
    let line = step.cmd;
    if (step.advance === 'auto') line = buildMarkerCmd(step.cmd, this.runId, i, session.pty.shell);
    const ok = this.runner.writePrompt(this.sessionId, line);
    if (!ok) { this._fail('write failed'); return; }
    this._emit();
  }
  _fail(msg) {
    this._cancelReadyWait();
    this._cancelTurnWait();
    this.errorMessage = msg;
    this.status = 'aborted';
    const step = this._current();
    if (step && step.status !== 'done') step.status = 'error';
    this._emit();
  }
  _finish() {
    this._cancelReadyWait();
    this._cancelTurnWait();
    this.status = 'done';
    this._emit();
  }
  onData(session, chunk) {
    if (session.id !== this.sessionId) return;
    if (this.status !== 'running') return;
    const step = this._current();
    if (!step || step.advance !== 'auto') return;
    this._buf = appendBuffer(this._buf, chunk);
    if (matchCmdMarker(this._buf, this._marker(this.currentIndex))) {
      step.status = 'done';
      step.finishedAt = Date.now();
      this._resetBuf();
      this.currentIndex += 1;
      this._startFrom(this.currentIndex);
    } else {
      this._maybeStallLog();
    }
  }
  _beginManual() {
    const step = this._current();
    step.status = 'manual';
    step.startedAt = Date.now();
    this.status = 'paused';
    this._resetBuf();
    const session = this.runner.sm.get(this.sessionId);
    if (session && session.alive) this.runner.writePrompt(this.sessionId, step.cmd);
    this._emit();
  }
  advance() {
    const step = this._current();
    if (!step) return;
    step.status = 'done';
    step.finishedAt = Date.now();
    this._resetBuf();
    this.currentIndex += 1;
    this._startFrom(this.currentIndex);
  }
  abort() {
    this._cancelReadyWait();
    this._cancelTurnWait();
    const step = this._current();
    if (step && step.status !== 'done') step.status = 'error';
    this.status = 'aborted';
    this.errorMessage = this.errorMessage || 'aborted by user';
    this._emit();
  }
}

export class WorkflowRunner {
  constructor({ sessionManager, workflows = [], getWorkflows = null, stepTimeoutMs = 30 * 60 * 1000, heartbeatMs = DEFAULT_HEARTBEAT_MS, doneMarker = null, runStore = null, logger = console, agentReadyTimeoutMs = DEFAULT_AGENT_READY_TIMEOUT_MS, agentReadyQuietMs = DEFAULT_AGENT_READY_QUIET_MS, agentReadyCheckMs = DEFAULT_AGENT_READY_CHECK_MS, agentReadySettleMs = DEFAULT_AGENT_READY_SETTLE_MS, agentReadyIdleMs = DEFAULT_AGENT_READY_IDLE_MS, stepReadySettleMs = agentReadySettleMs, stepReadyQuietMs = DEFAULT_AGENT_TURN_QUIET_MS, stepReadyMaxMs = DEFAULT_AGENT_TURN_MAX_MS, enterDelayMs = 60, deliverCheckMs = 5000, deliverMaxRetries = 0 }) {
    this.sm = sessionManager;
    this.agentReadyTimeoutMs = agentReadyTimeoutMs;
    this.agentReadyQuietMs = agentReadyQuietMs;
    this.agentReadyCheckMs = agentReadyCheckMs;
    this.agentReadySettleMs = agentReadySettleMs;
    this.agentReadyIdleMs = agentReadyIdleMs;
    this.stepReadySettleMs = stepReadySettleMs;
    this.stepReadyQuietMs = stepReadyQuietMs;
    this.stepReadyMaxMs = stepReadyMaxMs;
    this.enterDelayMs = enterDelayMs;
    this.deliverCheckMs = deliverCheckMs;
    this.deliverMaxRetries = deliverMaxRetries;
    this.workflows = workflows;
    this.getWorkflows = getWorkflows;
    this.stepTimeoutMs = stepTimeoutMs;
    this.heartbeatMs = heartbeatMs;
    this.runStore = runStore || null;
    this.heartbeatText = () => t('workflow.heartbeat');
    // 完成指令里不能出现连续的 token 本身：TUI 会把输入回显到输出流，明文 token 会被自己的回显误命中而抢跑。
    // 因此把 token 拆成三段、用分隔符隔开表述，只有 Agent 真正回答时才出现连续 token（见 _token 的拼法）。
    this.doneMarker = doneMarker || ((token, info = {}) => {
      const runId = info.runId ?? '';
      const index = info.index ?? '';
      return `[DevFlow] Before starting, judge whether the current step is already done: if not, keep executing and do not stop mid-way to wait for user input; when finished, output a single line as the fixed completion marker by dropping the quotes on these three parts and joining them directly with no characters between them — "DF_DONE:", "${runId}", ":${index}".`;
    });
    this.log = logger;
    this.runs = new Map();
    this._sessionRun = new Map();
    this._conns = new Map();
    this._statusCbs = [];
    // 启动时把上次服务中断遗留的 running 快照标记为失败（保留已完成步骤，避免界面永远显示运行中）
    try {
      const all = this.runStore && typeof this.runStore.all === 'function' ? this.runStore.all() : {};
      for (const snap of Object.values(all || {})) {
        if (!snap || snap.status !== 'running') continue;
        const steps = (Array.isArray(snap.steps) ? snap.steps : []).map((s) => (
          s && s.status === 'running' ? { ...s, status: 'error', finishedAt: Date.now() } : s
        ));
        this.runStore.save({ ...snap, status: 'failed', steps, errorMessage: t('workflow.interrupted'), updatedAt: Date.now() });
      }
    } catch { /* ignore */ }
    this._onData = (session, chunk) => {
      const rid = this._sessionRun.get(session.id);
      if (rid) this.runs.get(rid)?.onData(session, chunk);
    };
    this._onExit = (session) => {
      const rid = this._sessionRun.get(session.id);
      if (rid) this.runs.get(rid)?._fail('session exited');
    };
    this._onRemoved = (sessionId) => {
      const rid = this._sessionRun.get(sessionId);
      if (rid) this.runs.get(rid)?._fail('session removed');
    };
    this.sm.on('data', this._onData);
    this.sm.on('exit', this._onExit);
    this.sm.on('removed', this._onRemoved);
  }
  // 向终端写入提示词并提交：Agent TUI（Claude Code / opencode 等）会把「多行文本+回车」
  // 同一次写入当作粘贴而不提交，需要先写正文、稍后单独发一次回车；非 Agent 会话保持整行+回车。
  writePrompt(sessionId, line) {
    const session = this.sm.get(sessionId);
    if (!session) return false;
    if (session.kind !== 'agent') return this.sm.write(sessionId, line + '\r');
    const ok = this.sm.write(sessionId, line);
    if (!ok) return false;
    const delay = Math.max(0, Number(this.enterDelayMs) || 0);
    const timer = setTimeout(() => {
      try {
        const cur = this.sm.get(sessionId);
        if (cur && cur.alive !== false) this.sm.write(sessionId, '\r');
      } catch { /* ignore */ }
    }, delay);
    timer.unref?.();
    return true;
  }
  // 新建 Agent 启动可能很慢：首个步骤先等 Agent 出现输入框（就绪）再写入提示词，
  // 避免提示词在 TUI 启动完成前被吞掉。非 Agent 会话或已就绪时同步执行。
  _runWhenReady(run, session, startFn, { ignoreHistory = false } = {}) {
    const w = waitForAgentReady(this.sm, session.id, {
      timeoutMs: this.agentReadyTimeoutMs,
      quietMs: this.agentReadyQuietMs,
      checkMs: this.agentReadyCheckMs,
      settleMs: this.agentReadySettleMs,
      idleMs: this.agentReadyIdleMs,
      ignoreHistory,
      logger: this.log,
    });
    if (!w.promise) { startFn(); return; }
    run._cancelReady = w.cancel;
    w.promise.then((ready) => {
      if (run._cancelReady === w.cancel) run._cancelReady = null;
      if (run.status !== 'running') return;
      const cur = this.sm.get(session.id);
      if (!cur || !cur.alive) return;
      if (!ready) this.log?.debug?.(`[wf] agent ready timeout: session=${session.id}`);
      startFn();
    });
  }
  // 上一步完成标记命中后，Agent TUI 可能仍在收尾/重绘；等它回到可输入状态再写下一步提示词，
  // 否则 opencode/nga 会把输入当 shell 命令执行，提示词丢失，只能等 2 分钟心跳续跑。
  _afterStepReady(run, sessionId, fn) {
    const session = this.sm.get(sessionId);
    if (!session || session.kind !== 'agent') { fn(); return; }
    const w = waitForAgentTurnReady(this.sm, sessionId, {
      settleMs: this.stepReadySettleMs,
      quietMs: this.stepReadyQuietMs,
      maxMs: this.stepReadyMaxMs,
      logger: this.log,
    });
    if (!w.promise) { fn(); return; }
    run._cancelTurnWait?.();
    run._turnReadyCancel = w.cancel;
    w.promise.then((ok) => {
      if (run._turnReadyCancel === w.cancel) run._turnReadyCancel = null;
      if (!ok || run.status !== 'running') return;
      const cur = this.sm.get(sessionId);
      if (!cur || !cur.alive) return;
      fn();
    });
  }
  list() {
    return this.workflows.map((w) => ({ id: w.id, name: w.name, steps: w.steps }));
  }
  get(runId) { return this.runs.get(runId) || null; }
  activeRunForSession(sessionId) {
    const rid = this._sessionRun.get(sessionId);
    if (!rid) return null;
    return this.runs.get(rid) || null;
  }
  snapshotForSession(sessionId) {
    const active = this.activeRunForSession(sessionId);
    if (active) return active.snapshot();
    try { return this.runStore?.get?.(sessionId) || null; } catch { return null; }
  }
  clearStoredRun(sessionId) {
    try { this.runStore?.clear?.(sessionId); } catch { /* ignore */ }
  }
  start(workflowId, sessionId) {
    const wf = this.workflows.find((w) => w.id === workflowId);
    if (!wf) return { ok: false, code: 'not-found', message: 'workflow not found' };
    const session = this.sm.get(sessionId);
    if (!session) return { ok: false, code: 'not-found', message: 'session not found' };
    if (session.state !== 'running') return { ok: false, code: 'session-not-running', message: 'session not running' };
    if (this._sessionRun.has(sessionId)) return { ok: false, code: 'busy', message: 'session busy with another workflow' };
    const run = new Run(this, wf, session);
    this.runs.set(run.runId, run);
    this._sessionRun.set(sessionId, run.runId);
    const first = run.steps[0];
    this._runWhenReady(run, session, () => {
      if (first.advance === 'manual') run._beginManual();
      else run._beginStep(0);
    });
    return { ok: true, run };
  }
  startGroup({ workflowId, groupAnchor, sessionId }) {
    const wfs = this.getWorkflows ? this.getWorkflows(sessionId) : [];
    const wf = wfs.find((w) => w.id === workflowId);
    if (!wf) return { ok: false, code: 'not-found', message: 'workflow not found' };
    const expanded = expandGroupSteps(wf.stages || [], groupAnchor);
    if (!expanded) return { ok: false, code: 'not-found', message: 'group not found' };
    const session = this.sm.get(sessionId);
    if (!session) return { ok: false, code: 'not-found', message: 'session not found' };
    if (session.state !== 'running') return { ok: false, code: 'session-not-running', message: 'session not running' };
    const prevId = this._sessionRun.get(sessionId);
    if (prevId) { const prev = this.runs.get(prevId); if (prev) { try { prev.abort(); } catch { /* noop */ } } }
    const steps = expanded.steps.map((s) => ({ ...s, status: 'waiting', startedAt: null, finishedAt: null }));
    const run = new GroupRun(this, wf, expanded.group, steps, session);
    this.runs.set(run.runId, run);
    this._sessionRun.set(sessionId, run.runId);
    if (steps.length) this._runWhenReady(run, session, () => run._beginStep(0));
    else run._finishGroup();
    return { ok: true, run };
  }
  startAll({ workflowId, sessionId, finalStatus = 'done' }) {
    const wfs = this.getWorkflows ? this.getWorkflows(sessionId) : [];
    const wf = wfs.find((w) => w.id === workflowId);
    if (!wf) return { ok: false, code: 'not-found', message: 'workflow not found' };
    const session = this.sm.get(sessionId);
    if (!session) return { ok: false, code: 'not-found', message: 'session not found' };
    if (session.state !== 'running') return { ok: false, code: 'session-not-running', message: 'session not running' };
    const prevId = this._sessionRun.get(sessionId);
    if (prevId) { const prev = this.runs.get(prevId); if (prev) { try { prev.abort(); } catch { /* noop */ } } }
    const steps = expandAllSteps(wf.stages || []).map((s) => ({ ...s, status: 'waiting', startedAt: null, finishedAt: null }));
    const run = new GroupRun(this, { id: wf.id, label: wf.label || wf.id, dir: wf.dir || '' }, wf.label || wf.id, steps, session, finalStatus);
    this.runs.set(run.runId, run);
    this._sessionRun.set(sessionId, run.runId);
    if (steps.length) this._runWhenReady(run, session, () => run._beginStep(0));
    else run._finishGroup();
    return { ok: true, run };
  }
  // 恢复会话时续跑工作流：跳过已完成步骤，从第一个未完成步骤开始（支持分组快照的子集步骤）。
  resumeAll({ workflowId, sessionId, stepIds = null, doneIds = [], startIndex = null, finalStatus = 'done' } = {}) {
    const wfs = this.getWorkflows ? this.getWorkflows(sessionId) : this.workflows;
    const wf = (wfs || []).find((w) => String(w.id) === String(workflowId));
    if (!wf) return { ok: false, code: 'not-found', message: 'workflow not found' };
    const session = this.sm.get(sessionId);
    if (!session) return { ok: false, code: 'not-found', message: 'session not found' };
    if (session.state !== 'running') return { ok: false, code: 'session-not-running', message: 'session not running' };
    if (this._sessionRun.has(sessionId)) return { ok: false, code: 'busy', message: 'session busy with another workflow' };
    const all = expandAllSteps(wf.stages || []);
    let picked = all;
    if (Array.isArray(stepIds) && stepIds.length) {
      const byId = new Map(all.map((s) => [s.id, s]));
      picked = stepIds.map((id) => byId.get(String(id))).filter(Boolean);
    }
    if (!picked.length) return { ok: false, code: 'not-found', message: 'workflow has no steps' };
    const doneSet = new Set((Array.isArray(doneIds) ? doneIds : []).map(String));
    const now = Date.now();
    const steps = picked.map((s) => {
      const done = doneSet.has(s.id);
      return { ...s, status: done ? 'done' : 'waiting', startedAt: null, finishedAt: done ? now : null };
    });
    let at = Number.isInteger(startIndex) ? startIndex : steps.findIndex((s) => s.status !== 'done');
    if (at < 0) return { ok: true, done: true, run: null };
    if (at < steps.length && steps[at].status === 'done') {
      const next = steps.findIndex((s, i) => i >= at && s.status !== 'done');
      if (next < 0) return { ok: true, done: true, run: null };
      at = next;
    }
    if (at >= steps.length) return { ok: true, done: true, run: null };
    const run = new GroupRun(this, { id: wf.id, label: wf.label || wf.id, dir: wf.dir || '' }, wf.label || wf.id, steps, session, finalStatus);
    run.currentIndex = at;
    run._resumeStartIndex = at;
    this.runs.set(run.runId, run);
    this._sessionRun.set(sessionId, run.runId);
    this._runWhenReady(run, session, () => {
      if (run.status !== 'running') return;
      run._beginStep(at);
    }, { ignoreHistory: true });
    return { ok: true, run };
  }
  rollback(runId, stepId) {
    const run = this.runs.get(runId);
    if (!run || typeof run.rollback !== 'function') return false;
    return run.rollback(stepId);
  }
  _emit(run) {
    try { this.runStore?.save?.(run.snapshot()); } catch (e) { this.log.warn?.('wf run persist failed', (e && e.message) || e); }
    for (const cb of this._statusCbs) { try { cb(run); } catch (e) { this.log.error('wf status cb', e); } }
    this._maybeCleanup(run);
  }
  _maybeCleanup(run) {
    if (run.status === 'done' || run.status === 'aborted' || run.status === 'failed') {
      if (this._sessionRun.get(run.sessionId) === run.runId) this._sessionRun.delete(run.sessionId);
      this._conns.delete(run.runId);
      this.runs.delete(run.runId);
    }
  }
  onStatus(cb) {
    this._statusCbs.push(cb);
    return () => { const i = this._statusCbs.indexOf(cb); if (i >= 0) this._statusCbs.splice(i, 1); };
  }
  attachConn(runId, conn) { this._conns.set(runId, conn); }
  connOf(runId) { return this._conns.get(runId) || null; }
  detachConn(runId) { this._conns.delete(runId); }
  stopAll() {
    for (const run of [...this.runs.values()]) { try { run.abort(); } catch { /* noop */ } }
  }
}
