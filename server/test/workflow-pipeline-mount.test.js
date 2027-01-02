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
  assert.ok(enqueued.name.includes('A'), '任务名应带上流水线名');
  assert.equal(enqueued.codegen.pipelineName, 'A');
  assert.ok(enqueued.codegen.subtaskDir, 'codegen.subtaskDir 应有值');
  assert.ok(fs.existsSync(path.join(enqueued.codegen.subtaskDir, '001_任务提示词.md')));
  const normCode = path.resolve(dir).replace(/\\/g, '/').replace(/\/+$/, '').toLowerCase();
  assert.equal(enqueued.partitionId, hashPartition('scheduler.jobs', `repo:${normCode}#user:u`, 16), '同仓同用户应按代码仓+工号固定分区');
  assert.equal(enqueued.codegen.branchUser, 'u');
  assert.ok(enqueued.codegen.workDir.startsWith(path.join(dir, 'worktrees')), '每用户应使用独立 workDir');
  assert.equal(enqueued.uniqueKey, `${normCode}#US1`, '同一方案稳定一个 uniqueKey');
  assert.equal(enqueuedOpts.notBefore, undefined, '无 Timer 不延迟');
});

test('POST run：按仓+工号分区并使用每用户独立 workDir（不再按 US 建 worktree）', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'mp-wt-'));
  const code = fs.mkdtempSync(path.join(os.tmpdir(), 'mp-wt-code-'));
  const workflowsDir = path.join(dir, 'workflows_timer');
  const srcWf = path.join(workflowsDir, '300_代码生成工作流');
  fs.mkdirSync(srcWf, { recursive: true });
  fs.writeFileSync(path.join(srcWf, '100_读取需求与方案.md'), '# read\n');
  let enqueued = null;
  let stored = { id: 'wpc_repo_a', maxRunPerServer: 2 };
  const scheduler = {
    store: {
      getTask: () => stored,
      ensureTask: (id, input) => { stored = { id, ...input }; return { task: stored, created: true }; },
      updateTask: (id, patch) => { stored = { ...stored, ...patch, id }; return { task: stored }; },
      logFileFor: () => 'x.log', logPath: () => path.join(dir, 'x.log'),
      runDirFor: () => dir, reportPath: () => path.join(dir, 'r.md'), reportFileFor: () => 'r.md',
    },
    queue: { topic: 'scheduler.jobs', partitionCount: async () => 16, enqueueTask: async (task) => { enqueued = task; return { job: { jobId: 'j_wt' } }; }, listJobs: async () => [] },
    engine: { refreshAll() {}, manualRun: async () => {} },
  };
  const registry = {
    read: () => ({ activeId: 'repo_a', pipelines: [{ id: 'repo_a', name: 'A', solutionDir: dir, codeDir: code }] }),
    active: () => ({ id: 'repo_a', solutionDir: dir, codeDir: code }),
    get: (id) => ({ id, solutionDir: dir, codeDir: code }),
    configStore: () => ({ read: () => ({ autoDev: true, autoMerge: true, watch: true, baseBranch: 'master' }), write: (c) => c }),
    add() {}, update() {}, remove() {}, setActive() {}, findByDir: () => null,
  };
  const mount = createWorkflowPipelineMount({ dir, registry, scheduler, stateFor: (id) => createStateStore({ file: path.join(dir, `state-${id}.json`) }), workflowsDir, resolveBranchUser: () => 'u' });
  const res = fakeRes();
  await mount(req('POST', '/api/pipeline/run', { id: 'repo_a', us: 'US1', head: '' }), res);
  assert.equal(res.code, 200);
  assert.ok(enqueued.codegen.workDir, '应写入每用户独立 workDir');
  assert.ok(enqueued.codegen.workDir.startsWith(path.join(dir, 'worktrees')));
  assert.ok(enqueued.codegen.workDir.endsWith(path.join('repo_a', 'u')), 'workDir 按工号命名');
  assert.equal(enqueued.codegen.branchUser, 'u');
  assert.ok(enqueued.codegen.subtaskDir.startsWith(code), '子任务工作流放在代码仓 .devflow 下，不写进 worktree');
  const normCode = path.resolve(code).replace(/\\/g, '/').replace(/\/+$/, '').toLowerCase();
  assert.equal(enqueued.partitionId, hashPartition('scheduler.jobs', `repo:${normCode}#user:u`, 16));
  assert.equal(enqueued.codegen.codeDir, code, '原代码仓路径仍保留用于创建 worktree');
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
  const us = 'F0022-统一用户授权/US000026-20261214-方案【Timer：20991231235900】';
  const res = fakeRes();
  await mount(req('POST', '/api/pipeline/run', { id: 'repo_a', us, head: '' }), res);
  assert.equal(res.code, 200);
  assert.equal(res.body.delayed, true);
  const expected = new Date(2099, 11, 31, 23, 59, 0, 0).getTime();
  assert.equal(enqueuedOpts.notBefore, expected);
  assert.equal(enqueuedOpts.scheduledAt, expected);
  assert.ok(enqueued.name.includes('方案【Timer：20991231235900】'));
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

