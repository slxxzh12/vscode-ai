import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { SessionManager } from '../session-manager.js';
import { WorkflowRunner } from '../workflow-runner.js';
import { createWorkflowRunStore } from '../workflow-run-store.js';
import { makeFakePtyFactory } from './helpers/fake-pty.js';

const tmp = () => fs.mkdtempSync(path.join(os.tmpdir(), 'wf-claude-'));

test('Claude 会话的提示词写入拆成正文与回车两次，避免粘贴不提交', async () => {
  const instances = [];
  const sm = new SessionManager({ ptyFactory: async () => makeFakePtyFactory(instances)({ cwd: process.cwd() }) });
  const session = await sm.create({ name: 'C', kind: 'agent', agentId: 'claude', agentCmd: 'claude' });
  const runner = new WorkflowRunner({
    sessionManager: sm,
    getWorkflows: () => [{ id: 'w', label: 'W', stages: [{ id: 's1', prompts: ['p0'] }, { id: 's2', prompts: ['p1'] }] }],
    agentReadyQuietMs: 10,
    agentReadySettleMs: 20,
    agentReadyCheckMs: 10,
    agentReadyTimeoutMs: 500,
  });
  const res = runner.startAll({
    workflowId: 'w', sessionId: session.id,
  });
  const run = res.run;
  instances[0].pty.__emitData('Claude Code ready\n');
  await new Promise((r) => setTimeout(r, 120));
  assert.equal(instances[0].pty.writes.length, 1);
  assert.ok(!instances[0].pty.writes[0].endsWith('\r'), '正文不应挤在同一个 \r 写入里');
  assert.ok(instances[0].pty.writes[0].includes('p0'));
  await new Promise((r) => setTimeout(r, 120));
  assert.equal(instances[0].pty.writes.length, 2);
  assert.equal(instances[0].pty.writes[1], '\r');
  instances[0].pty.__emitData(`DF_DONE:${run.runId}:0`);
  assert.ok(instances[0].pty.writes[2].includes('p1'));
  instances[0].pty.__emitData(`DF_DONE:${run.runId}:1`);
  assert.equal(run.snapshot().status, 'done');
  runner.stopAll();
});

test('服务重启后，持久化里遗留 running 的工作流快照被标记为失败并保留已完成步骤', () => {
  const dir = tmp();
  const file = path.join(dir, 'workflow-runs.json');
  const store = createWorkflowRunStore({ file });
  store.save({
    runId: 'grp_old', workflowId: 'w', workflowName: 'W', sessionId: 's1', status: 'running', currentIndex: 1,
    steps: [
      { id: 'a#0', stageId: 'a', status: 'done', finishedAt: 10 },
      { id: 'b#0', stageId: 'b', status: 'running', startedAt: 20 },
      { id: 'c#0', stageId: 'c', status: 'waiting' },
    ],
    updatedAt: 30,
  });
  const sm = new SessionManager({ ptyFactory: async () => makeFakePtyFactory([])({ cwd: process.cwd() }) });
  new WorkflowRunner({ sessionManager: sm, workflows: [], runStore: store });
  const snap = store.get('s1');
  assert.equal(snap.status, 'failed');
  assert.ok(snap.errorMessage);
  assert.equal(snap.steps[0].status, 'done');
  assert.equal(snap.steps[1].status, 'error');
  assert.equal(snap.steps[2].status, 'waiting');
  assert.equal(store.get('s1').currentIndex, 1);
});
