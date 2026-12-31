import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { EventEmitter } from 'node:events';
import { createJobsMount } from '../scheduler/jobs-mount.js';
import { SchedulerStore } from '../scheduler/store.js';
import { applySnapshotTaskConfig, buildTaskDefinitionPatch, pickTaskConfigPatch } from '../scheduler/job-task-config.js';

function call(mount, method, url, body) {
  const req = new EventEmitter();
  req.method = method; req.url = url; req.destroy = () => {};
  const res = { status: 0, body: '' };
  const p = new Promise((r) => { res.writeHead = (s) => { res.status = s; }; res.end = (s) => { res.body = s || ''; r(res); }; });
  const ret = mount(req, res);
  if (body !== undefined) req.emit('data', Buffer.from(JSON.stringify(body)));
  req.emit('end');
  return Promise.resolve(ret).then(() => p);
}

test('applySnapshotTaskConfig updates workflow/cwd/agent fields', () => {
  const snapshot = {
    task: {
      id: 't1', type: 'ai', ai: { source: 'prompt', prompt: 'p', workflowDir: 'D:/old' },
      workflowDir: 'D:/old', runCwd: 'D:/oldcwd', agentId: 'nga',
    },
  };
  const next = applySnapshotTaskConfig(snapshot, { workflowPath: 'D:/wf', cwd: 'D:/work', agentId: 'opencode' });
  assert.equal(next.task.ai.workflowDir, 'D:/wf');
  assert.equal(next.task.ai.prompt, 'p');
  assert.equal(next.task.workflowDir, 'D:/wf');
  assert.equal(next.task.workflowPath, 'D:/wf');
  assert.equal(next.task.runCwd, 'D:/work');
  assert.equal(next.task.agentId, 'opencode');
  assert.equal(snapshot.task.ai.workflowDir, 'D:/old');
  assert.equal(snapshot.task.agentId, 'nga');
});

test('applySnapshotTaskConfig clears fields when empty and updates codegen subtaskDir', () => {
  const snapshot = {
    task: {
      id: 't2', type: 'codegen', codegen: { subtaskDir: 'D:/sub', codeDir: 'D:/code' },
      workflowPath: 'D:/sub', runCwd: 'D:/old', agentId: 'nga',
    },
  };
  const next = applySnapshotTaskConfig(snapshot, { workflowPath: '', cwd: '', agentId: '' });
  assert.equal('subtaskDir' in next.task.codegen, false);
  assert.equal(next.task.codegen.codeDir, 'D:/code');
  assert.equal('workflowPath' in next.task, false);
  assert.equal('runCwd' in next.task, false);
  assert.equal('agentId' in next.task, false);
  assert.equal(snapshot.task.codegen.subtaskDir, 'D:/sub');
});

test('buildTaskDefinitionPatch builds patch for ai/codegen task without dropping fields', () => {
  const task = { type: 'ai', ai: { source: 'prompt', prompt: 'p', workflowDir: 'D:/old' }, runCwd: 'D:/old' };
  const patch = buildTaskDefinitionPatch(task, { workflowPath: 'D:/wf', cwd: 'D:/work', agentId: 'nga' });
  assert.equal(patch.workflowDir, 'D:/wf');
  assert.equal(patch.ai.workflowDir, 'D:/wf');
  assert.equal(patch.ai.prompt, 'p');
  assert.equal(patch.runCwd, 'D:/work');
  assert.equal(patch.agentId, 'nga');
});

test('pickTaskConfigPatch only picks present string fields', () => {
  assert.deepEqual(pickTaskConfigPatch({ workflowPath: ' D:/wf ', agentId: 123 }), { workflowPath: 'D:/wf', agentId: '123' });
  assert.deepEqual(pickTaskConfigPatch({}), {});
  assert.deepEqual(pickTaskConfigPatch(null), {});
});