test('POST run：未完成方案已有上次 sessionId 时入队续接作业（临时工作流目录 + 真实 jobId）', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'mp-cont-'));
  const workflowsDir = path.join(dir, 'workflows_timer');
  const srcWf = path.join(workflowsDir, '300_代码生成工作流');
  fs.mkdirSync(srcWf, { recursive: true });
  fs.writeFileSync(path.join(srcWf, '100_读取需求与方案.md'), '# read\n');
  const subtaskDir = path.join(dir, 'subtask');
  fs.mkdirSync(subtaskDir, { recursive: true });
  fs.writeFileSync(path.join(subtaskDir, '001_任务提示词.md'), '# p\n');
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
  let enqueuedTask = null;
  let captured = null;
  let resolved = false;
  const lastEnqueuedTask = () => enqueuedTask;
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
      enqueueTask: async (task) => { enqueued += 1; enqueuedTask = task; return { job: { jobId: 'j_new' } }; },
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
  assert.equal(res.body.jobId, 'j_new', '续接应返回真实队列作业 id');
  assert.equal(resolved, false, '不应直接执行 runCodegen，必须进队列等待系统调度');
  assert.equal(enqueued, 1, '续接应新增一个队列作业');
  assert.equal(captured, null);
  const contTask = lastEnqueuedTask();
  assert.equal(contTask.codegen.us, us);
  assert.equal(contTask.codegen.workflowStart, 1, '应带上未完成步骤起始索引');
  assert.ok(contTask.codegen.subtaskDir, '应在临时工作流目录中新建/复用工作流');
  assert.ok(fs.existsSync(contTask.codegen.subtaskDir), '工作流目录应存在');
  const st = state.read();
  assert.equal(st.items[us].status, 'pending');
  assert.equal(st.items[us].lastJobId, 'j_new');
});

function initScheduler(dir, opts = {}) {
  const state = { tasks: new Map(), enqueued: [], jobs: new Map() };
  return {
    state,
    scheduler: {
      store: {
        getTask: (id) => state.tasks.get(id) || null,
        ensureTask: (id, input) => { state.tasks.set(id, { ...input, id }); return { created: true }; },
        updateTask: (id, patch) => { state.tasks.set(id, { ...(state.tasks.get(id) || { id }), ...patch }); },
        logFileFor: () => 'x.log', logPath: () => path.join(dir, 'x.log'),
        runDirFor: (id, runId) => path.join(dir, 'tasks', id, runId),
      },
      queue: {
        topic: 'scheduler.jobs', partitionCount: async () => 16,
        enqueueTask: opts.enqueueTask || (async (task, o) => { state.enqueued.push({ task, opts: o }); return { job: { jobId: 'j_init1' } }; }),
        listJobs: opts.listJobs || (async () => []),
        getJob: opts.getJob || (async () => null),
      },
      engine: { refreshAll() {}, manualRun: async () => {} },
    },
  };
}
const EMPTY_REGISTRY = {
  read: () => ({ activeId: 'repo_a', pipelines: [] }),
  active: () => ({}), get: () => null,
  configStore: () => ({ read: () => ({}), write: (c) => c }),
  add() {}, update() {}, remove() {}, setActive() {}, findByDir: () => null,
};

