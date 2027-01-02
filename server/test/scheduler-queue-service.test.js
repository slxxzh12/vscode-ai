import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createSqliteDriver } from '../scheduler/queue/driver-sqlite.js';
import { createRepository } from '../scheduler/queue/repository.js';
import { createQueueService, buildSnapshot } from '../scheduler/queue/service.js';
import { hashPartition } from '../scheduler/queue/partition.js';

const task = {
  id: 't1', name: 'scan', type: 'shell', command: 'echo', enabled: true,
  approvalRequired: false, onlyLocal: false, uniqueKey: null, weight: 0,
  schedule: { mode: 'interval', interval: { every: 1, unit: 'hour' } },
};

async function setup() {
  const file = path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'qsvc-')), 'void.db');
  const driver = await createSqliteDriver({ file });
  const repo = createRepository(driver);
  let t = 1000;
  const svc = createQueueService({ repo, now: () => t, topic: 'scheduler.jobs' });
  return { svc, repo, driver, tick: (n = 1) => { t += n; } };
}

test('buildSnapshot 保留 init 任务参数', () => {
  const initTask = {
    id: 'wpi_1', name: 'init', type: 'init', enabled: true, once: true,
    init: { base: 'C:/docs-repo' },
    schedule: { mode: 'interval', interval: { every: 365, unit: 'day' } },
  };
  const snap = buildSnapshot(initTask, 'manual', null, null);
  assert.equal(snap.task.type, 'init');
  assert.equal(snap.task.once, true);
  assert.deepEqual(snap.task.init, { base: 'C:/docs-repo' });
});

test('定时入队：排队状态、快照、partition', async () => {
  const { svc, driver } = await setup();
  const r = await svc.enqueueTask(task, { trigger: 'schedule', scheduledAt: 1000, createMachineId: 'm1', createIP: 'h:1' });
  assert.equal(r.job.status, 0);
  assert.equal(r.job.methodName, 'shell');
  const snap = JSON.parse(r.job.paramStr);
  assert.equal(snap.task.id, 't1');
  assert.equal(snap.trigger, 'schedule');
  await driver.close();
});

test('需审批任务进入待审时也占用 activeKey；批准后保持 activeKey', async () => {
  const { svc, driver } = await setup();
  const t2 = { ...task, approvalRequired: true, uniqueKey: 'k1' };
  const { job } = await svc.enqueueTask(t2, { trigger: 'schedule', createMachineId: 'm1' });
  assert.equal(job.status, 4);
  assert.equal(job.activeKey, 'k1');
  assert.equal((await svc.enqueueTask(t2, { trigger: 'schedule', createMachineId: 'm1' })).error, 'unique-conflict');
  const ok = await svc.approve(job.jobId);
  assert.equal(ok.job.status, 0);
  assert.equal(ok.job.activeKey, 'k1');
  assert.equal((await svc.enqueueTask(t2, { trigger: 'schedule', createMachineId: 'm1' })).error, 'unique-conflict');
  await driver.close();
});

test('uniqueKey 在排队和运行中都阻止重复入队，完成后释放', async () => {
  const { svc, driver } = await setup();
  const t2 = { ...task, uniqueKey: 'same' };
  const first = (await svc.enqueueTask(t2, { trigger: 'schedule' })).job;
  assert.equal(first.activeKey, 'same');
  assert.equal((await svc.enqueueTask(t2, { trigger: 'schedule' })).error, 'unique-conflict');
  const claimed = await svc.claim({ partitionId: first.partitionId, worker: { id: 'm1:scheduler.jobs', hostport: 'w:1', machineId: 'm1' } });
  assert.equal(claimed.jobId, first.jobId);
  assert.equal(claimed.activeKey, 'same');
  assert.equal((await svc.enqueueTask(t2, { trigger: 'schedule' })).error, 'unique-conflict');
  await svc.complete(first.jobId, { status: 1, runtime: 1, workIP: 'w:1', result: {} });
  const next = await svc.enqueueTask(t2, { trigger: 'schedule' });
  assert.ok(next.job);
  assert.equal(next.job.activeKey, 'same');
  await driver.close();
});

