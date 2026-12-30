import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { detectBranchConflict, scanReviewMonitor, startManualReviewFix } from '../pipeline/review-monitor.js';
import { normalizeState } from '../workflow-pipeline/state.js';

function fakeGit({ baseSha = 'base-sha', branchSha = 'feat-sha', mergeBase = 'mb-sha', mergeTree = '' } = {}) {
  const calls = [];
  const run = async (cwd, args) => {
    calls.push(args.join(' '));
    if (args[0] === 'fetch') return { code: 0, stdout: '', stderr: '' };
    if (args[0] === 'rev-parse') {
      const ref = String(args[3] || '');
      if (ref.includes('origin/master')) return { code: 0, stdout: `${baseSha}\n`, stderr: '' };
      if (ref.includes('origin/feature/x')) return { code: 0, stdout: `${branchSha}\n`, stderr: '' };
      return { code: 1, stdout: '', stderr: '' };
    }
    if (args[0] === 'merge-base') return { code: 0, stdout: `${mergeBase}\n`, stderr: '' };
    if (args[0] === 'merge-tree') return { code: 0, stdout: mergeTree, stderr: '' };
    return { code: 0, stdout: '', stderr: '' };
  };
  return { run, calls };
}

function makeHarness({ item, reviewMonitor = true, plugin = '', runGit, stateInit } = {}) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'df-review-mon-'));
  if (plugin) {
    const dir = path.join(root, 'demo_plugins', 'reviewer');
    fs.mkdirSync(dir, { recursive: true });
    fs.writeFileSync(path.join(dir, 'p.mjs'), plugin);
  }
  const codeDir = path.join(root, 'code');
  fs.mkdirSync(codeDir, { recursive: true });
  let state = normalizeState(stateInit || { items: { US1: item } });
  const stateFor = () => ({
    read: () => JSON.parse(JSON.stringify(state)),
    write: (s) => { state = normalizeState(s); return state; },
  });
  const registry = {
    get: (id) => (id === 'p1' ? { id: 'p1', codeDir } : null),
    configStore: () => ({ read: () => ({ reviewMonitor, baseBranch: 'master' }) }),
  };
  const taskInputs = [];
  const createTaskFromInput = async ({ input }) => {
    taskInputs.push(input);
    return { task: { id: `t_${taskInputs.length}` } };
  };
  let activeJob = null;
  const scheduler = {
    store: { deleteTask() {} },
    engine: { manualRun: async (id) => ({ job: { jobId: `j_${id}` } }) },
    queue: { getJob: async () => activeJob },
  };
  return { root, codeDir, registry, stateFor, getState: () => state, createTaskFromInput, taskInputs, scheduler, setActiveJob: (j) => { activeJob = j; } };
}

test('detectBranchConflict：merge-tree 输出冲突标记判为冲突', async () => {
  const g = fakeGit({ mergeTree: 'changed in both\n  base 100644 a a.js\n<<<<<<< .our\nx\n=======\ny\n>>>>>>> .their\n' });
  const r = await detectBranchConflict({ codeDir: 'D:/code', base: 'master', branch: 'feature/x', run: g.run });
  assert.equal(r.conflict, true);
  assert.equal(r.baseSha, 'base-sha');
  assert.equal(r.branchSha, 'feat-sha');
  assert.ok(g.calls.some((c) => c.startsWith('merge-tree mb-sha base-sha feat-sha')));
});

test('detectBranchConflict：merge-tree 无冲突标记判为不冲突', async () => {
  const g = fakeGit({ mergeTree: 'changed in both\n  base 100644 a a.js\n-clean\n' });
  const r = await detectBranchConflict({ codeDir: 'D:/code', base: 'master', branch: 'feature/x', run: g.run });
  assert.equal(r.conflict, false);
});

test('detectBranchConflict：源分支已包含目标分支（merge-base=baseSha）不跑 merge-tree', async () => {
  const g = fakeGit({ mergeBase: 'base-sha' });
  const r = await detectBranchConflict({ codeDir: 'D:/code', base: 'master', branch: 'feature/x', run: g.run });
  assert.equal(r.conflict, false);
  assert.equal(g.calls.some((c) => c.startsWith('merge-tree')), false);
});

