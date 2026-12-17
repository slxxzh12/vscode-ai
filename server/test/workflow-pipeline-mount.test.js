import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createWorkflowPipelineMount } from '../workflow-pipeline/mount.js';
import { createStateStore } from '../workflow-pipeline/state.js';
import { hashPartition } from '../scheduler/queue/partition.js';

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

test('GET state 与 POST run 入队 codegen', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'mp-'));
  const workflowsDir = path.join(dir, 'workflows_timer');
  const srcWf = path.join(workflowsDir, '300_代码生成工作流');
  fs.mkdirSync(srcWf, { recursive: true });
  fs.writeFileSync(path.join(srcWf, '100_读取需求与方案.md'), '# read\n');
  fs.writeFileSync(path.join(srcWf, '200_编码实现.md'), '# code\n');
  const state = createStateStore({ file: path.join(dir, 'state-repo_a.json') });
  state.write({ solutionDir: dir, baseline: [], revs: {}, items: { US1: { status: 'pending' } } });
  let enqueued = null;
  let enqueuedOpts = null;
  const scheduler = {
    store: {
      getTask: () => null, ensureTask: () => ({}), updateTask: () => ({}),
      logFileFor: () => 'x.log', logPath: () => path.join(dir, 'x.log'),
      runDirFor: () => dir, reportPath: () => path.join(dir, 'r.md'), reportFileFor: () => 'r.md',
    },
    queue: { topic: 'scheduler.jobs', partitionCount: async () => 16, enqueueTask: async (task, opts) => { enqueued = task; enqueuedOpts = opts; return { job: { jobId: 'j_1' } }; }, listJobs: async () => [] },
    engine: { refreshAll() {}, manualRun: async () => {} },
  };
  const registry = {
    read: () => ({ activeId: 'repo_a', pipelines: [{ id: 'repo_a', name: 'A', solutionDir: dir, codeDir: dir }] }),
    active: () => ({ id: 'repo_a', solutionDir: dir, codeDir: dir }),
    get: (id) => ({ id, solutionDir: dir, codeDir: dir }),
    configStore: () => ({ read: () => ({ autoDev: true, autoMerge: true, watch: true, baseBranch: 'master' }), write: (c) => c }),
    add() {}, update() {}, remove() {}, setActive() {}, findByDir: () => null,
  };
  const mount = createWorkflowPipelineMount({ dir, registry, scheduler, stateFor: (id) => createStateStore({ file: path.join(dir, `state-${id}.json`) }), workflowsDir, resolveBranchUser: () => 'u' });
  const res = fakeRes();
  await mount(req('GET', '/api/pipeline/state'), res);
  assert.equal(res.code, 200);
  assert.ok(res.body.items.US1);
  const res2 = fakeRes();
  await mount(req('POST', '/api/pipeline/run', { id: 'repo_a', us: 'US1', head: '' }), res2);
  assert.equal(res2.code, 200);
  assert.equal(enqueued.type, 'codegen');
  assert.equal(enqueued.codegen.us, 'US1');
  assert.equal(enqueued.codegen.provider, 'auto');
  assert.equal(enqueued.codegen.deliveryFrom, '提交代码');
  assert.ok(enqueued.name.includes('US1'), '任务名应带上方案名');
  assert.ok(enqueued.codegen.subtaskDir, 'codegen.subtaskDir 应有值');
  assert.ok(fs.existsSync(path.join(enqueued.codegen.subtaskDir, '100_任务提示词.md')));
  const normCode = path.resolve(dir).replace(/\\/g, '/').replace(/\/+$/, '').toLowerCase();
  assert.equal(enqueued.partitionId, hashPartition('scheduler.jobs', `repo:${normCode}`, 16), '同仓应按代码仓路径固定分区');
  assert.equal(enqueued.uniqueKey, `${normCode}#US1`, '同一方案稳定一个 uniqueKey');
  assert.equal(enqueuedOpts.notBefore, undefined, '无 Timer 不延迟');
});

