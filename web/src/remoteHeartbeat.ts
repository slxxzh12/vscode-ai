export const CLIENT_HEARTBEAT_MIN_MS = 3 * 60 * 1000;
export const CLIENT_HEARTBEAT_MAX_MS = 5 * 60 * 1000;

export function randomHeartbeatDelay(rand: () => number = Math.random): number {
  const r = Number(rand());
  const v = Number.isFinite(r) ? Math.min(Math.max(r, 0), 1) : 0.5;
  return Math.round(CLIENT_HEARTBEAT_MIN_MS + v * (CLIENT_HEARTBEAT_MAX_MS - CLIENT_HEARTBEAT_MIN_MS));
}

interface HeartbeatDeps {
  fetchFn?: (url: string, init?: RequestInit) => Promise<unknown>;
  schedule?: (fn: () => void, ms: number) => unknown;
  cancel?: (handle: unknown) => void;
  rand?: () => number;
}

export function startClientHeartbeat({
  fetchFn = (url, init) => fetch(url, init),
  schedule = (fn, ms) => setTimeout(fn, ms),
  cancel = (handle) => clearTimeout(handle as ReturnType<typeof setTimeout>),
  rand = Math.random,
}: HeartbeatDeps = {}) {
  let timer: unknown = null;
  let stopped = true;

  async function tick() {
    if (stopped) return;
    try { await fetchFn('/api/remote/heartbeat', { cache: 'no-store' }); } catch { /* ignore */ }
    if (stopped) return;
    arm();
  }

  function arm() {
    timer = schedule(() => { timer = null; void tick(); }, randomHeartbeatDelay(rand));
  }

  return {
    start() {
      if (!stopped) return;
      stopped = false;
      void tick();
    },
    stop() {
      stopped = true;
      if (timer !== null) { cancel(timer); timer = null; }
    },
  };
}
