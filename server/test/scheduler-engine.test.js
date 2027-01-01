import test from 'node:test';
import assert from 'node:assert/strict';
import { createEngine } from '../scheduler/engine.js';

function fakeStore(tasks) {
  return { listTasks: () => tasks, getTask: (id) => tasks.find((t) => t.id === id) || null };
}
function fakeQueue(active = []) {
  const enq = [];
  return {
    enq,
    async listJobs() { return active; },
    async enqueueTask(task, opts) { enq.push({ task, opts }); return { job: { jobId: 'j1' } }; },
  };
}

test('到点入队而不是直接执行', async () => {
  const task = { id: 't1', name: 'a', enabled: true, schedule: { mode: 'interval', interval: { every: 1, unit: 'hour' } } };
  const q = fakeQueue();
  let t = 0;
  const e = createEngine({ store: fakeStore([task]), queue: q, now: () => t });
  e.start();
  t = 3600000;
  await e.tick();
  assert.equal(q.enq.length, 1);
  assert.equal(q.enq[0].opts.trigger, 'schedule');
  e.stopAll();
});

test('定时任务总开关关闭时 tick 不自动入队，手动运行仍可入队', async () => {
  const task = { id: 't1', name: 'a', enabled: true, schedule: { mode: 'interval', interval: { every: 1, unit: 'hour' } } };
  const q = fakeQueue();
  let on = false;
  const e = createEngine({ store: fakeStore([task]), queue: q, now: () => 3600000, isMasterEnabled: () => on });
  e.start();
  await e.tick();
  assert.equal(q.enq.length, 0);
  const r = await e.manualRun('t1');
  assert.equal(r.job.jobId, 'j1');
  assert.equal(q.enq.length, 1);
  on = true;
  assert.ok(q.enq.length >= 1);
  e.stopAll();
});

test('非 Leader 时 tick 不自动扫描入队，Leader 时可入队', async () => {
  const task = { id: 't1', name: 'a', enabled: true, schedule: { mode: 'interval', interval: { every: 1, unit: 'hour' } } };
  const q = fakeQueue();
  let leader = false;
  let t = 0;
  const e = createEngine({ store: fakeStore([task]), queue: q, now: () => t, isLeader: () => leader });
  e.start();
  t = 3600000;
  await e.tick();
  assert.equal(q.enq.length, 0);
  leader = true;
  await e.tick();
  assert.equal(q.enq.length, 1);
  e.stopAll();
});

test('Timer 任务按延迟作业入队：createTime 为定时时间，到点前不被领取', async () => {
  const timerAt = 3600000;
  const task = { id: 't_timer', name: '提醒【Timer：2026-12-27-09：00】', enabled: true, once: true, timerAt, schedule: { mode: 'interval', interval: { every: 365, unit: 'day' } } };
  const store = fakeStore([task]);
  const q = fakeQueue();
  const e = createEngine({ store, queue: q, now: () => 0 });
  await e.tick();
  assert.equal(q.enq.length, 1);
  assert.equal(q.enq[0].opts.notBefore, timerAt);
  assert.equal(q.enq[0].task.once, true);
});

test('manualRun 入队', async () => {
  const task = { id: 't1', name: 'a', enabled: true, schedule: { mode: 'interval', interval: { every: 1, unit: 'hour' } } };
  const q = fakeQueue();
  const e = createEngine({ store: fakeStore([task]), queue: q, now: () => 0 });
  const r = await e.manualRun('t1');
  assert.equal(r.job.jobId, 'j1');
  assert.equal(q.enq[0].opts.trigger, 'manual');
});

test('已有活跃作业时不再重复入队', async () => {
  const task = { id: 't1', name: 'a', enabled: true, schedule: { mode: 'interval', interval: { every: 1, unit: 'hour' } } };
  const q = fakeQueue([{ jobId: 'j0' }]);
  let t = 0;
  const e = createEngine({ store: fakeStore([task]), queue: q, now: () => t });
  e.start();
  t = 3600000;
  await e.tick();
  assert.equal(q.enq.length, 0);
  e.stopAll();
});

test('manualRun 遇到活跃作业返回 active-job', async () => {
  const task = { id: 't1', name: 'a', enabled: true, schedule: { mode: 'interval', interval: { every: 1, unit: 'hour' } } };
  const q = fakeQueue([{ jobId: 'j0' }]);
  const e = createEngine({ store: fakeStore([task]), queue: q, now: () => 0 });
  const r = await e.manualRun('t1');
  assert.deepEqual(r, { error: 'active-job' });
  assert.equal(q.enq.length, 0);
});

