import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { EventEmitter } from 'node:events';
import { SchedulerStore } from '../scheduler/store.js';
import { createEngine } from '../scheduler/engine.js';
import { createAgentTasksMount } from '../scheduler/agent-tasks.js';
import { createConsumer } from '../scheduler/queue/consumer.js';

function tmpDir() { return fs.mkdtempSync(path.join(os.tmpdir(), 'sched-agent-')); }

function fakeQueue() {
  const jobs = [];
  let seq = 0;
  return {
    jobs,
    async enqueueTask(task, opts = {}) {
      const job = { jobId: `j${++seq}`, taskId: task.id, status: 0, trigger: opts.trigger || 'schedule' };
      jobs.unshift(job);
      return { job };
    },
    async listJobs({ taskIds = null } = {}) {
      return taskIds ? jobs.filter((j) => taskIds.includes(j.taskId)) : jobs.slice();
    },
    async recordPrompt() { return { ok: true }; },
    async summary() {
      const out = { queued: 0, running: 0, pending: 0, success: 0, failed: 0, total: jobs.length };
      for (const j of jobs) if (j.status === 0) out.queued += 1;
      return out;
    },
  };
}

function call(mount, method, urlStr, body, headers = {}) {
  const req = new EventEmitter();
  req.method = method;
  req.url = urlStr;
  req.headers = headers;
  req.destroy = () => {};
  const res = { status: 0, headers: null, body: '' };
  const p = new Promise((resolve) => {
    res.writeHead = (s, h) => { res.status = s; res.headers = h; };
    res.end = (s) => { res.body = s || ''; resolve(res); };
  });
  const callP = mount(req, res);
  if (body !== undefined) req.emit('data', Buffer.from(JSON.stringify(body)));
  req.emit('end');
  return Promise.resolve(callP).then(() => p);
}

function setup({ isLocal = () => true, verifyJobToken = () => true, verifyChannelToken = null, onChannelTaskCreated = null } = {}) {
  const store = new SchedulerStore({ dir: tmpDir() });
  const queue = fakeQueue();
  const engine = createEngine({ store, queue, now: () => 1000 });
  const mount = createAgentTasksMount({
    store, engine, queue, isLocal, verifyJobToken, verifyChannelToken, onChannelTaskCreated,
    logger: { error() {}, warn() {}, info() {} },
  });
  return { store, engine, queue, mount };
}

const AUTH = { 'x-df-job-id': 'j_parent', 'x-df-job-token': 'tk_ok' };

test('agent 任务接口：仅限本机且校验运行中作业 token', async () => {
  const { mount, store } = setup({ isLocal: (req) => req.headers.host !== 'remote' });
  const payload = { name: 'a', type: 'ai', ai: { source: 'prompt', prompt: 'do' }, schedule: { mode: 'interval', interval: { every: 5, unit: 'minute' } } };

  const remote = await call(mount, 'POST', '/api/scheduler/agent/tasks', payload, { ...AUTH, host: 'remote' });
  assert.equal(remote.status, 403);
  assert.equal(JSON.parse(remote.body).error, 'local-only');

  const noToken = await call(mount, 'POST', '/api/scheduler/agent/tasks', payload);
  assert.equal(noToken.status, 403);
  assert.equal(JSON.parse(noToken.body).error, 'job-token-required');

  const bad = setup({ verifyJobToken: () => false });
  const badRes = await call(bad.mount, 'POST', '/api/scheduler/agent/tasks', payload, AUTH);
  assert.equal(badRes.status, 403);
  assert.equal(JSON.parse(badRes.body).error, 'bad-job-token');
  assert.equal(store.listTasks().length, 0);
});

test('agent 任务接口：创建一次性任务可默认调度并立即入队', async () => {
  const { mount, queue, store } = setup();
  const r = await call(mount, 'POST', '/api/scheduler/agent/tasks', {
    name: 'one', once: true, type: 'ai', ai: { source: 'prompt', prompt: 'hi' }, run: true,
  }, AUTH);
  assert.equal(r.status, 200);
  const body = JSON.parse(r.body);
  assert.ok(body.task.id);
  assert.equal(body.task.once, true);
  assert.ok(body.task.schedule && body.task.schedule.mode);
  assert.equal(body.job.taskId, body.task.id);
  assert.equal(store.listTasks().length, 1);
  assert.equal(queue.jobs.length, 1);
  assert.equal(queue.jobs[0].trigger, 'manual');
});

