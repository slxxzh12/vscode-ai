import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createStateStore, resetBaseline, selectPending, markInterrupted } from '../workflow-pipeline/state.js';

test('createStateStore 读写 + resetBaseline + selectPending', () => {
  const file = path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'wps-')), 'state.json');
  const store = createStateStore({ file });
  let s = store.read();
  assert.deepEqual(s.items, {});
  s = resetBaseline('/docs', ['US000001-a']);
  store.write(s);
  const pending = selectPending(store.read(), ['US000001-a', 'US000002-b']);
  assert.deepEqual(pending, ['US000002-b']);
});

test('markInterrupted 把 running 标 failed/interrupted', () => {
  const s = { items: { 'US1': { status: 'running' }, 'US2': { status: 'success' } } };
  markInterrupted(s);
  assert.equal(s.items.US1.status, 'failed');
  assert.equal(s.items.US1.error, 'interrupted');
  assert.equal(s.items.US2.status, 'success');
});
