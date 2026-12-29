import fs from 'node:fs';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import yauzl from 'yauzl';

export const UPLOADED_PLUGIN_ZIP = 'plugin.zip';
export const UPLOADED_PLUGIN_FILE = 'default.mjs';
export const PLUGIN_ZIP_MAX_BYTES = 20 * 1024 * 1024;

function safeZipEntryName(raw) {
  const name = String(raw || '').replace(/\\/g, '/');
  if (!name || name.startsWith('/') || /^[A-Za-z]:/.test(name)) return '';
  const segs = name.split('/');
  if (segs.some((s) => !s || s === '.' || s === '..')) return '';
  return name;
}

export function readPluginZip(zipPath, { maxBytes = PLUGIN_ZIP_MAX_BYTES } = {}) {
  return new Promise((resolve, reject) => {
    yauzl.open(zipPath, { lazyEntries: true }, (openErr, zip) => {
      if (openErr) return reject(openErr);
      const entries = [];
      let total = 0;
      let settled = false;
      const fail = (e) => {
        if (settled) return;
        settled = true;
        try { zip.close(); } catch { /* ignore */ }
        reject(e);
      };
      zip.on('error', fail);
      zip.on('end', () => { if (settled) return; settled = true; resolve(entries); });
      zip.on('entry', (entry) => {
        const raw = String(entry.fileName || '');
        if (raw.endsWith('/')) { if (!settled) zip.readEntry(); return; }
        const safe = safeZipEntryName(raw);
        if (!safe) return fail(new Error('unsafe-zip-entry: ' + raw));
        zip.openReadStream(entry, (e, stream) => {
          if (e) return fail(e);
          const chunks = [];
          stream.on('data', (c) => {
            chunks.push(c);
            total += c.length;
            if (total > maxBytes) fail(new Error('zip-too-large'));
          });
          stream.on('error', fail);
          stream.on('end', () => {
            if (settled) return;
            entries.push({ name: safe, data: Buffer.concat(chunks) });
            zip.readEntry();
          });
        });
      });
      zip.readEntry();
    });
  });
}

function pickMainJs(entries) {
  const js = entries.filter((e) => /\.(mjs|js)$/i.test(e.name));
  if (!js.length) return null;
  const named = js.find((e) => /^default\.m?js$/i.test(path.posix.basename(e.name)));
  if (named) return named;
  const hasDefaultExport = (e) => /\bexport\s+default\b/.test(e.data.toString('utf8'));
  return js.find(hasDefaultExport) || js.find((e) => !e.name.includes('/')) || js[0];
}

// 解压插件 zip 到 destDir：先清掉旧内容（保留 zip 自身），再把主 JS 写成 default.mjs。
export async function extractPluginZipFile(zipPath, destDir, { zipName = UPLOADED_PLUGIN_ZIP } = {}) {
  const entries = await readPluginZip(zipPath);
  const main = pickMainJs(entries);
  if (!main) throw new Error('no-js-in-zip');
  const base = path.resolve(destDir);
  fs.mkdirSync(base, { recursive: true });
  for (const name of fs.readdirSync(base)) {
    if (zipName && name === zipName) continue;
    try { fs.rmSync(path.join(base, name), { recursive: true, force: true }); } catch { /* ignore */ }
  }
  for (const e of entries) {
    const out = path.resolve(base, e.name);
    if (out !== base && !out.startsWith(base + path.sep)) continue;
    fs.mkdirSync(path.dirname(out), { recursive: true });
    fs.writeFileSync(out, e.data);
  }
  const mainPath = path.join(base, UPLOADED_PLUGIN_FILE);
  fs.writeFileSync(mainPath, main.data);
  return { file: mainPath, entries: entries.map((e) => e.name) };
}

export async function installPluginZipBuffer(buf, destDir, { zipName = UPLOADED_PLUGIN_ZIP, maxBytes = PLUGIN_ZIP_MAX_BYTES } = {}) {
  if (!Buffer.isBuffer(buf) || !buf.length) throw new Error('empty-zip');
  if (buf.length > maxBytes) throw new Error('zip-too-large');
  if (buf.length < 4 || buf[0] !== 0x50 || buf[1] !== 0x4b) throw new Error('not-a-zip');
  fs.mkdirSync(destDir, { recursive: true });
  const zipPath = path.join(destDir, zipName);
  const tmp = `${zipPath}.tmp`;
  fs.writeFileSync(tmp, buf);
  try {
    const entries = await readPluginZip(tmp);
    if (!pickMainJs(entries)) throw new Error('no-js-in-zip');
    fs.renameSync(tmp, zipPath);
  } catch (e) {
    try { fs.rmSync(tmp, { force: true }); } catch { /* ignore */ }
    throw e;
  }
  return extractPluginZipFile(zipPath, destDir, { zipName });
}

// 从数据目录里已上传的 zip 强制解压一次（升级后首次启动用）；没有上传包时不做任何事。
export async function extractUploadedPlugin(destDir) {
  if (!destDir) return '';
  const zipPath = path.join(destDir, UPLOADED_PLUGIN_ZIP);
  if (!fs.existsSync(zipPath)) return '';
  try {
    const r = await extractPluginZipFile(zipPath, destDir);
    return r.file;
  } catch {
    return '';
  }
}

function normalizeExport(mod) {
  const def = mod && mod.default !== undefined ? mod.default : mod;
  const list = Array.isArray(def) ? def : [def];
  return list.filter((p) => p && typeof p === 'object' && typeof p.name === 'string' && p.name);
}