test('领取 → 完成 → 失败重试生成子作业', async () => {
  const { svc, driver } = await setup();
  const { job } = await svc.enqueueTask(task, { trigger: 'schedule' });
  const claimed = await svc.claim({ partitionId: job.partitionId, worker: { id: 'm1:scheduler.jobs', hostport: 'w:1', machineId: 'm1' } });
  assert.equal(claimed.jobId, job.jobId);
  await svc.complete(job.jobId, { status: 2, runtime: 5, workIP: 'w:1', result: { error: 'boom', reason: 'failed' } });
  const retry = await svc.retry(job.jobId, { createMachineId: 'm1', createIP: 'h:1' });
  assert.equal(retry.job.parentJobId, job.jobId);
  assert.equal(retry.job.traceId, job.traceId);
  assert.equal(retry.job.status, 0);
  await driver.close();
});

test('重试可指定 CLI Agent 并清空旧会话（fresh），未指定时保留原会话', async () => {
  const { svc, driver } = await setup();
  const aiTask = {
    ...task, id: 't_ai', type: 'ai',
    ai: { source: 'prompt', prompt: 'hi', sessionId: 'old_sid', workflowStart: 2 },
  };
  const { job } = await svc.enqueueTask(aiTask, { trigger: 'schedule' });
  await svc.claim({ partitionId: job.partitionId, worker: { id: 'm1:scheduler.jobs', hostport: 'w:1', machineId: 'm1' } });
  await svc.complete(job.jobId, { status: 2, runtime: 5, workIP: 'w:1', result: { error: 'boom', sessionId: 'old_sid' } });
  const fresh = await svc.retry(job.jobId, { createMachineId: 'm1', createIP: 'h:1', agentId: 'nga', fresh: true });
  const snap = JSON.parse(fresh.job.paramStr);
  assert.equal(snap.task.agentId, 'nga');
  assert.equal(snap.task.freshSession, true);
  assert.equal(snap.task.ai.sessionId, undefined, 'fresh 重试不复用历史会话');
  assert.equal(snap.task.ai.workflowStart, undefined);
  const kept = await svc.retry(job.jobId, { createMachineId: 'm1', createIP: 'h:1' });
  const snap2 = JSON.parse(kept.job.paramStr);
  assert.equal(snap2.task.agentId, null);
  assert.equal(snap2.task.freshSession, undefined);
  assert.equal(snap2.task.ai.sessionId, 'old_sid');
  await driver.close();
});

test('runNow：停止调度中作业并用新会话立即入队（急件权重）', async () => {
  const { svc, driver } = await setup();
  const aiTask = { ...task, id: 't_ai_rn', type: 'ai', ai: { source: 'prompt', prompt: 'hi', sessionId: 'old_sid', workflowStart: 2 } };
  const { job } = await svc.enqueueTask(aiTask, { trigger: 'schedule' });
  await svc.claim({ partitionId: job.partitionId, worker: { id: 'm1:scheduler.jobs', hostport: 'w:1', machineId: 'm1' } });
  const stopped = [];
  const r = await svc.runNow(job.jobId, {
    createMachineId: 'm1', createIP: 'h:1',
    stop: async (id) => { stopped.push(id); await svc.complete(id, { status: 2, runtime: null, workIP: 'w:1', result: { error: 'cancelled' } }); },
  });
  assert.deepEqual(stopped, [job.jobId]);
  assert.equal((await svc.get(job.jobId)).status, 2);
  const snap = JSON.parse(r.job.paramStr);
  assert.equal(snap.task.freshSession, true);
  assert.equal(snap.task.ai.sessionId, undefined);
  assert.equal(snap.task.ai.workflowStart, undefined);
  assert.ok(r.job.weight >= 800);
  assert.equal(r.job.status, 0);
  await driver.close();
});

test('runNow 取消排队中的旧作业并拒绝非活跃作业', async () => {
  const { svc, driver } = await setup();
  const { job } = await svc.enqueueTask(task, { trigger: 'schedule' });
  const r = await svc.runNow(job.jobId);
  assert.equal((await svc.get(job.jobId)).status, 2);
  assert.ok(r.job);
  assert.equal(r.job.status, 0);
  assert.equal((await svc.runNow('nope')).error, 'not-found');
  await svc.complete(r.job.jobId, { status: 1, runtime: 1, workIP: 'w:1', result: {} });
  assert.equal((await svc.runNow(r.job.jobId)).error, 'not-active');
  await driver.close();
});

