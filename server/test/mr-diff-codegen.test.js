import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { createWorkflowPipelineMount } from '../workflow-pipeline/mount.js';
import { createStateStore } from '../workflow-pipeline/state.js';
import { SchedulerStore } from '../scheduler/store.js';
import { classifyMergeRepo, fetchMrChanges, writeMrDiffFiles } from '../pipeline/mr-docs.js';

function tmp(prefix) { return fs.mkdtempSync(path.join(os.tmpdir(), prefix)); }

function giteeFetch() {
  const calls = [];
  const fetchFn = async (url) => {
    calls.push(String(url));
    const u = String(url);
    if (u.includes('/pulls/7/files')) {
      return {
        ok: true, status: 200,
        json: async () => ([
          { filename: 'src/a.js', status: 'modified', additions: 2, deletions: 1, raw_url: 'https://gitee.com/raw/a.js' },
          { filename: 'src/old.js', status: 'removed', additions: 0, deletions: 5 },
        ]),
      };
    }
    if (u.includes('/pulls/7')) return { ok: true, status: 200, json: async () => ({ head: { sha: 'sha1' } }) };
    if (u === 'https://gitee.com/raw/a.js') return { ok: true, status: 200, arrayBuffer: async () => Buffer.from('console.log(1)\n') };
    return { ok: false, status: 404, json: async () => ({}), text: async () => 'not found' };
  };
  return { fetchFn, calls };
}

test('classifyMergeRepo：命中代码仓/文档仓/都不命中回退 docs', async () => {
  const getInfo = async (dir) => (
    dir === 'code' ? { isRepo: true, origin: 'https://gitee.com/o/r.git', branch: 'master' }
      : dir === 'docs' ? { isRepo: true, origin: 'https://gitee.com/o/docs.git', branch: 'master' }
        : { isRepo: false, origin: '', branch: '' });
  const code = await classifyMergeRepo({ url: 'https://gitee.com/o/r/pulls/7', solutionDir: 'docs', codeDir: 'code', getInfo });
  assert.equal(code.kind, 'code');
  const docs = await classifyMergeRepo({ url: 'https://gitee.com/o/docs/pulls/8', solutionDir: 'docs', codeDir: 'code', getInfo });
  assert.equal(docs.kind, 'docs');
  const other = await classifyMergeRepo({ url: 'https://gitee.com/x/y/pulls/9', solutionDir: 'docs', codeDir: 'code', getInfo });
  assert.equal(other.kind, 'docs');
  await assert.rejects(() => classifyMergeRepo({ url: 'not-a-url', getInfo }), (e) => e.code === 'bad-merge-url');
});

test('fetchMrChanges：代码仓 MR 取全部变更文件全文与清单（metaOnly 只取清单）', async () => {
  const { fetchFn } = giteeFetch();
  const full = await fetchMrChanges({ url: 'https://gitee.com/o/r/pulls/7', fetchFn });
  assert.equal(full.files.length, 2);
  const a = full.files.find((f) => f.path === 'src/a.js');
  assert.equal(a.data.toString('utf8'), 'console.log(1)\n');
  assert.equal(a.additions, 2);
  assert.equal(a.deletions, 1);
  const old = full.files.find((f) => f.path === 'src/old.js');
  assert.equal(old.status, 'removed');
  assert.equal(old.data, null);

  const meta = await fetchMrChanges({ url: 'https://gitee.com/o/r/pulls/7', fetchFn, metaOnly: true });
  assert.equal(meta.files.find((f) => f.path === 'src/a.js').data, null);

  const { fetchFn: emptyFetch } = (() => ({
    fetchFn: async (url) => {
      if (String(url).includes('/files')) return { ok: true, status: 200, json: async () => ([]) };
      return { ok: true, status: 200, json: async () => ({ head: { sha: 's' } }) };
    },
  }))();
  await assert.rejects(() => fetchMrChanges({ url: 'https://gitee.com/o/r/pulls/7', fetchFn: emptyFetch }), (e) => e.code === 'no-files-in-mr');
});

test('writeMrDiffFiles：写全文 + MANIFEST，跳过删除文件，拒绝越界路径', () => {
  const wf = tmp('df-wf-');
  const r = writeMrDiffFiles({
    workflowDir: wf,
    files: [
      { path: 'src/a.js', status: 'modified', additions: 2, deletions: 1, data: Buffer.from('console.log(1)\n') },
      { path: 'src/old.js', status: 'removed', additions: 0, deletions: 5, data: null },
    ],
  });
  assert.equal(r.files, 2);
  assert.equal(r.written, 1);
  assert.equal(fs.readFileSync(path.join(wf, 'mr-diff', 'src', 'a.js'), 'utf8'), 'console.log(1)\n');
  const manifest = fs.readFileSync(path.join(wf, 'mr-diff', 'MANIFEST.md'), 'utf8');
  assert.match(manifest, /src\/a\.js/);
  assert.match(manifest, /src\/old\.js/);
  assert.match(manifest, /\+2 \/ -1/);
  assert.match(manifest, /removed/);
  assert.throws(
    () => writeMrDiffFiles({ workflowDir: wf, files: [{ path: '../evil.js', status: 'modified', data: Buffer.from('x') }] }),
    (e) => e.code === 'bad-path',
  );
});

