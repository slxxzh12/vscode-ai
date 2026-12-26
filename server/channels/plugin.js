import fs from 'node:fs';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { createRequire } from 'node:module';

const requireCjs = createRequire(import.meta.url);

export function resolveChannelPluginFile(root, pluginPath) {
  const raw = String(pluginPath || '').trim();
  if (!raw) throw Object.assign(new Error('plugin path required'), { code: 'bad-plugin-path' });
  const base = path.resolve(String(root || process.cwd()));
  const file = path.isAbsolute(raw) ? path.resolve(raw) : path.resolve(base, raw);
  if (!/\.(mjs|cjs|js)$/i.test(file)) throw Object.assign(new Error('plugin must be .js/.mjs/.cjs'), { code: 'bad-plugin-path' });
  return file;
}

export function channelPluginInfo(root, pluginPath) {
  let file = '';
  try { file = resolveChannelPluginFile(root, pluginPath); } catch (e) {
    return { path: String(pluginPath || ''), file: '', exists: false, error: e.code || 'bad-plugin-path' };
  }
  let exists = false;
  let mtimeMs = 0;
  try { const st = fs.statSync(file); exists = st.isFile(); mtimeMs = st.mtimeMs; } catch { exists = false; }
  return { path: String(pluginPath || ''), file, exists, mtimeMs, error: exists ? null : 'missing' };
}

export async function loadChannelPlugin({ root, pluginPath, cacheBust = true } = {}) {
  const file = resolveChannelPluginFile(root, pluginPath);
  if (!fs.existsSync(file)) throw Object.assign(new Error('plugin file missing'), { code: 'plugin-missing' });
  if (cacheBust) {
    try { delete requireCjs.cache[requireCjs.resolve(file)]; } catch { /* ignore */ }
  }
  const url = pathToFileURL(file).href + (cacheBust ? `?t=${Date.now()}_${Math.random().toString(36).slice(2)}` : '');
  const mod = await import(url);
  const raw = mod?.default || mod?.plugin || mod;
  if (!raw || typeof raw.start !== 'function' || typeof raw.send !== 'function') {
    throw Object.assign(new Error('plugin must export start() and send()'), { code: 'bad-plugin' });
  }
  return {
    file,
    name: String(raw.name || ''),
    implemented: raw.implemented !== false,
    raw,
    start: (ctx) => raw.start(ctx),
    stop: async () => { if (typeof raw.stop === 'function') return raw.stop(); return undefined; },
    send: (msg) => raw.send(msg),
  };
}