test('POST /api/pipeline/init 入队 init 任务；非法 base 返回 400', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'mp-init-'));
  const base = path.join(dir, 'docs-base');
  fs.mkdirSync(base, { recursive: true });
  const { scheduler, state } = initScheduler(dir);
  const mount = createWorkflowPipelineMount({ dir, registry: EMPTY_REGISTRY, scheduler, stateFor: () => createStateStore({ file: path.join(dir, 's.json') }) });
  const res = fakeRes();
  await mount(req('POST', '/api/pipeline/init', { base }), res);
  assert.equal(res.code, 200);
  assert.equal(res.body.ok, true);
  assert.equal(res.body.jobId, 'j_init1');
  assert.equal(res.body.taskId, state.enqueued[0].task.id);
  assert.equal(state.enqueued[0].task.weight, 800);
  assert.equal(res.body.deduped, false);
  assert.equal(state.enqueued.length, 1);
  const task = state.enqueued[0].task;
  assert.equal(task.type, 'init');
  assert.equal(task.init.base, path.resolve(base));
  assert.ok(task.uniqueKey.startsWith('init:'));
  assert.equal(state.tasks.size, 1);

  const bad1 = fakeRes();
  await mount(req('POST', '/api/pipeline/init', {}), bad1);
  assert.equal(bad1.code, 400);
  assert.equal(bad1.body.error, 'bad-base');
  const bad2 = fakeRes();
  await mount(req('POST', '/api/pipeline/init', { base: path.join(dir, 'missing') }), bad2);
  assert.equal(bad2.code, 400);
});

test('GET /api/pipeline/init/done 按根目录 void.done 判断是否已初始化', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'mp-init-done-'));
  const base = path.join(dir, 'docs-base');
  fs.mkdirSync(base, { recursive: true });
  const { scheduler } = initScheduler(dir);
  const mount = createWorkflowPipelineMount({ dir, registry: EMPTY_REGISTRY, scheduler, stateFor: () => createStateStore({ file: path.join(dir, 's.json') }) });
  const r1 = fakeRes();
  await mount(req('GET', '/api/pipeline/init/done?base=' + encodeURIComponent(base)), r1);
  assert.equal(r1.code, 200);
  assert.equal(r1.body.done, false);

  fs.writeFileSync(path.join(base, 'void.done'), 'status=success\n', 'utf8');
  const r2 = fakeRes();
  await mount(req('GET', '/api/pipeline/init/done?base=' + encodeURIComponent(base)), r2);
  assert.equal(r2.code, 200);
  assert.equal(r2.body.done, true);

  const bad = fakeRes();
  await mount(req('GET', '/api/pipeline/init/done'), bad);
  assert.equal(bad.code, 400);
  assert.equal(bad.body.error, 'bad-base');
});

test('POST /api/pipeline/init 支持手动填写多个代码仓地址与分支；非法 URL/分支返回 400', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'mp-init-repos-'));
  const base = path.join(dir, 'docs-base');
  fs.mkdirSync(base, { recursive: true });
  const { scheduler, state } = initScheduler(dir);
  const mount = createWorkflowPipelineMount({ dir, registry: EMPTY_REGISTRY, scheduler, stateFor: () => createStateStore({ file: path.join(dir, 's.json') }) });
  const res = fakeRes();
  await mount(req('POST', '/api/pipeline/init', {
    base,
    repos: [
      { url: 'https://github.com/a/one.git', branch: 'master' },
      { url: 'https://github.com/a/two.git', branch: 'develop' },
    ],
  }), res);
  assert.equal(res.code, 200);
  assert.equal(state.enqueued.length, 1);
  assert.deepEqual(state.enqueued[0].task.init.repos, [
    { url: 'https://github.com/a/one.git', branch: 'master' },
    { url: 'https://github.com/a/two.git', branch: 'develop' },
  ]);

  const badUrl = fakeRes();
  await mount(req('POST', '/api/pipeline/init', { base, repos: [{ url: 'file:///tmp/x' }] }), badUrl);
  assert.equal(badUrl.code, 400);
  assert.equal(badUrl.body.error, 'bad-url');

  const badBranch = fakeRes();
  await mount(req('POST', '/api/pipeline/init', { base, repos: [{ url: 'https://github.com/a/one.git', branch: 'bad..branch' }] }), badBranch);
  assert.equal(badBranch.code, 400);
  assert.equal(badBranch.body.error, 'bad-branch');
});

