import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createSqliteDriver } from '../scheduler/queue/driver-sqlite.js';
import { createRepository } from '../scheduler/queue/repository.js';

async function setup() {
  const file = path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'qsql-')), 'void.db');
  const driver = await createSqliteDriver({ file });
  return { repo: createRepository(driver), driver };
}

function job(id, extra = {}) {
  return {
    jobId: id, parentJobId: null, topic: 'scheduler.jobs', groupName: 'default', taskId: 't1', partitionId: 0,
    uniqueKey: null, activeKey: null, classname: 'scheduler.task', methodName: 'shell',
    paramStr: '{}', result: null, status: 0, weight: 0, runtime: null, maxRunMilliSecond: 1000,
    createIP: 'a:1', workIP: null, traceId: id, createTime: 1, lastUpdateTime: 1,
    createMachineId: 'm1', onlyLocal: 0, ...extra,
  };
}

test('插入 / 领取 / 完成', async () => {
  const { repo, driver } = await setup();
  assert.deepEqual(await repo.insertJob(job('j1')), { ok: true });
  const claimed = await repo.claim({ topic: 'scheduler.jobs', partitionId: 0, machineId: 'm1', hostport: 'w:1', now: 2 });
  assert.equal(claimed.jobId, 'j1');
  assert.equal(claimed.status, 3);
  await repo.updateJob('j1', { status: 1, runtime: 9, workIP: 'w:1', lastUpdateTime: 9 });
  const got = await repo.getJob('j1');
  assert.equal(got.status, 1);
  assert.equal(got.runtime, 9);
  await driver.close();
});

test('activeKey 在排队和运行中保持唯一，完成后释放', async () => {
  const { repo, driver } = await setup();
  await repo.insertJob(job('j1', { uniqueKey: 'k', activeKey: 'k' }));
  assert.deepEqual(await repo.insertJob(job('j2', { uniqueKey: 'k', activeKey: 'k' })), { error: 'unique-conflict' });
  const claimed = await repo.claim({ topic: 'scheduler.jobs', partitionId: 0, machineId: 'm1', hostport: 'w:1', now: 2 });
  assert.equal(claimed.jobId, 'j1');
  assert.equal(claimed.activeKey, 'k');
  assert.deepEqual(await repo.insertJob(job('j3', { uniqueKey: 'k', activeKey: 'k' })), { error: 'unique-conflict' });
  await repo.updateJob('j1', { status: 1, activeKey: null });
  assert.deepEqual(await repo.insertJob(job('j4', { uniqueKey: 'k', activeKey: 'k' })), { ok: true });
  await driver.close();
});

test('onlyLocal 只允许创建机器领取', async () => {
  const { repo, driver } = await setup();
  await repo.insertJob(job('j1', { onlyLocal: 1, createMachineId: 'm1' }));
  assert.equal(await repo.claim({ topic: 'scheduler.jobs', partitionId: 0, machineId: 'm2', hostport: 'w2:1', now: 2 }), null);
  assert.equal((await repo.claim({ topic: 'scheduler.jobs', partitionId: 0, machineId: 'm1', hostport: 'w1:1', now: 2 })).jobId, 'j1');
  await driver.close();
});

test('列表 / 汇总 / 清理 / 配置 / worker', async () => {
  const { repo, driver } = await setup();
  await repo.insertJob(job('j1', { status: 1 }));
  await repo.insertJob(job('j2', { status: 2 }));
  await repo.insertJob(job('j3', { status: 0 }));
  assert.equal((await repo.listJobs({ limit: 10 })).length, 3);
  assert.equal((await repo.listJobs({ status: 0, limit: 10 })).length, 1);
  assert.equal((await repo.summary('scheduler.jobs')).queued, 1);
  assert.equal((await repo.deleteFinished({ topic: 'scheduler.jobs' })), 2);
  assert.equal((await repo.listJobs({ limit: 10 })).length, 1);
  await repo.setConfig('partitionCount', '16');
  assert.equal(await repo.getConfig('partitionCount'), '16');
  await repo.upsertWorker({ id: 'm1:scheduler.jobs', hostport: 'w:1', status: 1, lastUpdateTime: 5, partitionIds: '[0]', role: 'master', version: 'v', topic: 'scheduler.jobs' });
  assert.equal((await repo.listWorkers('scheduler.jobs'))[0].hostport, 'w:1');
  await driver.close();
});

