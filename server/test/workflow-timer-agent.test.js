import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { syncTimerWorkflowTasks } from '../workflow-timer-sync.js';
import { readTimerWorkflows } from '../workflow-timer.js';

function memStore() {
  const tasks = new Map();
  return {
    getTask: (id) => tasks.get(id) || null,
    ensureTask: (id, input) => {
      if (tasks.has(id)) return { task: tasks.get(id), created: false };
      const t = { id, ...input };
      tasks.set(id, t);
      return { task: t, created: true };
    },
    updateTask: (id, patch) => { const t = { ...tasks.get(id), ...patch }; tasks.set(id, t); return { task: t }; },
    listTasks: () => [...tasks.values()],
    deleteTask: (id) => { const t = tasks.get(id); tasks.delete(id); return { ok: true, task: t }; },
  };
}

function mkWorkflow(root, name) {
  const dir = path.join(root, name);
  fs.mkdirSync(dir, { recursive: true });
  fs.writeFileSync(path.join(dir, '100_step.md'), 'do step');
  return dir;
}

test('workflow_timer 文件夹 .workflow.json 的 agent 写入定时任务，未写则用默认', () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'wts-agent-'));
  const withAgent = mkWorkflow(root, '400_统计【Every：1m】');
  mkWorkflow(root, '500_巡检【Every：2m】');
  fs.writeFileSync(path.join(withAgent, '.workflow.json'), JSON.stringify({ agent: 'developer' }));

  const wfs = readTimerWorkflows(root, null, { language: 'zh-CN' });
  const devWf = wfs.find((w) => w.id === '400_统计【Every：1m】');
  const plainWf = wfs.find((w) => w.id === '500_巡检【Every：2m】');
  assert.equal(devWf.agent, 'developer');
  assert.equal(plainWf.agent, '');

  const store = memStore();
  const r = syncTimerWorkflowTasks({ dir: root, store, logger: { warn() {} }, language: 'zh-CN' });
  assert.equal(r.created, 2);
  const tasks = store.listTasks();
  const devTask = tasks.find((t) => String(t.name).includes('统计'));
  const plainTask = tasks.find((t) => String(t.name).includes('巡检'));
  assert.equal(devTask.ai.agent, 'developer');
  assert.equal(Object.prototype.hasOwnProperty.call(plainTask.ai, 'agent'), false);
});
