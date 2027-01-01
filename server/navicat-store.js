import fs from 'node:fs';
import path from 'node:path';
import nodeCrypto from 'node:crypto';
import { DatabaseSync } from 'node:sqlite';

export const NAVICAT_TYPES = ['mysql', 'postgres', 'sqlite', 'redis'];

function err(code, message) { const e = new Error(message || code); e.code = code; return e; }
function nowIso() { return new Date().toISOString(); }

function rowToProfile(r) {
  if (!r) return null;
  let options = {};
  try { options = JSON.parse(r.options || '{}'); } catch { options = {}; }
  let secret = null;
  if (r.secret) {
    try { secret = JSON.parse(r.secret); } catch { secret = null; }
  }
  return {
    id: r.id,
    name: r.name,
    type: r.type,
    host: r.host || '',
    port: r.port || '',
    user: r.user || '',
    database: r.database || '',
    options: { ssl: !!options.ssl },
    folderId: r.folder_id || '',
    secret,
    createdAt: r.created_at,
    updatedAt: r.updated_at,
  };
}

function secretJson(secret) {
  return secret ? JSON.stringify(secret) : null;
}

function rowToFolder(r) {
  return {
    id: r.id,
    name: r.name,
    parentId: r.parent_id || '',
    kind: r.kind === 'disk' ? 'disk' : 'folder',
    createdAt: r.created_at,
    updatedAt: r.updated_at,
  };
}

