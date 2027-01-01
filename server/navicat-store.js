import fs from 'node:fs';
import path from 'node:path';
import nodeCrypto from 'node:crypto';

export const NAVICAT_TYPES = ['mysql', 'postgres', 'sqlite', 'redis'];

function err(code, message) { const e = new Error(message || code); e.code = code; return e; }
function nowIso() { return new Date().toISOString(); }

// 连接档案：profiles.json；整份数据（连接 + 文件夹）双层 AEAD 加密落盘；
// 每条连接密码另经第 1 层 seal（列表不下发密文/明文）
export function createNavicatStore({ file, crypto }) {
  let state = null;

  function load() {
    if (state) return state;
    let raw = null;
    try { raw = JSON.parse(fs.readFileSync(file, 'utf8')); } catch { raw = null; }
    let items = [];
    let folders = [];
    if (raw && raw.v === 2 && raw.enc) {
      try {
        const payload = JSON.parse(crypto.open2(raw.enc) || '{}');
        items = Array.isArray(payload.items) ? payload.items : [];
        folders = Array.isArray(payload.folders) ? payload.folders : [];
      } catch { items = []; folders = []; }
    } else if (raw && Array.isArray(raw.items)) {
      // 旧版明文结构：兼容读取，下次写入自动升级为双层加密
      items = raw.items;
      folders = Array.isArray(raw.folders) ? raw.folders : [];
    }
    state = {
      items: items.map((it) => ({ ...it, folderId: typeof it.folderId === 'string' ? it.folderId : '' })),
      folders: folders
        .filter((f) => f && typeof f.id === 'string')
        .map((f) => ({ ...f, name: String(f.name || ''), parentId: typeof f.parentId === 'string' ? f.parentId : '' })),
    };
    return state;
  }

  function persist() {
    fs.mkdirSync(path.dirname(file), { recursive: true });
    const enc = crypto.seal2(JSON.stringify({ items: state.items, folders: state.folders }));
    const tmp = `${file}.tmp`;
    fs.writeFileSync(tmp, JSON.stringify({ v: 2, enc }, null, 2), 'utf8');
    fs.renameSync(tmp, file);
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
      folderId: folderId && load().folders.some((f) => f.id === folderId) ? folderId : '',
    };
  }

  function normalizeFolderName(input, exceptId = '', parentId = '') {
    const name = String(input?.name ?? '').trim();
    if (!name) throw err('bad-request', 'name required');
    if (/[\\/:*?"<>|]/.test(name)) throw err('bad-request', 'bad folder name');
    const low = name.toLowerCase();
    if (load().folders.some((f) => f.id !== exceptId && String(f.parentId || '') === parentId && String(f.name || '').toLowerCase() === low)) {
      throw err('exists', 'folder exists');
    }
    return name;
  }

  function mask(it) {
    const { secret, ...rest } = it;
    return { ...rest, hasPassword: !!secret };
  }

  const api = {
    list() { return load().items.map(mask); },
    get(id) {
      const it = load().items.find((x) => x.id === id);
      if (!it) throw err('not-found');
      return it;
    },
    create(input) {
      const password = String(input?.password ?? '');
      const it = {
        id: nodeCrypto.randomUUID(),
        ...normalize(input),
        secret: password ? crypto.seal(password) : null,
        createdAt: nowIso(),
        updatedAt: nowIso(),
      };
      load().items.push(it);
      persist();
      return mask(it);
    },
    update(id, patch) {
      const st = load();
      const i = st.items.findIndex((x) => x.id === id);
      if (i < 0) throw err('not-found');
      const it = { ...st.items[i], ...normalize({ ...st.items[i], ...patch }), updatedAt: nowIso() };
      if (Object.prototype.hasOwnProperty.call(patch || {}, 'password')) {
        const password = String(patch.password ?? '');
        it.secret = password ? crypto.seal(password) : null;
      }
      st.items[i] = it;
      persist();
      return mask(it);
    },
    rename(id, name) { return api.update(id, { name }); },
    move(id, folderId) { return api.update(id, { folderId }); },
    remove(id) {
      const st = load();
      const i = st.items.findIndex((x) => x.id === id);
      if (i < 0) return false;
      st.items.splice(i, 1);
      persist();
      return true;
    },
    password(id) {
      const it = api.get(id);
      return it.secret ? crypto.open(it.secret) : '';
    },
    listFolders() { return load().folders.map((f) => ({ ...f })); },
    createFolder(input) {
      const st = load();
      let parentId = String(input?.parentId ?? '').trim();
      if (parentId && !st.folders.some((f) => f.id === parentId)) parentId = '';
      const name = normalizeFolderName(input, '', parentId);
      const f = { id: nodeCrypto.randomUUID(), name, parentId, createdAt: nowIso(), updatedAt: nowIso() };
      st.folders.push(f);
      persist();
      return { ...f };
    },
    updateFolder(id, patch) {
      const st = load();
      const i = st.folders.findIndex((f) => f.id === id);
      if (i < 0) throw err('not-found');
      const parentId = String(st.folders[i].parentId || '');
      const name = normalizeFolderName({ name: patch?.name ?? st.folders[i].name }, id, parentId);
      const f = { ...st.folders[i], name, updatedAt: nowIso() };
      st.folders[i] = f;
      persist();
      return { ...f };
    },
    renameFolder(id, name) { return api.updateFolder(id, { name }); },
    removeFolder(id) {
      const st = load();
      const i = st.folders.findIndex((f) => f.id === id);
      if (i < 0) return false;
      const parentId = String(st.folders[i].parentId || '');
      st.folders.splice(i, 1);
      for (const it of st.items) if (it.folderId === id) it.folderId = parentId;
      for (const f of st.folders) if (f.parentId === id) f.parentId = parentId;
      persist();
      return true;
    },
  };
  return api;
}