test('scanReviewMonitor：拉取 reviewer 插件意见并排队代码修复任务，已处理意见不重复', async () => {
  const g = fakeGit({ mergeTree: 'clean' });
  const plugin = `export default { name: 'p', priority: 10, list(ctx) { return [{ id: 'c1', mergeUrl: ctx.mergeUrl, comment: '请修改这里', file: 'src/a.js', line: 12 }]; } };`;
  const h = makeHarness({
    item: { status: 'success', branch: 'feature/x', prUrl: 'https://gitee.com/o/r/pulls/1', mergeStatus: 'opened' },
    plugin, runGit: g.run,
  });
  const r = await scanReviewMonitor({
    id: 'p1', registry: h.registry, stateFor: h.stateFor, scheduler: h.scheduler,
    createTaskFromInput: h.createTaskFromInput, appDir: h.root, reviewerRoot: h.root,
    now: () => 1000, force: true, runGit: g.run, fetch: async () => ({ ok: true, json: async () => [] }),
  });
  assert.equal(r.ok, true);
  assert.equal(r.scheduled, 1);
  assert.equal(h.taskInputs.length, 1);
  const input = h.taskInputs[0];
  assert.equal(input.type, 'ai');
  assert.equal(input.runCwd, h.codeDir);
  assert.equal(input.cwd, undefined, 'runCwd only to avoid scheduler dir-taken');
  assert.match(input.uniqueKey, /^reviewfix:p1:US1:review:/);
  assert.match(input.ai.prompt, /请修改这里/);
  assert.match(input.ai.prompt, /src\/a\.js/);
  assert.match(input.ai.prompt, /第 12 行/);
  const st = h.getState();
  assert.deepEqual(st.items.US1.reviewHandledIds, ['c1']);
  assert.equal(st.items.US1.reviewFixJobId, 'j_t_1');
  assert.equal(st.items.US1.reviewFixKind, 'review');
  assert.equal(st.reviewMonitor.lastScanAt, 1000);
  assert.equal(st.reviewMonitor.pending, 1);

  h.setActiveJob(null);
  const r2 = await scanReviewMonitor({
    id: 'p1', registry: h.registry, stateFor: h.stateFor, scheduler: h.scheduler,
    createTaskFromInput: h.createTaskFromInput, appDir: h.root, reviewerRoot: h.root,
    now: () => 2000, force: true, runGit: g.run, fetch: async () => ({ ok: true, json: async () => [] }),
  });
  assert.equal(r2.scheduled, 0);
  assert.equal(h.taskInputs.length, 1, 'same comment id must not trigger a second fix');
  assert.equal(h.getState().reviewMonitor.pending, 0);
});

test('scanReviewMonitor：存在合并冲突时排队冲突修复任务（按源分支 sha 去重）', async () => {
  const g = fakeGit({ mergeTree: '<<<<<<< .our\nx\n=======\ny\n>>>>>>> .their\n' });
  const h = makeHarness({
    item: { status: 'success', branch: 'feature/x', prUrl: 'https://gitee.com/o/r/pulls/1', mergeStatus: 'opened' },
    runGit: g.run,
  });
  const r = await scanReviewMonitor({
    id: 'p1', registry: h.registry, stateFor: h.stateFor, scheduler: h.scheduler,
    createTaskFromInput: h.createTaskFromInput, appDir: h.root, reviewerRoot: h.root,
    now: () => 1000, force: true, runGit: g.run, fetch: async () => ({ ok: true, json: async () => [] }),
  });
  assert.equal(r.scheduled, 1);
  assert.equal(h.taskInputs.length, 1);
  assert.match(h.taskInputs[0].uniqueKey, /^reviewfix:p1:US1:conflict:/);
  assert.match(h.taskInputs[0].ai.prompt, /合并冲突/);
  const st = h.getState();
  assert.equal(st.items.US1.conflictHandledSha, 'feat-sha');
  assert.equal(st.items.US1.reviewConflict, true);
  assert.equal(st.items.US1.reviewFixKind, 'conflict');
  assert.equal(st.reviewMonitor.pending, 1);
});

