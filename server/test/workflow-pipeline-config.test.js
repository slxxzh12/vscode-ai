import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createWorkflowPipelineMount } from '../workflow-pipeline/mount.js';
import { createStateStore } from '../workflow-pipeline/state.js';
import { createUsConfigStore } from '../pipeline/us-config.js';

function fakeRes() {
  const r = { code: 0, body: null };
  r.writeHead = (c) => { r.code = c; };
  r.end = (s) => { r.body = s ? JSON.parse(s) : null; };
  return r;
}
function req(method, url, body) {
  const chunks = body ? [Buffer.from(JSON.stringify(body))] : [];
  return {
    method, url,
    on: (ev, cb) => { if (ev === 'data') chunks.forEach(cb); if (ev === 'end') cb(); },
    destroy() {},
  };
}

function setup({ cfg, jobStatus = null, itemsA = { US_A: { status: 'pending' } } } = {}) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'mp-detect-'));
  const workflowsDir = path.join(dir, 'workflows_timer');
  fs.mkdirSync(path.join(workflowsDir, '300_代码生成工作流'), { recursive: true });
  fs.writeFileSync(path.join(workflowsDir, '300_代码生成工作流', '100_读取需求与方案.md'), '# read\n');
  const cfgFile = path.join(dir, 'config.json');
  const store = createUsConfigStore({ file: cfgFile });
  if (cfg) store.write(cfg);
  const stateA = createStateStore({ file: path.join(dir, 'state-repo_a.json') });
  stateA.write({ solutionDir: dir, baseline: [], revs: {}, items: itemsA });
  const stateB = createStateStore({ file: path.join(dir, 'state-repo_b.json') });
  stateB.write({ solutionDir: dir, baseline: [], revs: {}, items: { US_B: { status: 'failed' } } });
  const scheduler = {
    store: {
      getTask: () => null, ensureTask: () => ({}), updateTask: () => ({}),
      logFileFor: () => 'x.log', logPath: () => path.join(dir, 'x.log'),
    },
    queue: {
      topic: 'scheduler.jobs', partitionCount: async () => 16,
      enqueueTask: async () => ({ job: { jobId: 'j_1' } }), listJobs: async () => [],
      getJob: async () => (jobStatus === null ? null : { status: jobStatus }),
    },
  };
  const registry = {
    read: () => ({ activeId: 'repo_a', pipelines: [
      { id: 'repo_a', name: 'A', solutionDir: dir, codeDir: dir },
      { id: 'repo_b', name: 'B', solutionDir: dir, codeDir: dir },
    ] }),
    active: () => ({ id: 'repo_a', solutionDir: dir, codeDir: dir }),
    get: (id) => (['repo_a', 'repo_b'].includes(id) ? { id, solutionDir: dir, codeDir: dir } : null),
    configStore: () => store,
    add() {}, update() {}, remove() {}, setActive() {}, findByDir: () => null,
  };
  const mount = createWorkflowPipelineMount({
    dir, registry, scheduler,
    stateFor: (id) => (id === 'repo_b' ? stateB : stateA),
    workflowsDir, resolveBranchUser: () => 'u', today: () => '2026-12-16',
  });
  return { mount, store };
}

test('POST watch：首次开启且 detectStartDate 为空时写入当天，返回 config 含日期', async () => {
  const { mount, store } = setup();
  assert.equal(store.read().detectStartDate, '');
  const res = fakeRes();
  await mount(req('POST', '/api/pipeline/watch', { enabled: true }), res);
  assert.equal(res.code, 200);
  assert.equal(res.body.config.detectStartDate, '2026-12-16');
  assert.equal(res.body.detectStartDate, '2026-12-16');
  assert.equal(store.read().detectStartDate, '2026-12-16');
  assert.equal(store.read().watch, true);
});

test('POST watch：已有 detectStartDate 时保留原值', async () => {
  const { mount, store } = setup({ cfg: { watch: false, autoDev: false, detectStartDate: '2026-01-01' } });
  const res = fakeRes();
  await mount(req('POST', '/api/pipeline/watch', { enabled: true }), res);
  assert.equal(res.body.config.detectStartDate, '2026-01-01');
  assert.equal(store.read().detectStartDate, '2026-01-01');
});

test('POST config：运行中清空 detectStartDate 按当天写回；非空按值保存', async () => {
  const { mount, store } = setup({ cfg: { watch: true, autoDev: true, detectStartDate: '2026-01-01' } });
  const res = fakeRes();
  await mount(req('POST', '/api/pipeline/config', { detectStartDate: '' }), res);
  assert.equal(res.body.detectStartDate, '2026-12-16');
  assert.equal(store.read().detectStartDate, '2026-12-16');
  const res2 = fakeRes();
  await mount(req('POST', '/api/pipeline/config', { detectStartDate: '20261201' }), res2);
  assert.equal(res2.body.detectStartDate, '2026-12-01');
  const res3 = fakeRes();
  await mount(req('POST', '/api/pipeline/config', { baseBranch: 'release' }), res3);
  assert.equal(res3.body.detectStartDate, '2026-12-01', '未传 detectStartDate 时保留原值');
});

test('GET state：活跃作业的 running 项不被误标 interrupted，作业结束时才标记', async () => {
  const alive = setup({ jobStatus: 3, itemsA: { US_RUN: { status: 'running', lastJobId: 'j_live' } } });
  const r1 = fakeRes();
  await alive.mount(req('GET', '/api/pipeline/state'), r1);
  assert.equal(r1.body.items.US_RUN.status, 'running');
  assert.ok(!r1.body.items.US_RUN.error);

  const dead = setup({ jobStatus: 2, itemsA: { US_RUN: { status: 'running', lastJobId: 'j_dead' } } });
  const r2 = fakeRes();
  await dead.mount(req('GET', '/api/pipeline/state'), r2);
  assert.equal(r2.body.items.US_RUN.status, 'failed');
  assert.equal(r2.body.items.US_RUN.error, 'interrupted');
});

test('GET state?id=：按流水线读取状态，不传为活动流水线，不存在返回 404', async () => {
  const { mount } = setup();
  const r1 = fakeRes();
  await mount(req('GET', '/api/pipeline/state?id=repo_b'), r1);
  assert.equal(r1.code, 200);
  assert.ok(r1.body.items.US_B);
  assert.equal(r1.body.items.US_A, undefined);

  const r2 = fakeRes();
  await mount(req('GET', '/api/pipeline/state'), r2);
  assert.equal(r2.code, 200);
  assert.ok(r2.body.items.US_A);

  const r3 = fakeRes();
  await mount(req('GET', '/api/pipeline/state?id=nope'), r3);
  assert.equal(r3.code, 404);
  assert.equal(r3.body.error, 'not-found');
});
