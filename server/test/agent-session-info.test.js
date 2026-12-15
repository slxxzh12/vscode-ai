import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { readOpencodeSessionInfo, resolveAgentSessionInfo, matchProjectId } from '../agent-session-info.js';

function makeDb(root, rows) {
  const dir = path.join(root, 'opencode-data', 'opencode');
  fs.mkdirSync(dir, { recursive: true });
  const file = path.join(dir, 'opencode.db');
  const db = new DatabaseSync(file);
  db.exec('CREATE TABLE session (id TEXT PRIMARY KEY, directory TEXT, title TEXT)');
  const ins = db.prepare('INSERT INTO session (id, directory, title) VALUES (?, ?, ?)');
  for (const r of rows) ins.run(r.id, r.directory, r.title || null);
  db.close();
  return file;
}

test('readOpencodeSessionInfo：按会话 ID 取目录与标题，缺失/坏库返回 null', () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'df-asi-'));
  try {
    const file = makeDb(root, [{ id: 'ses_1', directory: 'D:/work/repo', title: '方案' }]);
    assert.deepEqual(readOpencodeSessionInfo(file, 'ses_1'), { cwd: 'D:/work/repo', title: '方案' });
    assert.equal(readOpencodeSessionInfo(file, 'ses_none'), null);
    assert.equal(readOpencodeSessionInfo(path.join(root, 'missing.db'), 'ses_1'), null);
  } finally { fs.rmSync(root, { recursive: true, force: true }); }
});

test('resolveAgentSessionInfo：仅 opencode 系 agent 解析，并匹配项目 ID', () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'df-asi-'));
  try {
    makeDb(root, [{ id: 'ses_1', directory: 'D:/work/repo', title: '方案' }]);
    const projects = [{ id: 'p1', root: 'D:\\work\\repo' }];
    const info = resolveAgentSessionInfo({
      agent: { id: 'nga', cmd: 'nga', resume: 'opencode' },
      agentSessionId: 'ses_1', portDataDir: root, home: path.join(root, 'home'), xdgDataHome: '', projects,
    });
    assert.deepEqual(info, { cwd: 'D:/work/repo', title: '方案', projectId: 'p1', xdgDataHome: path.join(root, 'opencode-data') });
    assert.equal(resolveAgentSessionInfo({
      agent: { id: 'claudecode', cmd: 'claudecode', resume: 'claude' },
      agentSessionId: 'ses_1', portDataDir: root, projects,
    }), null);
  } finally { fs.rmSync(root, { recursive: true, force: true }); }
});

test('matchProjectId：忽略大小写与斜杠方向', () => {
  assert.equal(matchProjectId([{ id: 'p1', root: 'D:\\Work\\Repo\\' }], 'd:/work/repo'), 'p1');
  assert.equal(matchProjectId([], 'd:/work/repo'), null);
});
