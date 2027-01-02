import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { createSqliteDriver } from '../scheduler/queue/driver-sqlite.js';
import { createRepository } from '../scheduler/queue/repository.js';
import { createQueueService } from '../scheduler/queue/service.js';

const task = {
  id: 't1', name: 'scan', type: 'shell', command: 'echo', enabled: true,
  approvalRequired: false, onlyLocal: false, uniqueKey: null, weight: 0,
  schedule: { mode: 'interval', interval: { every: 1, unit: 'hour' } },
};

function bj(y, m, d, h, min = 0) {
  return Date.UTC(y, m - 1, d, h - 8, min);
}

async function setup() {
  const file = path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'qpeak-')), 'void.db');
  const driver = await createSqliteDriver({ file });
  const repo = createRepository(driver);
  let t = bj(2026, 11, 27, 10, 0); // 周五 10:00 高峰
  const svc = createQueueService({ repo, now: () => t, topic: 'scheduler.jobs' });
  return { svc, repo, driver, setNow: (v) => { t = v; } };
}

test('领取时写入 startTime 与 category（按实际开跑时刻）', async () => {
  const { svc, driver, setNow } = await setup();
  const peak = bj(2026, 11, 27, 10, 0);
  const off = bj(2026, 11, 27, 12, 30);
  const worker = { id: 'm1:scheduler.jobs', hostport: 'w:1', machineId: 'm1' };

  setNow(peak);
  const a = (await svc.enqueueTask(task)).job;
  const ca = await svc.claim({ partitionId: a.partitionId, worker });
  assert.equal(ca.startTime, peak);
  assert.equal(ca.category, 'peak');
  await svc.complete(a.jobId, { status: 1, runtime: 1, workIP: 'w:1', result: {} });

  setNow(off);
  const b = (await svc.enqueueTask(task)).job;
  const cb = await svc.claim({ partitionId: b.partitionId, worker });
  assert.equal(cb.startTime, off);
  assert.equal(cb.category, 'offPeak');
  await svc.complete(b.jobId, { status: 1, runtime: 1, workIP: 'w:1', result: {} });

  const stats = await svc.periodStats({ from: 0, to: bj(2026, 12, 1, 0, 0) });
  assert.equal(stats.total, 2);
  assert.equal(stats.peak, 1);
  assert.equal(stats.offPeak, 1);
  assert.equal(stats.offPeakRatio, 0.5);
  assert.deepEqual(stats.byType, [{ type: 'shell', total: 2, peak: 1, offPeak: 1 }]);

  await driver.close();
});

test('按 category 过滤列表与统计口径', async () => {
  const { svc, driver, setNow } = await setup();
  const worker = { id: 'm1:scheduler.jobs', hostport: 'w:1', machineId: 'm1' };
  setNow(bj(2026, 11, 27, 10, 0));
  const a = (await svc.enqueueTask(task)).job;
  await svc.claim({ partitionId: a.partitionId, worker });
  await svc.complete(a.jobId, { status: 1, runtime: 1, workIP: 'w:1', result: {} });
  setNow(bj(2026, 11, 27, 20, 0));
  const b = (await svc.enqueueTask(task)).job;
  await svc.claim({ partitionId: b.partitionId, worker });
  await svc.complete(b.jobId, { status: 1, runtime: 1, workIP: 'w:1', result: {} });

  const peakJobs = await svc.listJobs({ category: 'peak' });
  assert.equal(peakJobs.length, 1);
  assert.equal(peakJobs[0].category, 'peak');
  const offJobs = await svc.listJobs({ category: 'offPeak' });
  assert.equal(offJobs.length, 1);
  assert.equal(offJobs[0].category, 'offPeak');

  await driver.close();
});

test('backfillCategories 回填 NULL 分类', async () => {
  const { svc, driver, setNow } = await setup();
  const worker = { id: 'm1:scheduler.jobs', hostport: 'w:1', machineId: 'm1' };
  setNow(bj(2026, 11, 27, 10, 0));
  const a = (await svc.enqueueTask(task)).job;
  await svc.claim({ partitionId: a.partitionId, worker });
  await svc.complete(a.jobId, { status: 1, runtime: 1, workIP: 'w:1', result: {} });
  // 人为置空模拟历史数据
  await driver.run('UPDATE t_sched_job SET category=NULL WHERE jobId=?', [a.jobId]);
  const updated = await svc.backfillCategories();
  assert.equal(updated, 1);
  const row = await svc.get(a.jobId);
  assert.equal(row.category, 'peak');
  await driver.close();
});