test('POST /api/pipeline/self-verify/run：按配置设置代码仓并创建执行验证的 AI 任务', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'mp-selfverify-'));
  const verifyDir = path.join(dir, 'docs', 'verify');
  const codeDir = path.join(dir, 'code');
  fs.mkdirSync(verifyDir, { recursive: true });
  fs.mkdirSync(codeDir, { recursive: true });
  fs.writeFileSync(path.join(verifyDir, '01-验证.md'), '# 验证\n', 'utf8');
  fs.writeFileSync(path.join(verifyDir, 'verify.config.json'), JSON.stringify({
    setup: { files: [{ to: 'config/test.json', content: '{"mode":"test"}' }] },
  }), 'utf8');
  const createdTasks = [];
  const runs = [];
  const scheduler = {
    store: {
      dir: path.join(dir, 'sched'),
      createTask: (input) => { const task = { id: 't_sv1', ...input }; createdTasks.push(task); return { task }; },
      promptTextOf: () => '',
    },
    queue: { recordPrompt: async () => {} },
    engine: {
      reschedule() {}, notifyTasksChanged() {},
      manualRun: async (id) => { runs.push(id); return { job: { jobId: 'j_sv1' } }; },
    },
  };
  const mount = createWorkflowPipelineMount({ dir, registry: EMPTY_REGISTRY, scheduler, stateFor: () => createStateStore({ file: path.join(dir, 's.json') }) });
  const res = fakeRes();
  await mount(req('POST', '/api/pipeline/self-verify/run', { verifyDir, codeDir }), res);
  assert.equal(res.code, 200);
  assert.equal(res.body.ok, true);
  assert.equal(res.body.taskId, 't_sv1');
  assert.equal(res.body.jobId, 'j_sv1');
  assert.deepEqual(res.body.docs, ['01-验证.md']);
  assert.equal(fs.readFileSync(path.join(codeDir, 'config', 'test.json'), 'utf8'), '{"mode":"test"}');
  assert.equal(createdTasks[0].type, 'ai');
  assert.equal(createdTasks[0].cwd, codeDir);
  const svWfDir = createdTasks[0].ai.workflowDir;
  assert.ok(svWfDir && fs.existsSync(svWfDir), '自验证应准备 workflows_temp 工作流目录');
  const svStep = fs.readFileSync(path.join(svWfDir, '100_任务提示词.md'), 'utf8');
  assert.ok(svStep.includes('01-验证.md'));
  assert.ok(svStep.includes(verifyDir.replace(/\\/g, '/')));
  assert.deepEqual(runs, ['t_sv1']);

  const bad = fakeRes();
  await mount(req('POST', '/api/pipeline/self-verify/run', { verifyDir: path.join(dir, 'nope'), codeDir }), bad);
  assert.equal(bad.code, 400);

  const empty = path.join(dir, 'empty-verify');
  fs.mkdirSync(empty, { recursive: true });
  const noDocs = fakeRes();
  await mount(req('POST', '/api/pipeline/self-verify/run', { verifyDir: empty, codeDir }), noDocs);
  assert.equal(noDocs.code, 400);
  assert.equal(noDocs.body.error, 'no-verify-docs');
});