test('列表按 createTime DESC, jobId DESC；summary 支持筛选', async () => {
  const { repo, driver } = await setup();
  await repo.insertJob(job('j_a', { createTime: 5, status: 0, partitionId: 1, taskId: 't1' }));
  await repo.insertJob(job('j_b', { createTime: 5, status: 0, partitionId: 0, taskId: 't2' }));
  await repo.insertJob(job('j_c', { createTime: 6, status: 1, partitionId: 0, taskId: 't1' }));
  assert.deepEqual((await repo.listJobs({ limit: 10 })).map((r) => r.jobId), ['j_c', 'j_b', 'j_a']);
  const queued = await repo.summary('scheduler.jobs', { status: 0 });
  assert.equal(queued.queued, 2);
  assert.equal(queued.total, 2);
  const p0 = await repo.summary('scheduler.jobs', { partitionId: 0 });
  assert.equal(p0.total, 2);
  await driver.close();
});

test('pipeline 筛选命中 codegen 与 groupName=pipeline 的作业，排除其他 shell', async () => {
  const { repo, driver } = await setup();
  await repo.insertJob(job('j_cg', { methodName: 'codegen' }));
  await repo.insertJob(job('j_scan', { methodName: 'shell', groupName: 'pipeline' }));
  await repo.insertJob(job('j_sh', { methodName: 'shell' }));
  const rows = await repo.listJobs({ pipeline: true, limit: 10 });
  assert.deepEqual(rows.map((r) => r.jobId).sort(), ['j_cg', 'j_scan']);
  assert.equal((await repo.summary('scheduler.jobs', { pipeline: true })).total, 2);
  await driver.close();
});

test('maxRunPerServer：同一台服务器同类任务达到上限时保持排队等待，不影响其他类型', async () => {
  const { repo, driver } = await setup();
  await repo.insertJob(job('j_cg1', { methodName: 'codegen', maxRunPerServer: 1, createTime: 1 }));
  await repo.insertJob(job('j_cg2', { methodName: 'codegen', maxRunPerServer: 1, createTime: 2 }));
  await repo.insertJob(job('j_sh', { methodName: 'shell', createTime: 3 }));
  const first = await repo.claim({ topic: 'scheduler.jobs', partitionId: 0, machineId: 'm1', hostport: 'w1:1', now: 10 });
  assert.equal(first.jobId, 'j_cg1');
  const second = await repo.claim({ topic: 'scheduler.jobs', partitionId: 0, machineId: 'm1', hostport: 'w1:1', now: 10 });
  assert.equal(second.jobId, 'j_sh');
  const third = await repo.claim({ topic: 'scheduler.jobs', partitionId: 0, machineId: 'm1', hostport: 'w1:1', now: 10 });
  assert.equal(third, null);
  assert.equal((await repo.getJob('j_cg2')).status, 0);
  // 另一台服务器仍可领取
  const other = await repo.claim({ topic: 'scheduler.jobs', partitionId: 0, machineId: 'm2', hostport: 'w2:1', now: 10 });
  assert.equal(other.jobId, 'j_cg2');
  await driver.close();
});

test('maxRunPerServer：急件通道同样遵守单机上限并保持排队', async () => {
  const { repo, driver } = await setup();
  await repo.insertJob(job('j_cg_run', { methodName: 'codegen', maxRunPerServer: 1, status: 3, workIP: 'w1:1' }));
  await repo.insertJob(job('j_cg_urgent', { methodName: 'codegen', maxRunPerServer: 1, weight: 800 }));
  assert.equal(await repo.claimUrgent({ topic: 'scheduler.jobs', machineId: 'm1', hostport: 'w1:1', now: 10, minWeight: 800 }), null);
  assert.equal((await repo.getJob('j_cg_urgent')).status, 0);
  const other = await repo.claimUrgent({ topic: 'scheduler.jobs', machineId: 'm2', hostport: 'w2:1', now: 10, minWeight: 800 });
  assert.equal(other.jobId, 'j_cg_urgent');
  await driver.close();
});