test('reclassify 按当前口径纠正历史分类；空区间统计为 0', async () => {
  const { svc, driver, setNow } = await setup();
  const worker = { id: 'm1:scheduler.jobs', hostport: 'w:1', machineId: 'm1' };
  setNow(bj(2026, 11, 27, 20, 0)); // 周五 20:00 低峰
  const a = (await svc.enqueueTask(task)).job;
  await svc.claim({ partitionId: a.partitionId, worker });
  await svc.complete(a.jobId, { status: 1, runtime: 1, workIP: 'w:1', result: {} });
  // 人为写错分类
  await driver.run('UPDATE t_sched_job SET category=? WHERE jobId=?', ['peak', a.jobId]);
  const updated = await svc.reclassify();
  assert.equal(updated, 1);
  assert.equal((await svc.get(a.jobId)).category, 'offPeak');

  const empty = await svc.periodStats({ from: bj(2030, 1, 1, 0, 0), to: bj(2030, 1, 2, 0, 0) });
  assert.equal(empty.total, 0);
  assert.equal(empty.offPeakRatio, 0);
  await driver.close();
});

test('jobStats 按筛选聚合状态/类型/时段/每日数据', async () => {
  const { svc, driver, setNow } = await setup();
  const worker = { id: 'm1:scheduler.jobs', hostport: 'w:1', machineId: 'm1' };
  setNow(bj(2026, 11, 27, 10, 0));
  const a = (await svc.enqueueTask(task)).job;
  await svc.claim({ partitionId: a.partitionId, worker });
  await svc.complete(a.jobId, { status: 1, runtime: 1, workIP: 'w:1', result: {} });
  setNow(bj(2026, 11, 27, 20, 0));
  const b = (await svc.enqueueTask({ ...task, id: 't2', name: 'ai-run', type: 'ai' })).job;
  await svc.claim({ partitionId: b.partitionId, worker });
  await svc.complete(b.jobId, { status: 2, runtime: 1, workIP: 'w:1', result: {} });

  const all = await svc.jobStats({});
  assert.equal(all.total, 2);
  assert.deepEqual(all.byStatus, [{ status: 1, count: 1 }, { status: 2, count: 1 }]);
  assert.equal(all.byType.length, 2);
  const shell = all.byType.find((x) => x.type === 'shell');
  const ai = all.byType.find((x) => x.type === 'ai');
  assert.equal(shell.success, 1);
  assert.equal(shell.peak, 1);
  assert.equal(ai.failed, 1);
  assert.equal(ai.offPeak, 1);
  assert.deepEqual(all.byPeriod, { peak: 1, offPeak: 1 });
  assert.equal(all.daily.length, 1);
  assert.equal(all.daily[0].total, 2);
  assert.equal(all.daily[0].success, 1);
  assert.equal(all.daily[0].failed, 1);

  const peakOnly = await svc.jobStats({ category: 'peak' });
  assert.equal(peakOnly.total, 1);
  assert.equal(peakOnly.byType[0].type, 'shell');
  await driver.close();
});

test('�ɿ�ȱ��ʱ ensureSchema �ݵȲ��в�������', async () => {
  const file = path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'qmig-')), 'void.db');
  const raw = new DatabaseSync(file);
  raw.exec(`CREATE TABLE t_sched_job (
    jobId TEXT PRIMARY KEY, parentJobId TEXT, topic TEXT NOT NULL, groupName TEXT, taskId TEXT,
    partitionId INTEGER NOT NULL, uniqueKey TEXT, activeKey TEXT,
    classname TEXT NOT NULL, methodName TEXT NOT NULL, paramStr TEXT, result TEXT,
    status INTEGER NOT NULL, weight INTEGER NOT NULL DEFAULT 0, runtime INTEGER,
    maxRunMilliSecond INTEGER NOT NULL, createIP TEXT, workIP TEXT, traceId TEXT,
    createTime INTEGER NOT NULL, lastUpdateTime INTEGER NOT NULL,
    createMachineId TEXT, onlyLocal INTEGER NOT NULL DEFAULT 0
  )`);
  raw.close();
  const driver = await createSqliteDriver({ file });
  const cols = (await driver.query('PRAGMA table_info(t_sched_job)')).map((c) => String(c.name).toLowerCase());
  assert.ok(cols.includes('starttime'));
  assert.ok(cols.includes('category'));
  assert.ok(cols.includes('maxrunperserver'));
  const idx = (await driver.query('PRAGMA index_list(t_sched_job)')).map((r) => String(r.name).toLowerCase());
  assert.ok(idx.includes('idx_category'));
  await driver.close();
});
