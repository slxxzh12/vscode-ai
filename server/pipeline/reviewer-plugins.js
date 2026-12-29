import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { pathToFileURL } from 'node:url';

const cache = new Map();

export function reviewerPluginDir(root) {
  return path.join(String(root || process.cwd()), 'demo_plugins', 'reviewer');
}

export async function loadReviewerPlugins(root, { logger = console } = {}) {
  const dir = reviewerPluginDir(root);
  let files = [];
  try {
    files = fs.readdirSync(dir).filter((f) => /\.(mjs|js|cjs)$/i.test(f) && !f.startsWith('_')).sort();
  } catch { return []; }
  const out = [];
  for (const file of files) {
    const full = path.join(dir, file);
    let st;
    try { st = fs.statSync(full); } catch { continue; }
    const hit = cache.get(full);
    let plugins = [];
    if (hit && hit.mtimeMs === st.mtimeMs && hit.size === st.size) {
      plugins = hit.plugins;
    } else {
      try {
        const mod = await import(`${pathToFileURL(full).href}?v=${st.mtimeMs}_${st.size}`);
        const raw = mod && mod.default !== undefined ? mod.default : mod;
        const list = Array.isArray(raw) ? raw : [raw];
        plugins = list.filter((p) => p && typeof p === 'object' && typeof p.list === 'function');
      } catch (e) {
        logger?.warn?.(`reviewer plugin load failed (${file}): ${(e && e.message) || e}`);
        plugins = [];
      }
      cache.set(full, { mtimeMs: st.mtimeMs, size: st.size, plugins });
    }
    for (const p of plugins) {
      const priority = Number.isFinite(p.priority) ? p.priority : 100;
      out.push({ ...p, priority, file });
    }
  }
  out.sort((a, b) => a.priority - b.priority);
  return out;
}

function pickString(...vals) {
  for (const v of vals) {
    if (v === undefined || v === null) continue;
    const s = String(v).trim();
    if (s) return s;
  }
  return '';
}

function pickNumber(...vals) {
  for (const v of vals) {
    if (v === undefined || v === null || v === '') continue;
    const n = Number(v);
    if (Number.isFinite(n)) return n;
  }
  return null;
}

export function normalizeReviewComment(raw, fallbackMergeUrl = '') {
  if (!raw || typeof raw !== 'object') return null;
  const comment = pickString(raw.comment, raw.body, raw.content, raw.text, raw.note, raw.message);
  if (!comment) return null;
  const file = pickString(raw.file, raw.path, raw.filename, raw.new_path, raw.old_path);
  const line = pickNumber(raw.line, raw.new_line, raw.original_line, raw.position, raw.old_line);
  const mergeUrl = pickString(raw.mergeUrl, raw.merge_url, fallbackMergeUrl);
  const author = pickString(raw.author, raw.user, raw.username, raw.user_name);
  const createdAt = pickString(raw.createdAt, raw.created_at, raw.created_time);
  const rawId = pickString(raw.id, raw.commentId, raw.comment_id, raw.noteId, raw.note_id);
  const id = rawId || crypto.createHash('sha1')
    .update([mergeUrl, file, line == null ? '' : line, comment, author, createdAt].join('|'))
    .digest('hex').slice(0, 16);
  return {
    id,
    mergeUrl,
    comment,
    file,
    line,
    author,
    createdAt,
    ...(raw.resolved === true ? { resolved: true } : {}),
    ...(raw.resolved === false ? { resolved: false } : {}),
  };
}

// 依次尝试 reviewer 插件，直到某个插件返回数组；返回 { plugin, items }。
export async function listReviewComments({ root, mergeUrl = '', ctx = {}, logger = console } = {}) {
  const plugins = await loadReviewerPlugins(root, { logger });
  if (!plugins.length) return { plugin: '', items: [], noPlugin: true };
  const callCtx = { ...(ctx || {}), mergeUrl: String(mergeUrl || ctx?.mergeUrl || '') };
  for (const plugin of plugins) {
    if (typeof plugin.match === 'function') {
      let ok = false;
      try { ok = !!plugin.match(callCtx); } catch (e) {
        logger?.warn?.(`reviewer plugin ${plugin.name || plugin.file} match failed: ${(e && e.message) || e}`);
      }
      if (!ok) continue;
    }
    const out = await plugin.list(callCtx);
    if (out === false || out == null) continue;
    if (!Array.isArray(out)) continue;
    const items = out.map((x) => normalizeReviewComment(x, callCtx.mergeUrl)).filter(Boolean);
    return { plugin: plugin.name || plugin.file, items };
  }
  return { plugin: '', items: [] };
}
