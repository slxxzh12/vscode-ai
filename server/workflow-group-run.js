import crypto from 'node:crypto';
import { buildMarkerCmd } from './pty-runner.js';
import { appendBuffer, matchDoneToken, matchCmdMarker, stripAnsi, STALL_LOG_EVERY } from './workflow-marker.js';
import { applyStepGuard, workflowDirHint } from './workflow-guard.js';

const newRunId = () => 'grp_' + crypto.randomBytes(4).toString('hex');

// 分组运行：组内自动串行，组末暂停（暂停边界）。
// status: running | paused | failed | aborted
export class GroupRun {
  constructor(runner, workflow, group, steps, session, finalStatus = 'paused') {
    this.runner = runner;
    this.runId = newRunId();
    this.workflowId = workflow.id;
    this.workflowName = workflow.label;
    this.groupName = group;
    this.workflowDir = String((workflow && workflow.dir) || '');
    this.workDir = String((session && session.cwd) || '');
    this.sessionId = session.id;
    this.status = 'running';
    this.currentIndex = 0;
    this.errorMessage = null;
    this.steps = steps;
    this._buf = '';
    this._stall = 0;
    this._timer = null;
    this._heartbeatTimer = null;
    this._lastDataAt = 0;
    this.finalStatus = finalStatus;
    this._cancelReady = null;
  }
  _cancelReadyWait() {
    if (!this._cancelReady) return;
    const fn = this._cancelReady;
    this._cancelReady = null;
    try { fn(); } catch { /* ignore */ }
  }
  _resetBuf() { this._buf = ''; this._stall = 0; }
  _maybeStallLog() {
    this._stall += 1;
    if (this._stall % STALL_LOG_EVERY !== 0) return;
    this.runner.log?.debug?.(`[wf] marker not seen: run=${this.runId} step=${this.currentIndex} tail=${JSON.stringify(stripAnsi(this._buf).slice(-200))}`);
  }
  snapshot() {
    return {
      runId: this.runId, workflowId: this.workflowId, workflowName: this.workflowName,
      groupName: this.groupName, sessionId: this.sessionId, status: this.status,
      currentIndex: this.currentIndex, steps: this.steps, errorMessage: this.errorMessage,
      updatedAt: Date.now(),
    };
  }
  _emit() { this.runner._emit(this); }
  _current() { return this.steps[this.currentIndex] || null; }
  _marker(i) { return `\x1b]777;dfdone;${this.runId}_${i}\x07`; }
  _token(i) { return `DF_DONE:${this.runId}:${i}`; }