test('startManualReviewFix：有 Review 意见时创建 review 修复任务并更新状态', async () => {
  const g = fakeGit({ mergeTree: 'clean' });
  const h = makeHarness({
    item: { status: 'success', branch: 'feature/x', prUrl: 'https://gitee.com/o/r/pulls/1', mergeStatus: 'opened' },
    runGit: g.run,
  });
  const r = await startManualReviewFix({
    id: 'p1', registry: h.registry, stateFor: h.stateFor, scheduler: h.scheduler,
    createTaskFromInput: h.createTaskFromInput, appDir: h.root,
    us: 'US1', comments: '请调整按钮样式', now: () => 5000, runGit: g.run,
  });
  assert.equal(r.ok, true);
  assert.equal(r.kind, 'review');
  assert.equal(r.jobId, 'j_t_1');
  assert.equal(h.taskInputs.length, 1);
  assert.match(h.taskInputs[0].uniqueKey, /^reviewfix:p1:US1:review:/);
  assert.match(h.taskInputs[0].ai.prompt, /请调整按钮样式/);
  const st = h.getState();
  assert.equal(st.items.US1.reviewFixKind, 'review');
  assert.equal(st.items.US1.reviewFixJobId, 'j_t_1');
  assert.equal(st.items.US1.reviewFixAt, 5000);
  assert.equal(st.items.US1.reviewError, null);
  assert.equal(st.items.US1.reviewHandledIds.length, 1);
});

test('startManualReviewFix：留空时检测冲突并创建冲突修复任务，无冲突返回 no-conflict', async () => {
  const conflictGit = fakeGit({ mergeTree: '<<<<<<< .our\nx\n=======\ny\n>>>>>>> .their\n' });
  const h = makeHarness({ item: { status: 'success', branch: 'feature/x' }, runGit: conflictGit.run });
  const r = await startManualReviewFix({
    id: 'p1', registry: h.registry, stateFor: h.stateFor, scheduler: h.scheduler,
    createTaskFromInput: h.createTaskFromInput, appDir: h.root,
    us: 'US1', comments: '', now: () => 6000, runGit: conflictGit.run,
  });
  assert.equal(r.ok, true);
  assert.equal(r.kind, 'conflict');
  assert.equal(h.taskInputs.length, 1);
  assert.match(h.taskInputs[0].uniqueKey, /^reviewfix:p1:US1:conflict:/);
  assert.match(h.taskInputs[0].ai.prompt, /合并冲突/);
  const st = h.getState();
  assert.equal(st.items.US1.reviewConflict, true);
  assert.equal(st.items.US1.conflictHandledSha, 'feat-sha');
  assert.equal(st.items.US1.reviewFixKind, 'conflict');

  const cleanGit = fakeGit({ mergeTree: 'clean' });
  const h2 = makeHarness({ item: { status: 'success', branch: 'feature/x' }, runGit: cleanGit.run });
  const r2 = await startManualReviewFix({
    id: 'p1', registry: h2.registry, stateFor: h2.stateFor, scheduler: h2.scheduler,
    createTaskFromInput: h2.createTaskFromInput, appDir: h2.root,
    us: 'US1', comments: '   ', runGit: cleanGit.run,
  });
  assert.equal(r2.ok, false);
  assert.equal(r2.error, 'no-conflict');
  assert.equal(h2.taskInputs.length, 0);
});

test('scanReviewMonitor：关闭时跳过、冷却期内跳过', async () => {
  const g = fakeGit();
  const h = makeHarness({ item: { status: 'success', branch: 'feature/x' }, reviewMonitor: false, runGit: g.run });
  const disabled = await scanReviewMonitor({
    id: 'p1', registry: h.registry, stateFor: h.stateFor, scheduler: h.scheduler,
    createTaskFromInput: h.createTaskFromInput, appDir: h.root, reviewerRoot: h.root, runGit: g.run, force: true,
  });
  assert.equal(disabled.skipped, true);
  assert.equal(disabled.reason, 'disabled');

  const h2 = makeHarness({ item: { status: 'success', branch: 'feature/x' }, runGit: g.run });
  h2.stateFor().write({ items: {}, reviewMonitor: { lastScanAt: 1000, pending: 0, lastError: '' } });
  let t = 1100;
  const r = await scanReviewMonitor({
    id: 'p1', registry: h2.registry, stateFor: h2.stateFor, scheduler: h2.scheduler,
    createTaskFromInput: h2.createTaskFromInput, appDir: h2.root, reviewerRoot: h2.root,
    now: () => t, runGit: g.run, cooldownMs: 60000,
  });
  assert.equal(r.skipped, true);
  assert.equal(r.reason, 'cooldown');
});