test('mount：代码仓 MR 返回 kind=code 并建任务、写 mr-diff、入队与定时', async () => {
  const dir = tmp('mr-diff-task-');
  const solutionDir = path.join(dir, 'docs', 'version');
  const codeDir = path.join(dir, 'code');
  const workflowsDir = path.join(dir, 'workflows');
  const wfDir = path.join(workflowsDir, 'zh-CN', '200_开发工作流');
  fs.mkdirSync(solutionDir, { recursive: true });
  fs.mkdirSync(path.join(codeDir, '.git', 'info'), { recursive: true });
  fs.mkdirSync(wfDir, { recursive: true });
  execFileSync('git', ['-C', codeDir, 'init', '-q']);
  execFileSync('git', ['-C', codeDir, 'remote', 'add', 'origin', 'https://gitee.com/o/r.git']);
  fs.writeFileSync(path.join(wfDir, '.workflow.json'), JSON.stringify({ agent: 'developer' }));
  fs.writeFileSync(path.join(wfDir, '050_基础环境检查.md'), '# env\n');
  fs.writeFileSync(path.join(wfDir, '200_编码实现.md'), '# code\n');

  const store = new SchedulerStore({ dir: path.join(dir, 'scheduler'), logger: { warn() {}, error() {}, info() {} } });
  let manualTaskId = '';
  const scheduler = {
    store,
    engine: {
      reschedule() {}, notifyTasksChanged() {}, nextRunAtOf() { return null; },
      manualRun: async (id) => { manualTaskId = id; return { job: { jobId: 'j_mr' } }; },
    },
    queue: {
      recordPrompt: async () => {}, enqueueTask: async () => ({ job: { jobId: 'j_mr' } }),
      listJobs: async () => [], partitionCount: async () => 16, topic: 'scheduler.jobs',
    },
  };
  const entry = { id: 'repo_mr', name: 'MR', solutionDir, codeDir, verifyDir: '' };
  const registry = {
    read: () => ({ activeId: 'repo_mr', pipelines: [entry] }),
    active: () => entry,
    get: () => entry,
    configStore: () => ({ read: () => ({ autoDev: false, autoMerge: true, baseBranch: 'master', gitProvider: 'auto' }), write: (c) => c }),
    add() {}, update() {}, remove() {}, setActive() {}, findByDir: () => null,
  };
  const mount = createWorkflowPipelineMount({
    dir: path.join(dir, 'pipeline'), registry, scheduler,
    stateFor: (id) => createStateStore({ file: path.join(dir, `state-${id}.json`) }),
    workflowsDir, resolveBranchUser: () => 'u',
  });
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

  const { fetchFn } = giteeFetch();
  const origFetch = globalThis.fetch;
  globalThis.fetch = fetchFn;
  try {
    const upRes = fakeRes();
    await mount(req('POST', '/api/pipeline/upload-plan-url', { id: 'repo_mr', url: 'https://gitee.com/o/r/pulls/7' }), upRes);
    assert.equal(upRes.code, 200);
    assert.equal(upRes.body.ok, true);
    assert.equal(upRes.body.kind, 'code');
    assert.equal(upRes.body.mr, '7');
    assert.equal(upRes.body.changedFiles.length, 2);
    assert.ok(!fs.existsSync(path.join(solutionDir, 'mr')));

    const startRes = fakeRes();
    await mount(req('POST', '/api/pipeline/start-plan-task', {
      id: 'repo_mr', mergeUrl: 'https://gitee.com/o/r/pulls/7', kind: 'code', dts: 'DTS9',
    }), startRes);
    assert.equal(startRes.code, 200);
    assert.equal(startRes.body.ok, true);
    assert.equal(startRes.body.kind, 'code');
    assert.equal(startRes.body.jobId, 'j_mr');
    assert.equal(manualTaskId, startRes.body.taskId);
    const task = store.getTask(startRes.body.taskId);
    assert.equal(task.cwd, codeDir);
    assert.equal(task.ai.env.DEVFLOW_PIPELINE_US, 'MR-gitee-7');
    assert.equal(task.ai.env.DEVFLOW_DTS, 'DTS9');
    assert.match(task.name, /gitee-7/);
    const wfRoot = path.join(codeDir, '.devflow', 'workflows');
    assert.ok(task.ai.workflowDir.startsWith(wfRoot));
    assert.equal(fs.readFileSync(path.join(task.ai.workflowDir, 'mr-diff', 'src', 'a.js'), 'utf8'), 'console.log(1)\n');
    const manifest = fs.readFileSync(path.join(task.ai.workflowDir, 'mr-diff', 'MANIFEST.md'), 'utf8');
    assert.match(manifest, /src\/a\.js/);
    const prompt = fs.readFileSync(path.join(task.ai.workflowDir, '001_任务提示词.md'), 'utf8');
    assert.match(prompt, /mr-diff/);
    assert.match(prompt, /pulls\/7/);

    store.deleteTask(startRes.body.taskId);
    const schedRes = fakeRes();
    await mount(req('POST', '/api/pipeline/start-plan-task', {
      id: 'repo_mr', mergeUrl: 'https://gitee.com/o/r/pulls/7', kind: 'code', scheduledAt: '2099-01-01 10:00',
    }), schedRes);
    assert.equal(schedRes.code, 200);
    assert.equal(schedRes.body.scheduled, true);
    assert.equal(schedRes.body.jobId, '');
    const task2 = store.getTask(schedRes.body.taskId);
    assert.equal(task2.timerAt, new Date(2099, 0, 1, 10, 0, 0, 0).getTime());
  } finally {
    globalThis.fetch = origFetch;
  }
});