test('重试服务端下发工作流任务：工作目录切换为任务目录，原项目目录保留', async () => {
  const { svc, driver } = await setup();
  const wfTask = {
    ...task, id: 't_wf', type: 'ai', runCwd: 'C:/proj',
    ai: {
      source: 'prompt', prompt: '', workflowDir: 'C:/tasks/t1/100_wf',
      workflowPublishTaskId: 'pub-1', workflowPublishWorkflowId: '100_wf',
    },
    schedule: { mode: 'interval', interval: { every: 1, unit: 'day' } },
  };
  const { job } = await svc.enqueueTask(wfTask, { trigger: 'manual' });
  await svc.claim({ partitionId: job.partitionId, worker: { id: 'm1:scheduler.jobs', hostport: 'w:1', machineId: 'm1' } });
  await svc.complete(job.jobId, { status: 2, runtime: 5, workIP: 'w:1', result: { error: 'boom' } });
  const retry = await svc.retry(job.jobId, { createMachineId: 'm1', createIP: 'h:1', agentId: 'codeagentcli', fresh: true });
  const snap = JSON.parse(retry.job.paramStr);
  assert.equal(snap.task.runCwd, 'C:/tasks/t1/100_wf');
  assert.equal(snap.task.ai.workflowProjectCwd, 'C:/proj');
  assert.equal(snap.task.agentId, 'codeagentcli');
  await driver.close();
});

test('取消 / 删除任务 / 清理', async () => {
  const { svc, driver } = await setup();
  const a = (await svc.enqueueTask(task, { trigger: 'schedule' })).job;
  assert.equal((await svc.cancel(a.jobId)).ok, true);
  const b = (await svc.enqueueTask(task, { trigger: 'schedule' })).job;
  await svc.complete(b.jobId, { status: 1, runtime: 1, workIP: 'w:1', result: {} });
  assert.equal(await svc.cleanupFinished({}), 2);
  const c = (await svc.enqueueTask(task, { trigger: 'schedule' })).job;
  const d = await svc.deleteTaskJobs('t1');
  assert.deepEqual(d.running, []);
  assert.equal((await svc.get(c.jobId)).status, 2);
  await driver.close();
});

test('traceId 默认取标题 【...】 编号，取不到回退 UUID', async () => {
  const { svc, driver } = await setup();
  const titled = (await svc.enqueueTask({ ...task, name: '任务【TR-001】' })).job;
  assert.equal(titled.traceId, 'TR-001');
  const plain = (await svc.enqueueTask(task)).job;
  assert.match(plain.traceId, /^[0-9a-f-]{36}$/i);
  const explicit = (await svc.enqueueTask(task, { traceId: 'manual-1' })).job;
  assert.equal(explicit.traceId, 'manual-1');
  await driver.close();
});

test('入队写入 retentionMs/cleanTime：秒级 +30m、分钟级 +1天、小时级 +30天、天级 +90天，显式 retentionMs 优先', async () => {
  const { svc, driver } = await setup();
  const sec = (await svc.enqueueTask({ ...task, id: 's1', schedule: { mode: 'interval', interval: { every: 15, unit: 'second' } } })).job;
  assert.equal(sec.retentionMs, 30 * 60 * 1000);
  assert.equal(sec.cleanTime, 1000 + 30 * 60 * 1000);
  const min = (await svc.enqueueTask({ ...task, id: 'm1', schedule: { mode: 'interval', interval: { every: 1, unit: 'minute' } } })).job;
  assert.equal(min.retentionMs, 86400000);
  assert.equal(min.cleanTime, 1000 + 86400000);
  const hour = (await svc.enqueueTask({ ...task, id: 'h1' })).job; // 基准 task 是每 1 小时
  assert.equal(hour.cleanTime, 1000 + 30 * 86400000);
  const day = (await svc.enqueueTask({ ...task, id: 'd1', schedule: { mode: 'interval', interval: { every: 1, unit: 'day' } } })).job;
  assert.equal(day.cleanTime, 1000 + 90 * 86400000);
  const daily = (await svc.enqueueTask({ ...task, id: 'dl1', schedule: { mode: 'daily', daily: { at: '09:00', weekdays: [] } } })).job;
  assert.equal(daily.cleanTime, 1000 + 90 * 86400000);
  const explicit = (await svc.enqueueTask({ ...task, id: 'x1', retentionMs: 10 * 60 * 1000 })).job;
  assert.equal(explicit.retentionMs, 10 * 60 * 1000);
  assert.equal(explicit.cleanTime, 1000 + 10 * 60 * 1000);
  assert.equal(JSON.parse(explicit.paramStr).task.retentionMs, 10 * 60 * 1000);
  // 未结束的不清理
  assert.equal(await svc.cleanupByCleanTime({ at: 1000 + 4000000 }), 0);
  // 结束后到点才清理
  await svc.complete(sec.jobId, { status: 1, runtime: 1, workIP: 'w', result: {} });
  assert.ok((await svc.cleanupByCleanTime({ at: 1000 + 30 * 60 * 1000 + 1 })) >= 1);
  assert.ok(await svc.get(hour.jobId));
  await driver.close();
});

