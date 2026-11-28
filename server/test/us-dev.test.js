import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createUsDev } from '../pipeline/us-dev.js';

function tmpRoot() {
  return fs.mkdtempSync(path.join(os.tmpdir(), 'df-us-dev-'));
}

function setup() {
  const root = tmpRoot();
  const solution = path.join(root, 'solution');
  const code = path.join(root, 'code');
  fs.mkdirSync(solution, { recursive: true });
  fs.mkdirSync(code, { recursive: true });
  fs.writeFileSync(path.join(root, 'template.md'), 'US={{us}}');
  return { root, solution, code };
}

test('us-dev：首次运行/目录变化只记基线，不处理已有 US', async () => {
  const f = setup();
  fs.mkdirSync(path.join(f.solution, 'US000001-2021-A'));
  const dir = path.join(f.root, 'pipeline');
  fs.mkdirSync(dir, { recursive: true });
  fs.writeFileSync(path.join(dir, 'config.json'), JSON.stringify({ autoDev: true }));
  let ran = 0;
  const dev = createUsDev({
    dir,
    templateFile: path.join(f.root, 'template.md'),
    docsState: () => ({ solution: { selected: true, path: f.solution }, code: { selected: true, path: f.code } }),
    git: { getGitUserName: async () => 'zhangsan' },
    runOne: async () => { ran++; return { us: 'x', status: 'success' }; },
  });
  const r = await dev({ logDir: path.join(f.root, 'run'), runId: 'j1', docResults: [] });
  assert.equal(r.skipped, 'baseline');
  assert.equal(ran, 0);
});

test('us-dev：只处理基线与已处理之外的新 US，并写状态', async () => {
  const f = setup();
  fs.mkdirSync(path.join(f.solution, 'US000001-2021-A'));
  const dir = path.join(f.root, 'pipeline');
  fs.mkdirSync(dir, { recursive: true });
  fs.writeFileSync(path.join(dir, 'config.json'), JSON.stringify({ autoDev: true }));
  fs.writeFileSync(path.join(dir, 'us-state.json'), JSON.stringify({
    solutionDir: f.solution, baseline: ['US000001-2021-A'], items: {},
  }));
  fs.mkdirSync(path.join(f.solution, 'US000002-2022-B'));
  const seen = [];
  const dev = createUsDev({
    dir,
    templateFile: path.join(f.root, 'template.md'),
    docsState: () => ({ solution: { selected: true, path: f.solution }, code: { selected: true, path: f.code } }),
    git: { getGitUserName: async () => 'zhangsan' },
    runOne: async ({ us }) => { seen.push(us); return { us, status: 'success', branch: 'feature/zhangsan', commit: 'c' }; },
  });
  const r = await dev({ logDir: path.join(f.root, 'run'), runId: 'j2', docResults: [] });
  assert.deepEqual(seen, ['US000002-2022-B']);
  assert.equal(r.failed, 0);
  const state = JSON.parse(fs.readFileSync(path.join(dir, 'us-state.json'), 'utf8'));
  assert.equal(state.items['US000002-2022-B'].status, 'success');
});

test('us-dev：开关关闭直接跳过', async () => {
  const f = setup();
  const dev = createUsDev({
    dir: path.join(f.root, 'pipeline'),
    templateFile: path.join(f.root, 'template.md'),
    docsState: () => ({ solution: { selected: true, path: f.solution }, code: { selected: true, path: f.code } }),
    git: { getGitUserName: async () => 'zhangsan' },
    runOne: async () => { throw new Error('should not run'); },
  });
  const r = await dev({ logDir: path.join(f.root, 'run'), runId: 'j3', docResults: [] });
  assert.equal(r.skipped, 'disabled');
});

