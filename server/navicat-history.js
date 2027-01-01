import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { DatabaseSync } from 'node:sqlite';

const MAX_ITEMS = 200;

function badRequest(message) {
  const e = new Error(message || 'bad-request');
  e.code = 'bad-request';
  return e;
}

// 规范化 SQL 作为去重键：折叠空白、去掉首尾空白与尾部多余分号
export function sqlKey(sql) {
  return String(sql ?? '').replace(/\s+/g, ' ').trim().replace(/;+$/, '').trim();
}

function rowToItem(r) {
  return {
    id: r.id,
    sql: r.sql,
    profileId: r.profile_id || '',
    profileName: r.profile_name || '',
    database: r.database || '',
    createdAt: Number(r.created_at) || 0,
  };
}

// 查询历史：统一存 <数据目录>/void.db 的 SQLite 表 navicat_history（单一大库，方便后续统计/展示）；
// 每个连接（profile）同样的查询只保留一条（按 连接 + 规范化 SQL 去重，重复执行刷新时间与关联库）。
// legacyFile 为旧的 tools/navicat/history.json，首次启动且表为空时自动迁移。
export function createNavicatHistory({ file, legacyFile = '', limit = MAX_ITEMS } = {}) {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  const db = new DatabaseSync(file);
  db.exec(`
    CREATE TABLE IF NOT EXISTS navicat_history (
      id TEXT PRIMARY KEY,
      sql TEXT NOT NULL,
      sql_key TEXT NOT NULL,
      profile_id TEXT NOT NULL DEFAULT '',
      profile_name TEXT NOT NULL DEFAULT '',
      database TEXT NOT NULL DEFAULT '',
      created_at INTEGER NOT NULL,
      UNIQUE (profile_id, sql_key)
    );
  `);

  // 旧表结构（sql_key 全局唯一）升级为 (profile_id, sql_key) 唯一：保留原数据
  try {
    const ddl = db.prepare("SELECT sql FROM sqlite_master WHERE type='table' AND name='navicat_history'").get();
    if (ddl && /sql_key\s+TEXT\s+NOT\s+NULL\s+UNIQUE/i.test(String(ddl.sql || ''))) {
      db.exec(`
        CREATE TABLE IF NOT EXISTS navicat_history_new (
          id TEXT PRIMARY KEY,
          sql TEXT NOT NULL,
          sql_key TEXT NOT NULL,
          profile_id TEXT NOT NULL DEFAULT '',
          profile_name TEXT NOT NULL DEFAULT '',
          database TEXT NOT NULL DEFAULT '',
          created_at INTEGER NOT NULL,
          UNIQUE (profile_id, sql_key)
        );
        INSERT OR REPLACE INTO navicat_history_new
          (id, sql, sql_key, profile_id, profile_name, database, created_at)
          SELECT id, sql, sql_key, profile_id, profile_name, database, created_at FROM navicat_history;
        DROP TABLE navicat_history;
        ALTER TABLE navicat_history_new RENAME TO navicat_history;
      `);
    }
  } catch { /* 迁移失败则沿用当前表 */ }

  const q = {
    list: db.prepare('SELECT * FROM navicat_history ORDER BY created_at DESC, id DESC'),
    get: db.prepare('SELECT * FROM navicat_history WHERE id = ?'),
    getByKey: db.prepare('SELECT * FROM navicat_history WHERE profile_id = ? AND sql_key = ?'),
    insert: db.prepare(`INSERT INTO navicat_history
      (id, sql, sql_key, profile_id, profile_name, database, created_at) VALUES (?,?,?,?,?,?,?)`),
    updateByKey: db.prepare(`UPDATE navicat_history SET
      sql=?, profile_name=?, database=?, created_at=? WHERE profile_id=? AND sql_key=?`),
    delete: db.prepare('DELETE FROM navicat_history WHERE id = ?'),
    count: db.prepare('SELECT COUNT(*) AS n FROM navicat_history'),
    prune: db.prepare(`DELETE FROM navicat_history WHERE id NOT IN
      (SELECT id FROM navicat_history ORDER BY created_at DESC, id DESC LIMIT ?)`),
  };

  function add(input = {}) {
    const sql = String(input.sql ?? '').trim();
    const key = sqlKey(sql);
    if (!sql || !key) throw badRequest('sql required');
    const profileId = String(input.profileId || '');
    const profileName = String(input.profileName || '');
    const database = String(input.database || '');
    const now = Date.now();
    const existing = q.getByKey.get(profileId, key);
    let id;
    if (existing) {
      id = existing.id;
      q.updateByKey.run(sql, profileName, database, now, profileId, key);
    } else {
      id = crypto.randomUUID();
      q.insert.run(id, sql, key, profileId, profileName, database, now);
    }
    const max = Math.max(1, Number(limit) || MAX_ITEMS);
    q.prune.run(max);
    return rowToItem(q.get.get(id));
  }

  function migrateLegacy() {
    if (!legacyFile) return;
    try {
      if (!fs.existsSync(legacyFile)) return;
      if (Number(q.count.get()?.n) > 0) return;
      const raw = JSON.parse(fs.readFileSync(legacyFile, 'utf8'));
      const items = Array.isArray(raw?.items) ? raw.items : [];
      const sorted = items
        .filter((x) => x && String(x.sql ?? '').trim())
        .slice()
        .sort((a, b) => (Number(a.createdAt) || 0) - (Number(b.createdAt) || 0));
      for (const it of sorted) {
        const sql = String(it.sql ?? '').trim();
        const key = sqlKey(sql);
        if (!key) continue;
        const createdAt = Number(it.createdAt) || Date.now();
        const profileId = String(it.profileId || '');
        const profileName = String(it.profileName || '');
        const database = String(it.database || '');
        const existing = q.getByKey.get(profileId, key);
        if (existing) q.updateByKey.run(sql, profileName, database, createdAt, profileId, key);
        else q.insert.run(String(it.id || crypto.randomUUID()), sql, key, profileId, profileName, database, createdAt);
      }
      q.prune.run(Math.max(1, Number(limit) || MAX_ITEMS));
    } catch { /* 迁移失败不阻断启动 */ }
  }

  migrateLegacy();

  return {
    list() {
      return q.list.all().map(rowToItem);
    },
    add,
    remove(id) {
      return q.delete.run(String(id)).changes > 0;
    },
    clear() {
      db.exec('DELETE FROM navicat_history');
    },
  };
}
