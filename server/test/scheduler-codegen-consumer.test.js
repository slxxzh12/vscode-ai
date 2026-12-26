import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createConsumer } from '../scheduler/queue/consumer.js';
import { SchedulerStore } from '../scheduler/store.js';
import { SchedulerJobStatus as S } from '@devflow/shared/scheduler';

test('codegen 分支调用 runCodegen 并据 ok 置状态', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'cc-'));
  const store = new SchedulerStore({ dir: path.join(dir, 'sched'), logger: { warn() {}, error() {} } });
  const job = { jobId: 'j_1', maxRunMilliSecond: 60000, trigger: 'pipeline' };
  const task = { id: 'wpc_x', name: 'x', type: 'codegen', codegen: { us: 'US1', docsDir: dir, codeDir: dir }, runCwd: dir, uniqueKey: null };
  const queue = {
    parseParam: async () => ({ task, trigger: 'pipeline' }),
    getJob: async () => ({ status: S.RUNNING }),
    complete: async (_id, patch) => { queue._last = patch; },
    applyCallback: async () => ({}),
  };
  let called = false;
  const consumer = createConsumer({
    queue, store,
    runner: { run: async () => ({ exitCode: 0 }), stop() {} },
    worker: { hostport: '127.0.0.1:1', id: 'w' }, logger: { warn() {}, error() {} },
    runCodegen: async () => { called = true; return { ok: true, result: { commit: 'abc' } }; },
  });
  await consumer.execute(job);
  assert.equal(called, true);
  assert.equal(queue._last.status, S.SUCCESS);
});

test('init 分支调用 runInit 并据 ok 置状态', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'cc-init-'));
  const store = new SchedulerStore({ dir: path.join(dir, 'sched'), logger: { warn() {}, error() {} } });
  const job = { jobId: 'j_2', maxRunMilliSecond: 60000, trigger: 'manual' };
  const task = { id: 'wpi_x', name: 'init', type: 'init', init: { base: dir }, runCwd: dir, uniqueKey: null };
  const queue = {
    parseParam: async () => ({ task, trigger: 'manual' }),
    getJob: async () => ({ status: S.RUNNING }),
    complete: async (_id, patch) => { queue._last = patch; },
    applyCallback: async () => ({}),
  };
  let captured = null;
  const consumer = createConsumer({
    queue, store,
    runner: { run: async () => ({ exitCode: 0 }), stop() {} },
    worker: { hostport: '127.0.0.1:1', id: 'w' }, logger: { warn() {}, error() {} },
    runInit: async (args) => { captured = args; return { ok: true, result: { base: dir, phases: [{ id: 'readme', status: 'done' }] } }; },
  });
  await consumer.execute(job);
  assert.ok(captured, '应调用 runInit');
  assert.equal(captured.ctx.outputDir.startsWith(store.dir), true);
  assert.equal(queue._last.status, S.SUCCESS);
  assert.equal(queue._last.result.phases[0].id, 'readme');
});

test('init 分支 runInit 失败置 FAILED', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'cc-init-f-'));
  const store = new SchedulerStore({ dir: path.join(dir, 'sched'), logger: { warn() {}, error() {} } });
  const job = { jobId: 'j_3', maxRunMilliSecond: 60000, trigger: 'manual' };
  const task = { id: 'wpi_x', name: 'init', type: 'init', init: { base: dir }, runCwd: dir, uniqueKey: null };
  const queue = {
    parseParam: async () => ({ task, trigger: 'manual' }),
    getJob: async () => ({ status: S.RUNNING }),
    complete: async (_id, patch) => { queue._last = patch; },
    applyCallback: async () => ({}),
  };
  const consumer = createConsumer({
    queue, store,
    runner: { run: async () => ({ exitCode: 0 }), stop() {} },
    worker: { hostport: '127.0.0.1:1', id: 'w' }, logger: { warn() {}, error() {} },
    runInit: async () => ({ ok: false, error: 'generate: boom', result: { phases: [] } }),
  });
  await consumer.execute(job);
  assert.equal(queue._last.status, S.FAILED);
  assert.equal(queue._last.result.error, 'generate: boom');
});

test('docscan branch calls runDocAnalyze and sets status by ok', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'cc-docscan-'));
  const store = new SchedulerStore({ dir: path.join(dir, 'sched'), logger: { warn() {}, error() {} } });
  const job = { jobId: 'j_ds', maxRunMilliSecond: 60000, trigger: 'manual' };
  const task = { id: 'ds_x', name: 'scan', type: 'docscan', docscan: { base: dir, mode: 'detect' }, runCwd: dir, uniqueKey: null };
  const queue = {
    parseParam: async () => ({ task, trigger: 'manual' }),
    getJob: async () => ({ status: S.RUNNING }),
    complete: async (_id, patch) => { queue._last = patch; },
    applyCallback: async () => ({}),
  };
  let captured = null;
  const consumer = createConsumer({
    queue, store,
    runner: { run: async () => ({ exitCode: 0 }), stop() {} },
    worker: { hostport: '127.0.0.1:1', id: 'w' }, logger: { warn() {}, error() {} },
    runDocAnalyze: async (args) => { captured = args; return { ok: true, result: { ok: true, base: dir, slots: { knowledge: 'k' }, repos: [] } }; },
  });
  await consumer.execute(job);
  assert.ok(captured, 'should call runDocAnalyze');
  assert.equal(queue._last.status, S.SUCCESS);
  assert.equal(queue._last.result.slots.knowledge, 'k');
});