export async function loadPlugins(dir) {
  const plugins = [];
  const entries = [];
  const dirs = Array.isArray(dir) ? dir : [dir];
  const stamp = Date.now();
  for (const one of dirs) {
    if (!one || !fs.existsSync(one)) continue;
    let files = [];
    try {
      files = fs.readdirSync(one).filter((f) => f.endsWith('.mjs')).sort();
    } catch {
      continue;
    }
    for (const file of files) {
      const full = path.join(one, file);
      try {
        const mod = await import(`${pathToFileURL(full).href}?v=${stamp}_${file}`);
        const list = normalizeExport(mod);
        if (!list.length) {
          entries.push({ file, name: '', priority: 100, error: 'no-plugin-export' });
          continue;
        }
        for (const p of list) {
          const priority = Number.isFinite(p.priority) ? p.priority : 100;
          plugins.push({ ...p, priority, file });
          entries.push({ file, name: p.name, priority, error: null });
        }
      } catch (e) {
        entries.push({ file, name: '', priority: 100, error: String((e && e.message) || e) });
      }
    }
  }
  plugins.sort((a, b) => a.priority - b.priority);
  return { plugins, entries };
}

function applies(plugin, ctx) {
  if (typeof plugin.match !== 'function') return true;
  try { return !!plugin.match(ctx); } catch { return false; }
}

async function runHook(hook, plugin, ctx, logger) {
  if (!applies(plugin, ctx) || typeof plugin[hook] !== 'function') return;
  try {
    const out = await plugin[hook](ctx);
    if (out && typeof out === 'object') Object.assign(ctx, out);
  } catch (e) {
    logger?.warn?.(`relay plugin ${plugin.name} ${hook} failed: ${(e && e.message) || e}`);
    if (!plugin.failOpen) {
      const err = new Error('plugin-error');
      err.pluginError = true;
      throw err;
    }
  }
}

export async function runRequestPlugins(plugins, ctx, logger = console) {
  for (const p of plugins) await runHook('onRequest', p, ctx, logger);
  return ctx;
}

export async function runUpstreamPlugins(plugins, ctx, logger = console) {
  for (const p of plugins) await runHook('onUpstream', p, ctx, logger);
  return ctx;
}

export async function runResponsePlugins(plugins, ctx, logger = console) {
  for (const p of plugins) await runHook('onResponse', p, ctx, logger);
  return ctx;
}

export async function runStreamResponsePlugins(plugins, ctx, logger = console) {
  for (const p of plugins) await runHook('onStreamResponse', p, ctx, logger);
  return ctx;
}

export async function runStreamChunkPlugins(plugins, ctx, logger = console) {
  for (const p of plugins) await runHook('onStreamChunk', p, ctx, logger);
  return ctx;
}

export function hasPluginHook(plugins, hook) {
  return Array.isArray(plugins) && plugins.some((p) => p && typeof p[hook] === 'function');
}

export function pluginCacheKeyOverride(plugins, ctx, logger = console) {
  for (const p of plugins) {
    if (typeof p.onCacheKey !== 'function' || !applies(p, ctx)) continue;
    try {
      const out = p.onCacheKey(ctx);
      if (out === null) return null;
      if (out && typeof out === 'object') return out;
    } catch (e) {
      logger?.warn?.(`relay plugin ${p.name} onCacheKey failed: ${(e && e.message) || e}`);
      if (!p.failOpen) {
        const err = new Error('plugin-error');
        err.pluginError = true;
        throw err;
      }
    }
  }
  return undefined;
}

export function seedPlugins(destDir, templateDir) {
  if (!destDir || !templateDir || !fs.existsSync(templateDir)) return [];
  fs.mkdirSync(destDir, { recursive: true });
  const copied = [];
  for (const name of fs.readdirSync(templateDir).sort()) {
    const src = path.join(templateDir, name);
    if (!fs.statSync(src).isFile()) continue;
    const dst = path.join(destDir, name);
    if (fs.existsSync(dst)) continue;
    fs.copyFileSync(src, dst);
    copied.push(name);
  }
  return copied;
}

export const EXAMPLE_PLUGIN = `// DevFlow relay plugin (starter).
// Copy/edit this file, or edit demo_plugins/llm_proxy/default.mjs, then click "Reload plugins" in the Relay panel.
// Request hooks (onRequest/onUpstream) run for both streaming and non-streaming requests.
export default {
  name: 'my-plugin',
  priority: 100,
  match(ctx) { return true; },
  onRequest(ctx) {
    // Example: add headers, rewrite path/query/providerId, or modify JSON body.
    ctx.headers['x-relay-by'] = 'devflow';
  },
  onUpstream(ctx) {
    // ctx.upstreamKey is available here; ctx.target can be replaced with a full URL.
    // if (ctx.json) ctx.setJson({ ...ctx.json, stream: ctx.json.stream });
  },
  // onCacheKey(ctx) {
  //   // return null to bypass cache, or { ttlMs: 60000 } to override TTL.
  //   return { ttlMs: 60000 };
  // },
  // onResponse(ctx) {
  //   // Non-streaming responses only: mutate ctx.status / ctx.headers / ctx.body.
  // },
  // onStreamResponse(ctx) {
  //   // Streaming responses: called before piping; mutate ctx.status / ctx.headers.
  // },
  // onStreamChunk(ctx) {
  //   // Streaming responses: called for every chunk; ctx.chunk is a Buffer (return/modify it).
  // },
};
`;

export function writeExamplePlugin(dir, content = EXAMPLE_PLUGIN) {
  fs.mkdirSync(dir, { recursive: true });
  let name = 'my-plugin.mjs';
  let i = 2;
  while (fs.existsSync(path.join(dir, name))) { name = `my-plugin-${i}.mjs`; i += 1; }
  fs.writeFileSync(path.join(dir, name), content);
  return name;
}