test('POST run：标题带 Timer 时按 notBefore 延迟入队，并清理任务定义 timerAt', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'mp-timer-'));
  const workflowsDir = path.join(dir, 'workflows_timer');
  const srcWf = path.join(workflowsDir, '300_代码生成工作流');
  fs.mkdirSync(srcWf, { recursive: true });
  fs.writeFileSync(path.join(srcWf, '100_读取需求与方案.md'), '# read\n');
  let enqueued = null;
  let enqueuedOpts = null;
  const updates = [];
  const scheduler = {
    store: {
      getTask: () => null, ensureTask: () => ({}), updateTask: (id, patch) => updates.push({ id, patch }),
      logFileFor: () => 'x.log', logPath: () => path.join(dir, 'x.log'),
    },
    queue: { topic: 'scheduler.jobs', partitionCount: async () => 16, enqueueTask: async (task, opts) => { enqueued = task; enqueuedOpts = opts; return { job: { jobId: 'j_timer' } }; }, listJobs: async () => [] },
  };
  const registry = {
    read: () => ({ activeId: 'repo_a', pipelines: [{ id: 'repo_a', name: 'A', solutionDir: dir, codeDir: dir }] }),
    active: () => ({ id: 'repo_a', solutionDir: dir, codeDir: dir }),
    get: (id) => ({ id, solutionDir: dir, codeDir: dir }),
    configStore: () => ({ read: () => ({ autoDev: true, autoMerge: true, watch: true, baseBranch: 'master' }), write: (c) => c }),
    add() {}, update() {}, remove() {}, setActive() {}, findByDir: () => null,
  };
  const mount = createWorkflowPipelineMount({ dir, registry, scheduler, stateFor: (id) => createStateStore({ file: path.join(dir, `state-${id}.json`) }), workflowsDir, resolveBranchUser: () => 'u' });
  const us = 'F0022-统一用户授权/US000026-20261214-方案【Timer：209912312359】';
  const res = fakeRes();
  await mount(req('POST', '/api/pipeline/run', { id: 'repo_a', us, head: '' }), res);
  assert.equal(res.code, 200);
  assert.equal(res.body.delayed, true);
  const expected = new Date(2099, 11, 31, 23, 59, 0, 0).getTime();
  assert.equal(enqueuedOpts.notBefore, expected);
  assert.equal(enqueuedOpts.scheduledAt, expected);
  assert.ok(enqueued.name.includes('方案【Timer：209912312359】'));
  assert.ok(updates.some((u) => u.id === 'wpc_repo_a' && u.patch.timerAt === null), '应清任务定义上的 timerAt 避免重复入队');
});