test('GET /api/pipeline/solution-latest 返回方案仓最新更新文档时间；非法目录 400', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'mp-sol-latest-'));
  const sol = path.join(dir, 'docs', 'version');
  fs.mkdirSync(sol, { recursive: true });
  const file = path.join(sol, 'a.md');
  fs.writeFileSync(file, 'x', 'utf8');
  const { scheduler } = initScheduler(dir);
  const mount = createWorkflowPipelineMount({ dir, registry: EMPTY_REGISTRY, scheduler, stateFor: () => createStateStore({ file: path.join(dir, 's.json') }) });
  const res = fakeRes();
  await mount(req('GET', '/api/pipeline/solution-latest?dir=' + encodeURIComponent(sol)), res);
  assert.equal(res.code, 200);
  assert.equal(res.body.ok, true);
  assert.ok(Number(res.body.latestAt) > 0);
  const bad = fakeRes();
  await mount(req('GET', '/api/pipeline/solution-latest?dir'), bad);
  assert.equal(bad.code, 400);
});

test('POST /api/pipeline/init 同 base 活跃作业去重；GET status 返回阶段并支持按 base 查询', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'mp-init2-'));
  const base = path.join(dir, 'docs-base');
  fs.mkdirSync(base, { recursive: true });
  const job = { jobId: 'j_active', taskId: 'wpi_x', status: 3, result: JSON.stringify({ phases: [{ id: 'readme', status: 'done' }] }) };
  const { scheduler } = initScheduler(dir, {
    enqueueTask: async () => ({ error: 'unique-conflict' }),
    listJobs: async () => [{ jobId: 'j_active', status: 3, createTime: 10 }],
    getJob: async (id) => (id === 'j_active' ? job : null),
  });
  const mount = createWorkflowPipelineMount({ dir, registry: EMPTY_REGISTRY, scheduler, stateFor: () => createStateStore({ file: path.join(dir, 's.json') }) });
  const res = fakeRes();
  await mount(req('POST', '/api/pipeline/init', { base }), res);
  assert.equal(res.code, 200);
  assert.equal(res.body.deduped, true);
  assert.equal(res.body.jobId, 'j_active');
  assert.ok(res.body.taskId);

  const st = fakeRes();
  await mount(req('GET', '/api/pipeline/init/status?jobId=j_active'), st);
  assert.equal(st.code, 200);
  assert.equal(st.body.jobId, 'j_active');
  assert.equal(st.body.taskId, 'wpi_x');
  assert.equal(st.body.status, 3);
  assert.deepEqual(st.body.result.phases.map((p) => p.id), ['readme']);

  const byBase = fakeRes();
  await mount(req('GET', '/api/pipeline/init/status?base=' + encodeURIComponent(base)), byBase);
  assert.equal(byBase.code, 200);
  assert.equal(byBase.body.jobId, 'j_active');

  const noArgs = fakeRes();
  await mount(req('GET', '/api/pipeline/init/status'), noArgs);
  assert.equal(noArgs.code, 400);
  const badId = fakeRes();
  await mount(req('GET', '/api/pipeline/init/status?jobId=bad'), badId);
  assert.equal(badId.code, 400);
  const notFound = fakeRes();
  await mount(req('GET', '/api/pipeline/init/status?jobId=j_nope'), notFound);
  assert.equal(notFound.code, 404);
});

test('POST /api/pipeline/init 已有运行中/排队中作业时直接复用，不再新建入队', async () => {
  for (const status of [0, 3, 4]) {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'mp-init-active-'));
    const base = path.join(dir, 'docs-base');
    fs.mkdirSync(base, { recursive: true });
    let enqCalls = 0;
    const existing = { jobId: `j_active_${status}`, taskId: 'wpi_x', status, createTime: 10, result: '{}' };
    const { scheduler, state } = initScheduler(dir, {
      enqueueTask: async () => { enqCalls += 1; return { job: { jobId: 'j_new' } }; },
      listJobs: async () => [existing],
      getJob: async (id) => (id === existing.jobId ? existing : null),
    });
    const mount = createWorkflowPipelineMount({ dir, registry: EMPTY_REGISTRY, scheduler, stateFor: () => createStateStore({ file: path.join(dir, 's.json') }) });
    const res = fakeRes();
    await mount(req('POST', '/api/pipeline/init', { base }), res);
    assert.equal(res.code, 200);
    assert.equal(res.body.deduped, true, `status=${status} 应去重`);
    assert.equal(res.body.jobId, existing.jobId);
    assert.equal(enqCalls, 0, `status=${status} 不应再调用 enqueueTask`);
    const task = [...state.tasks.values()][0] || {};
    assert.ok(task.uniqueKey && task.uniqueKey.startsWith('init:'));
  }
});

