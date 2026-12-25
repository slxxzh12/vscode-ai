import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createWorkflowRunStore } from '../workflow-run-store.js';
import { WorkflowRunner } from '../workflow-runner.js';
import { SessionManager } from '../session-manager.js';
import { makeFakePtyFactory } from './helpers/fake-pty.js';

function tmpFile() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'df-wf-run-'));
  return path.join(dir, 'workflow-runs.json');
}

test('workflow run store 保存、读取、清除按会话的快照', () => {
  const file = tmpFile();
  const store = createWorkflowRunStore({ file });
  store.save({ runId: 'r1', workflowId: 'w', sessionId: 's1', status: 'running', currentIndex: 1,
    steps: [{ id: 'a#0', stageId: 'a', status: 'done', text: 'big prompt' }, { id: 'a#1', stageId: 'a', status: 'running', text: 'p2' }] });
  const got = createWorkflowRunStore({ file }).get('s1');
  assert.equal(got.runId, 'r1');
  assert.equal(got.currentIndex, 1);
  assert.deepEqual(got.steps.map((s) => [s.id, s.status]), [['a#0', 'done'], ['a#1', 'running']]);
  assert.equal(got.steps[0].text, undefined, '不保存提示词正文，只保存进度');
  store.clear('s1');
  assert.equal(createWorkflowRunStore({ file }).get('s1'), null);
});

test('runner 持续落盘进度：重载后可还原，会话退出后标记 failed', async () => {
  const file = tmpFile();
  const instances = [];
  const sm = new SessionManager({ ptyFactory: async () => makeFakePtyFactory(instances)({ cwd: process.cwd() }) });
  const session = await sm.create({ name: 'persist' });
  const WFS = [{ id: 'w', label: 'W', stages: [
    { id: 'a', label: 'A', group: 'G', prompts: ['p-a0', 'p-a1'] },
  ] }];
  const store = createWorkflowRunStore({ file });
  const runner = new WorkflowRunner({
    sessionManager: sm, getWorkflows: () => WFS, runStore: store, doneMarker: (token) => `DONE>${token}`,
  });
  const res = runner.startAll({ workflowId: 'w', sessionId: session.id });
  const { runId } = res.run;
  instances[0].pty.__emitData(`DONE>DF_DONE:${runId}:0`);

  const reloaded = createWorkflowRunStore({ file }).get(session.id);
  assert.equal(reloaded.runId, runId);
  assert.equal(reloaded.status, 'running');
  assert.equal(reloaded.currentIndex, 1);
  assert.deepEqual(reloaded.steps.map((s) => s.status), ['done', 'running']);

  // 新 runner 实例（模拟刷新/重启后）能直接取到同一份进度
  const runner2 = new WorkflowRunner({ sessionManager: sm, getWorkflows: () => WFS, runStore: createWorkflowRunStore({ file }) });
  assert.equal(runner2.snapshotForSession(session.id).runId, runId);

  // 关闭/退出 agent：当前步标记 error，整体 failed 并落盘
  instances[0].pty.__emitExit(1);
  const failed = createWorkflowRunStore({ file }).get(session.id);
  assert.equal(failed.status, 'failed');
  assert.equal(failed.steps[1].status, 'error');
  assert.equal(runner.snapshotForSession(session.id).status, 'failed');
});

test('重新运行覆盖旧快照并从头开始', async () => {
  const file = tmpFile();
  const instances = [];
  const sm = new SessionManager({ ptyFactory: async () => makeFakePtyFactory(instances)({ cwd: process.cwd() }) });
  const session = await sm.create({ name: 'rerun' });
  const WFS = [{ id: 'w', label: 'W', stages: [{ id: 'a', label: 'A', group: 'G', prompts: ['p0'] }] }];
  const store = createWorkflowRunStore({ file });
  const runner = new WorkflowRunner({
    sessionManager: sm, getWorkflows: () => WFS, runStore: store, doneMarker: (token) => `DONE>${token}`,
  });
  const first = runner.startAll({ workflowId: 'w', sessionId: session.id });
  instances[0].pty.__emitData(`DONE>DF_DONE:${first.run.runId}:0`);
  assert.equal(store.get(session.id).status, 'done');

  const second = runner.startAll({ workflowId: 'w', sessionId: session.id });
  const snap = store.get(session.id);
  assert.equal(snap.runId, second.run.runId);
  assert.equal(snap.status, 'running');
  assert.equal(snap.currentIndex, 0);
  assert.deepEqual(snap.steps.map((s) => s.status), ['running']);
  runner.stopAll();
});