test('recoverInterrupted：自动把 interrupted 项重新入队；running 但作业仍在跑不重排', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'mp-recover-'));
  const workflowsDir = path.join(dir, 'workflows_timer');
  const srcWf = path.join(workflowsDir, '300_代码生成工作流');
  fs.mkdirSync(srcWf, { recursive: true });
  fs.writeFileSync(path.join(srcWf, '100_读取需求与方案.md'), '# read\n');
  const state = createStateStore({ file: path.join(dir, 'state-repo_a.json') });
  state.write({
    solutionDir: dir, baseline: [], revs: {},
    items: {
      US_INT: { status: 'failed', error: 'interrupted', attempts: 1 },
      US_RUN: { status: 'running', error: null, attempts: 1, lastJobId: 'j_running' },
    },
  });
  const enqueued = [];
  const scheduler = {
    store: {
      getTask: () => null, ensureTask: () => ({}), updateTask: () => ({}),
      logFileFor: () => 'x.log', logPath: () => path.join(dir, 'x.log'),
    },
    queue: {
      topic: 'scheduler.jobs', partitionCount: async () => 16,
      enqueueTask: async (task, opts) => { enqueued.push({ task, opts }); return { job: { jobId: 'j_new' } }; },
      listJobs: async () => [],
      getJob: async (id) => ({ jobId: id, status: id === 'j_running' ? 3 : 2 }),
    },
  };
  const registry = {
    read: () => ({ activeId: 'repo_a', pipelines: [{ id: 'repo_a', name: 'A', solutionDir: dir, codeDir: dir }] }),
    active: () => ({ id: 'repo_a', solutionDir: dir, codeDir: dir }),
    get: (id) => ({ id, solutionDir: dir, codeDir: dir }),
    configStore: () => ({ read: () => ({ autoDev: true, autoMerge: true, watch: true, baseBranch: 'master' }), write: (c) => c }),
    add() {}, update() {}, remove() {}, setActive() {}, findByDir: () => null,
  };
  const mount = createWorkflowPipelineMount({ dir, registry, scheduler, stateFor: (id) => createStateStore({ file: path.join(dir, `state-${id}.json`) }), workflowsDir, resolveBranchUser: () => 'u' });
  const r = await mount.recoverInterrupted();
  assert.equal(r.retried.length, 1);
  assert.equal(r.retried[0].us, 'US_INT');
  assert.equal(enqueued.length, 1);
  assert.equal(enqueued[0].task.codegen.us, 'US_INT');
  const st = state.read();
  assert.equal(st.items.US_INT.status, 'pending');
  assert.equal(st.items.US_INT.error, 'interrupted');
  assert.equal(st.items.US_RUN.status, 'running');
});

test('POST run：未完成方案已有上次 sessionId 时直接续接会话并发送未完成步骤，不新入队', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'mp-cont-'));
  const workflowsDir = path.join(dir, 'workflows_timer');
  const srcWf = path.join(workflowsDir, '300_代码生成工作流');
  fs.mkdirSync(srcWf, { recursive: true });
  fs.writeFileSync(path.join(srcWf, '100_读取需求与方案.md'), '# read\n');
  const subtaskDir = path.join(dir, 'subtask');
  fs.mkdirSync(subtaskDir, { recursive: true });
  fs.writeFileSync(path.join(subtaskDir, '100_任务提示词.md'), '# p\n');
  const stateFile = path.join(dir, 'state-repo_a.json');
  const state = createStateStore({ file: stateFile });
  const us = 'US_CONT-20261216-未完成';
  state.write({ solutionDir: dir, baseline: [], revs: {}, items: { [us]: { status: 'failed', attempts: 1, lastJobId: 'j_prev', finishedAt: 1 } } });
  const taskId = 'wpc_repo_a';
  const logsDir = path.join(dir, 'logs');
  fs.mkdirSync(path.join(logsDir, taskId), { recursive: true });
  fs.writeFileSync(path.join(logsDir, taskId, 'j_prev.session'), 'ses_keep', 'utf8');
  fs.mkdirSync(path.join(dir, 'tasks', taskId, 'j_prev'), { recursive: true });
  fs.writeFileSync(path.join(dir, 'tasks', taskId, 'j_prev', 'workflow-state.json'), JSON.stringify({ total: 3, failedIndex: 1, completedThrough: 0, sessionId: 'ses_keep', status: 'failed' }), 'utf8');
  let enqueued = 0;
  let captured = null;
  let resolved = false;
  const scheduler = {
    store: {
      getTask: () => null, ensureTask: () => ({}), updateTask: () => ({}),
      logFileFor: (id, runId) => path.join(id, runId + '.log'),
      logPath: (rel) => path.join(logsDir, rel),
      runDirFor: (id, runId) => path.join(dir, 'tasks', id, runId),
      reportPath: () => path.join(dir, 'r.md'), reportFileFor: () => 'r.md',
    },
    queue: {
      topic: 'scheduler.jobs', partitionCount: async () => 16,
      enqueueTask: async () => { enqueued += 1; return { job: { jobId: 'j_new' } }; },
      listJobs: async () => [],
      getJob: async (id) => (id === 'j_prev' ? {
        jobId: 'j_prev', status: 2, result: JSON.stringify({ agentSessionId: 'ses_keep' }),
        paramStr: JSON.stringify({ task: { codegen: { id: 'repo_a', us, subtaskDir } } }),
      } : null),
    },
    engine: { refreshAll() {}, manualRun: async () => {} },
  };
  const registry = {
    read: () => ({ activeId: 'repo_a', pipelines: [{ id: 'repo_a', name: 'A', solutionDir: dir, codeDir: dir }] }),
    active: () => ({ id: 'repo_a', solutionDir: dir, codeDir: dir }),
    get: (id) => ({ id, solutionDir: dir, codeDir: dir }),
    configStore: () => ({ read: () => ({ autoDev: true, autoMerge: true, watch: true, baseBranch: 'master' }), write: (c) => c }),
    add() {}, update() {}, remove() {}, setActive() {}, findByDir: () => null,
  };
  const mount = createWorkflowPipelineMount({
    dir, registry, scheduler, stateFor: () => state, workflowsDir, resolveBranchUser: () => 'u',
    runCodegen: async (args) => { captured = args; resolved = true; return { ok: true }; },
    aiBin: 'opencode', opencodeDataDir: path.join(dir, 'opencode-data'),
  });
  const res = fakeRes();
  await mount(req('POST', '/api/pipeline/run', { id: 'repo_a', us, head: '' }), res);
  await new Promise((r) => setTimeout(r, 20));
  assert.equal(res.code, 200);
  assert.equal(res.body.continued, true);
  assert.equal(res.body.start, 1, '应从上次失败步骤继续');
  assert.equal(res.body.sessionId, 'ses_keep');
  assert.equal(resolved, true);
  assert.equal(enqueued, 0, '续接会话不应再往任务队列新增作业');
  assert.equal(captured.task.codegen.us, us);
  assert.equal(captured.task.codegen.workflowStart, 1, '应带上未完成步骤起始索引');
  assert.ok(captured.logPath.startsWith(logsDir), '日志与 session 文件仍落调度日志目录');
  assert.ok(captured.stateFile.endsWith('workflow-state.json'));
});