test('GET /api/pipeline/init/status 运行中读取 init-progress.json', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'mp-init3-'));
  const base = path.join(dir, 'docs-base');
  fs.mkdirSync(base, { recursive: true });
  const runDir = path.join(dir, 'tasks', 'wpi_x', 'j_run');
  fs.mkdirSync(runDir, { recursive: true });
  fs.writeFileSync(path.join(runDir, 'init-progress.json'), JSON.stringify({
    base, phases: [{ id: 'readme', status: 'done' }, { id: 'clone', status: 'pending' }],
  }), 'utf8');
  const { scheduler } = initScheduler(dir, {
    getJob: async (id) => (id === 'j_run' ? { jobId: 'j_run', taskId: 'wpi_x', status: 3, result: null } : null),
  });
  const mount = createWorkflowPipelineMount({ dir, registry: EMPTY_REGISTRY, scheduler, stateFor: () => createStateStore({ file: path.join(dir, 's.json') }) });
  const res = fakeRes();
  await mount(req('GET', '/api/pipeline/init/status?jobId=j_run'), res);
  assert.equal(res.code, 200);
  assert.equal(res.body.result.phases[0].status, 'done');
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

test('POST /api/pipeline/scan：方案仓有更新时立即入队 codegen（含自验证工作流）', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'mp-scan-'));
  const workflowsDir = path.join(dir, 'workflows_timer');
  const srcWf = path.join(workflowsDir, '300_代码生成工作流');
  fs.mkdirSync(srcWf, { recursive: true });
  fs.writeFileSync(path.join(srcWf, '100_读取需求与方案.md'), '# read\n');
  fs.writeFileSync(path.join(srcWf, '200_编码实现.md'), '# code\n');
  const us = 'US000001-20261217-方案';
  fs.mkdirSync(path.join(dir, us), { recursive: true });
  fs.writeFileSync(path.join(dir, us, '01-需求分析.md'), '# plan\n');
  const state = createStateStore({ file: path.join(dir, 'state-repo_a.json') });
  state.write({ solutionDir: dir, baseline: [], revs: {}, items: {} });
  const enqueued = [];
  const scheduler = {
    store: {
      getTask: () => null, ensureTask: () => ({}), updateTask: () => ({}),
      logFileFor: () => 'x.log', logPath: () => path.join(dir, 'x.log'),
      runDirFor: () => dir, reportPath: () => path.join(dir, 'r.md'), reportFileFor: () => 'r.md',
    },
    queue: { topic: 'scheduler.jobs', partitionCount: async () => 16, enqueueTask: async (task) => { enqueued.push(task); return { job: { jobId: 'j_' + enqueued.length } }; }, listJobs: async () => [] },
    engine: { refreshAll() {}, manualRun: async () => {} },
  };
  const registry = {
    read: () => ({ activeId: 'repo_a', pipelines: [{ id: 'repo_a', name: 'A', solutionDir: dir, codeDir: dir }] }),
    active: () => ({ id: 'repo_a', solutionDir: dir, codeDir: dir }),
    get: (id) => ({ id, solutionDir: dir, codeDir: dir }),
    configStore: () => ({ read: () => ({ autoDev: false, watch: false, baseBranch: 'master', detectStartDate: '2026-12-17' }), write: (c) => c }),
    add() {}, update() {}, remove() {}, setActive() {}, findByDir: () => null,
  };
  const mount = createWorkflowPipelineMount({ dir, registry, scheduler, stateFor: () => state, workflowsDir, resolveBranchUser: () => 'u' });
  const res = fakeRes();
  await mount(req('POST', '/api/pipeline/scan', { id: 'repo_a' }), res);
  assert.equal(res.code, 200);
  assert.equal(res.body.ok, true);
  assert.deepEqual(res.body.targets, [us]);
  assert.equal(enqueued.length, 1);
  assert.equal(enqueued[0].type, 'codegen');
  assert.equal(enqueued[0].codegen.us, us);
  assert.ok(enqueued[0].codegen.subtaskDir, '应包含代码生成与自验证子工作流目录');
});

