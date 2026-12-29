import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import crypto from 'node:crypto';
import { readPluginZip } from '../proxy/relay-plugins.js';
import { readPlugin } from './plugins.js';

const MAX_BYTES = 20 * 1024 * 1024;

function err(code, message) { const e = new Error(message || code); e.code = code; return e; }
function inside(root, file) { return file === root || file.startsWith(root + path.sep); }

function validName(raw) {
  const name = String(raw || '').trim();
  if (!name || name === '.' || name === '..' || name.startsWith('.')) throw err('bad-plugin-name');
  if (/[\\/:*?"<>|\0]/.test(name)) throw err('bad-plugin-name');
  return name;
}

export async function installAiPluginZipBuffer(buf, dataPluginRoot, { name = '' } = {}) {
  if (!Buffer.isBuffer(buf) || !buf.length) throw err('empty-zip');
  if (buf.length > MAX_BYTES) throw err('zip-too-large');
  if (buf.length < 4 || buf[0] !== 0x50 || buf[1] !== 0x4b) throw err('not-a-zip');
  const tmp = path.join(os.tmpdir(), `df-ai-plugin-${crypto.randomUUID()}.zip`);
  let entries;
  try {
    fs.writeFileSync(tmp, buf);
    entries = await readPluginZip(tmp, { maxBytes: MAX_BYTES });
  } finally {
    try { fs.rmSync(tmp, { force: true }); } catch { /* ignore */ }
  }
  const manifests = entries.filter((e) => /(^|\/)manifest\.json$/i.test(e.name));
  if (!manifests.length) throw err('manifest-missing');
  if (manifests.length > 1) throw err('manifest-ambiguous');
  const manifestEntry = manifests[0];
  const basePrefix = manifestEntry.name.slice(0, manifestEntry.name.length - 'manifest.json'.length);
  let manifest;
  try { manifest = JSON.parse(manifestEntry.data.toString('utf8')); } catch { throw err('bad-manifest'); }
  let pluginName = String(name || '').trim();
  if (!pluginName) {
    if (basePrefix) {
      const segs = basePrefix.replace(/\/+$/, '').split('/').filter(Boolean);
      pluginName = segs[segs.length - 1] || '';
    } else if (manifest && typeof manifest.id === 'string') {
      pluginName = manifest.id;
    }
  }
  if (!pluginName) throw err('plugin-name-required');
  pluginName = validName(pluginName);

  const rootAbs = path.resolve(String(dataPluginRoot || ''));
  if (!String(dataPluginRoot || '').trim()) throw err('no-data-plugins-dir');
  const dest = path.join(rootAbs, pluginName);
  if (!inside(rootAbs, dest)) throw err('bad-path');
  const pluginType = String(manifest?.type || 'workflow').trim().toLowerCase();
  const relFiles = entries
    .filter((e) => !basePrefix || e.name.startsWith(basePrefix))
    .map((e) => ({ rel: e.name.slice(basePrefix.length), data: e.data }))
    .filter((f) => f.rel);
  if (pluginType === 'js' || pluginType === 'js-action') {
    const scripts = relFiles.filter((f) => /\.(mjs|js)$/i.test(f.rel));
    if (scripts.length > 1) throw err('multiple-js-files');
  }
  const files = [];
  for (const f of relFiles) {
    const out = path.resolve(dest, f.rel);
    if (!inside(dest, out)) throw err('bad-path');
    files.push(f);
  }
  const backup = `${dest}.bak-${Date.now()}`;
  const existed = fs.existsSync(dest);
  try {
    fs.mkdirSync(rootAbs, { recursive: true });
    if (existed) fs.renameSync(dest, backup);
    fs.mkdirSync(dest, { recursive: true });
    for (const f of files) {
      const out = path.resolve(dest, f.rel);
      fs.mkdirSync(path.dirname(out), { recursive: true });
      fs.writeFileSync(out, f.data);
    }
    readPlugin(rootAbs, pluginName);
    if (existed) { try { fs.rmSync(backup, { recursive: true, force: true }); } catch { /* ignore */ } }
  } catch (e) {
    try { fs.rmSync(dest, { recursive: true, force: true }); } catch { /* ignore */ }
    if (existed && fs.existsSync(backup)) {
      try { fs.renameSync(backup, dest); } catch { /* ignore */ }
    }
    throw e;
  }
  return { name: pluginName, entries: files.map((f) => f.rel) };
}
