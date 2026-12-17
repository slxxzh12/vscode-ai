import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { syncLocalWorkflowState, __resetLocalWorkflowState } from '../workflow-local-state.js';

function tmpFile() {
  __resetLocalWorkflowState();
  return path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'df-wfstate-')), 'state.json');
}

test('syncLocalWorkflowState：首次记录已知工作流，消失后记为已删除，重新出现后恢复', () => {
  const file = tmpFile();
  const key = 'D:/proj';
  assert.deepEqual([...syncLocalWorkflowState({ file, roots: [{ key, labels: ['A', 'B'] }] })], []);
  assert.deepEqual([...syncLocalWorkflowState({ file, roots: [{ key, labels: ['A'] }] })], ['B']);
  assert.deepEqual([...syncLocalWorkflowState({ file, roots: [{ key, labels: ['A'] }] })], ['B']);
  assert.deepEqual([...syncLocalWorkflowState({ file, roots: [{ key, labels: ['A', 'B'] }] })], []);
});

test('syncLocalWorkflowState：同名工作流仍存在于其他本地根目录时不隐藏', () => {
  const file = tmpFile();
  const a = 'D:/a';
  const b = 'D:/b';
  syncLocalWorkflowState({ file, roots: [{ key: a, labels: ['A', 'B'] }, { key: b, labels: ['B'] }] });
  const out = syncLocalWorkflowState({ file, roots: [{ key: a, labels: ['A'] }, { key: b, labels: ['B'] }] });
  assert.deepEqual([...out], []);
});