  _beginStep(i) {
    const step = this.steps[i];
    if (!step) { this._finishGroup(); return; }
    step.status = 'running';
    step.startedAt = Date.now();
    this.status = 'running';
    this._resetBuf();
    const session = this.runner.sm.get(this.sessionId);
    if (!session || !session.alive) { this._fail('session exited'); return; }
    const manualPrompt = step.type !== 'cmd' && step.advance === 'manual';
    let line = step.text;
    if (step.type === 'cmd') {
      line = buildMarkerCmd(step.text, this.runId, i, session.pty.shell);
    } else {
      let text = applyStepGuard(step.text, i, step.type);
      if (i === 0) {
        const hint = workflowDirHint(this.workflowDir, this.workDir);
        if (hint && !String(step.text || '').includes(hint)) text = `${hint}\n\n${text}`;
      }
      // 交互式手动步（如先向用户提问）：不附加完成标记，也不自动心跳追问；
      // 由用户等待交互完成后点「推进到下一步」手动进入下一步。
      line = manualPrompt
        ? text
        : `${text}\n\n${this.runner.doneMarker(this._token(i), { runId: this.runId, index: i })}`;
    }
    const ok = step.type === 'cmd'
      ? this.runner.sm.write(this.sessionId, line + '\r')
      : this.runner.writePrompt(this.sessionId, line);
    if (!ok) { this._fail('write failed'); return; }
    if (!manualPrompt) {
      this._armTimeout();
      this._armHeartbeat(i);
    } else {
      this._clearTimeout();
    }
    this._emit();
  }
  _armTimeout() {
    this._clearTimeout();
    this._timer = setTimeout(() => this._fail('step timeout'), this.runner.stepTimeoutMs);
    this._timer.unref?.();
  }
  _heartbeatPrompt(i) {
    const base = this.runner.heartbeatText ? String(this.runner.heartbeatText() || '') : '';
    const step = this.steps[i];
    if (!step || step.type === 'cmd') return base;
    const marker = this.runner.doneMarker(this._token(i), { runId: this.runId, index: i });
    return `${base}\n\n${marker}`;
  }
  _armHeartbeat(i) {
    this._clearHeartbeat();
    const step = this.steps[i];
    const ms = Number(this.runner.heartbeatMs);
    if (!step || step.type === 'cmd' || !Number.isFinite(ms) || ms <= 0) return;
    this._lastDataAt = Date.now();
    const tick = Math.max(20, Math.min(1000, Math.floor(ms / 4) || 20));
    this._heartbeatTimer = setInterval(() => {
      if (this.status !== 'running' || !this._current()) return;
      const at = Date.now();
      if (at - this._lastDataAt < ms) return;
      this._lastDataAt = at;
      const session = this.runner.sm.get(this.sessionId);
      if (!session || !session.alive) return;
      try { this.runner.writePrompt(this.sessionId, this._heartbeatPrompt(i)); } catch { /* ignore */ }
    }, tick);
    this._heartbeatTimer.unref?.();
  }
  _clearHeartbeat() {
    if (this._heartbeatTimer) { clearInterval(this._heartbeatTimer); this._heartbeatTimer = null; }
  }
  _clearTimeout() {
    if (this._timer) { clearTimeout(this._timer); this._timer = null; }
    this._clearHeartbeat();
  }
  _succeedStep(i, { honorManualPause = true } = {}) {
    const step = this.steps[i];
    step.status = 'done';
    step.finishedAt = Date.now();
    this._clearTimeout();
    this._resetBuf();
    this.currentIndex += 1;
    // 标记驱动默认尊重 manual 的暂停边界；用户主动 advance 时传 honorManualPause:false 一步到位。
    if (honorManualPause && step.advance === 'manual') { this.status = 'paused'; this._emit(); return; }
    if (this.currentIndex < this.steps.length) this._beginStep(this.currentIndex);
    else this._finishGroup();
  }
  _finishGroup() {
    this._clearTimeout();
    this._cancelReadyWait();
    this.status = this.finalStatus;
    this._emit();
  }
  _fail(msg) {
    this._clearTimeout();
    this._cancelReadyWait();
    this.errorMessage = msg;
    this.status = 'failed';
    const step = this._current();
    if (step && step.status !== 'done') step.status = 'error';
    this._emit();
  }
  onData(session, chunk) {
    if (session.id !== this.sessionId) return;
    if (this.status !== 'running') return;
    const step = this._current();
    if (!step) return;
    this._lastDataAt = Date.now();
    this._buf = appendBuffer(this._buf, chunk);
    const manualPrompt = step.type !== 'cmd' && step.advance === 'manual';
    if (manualPrompt) return;
    const matched = step.type === 'cmd'
      ? matchCmdMarker(this._buf, this._marker(this.currentIndex))
      : matchDoneToken(this._buf, this._token(this.currentIndex));
    if (matched) this._succeedStep(this.currentIndex);
    else this._maybeStallLog();
  }
  rollback(stepId) {
    const idx = this.steps.findIndex((s) => s.id === stepId);
    if (idx < 0) return false;
    this._clearTimeout();
    for (let i = idx; i < this.steps.length; i += 1) {
      this.steps[i].status = 'waiting';
      this.steps[i].startedAt = null;
      this.steps[i].finishedAt = null;
    }
    this.errorMessage = null;
    this.currentIndex = idx;
    this._beginStep(idx);
    return true;
  }
  advance() {
    const cur = this._current();
    if (cur && cur.status === 'waiting') { this._beginStep(this.currentIndex); return; }
    // 用户主动推进：manual 当前步也在同一次调用里完成并开始下一步、发出提示词（R6/D 验收）。
    if (cur) { this._succeedStep(this.currentIndex, { honorManualPause: false }); return; }
    this._finishGroup();
  }
  abort() {
    this._clearTimeout();
    this._cancelReadyWait();
    const step = this._current();
    if (step && step.status !== 'done') step.status = 'error';
    this.status = 'aborted';
    this.errorMessage = this.errorMessage || 'aborted by user';
    this._emit();
  }
}