test('us-dev：开启自动合并后成功后创建并合并 PR', async () => {
  const f = setup();
  fs.mkdirSync(path.join(f.solution, 'US000001-2021-A'));
  const dir = path.join(f.root, 'pipeline');
  fs.mkdirSync(dir, { recursive: true });
  fs.writeFileSync(path.join(dir, 'config.json'), JSON.stringify({ autoDev: true, autoMerge: true }));
  fs.writeFileSync(path.join(dir, 'us-state.json'), JSON.stringify({ solutionDir: f.solution, baseline: ['US000001-2021-A'], items: {} }));
  fs.mkdirSync(path.join(f.solution, 'US000002-2022-B'));
  let merged = 0;
  const dev = createUsDev({
    dir,
    templateFile: path.join(f.root, 'template.md'),
    docsState: () => ({ solution: { selected: true, path: f.solution }, code: { selected: true, path: f.code } }),
    git: { getGitUserName: async () => 'zhangsan', syncBranchToRemote: async () => ({ ok: true }) },
    runOne: async ({ us }) => ({ us, status: 'success', branch: 'feature/zhangsan', commit: 'c' }),
    merge: async ({ us }) => { merged++; return { ok: true, provider: 'gitee', url: 'https://gitee.com/o/r/pulls/1', base: 'master', us }; },
  });
  const r = await dev({ logDir: path.join(f.root, 'run'), runId: 'j4', docResults: [] });
  assert.equal(merged, 1);
  assert.equal(r.failed, 0);
  const state = JSON.parse(fs.readFileSync(path.join(dir, 'us-state.json'), 'utf8'));
  assert.equal(state.items['US000002-2022-B'].status, 'success');
  assert.equal(state.items['US000002-2022-B'].prUrl, 'https://gitee.com/o/r/pulls/1');
  assert.equal(state.items['US000002-2022-B'].mergeStatus, 'merged');
});

test('us-dev：合并失败标记 US 失败但继续', async () => {
  const f = setup();
  fs.mkdirSync(path.join(f.solution, 'US000001-2021-A'));
  const dir = path.join(f.root, 'pipeline');
  fs.mkdirSync(dir, { recursive: true });
  fs.writeFileSync(path.join(dir, 'config.json'), JSON.stringify({ autoDev: true, autoMerge: true }));
  fs.writeFileSync(path.join(dir, 'us-state.json'), JSON.stringify({ solutionDir: f.solution, baseline: ['US000001-2021-A'], items: {} }));
  fs.mkdirSync(path.join(f.solution, 'US000002-2022-B'));
  const dev = createUsDev({
    dir,
    templateFile: path.join(f.root, 'template.md'),
    docsState: () => ({ solution: { selected: true, path: f.solution }, code: { selected: true, path: f.code } }),
    git: { getGitUserName: async () => 'zhangsan' },
    runOne: async ({ us }) => ({ us, status: 'success', branch: 'feature/zhangsan', commit: 'c' }),
    merge: async () => ({ ok: false, provider: 'gitee', error: 'gitee-merge-failed' }),
  });
  const r = await dev({ logDir: path.join(f.root, 'run'), runId: 'j5', docResults: [] });
  assert.equal(r.failed, 1);
  const state = JSON.parse(fs.readFileSync(path.join(dir, 'us-state.json'), 'utf8'));
  assert.equal(state.items['US000002-2022-B'].status, 'failed');
  assert.equal(state.items['US000002-2022-B'].error, 'gitee-merge-failed');
});

test('us-dev：分支用文档提交人（工号优先）', async () => {
  const f = setup();
  fs.mkdirSync(path.join(f.solution, 'US000001-2021-A'));
  const dir = path.join(f.root, 'pipeline');
  fs.mkdirSync(dir, { recursive: true });
  fs.writeFileSync(path.join(dir, 'config.json'), JSON.stringify({ autoDev: true }));
  fs.writeFileSync(path.join(dir, 'us-state.json'), JSON.stringify({
    solutionDir: f.solution, baseline: ['US000001-2021-A'], revs: {}, items: {},
  }));
  fs.mkdirSync(path.join(f.solution, 'US000002-2022-B'));
  const seen = [];
  const dev = createUsDev({
    dir,
    templateFile: path.join(f.root, 'template.md'),
    docsState: () => ({ solution: { selected: true, path: f.solution }, code: { selected: true, path: f.code } }),
    git: { getGitUserName: async () => 'localuser' },
    docRevOf: async () => 'rev1',
    docAuthorOf: async () => ({ name: 'zhangsan', email: 'z@corp.com' }),
    runOne: async ({ us, user }) => { seen.push({ us, user }); return { us, status: 'success', branch: `feature/${user}`, commit: 'c' }; },
  });
  const r = await dev({ logDir: path.join(f.root, 'run'), runId: 'j6', docResults: [], resolveBranchUser: () => 'E123' });
  assert.deepEqual(seen, [{ us: 'US000002-2022-B', user: 'E123' }]);
  assert.equal(r.failed, 0);
  const state = JSON.parse(fs.readFileSync(path.join(dir, 'us-state.json'), 'utf8'));
  assert.equal(state.revs['US000002-2022-B'], 'rev1');
  assert.equal(state.items['US000002-2022-B'].docAuthor, 'zhangsan');
});

