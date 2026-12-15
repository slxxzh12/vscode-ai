import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { SchedulerStore } from '../scheduler/store.js';
import { createConsumer } from '../scheduler/queue/consumer.js';

test('AI 任务 ai.promptFile 每次执行读取描述文件最新内容', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'qcons-pf-'));
  const store = new SchedulerStore({ dir });
  const desc = path.join(dir, '描述.md');
  fs.writeFileSync(desc, 'run alpha');
  const task = store.createTask({
    name: 'pf', type: 'ai',
    ai: { source: 'prompt', prompt: 'stale', promptFile: desc },
    schedule: { mode: 'interval', interval: { every: 1, unit: 'hour' } },
  }).task;
  const snap = { task, trigger: 'manual', scheduledAt: 1, createMachineId: 'm1' };
  let completed = null;
  const queue = {
    claim: async () => ({ jobId: 'jpf', partitionId: 0, paramStr: JSON.stringify(snap), maxRunMilliSecond: 1000 }),
    parseParam: async (job) => JSON.parse(job.paramStr),
    complete: async (id, r) => { completed = { id, ...r }; },
    listJobs: async () => [],
    getJob: async () => ({ jobId: 'jpf', status: 3, result: null }),
  };
  const specs = [];
  const runner = {
    run: async ({ spec }) => {
      specs.push(spec);
      const fi = spec.args.indexOf('--file');
      assert.ok(fi > 0);
      assert.match(fs.readFileSync(spec.args[fi + 1], 'utf8'), /run alpha/);
      return { exitCode: 0, timedOut: false, durationMs: 2, stdout: '' };
    },
    stop: () => true,
  };
  const c = createConsumer({
    queue, store, runner, worker: { id: 'm1:scheduler.jobs', hostport: 'w:1', machineId: 'm1' },
    aiPromptLoader: () => '', now: () => 1000, pollMs: 999999,
  });
  await c.runOnce(0);
  assert.equal(completed.status, 1);
});

test('编辑提示词后清除 promptFile，避免再次执行仍读旧描述文件', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'qcons-pf2-'));
  const store = new SchedulerStore({ dir });
  const desc = path.join(dir, '描述.md');
  fs.writeFileSync(desc, 'old');
  const task = store.createTask({
    name: 'pf2', type: 'ai',
    ai: { source: 'prompt', prompt: 'old', promptFile: desc },
    schedule: { mode: 'interval', interval: { every: 1, unit: 'hour' } },
  }).task;
  const r = store.updateTask(task.id, { ai: { source: 'prompt', prompt: 'new', promptFile: desc } });
  assert.equal(r.task.ai.prompt, 'new');
  assert.equal(r.task.ai.promptFile, null);
});
