import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { readOffset, writeOffset, commitOffset, OFFSET_FILE } from '../pipeline/us-monitor-state.js';

function tmp() {
  return fs.mkdtempSync(path.join(os.tmpdir(), 'df-offset-'));
}

test('offset：写入后可读回', () => {
  const dir = tmp();
  assert.equal(readOffset(dir), '');
  assert.equal(writeOffset(dir, 'abc123'), 'abc123');
  assert.equal(fs.readFileSync(path.join(dir, OFFSET_FILE), 'utf8').trim(), 'abc123');
  assert.equal(readOffset(dir), 'abc123');
});

test('offset：优先于本机旧监控文件', () => {
  const dir = tmp();
  fs.writeFileSync(path.join(dir, '.devflow-monitor.json'), JSON.stringify({ lastCommit: 'legacy1' }));
  assert.equal(readOffset(dir), 'legacy1');
  writeOffset(dir, 'offset2');
  assert.equal(readOffset(dir), 'offset2');
});

test('offset：非 git 目录提交为 best-effort，不抛错', async () => {
  const dir = tmp();
  writeOffset(dir, 'deadbeef');
  const r = await commitOffset(dir, { message: 'chore(monitor): test' });
  assert.equal(r.ok, false);
});
