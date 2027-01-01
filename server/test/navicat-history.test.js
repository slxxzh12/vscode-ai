import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { createNavicatHistory, sqlKey } from '../navicat-history.js';

function makeHistory(limit, opts = {}) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'df-nvhist-'));
  const file = path.join(dir, 'void.db');
  const legacyFile = opts.legacyFile === undefined ? '' : opts.legacyFile;
  return { dir, file, legacyFile, history: createNavicatHistory({ file, legacyFile, ...(limit ? { limit } : {}) }) };
}

test('历史查询：新增/列表（按时间倒序）/删除/重载仍在', () => {
  const { file, history } = makeHistory();
  const a = history.add({ sql: 'SELECT 1', profileId: 'p1', database: 'd1' });
  history.add({ sql: 'SELECT 2', profileId: 'p1' });
  history.add({ sql: 'SELECT 3', profileId: 'p2' });
  assert.equal(history.list().length, 3);
  assert.equal(history.list()[0].sql, 'SELECT 3');
  assert.equal(a.profileName, '');
  assert.equal(history.remove(a.id), true);
  assert.equal(history.remove('nope'), false);
  assert.equal(history.list().length, 2);
  const b = createNavicatHistory({ file });
  const rest = b.list().map((x) => x.sql);
  assert.deepEqual(rest, ['SELECT 3', 'SELECT 2']);
  assert.equal(b.remove(b.list()[0].id), true);
  const c = createNavicatHistory({ file });
  assert.deepEqual(c.list().map((x) => x.sql), ['SELECT 2']);
});

test('历史查询：同一连接同样 SQL 只保留一条（空白归一化），不同连接各自保留', async () => {
  const { history } = makeHistory();
  const a = history.add({ sql: 'SELECT * FROM users', profileId: 'p1', profileName: 'A' });
  await new Promise((r) => setTimeout(r, 5));
  const b = history.add({ sql: '  SELECT  * \n FROM users;  ', profileId: 'p1', profileName: 'A', database: 'db2' });
  assert.equal(b.id, a.id);
  assert.equal(history.list().length, 1);
  assert.equal(b.profileId, 'p1');
  assert.equal(b.database, 'db2');
  assert.ok(b.createdAt >= a.createdAt);
  const other = history.add({ sql: 'SELECT * FROM users', profileId: 'p2', profileName: 'B' });
  assert.notEqual(other.id, a.id);
  assert.equal(history.list().length, 2);
  const c = history.add({ sql: 'SELECT count(*) FROM users', profileId: 'p1' });
  assert.equal(history.list().length, 3);
  assert.notEqual(c.id, a.id);
});

test('sqlKey：折叠空白并去掉尾部分号', () => {
  assert.equal(sqlKey('  SELECT *\n FROM t ;; '), 'SELECT * FROM t');
  assert.equal(sqlKey('select 1'), 'select 1');
});

test('历史查询：空 sql 拒绝；超过上限丢弃最旧', () => {
  const { history } = makeHistory(2);
  assert.throws(() => history.add({ sql: '   ' }), (e) => e.code === 'bad-request');
  history.add({ sql: 'A' });
  history.add({ sql: 'B' });
  history.add({ sql: 'C' });
  assert.deepEqual(history.list().map((x) => x.sql), ['C', 'B']);
});

test('历史查询：按连接过滤的记录包含 profileId 与创建时间', () => {
  const { history } = makeHistory();
  const it = history.add({ sql: 'SELECT * FROM users', profileId: 'p1', database: 'app' });
  assert.equal(it.profileId, 'p1');
  assert.equal(it.database, 'app');
  assert.ok(it.createdAt > 0);
  assert.deepEqual(history.list().filter((x) => x.profileId === 'p1').map((x) => x.id), [it.id]);
});

test('历史查询：迁移旧 history.json 到 SQLite（同连接同 SQL 去重且保留最新）', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'df-nvhist-legacy-'));
  const file = path.join(dir, 'void.db');
  const legacyFile = path.join(dir, 'history.json');
  fs.writeFileSync(legacyFile, JSON.stringify({
    items: [
      { id: 'old1', sql: 'SELECT 1', profileId: 'p1', createdAt: 1000 },
      { id: 'old2', sql: 'SELECT  1;', profileId: 'p1', createdAt: 2000 },
      { id: 'old3', sql: 'SELECT 1', profileId: 'p2', createdAt: 1500 },
      { id: 'old4', sql: 'SELECT 2', profileId: 'p1', createdAt: 1200 },
    ],
  }), 'utf8');
  const history = createNavicatHistory({ file, legacyFile });
  const list = history.list();
  assert.equal(list.length, 3);
  const p1a = list.find((x) => x.profileId === 'p1' && x.sql.includes('1'));
  assert.equal(p1a.sql, 'SELECT  1;');
  assert.equal(p1a.createdAt, 2000);
  assert.ok(list.some((x) => x.profileId === 'p2' && x.sql === 'SELECT 1'));
  assert.ok(list.some((x) => x.profileId === 'p1' && x.sql === 'SELECT 2'));
  history.add({ sql: 'SELECT 3', profileId: 'p1' });
  const again = createNavicatHistory({ file, legacyFile });
  assert.equal(again.list().length, 4);
});

test('历史查询：旧表结构(sql_key 全局唯一)自动升级为(profile_id, sql_key)唯一且保留数据', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'df-nvhist-mig-'));
  const file = path.join(dir, 'void.db');
  const db = new DatabaseSync(file);
  db.exec(`CREATE TABLE navicat_history (
    id TEXT PRIMARY KEY, sql TEXT NOT NULL, sql_key TEXT NOT NULL UNIQUE,
    profile_id TEXT NOT NULL DEFAULT '', profile_name TEXT NOT NULL DEFAULT '',
    database TEXT NOT NULL DEFAULT '', created_at INTEGER NOT NULL)`);
  db.prepare(`INSERT INTO navicat_history (id, sql, sql_key, profile_id, profile_name, database, created_at)
    VALUES (?,?,?,?,?,?,?)`).run('h1', 'SELECT 1', 'SELECT 1', 'p1', 'A', '', 100);
  db.close();
  const history = createNavicatHistory({ file });
  assert.equal(history.list().length, 1);
  history.add({ sql: 'SELECT 1', profileId: 'p2', profileName: 'B' });
  assert.equal(history.list().length, 2);
});