test('agent 任务接口：定时任务不传 run 时只保存调度，不立即入队', async () => {
  const { mount, queue } = setup();
  const r = await call(mount, 'POST', '/api/scheduler/agent/tasks', {
    name: 'recurring', type: 'shell', command: 'echo hi', schedule: { mode: 'interval', interval: { every: 5, unit: 'minute' } },
  }, AUTH);
  assert.equal(r.status, 200);
  assert.equal(queue.jobs.length, 0);
  const body = JSON.parse(r.body);
  assert.equal(body.task.type, 'shell');
  assert.equal(body.job, undefined);
});

test('agent 任务接口：所有任务类型原样透传创建', async () => {
  const { mount } = setup();
  const cases = [
    { name: 'ai-command', type: 'ai', ai: { source: 'command', commandName: 'demo' } },
    { name: 'shell', type: 'shell', command: 'echo 1' },
    { name: 'docs', type: 'docs' },
    { name: 'codegen', type: 'codegen', codegen: { us: 'US1', docsDir: 'd', codeDir: 'c' } },
    { name: 'init', type: 'init', init: { base: 'b' } },
  ];
  for (const c of cases) {
    const r = await call(mount, 'POST', '/api/scheduler/agent/tasks', {
      ...c, schedule: { mode: 'interval', interval: { every: 1, unit: 'day' } },
    }, AUTH);
    assert.equal(r.status, 200, `${c.type} should be created`);
    assert.equal(JSON.parse(r.body).task.type, c.type);
  }
});

test('agent 任务接口：非法任务返回 400', async () => {
  const { mount } = setup();
  const r = await call(mount, 'POST', '/api/scheduler/agent/tasks', { name: 'bad' }, AUTH);
  assert.equal(r.status, 400);
  assert.ok(JSON.parse(r.body).error);
});

test('agent 任务接口：通道令牌可加任务并回调来源（供消息通道对话使用）', async () => {
  const origin = { channel: 'custom', userId: 'u1', conversationId: 'c1' };
  let gotOrigin = null;
  let gotTask = null;
  const { mount, store } = setup({
    verifyChannelToken: (tk) => (tk === 'ch_tok' ? origin : null),
    onChannelTaskCreated: (task, o) => { gotTask = task; gotOrigin = o; },
  });
  const r = await call(mount, 'POST', '/api/scheduler/agent/tasks', {
    name: 'from-chat', once: true, type: 'ai', ai: { source: 'prompt', prompt: '写周报' }, run: true,
  }, { 'x-df-channel-token': 'ch_tok' });
  assert.equal(r.status, 200);
  assert.ok(JSON.parse(r.body).task.id);
  assert.equal(store.listTasks().length, 1);
  assert.equal(gotTask.name, 'from-chat');
  assert.deepEqual(gotOrigin, origin);

  const bad = await call(mount, 'POST', '/api/scheduler/agent/tasks', {
    name: 'bad', once: true, type: 'ai', ai: { source: 'prompt', prompt: 'x' },
  }, { 'x-df-channel-token': 'wrong' });
  assert.equal(bad.status, 403);
  assert.equal(JSON.parse(bad.body).error, 'bad-job-token');
});

test('consumer.verifyJobToken 只认当前运行中作业的 token', async () => {
  const dir = tmpDir();
  const store = new SchedulerStore({ dir });
  const task = store.createTask({
    name: 'ai', type: 'ai', ai: { source: 'prompt', prompt: 'do it' }, schedule: { mode: 'interval', interval: { every: 1, unit: 'hour' } },
  }).task;
  const snap = { task, trigger: 'manual', scheduledAt: 1, createMachineId: 'm1' };
  const queue = {
    claim: async () => ({ jobId: 'j_run', partitionId: 0, paramStr: JSON.stringify(snap), maxRunMilliSecond: 1000 }),
    parseParam: async (job) => JSON.parse(job.paramStr),
    complete: async () => {},
    listJobs: async () => [],
    getJob: async () => ({ jobId: 'j_run', status: 3, result: null }),
    applyCallback: async () => ({ ok: true }),
  };
  let seenToken = '';
  let during = null;
  const runner = {
    run: async ({ spec }) => {
      seenToken = spec.env.DEVFLOW_JOB_TOKEN;
      during = { ok: consumer.verifyJobToken('j_run', seenToken), bad: consumer.verifyJobToken('j_run', 'wrong') };
      return { exitCode: 0, timedOut: false, durationMs: 1, stdout: '' };
    },
    stop: () => true,
  };
  const consumer = createConsumer({
    queue, store, runner, worker: { id: 'm1:scheduler.jobs', hostport: 'w:1', machineId: 'm1' },
    aiPromptLoader: () => '', now: () => 1000, pollMs: 999999,
  });
  await consumer.runOnce(0);
  assert.ok(seenToken);
  assert.deepEqual(during, { ok: true, bad: false });
  assert.equal(consumer.verifyJobToken('j_run', seenToken), false, '作业结束后 token 失效');
});