test('manualRun force：停止活跃作业并用新会话急件入队', async () => {
  const task = { id: 't1', name: 'a', enabled: true, type: 'ai', ai: { source: 'prompt', prompt: 'p', sessionId: 'old', workflowStart: 1 }, schedule: { mode: 'interval', interval: { every: 1, unit: 'hour' } } };
  const stopped = [];
  const enq = [];
  const q = {
    async listJobs() { return [{ jobId: 'j0', status: 3 }]; },
    async getJob() { return { jobId: 'j0', status: 3 }; },
    async enqueueTask(t, opts) { enq.push({ task: t, opts }); return { job: { jobId: 'j1' } }; },
  };
  const e = createEngine({ store: fakeStore([task]), queue: q, now: () => 0, onStopJob: async (id) => { stopped.push(id); } });
  const r = await e.manualRun('t1', { force: true, fresh: true });
  assert.equal(r.job.jobId, 'j1');
  assert.deepEqual(stopped, ['j0']);
  assert.equal(enq[0].task.freshSession, true);
  assert.equal(enq[0].task.ai.sessionId, undefined);
  assert.equal(enq[0].task.ai.workflowStart, undefined);
  assert.ok(enq[0].task.weight >= 800);
});

test('到点不直接执行：生成一次性任务（带文件指针）并入队', async () => {
  const tasks = [];
  const store = {
    listTasks: () => tasks,
    getTask: (id) => tasks.find((x) => x.id === id) || null,
    createTask: (input) => { const task = { ...input, id: `one_${tasks.length}` }; tasks.push(task); return { task }; },
    updateTask: (id, patch) => { const t = tasks.find((x) => x.id === id); if (t) Object.assign(t, patch); return t ? { task: t } : { error: 'not-found' }; },
    deleteTask: (id) => { const i = tasks.findIndex((x) => x.id === id); if (i >= 0) tasks.splice(i, 1); return { ok: true }; },
  };
  tasks.push({
    id: 't1', name: '定时', enabled: true, type: 'ai', weight: 800,
    ai: { source: 'prompt', prompt: 'p' }, workflowDir: 'D:/wf/400_x', entryFile: '', entryArgs: null,
    lastSessionId: 'ses_prev',
    schedule: { mode: 'interval', interval: { every: 1, unit: 'hour' } },
  });
  const enq = [];
  const queue = { listJobs: async () => [], enqueueTask: async (task) => { enq.push(task); return { job: { jobId: 'j1' } }; } };
  let t = 0;
  const e = createEngine({ store, queue, now: () => t });
  e.start();
  t = 3600000;
  await e.tick();
  assert.equal(enq.length, 1);
  assert.notEqual(enq[0].id, 't1', '不应直接执行周期任务本身');
  assert.equal(enq[0].once, true);
  assert.equal(enq[0].enabled, false);
  assert.equal(enq[0].workflowDir, 'D:/wf/400_x');
  assert.equal(enq[0].uniqueKey, 'timer:t1');
  assert.equal(enq[0].timerTaskId, 't1', '一次性任务应记录派生它的定时任务');
  assert.equal(enq[0].weight, 800, '派生的一次性任务应继承源任务权重');
  assert.equal(enq[0].ai.sessionId, 'ses_prev', '应复用定时任务最近一次 session');
  assert.ok(store.getTask('t1').lastOneOffTaskId, '周期任务应记录最近一次性任务 id');
  e.stopAll();
});

test('秒级任务按映射默认只保留 1 个实例（旧的删除并清作业）', async () => {
  const tasks = [];
  const deleted = [];
  const purged = [];
  const store = {
    listTasks: () => tasks,
    getTask: (id) => tasks.find((x) => x.id === id) || null,
    createTask: (input) => { const task = { ...input, id: `one_${tasks.length}` }; tasks.push(task); return { task }; },
    updateTask: (id, patch) => { const t = tasks.find((x) => x.id === id); if (t) Object.assign(t, patch); return t ? { task: t } : { error: 'not-found' }; },
    deleteTask: (id) => { deleted.push(id); const i = tasks.findIndex((x) => x.id === id); if (i >= 0) tasks.splice(i, 1); return { ok: true }; },
  };
  tasks.push({ id: 't1', name: 's', enabled: true, type: 'ai', ai: { source: 'prompt', prompt: 'p' }, schedule: { mode: 'interval', interval: { every: 15, unit: 'second' } } });
  const enq = [];
  const queue = {
    listJobs: async () => [],
    enqueueTask: async (task) => { enq.push(task); return { job: { jobId: `j${enq.length}` } }; },
    purgeTaskJobs: async (id) => { purged.push(id); },
  };
  let t = 0;
  const e = createEngine({ store, queue, now: () => t });
  e.start();
  t = 15000; await e.tick();
  t = 30000; await e.tick();
  const oneOffs = tasks.filter((x) => x.id !== 't1');
  assert.equal(oneOffs.length, 1, '秒级默认只保留最新 1 个实例');
  assert.ok(deleted.length >= 1, '旧实例任务被删除');
  assert.ok(purged.length >= 1, '旧实例作业被清理');
  e.stopAll();
});
