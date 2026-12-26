import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { getSolutionLatest } from '../pipeline/solution-meta.js';

function tmpDir() {
  return fs.mkdtempSync(path.join(os.tmpdir(), 'df-sol-meta-'));
}

test('getSolutionLatest：空目录/不存在返回 bad-dir', async () => {
  assert.equal((await getSolutionLatest('')).error, 'bad-dir');
  assert.equal((await getSolutionLatest(path.join(os.tmpdir(), 'df-missing-' + Date.now()))).error, 'bad-dir');
});

test('getSolutionLatest：优先取 git 最新提交时间', async () => {
  const dir = tmpDir();
  const calls = [];
  const git = async (args) => {
    calls.push(args);
    return '1700000000\n';
  };
  const r = await getSolutionLatest(dir, { git });
  assert.equal(r.ok, true);
  assert.equal(r.source, 'git');
  assert.equal(r.latestAt, 1700000000 * 1000);
  assert.equal(calls[0][0], '-C');
  assert.equal(calls[0][1], dir);
});

test('getSolutionLatest：非 git 仓库回退文件最大 mtime，空目录为 none', async () => {
  const dir = tmpDir();
  const empty = await getSolutionLatest(dir, { git: async () => { throw new Error('not a repo'); } });
  assert.equal(empty.ok, true);
  assert.equal(empty.source, 'none');
  assert.equal(empty.latestAt, 0);

  const sub = path.join(dir, 'F0001-特性', 'US000001-20261226-方案');
  fs.mkdirSync(sub, { recursive: true });
  const a = path.join(dir, 'a.md');
  const b = path.join(sub, 'b.md');
  fs.writeFileSync(a, 'a', 'utf8');
  fs.writeFileSync(b, 'b', 'utf8');
  const old = new Date('2026-01-01T00:00:00Z');
  const recent = new Date('2026-12-26T12:00:00Z');
  fs.utimesSync(a, old, old);
  fs.utimesSync(b, recent, recent);
  const r = await getSolutionLatest(dir, { git: async () => { throw new Error('not a repo'); } });
  assert.equal(r.ok, true);
  assert.equal(r.source, 'fs');
  assert.ok(Math.abs(r.latestAt - recent.getTime()) < 2000);
});
