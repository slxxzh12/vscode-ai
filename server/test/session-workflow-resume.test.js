import { test } from 'node:test';
import assert from 'node:assert/strict';
import { SessionManager } from '../session-manager.js';
import { WorkflowRunner } from '../workflow-runner.js';
import { buildWorkflowResumePlan, findWorkflowForResume, resumeSessionWorkflow } from '../session-workflow-resume.js';
import { makeFakePtyFactory } from './helpers/fake-pty.js';

const WF = {
  id: '100_demo',
  label: 'demo',
  stages: [
    { id: '000_系统提示词.md', label: '系统提示词', group: '', prompts: ['hint'] },
    { id: '200_step1.md', label: 'step1', group: '', prompts: ['p1'] },
    { id: '300_step2.md', label: 'step2', group: '', prompts: ['p2'] },
    { id: '400_step3.md', label: 'step3', group: '', prompts: ['p3'] },
  ],
};

test('findWorkflowForResume：按 id / basename / label 匹配', () => {
  const list = [WF, { id: '200_other', label: 'other', stages: [] }];
  assert.equal(findWorkflowForResume(list, { workflowId: '100_demo' })?.id, '100_demo');
  assert.equal(findWorkflowForResume(list, { workflowPath: '/wf/root/100_demo' })?.id, '100_demo');
  assert.equal(findWorkflowForResume(list, { workflowName: 'demo' })?.id, '100_demo');
  assert.equal(findWorkflowForResume(list, { workflowId: 'nope' }), null);
});

test('buildWorkflowResumePlan：按运行快照跳过已完成步骤，保留步骤子集与起始下标', () => {
  const snapshot = {
    workflowId: '100_demo', status: 'running', sessionId: 's1',
    steps: [
      { id: '000_系统提示词.md#0', status: 'done' },
      { id: '200_step1.md#0', status: 'done' },
      { id: '300_step2.md#0', status: 'running' },
      { id: '400_step3.md#0', status: 'waiting' },
    ],
  };
  const plan = buildWorkflowResumePlan({ workflow: WF, snapshot });
  assert.ok(plan);
  assert.deepEqual(plan.stepIds, ['000_系统提示词.md#0', '200_step1.md#0', '300_step2.md#0', '400_step3.md#0']);
  assert.deepEqual(plan.doneIds, ['000_系统提示词.md#0', '200_step1.md#0']);
  assert.equal(plan.startIndex, 2);
});

test('buildWorkflowResumePlan：快照已完成或手动中止时不再续跑', () => {
  const done = {
    workflowId: '100_demo', status: 'done',
    steps: WF.stages.map((s) => ({ id: `${s.id}#0`, status: 'done' })),
  };
  assert.equal(buildWorkflowResumePlan({ workflow: WF, snapshot: done }), null);
  const aborted = { workflowId: '100_demo', status: 'aborted', steps: [{ id: '200_step1.md#0', status: 'done' }] };
  assert.equal(buildWorkflowResumePlan({ workflow: WF, snapshot: aborted }), null);
});

test('buildWorkflowResumePlan：按任务运行状态 completedThrough/failedIndex 跳过步骤（000_系统提示词合并后对齐）', () => {
  // run-workflow-steps 会把 000_系统提示词 合并进首步，所以 total=3：step1/step2/step3
  const plan = buildWorkflowResumePlan({ workflow: WF, runState: { status: 'failed', total: 3, completedThrough: 0, failedIndex: 1, currentIndex: 1 } });
  assert.ok(plan);
  // 已完成 step1（含前面的提示词步），下一个应从 step2（展开后的第 2 个）继续
  assert.deepEqual(plan.doneIds, ['000_系统提示词.md#0', '200_step1.md#0']);
  assert.equal(plan.startIndex, 2);
  assert.equal(plan.stepIds, null);
});

test('buildWorkflowResumePlan：任务运行状态全部完成时不再续跑', () => {
  assert.equal(buildWorkflowResumePlan({ workflow: WF, runState: { status: 'done', total: 3, completedThrough: 2 } }), null);
  assert.equal(buildWorkflowResumePlan({ workflow: WF, runState: { status: 'running', total: 3, completedThrough: 2, currentIndex: 2 } }), null);
});

