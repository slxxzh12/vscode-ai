import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import {
  clampDays, discoverOpencodeDirs, discoverClaudeDirs, scanAgentData, createAgentCleaner,
} from '../disk-clean/agent-cleanup.js';

const DAY = 86400000;

function tmp(suffix) { return fs.mkdtempSync(path.join(os.tmpdir(), `df-agent-${suffix}-`)); }

function makeOpencodeDb(dir, rows) {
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

function writeOld(file, mtime) {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, '{}');
  const sec = mtime / 1000;
  fs.utimesSync(file, sec, sec);
}

test('clampDays：缺省/非法回落到 60，超出上限截断', () => {
  assert.equal(clampDays(undefined), 60);
  assert.equal(clampDays(0), 60);
  assert.equal(clampDays(-5), 60);
  assert.equal(clampDays(30), 30);
  assert.equal(clampDays(999999), 3650);
});

test('discoverOpencodeDirs / discoverClaudeDirs：只收录真实存在的目录', () => {
  const home = tmp('home');
  const dataHome = tmp('data');
  try {
    const globalDir = path.join(home, '.local', 'share', 'opencode');
    makeOpencodeDb(globalDir, []);
    const portDir = path.join(dataHome, 'ports', '22222', 'opencode-data', 'opencode');
    makeOpencodeDb(portDir, []);
    const oc = discoverOpencodeDirs({ home, xdgDataHome: '', dataHome });
    assert.ok(oc.includes(path.resolve(globalDir)));
    assert.ok(oc.includes(path.resolve(portDir)));

    const claudeDir = path.join(home, '.claude');
    fs.mkdirSync(claudeDir, { recursive: true });
    assert.deepEqual(discoverClaudeDirs({ home, configDir: claudeDir }), [path.resolve(claudeDir)]);
    assert.deepEqual(discoverClaudeDirs({ home, configDir: path.join(home, '.nope') }), []);
  } finally {
    fs.rmSync(home, { recursive: true, force: true });
    fs.rmSync(dataHome, { recursive: true, force: true });
  }
});

test('scanAgentData：同时统计 OpenCode 旧会话与 Claude 旧历史文件', async () => {
  const ocDir = tmp('oc-scan');
  const claudeDir = tmp('cl-scan');
  try {
    const now = Date.UTC(2026, 0, 1);
    makeOpencodeDb(ocDir, [
      { id: 'old1', time_updated: now - 90 * DAY },
      { id: 'new1', time_updated: now - 10 * DAY },
    ]);
    writeOld(path.join(claudeDir, 'projects', 'p1', 'old.jsonl'), now - 90 * DAY);
    writeOld(path.join(claudeDir, 'projects', 'p1', 'new.jsonl'), now - 5 * DAY);
    writeOld(path.join(claudeDir, 'history.jsonl'), now - 100 * DAY);

    const r = await scanAgentData({ opencodeDirs: [ocDir], claudeDirs: [claudeDir], days: 60, now: () => now });
    assert.equal(r.oldSessions, 2, '1 opencode + 1 claude 旧会话');
    assert.equal(r.oldFiles, 2, 'claude history.jsonl 计为文件，projects 旧 jsonl 计为会话+文件');
    const oc = r.tools.find((t) => t.id === 'opencode');
    const cl = r.tools.find((t) => t.id === 'claude');
    assert.equal(oc.oldSessions, 1);
    assert.equal(cl.oldSessions, 1);
  } finally {
    fs.rmSync(ocDir, { recursive: true, force: true });
    fs.rmSync(claudeDir, { recursive: true, force: true });
  }
});

test('createAgentCleaner：删除 OpenCode 旧会话（含附属）与 Claude 旧历史，保留新数据', async () => {
  const ocDir = tmp('oc-clean');
  const claudeDir = tmp('cl-clean');
  const jobsDir = tmp('jobs');
  try {
    const now = Date.UTC(2026, 0, 1);
    const dbPath = makeOpencodeDb(ocDir, [
      { id: 'old1', time_updated: now - 120 * DAY },
      { id: 'keep', time_updated: now - 1 * DAY },
    ]);
    const db = new DatabaseSync(dbPath);
    db.exec('CREATE TABLE message (id TEXT PRIMARY KEY, session_id TEXT)');
    db.prepare('INSERT INTO message (id, session_id) VALUES (?, ?)').run('m-old', 'old1');
    db.prepare('INSERT INTO message (id, session_id) VALUES (?, ?)').run('m-keep', 'keep');
    db.close();
    const diffDir = path.join(ocDir, 'storage', 'session_diff');
    fs.mkdirSync(diffDir, { recursive: true });
    fs.writeFileSync(path.join(diffDir, 'old1.json'), '{}');
    fs.writeFileSync(path.join(diffDir, 'keep.json'), '{}');

    const oldProject = path.join(claudeDir, 'projects', 'p1');
    writeOld(path.join(oldProject, 'old.jsonl'), now - 120 * DAY);
    writeOld(path.join(oldProject, 'new.jsonl'), now - 1 * DAY);
    writeOld(path.join(claudeDir, 'todos', 'old.json'), now - 120 * DAY);
    writeOld(path.join(claudeDir, 'skills', 'keep.md'), now - 120 * DAY);

    const cleaner = createAgentCleaner({ jobsDir, now: () => now });
    const { jobId } = cleaner.start({ opencodeDirs: [ocDir], claudeDirs: [claudeDir], days: 60, vacuum: true });
    assert.ok(jobId);

    let status = null;
    const deadline = Date.now() + 30000;
    while (Date.now() < deadline) {
      status = cleaner.get(jobId);
      if (status && status.status !== 'running') break;
      await new Promise((r) => setTimeout(r, 150));
    }
    assert.equal(status?.status, 'done', JSON.stringify(status));

    assert.deepEqual(sessionIds(ocDir), ['keep']);
    const after = new DatabaseSync(dbPath, { readOnly: true });
    try { assert.deepEqual(after.prepare('SELECT id FROM message ORDER BY id').all().map((r) => r.id), ['m-keep']); }
    finally { after.close(); }
    assert.deepEqual(fs.readdirSync(diffDir).sort(), ['keep.json']);

    assert.equal(fs.existsSync(path.join(oldProject, 'old.jsonl')), false, 'Claude 旧会话已删');
    assert.equal(fs.existsSync(path.join(oldProject, 'new.jsonl')), true, 'Claude 新会话保留');
    assert.equal(fs.existsSync(path.join(claudeDir, 'todos', 'old.json')), false, 'Claude 旧 todo 已删');
    assert.equal(fs.existsSync(path.join(claudeDir, 'skills', 'keep.md')), true, 'skills 资产不受影响');
  } finally {
    fs.rmSync(ocDir, { recursive: true, force: true });
    fs.rmSync(claudeDir, { recursive: true, force: true });
    fs.rmSync(jobsDir, { recursive: true, force: true });
  }
});

test('createAgentCleaner：没有可清理目录时返回 no_dirs', () => {
  const jobsDir = tmp('jobs-empty');
  try {
    const cleaner = createAgentCleaner({ jobsDir });
    assert.equal(cleaner.start({ opencodeDirs: [], claudeDirs: [] }).error, 'no_dirs');
  } finally {
    fs.rmSync(jobsDir, { recursive: true, force: true });
  }
});