// 连接档案：统一存 <数据目录>/void.db 的 SQLite 表（navicat_profile / navicat_folder）；
// 密码经 crypto.seal 加密后存 secret 列（列表不下发密文/明文）。
// legacyFile 为旧的 tools/navicat/profiles.json，首次启动且表为空时自动迁移。
export function createNavicatStore({ file, crypto, legacyFile = '' }) {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  const db = new DatabaseSync(file);
  db.exec(`
    CREATE TABLE IF NOT EXISTS navicat_folder (
      id TEXT PRIMARY KEY,
      name TEXT NOT NULL,
      parent_id TEXT NOT NULL DEFAULT '',
      kind TEXT NOT NULL DEFAULT 'folder',
      created_at TEXT,
      updated_at TEXT
    );
    CREATE TABLE IF NOT EXISTS navicat_profile (
      id TEXT PRIMARY KEY,
      name TEXT NOT NULL,
      type TEXT NOT NULL,
      host TEXT NOT NULL DEFAULT '',
      port TEXT NOT NULL DEFAULT '',
      user TEXT NOT NULL DEFAULT '',
      database TEXT NOT NULL DEFAULT '',
      options TEXT NOT NULL DEFAULT '{}',
      folder_id TEXT NOT NULL DEFAULT '',
      secret TEXT,
      created_at TEXT,
      updated_at TEXT
    );
  `);

  const q = {
    listProfiles: db.prepare('SELECT * FROM navicat_profile'),
    getProfile: db.prepare('SELECT * FROM navicat_profile WHERE id = ?'),
    insertProfile: db.prepare(`INSERT INTO navicat_profile
      (id, name, type, host, port, user, database, options, folder_id, secret, created_at, updated_at)
      VALUES (?,?,?,?,?,?,?,?,?,?,?,?)`),
    updateProfile: db.prepare(`UPDATE navicat_profile SET
      name=?, type=?, host=?, port=?, user=?, database=?, options=?, folder_id=?, secret=?, updated_at=?
      WHERE id=?`),
    deleteProfile: db.prepare('DELETE FROM navicat_profile WHERE id = ?'),
    listFolders: db.prepare('SELECT * FROM navicat_folder'),
    getFolder: db.prepare('SELECT * FROM navicat_folder WHERE id = ?'),
    insertFolder: db.prepare(`INSERT INTO navicat_folder
      (id, name, parent_id, kind, created_at, updated_at) VALUES (?,?,?,?,?,?)`),
    updateFolder: db.prepare('UPDATE navicat_folder SET name=?, updated_at=? WHERE id=?'),
    deleteFolder: db.prepare('DELETE FROM navicat_folder WHERE id = ?'),
    moveFolderChildren: db.prepare('UPDATE navicat_folder SET parent_id=? WHERE parent_id=?'),
    moveFolderProfiles: db.prepare('UPDATE navicat_profile SET folder_id=? WHERE folder_id=?'),
  };

  function folders() {
    return q.listFolders.all().map(rowToFolder);
  }
  function findFolder(id) {
    return rowToFolder(q.getFolder.get(String(id)) || null);
  }
  function mask(it) {
    const { secret, ...rest } = it;
    return { ...rest, hasPassword: !!secret };
  }
  function normalize(input) {
    const type = String(input?.type || '').trim();
    if (!NAVICAT_TYPES.includes(type)) throw err('bad-type');
    const name = String(input?.name || '').trim();
    if (!name) throw err('bad-request', 'name required');
    const folderId = String(input?.folderId ?? '').trim();
    return {
      name,
      type,
      host: String(input?.host ?? '').trim(),
      port: String(input?.port ?? '').trim(),
      user: String(input?.user ?? '').trim(),
      database: String(input?.database ?? '').trim(),
      options: { ssl: !!input?.options?.ssl },
      folderId: folderId && q.getFolder.get(folderId) ? folderId : '',
    };
  }
  function normalizeFolderName(input, exceptId = '', parentId = '', kind = 'folder') {
    const name = String(input?.name ?? '').trim();
    if (!name) throw err('bad-request', 'name required');
    if (kind !== 'disk' && /[\\/:*?"<>|]/.test(name)) throw err('bad-request', 'bad folder name');
    const low = name.toLowerCase();
    if (folders().some((f) => f.id !== exceptId && String(f.parentId || '') === parentId && String(f.name || '').toLowerCase() === low)) {
      throw err('exists', 'folder exists');
    }
    return name;
  }

  function migrateLegacy() {
    if (!legacyFile) return;
    try {
      if (!fs.existsSync(legacyFile)) return;
      const count = db.prepare('SELECT (SELECT COUNT(*) FROM navicat_profile) + (SELECT COUNT(*) FROM navicat_folder) AS n').get();
      if (number(count?.n) > 0) return;
      const raw = JSON.parse(fs.readFileSync(legacyFile, 'utf8'));
      let items = [];
      let legacyFolders = [];
      if (raw && raw.v === 2 && raw.enc) {
        const payload = JSON.parse(crypto.open2(raw.enc) || '{}');
        items = Array.isArray(payload.items) ? payload.items : [];
        legacyFolders = Array.isArray(payload.folders) ? payload.folders : [];
      } else if (raw && Array.isArray(raw.items)) {
        items = raw.items;
        legacyFolders = Array.isArray(raw.folders) ? raw.folders : [];
      }
      for (const f of legacyFolders) {
        if (!f || typeof f.id !== 'string') continue;
        q.insertFolder.run(
          f.id, String(f.name || ''), typeof f.parentId === 'string' ? f.parentId : '',
          f.kind === 'disk' ? 'disk' : 'folder', f.createdAt || nowIso(), f.updatedAt || f.createdAt || nowIso(),
        );
      }
      for (const it of items) {
        if (!it || typeof it.id !== 'string') continue;
        let folderId = typeof it.folderId === 'string' ? it.folderId : '';
        if (folderId && !q.getFolder.get(folderId)) folderId = '';
        q.insertProfile.run(
          it.id, String(it.name || ''), String(it.type || ''),
          String(it.host ?? ''), String(it.port ?? ''), String(it.user ?? ''), String(it.database ?? ''),
          JSON.stringify({ ssl: !!it.options?.ssl }), folderId, secretJson(it.secret),
          it.createdAt || nowIso(), it.updatedAt || it.createdAt || nowIso(),
        );
      }
    } catch { /* 迁移失败不阻断启动 */ }
  }
  function number(v) { return Number(v) || 0; }

  migrateLegacy();

  const api = {
    list() { return q.listProfiles.all().map(rowToProfile).map(mask); },
    get(id) {
      const it = rowToProfile(q.getProfile.get(String(id)) || null);
      if (!it) throw err('not-found');
      return { ...it, secret: it.secret || null };
    },
    create(input) {
      const password = String(input?.password ?? '');
      const now = nowIso();
      const it = {
        id: nodeCrypto.randomUUID(),
        ...normalize(input),
        secret: password ? crypto.seal(password) : null,
        createdAt: now,
        updatedAt: now,
      };
      q.insertProfile.run(
        it.id, it.name, it.type, it.host, it.port, it.user, it.database,
        JSON.stringify(it.options), it.folderId, secretJson(it.secret), it.createdAt, it.updatedAt,
      );
      return mask(it);
    },
    update(id, patch) {
      const cur = api.get(id);
      const mergedRaw = { ...cur, ...patch, options: { ssl: !!(patch?.options?.ssl ?? cur.options?.ssl) } };
      const next = normalize(mergedRaw);
      let secret = cur.secret;
      if (Object.prototype.hasOwnProperty.call(patch || {}, 'password')) {
        const password = String(patch.password ?? '');
        secret = password ? crypto.seal(password) : null;
      }
      const updatedAt = nowIso();
      q.updateProfile.run(
        next.name, next.type, next.host, next.port, next.user, next.database,
        JSON.stringify(next.options), next.folderId, secretJson(secret), updatedAt, id,
      );
      return mask({ ...cur, ...next, secret, updatedAt });
    },
    rename(id, name) { return api.update(id, { name }); },
    move(id, folderId) { return api.update(id, { folderId }); },
    remove(id) {
      return q.deleteProfile.run(String(id)).changes > 0;
    },
    password(id) {
      const it = api.get(id);
      return it.secret ? crypto.open(it.secret) : '';
    },
    listFolders() { return folders(); },
    createFolder(input) {
      const kind = input?.kind === 'disk' ? 'disk' : 'folder';
      let parentId = kind === 'disk' ? '' : String(input?.parentId ?? '').trim();
      if (parentId && !q.getFolder.get(parentId)) parentId = '';
      const name = normalizeFolderName(input, '', parentId, kind);
      const now = nowIso();
      const f = { id: nodeCrypto.randomUUID(), name, parentId, kind, createdAt: now, updatedAt: now };
      q.insertFolder.run(f.id, f.name, f.parentId, f.kind, f.createdAt, f.updatedAt);
      return { ...f };
    },
    updateFolder(id, patch) {
      const cur = findFolder(id);
      if (!cur) throw err('not-found');
      const name = normalizeFolderName({ name: patch?.name ?? cur.name }, id, cur.parentId, cur.kind);
      const updatedAt = nowIso();
      q.updateFolder.run(name, updatedAt, id);
      return { ...cur, name, updatedAt };
    },
    renameFolder(id, name) { return api.updateFolder(id, { name }); },
    removeFolder(id) {
      const cur = findFolder(id);
      if (!cur) return false;
      q.deleteFolder.run(String(id));
      q.moveFolderProfiles.run(cur.parentId, String(id));
      q.moveFolderChildren.run(cur.parentId, String(id));
      return true;
    },
  };
  return api;
}