test('快照保留 shell.noAi 与 codegen 配置（消费端据此跳过 AI / 执行代码生成）', async () => {
  const { svc, driver } = await setup();
  const shellNoAi = (await svc.enqueueTask({ ...task, noAi: true })).job;
  assert.equal(JSON.parse(shellNoAi.paramStr).task.noAi, true);
  const groupJob = (await svc.enqueueTask({ ...task, id: 'grp1', groupName: 'pipeline' })).job;
  assert.equal(groupJob.groupName, 'pipeline');
  assert.equal(JSON.parse(groupJob.paramStr).task.groupName, 'pipeline');
  const codegen = { us: 'US1', docsDir: 'D:/docs', codeDir: 'D:/code', base: 'master', autoMerge: true };
  const cgJob = (await svc.enqueueTask({ ...task, id: 'cg1', type: 'codegen', codegen })).job;
  assert.deepEqual(JSON.parse(cgJob.paramStr).task.codegen, codegen);
  assert.equal(cgJob.maxRunPerServer, 1);
  assert.equal(JSON.parse(cgJob.paramStr).task.maxRunPerServer, 1);
  assert.equal(shellNoAi.maxRunPerServer, null);
  const aiSnap = JSON.parse((await svc.enqueueTask({ ...task, id: 'ai1', type: 'ai', ai: { source: 'prompt', prompt: 'x' } })).job.paramStr);
  assert.equal(aiSnap.task.noAi, undefined);
  assert.equal(aiSnap.task.codegen, undefined);
  await driver.close();
});

test('同一 traceId 的 AI 任务入队时续接上次 session', async () => {
  const { svc, driver } = await setup();
  const aiTask = { ...task, id: 'ai1', type: 'ai', name: '任务【T-9】', ai: { source: 'prompt', prompt: 'x' } };
  const first = (await svc.enqueueTask(aiTask)).job;
  assert.equal(first.traceId, 'T-9');
  await svc.complete(first.jobId, { status: 1, runtime: 1, workIP: 'w:1', result: { ngaSessionId: 'ses_T' } });
  const second = (await svc.enqueueTask(aiTask)).job;
  const snap = JSON.parse(second.paramStr);
  assert.equal(snap.task.ai.sessionId, 'ses_T');
  await driver.close();
});

test('任务最长执行 30 分钟：默认 30 分钟，超过截断', async () => {
  const { svc, driver } = await setup();
  assert.equal((await svc.enqueueTask(task)).job.maxRunMilliSecond, 1800000);
  const long = (await svc.enqueueTask({ ...task, maxRunMilliSecond: 99999999 })).job;
  assert.equal(long.maxRunMilliSecond, 1800000);
  await driver.close();
});

test('保留天数：默认 365，0 合法，非法拒绝', async () => {
  const { svc, driver } = await setup();
  assert.equal(await svc.getRetentionDays(), 365);
  assert.deepEqual(await svc.setRetentionDays(0), { ok: true, days: 0 });
  assert.equal(await svc.getRetentionDays(), 0);
  assert.equal((await svc.setRetentionDays(-1)).error, 'invalid-days');
  assert.equal((await svc.setRetentionDays(1.5)).error, 'invalid-days');
  assert.equal((await svc.setRetentionDays(3651)).error, 'invalid-days');
  await driver.close();
});

