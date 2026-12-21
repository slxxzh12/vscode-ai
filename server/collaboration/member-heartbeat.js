import { COLLAB_HEARTBEAT_MIN_MS, COLLAB_HEARTBEAT_MAX_MS } from '@devflow/shared/collab';

// 随机心跳间隔：5-10 分钟之间均匀随机
export function randomHeartbeatDelay(rand = Math.random) {
  const r = Number(rand());
  const v = Number.isFinite(r) ? Math.min(Math.max(r, 0), 1) : 0.5;
  return Math.round(COLLAB_HEARTBEAT_MIN_MS + v * (COLLAB_HEARTBEAT_MAX_MS - COLLAB_HEARTBEAT_MIN_MS));
}

// 接入 Server 后定时（随机 5-10 分钟）向 Server 发送心跳，启动时立即发一次
export function createMemberHeartbeat({ engine, logger = console, rand = Math.random, schedule = setTimeout, cancel = clearTimeout } = {}) {
  let timer = null;
  let stopped = true;
  async function tick() {
    if (stopped) return;
    try { await engine?.sendHeartbeats?.(); }
    catch (e) { logger?.warn?.('member heartbeat failed', (e && e.message) || e); }
    if (stopped) return;
    arm();
  }
  function arm() {
    timer = schedule(() => { timer = null; void tick(); }, randomHeartbeatDelay(rand));
    if (timer && typeof timer.unref === 'function') timer.unref();
  }
  return {
    start() {
      if (!stopped) return;
      stopped = false;
      void tick();
    },
    stop() {
      stopped = true;
      if (timer) { cancel(timer); timer = null; }
    },
  };
}
