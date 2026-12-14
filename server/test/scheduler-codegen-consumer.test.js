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
