import test from 'node:test';
import assert from 'node:assert/strict';
import { createLeaderElector } from '../scheduler/queue/leader.js';

function fakeRepo(seedWorkers = [], seedJobs = []) {
  const workers = new Map(seedWorkers.map((w) => [w.id, { ...w }]));
  const leaders = new Map();
  const jobs = new Map(seedJobs.map((j) => [j.jobId, { ...j }]));
  return {
    workers, leaders, jobs,
    async upsertWorker(w) {
      const prev = workers.get(w.id) || {};
      workers.set(w.id, { ...prev, ...w });
    },
    async listWorkers(topic) {
      return [...workers.values()].filter((w) => !topic || w.topic === topic)
        .map((w) => ({ ...w })).sort((a, b) => String(a.id).localeCompare(String(b.id)));
    },
    async setWorkerPartitions(id, ids) {
      const w = workers.get(id);
      if (w) w.partitionIds = ids;
    },
    async listStaleWorkers(topic, cutoff) {
      return [...workers.values()].filter((w) => w.topic === topic && w.status === 1 && w.lastUpdateTime < cutoff)
        .map((w) => ({ ...w })).sort((a, b) => String(a.id).localeCompare(String(b.id)));
    },
    async deleteWorker(id) { return workers.delete(id) ? 1 : 0; },
    async deleteOfflineWorkers(topic, cutoff) {
      let n = 0;
      for (const [id, w] of [...workers.entries()]) {
        if (w.topic !== topic || w.status === 1 || Number(w.lastUpdateTime) >= cutoff) continue;
        workers.delete(id); n += 1;
      }
      return n;
    },
    async requeueRunningByWorker(topic, hostport, now) {
      let n = 0;
      for (const j of jobs.values()) {
        if (j.topic !== topic || j.status !== 3 || j.workIP !== hostport) continue;
        j.status = 0; j.workIP = null; j.startTime = null; j.activeKey = j.uniqueKey; j.lastUpdateTime = now;
        n += 1;
      }
      return n;
    },
    async getLeader(k) { return leaders.get(k) ? { ...leaders.get(k) } : null; },
    async renewLeader(k, leaderId, hostport, now, expireAt) {
      const r = leaders.get(k);
      if (!r || r.leaderId !== leaderId) return false;
      r.hostport = hostport; r.lastHeartbeat = now; r.expireAt = expireAt;
      return true;
    },
    async takeoverLeader(k, leaderId, hostport, now, expireAt) {
      const r = leaders.get(k);
      if (r) {
        if (Number(r.expireAt) > Number(now)) return false;
        r.leaderId = leaderId; r.hostport = hostport; r.epoch = Number(r.epoch || 0) + 1;
        r.since = now; r.lastHeartbeat = now; r.expireAt = expireAt;
        return true;
      }
      leaders.set(k, { k, leaderId, hostport, epoch: 1, since: now, lastHeartbeat: now, expireAt });
      return true;
    },
  };
}

test('首个节点自选 Leader 并按在线机器均分 partition', async () => {
  const repo = fakeRepo([
    { id: 'a', hostport: 'a:1', status: 1, lastUpdateTime: 100, topic: 'scheduler.jobs' },
    { id: 'b', hostport: 'b:1', status: 1, lastUpdateTime: 100, topic: 'scheduler.jobs' },
  ]);
  const got = [];
  const cleans = [];
  const reg = createLeaderElector({ repo, topic: 'scheduler.jobs', count: 4, now: () => 100, leaseMs: 30 });
  const r = await reg.tick({
    self: { id: 'a', hostport: 'a:1', role: 'master', version: 'v' },
    onPartitions: (ids) => got.push(ids),
    onCleanup: () => cleans.push(1),
  });
  assert.equal(r.leader, true);
  assert.deepEqual(got.at(-1), [0, 2]);
  assert.equal(repo.workers.get('a').partitionIds, '[0,2]');
  assert.equal(repo.workers.get('b').partitionIds, '[1,3]');
  assert.equal(cleans.length, 1);
  const leader = await reg.getLeader();
  assert.equal(leader.leaderId, 'a');
  assert.equal(leader.epoch, 1);
});

test('非 Leader 抢主失败：不写分配、不清理、读取自己的分区', async () => {
  const repo = fakeRepo([
    { id: 'a', hostport: 'a:1', status: 1, lastUpdateTime: 100, topic: 'scheduler.jobs' },
    { id: 'b', hostport: 'b:1', status: 1, lastUpdateTime: 100, topic: 'scheduler.jobs' },
  ]);
  let t = 100;
  const regA = createLeaderElector({ repo, topic: 'scheduler.jobs', count: 4, now: () => t, leaseMs: 30 });
  await regA.tick({ self: { id: 'a', hostport: 'a:1', role: 'master' } });
  const got = [];
  const cleans = [];
  const regB = createLeaderElector({ repo, topic: 'scheduler.jobs', count: 4, now: () => t, leaseMs: 30 });
  t = 110;
  const r = await regB.tick({
    self: { id: 'b', hostport: 'b:1', role: 'worker' },
    onPartitions: (ids) => got.push(ids),
    onCleanup: () => cleans.push(1),
  });
  assert.equal(r.leader, false);
  assert.deepEqual(got.at(-1), [1, 3]);
  assert.equal(cleans.length, 0);
  assert.equal((await repo.getLeader('scheduler.jobs')).leaderId, 'a');
});