test('POST run 命中同 uniqueKey 活跃作业：返回 deduped 且不报错', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'mp2-'));
  const workflowsDir = path.join(dir, 'workflows_timer');
  const srcWf = path.join(workflowsDir, '300_代码生成工作流');
  fs.mkdirSync(srcWf, { recursive: true });
  fs.writeFileSync(path.join(srcWf, '100_读取需求与方案.md'), '# read\n');
  const scheduler = {
    store: {
      getTask: () => null, ensureTask: () => ({}), updateTask: () => ({}),
      logFileFor: () => 'x.log', logPath: () => path.join(dir, 'x.log'),
    },
    queue: { topic: 'scheduler.jobs', partitionCount: async () => 16, enqueueTask: async () => ({ error: 'unique-conflict' }), listJobs: async () => [] },
  };
  const registry = {
    read: () => ({ activeId: 'repo_a', pipelines: [{ id: 'repo_a', name: 'A', solutionDir: dir, codeDir: dir }] }),
    active: () => ({ id: 'repo_a', solutionDir: dir, codeDir: dir }),
    get: (id) => ({ id, solutionDir: dir, codeDir: dir }),
    configStore: () => ({ read: () => ({ autoDev: true, autoMerge: true, watch: true, baseBranch: 'master' }), write: (c) => c }),
    add() {}, update() {}, remove() {}, setActive() {}, findByDir: () => null,
  };
  const mount = createWorkflowPipelineMount({ dir, registry, scheduler, stateFor: (id) => createStateStore({ file: path.join(dir, `state-${id}.json`) }), workflowsDir, resolveBranchUser: () => 'u' });
  const res = fakeRes();
  await mount(req('POST', '/api/pipeline/run', { id: 'repo_a', us: 'US_DUP', head: '' }), res);
  assert.equal(res.code, 200);
  assert.equal(res.body.deduped, true);
});