test('PUT task-config updates snapshot and scheduler task definition', async () => {
  const job = {
    jobId: 'j_1', taskId: 't1', status: 0, paramStr: JSON.stringify({
      task: {
        id: 't1', type: 'ai', ai: { source: 'prompt', prompt: 'p', workflowDir: 'D:/old' },
        workflowDir: 'D:/old', runCwd: 'D:/oldcwd', agentId: 'nga',
      },
    }),
  };
  const existing = {
    id: 't1', type: 'ai', ai: { source: 'prompt', prompt: 'p', workflowDir: 'D:/old' },
    workflowDir: 'D:/old', runCwd: 'D:/oldcwd', agentId: 'nga',
  };
  let taskPatch = null;
  let updatedParam = null;
  const engineCalls = [];
  const store = {
    getTask: (id) => (id === 't1' ? existing : null),
    updateTask: (id, patch) => { taskPatch = patch; return { task: { ...existing, ...patch } }; },
  };
  const q = {
    getJob: async (id) => (id === 'j_1' ? job : null),
    updateJobParam: async (id, param) => {
      updatedParam = param;
      return { ok: true, job: { ...job, paramStr: JSON.stringify(param) } };
    },
  };
  const mount = createJobsMount({
    queue: q, store,
    engine: {
      reschedule: (task) => engineCalls.push(['reschedule', task.id]),
      notifyTasksChanged: () => engineCalls.push(['notify']),
    },
  });
  const r = await call(mount, 'PUT', '/api/scheduler/jobs/j_1/task-config', {
    workflowPath: 'D:/wf', cwd: 'D:/work', agentId: 'opencode',
  });
  assert.equal(r.status, 200);
  const body = JSON.parse(r.body);
  assert.equal(body.ok, true);
  assert.equal(body.taskUpdated, true);
  assert.equal(taskPatch.workflowDir, 'D:/wf');
  assert.equal(taskPatch.ai.workflowDir, 'D:/wf');
  assert.equal(taskPatch.ai.prompt, 'p');
  assert.equal(taskPatch.runCwd, 'D:/work');
  assert.equal(taskPatch.agentId, 'opencode');
  assert.equal(updatedParam.task.ai.workflowDir, 'D:/wf');
  assert.equal(updatedParam.task.workflowPath, 'D:/wf');
  assert.equal(updatedParam.task.runCwd, 'D:/work');
  assert.equal(updatedParam.task.agentId, 'opencode');
  assert.deepEqual(engineCalls, [['reschedule', 't1'], ['notify']]);
});

test('PUT task-config only updates snapshot when scheduler task does not exist', async () => {
  const job = {
    jobId: 'j_2', taskId: 't_missing', status: 0,
    paramStr: JSON.stringify({ task: { id: 't_missing', type: 'ai', ai: { workflowDir: 'D:/old' } } }),
  };
  let updatedParam = null;
  let updateTaskCalled = false;
  const store = {
    getTask: () => null,
    updateTask: () => { updateTaskCalled = true; return { task: {} }; },
  };
  const q = {
    getJob: async () => job,
    updateJobParam: async (id, param) => { updatedParam = param; return { ok: true, job: { ...job, paramStr: JSON.stringify(param) } }; },
  };
  const mount = createJobsMount({ queue: q, store });
  const r = await call(mount, 'PUT', '/api/scheduler/jobs/j_2/task-config', { cwd: 'D:/new' });
  assert.equal(r.status, 200);
  const body = JSON.parse(r.body);
  assert.equal(body.taskUpdated, false);
  assert.equal(updateTaskCalled, false);
  assert.equal(updatedParam.task.runCwd, 'D:/new');
  assert.equal(updatedParam.task.ai.workflowDir, 'D:/old');
});

test('PUT task-config validates job and patch', async () => {
  const q = {
    getJob: async (id) => (id === 'j_ok' ? { jobId: 'j_ok', status: 0, paramStr: '{"task":{}}' } : null),
    updateJobParam: async () => ({ ok: true, job: { jobId: 'j_ok', status: 0, paramStr: '{}' } }),
  };
  const mount = createJobsMount({ queue: q });
  assert.equal((await call(mount, 'PUT', '/api/scheduler/jobs/j_missing/task-config', { cwd: 'x' })).status, 404);
  assert.equal((await call(mount, 'PUT', '/api/scheduler/jobs/j_ok/task-config', {})).status, 400);
});

test('SchedulerStore persists agentId on create/update', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'df-sched-store-'));
  try {
    const store = new SchedulerStore({ dir });
    const created = store.createTask({
      name: 'ai task', type: 'ai', ai: { source: 'prompt', prompt: 'p' },
      schedule: { mode: 'interval', interval: { every: 1, unit: 'hour' } }, agentId: 'nga',
    });
    assert.equal(created.task.agentId, 'nga');
    const updated = store.updateTask(created.task.id, { agentId: 'opencode', runCwd: 'D:/work' });
    assert.equal(updated.task.agentId, 'opencode');
    assert.equal(updated.task.runCwd, 'D:/work');
    assert.equal(store.getTask(created.task.id).agentId, 'opencode');
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});
