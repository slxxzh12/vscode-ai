import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { discoverOpencodeDirs, scanOpencode, createOpencodeCleaner, clampDays } from '../disk-clean/opencode.js';

const DAY = 86400000;

function tmp(suffix) {
  return fs.mkdtempSync(path.join(os.tmpdir(), `df-oc-${suffix}-`));
}

function makeDb(dir, rows) {
  fs.mkdirSync(dir, { recursive: true });
  const dbPath = path.join(dir, 'opencode.db');
  const db = new DatabaseSync(dbPath);
  db.exec('CREATE TABLE session (id TEXT PRIMARY KEY, time_updated INTEGER)');
  const ins = db.prepare('INSERT INTO session (id, time_updated) VALUES (?, ?)');
  for (const r of rows) ins.run(r.id, r.time_updated);
  db.close();
  return dbPath;
}

function sessionIds(dir) {
  const db = new DatabaseSync(path.join(dir, 'opencode.db'), { readOnly: true });
  try { return db.prepare('SELECT id FROM session ORDER BY id').all().map((r) => r.id); }
  finally { db.close(); }
}

test('clampDays：缺省/非法回落到 60，超出上限截断', () => {
  assert.equal(clampDays(undefined), 60);
  assert.equal(clampDays(0), 60);
  assert.equal(clampDays(-5), 60);
  assert.equal(clampDays(30), 30);
  assert.equal(clampDays(999999), 3650);
});

test('discoverOpencodeDirs：收录全局与各端口目录中确实有 opencode.db 的', () => {
  const home = tmp('home');
  const dataHome = tmp('data');
  try {
    const globalDir = path.join(home, '.local', 'share', 'opencode');
    makeDb(globalDir, []);
    const portDir = path.join(dataHome, 'ports', '22222', 'opencode-data', 'opencode');
    makeDb(portDir, []);
    // 有 opencode-data 但没 db 的目录不应被收录
    fs.mkdirSync(path.join(dataHome, 'ports', '33333', 'opencode-data'), { recursive: true });

    const dirs = discoverOpencodeDirs({ home, xdgDataHome: '', dataHome });
    assert.ok(dirs.includes(path.resolve(globalDir)), '包含全局目录');
    assert.ok(dirs.includes(path.resolve(portDir)), '包含端口目录');
    assert.equal(dirs.some((d) => d.includes('33333')), false, '无 db 的目录被忽略');
  } finally {
    fs.rmSync(home, { recursive: true, force: true });
    fs.rmSync(dataHome, { recursive: true, force: true });
  }
});

test('scanOpencode：统计早于阈值（默认 60 天）的会话数', async () => {
  const dir = tmp('scan');
  try {
    const now = Date.UTC(2026, 0, 1);
    makeDb(dir, [
      { id: 'old1', time_updated: now - 90 * DAY },
      { id: 'old2', time_updated: now - 61 * DAY },
      { id: 'new1', time_updated: now - 10 * DAY },
    ]);
    const r = await scanOpencode({ dirs: [dir], days: 60, now: () => now });
    assert.equal(r.totalOldSessions, 2);
    assert.equal(r.dirs.length, 1);
    assert.equal(r.dirs[0].sessions, 3);
    assert.equal(r.dirs[0].oldSessions, 2);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('createOpencodeCleaner：后台删除旧会话并保留新会话', async () => {
  const dir = tmp('clean');
  const jobsDir = tmp('jobs');
  try {
    const now = Date.UTC(2026, 0, 1);
    makeDb(dir, [
      { id: 'old1', time_updated: now - 120 * DAY },
      { id: 'old2', time_updated: now - 90 * DAY },
      { id: 'keep', time_updated: now - 1 * DAY },
    ]);
    const cleaner = createOpencodeCleaner({ jobsDir, now: () => now });
    const { jobId } = cleaner.start({ dirs: [dir], days: 60, vacuum: true });
    assert.ok(jobId, '返回 jobId');

    let status = null;
    const deadline = Date.now() + 30000;
    while (Date.now() < deadline) {
      status = cleaner.get(jobId);
      if (status && status.status !== 'running') break;
      await new Promise((r) => setTimeout(r, 150));
    }
    assert.equal(status?.status, 'done', `清理应完成，实际：${JSON.stringify(status)}`);
    assert.equal(status.removedSessions, 2);
    assert.deepEqual(sessionIds(dir), ['keep']);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
    fs.rmSync(jobsDir, { recursive: true, force: true });
  }
});

test('createOpencodeCleaner：没有可清理目录时返回 no_dirs', () => {
  const jobsDir = tmp('jobs-empty');
  try {
    const cleaner = createOpencodeCleaner({ jobsDir });
    const r = cleaner.start({ dirs: ['/definitely/not/a/real/opencode/dir'] });
    assert.equal(r.error, 'no_dirs');
  } finally {
    fs.rmSync(jobsDir, { recursive: true, force: true });
  }
});
