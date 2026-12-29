import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { pathToFileURL } from 'node:url';

function err(code, message) { const e = new Error(message || code); e.code = code; return e; }
function inside(root, file) { return file === root || file.startsWith(root + path.sep); }

export function jsPluginDataDir(siteDir, pluginName) {
  return path.join(path.resolve(siteDir), 'plugin-data', String(pluginName || ''));
}

function safeRelPath(rel) {
  const r = String(rel || '').trim();
  if (!r || path.isAbsolute(r) || r.includes('\0')) throw err('bad-path');
  const segs = r.replace(/\\/g, '/').split('/');
  if (segs.some((s) => !s || s === '.' || s === '..')) throw err('bad-path');
  return segs.join('/');
}

export function normalizeJsResult(value, { dataDir = '' } = {}) {
  if (value && typeof value === 'object' && !Array.isArray(value)) {
    if (typeof value.csv === 'string') return { kind: 'csv', csv: value.csv };
    if (typeof value.markdown === 'string') return { kind: 'markdown', markdown: value.markdown };
    if (typeof value.file === 'string') {
      const rel = safeRelPath(value.file);
      if (dataDir) {
        const root = path.resolve(dataDir);
        const abs = path.resolve(root, rel);
        if (!inside(root, abs)) throw err('bad-path');
      }
      return { kind: 'file', file: rel };
    }
  }
  try {
    const json = value === undefined ? null : JSON.parse(JSON.stringify(value));
    return { kind: 'json', json };
  } catch {
    throw err('bad-result', 'result is not JSON serializable');
  }
}

export function resolveJsResultFile(dataDir, rel) {
  const safe = safeRelPath(rel);
  const root = path.resolve(dataDir);
  const abs = path.resolve(root, safe);
  if (!inside(root, abs)) throw err('bad-path');
  let st = null;
  try { st = fs.statSync(abs); } catch { throw err('not-found'); }
  if (!st.isFile()) throw err('not-found');
  return abs;
}

export async function runJsPlugin({ plugin, payload = {}, user = null, siteDir = '' } = {}) {
  if (!plugin || !plugin.dir || !plugin.entry) throw err('bad-manifest', 'plugin entry missing');
  const entryFile = path.resolve(plugin.dir, plugin.entry);
  if (!inside(path.resolve(plugin.dir), entryFile)) throw err('bad-path');
  let st = null;
  try { st = fs.statSync(entryFile); } catch { st = null; }
  if (!st || !st.isFile()) throw err('not-found', 'entry missing');
  const dataDir = jsPluginDataDir(siteDir, plugin.name);
  const outputDir = path.join(dataDir, 'output');
  fs.mkdirSync(outputDir, { recursive: true });
  const stamp = Math.floor(st.mtimeMs || Date.now());
  const url = `${pathToFileURL(entryFile).href}?v=${stamp}`;
  let mod;
  try { mod = await import(url); } catch (e) { throw err('bad-module', String((e && e.message) || e)); }
  const handler = typeof mod?.default === 'function' ? mod.default : (typeof mod?.handler === 'function' ? mod.handler : null);
  if (!handler) throw err('bad-handler', 'entry must export default async function');
  const logs = [];
  const ctx = {
    body: payload.body === undefined ? {} : payload.body,
    query: payload.query && typeof payload.query === 'object' ? payload.query : {},
    headers: payload.headers && typeof payload.headers === 'object' ? payload.headers : {},
    user: user ? { id: user.id || '', employeeId: user.employeeId || '', username: user.username || '' } : { id: '', employeeId: '', username: 'anonymous' },
    plugin: { name: plugin.name, title: plugin.title || plugin.name, description: plugin.description || '', dir: plugin.dir },
    siteDir: siteDir ? path.resolve(siteDir) : '',
    dataDir,
    outputDir,
    log: (...args) => { logs.push(args.map((a) => typeof a === 'string' ? a : (() => { try { return JSON.stringify(a); } catch { return String(a); } })()).join(' ')); },
  };
  const value = await handler(ctx);
  return { result: normalizeJsResult(value, { dataDir }), logs, dataDir };
}

export function csvResponse(csv) {
  return String(csv ?? '');
}

export function createJsRunStore({ dir, keep = 50 } = {}) {
  const root = path.resolve(String(dir || ''));
  function ensure() { fs.mkdirSync(root, { recursive: true }); }
  function fileOf(id) {
    const safe = String(id || '');
    if (!/^[0-9a-f-]{8,64}$/i.test(safe)) return '';
    return path.join(root, `${safe}.json`);
  }
  function prune() {
    let entries = [];
    try { entries = fs.readdirSync(root, { withFileTypes: true }); } catch { return; }
    const files = entries.filter((e) => e.isFile() && e.name.endsWith('.json')).map((e) => {
      const full = path.join(root, e.name);
      let mtime = 0;
      try { mtime = fs.statSync(full).mtimeMs; } catch { /* ignore */ }
      return { full, mtime };
    }).sort((a, b) => b.mtime - a.mtime);
    for (const f of files.slice(keep)) {
      try { fs.rmSync(f.full, { force: true }); } catch { /* ignore */ }
    }
  }
  function create(rec = {}) {
    ensure();
    const id = crypto.randomUUID();
    const u = rec.userInfo && typeof rec.userInfo === 'object' ? rec.userInfo : null;
    const data = {
      id,
      plugin: String(rec.plugin || ''),
      pluginTitle: String(rec.pluginTitle || rec.plugin || ''),
      user: String(rec.user || u?.username || u?.employeeId || ''),
      userInfo: u ? { id: String(u.id || ''), employeeId: String(u.employeeId || ''), username: String(u.username || '') } : null,
      ui: rec.ui && typeof rec.ui === 'object' ? rec.ui : null,
      startedAt: Number(rec.startedAt || Date.now()),
      finishedAt: Number(rec.finishedAt || Date.now()),
      status: rec.error ? 'error' : 'success',
      error: rec.error ? String(rec.error) : null,
      result: rec.result || null,
    };
    const file = path.join(root, `${id}.json`);
    const tmp = `${file}.tmp`;
    fs.writeFileSync(tmp, JSON.stringify(data, null, 2), 'utf8');
    fs.renameSync(tmp, file);
    prune();
    return data;
  }
  function get(id) {
    const file = fileOf(id);
    if (!file) return null;
    try { return JSON.parse(fs.readFileSync(file, 'utf8')); } catch { return null; }
  }
  function list(limit = keep) {
    let entries = [];
    try { entries = fs.readdirSync(root, { withFileTypes: true }); } catch { return []; }
    const items = [];
    for (const e of entries) {
      if (!e.isFile() || !e.name.endsWith('.json')) continue;
      try {
        const rec = JSON.parse(fs.readFileSync(path.join(root, e.name), 'utf8'));
        if (rec && rec.id) items.push(rec);
      } catch { /* ignore */ }
    }
    items.sort((a, b) => Number(b.startedAt || 0) - Number(a.startedAt || 0));
    return items.slice(0, Math.max(1, limit));
  }
  return { create, get, list };
}
