import fs from 'node:fs';
import path from 'node:path';

const FIELD_TYPES = new Set(['text', 'textarea', 'select', 'number', 'checkbox', 'date', 'color', 'password', 'email', 'url', 'tel', 'range', 'file']);
const PLUGIN_TYPES = new Set(['workflow', 'js', 'js-action']);
const RESULT_TYPES = new Set(['auto', 'table', 'json', 'markdown', 'csv', 'file']);
const MIME = { '.png': 'image/png', '.jpg': 'image/jpeg', '.jpeg': 'image/jpeg', '.gif': 'image/gif', '.webp': 'image/webp', '.svg': 'image/svg+xml' };

function err(code, message) { const e = new Error(message || code); e.code = code; return e; }
function inside(root, file) { return file === root || file.startsWith(root + path.sep); }

function rootList(root) {
  const raw = Array.isArray(root) ? root : [root];
  const out = [];
  for (const r of raw) {
    const s = String(r || '').trim();
    if (!s) continue;
    const abs = path.resolve(s);
    if (!out.includes(abs)) out.push(abs);
  }
  return out;
}

function validPluginName(plugin) {
  const pluginName = String(plugin || '').trim();
  if (!pluginName || pluginName.includes('/') || pluginName.includes('\\') || pluginName === '.' || pluginName === '..') throw err('not-found');
  return pluginName;
}

function locatePluginRoot(root, pluginName) {
  const roots = rootList(root);
  for (const r of roots) {
    const dir = path.resolve(r, pluginName);
    if (inside(r, dir) && fs.existsSync(dir)) return r;
  }
  return roots[0] || '';
}

function normalizeFields(raw) {
  if (!Array.isArray(raw)) return [];
  const out = [];
  const seen = new Set();
  for (const f of raw) {
    const key = String(f?.key || '').trim();
    const type = String(f?.type || 'text').trim();
    if (!key || seen.has(key)) continue;
    if (!FIELD_TYPES.has(type)) continue;
    const field = { key, label: String(f?.label || key), type, required: !!f?.required };
    if (type === 'select') {
      const options = Array.isArray(f?.options) ? f.options.map((x) => String(x)).filter(Boolean) : [];
      if (!options.length) continue;
      field.options = options;
    }
    if (f?.placeholder !== undefined) field.placeholder = String(f.placeholder);
    if (f?.default !== undefined) field.default = String(f.default);
    if (type === 'file' && f?.accept !== undefined) field.accept = String(f.accept);
    for (const k of ['min', 'max', 'step']) if (f?.[k] !== undefined) field[k] = Number(f[k]);
    out.push(field);
    seen.add(key);
  }
  return out;
}

function normalizeUi(raw) {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return null;
  const ui = {};
  if (raw.submitText !== undefined) ui.submitText = String(raw.submitText);
  const resRaw = raw.result && typeof raw.result === 'object' && !Array.isArray(raw.result) ? raw.result : null;
  if (resRaw) {
    const typeRaw = String(resRaw.type || 'auto').trim().toLowerCase();
    const result = { type: RESULT_TYPES.has(typeRaw) ? typeRaw : 'auto' };
    if (resRaw.rows !== undefined) result.rows = String(resRaw.rows);
    if (Array.isArray(resRaw.columns)) {
      result.columns = resRaw.columns.map((c) => {
        const key = String(c?.key || '').trim();
        if (!key) return null;
        const col = { key, label: String(c?.label ?? key) };
        if (c?.width !== undefined && Number.isFinite(Number(c.width))) col.width = Number(c.width);
        return col;
      }).filter(Boolean);
      if (!result.columns.length) delete result.columns;
    }
    if (Array.isArray(resRaw.summary)) {
      result.summary = resRaw.summary.map((s) => {
        const key = String(s?.key || '').trim();
        if (!key) return null;
        return { key, label: String(s?.label ?? key) };
      }).filter(Boolean);
      if (!result.summary.length) delete result.summary;
    }
    ui.result = result;
  }
  return Object.keys(ui).length ? ui : null;
}

export function resolvePluginPath(root, plugin, rel) {
  const pluginName = validPluginName(plugin);
  const rootAbs = locatePluginRoot(root, pluginName);
  const pluginDir = path.join(rootAbs, pluginName);
  if (!rootAbs || !inside(rootAbs, pluginDir)) throw err('bad-path');
  const r = String(rel || '').trim();
  if (!r || path.isAbsolute(r) || r.includes('\0')) throw err('bad-path');
  const target = path.resolve(pluginDir, r);
  if (!inside(pluginDir, target)) throw err('bad-path');
  return target;
}

