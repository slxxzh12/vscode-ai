// Agent 终端就绪等待：新建 Agent 启动可能要很久，工作流不能在输入框出现前就写入提示词，
// 否则首个提示词会被 TUI 吞掉。这里订阅 PTY 输出判断 Agent 是否已进入可输入状态。
import { stripAnsi } from './workflow-marker.js';

const TUI_NOISE_RE = /[\u2500-\u257F\u2580-\u259F\u25A0-\u25FF\u2800-\u28FF\u2B1D]/g;
export const AGENT_READY_RE = /ctrl\+p commands|tab agents|Ask anything/i;
export const DEFAULT_AGENT_READY_TIMEOUT_MS = 2 * 60 * 1000;
export const DEFAULT_AGENT_READY_QUIET_MS = 600;
export const DEFAULT_AGENT_READY_CHECK_MS = 2000;
export const DEFAULT_AGENT_READY_SETTLE_MS = 1500;
export const DEFAULT_AGENT_READY_IDLE_MS = 15000;
// 上一步完成（看到完成标记）后，等 Agent TUI 回到空闲再写下一步提示词：
// 若在 TUI 仍忙时写入，opencode/nga 会把输入当成 shell 命令执行（ParserError），提示词丢失后只能等 2 分钟心跳。
// 就绪提示在 TUI 全屏重绘时可能只回传局部片段（如 "ctrl+p comman" + 光标前进 + "s"），因此后半段用宽松匹配。
export const AGENT_TURN_READY_RE = /ctrl\+p|Ask anything|tab agents/i;
export const DEFAULT_AGENT_TURN_QUIET_MS = 3000;
export const DEFAULT_AGENT_TURN_MAX_MS = 5000;
const READY_BUF_MAX = 65536;

export function agentOutputReady(text) {
  const clean = stripAnsi(String(text || '')).replace(TUI_NOISE_RE, '').replace(/\s+/g, ' ');
  return AGENT_READY_RE.test(clean);
}

// opencode 系 TUI（含 nga 等分支/改名 CLI）的输入框就绪标记一致，只能按标记判定；
// 其余 Agent 才走「首次输出后静默即就绪」的兜底，避免 nga 这类分支被误当成普通 CLI 提前写入提示词。
const OPENCODE_FAMILY_RE = /\b(?:opencode|nga)\b/i;
export function isOpencodeSession(session) {
  const text = `${session?.agentId || ''} ${session?.agentCmd || ''} ${session?.launchCommand || ''}`;
  return OPENCODE_FAMILY_RE.test(text);
}

// 等待 Agent 就绪（出现输入框/可输入状态）。
// 首次检查前每 checkMs 轮询一次；判定就绪后再静置 settleMs 才写入提示词；
// 中途超过 idleMs 无输出则判定无反应，直接写入提示词，避免干等。
// 返回 { promise, cancel }：promise 为 null 表示无需等待（非 Agent 会话或已就绪），调用方可同步继续。
export function waitForAgentReady(sessionManager, sessionId, {
  timeoutMs = DEFAULT_AGENT_READY_TIMEOUT_MS,
  quietMs = DEFAULT_AGENT_READY_QUIET_MS,
  checkMs = DEFAULT_AGENT_READY_CHECK_MS,
  settleMs = DEFAULT_AGENT_READY_SETTLE_MS,
  idleMs = DEFAULT_AGENT_READY_IDLE_MS,
  ignoreHistory = false,
  logger = null,
} = {}) {
  const session = sessionManager?.get?.(sessionId);
  if (!session || session.kind !== 'agent') return { promise: null, cancel() {} };
  const isOpencode = isOpencodeSession(session);
  let acc = ignoreHistory ? '' : String(session.ring?.content || '').slice(-READY_BUF_MAX);
  if (!ignoreHistory && agentOutputReady(acc)) return { promise: null, cancel() {} };
  let cancelNow = () => {};
  const promise = new Promise((resolve) => {
    let done = false;
    let sawData = false;
    let lastDataAt = Date.now();
    let settled = false;
    let quietTimer = null;
    let checkTimer = null;
    let settleTimer = null;
    let maxTimer = null;
    const finish = (ok, reason = '') => {
      if (done) return;
      done = true;
      if (quietTimer) clearTimeout(quietTimer);
      if (checkTimer) clearInterval(checkTimer);
      if (settleTimer) clearTimeout(settleTimer);
      if (maxTimer) clearTimeout(maxTimer);
      try { sessionManager.off?.('data', onData); } catch { /* ignore */ }
      if (!ok && reason) logger?.warn?.(`[agent-ready] ${reason} session=${sessionId}`);
      resolve(ok);
    };
    const armSettle = () => {
      if (settled || done) return;
      settled = true;
      if (quietTimer) { clearTimeout(quietTimer); quietTimer = null; }
      if (checkTimer) { clearInterval(checkTimer); checkTimer = null; }
      if (maxTimer) { clearTimeout(maxTimer); maxTimer = null; }
      settleTimer = setTimeout(() => finish(true), Math.max(0, Number(settleMs) || 0));
      settleTimer.unref?.();
    };
    const armQuiet = () => {
      if (isOpencode) return;
      if (quietTimer) clearTimeout(quietTimer);
      quietTimer = setTimeout(armSettle, Math.max(50, quietMs));
      quietTimer.unref?.();
    };
    const tick = () => {
      if (done || settled) return;
      const now = Date.now();
      if (agentOutputReady(acc)) { armSettle(); return; }
      // opencode 系 TUI 初始化时可能长时间无输出（加载插件/MCP），不能按空闲超时提前写提示词，
      // 只认输入框就绪标记（或最终 timeoutMs 兜底）；普通 CLI 才用空闲超时兜底。
      if (!isOpencode && Number(idleMs) > 0 && now - lastDataAt >= Number(idleMs)) {
        logger?.warn?.(`[agent-ready] idle timeout session=${sessionId}`);
        finish(true);
      }
    };
    const onData = (s, chunk) => {
      if (!s || s.id !== sessionId) return;
      sawData = true;
      lastDataAt = Date.now();
      acc = (acc + String(chunk || '')).slice(-READY_BUF_MAX);
      if (settled) return;
      if (agentOutputReady(acc)) { armSettle(); return; }
      armQuiet();
    };
    cancelNow = () => finish(false);
    if (Number(timeoutMs) > 0) {
      maxTimer = setTimeout(() => finish(false, 'ready timeout'), Math.max(50, Number(timeoutMs)));
      maxTimer.unref?.();
    }
    if (Number(checkMs) > 0) {
      checkTimer = setInterval(tick, Math.max(10, Number(checkMs)));
      checkTimer.unref?.();
    }
    sessionManager.on?.('data', onData);
    if (acc) { sawData = true; armQuiet(); }
  });
  return { promise, cancel: () => cancelNow() };
}

