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
    this._turnReadyCancel = null;
    this.deliverCheckMs = Math.max(20, Number(runner.deliverCheckMs) || 5000);
    const mr = Number(runner.deliverMaxRetries);
    // 0/未配置表示不限制重试次数：每 deliverCheckMs 重发一次，直到提示词被确认或步骤超时/中止
    this.deliverMaxRetries = Number.isFinite(mr) && mr > 0 ? Math.floor(mr) : Infinity;
    this._deliverTimer = null;
    this._deliver = null;
  }
  _fpOf(line) {
    const set = new Set();
    const s = String(line || '');
    if (/DF_DONE/.test(s)) set.add('DF_DONE');
    for (const tok of (s.match(/[A-Za-z0-9_$:\\/.-]{12,}/g) || [])) {
      if (set.size >= 6) break;
      set.add(tok);
    }
    return [...set];
  }
  _looksDelivered(out) {
    const clean = stripAnsi(String(out || ''));
    if (/Pasted text/i.test(clean)) return true;
    if (/DF_DONE/.test(clean)) return true;
    const flat = clean.replace(/\s+/g, '');
    const fps = this._deliver?.fps || [];
    for (const fp of fps) {
      if (!fp) continue;
      if (clean.includes(fp)) return true;
      const fpFlat = String(fp).replace(/\s+/g, '');
      if (fpFlat && flat.includes(fpFlat)) return true;   // TUI 换行/缩进后仍能匹配
    }
    return false;
  }
  _clearDeliver() {
    if (this._deliverTimer) { clearTimeout(this._deliverTimer); this._deliverTimer = null; }
    this._deliver = null;
  }
  _armDeliver(index, line) {
    this._clearDeliver();
    const step = this.steps[index];
    if (!step) return;
    step.deliveryStatus = 'sent';
    this._deliver = { index, line, fps: this._fpOf(line), retries: 0, buf: '' };
    this._scheduleDeliver();
  }
  _scheduleDeliver() {
    if (!this._deliver) return;
    this._deliverTimer = setTimeout(() => this._checkDeliver(), this.deliverCheckMs);
    this._deliverTimer.unref?.();
  }
  _noteDeliverData(chunk) {
    const d = this._deliver;
    if (!d || this.currentIndex !== d.index) return;
    const step = this.steps[d.index];
    if (!step || step.status !== 'running') return;
    d.buf = (d.buf + String(chunk || '')).slice(-32768);
    if (!this._looksDelivered(d.buf)) return;
    const was = step.deliveryStatus;
    step.deliveryStatus = 'confirmed';
    this._clearDeliver();
    if (was !== 'confirmed') this._emit();
  }
  _checkDeliver() {
    this._deliverTimer = null;
    const d = this._deliver;
    if (!d) return;
    const step = this.steps[d.index];
    if (this.status !== 'running' || this.currentIndex !== d.index || !step || step.status !== 'running') {
      this._clearDeliver();
      return;
    }
    if (d.retries >= this.deliverMaxRetries) {
      this._clearDeliver();
      this._fail('prompt not delivered');
      return;
    }
    d.retries += 1;
    d.buf = '';
    step.deliveryStatus = 'retrying';
    step.deliveryAttempts = d.retries + 1;
    this.runner.log?.warn?.(`[wf] prompt not confirmed, resend #${d.retries} run=${this.runId} step=${d.index}`);
    const ok = this.runner.writePrompt(this.sessionId, d.line);
    if (!ok) { this._clearDeliver(); this._fail('write failed'); return; }
    this._emit();
    this._scheduleDeliver();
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

  _startStep(i) {
    this._cancelTurnWait();
    if (i >= this.steps.length) { this._finishGroup(); return; }
    this.runner._afterStepReady(this, this.sessionId, () => {
      if (this.status !== 'running') return;
      if (i >= this.steps.length) { this._finishGroup(); return; }
      this._beginStep(i);
    });
  }
  _beginStep(i) {
    this._cancelTurnWait();
    const step = this.steps[i];
    if (!step) { this._finishGroup(); return; }
    step.status = 'running';
    step.startedAt = Date.now();
    this.status = 'running';
    this._resetBuf();
    this._clearDeliver();
    const session = this.runner.sm.get(this.sessionId);
    if (!session || !session.alive) { this._fail('session exited'); return; }
    const manualPrompt = step.type !== 'cmd' && step.advance === 'manual';
    let line = step.text;
    if (step.type === 'cmd') {
      line = buildMarkerCmd(step.text, this.runId, i, session.pty.shell);
    } else {
      let text = applyStepGuard(step.text, i, step.type);
      const hintIndex = Number.isInteger(this._resumeStartIndex) ? this._resumeStartIndex : 0;
      if (i === hintIndex) {
        const hint = workflowDirHint(this.workflowDir, this.workDir);
        if (hint && !String(step.text || '').includes(hint)) text = `${hint}\n\n${text}`;
      }
      // 交互式手动步（如先向用户提问）：不附加完成标记，也不自动心跳追问；
      // 由用户等待交互完成后点「推进到下一步」手动进入下一步。
      line = manualPrompt
        ? text
        : `${text}\n\n${this.runner.doneMarker(this._token(i), { runId: this.runId, index: i })}`;
      // Agent TUI 粘贴可能被吞：末尾带唯一投递标记（输入框光标在末尾，标记必然可见），回显即确认已真正输入（换行折叠也能匹配）。
      // 不要用 <!-- --> 注释包裹：其中的 "!" 在 opencode/nga TUI 里会触发 Shell 模式，后续提示词会被当 shell 命令执行（ParserError）。
      if (!manualPrompt && session.kind === 'agent') line = `${line}\n[DF_PROMPT:${this.runId}:${i}]`;
    }
    const ok = step.type === 'cmd'
      ? this.runner.sm.write(this.sessionId, line + '\r')
      : this.runner.writePrompt(this.sessionId, line);
    if (!ok) { this._fail('write failed'); return; }
    if (!manualPrompt) {
      this._armTimeout();
      this._armHeartbeat(i);
      if (step.type !== 'cmd') this._armDeliver(i, line);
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
    this._clearDeliver();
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
    if (this.currentIndex < this.steps.length) this._startStep(this.currentIndex);
    else this._finishGroup();
  }
  _finishGroup() {
    this._clearTimeout();
    this._cancelReadyWait();
    this._cancelTurnWait();
    this.status = this.finalStatus;
    this._emit();
  }
  _fail(msg) {
    this._clearTimeout();
    this._cancelReadyWait();
    this._cancelTurnWait();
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
    this._noteDeliverData(chunk);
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
    this._cancelTurnWait();
    for (let i = idx; i < this.steps.length; i += 1) {
      this.steps[i].status = 'waiting';
      this.steps[i].startedAt = null;
      this.steps[i].finishedAt = null;
      delete this.steps[i].deliveryStatus;
      delete this.steps[i].deliveryAttempts;
    }
    this.errorMessage = null;
    this.currentIndex = idx;
    this._beginStep(idx);
    return true;
  }
  advance() {
    const cur = this._current();
    if (cur && cur.status === 'waiting') { this._cancelTurnWait(); this._beginStep(this.currentIndex); return; }
    // 用户主动推进：manual 当前步也在同一次调用里完成并开始下一步、发出提示词（R6/D 验收）。
    if (cur) { this._succeedStep(this.currentIndex, { honorManualPause: false }); return; }
    this._finishGroup();
  }
  abort() {
    this._clearTimeout();
    this._cancelReadyWait();
    this._cancelTurnWait();
    const step = this._current();
    if (step && step.status !== 'done') step.status = 'error';
    this.status = 'aborted';
    this.errorMessage = this.errorMessage || 'aborted by user';
    this._emit();
  }
}