test('us-dev：无工号映射时分支用作者名', async () => {
  const f = setup();
  fs.mkdirSync(path.join(f.solution, 'US000001-2021-A'));
  const dir = path.join(f.root, 'pipeline');
  fs.mkdirSync(dir, { recursive: true });
  fs.writeFileSync(path.join(dir, 'config.json'), JSON.stringify({ autoDev: true }));
  fs.writeFileSync(path.join(dir, 'us-state.json'), JSON.stringify({
    solutionDir: f.solution, baseline: ['US000001-2021-A'], revs: {}, items: {},
  }));
  fs.mkdirSync(path.join(f.solution, 'US000002-2022-B'));
  const seen = [];
  const dev = createUsDev({
    dir,
    templateFile: path.join(f.root, 'template.md'),
    docsState: () => ({ solution: { selected: true, path: f.solution }, code: { selected: true, path: f.code } }),
    git: { getGitUserName: async () => 'localuser' },
    docRevOf: async () => 'rev1',
    docAuthorOf: async () => ({ name: 'zhangsan', email: 'z@corp.com' }),
    runOne: async ({ us, user }) => { seen.push({ us, user }); return { us, status: 'success', branch: `feature/${user}`, commit: 'c' }; },
  });
  const r = await dev({ logDir: path.join(f.root, 'run'), runId: 'j7', docResults: [], resolveBranchUser: () => '' });
  assert.deepEqual(seen, [{ us: 'US000002-2022-B', user: 'zhangsan' }]);
  assert.equal(r.failed, 0);
});

test('us-dev：以监控提交为基准，按变更先后顺序执行', async () => {
  const f = setup();
  const dir = path.join(f.root, 'pipeline');
  fs.mkdirSync(dir, { recursive: true });
  fs.writeFileSync(path.join(dir, 'config.json'), JSON.stringify({ autoDev: true }));
  fs.writeFileSync(path.join(dir, 'us-state.json'), JSON.stringify({
    solutionDir: f.solution, baseline: [], revs: {}, items: {},
  }));
  const order = [];
  const writes = [];
  const dev = createUsDev({
    dir,
    templateFile: path.join(f.root, 'template.md'),
    docsState: () => ({ solution: { selected: true, path: f.solution }, code: { selected: true, path: f.code } }),
    git: { getGitUserName: async () => 'localuser' },
    docHeadOf: async () => 'head1',
    readMonitor: () => ({ lastCommit: 'base1' }),
    changedUsSince: async () => ['F0001-用户管理/US000003-2023-C', 'US000002-2022-B'],
    writeMonitor: async (_d, s) => { writes.push(s); },
    docAuthorOf: async () => ({ name: 'zhangsan', email: 'z@x' }),
    runOne: async ({ us }) => { order.push(us); return { us, status: 'success', branch: 'feature/zhangsan', commit: 'c' }; },
  });
  const r = await dev({ logDir: path.join(f.root, 'run'), runId: 'j8', docResults: [] });
  assert.deepEqual(order, ['F0001-用户管理/US000003-2023-C', 'US000002-2022-B']);
  assert.equal(r.failed, 0);
  assert.equal(writes.length, 1);
  assert.equal(writes[0].commit, 'head1');
});

test('us-dev：未开自动合并时成功后只发起 PR（不合并）', async () => {
  const f = setup();
  fs.mkdirSync(path.join(f.solution, 'US000001-2021-A'));
  const dir = path.join(f.root, 'pipeline');
  fs.mkdirSync(dir, { recursive: true });
  fs.writeFileSync(path.join(dir, 'config.json'), JSON.stringify({ autoDev: true }));
  fs.writeFileSync(path.join(dir, 'us-state.json'), JSON.stringify({ solutionDir: f.solution, baseline: ['US000001-2021-A'], items: {} }));
  fs.mkdirSync(path.join(f.solution, 'US000002-2022-B'));
  let mergedCalls = 0;
  const dev = createUsDev({
    dir,
    templateFile: path.join(f.root, 'template.md'),
    docsState: () => ({ solution: { selected: true, path: f.solution }, code: { selected: true, path: f.code } }),
    git: { getGitUserName: async () => 'zhangsan', syncBranchToRemote: async () => ({ ok: true }) },
    runOne: async ({ us }) => ({ us, status: 'success', branch: 'feature/zhangsan', commit: 'c' }),
    merge: async () => { mergedCalls++; return { ok: true, provider: 'gitee', url: 'https://gitee.com/o/r/pulls/2', base: 'master', merged: false }; },
  });
  const r = await dev({ logDir: path.join(f.root, 'run'), runId: 'j9', docResults: [] });
  assert.equal(mergedCalls, 1);
  assert.equal(r.failed, 0);
  const state = JSON.parse(fs.readFileSync(path.join(dir, 'us-state.json'), 'utf8'));
  const it = state.items['US000002-2022-B'];
  assert.equal(it.status, 'success');
  assert.equal(it.prUrl, 'https://gitee.com/o/r/pulls/2');
  assert.equal(it.mergeStatus, 'opened');
});


