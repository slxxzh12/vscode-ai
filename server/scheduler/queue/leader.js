import { assignPartitions } from './partition.js';

export const LEADER_HEARTBEAT_MS = 15000;
export const LEADER_LEASE_MS = 45000;

function parseIds(raw) {
  if (Array.isArray(raw)) return raw.filter((v) => Number.isInteger(v));
  if (typeof raw !== 'string' || !raw.trim()) return [];
  try {
    const arr = JSON.parse(raw);
    return Array.isArray(arr) ? arr.filter((v) => Number.isInteger(v)) : [];
  } catch { return []; }
}

export function createLeaderElector({
  repo, topic, count = 16, now = () => Date.now(),
  heartbeatMs = LEADER_HEARTBEAT_MS, leaseMs = LEADER_LEASE_MS, logger = console,
}) {
  let timer = null;
  let running = false;
  let selfRef = null;
  let leaderState = false;

  async function tick(opts = {}) {
    const self = opts.self || selfRef;
    if (!self) return { leader: false, partitions: [] };
    selfRef = self;
    const at = now();
    const partitionCount = Number(opts.count) > 0 ? Number(opts.count) : count;
    await repo.upsertWorker({
      id: self.id, hostport: self.hostport, status: 1, lastUpdateTime: at,
      role: self.role, version: self.version || null, topic,
    });
    const expireAt = at + leaseMs;
    let isLeader = false;
    try {
      isLeader = await repo.renewLeader(topic, self.id, self.hostport, at, expireAt);
      if (!isLeader) isLeader = await repo.takeoverLeader(topic, self.id, self.hostport, at, expireAt);
    } catch (e) {
      logger?.warn?.('scheduler leader election failed', (e && e.message) || e);
      isLeader = false;
    }
    if (isLeader !== leaderState) {
      leaderState = isLeader;
      opts.onLeader?.(isLeader);
    }
    let mine = [];
    if (isLeader) {
      let stale = [];
      try { stale = await repo.listStaleWorkers(topic, at - leaseMs); } catch (e) {
        logger?.warn?.('scheduler list stale workers failed', (e && e.message) || e);
      }
      for (const w of stale) {
        if (w.id === self.id) continue;
        try {
          const requeued = await repo.requeueRunningByWorker(topic, w.hostport, at);
          await repo.deleteWorker(w.id);
          opts.onOffline?.(w, requeued);
        } catch (e) {
          logger?.warn?.('scheduler remove offline worker failed', (e && e.message) || e);
        }
      }
      try {
        if (typeof repo.deleteOfflineWorkers === 'function') await repo.deleteOfflineWorkers(topic, at - leaseMs);
      } catch (e) {
        logger?.warn?.('scheduler cleanup offline workers failed', (e && e.message) || e);
      }
      try {
        const workers = await repo.listWorkers(topic);
        const online = workers.filter((w) => w.status === 1).map((w) => w.id);
        const map = assignPartitions(online, partitionCount);
        for (const id of online) await repo.setWorkerPartitions(id, JSON.stringify(map.get(id) || []));
        mine = map.get(self.id) || [];
      } catch (e) {
        logger?.warn?.('scheduler partition assign failed', (e && e.message) || e);
      }
      try { opts.onCleanup?.(); } catch (e) {
        logger?.warn?.('scheduler leader cleanup failed', (e && e.message) || e);
      }
    } else {
      try {
        const workers = await repo.listWorkers(topic);
        const row = workers.find((w) => w.id === self.id);
        mine = parseIds(row && row.partitionIds);
      } catch { mine = []; }
    }
    opts.onPartitions?.(mine);
    return { leader: isLeader, partitions: mine };
  }

  function start(opts = {}) {
    if (timer) return;
    selfRef = opts.self || selfRef;
    const run = () => {
      if (running) return;
      running = true;
      tick(opts)
        .catch((e) => logger?.error?.('scheduler worker tick failed', e))
        .finally(() => { running = false; });
    };
    run();
    timer = setInterval(run, heartbeatMs);
    timer.unref?.();
  }

  async function list() {
    const at = now();
    const workers = await repo.listWorkers(topic);
    return workers.map((w) => ({ ...w, online: w.status === 1 && w.lastUpdateTime >= at - leaseMs }));
  }

  async function getLeader() {
    if (typeof repo.getLeader !== 'function') return null;
    const row = await repo.getLeader(topic);
    if (!row || !row.leaderId) return null;
    if (Number(row.expireAt || 0) < now()) return null;
    return {
      leaderId: row.leaderId,
      hostport: row.hostport,
      epoch: Number(row.epoch) || 0,
      since: row.since == null ? null : Number(row.since),
      lastHeartbeat: row.lastHeartbeat == null ? null : Number(row.lastHeartbeat),
      expireAt: Number(row.expireAt) || 0,
      isSelf: !!(selfRef && row.leaderId === selfRef.id),
    };
  }

  function stop() { if (timer) { clearInterval(timer); timer = null; } }

  return { start, stop, tick, list, getLeader, isLeader: () => leaderState };
}
