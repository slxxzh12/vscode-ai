import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { cleanupRecords } from '../scheduler/cleanup.js';

const DAY = 24 * 60 * 60 * 1000;
const BASE = Date.now();
const OLD = BASE - 30 * DAY;
const RECENT = BASE - 1 * DAY;
const BEFORE = BASE - 10 * DAY;

function mkTmp() {
  return fs.mkdtempSync(path.join(os.tmpdir(), 'df-cleanup-'));
}
function mkdirp(p) {
  fs.mkdirSync(p, { recursive: true });
}
function touchAge(p, ms) {
  const d = new Date(ms);
  fs.utimesSync(p, d, d);
}
function writeFile(p, text, ageMs) {
  mkdirp(path.dirname(p));
  fs.writeFileSync(p, text, 'utf8');
  if (ageMs !== undefined) touchAge(p, ageMs);
}

test('cleanupRecords：按 mtime 删过期运行目录/日志，保留较新的', async () => {
  const dir = mkTmp();
  try {
    // tasks
    const oldRun = path.join(dir, 'tasks', 't_old', 'r_old');
    mkdirp(oldRun);
    writeFile(path.join(oldRun, 'report.md'), 'old');
    touchAge(oldRun, OLD);
    touchAge(path.join(oldRun, 'report.md'), OLD);

    const newRun = path.join(dir, 'tasks', 't_new', 'r_new');
    mkdirp(newRun);
    writeFile(path.join(newRun, 'report.md'), 'new');
    touchAge(newRun, RECENT);

    // logs
    writeFile(path.join(dir, 'logs', 't_old', 'r_old.log'), 'log', OLD);
    writeFile(path.join(dir, 'logs', 't_new', 'r_new.log'), 'log', RECENT);

    const res = await cleanupRecords({ dir, before: BEFORE });
    assert.equal(res.tasks, 1);
    assert.equal(res.logs, 1);
    assert.equal(fs.existsSync(oldRun), false);
    assert.equal(fs.existsSync(newRun), true);
    assert.equal(fs.existsSync(path.join(dir, 'logs', 't_old', 'r_old.log')), false);
    assert.equal(fs.existsSync(path.join(dir, 'logs', 't_new', 'r_new.log')), true);
    // 空的 t_old 目录被清掉，t_new 保留
    assert.equal(fs.existsSync(path.join(dir, 'tasks', 't_old')), false);
    assert.equal(fs.existsSync(path.join(dir, 'logs', 't_old')), false);
    assert.equal(fs.existsSync(path.join(dir, 'tasks', 't_new')), true);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('cleanupRecords：报告归档优先用 meta.createdAt，缺失回退 mtime', async () => {
  const dir = mkTmp();
  try {
    const oldByMeta = path.join(dir, 'reports', 'old-key');
    mkdirp(oldByMeta);
    writeFile(path.join(oldByMeta, 'report.md'), 'r', RECENT); // mtime 新，但 createdAt 旧
    fs.writeFileSync(path.join(oldByMeta, 'meta.json'), JSON.stringify({ createdAt: OLD }), 'utf8');

    const newByMeta = path.join(dir, 'reports', 'new-key');
    mkdirp(newByMeta);
    writeFile(path.join(newByMeta, 'report.md'), 'r', OLD); // mtime 旧，但 createdAt 新
    fs.writeFileSync(path.join(newByMeta, 'meta.json'), JSON.stringify({ createdAt: RECENT }), 'utf8');

    const noMetaOld = path.join(dir, 'reports', 'no-meta-old');
    mkdirp(noMetaOld);
    writeFile(path.join(noMetaOld, 'report.md'), 'r', OLD); // 无 meta，回退 mtime

    const res = await cleanupRecords({ dir, before: BEFORE });
    assert.equal(res.reports, 2);
    assert.equal(fs.existsSync(oldByMeta), false);
    assert.equal(fs.existsSync(newByMeta), true);
    assert.equal(fs.existsSync(noMetaOld), false);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('cleanupRecords：目录不存在时返回零计数，不抛错', async () => {
  const dir = path.join(mkTmp(), 'not-exist');
  const res = await cleanupRecords({ dir, before: BEFORE });
  assert.deepEqual(res, { tasks: 0, logs: 0, reports: 0, failed: 0 });
});

test('cleanupRecords：非法 before 直接返回零计数', async () => {
  const res = await cleanupRecords({ dir: mkTmp(), before: NaN });
  assert.deepEqual(res, { tasks: 0, logs: 0, reports: 0, failed: 0 });
});
