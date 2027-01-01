import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';

const MAX_ITEMS = 200;

function badRequest(message) {
  const e = new Error(message || 'bad-request');
  e.code = 'bad-request';
  return e;
}

export function createNavicatHistory({ file, limit = MAX_ITEMS } = {}) {
  let items = null;

  function load() {
    if (items) return items;
    try {
      const raw = JSON.parse(fs.readFileSync(file, 'utf8'));
      items = Array.isArray(raw?.items) ? raw.items : [];
    } catch { items = []; }
    return items;
  }

  function persist() {
    fs.mkdirSync(path.dirname(file), { recursive: true });
    const tmp = `${file}.tmp`;
    fs.writeFileSync(tmp, JSON.stringify({ items }, null, 2), 'utf8');
    fs.renameSync(tmp, file);
  }

  return {
    list() {
      return load().slice().sort((a, b) => Number(b.createdAt) - Number(a.createdAt)).map((x) => ({ ...x }));
    },
    add(input = {}) {
      const sql = String(input.sql ?? '').trim();
      if (!sql) throw badRequest('sql required');
      const item = {
        id: crypto.randomUUID(),
        sql,
        profileId: String(input.profileId || ''),
        profileName: String(input.profileName || ''),
        database: String(input.database || ''),
        createdAt: Date.now(),
      };
      const list = load();
      list.push(item);
      const max = Math.max(1, Number(limit) || MAX_ITEMS);
      if (list.length > max) list.splice(0, list.length - max);
      persist();
      return { ...item };
    },
    remove(id) {
      const list = load();
      const i = list.findIndex((x) => String(x.id) === String(id));
      if (i < 0) return false;
      list.splice(i, 1);
      persist();
      return true;
    },
    clear() {
      items = [];
      persist();
    },
  };
}