test('Leader 续租不换主；租约到期后其他节点接管并 epoch+1', async () => {
  const repo = fakeRepo([
    { id: 'a', hostport: 'a:1', status: 1, lastUpdateTime: 100, topic: 'scheduler.jobs' },
    { id: 'b', hostport: 'b:1', status: 1, lastUpdateTime: 100, topic: 'scheduler.jobs' },
  ]);
  let t = 100;
  const regA = createLeaderElector({ repo, topic: 'scheduler.jobs', count: 4, now: () => t, leaseMs: 30 });
  const selfA = { id: 'a', hostport: 'a:1', role: 'master' };
  await regA.tick({ self: selfA });
  t = 120;
  await regA.tick({ self: selfA });
  assert.equal((await repo.getLeader('scheduler.jobs')).epoch, 1);

  t = 160;
  const got = [];
  const regB = createLeaderElector({ repo, topic: 'scheduler.jobs', count: 4, now: () => t, leaseMs: 30 });
  const r = await regB.tick({ self: { id: 'b', hostport: 'b:1', role: 'worker' }, onPartitions: (ids) => got.push(ids) });
  assert.equal(r.leader, true);
  assert.equal((await repo.getLeader('scheduler.jobs')).leaderId, 'b');
  assert.equal((await repo.getLeader('scheduler.jobs')).epoch, 2);
  assert.deepEqual(got.at(-1), [0, 1, 2, 3]);
  assert.equal(repo.workers.has('a'), false, '离线机器行应被删除');
});

test('踢出离线机器：先退回其 RUNNING 作业再删除行，分区回收给在线机器', async () => {
  const repo = fakeRepo(
    [
      { id: 'a', hostport: 'a:1', status: 1, lastUpdateTime: 100, topic: 'scheduler.jobs' },
      { id: 'b', hostport: 'b:1', status: 1, lastUpdateTime: 1, topic: 'scheduler.jobs' },
      { id: 'c', hostport: 'c:1', status: 1, lastUpdateTime: 1, topic: 'scheduler.jobs' },
    ],
    [
      { jobId: 'j_b', topic: 'scheduler.jobs', status: 3, workIP: 'b:1', uniqueKey: 'k1', activeKey: 'k1', startTime: 50 },
      { jobId: 'j_a', topic: 'scheduler.jobs', status: 3, workIP: 'a:1', uniqueKey: 'k2', activeKey: 'k2', startTime: 50 },
    ],
  );
  const got = [];
  const offline = [];
  const reg = createLeaderElector({ repo, topic: 'scheduler.jobs', count: 4, now: () => 100, leaseMs: 30 });
  const r = await reg.tick({
    self: { id: 'a', hostport: 'a:1', role: 'master' },
    onPartitions: (ids) => got.push(ids),
    onOffline: (w, n) => offline.push([w.id, n]),
  });
  assert.equal(r.leader, true);
  assert.deepEqual(got.at(-1), [0, 1, 2, 3]);
  assert.equal(repo.workers.has('b'), false);
  assert.equal(repo.workers.has('c'), false);
  assert.deepEqual(offline.sort((x, y) => x[0].localeCompare(y[0])), [['b', 1], ['c', 0]]);
  assert.equal(repo.jobs.get('j_b').status, 0);
  assert.equal(repo.jobs.get('j_b').workIP, null);
  assert.equal(repo.jobs.get('j_b').activeKey, 'k1');
  assert.equal(repo.jobs.get('j_a').status, 3, '不影响在线机器运行中的作业');
});

test('Leader 定期清理历史遗留的离线执行机行，保留在线行', async () => {
  const repo = fakeRepo([
    { id: 'a', hostport: 'a:1', status: 1, lastUpdateTime: 100, topic: 'scheduler.jobs' },
    { id: 'old1', hostport: 'a:1', status: 0, lastUpdateTime: 1, topic: 'scheduler.jobs' },
    { id: 'old2', hostport: 'a:1', status: 0, lastUpdateTime: 1, topic: 'scheduler.jobs' },
    { id: 'fresh', hostport: 'a:1', status: 0, lastUpdateTime: 95, topic: 'scheduler.jobs' },
  ]);
  const reg = createLeaderElector({ repo, topic: 'scheduler.jobs', count: 4, now: () => 100, leaseMs: 30 });
  await reg.tick({ self: { id: 'a', hostport: 'a:1', role: 'master' } });
  assert.equal(repo.workers.has('a'), true);
  assert.equal(repo.workers.has('old1'), false);
  assert.equal(repo.workers.has('old2'), false);
  assert.equal(repo.workers.has('fresh'), true, '未过期的离线行暂不删除');
});

test('失去租约的旧 Leader 当轮不执行 Leader 职责', async () => {
  const repo = fakeRepo([
    { id: 'a', hostport: 'a:1', status: 1, lastUpdateTime: 100, topic: 'scheduler.jobs' },
  ]);
  let t = 100;
  const reg = createLeaderElector({ repo, topic: 'scheduler.jobs', count: 4, now: () => t, leaseMs: 30 });
  await reg.tick({ self: { id: 'a', hostport: 'a:1', role: 'master' } });
  assert.equal(reg.isLeader(), true);
  const leader = repo.leaders.get('scheduler.jobs');
  leader.expireAt = 200;
  leader.leaderId = 'z';
  t = 120;
  let cleans = 0;
  const r = await reg.tick({
    self: { id: 'a', hostport: 'a:1', role: 'master' },
    onCleanup: () => { cleans += 1; },
  });
  assert.equal(r.leader, false);
  assert.equal(reg.isLeader(), false);
  assert.equal(cleans, 0);
});