import { runAiViaTask } from '../pipeline/us-dev.js';

test('us-dev：处理完把 offset 写入并提交到文档仓', async () => {
  const f = setup();
  const dir = path.join(f.root, 'pipeline');
  fs.mkdirSync(dir, { recursive: true });
  fs.writeFileSync(path.join(dir, 'config.json'), JSON.stringify({ autoDev: true }));
  fs.writeFileSync(path.join(dir, 'us-state.json'), JSON.stringify({
    solutionDir: f.solution, baseline: [], revs: {}, items: {},
  }));
  const offsets = [];
  const commits = [];
  const dev = createUsDev({
    dir,
    templateFile: path.join(f.root, 'template.md'),
    docsState: () => ({ solution: { selected: true, path: f.solution }, code: { selected: true, path: f.code } }),
    git: { getGitUserName: async () => 'localuser' },
    docHeadOf: async () => 'head2',
    readOffset: () => 'base1',
    changedUsSince: async () => ['US000002-2022-B'],
    writeOffset: (_d, c) => { offsets.push(c); return c; },
    commitOffset: async (_d, o) => { commits.push(o); return { ok: true }; },
    writeMonitor: async () => {},
    docAuthorOf: async () => ({ name: 'zhangsan', email: 'z@x' }),
    runOne: async ({ us }) => ({ us, status: 'success', branch: 'feature/zhangsan', commit: 'c' }),
  });
  const r = await dev({ logDir: path.join(f.root, 'run'), runId: 'j10', docResults: [] });
  assert.equal(r.failed, 0);
  assert.deepEqual(offsets, ['head2']);
  assert.equal(commits.length, 1);
  assert.equal(commits[0].message, 'chore(monitor): offset head2');
});

test('us-dev：无待处理方案时不写/不提交 offset，避免自我引用提交', async () => {
  const f = setup();
  const dir = path.join(f.root, 'pipeline');
  fs.mkdirSync(dir, { recursive: true });
  fs.writeFileSync(path.join(dir, 'config.json'), JSON.stringify({ autoDev: true }));
  fs.writeFileSync(path.join(dir, 'us-state.json'), JSON.stringify({
    solutionDir: f.solution, baseline: [], revs: {}, items: {},
  }));
  const offsets = [];
  let commits = 0;
  const dev = createUsDev({
    dir,
    templateFile: path.join(f.root, 'template.md'),
    docsState: () => ({ solution: { selected: true, path: f.solution }, code: { selected: true, path: f.code } }),
    git: { getGitUserName: async () => 'localuser' },
    docHeadOf: async () => 'headX',
    readOffset: () => 'headX',
    changedUsSince: async () => [],
    writeOffset: (_d, c) => { offsets.push(c); return c; },
    commitOffset: async () => { commits += 1; return { ok: true }; },
    writeMonitor: async () => {},
    runOne: async () => { throw new Error('should not run'); },
  });
  await dev({ logDir: path.join(f.root, 'run'), runId: 'j11', docResults: [] });
  assert.deepEqual(offsets, []);
  assert.equal(commits, 0);
});


test('runAiViaTask：按 US 从上次作业 result 续接 sessionId', async () => {
  const us = 'US000001-2021-A';
  const tasks = new Map();
  const enqueued = [];
  const scheduler = {
    store: {
      getTask: (id) => tasks.get(id),
      ensureTask: (id, input) => { const t = { ...input, id }; tasks.set(id, t); return { task: t }; },
      updateTask: (id, input) => { const t = { ...input, id }; tasks.set(id, t); return { task: t }; },
      logPath: (p) => p,
      logFileFor: (a, b) => a + '/' + b + '.log',
    },
    queue: {
      partitionCount: async () => 16,
      topic: 'scheduler.jobs',
      listJobs: async () => [{ status: 2, result: JSON.stringify({ ngaSessionId: 'ses_old' }) }],
      enqueueTask: async (task) => { enqueued.push(task); return { job: { jobId: 'j_new' } }; },
      getJob: async () => ({ status: 1 }),
    },
  };
  const r = await runAiViaTask({ scheduler, machineId: 'm1', us, cwd: 'C:/c', prompt: 'p', timeoutMs: 5000, logPath: '', resumeSessionId: '' });
  assert.equal(r.ok, true);
  assert.equal(enqueued[0].ai.sessionId, 'ses_old');
});

