import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {
  detectBranchConflict, scanMergeMonitors, readDoingMarker, writeDoingMarker,
} from '../pipeline/merge-monitor.js';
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

function ok(payload) {
  return { ok: true, status: 200, json: async () => payload };
}

function makeHarness({ doing = {}, stateInit } = {}) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'df-merge-mon-'));
  const solutionDir = path.join(root, 'docs');
  const codeDir = path.join(root, 'code');
  const us = 'US000001-20261230-demo';
  fs.mkdirSync(path.join(solutionDir, us), { recursive: true });
  fs.mkdirSync(codeDir, { recursive: true });
  if (Object.keys(doing).length) writeDoingMarker(path.join(solutionDir, us), doing);
  let state = normalizeState(stateInit || { items: { [us]: { status: 'success', branch: 'feature/x', prUrl: doing.prUrl || '', mergeStatus: 'opened' } } });
  const stateFor = () => ({
    read: () => JSON.parse(JSON.stringify(state)),
    write: (s) => { state = normalizeState(s); return state; },
  });
  const pipelines = [{ id: 'p1', solutionDir, codeDir }];
  const registry = {
    read: () => ({ pipelines }),
    get: (id) => (id === 'p1' ? pipelines[0] : null),
    configStore: () => ({ read: () => ({ baseBranch: 'master' }) }),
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
  return {
    root, solutionDir, codeDir, us, usDir: path.join(solutionDir, us),
    registry, stateFor, getState: () => state, createTaskFromInput, taskInputs, scheduler,
    setActiveJob: (j) => { activeJob = j; },
  };
}

test('merge monitor：合并请求已合并时写 void.done 并删除 void.doing', async () => {
  const h = makeHarness({ doing: { us: 'US000001-20261230-demo', prUrl: 'https://gitee.com/o/r/pulls/1', branch: 'feature/x', base: 'master', commit: 'abc' } });
  const r = await scanMergeMonitors({
    registry: h.registry, stateFor: h.stateFor, scheduler: h.scheduler, createTaskFromInput: h.createTaskFromInput,
    now: () => 5000, force: true,
    fetchFn: async () => ok({ state: 'merged', merged_at: '2026-12-30T10:00:00Z' }),
  });
  assert.equal(r.ok, true);
  assert.equal(r.merged, 1);
  assert.equal(fs.existsSync(path.join(h.usDir, 'void.doing')), false);
  const done = fs.readFileSync(path.join(h.usDir, 'void.done'), 'utf8');
  assert.match(done, /status=success/);
  assert.match(done, /mergeStatus=merged/);
  assert.match(done, /prUrl=https:\/\/gitee\.com\/o\/r\/pulls\/1/);
  assert.equal(h.getState().items[h.us].mergeStatus, 'merged');
});

test('merge monitor：冲突时排队 AI 冲突修复任务，活动任务期间不重复入队', async () => {
  const g = fakeGit({ mergeTree: '<<<<<<< .our\nx\n=======\ny\n>>>>>>> .their\n' });
  const h = makeHarness({ doing: { us: 'US000001-20261230-demo', prUrl: 'https://gitee.com/o/r/pulls/1', branch: 'feature/x', base: 'master' } });
  const r = await scanMergeMonitors({
    registry: h.registry, stateFor: h.stateFor, scheduler: h.scheduler, createTaskFromInput: h.createTaskFromInput,
    now: () => 5000, force: true, runGit: g.run,
    fetchFn: async () => ok({ state: 'open', mergeable: true }),
  });
  assert.equal(r.scheduled, 1);
  assert.equal(h.taskInputs.length, 1);
  assert.equal(h.taskInputs[0].type, 'ai');
  assert.equal(h.taskInputs[0].runCwd, h.codeDir);
  assert.match(h.taskInputs[0].uniqueKey, /^mergefix:p1:/);
  const fixWfDir = h.taskInputs[0].ai.workflowDir;
  assert.ok(fixWfDir && fs.existsSync(fixWfDir), '冲突修复应准备 workflows_temp 工作流目录');
  const fixStep = fs.readFileSync(path.join(fixWfDir, '100_任务提示词.md'), 'utf8');
  assert.match(fixStep, /合并冲突/);
  assert.ok(fixStep.includes(h.codeDir.replace(/\\/g, '/')), '提示词应渲染代码仓路径');
  const marker = readDoingMarker(h.usDir);
  assert.equal(marker.conflict, 'true');
  assert.equal(marker.fixJobId, 'j_t_1');
  assert.equal(marker.fixSha, 'feat-sha');
  assert.equal(marker.fixAttempts, '1');

  h.setActiveJob({ status: 0 });
  const r2 = await scanMergeMonitors({
    registry: h.registry, stateFor: h.stateFor, scheduler: h.scheduler, createTaskFromInput: h.createTaskFromInput,
    now: () => 7000, force: true, runGit: g.run,
    fetchFn: async () => ok({ state: 'open', mergeable: true }),
  });
  assert.equal(r2.scheduled, 0);
  assert.equal(h.taskInputs.length, 1);

  const clean = fakeGit({ mergeTree: 'clean' });
  h.setActiveJob(null);
  const r3 = await scanMergeMonitors({
    registry: h.registry, stateFor: h.stateFor, scheduler: h.scheduler, createTaskFromInput: h.createTaskFromInput,
    now: () => 9000, force: true, runGit: clean.run,
    fetchFn: async () => ok({ state: 'open', mergeable: true }),
  });
  assert.equal(r3.scheduled, 0);
  assert.equal(readDoingMarker(h.usDir).conflict, 'false');
});

test('detectBranchConflict：merge-tree 冲突标记判为冲突', async () => {
  const g = fakeGit({ mergeTree: '<<<<<<< .our\nx\n=======\ny\n>>>>>>> .their\n' });
  const r = await detectBranchConflict({ codeDir: 'D:/code', base: 'master', branch: 'feature/x', run: g.run });
  assert.equal(r.conflict, true);
  assert.equal(r.branchSha, 'feat-sha');
});
