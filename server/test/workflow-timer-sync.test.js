import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { syncTimerWorkflowTasks } from '../workflow-timer-sync.js';

test('带 bundled .js 的 Every 工作流 → shell,noAi 任务', () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'wts-'));
  const wf = path.join(root, '200_检查【Every：15s】');
  fs.mkdirSync(wf, { recursive: true });
  fs.writeFileSync(path.join(wf, '100_检查.md'), 'check');
  fs.writeFileSync(path.join(wf, '100_检查.js'), 'console.log(1)');
  const created = {};
  const store = {
    getTask: () => null,
    ensureTask: (id, input) => { created[id] = input; return {}; },
    updateTask: () => {},
  };
  syncTimerWorkflowTasks({ dir: root, store, logger: { warn() {} } });
  const t = Object.values(created)[0];
  assert.equal(t.type, 'shell');
  assert.equal(t.noAi, true);
  assert.match(t.command, /100_检查\.js/);
});