async function makeRunner() {
  const instances = [];
  const sm = new SessionManager({ ptyFactory: async () => makeFakePtyFactory(instances)({ cwd: process.cwd() }) });
  const session = await sm.create({ name: 'S', kind: 'agent', agentId: 'opencode', agentCmd: 'opencode' });
  session.ring.push('Ask anything');
  const runner = new WorkflowRunner({
    sessionManager: sm, getWorkflows: () => [WF], doneMarker: (token) => `DONE>${token}`,
    agentReadyTimeoutMs: 20, agentReadyCheckMs: 5, agentReadySettleMs: 1, agentReadyIdleMs: 0,
  });
  return { sm, session, runner, instances };
}

const wait = (ms) => new Promise((r) => setTimeout(r, ms));

test('resumeSessionWorkflow：按快照跳过已完成步骤，只发送下一步提示词', async () => {
  const { sm, session, runner, instances } = await makeRunner();
  const snapshot = {
    workflowId: '100_demo', workflowName: 'demo', sessionId: session.id, status: 'failed',
    steps: [
      { id: '000_系统提示词.md#0', status: 'done' },
      { id: '200_step1.md#0', status: 'done' },
      { id: '300_step2.md#0', status: 'error' },
      { id: '400_step3.md#0', status: 'waiting' },
    ],
  };
  const out = await resumeSessionWorkflow({
    session, workflowRunner: runner,
    runStore: { get: (id) => (id === session.id ? snapshot : null) },
    listWorkflows: () => [WF],
    getRunState: async () => null,
  });
  assert.equal(out.resumed, true);
  await wait(60);
  const run = runner.activeRunForSession(session.id);
  assert.ok(run);
  const snap = run.snapshot();
  assert.equal(snap.currentIndex, 2);
  assert.deepEqual(snap.steps.map((s) => s.status), ['done', 'done', 'running', 'waiting']);
  const promptWrite = instances[0].pty.writes.find((w) => w.includes('p2'));
  assert.ok(promptWrite, '应只发送未完成步骤 p2 的提示词');
  assert.ok(!instances[0].pty.writes.some((w) => w.includes('p1')), '不应重发已完成步骤');
  runner.stopAll();
  sm.kill(session.id);
});

test('resumeSessionWorkflow：按任务状态跳过已完成步骤并继续', async () => {
  const { sm, session, runner, instances } = await makeRunner();
  const out = await resumeSessionWorkflow({
    session, rec: { workflowDir: '/tmp/wf-root', workflowId: '100_demo' },
    workflowRunner: runner,
    runStore: { get: () => null },
    listWorkflows: () => [WF],
    getRunState: async () => ({ workflowId: '100_demo', status: 'failed', total: 3, completedThrough: 0, failedIndex: 1, currentIndex: 1 }),
  });
  assert.equal(out.resumed, true);
  await wait(60);
  const run = runner.activeRunForSession(session.id);
  assert.equal(run.snapshot().currentIndex, 2);
  assert.ok(instances[0].pty.writes.some((w) => w.includes('p2')));
  assert.ok(!instances[0].pty.writes.some((w) => w.includes('p1')));
  runner.stopAll();
  sm.kill(session.id);
});

test('resumeSessionWorkflow：没有进度记录 / 已完成 / 已有运行时不续跑', async () => {
  const { sm, session, runner } = await makeRunner();
  const base = { session, workflowRunner: runner, runStore: { get: () => null }, listWorkflows: () => [WF] };
  assert.equal((await resumeSessionWorkflow({ ...base, getRunState: async () => null })).resumed, false);
  const done = await resumeSessionWorkflow({
    ...base,
    getRunState: async () => ({ workflowId: '100_demo', status: 'done', total: 3, completedThrough: 2 }),
  });
  assert.equal(done.resumed, false);
  const first = await resumeSessionWorkflow({
    ...base,
    getRunState: async () => ({ workflowId: '100_demo', status: 'failed', total: 3, completedThrough: 0, failedIndex: 1 }),
  });
  assert.equal(first.resumed, true);
  const busy = await resumeSessionWorkflow({
    ...base,
    getRunState: async () => ({ workflowId: '100_demo', status: 'failed', total: 3, completedThrough: 0, failedIndex: 1 }),
  });
  assert.equal(busy.resumed, false);
  assert.equal(busy.reason, 'busy');
  runner.stopAll();
  sm.kill(session.id);
});