// 一步完成后等待 Agent 回到可输入状态（只看调用之后的新输出，不读历史 ring）：
// - 新输出出现就绪提示且静置 settleMs；
// - 或新输出静默 quietMs；
// - 或达到 maxMs 兜底。
// 返回 { promise, cancel }：promise 为 null 表示非 Agent 会话，调用方可同步继续。
export function waitForAgentTurnReady(sessionManager, sessionId, {
  settleMs = DEFAULT_AGENT_READY_SETTLE_MS,
  quietMs = DEFAULT_AGENT_TURN_QUIET_MS,
  maxMs = DEFAULT_AGENT_TURN_MAX_MS,
  logger = null,
} = {}) {
  const session = sessionManager?.get?.(sessionId);
  if (!session || session.kind !== 'agent') return { promise: null, cancel() {} };
  let cancelNow = () => {};
  const promise = new Promise((resolve) => {
    let done = false;
    let settled = false;
    let settleTimer = null;
    let quietTimer = null;
    let maxTimer = null;
    const finish = (reason = '') => {
      if (done) return;
      done = true;
      if (settleTimer) clearTimeout(settleTimer);
      if (quietTimer) clearTimeout(quietTimer);
      if (maxTimer) clearTimeout(maxTimer);
      try { sessionManager.off?.('data', onData); } catch { /* ignore */ }
      if (reason) logger?.debug?.(`[agent-turn] ready by ${reason} session=${sessionId}`);
      resolve(true);
    };
    const armSettle = () => {
      if (settled || done) return;
      settled = true;
      if (quietTimer) { clearTimeout(quietTimer); quietTimer = null; }
      if (maxTimer) { clearTimeout(maxTimer); maxTimer = null; }
      settleTimer = setTimeout(() => finish('settle'), Math.max(0, Number(settleMs) || 0));
      settleTimer.unref?.();
    };
    const armQuiet = () => {
      if (settled || done) return;
      if (quietTimer) clearTimeout(quietTimer);
      quietTimer = setTimeout(() => finish('quiet'), Math.max(50, Number(quietMs) || 50));
      quietTimer.unref?.();
    };
    const onData = (s, chunk) => {
      if (!s || s.id !== sessionId || done) return;
      const clean = stripAnsi(String(chunk || ''));
      if (AGENT_TURN_READY_RE.test(clean)) armSettle();
      else armQuiet();
    };
    cancelNow = () => {
      if (done) return;
      done = true;
      if (settleTimer) clearTimeout(settleTimer);
      if (quietTimer) clearTimeout(quietTimer);
      if (maxTimer) clearTimeout(maxTimer);
      try { sessionManager.off?.('data', onData); } catch { /* ignore */ }
      resolve(false);
    };
    if (Number(maxMs) > 0) {
      maxTimer = setTimeout(() => finish('timeout'), Math.max(50, Number(maxMs)));
      maxTimer.unref?.();
    }
    armQuiet();
    sessionManager.on?.('data', onData);
  });
  return { promise, cancel: () => cancelNow() };
}