test('runAiViaTask：uniqueKey 用方案目录绝对路径，future timerAt 延迟入队并清标记', async () => {
  const us = 'F0010-特性/US000012-2026-A';
  const planDir = path.join(os.tmpdir(), 'df-sol', 'F0010-特性', 'US000012-2026-A');
  const future = Date.now() + 60 * 1000;
  const tasks = new Map();
  let enqTask = null;
  let enqOpts = null;
  const scheduler = {
    store: {
      getTask: () => null,
      ensureTask: (id, input) => { const t = { ...input, id, timerAt: future }; tasks.set(id, t); return { task: t }; },
      updateTask: (id, patch) => { const t = { ...(tasks.get(id) || {}), ...patch, id }; tasks.set(id, t); return { task: t }; },
      logPath: (p) => p,
      logFileFor: (a, b) => a + '/' + b + '.log',
    },
    queue: {
      partitionCount: async () => 16,
      topic: 'scheduler.jobs',
      listJobs: async () => [],
      enqueueTask: async (task, opts) => { enqTask = task; enqOpts = opts; return { job: { jobId: 'j_t' } }; },
      getJob: async () => ({ status: 1 }),
    },
  };
  const r = await runAiViaTask({ scheduler, machineId: 'm', us, planDir, cwd: 'C:/c', prompt: 'p', timeoutMs: 4000, logPath: '' });
  assert.equal(r.ok, true);
  assert.equal(enqTask.uniqueKey, path.resolve(planDir).replace(/\\/g, '/'));
  assert.equal(enqOpts.notBefore, future);
  assert.equal(tasks.get(enqTask.id).timerAt, null);
});

test('runAiViaTask：同一方案已有排队作业时复用、不重复入队', async () => {
  const us = 'US000012-2026-A';
  let enq = 0;
  const scheduler = {
    store: {
      getTask: () => null,
      ensureTask: (id, input) => ({ task: { ...input, id } }),
      updateTask: (id, patch) => ({ task: { id, ...patch } }),
      logPath: (p) => p,
      logFileFor: (a, b) => a + '/' + b + '.log',
    },
    queue: {
      partitionCount: async () => 16,
      topic: 't',
      listJobs: async (o = {}) => {
        const st = Array.isArray(o.status) ? o.status : [];
        if (st.includes(0)) return [{ jobId: 'j_queued', status: 0 }];
        return [];
      },
      enqueueTask: async () => { enq += 1; return { job: { jobId: 'j_x' } }; },
      getJob: async () => ({ status: 1 }),
    },
  };
  const r = await runAiViaTask({ scheduler, machineId: 'm', us, cwd: 'C:/c', prompt: 'p', timeoutMs: 4000, logPath: '' });
  assert.equal(r.ok, true);
  assert.equal(enq, 0);
  assert.equal(r.jobId, 'j_queued');
});

test('us-dev：方案完成后在方案目录写 void.done（含完成时间与 merge 地址）', async () => {
  const f = setup();
  fs.mkdirSync(path.join(f.solution, 'US000001-2021-A'));
  const dir = path.join(f.root, 'pipeline');
  fs.mkdirSync(dir, { recursive: true });
  fs.writeFileSync(path.join(dir, 'config.json'), JSON.stringify({ autoDev: true }));
  fs.writeFileSync(path.join(dir, 'us-state.json'), JSON.stringify({ solutionDir: f.solution, baseline: ['US000001-2021-A'], items: {} }));
  fs.mkdirSync(path.join(f.solution, 'US000002-2022-B'));
  const finished = Date.now();
  const dev = createUsDev({
    dir,
    templateFile: path.join(f.root, 'template.md'),
    docsState: () => ({ solution: { selected: true, path: f.solution }, code: { selected: true, path: f.code } }),
    git: { getGitUserName: async () => 'zhangsan', syncBranchToRemote: async () => ({ ok: true }) },
    runOne: async ({ us }) => ({ us, status: 'success', branch: 'feature/zhangsan', commit: 'abc123', finishedAt: finished }),
    merge: async () => ({ ok: true, provider: 'gitee', url: 'https://gitee.com/o/r/pulls/9', base: 'master', merged: false }),
  });
  await dev({ logDir: path.join(f.root, 'run'), runId: 'jd', docResults: [] });
  const donePath = path.join(f.solution, 'US000002-2022-B', 'void.done');
  assert.ok(fs.existsSync(donePath));
  const text = fs.readFileSync(donePath, 'utf8');
  assert.match(text, /status=success/);
  assert.match(text, /commit=abc123/);
  assert.match(text, /prUrl=https:\/\/gitee\.com\/o\/r\/pulls\/9/);
  assert.match(text, /lastFinishedAt=/);
});

