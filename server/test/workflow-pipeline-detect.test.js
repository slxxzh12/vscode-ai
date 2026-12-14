import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { usRefOfPath, readOffset, writeOffset, OFFSET_FILE, docHead, changedUsSince, docAuthorOf } from '../workflow-pipeline/detect.js';

function tmp() { return fs.mkdtempSync(path.join(os.tmpdir(), 'wpd-')); }

test('usRefOfPath：识别 US 与 F/US 两级', () => {
  assert.equal(usRefOfPath('US000001-20260101-x/方案设计.md'), 'US000001-20260101-x');
  assert.equal(usRefOfPath('F0001-特性/US000002-20260102-y/a.md'), 'F0001-特性/US000002-20260102-y');
  assert.equal(usRefOfPath('docs/readme.md'), '');
});

test('readOffset / writeOffset：读写 .devflow-offset', () => {
  const d = tmp();
  assert.equal(readOffset(d), '');
  writeOffset(d, 'abc123');
  assert.equal(readOffset(d), 'abc123');
  assert.ok(fs.existsSync(path.join(d, OFFSET_FILE)));
});

test('docHead / changedUsSince / docAuthorOf：真实 git 仓', async () => {
  const d = tmp();
  const git = (...a) => execFileSync('git', ['-C', d, ...a], { stdio: ['ignore', 'pipe', 'ignore'] });
  git('init'); git('config', 'user.name', '张三'); git('config', 'user.email', 'z@example.com');
  fs.mkdirSync(path.join(d, 'US000001-20260101-x'));
  fs.writeFileSync(path.join(d, 'US000001-20260101-x', '方案设计.md'), 'v1');
  git('add', '-A'); git('commit', '-m', 'first');
  const base = await docHead(d);
  assert.match(base, /^[0-9a-f]{7,}/);
  fs.writeFileSync(path.join(d, 'US000001-20260101-x', '方案设计.md'), 'v2');
  git('add', '-A'); git('commit', '-m', 'second');
  const changed = await changedUsSince(d, base);
  assert.deepEqual(changed, ['US000001-20260101-x']);
  const author = await docAuthorOf(d, 'US000001-20260101-x');
  assert.equal(author.name, '张三');
});
