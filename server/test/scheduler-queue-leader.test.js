import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createSqliteDriver } from '../scheduler/queue/driver-sqlite.js';
import { createRepository } from '../scheduler/queue/repository.js';
import { createLeaderElector } from '../scheduler/queue/leader.js';

async function setup() {
  const file = path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'qleader-')), 'void.db');
  const driver = await createSqliteDriver({ file });
  return { repo: createRepository(driver), driver };
}

function job(id, extra = {}) {
  return {
    jobId: id, parentJobId: null, topic: 'scheduler.jobs', groupName: 'default', taskId: 't1', partitionId: 0,
    uniqueKey: id, activeKey: id, classname: 'scheduler.task', methodName: 'shell',
    paramStr: '{}', result: null, status: 3, weight: 0, runtime: null, maxRunMilliSecond: 1000,
    createIP: 'a:1', workIP: 'b:1', traceId: id, createTime: 1, lastUpdateTime: 1,
    createMachineId: 'm1', onlyLocal: 0, ...extra,
  };
}

test('选主表：无行时抢占成功、续租命中、未过期不可抢占、过期后换主 epoch+1', async () => {
  const { repo, driver } = await setup();
  assert.equal(await repo.getLeader('scheduler.jobs'), null);
  assert.equal(await repo.takeoverLeader('scheduler.jobs', 'a', 'a:1', 100, 145), true);
  let row = await repo.getLeader('scheduler.jobs');
  assert.equal(row.leaderId, 'a');
  assert.equal(Number(row.epoch), 1);
  assert.equal(await repo.takeoverLeader('scheduler.jobs', 'b', 'b:1', 120, 165), false);
  assert.equal(await repo.renewLeader('scheduler.jobs', 'a', 'a:1', 120, 165), true);
  assert.equal(await repo.renewLeader('scheduler.jobs', 'b', 'b:1', 120, 165), false);
  assert.equal(await repo.takeoverLeader('scheduler.jobs', 'b', 'b:1', 166, 211), true);
  row = await repo.getLeader('scheduler.jobs');
  assert.equal(row.leaderId, 'b');
  assert.equal(Number(row.epoch), 2);
  await driver.close();
});

test('离线机器：listStaleWorkers + requeueRunningByWorker + deleteWorker', async () => {
  const { repo, driver } = await setup();
  await repo.upsertWorker({ id: 'a', hostport: 'a:1', status: 1, lastUpdateTime: 100, role: 'master', topic: 'scheduler.jobs' });
  await repo.upsertWorker({ id: 'b', hostport: 'b:1', status: 1, lastUpdateTime: 10, role: 'worker', topic: 'scheduler.jobs' });
  await repo.insertJob(job('j_b', { workIP: 'b:1' }));
  await repo.insertJob(job('j_a', { workIP: 'a:1' }));
  await repo.insertJob(job('j_done', { status: 1, workIP: 'b:1' }));
  const stale = await repo.listStaleWorkers('scheduler.jobs', 50);
  assert.deepEqual(stale.map((w) => w.id), ['b']);
  const requeued = await repo.requeueRunningByWorker('scheduler.jobs', 'b:1', 200);
  assert.equal(requeued, 1);
  const jb = await repo.getJob('j_b');
  assert.equal(jb.status, 0);
  assert.equal(jb.workIP, null);
  assert.equal(jb.startTime, null);
  assert.equal(jb.activeKey, 'j_b');
  assert.equal((await repo.getJob('j_a')).status, 3);
  assert.equal((await repo.getJob('j_done')).status, 1);
  assert.equal(await repo.deleteWorker('b'), 1);
  assert.deepEqual((await repo.listWorkers('scheduler.jobs')).map((w) => w.id), ['a']);
  await driver.close();
});

test('离线历史执行机：deleteOfflineWorkers 按 topic 与超时时间清理 status=0 行', async () => {
  const { repo, driver } = await setup();
  await repo.upsertWorker({ id: 'a', hostport: 'a:1', status: 1, lastUpdateTime: 100, role: 'master', topic: 'scheduler.jobs' });
  await repo.upsertWorker({ id: 'old', hostport: 'a:1', status: 0, lastUpdateTime: 10, role: 'master', topic: 'scheduler.jobs' });
  await repo.upsertWorker({ id: 'other', hostport: 'a:1', status: 0, lastUpdateTime: 10, role: 'master', topic: 'other.topic' });
  assert.equal(await repo.deleteOfflineWorkers('scheduler.jobs', 50), 1);
  assert.deepEqual((await repo.listWorkers('scheduler.jobs')).map((w) => w.id), ['a']);
  assert.deepEqual((await repo.listWorkers('other.topic')).map((w) => w.id), ['other']);
  await driver.close();
});

test('SQLite 集成：两个选举器竞争只有一个 Leader，Leader 均分分区', async () => {
  const { repo, driver } = await setup();
  const selfA = { id: 'a:scheduler.jobs', hostport: '10.0.0.1:22222', role: 'master', version: 'v' };
  const selfB = { id: 'b:scheduler.jobs', hostport: '10.0.0.2:22222', role: 'worker', version: 'v' };
  let t = 1000;
  const regA = createLeaderElector({ repo, topic: 'scheduler.jobs', count: 4, now: () => t, leaseMs: 300 });
  const regB = createLeaderElector({ repo, topic: 'scheduler.jobs', count: 4, now: () => t, leaseMs: 300 });
  const gotA = [];
  const gotB = [];
  await repo.upsertWorker({ id: selfB.id, hostport: selfB.hostport, status: 1, lastUpdateTime: t, role: 'worker', version: 'v', topic: 'scheduler.jobs' });
  const ra = await regA.tick({ self: selfA, onPartitions: (ids) => gotA.push(ids) });
  const rb = await regB.tick({ self: selfB, onPartitions: (ids) => gotB.push(ids) });
  assert.equal(ra.leader, true);
  assert.equal(rb.leader, false);
  assert.deepEqual(gotA.at(-1), [0, 2]);
  assert.deepEqual(gotB.at(-1), [1, 3]);
  const leader = await regA.getLeader();
  assert.equal(leader.leaderId, selfA.id);
  assert.equal(leader.isSelf, true);
  await driver.close();
});