test('手动 partition 合法则用、越界回退哈希；notBefore 写入 createTime', async () => {
  const { svc, driver } = await setup();
  const auto = (await svc.enqueueTask(task)).job;
  assert.equal(auto.partitionId, hashPartition('scheduler.jobs', task.id, 16));
  const ok = (await svc.enqueueTask({ ...task, partitionId: 2 })).job;
  assert.equal(ok.partitionId, 2);
  assert.equal(JSON.parse(ok.paramStr).task.partitionId, 2);
  const bad = (await svc.enqueueTask({ ...task, partitionId: 99 })).job;
  assert.notEqual(bad.partitionId, 99);
  const delayed = (await svc.enqueueTask(task, { notBefore: 5000 })).job;
  assert.equal(delayed.createTime, 5000);
  await driver.close();
});

test('调整优先级：排队/待审可调，运行中/非法值拒绝', async () => {
  const { svc, driver } = await setup();
  const { job } = await svc.enqueueTask(task);
  assert.deepEqual(await svc.setJobPriority(job.jobId, 10), { ok: true, weight: 10 });
  assert.equal((await svc.get(job.jobId)).weight, 10);
  assert.equal((await svc.setJobPriority(job.jobId, 'x')).error, 'invalid-weight');
  await svc.claim({ partitionId: job.partitionId, worker: { id: 'm1:scheduler.jobs', hostport: 'w:1', machineId: 'm1' } });
  assert.equal((await svc.setJobPriority(job.jobId, 1)).error, 'not-adjustable');
  await driver.close();
});

test('enqueueTask weight defaults: missing 300, explicit 0 kept, docscan 800', async () => {
  const { svc, driver } = await setup();
  const base = { ...task };
  delete base.weight;
  const r1 = await svc.enqueueTask({ ...base, id: 't_default' }, { trigger: 'schedule' });
  assert.equal(r1.job.weight, 300);
  assert.equal(JSON.parse(r1.job.paramStr).task.weight, 300);
  const r2 = await svc.enqueueTask({ ...task, id: 't_zero', weight: 0 }, { trigger: 'schedule' });
  assert.equal(r2.job.weight, 0);
  const scanTask = { ...base, id: 't_scan', type: 'docscan', docscan: { base: 'x', mode: 'detect' } };
  const r3 = await svc.enqueueTask(scanTask, { trigger: 'schedule' });
  assert.equal(r3.job.weight, 800);
  const initTask = { ...base, id: 't_init', type: 'init', init: { base: 'x' } };
  const r4 = await svc.enqueueTask(initTask, { trigger: 'schedule' });
  assert.equal(r4.job.weight, 800);
  await driver.close();
});

test('claimUrgent: crosses partitions and only claims weight>=800', async () => {
  const { svc, driver } = await setup();
  const worker = { id: 'm1:scheduler.jobs', hostport: 'w:1', machineId: 'm1' };
  const low = (await svc.enqueueTask({ ...task, id: 't_low', uniqueKey: 'low', weight: 300, partitionId: 3 }, { trigger: 'schedule' })).job;
  const high = (await svc.enqueueTask({ ...task, id: 't_high', uniqueKey: 'high', weight: 800, partitionId: 7 }, { trigger: 'schedule' })).job;
  const claimed = await svc.claimUrgent({ worker });
  assert.equal(claimed.jobId, high.jobId);
  assert.equal(claimed.status, 3);
  assert.equal(claimed.workIP, 'w:1');
  assert.equal(await svc.claimUrgent({ worker }), null);
  const claimedLow = await svc.claim({ partitionId: low.partitionId, worker });
  assert.equal(claimedLow.jobId, low.jobId);
  await driver.close();
});

test('启动恢复：遗留运行中作业全部退回待运行（不是失败），可重新被领取', async () => {
  const { svc, driver, tick } = await setup();
  const t2 = { ...task, id: 't_requeue', uniqueKey: 'k_requeue' };
  const { job } = await svc.enqueueTask(t2, { trigger: 'schedule' });
  const worker = { id: 'm1:scheduler.jobs', hostport: 'w:1', machineId: 'm1' };
  const claimed = await svc.claim({ partitionId: job.partitionId, worker });
  assert.equal(claimed.status, 3);
  tick(5);
  const n = await svc.requeueRunning();
  assert.equal(n, 1);
  const after = await svc.get(job.jobId);
  assert.equal(after.status, 0);
  assert.equal(after.workIP, null);
  assert.equal(after.startTime, null);
  assert.equal(after.activeKey, 'k_requeue');
  const again = await svc.claim({ partitionId: job.partitionId, worker });
  assert.equal(again.jobId, job.jobId);
  await driver.close();
});