export function normalizeManifest(raw, dirName) {
  const title = String(raw?.name || raw?.title || dirName || '').trim() || dirName;
  const typeRaw = String(raw?.type || 'workflow').trim().toLowerCase();
  const type = PLUGIN_TYPES.has(typeRaw) ? typeRaw : 'workflow';
  const workflow = String(raw?.workflow || '').trim();
  const entry = String(raw?.entry || '').trim();
  const logo = String(raw?.logo || '').trim();
  return {
    name: dirName,
    type,
    title,
    description: String(raw?.description || ''),
    workflow: type === 'workflow' ? workflow : '',
    entry: type === 'workflow' ? '' : entry,
    logo,
    fields: normalizeFields(raw?.fields),
    ui: normalizeUi(raw?.ui),
  };
}

function resolvePluginDir(root, plugin) {
  const pluginName = validPluginName(plugin);
  const roots = rootList(root);
  for (const r of roots) {
    const dir = path.resolve(r, pluginName);
    if (!inside(r, dir)) continue;
    if (fs.existsSync(dir)) {
      const manifestFile = path.join(dir, 'manifest.json');
      if (!fs.existsSync(manifestFile)) throw err('bad-manifest', 'manifest.json missing or invalid');
      return { rootAbs: r, dir };
    }
  }
  throw err('not-found');
}

export function readPlugin(root, plugin) {
  const { rootAbs, dir } = resolvePluginDir(root, plugin);
  const pluginName = validPluginName(plugin);
  const manifestFile = path.join(dir, 'manifest.json');
  let raw;
  try { raw = JSON.parse(fs.readFileSync(manifestFile, 'utf8')); } catch { throw err('bad-manifest', 'manifest.json missing or invalid'); }
  const pluginData = normalizeManifest(raw, pluginName);
  if (pluginData.type === 'workflow') {
    if (!pluginData.workflow) throw err('bad-manifest', 'workflow required');
  } else {
    if (!pluginData.entry) throw err('bad-manifest', 'entry required');
    const entryFile = resolvePluginPath(rootAbs, pluginName, pluginData.entry);
    let st = null;
    try { st = fs.statSync(entryFile); } catch { st = null; }
    if (!st || !st.isFile()) throw err('bad-manifest', 'entry missing');
  }
  return { ...pluginData, dir };
}

export function listPlugins(root) {
  const out = [];
  const seen = new Set();
  for (const rootAbs of rootList(root)) {
    let entries = [];
    try { entries = fs.readdirSync(rootAbs, { withFileTypes: true }); } catch { continue; }
    for (const e of entries) {
      if (!e.isDirectory() || e.name.startsWith('.')) continue;
      if (seen.has(e.name)) continue;
      if (!fs.existsSync(path.join(rootAbs, e.name, 'manifest.json'))) continue;
      seen.add(e.name);
      let item;
      try {
        const p = readPlugin(rootAbs, e.name);
        item = {
          name: p.name, type: p.type, title: p.title, description: p.description, fields: p.fields, ui: p.ui,
          workflow: p.workflow, entry: p.entry, logo: p.logo,
          hasLogo: !!(p.logo && fs.existsSync(resolvePluginPath(rootAbs, p.name, p.logo))),
          error: null,
        };
      } catch (e2) {
        item = { name: e.name, type: 'workflow', title: e.name, description: '', fields: [], ui: null, workflow: '', entry: '', logo: '', hasLogo: false, error: (e2 && e2.code) || 'bad-manifest' };
      }
      out.push(item);
    }
  }
  out.sort((a, b) => a.title.localeCompare(b.title));
  return out;
}

export function readLogo(root, plugin) {
  const p = readPlugin(root, plugin);
  if (!p.logo) return null;
  let file;
  try { file = resolvePluginPath(root, p.name, p.logo); } catch { return null; }
  let st = null;
  try { st = fs.statSync(file); } catch { return null; }
  if (!st.isFile()) return null;
  const ext = path.extname(file).toLowerCase();
  if (!MIME[ext]) return null;
  return { data: fs.readFileSync(file), contentType: MIME[ext] };
}