test('POST /api/pipeline/doc-analyze enqueues docscan detect; bad base returns 400', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'mp-docscan-'));
  const base = path.join(dir, 'docs-base');
  fs.mkdirSync(base, { recursive: true });
  const { scheduler, state } = initScheduler(dir);
  const mount = createWorkflowPipelineMount({ dir, registry: EMPTY_REGISTRY, scheduler, stateFor: () => createStateStore({ file: path.join(dir, 's.json') }) });
  const res = fakeRes();
  await mount(req('POST', '/api/pipeline/doc-analyze', { base }), res);
  assert.equal(res.code, 200);
  assert.equal(res.body.ok, true);
  assert.equal(res.body.jobId, 'j_init1');
  assert.equal(res.body.deduped, false);
  const task = state.enqueued[0].task;
  assert.equal(task.type, 'docscan');
  assert.equal(task.docscan.mode, 'detect');
  assert.equal(task.docscan.base, path.resolve(base));
  assert.ok(task.uniqueKey.startsWith('docscan:detect:'));
  assert.equal(task.weight, 800);
  const bad = fakeRes();
  await mount(req('POST', '/api/pipeline/doc-analyze', {}), bad);
  assert.equal(bad.code, 400);
  assert.equal(bad.body.error, 'bad-base');
});

test('POST /api/pipeline/doc-analyze 已有运行中的扫描任务时直接复用，不再新增队列作业', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'mp-docscan-active-'));
  const base = path.join(dir, 'docs-base');
  fs.mkdirSync(base, { recursive: true });
  const { scheduler, state } = initScheduler(dir, {
    listJobs: async () => [{ jobId: 'j_active', taskId: 'ds_active', status: 3, createTime: 10 }],
  });
  const mount = createWorkflowPipelineMount({ dir, registry: EMPTY_REGISTRY, scheduler, stateFor: () => createStateStore({ file: path.join(dir, 's.json') }) });
  const res = fakeRes();
  await mount(req('POST', '/api/pipeline/doc-analyze', { base }), res);
  assert.equal(res.code, 200);
  assert.equal(res.body.ok, true);
  assert.equal(res.body.deduped, true);
  assert.equal(res.body.jobId, 'j_active');
  assert.equal(state.enqueued.length, 0, '运行中不应再新增作业');
});

test('POST /api/pipeline/doc-analyze/apply validates repos and enqueues apply with sanitized slots', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'mp-docscan-apply-'));
  const base = path.join(dir, 'docs-base');
  fs.mkdirSync(base, { recursive: true });
  const { scheduler, state } = initScheduler(dir);
  const mount = createWorkflowPipelineMount({ dir, registry: EMPTY_REGISTRY, scheduler, stateFor: () => createStateStore({ file: path.join(dir, 's.json') }) });
  const bad = fakeRes();
  await mount(req('POST', '/api/pipeline/doc-analyze/apply', { base, repos: 'nope' }), bad);
  assert.equal(bad.code, 400);
  assert.equal(bad.body.error, 'bad-repos');
  const res = fakeRes();
  await mount(req('POST', '/api/pipeline/doc-analyze/apply', {
    base,
    repos: [{ url: 'https://example.com/a/r.git', branch: 'main', name: 'r', targetDir: path.join(base, 'code', 'r'), enabled: true }],
    slots: { knowledge: path.join(base, 'docs', 'knowledge'), junk: 'x' },
  }), res);
  assert.equal(res.code, 200);
  const task = state.enqueued[0].task;
  assert.equal(task.type, 'docscan');
  assert.equal(task.docscan.mode, 'apply');
  assert.equal(task.docscan.repos.length, 1);
  assert.equal(task.docscan.repos[0].branch, 'main');
  assert.deepEqual(Object.keys(task.docscan.slots), ['knowledge']);
});

