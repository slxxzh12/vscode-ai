import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { buildZip } from '../collaboration/zip.js';
import { createWorkflowPipelineMount } from '../workflow-pipeline/mount.js';
import { createStateStore } from '../workflow-pipeline/state.js';
import { SchedulerStore } from '../scheduler/store.js';

const US = 'US000123-20261230-演示方案';

function fakeRes() {
  const r = { code: 0, body: null };
  r.writeHead = (c) => { r.code = c; };
  r.end = (s) => { r.body = s ? JSON.parse(s) : null; };
  return r;
}
function req(method, url, body, raw = false) {
  const chunks = !body ? [] : [raw ? body : Buffer.from(JSON.stringify(body))];
  return {
    method, url,
    on: (ev, cb) => { if (ev === 'data') chunks.forEach(cb); if (ev === 'end') cb(); },
    destroy() {},
  };
}

test('上传方案 zip 与启动 AI 开发工作流任务', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'plan-task-'));
  const solutionDir = path.join(dir, 'docs', 'version');
  const codeDir = path.join(dir, 'code');
  const workflowsDir = path.join(dir, 'workflows');
  const wfDir = path.join(workflowsDir, 'zh-CN', '200_开发工作流');
  fs.mkdirSync(solutionDir, { recursive: true });
  fs.mkdirSync(path.join(codeDir, '.git', 'info'), { recursive: true });
  fs.mkdirSync(wfDir, { recursive: true });
  fs.writeFileSync(path.join(wfDir, '.workflow.json'), JSON.stringify({ agent: 'developer' }));
  fs.writeFileSync(path.join(wfDir, '050_基础环境检查.md'), '# env\n');
  fs.writeFileSync(path.join(wfDir, '200_编码实现.md'), '# code\n');
  fs.writeFileSync(path.join(wfDir, '400_提交代码.md'), '# commit\n');

  const schedDir = path.join(dir, 'scheduler');
  const store = new SchedulerStore({ dir: schedDir, logger: { warn() {}, error() {}, info() {} } });
  let manualTaskId = '';
  let enqueuedTask = null;
  const scheduler = {
    store,
    engine: {
      reschedule() {}, notifyTasksChanged() {}, nextRunAtOf() { return null; },
      manualRun: async (id) => { manualTaskId = id; return { job: { jobId: 'j_plan' } }; },
    },
    queue: {
      recordPrompt: async () => {},
      enqueueTask: async (task) => { enqueuedTask = task; return { job: { jobId: 'j_plan' } }; },
      listJobs: async () => [],
      partitionCount: async () => 16,
      topic: 'scheduler.jobs',
    },
  };
  const entry = { id: 'repo_a', name: 'A', solutionDir, codeDir, verifyDir: '' };
  const registry = {
    read: () => ({ activeId: 'repo_a', pipelines: [entry] }),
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

  const zip = buildZip([
    { name: `${US}/方案设计.md`, data: Buffer.from('# 方案设计') },
    { name: `${US}/验收清单.md`, data: Buffer.from('- [ ] A') },
  ]);
  const upRes = fakeRes();
  await mount(req('POST', `/api/pipeline/upload-plan?id=repo_a&us=${encodeURIComponent(US)}&dts=DTS001`, zip, true), upRes);
  assert.equal(upRes.code, 200);
  assert.equal(upRes.body.ok, true);
  assert.equal(upRes.body.us, US);
  assert.equal(fs.readFileSync(path.join(solutionDir, US, '方案设计.md'), 'utf8'), '# 方案设计');

  const startRes = fakeRes();
  await mount(req('POST', '/api/pipeline/start-plan-task', { id: 'repo_a', us: US, dts: 'DTS001' }), startRes);
  assert.equal(startRes.code, 200);
  assert.equal(startRes.body.ok, true);
  assert.equal(startRes.body.jobId, 'j_plan');
  assert.equal(manualTaskId, startRes.body.taskId);
  const task = store.getTask(startRes.body.taskId);
  assert.equal(task.type, 'ai');
  assert.equal(task.once, true);
  assert.equal(task.cwd, codeDir);
  assert.equal(task.ai.source, 'prompt');
  assert.equal(task.ai.env.DEVFLOW_PIPELINE_US, US);
  assert.equal(task.ai.env.DEVFLOW_DTS, 'DTS001');
  assert.equal(task.ai.env.DEVFLOW_PIPELINE_BASE, 'master');
  const wfRoot = path.join(codeDir, '.devflow', 'workflows');
  assert.ok(task.ai.workflowDir.startsWith(wfRoot), '工作流副本应建在任务工作目录下');
  assert.ok(fs.existsSync(path.join(task.ai.workflowDir, '001_任务提示词.md')));
  assert.match(fs.readFileSync(path.join(task.ai.workflowDir, '001_任务提示词.md'), 'utf8'), /DTS001/);
  assert.ok(fs.existsSync(path.join(task.ai.workflowDir, '200_编码实现.md')));
  const exclude = fs.readFileSync(path.join(codeDir, '.git', 'info', 'exclude'), 'utf8');
  assert.match(exclude, /\.devflow\/workflows\//);
  assert.equal(enqueuedTask, null, 'start-plan-task 使用 manualRun 而不是直接 enqueueTask');

  store.deleteTask(startRes.body.taskId);
  const start2 = fakeRes();
  await mount(req('POST', '/api/pipeline/start-plan-task', {
    id: 'repo_a', us: US, dts: 'DTS002', branchUser: 'E00123', scheduledAt: '2099-01-01 10:00',
  }), start2);
  assert.equal(start2.code, 200);
  assert.equal(start2.body.ok, true);
  assert.equal(start2.body.scheduled, true);
  assert.equal(start2.body.jobId, '');
  assert.equal(manualTaskId, startRes.body.taskId, '定时任务不应立即 manualRun');
  const task2 = store.getTask(start2.body.taskId);
  assert.equal(task2.ai.env.DEVFLOW_PIPELINE_BRANCH_USER, 'E00123');
  assert.equal(task2.timerAt, new Date(2099, 0, 1, 10, 0, 0, 0).getTime());
});
