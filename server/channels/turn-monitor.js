// 通道任务公共监控：周期性扫描 pending/running 的通道消息，
// 对失去当前轮监听（如服务重启）但会话仍在的任务继续跟踪输出、提取最终回复并回写消息；
// 会话空闲过久时自动补发本轮提示词让 Agent 继续，超时才标记失败。
export function createTurnMonitor({
  store,
  sessionManager,
  isHandled = () => false,
  parseReply,
  completeMessage,
  buildPrompt,
  onResend,
  markFailed,
  log = () => {},
  intervalMs = 3000,
  resendAfterMs = 20000,
  idleFailMs = 180000,
  sessionGraceMs = 30000,
  maxWatchMs = 30 * 60 * 1000,
} = {}) {
  const states = new Map();
  let timer = null;
  let started = false;
  let scanning = false;

  function dropStale(existing) {
    for (const id of [...states.keys()]) if (!existing.has(id)) states.delete(id);
  }

  function scan() {
    if (scanning || !store || typeof store.listMessages !== 'function') return;
    scanning = true;
    try {
      const items = store.listMessages({ limit: 2000 }).filter((m) => m && (m.status === 'pending' || m.status === 'running'));
      const existing = new Set(items.map((m) => m.id));
      dropStale(existing);
      const now = Date.now();
      for (const m of items) {
        if (isHandled(m)) { states.delete(m.id); continue; }
        let st = states.get(m.id);
        if (!st) {
          st = { firstSeenAt: now, lastActivityAt: now, lastLen: -1, resent: false };
          states.set(m.id, st);
        }
        const failNow = (reason) => {
          states.delete(m.id);
          try { markFailed ? markFailed(m, reason) : store.updateMessage(m.id, { status: 'failed', answer: reason, repliedAt: Date.now() }); } catch { /* ignore */ }
        };
        const marker = String(m.marker || '').trim();
        if (!marker) {
          // 旧消息无 marker：等会话恢复宽限期后仍无法核对，按失败兜底
          if (now - st.firstSeenAt >= sessionGraceMs) failNow('interrupted');
          continue;
        }
        const live = m.sessionId && sessionManager && typeof sessionManager.get === 'function' ? sessionManager.get(m.sessionId) : null;
        if (!live || live.alive === false) {
          if (now - st.firstSeenAt >= sessionGraceMs) failNow('interrupted');
          continue;
        }
        const raw = String(live.ring?.content || '');
        if (raw.length !== st.lastLen) {
          st.lastLen = raw.length;
          st.lastActivityAt = now;
        }
        const parsed = typeof parseReply === 'function' ? parseReply(raw, marker) : null;
        if (parsed) {
          states.delete(m.id);
          try { void completeMessage(m, parsed); } catch { /* ignore */ }
          continue;
        }
        if (now - st.firstSeenAt >= maxWatchMs) { failNow('interrupted'); continue; }
        if (!st.resent && resendAfterMs > 0 && now - st.lastActivityAt >= resendAfterMs) {
          const prompt = typeof buildPrompt === 'function' ? buildPrompt(m, marker) : '';
          if (prompt && typeof onResend === 'function') {
            st.resent = true;
            st.lastActivityAt = now;
            try { onResend(m, prompt); } catch { /* ignore */ }
            log(m.channel, 'warn', `session ${m.sessionId} idle ${Math.round(resendAfterMs / 1000)}s, resend interrupted prompt`);
          }
        }
        if (now - st.lastActivityAt >= idleFailMs) {
          failNow('interrupted');
        }
      }
    } finally {
      scanning = false;
    }
  }

  function start() {
    if (started) return;
    started = true;
    scan();
    timer = setInterval(scan, Math.max(500, Number(intervalMs) || 3000));
    timer.unref?.();
  }

  function stop() {
    started = false;
    if (timer) { clearInterval(timer); timer = null; }
    states.clear();
  }

  return { start, stop, scan, started: () => started };
}