test('claim 排序 weight DESC, createTime ASC, lastUpdateTime ASC；且只领 createTime<=now', async () => {
  const { repo, driver } = await setup();
  await repo.insertJob(job('j1', { partitionId: 0, createTime: 1, lastUpdateTime: 5, weight: 0 }));
  await repo.insertJob(job('j2', { partitionId: 0, createTime: 1, lastUpdateTime: 1, weight: 0 }));
  await repo.insertJob(job('j3', { partitionId: 0, createTime: 2, weight: 5 }));
  const first = await repo.claim({ topic: 'scheduler.jobs', partitionId: 0, machineId: 'm1', hostport: 'w:1', now: 10 });
  assert.equal(first.jobId, 'j3');
  const second = await repo.claim({ topic: 'scheduler.jobs', partitionId: 0, machineId: 'm1', hostport: 'w:1', now: 10 });
  assert.equal(second.jobId, 'j2');
  const third = await repo.claim({ topic: 'scheduler.jobs', partitionId: 0, machineId: 'm1', hostport: 'w:1', now: 10 });
  assert.equal(third.jobId, 'j1');
  await repo.insertJob(job('j_future', { partitionId: 1, createTime: 100 }));
  assert.equal(await repo.claim({ topic: 'scheduler.jobs', partitionId: 1, machineId: 'm1', hostport: 'w:1', now: 50 }), null);
  assert.equal((await repo.claim({ topic: 'scheduler.jobs', partitionId: 1, machineId: 'm1', hostport: 'w:1', now: 100 })).jobId, 'j_future');
  await driver.close();
});

test('同一 traceId 串行：有运行中作业时后续不领取', async () => {
  const { repo, driver } = await setup();
  await repo.insertJob(job('a', { partitionId: 0, traceId: 'T', createTime: 1 }));
  await repo.insertJob(job('b', { partitionId: 1, traceId: 'T', createTime: 1 }));
  assert.equal((await repo.listJobs({ traceId: 'T', limit: 10 })).length, 2);
  assert.equal((await repo.claim({ topic: 'scheduler.jobs', partitionId: 0, machineId: 'm1', hostport: 'w:1', now: 10 })).jobId, 'a');
  assert.equal(await repo.claim({ topic: 'scheduler.jobs', partitionId: 1, machineId: 'm1', hostport: 'w:1', now: 10 }), null);
  await repo.updateJob('a', { status: 1, lastUpdateTime: 10 });
  assert.equal((await repo.claim({ topic: 'scheduler.jobs', partitionId: 1, machineId: 'm1', hostport: 'w:1', now: 10 })).jobId, 'b');
  await driver.close();
});

test('deleteExpired 只删已结束且 lastUpdateTime 超过保留期的作业', async () => {
  const { repo, driver } = await setup();
  await repo.insertJob(job('j1', { status: 1, lastUpdateTime: 100 }));
  await repo.insertJob(job('j2', { status: 1, lastUpdateTime: 500 }));
  await repo.insertJob(job('j3', { status: 0, lastUpdateTime: 100 }));
  await repo.insertJob(job('j4', { status: 2, lastUpdateTime: 400 }));
  assert.equal(await repo.deleteExpired({ topic: 'scheduler.jobs', before: 300 }), 1);
  assert.equal((await repo.listJobs({ limit: 10 })).length, 3);
  await driver.close();
});