test('POST /api/pipeline/doc-analyze/audit 与 audit/apply 入队 docscan 任务并带 codePath/report', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'mp-docaudit-'));
  const base = path.join(dir, 'docs-base');
  const code = path.join(base, 'code');
  fs.mkdirSync(code, { recursive: true });
  const { scheduler, state } = initScheduler(dir);
  const mount = createWorkflowPipelineMount({ dir, registry: EMPTY_REGISTRY, scheduler, stateFor: () => createStateStore({ file: path.join(dir, 's.json') }) });
  const res = fakeRes();
  await mount(req('POST', '/api/pipeline/doc-analyze/audit', { base, codePath: code }), res);
  assert.equal(res.code, 200);
  const t1 = state.enqueued[0].task;
  assert.equal(t1.type, 'docscan');
  assert.equal(t1.docscan.mode, 'audit');
  assert.equal(t1.docscan.codePath, path.resolve(code));
  const res2 = fakeRes();
  await mount(req('POST', '/api/pipeline/doc-analyze/audit/apply', { base, codePath: code, report: { summary: 'x', utils: [] } }), res2);
  assert.equal(res2.code, 200);
  const t2 = state.enqueued[1].task;
  assert.equal(t2.docscan.mode, 'audit-write');
  assert.equal(t2.docscan.report.summary, 'x');
});

test('GET /api/pipeline/doc-analyze/status returns job result and handles errors', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'mp-docscan-status-'));
  const base = path.join(dir, 'docs-base');
  fs.mkdirSync(base, { recursive: true });
  const job = { jobId: 'j_ds1', taskId: 'ds_x', status: 1, result: JSON.stringify({ ok: true, slots: { knowledge: 'k' } }) };
  const { scheduler } = initScheduler(dir, {
    listJobs: async () => [{ jobId: 'j_ds1', status: 1, createTime: 5 }],
    getJob: async (id) => (id === 'j_ds1' ? job : null),
  });
  const mount = createWorkflowPipelineMount({ dir, registry: EMPTY_REGISTRY, scheduler, stateFor: () => createStateStore({ file: path.join(dir, 's.json') }) });
  const byId = fakeRes();
  await mount(req('GET', '/api/pipeline/doc-analyze/status?jobId=j_ds1'), byId);
  assert.equal(byId.code, 200);
  assert.equal(byId.body.jobId, 'j_ds1');
  assert.equal(byId.body.status, 1);
  assert.equal(byId.body.result.slots.knowledge, 'k');
  const byBase = fakeRes();
  await mount(req('GET', '/api/pipeline/doc-analyze/status?base=' + encodeURIComponent(base)), byBase);
  assert.equal(byBase.code, 200);
  assert.equal(byBase.body.jobId, 'j_ds1');
  const noArgs = fakeRes();
  await mount(req('GET', '/api/pipeline/doc-analyze/status'), noArgs);
  assert.equal(noArgs.code, 400);
  const badId = fakeRes();
  await mount(req('GET', '/api/pipeline/doc-analyze/status?jobId=bad'), badId);
  assert.equal(badId.code, 400);
  const nf = fakeRes();
  await mount(req('GET', '/api/pipeline/doc-analyze/status?jobId=j_nope'), nf);
  assert.equal(nf.code, 404);

  // 运行中作业从 <jobId>.session 读取实时会话 ID 并附带在 result 中
  fs.writeFileSync(path.join(dir, 'j_dsrun.session'), 'ses_live', 'utf8');
  const runningJob = { jobId: 'j_dsrun', taskId: 'ds_x', status: 3, result: '{}' };
  const runningScheduler = initScheduler(dir, {
    getJob: async (id) => (id === 'j_dsrun' ? runningJob : null),
  }).scheduler;
  const mount2 = createWorkflowPipelineMount({ dir, registry: EMPTY_REGISTRY, scheduler: runningScheduler, stateFor: () => createStateStore({ file: path.join(dir, 's.json') }) });
  const runningRes = fakeRes();
  await mount2(req('GET', '/api/pipeline/doc-analyze/status?jobId=j_dsrun'), runningRes);
  assert.equal(runningRes.code, 200);
  assert.equal(runningRes.body.result.agentSessionId, 'ses_live');
});
