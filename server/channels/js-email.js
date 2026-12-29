import fs from 'node:fs';
import path from 'node:path';
import { pathToFileURL } from 'node:url';

const cache = new Map();

export function emailPluginDir(root) {
  return path.join(String(root || process.cwd()), 'demo_plugins', 'email');
}

export async function loadEmailPlugins(root, { logger = console } = {}) {
  const dir = emailPluginDir(root);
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
        // demo_plugins/email 同时存放服务商预设/公共代码/通道实现，只把带 send 且不是通道插件（无 start）的对象当作 JS 邮件插件
        plugins = list.filter((p) => p && typeof p === 'object' && typeof p.send === 'function' && typeof p.start !== 'function');
      } catch (e) {
        logger?.warn?.(`email plugin load failed (${file}): ${(e && e.message) || e}`);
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

export function mergeMailMessage(base = {}, overrides = {}) {
  const src = base && typeof base === 'object' ? base : {};
  const o = overrides && typeof overrides === 'object' ? overrides : {};
  const extra = { ...(src.extra && typeof src.extra === 'object' ? src.extra : {}) };
  if ('subject' in o) extra.subject = String(o.subject == null ? '' : o.subject);
  if ('html' in o) {
    const h = String(o.html == null ? '' : o.html).trim();
    if (h) extra.html = h;
    else delete extra.html;
  }
  if (o.extra && typeof o.extra === 'object' && !Array.isArray(o.extra)) Object.assign(extra, o.extra);
  const textRaw = 'content' in o ? o.content : ('text' in o ? o.text : (src.text !== undefined ? src.text : src.content));
  const to = o.to !== undefined && String(o.to == null ? '' : o.to).trim();
  const next = {
    ...src,
    ...(to ? { conversationId: to, userId: to } : {}),
    text: String(textRaw == null ? '' : textRaw),
    extra,
  };
  if ('attachments' in o) {
    const atts = Array.isArray(o.attachments) ? o.attachments : [];
    if (atts.length) next.attachments = atts;
    else delete next.attachments;
  }
  return next;
}

export async function runJsEmail({ root, message, config = {}, sendDefault, logger = console } = {}) {
  const plugins = await loadEmailPlugins(root, { logger });
  if (!plugins.length) return { handled: false };
  const base = message && typeof message === 'object' ? message : {};
  const extraBase = base.extra && typeof base.extra === 'object' ? base.extra : {};
  for (const plugin of plugins) {
    const ctx = {
      to: String(base.conversationId || base.to || base.userId || ''),
      subject: String(extraBase.subject || base.subject || ''),
      content: String(base.text == null ? (base.content == null ? '' : base.content) : base.text),
      html: String(extraBase.html || base.html || ''),
      attachments: Array.isArray(base.attachments) ? base.attachments : [],
      extra: { ...extraBase },
      config: { ...(config || {}) },
      provider: String((config && config.provider) || ''),
      conversationId: String(base.conversationId || ''),
      userId: String(base.userId || ''),
      async sendDefault(overrides = {}) {
        const payload = mergeMailMessage(base, overrides);
        if (typeof sendDefault === 'function') return sendDefault(payload);
        throw new Error('sendDefault unavailable');
      },
    };
    if (typeof plugin.match === 'function') {
      let ok = false;
      try { ok = !!plugin.match(ctx); } catch (e) {
        logger?.warn?.(`email plugin ${plugin.name || plugin.file} match failed: ${(e && e.message) || e}`);
      }
      if (!ok) continue;
    }
    const out = await plugin.send(ctx);
    if (out === false) continue;
    return { handled: true, plugin: plugin.name || plugin.file, result: out };
  }
  return { handled: false };
}