test('rehash 保留合法手动 partition，非 JSON/越界回退哈希', async () => {
  const { repo, driver } = await setup();
  await repo.insertJob(job('j1', { status: 0, taskId: 't1', paramStr: JSON.stringify({ task: { partitionId: 3 } }) }));
  await repo.insertJob(job('j2', { status: 0, taskId: 't2', paramStr: 'not-json' }));
  await repo.insertJob(job('j3', { status: 0, taskId: 't3', paramStr: JSON.stringify({ task: { partitionId: 99 } }) }));
  await repo.insertJob(job('j4', { status: 0, taskId: 't4', paramStr: JSON.stringify({ task: { partitionId: null } }) }));
  await repo.rehash('scheduler.jobs', 4, () => 1);
  assert.equal((await repo.getJob('j1')).partitionId, 3);
  assert.equal((await repo.getJob('j2')).partitionId, 1);
  assert.equal((await repo.getJob('j3')).partitionId, 1);
  assert.equal((await repo.getJob('j4')).partitionId, 1);
  await driver.close();
});

test('claimUrgent: cross-partition weight>=minWeight, respects onlyLocal/traceId/createTime, conditional claim', async () => {
  const { repo, driver } = await setup();
  await repo.insertJob(job('low', { partitionId: 5, weight: 300, traceId: 'LOW' }));
  await repo.insertJob(job('highA', { partitionId: 7, weight: 800, traceId: 'A', onlyLocal: 1, createMachineId: 'm1' }));
  await repo.insertJob(job('highB', { partitionId: 9, weight: 900, traceId: 'B', createMachineId: 'm2' }));
  await repo.insertJob(job('highB2', { partitionId: 3, weight: 800, traceId: 'B', createMachineId: 'm2' }));
  await repo.insertJob(job('future', { partitionId: 1, weight: 800, traceId: 'F', createTime: 100 }));
  const w = { machineId: 'm1', hostport: 'w:1' };
  const first = await repo.claimUrgent({ topic: 'scheduler.jobs', ...w, now: 10 });
  assert.equal(first.jobId, 'highB');
  assert.equal(first.status, 3);
  assert.equal(await repo.claimUrgent({ topic: 'scheduler.jobs', machineId: 'm2', hostport: 'w:2', now: 10 }), null);
  const second = await repo.claimUrgent({ topic: 'scheduler.jobs', ...w, now: 10 });
  assert.equal(second.jobId, 'highA');
  assert.equal(await repo.claimUrgent({ topic: 'scheduler.jobs', ...w, now: 10 }), null);
  await repo.updateJob('highB', { status: 1, lastUpdateTime: 10 });
  assert.equal((await repo.claimUrgent({ topic: 'scheduler.jobs', ...w, now: 10 })).jobId, 'highB2');
  await repo.updateJob('highB2', { status: 1, lastUpdateTime: 10 });
  assert.equal((await repo.claimUrgent({ topic: 'scheduler.jobs', ...w, now: 100 })).jobId, 'future');
  assert.equal(await repo.claimUrgent({ topic: 'scheduler.jobs', ...w, now: 100 }), null);
  assert.equal(await repo.claimUrgent({ topic: 'scheduler.jobs', ...w, now: 100, minWeight: null }), null);
  assert.equal((await repo.claimUrgent({ topic: 'scheduler.jobs', ...w, now: 100, minWeight: '300' })).jobId, 'low');
  await driver.close();
});

test('claim / claimUrgent conditional UPDATE returns null when changes=0', async () => {
  const row = {
    jobId: 'j_lost', topic: 'scheduler.jobs', partitionId: 0, status: 0, weight: 900,
    traceId: 'T', onlyLocal: 0, createMachineId: 'm1', createTime: 1, lastUpdateTime: 1,
  };
  const stub = {
    transaction: async (fn) => fn({
      query: async () => [row],
      run: async () => ({ changes: 0 }),
    }),
  };
  const repo = createRepository(stub);
  assert.equal(await repo.claim({ topic: 'scheduler.jobs', partitionId: 0, machineId: 'm1', hostport: 'w:1', now: 10 }), null);
  assert.equal(await repo.claimUrgent({ topic: 'scheduler.jobs', machineId: 'm1', hostport: 'w:1', now: 10 }), null);
});
