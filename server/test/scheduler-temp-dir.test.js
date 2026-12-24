import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { removeTaskTempInRoot, tempRootForSchedulerDir, safeTaskFolder } from '../scheduler/temp-dir.js';

test('temp-dir：按任务 Id 删除共享数据目录 temp/<taskId>', () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'df-temptask-'));
  const schedulerDir = path.join(root, 'scheduler');
  const tempRoot = tempRootForSchedulerDir(schedulerDir);
  assert.equal(tempRoot, path.join(root, 'temp'));
  const taskId = 't_abc123';
  const dir = path.join(tempRoot, safeTaskFolder(taskId));
  fs.mkdirSync(dir, { recursive: true });
  fs.writeFileSync(path.join(dir, 'a.md'), 'x');
  assert.equal(removeTaskTempInRoot({ tempRoot, taskId }), true);
  assert.equal(fs.existsSync(dir), false);
  assert.equal(removeTaskTempInRoot({ tempRoot, taskId }), false);
});
