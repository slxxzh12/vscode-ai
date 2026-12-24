import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createWorkflowExtraDirs } from '../workflow-extra-dirs.js';

test('workflow-extra-dirs：添加/去重/持久化/移除已存在目录', () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'df-wfextra-'));
  const dirA = path.join(root, 'a');
  const dirB = path.join(root, 'b');
  fs.mkdirSync(dirA);
  fs.mkdirSync(dirB);
  const file = path.join(root, 'extra.json');
  const store = createWorkflowExtraDirs({ file, logger: null });
  assert.deepEqual(store.list(), []);
  const r1 = store.add(dirA);
  assert.equal(r1.ok, true);
  assert.deepEqual(store.list(), [path.resolve(dirA)]);
  store.add(dirA);
  store.add(dirB);
  assert.deepEqual(store.list(), [path.resolve(dirA), path.resolve(dirB)]);
  const reloaded = createWorkflowExtraDirs({ file, logger: null });
  assert.deepEqual(reloaded.list(), [path.resolve(dirA), path.resolve(dirB)]);
  const rm = reloaded.remove(dirA);
  assert.equal(rm.ok, true);
  assert.deepEqual(reloaded.list(), [path.resolve(dirB)]);
  assert.equal(reloaded.add(path.join(root, 'missing')).error, 'not-found');
});
