import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { loginPage, listPage, formPage, runPage, apiDocPage, actionPage, jsFormPage, jsResultPage, isCodeWriterPlugin } from './pages.js';
import { listPlugins, readPlugin, readLogo } from './plugins.js';
import { createJsRunStore, resolveJsResultFile, runJsPlugin } from './js-runner.js';
import { cleanRunPayload } from './run-input.js';
import { staticContentType } from '../proxy/proxy-static.js';

const COOKIE = 'df_ai_auth';

function sendHtml(res, status, html) {
  res.writeHead(status, { 'Content-Type': 'text/html; charset=utf-8', 'Cache-Control': 'no-store' });
  res.end(html);
}
function sendJson(res, status, obj) {
  res.writeHead(status, { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store' });
  res.end(JSON.stringify(obj));
}
function sendJsResult(res, out) {
  const result = out && out.result ? out.result : { kind: 'json', json: null };
  if (result.kind === 'csv') {
    res.writeHead(200, { 'Content-Type': 'text/csv; charset=utf-8', 'Cache-Control': 'no-store' });
    res.end(String(result.csv || ''));
    return;
  }
  if (result.kind === 'markdown') {
    res.writeHead(200, { 'Content-Type': 'text/markdown; charset=utf-8', 'Cache-Control': 'no-store' });
    res.end(String(result.markdown || ''));
    return;
  }
  if (result.kind === 'file') {
    let abs;
    try { abs = resolveJsResultFile(out.dataDir, result.file); } catch (e) { return sendJson(res, 404, { error: e.code || 'not-found' }); }
    const data = fs.readFileSync(abs);
    const fn = String(result.file || 'file').split('/').pop();
    res.writeHead(200, { 'Content-Type': staticContentType(abs), 'Content-Length': String(data.length), 'Content-Disposition': `attachment; filename="${encodeURIComponent(fn)}"`, 'Cache-Control': 'no-store' });
    res.end(data);
    return;
  }
  sendJson(res, 200, result.json === undefined ? null : result.json);
}
function readBody(req, limit = 1024 * 1024) {
  return new Promise((resolve, reject) => {
    let total = 0; const chunks = [];
    req.on('data', (c) => { total += c.length; if (total > limit) { reject(new Error('too large')); req.destroy(); return; } chunks.push(c); });
    req.on('end', () => resolve(Buffer.concat(chunks).toString('utf8')));
    req.on('error', reject);
  });
}
function parseCookies(req) {
  const out = {};
  for (const part of String(req.headers.cookie || '').split(';')) {
    const i = part.indexOf('=');
    if (i < 0) continue;
    out[part.slice(0, i).trim()] = decodeURIComponent(part.slice(i + 1).trim());
  }
  return out;
}
function sign(secret, userId) {
  return crypto.createHmac('sha256', secret).update(userId).digest('hex');
}
function cookieFor(secret, userId, base) {
  return `${COOKIE}=${encodeURIComponent(`${userId}.${sign(secret, userId)}`)}; HttpOnly; SameSite=Lax; Path=${base || '/'}`;
}
function clearCookie(base) {
  return `${COOKIE}=; HttpOnly; SameSite=Lax; Path=${base || '/'}; Max-Age=0`;
}
function clientIp(req) {
  const xff = String(req.headers['x-forwarded-for'] || '').split(',')[0].trim();
  const ip = xff || (req.socket && req.socket.remoteAddress) || '';
  return String(ip).replace(/^::ffff:/, '');
}

export function createAiSiteServe({ getConfig, auth, runner, logger = console, webDist = '', siteDir = '', jsRuns: injectedRuns = null, apiBase = '', getPipelineInfo = () => null }) {
  const siteRoot = siteDir ? path.resolve(siteDir) : path.join(os.tmpdir(), 'df-ai-site');
  const jsRuns = injectedRuns || createJsRunStore({ dir: path.join(siteRoot, 'js-runs') });
  function rootsOf(cfg) {
    if (Array.isArray(cfg?.pluginRoots) && cfg.pluginRoots.length) return cfg.pluginRoots;
    return cfg?.pluginRoot ? [cfg.pluginRoot] : [];
  }
  function pipelineInfo() {
    try {
      const info = typeof getPipelineInfo === 'function' ? getPipelineInfo() : null;
      return info && typeof info === 'object' ? info : null;
    } catch { return null; }
  }
  function tokenFromHeader(req) {
    const h = req.headers || {};
    const authz = String(h.authorization || '');
    const m = authz.match(/^Bearer\s+(.+)$/i);
    if (m) return m[1].trim();
    const k = String(h['x-df-token'] || '').trim();
    return k;
  }
  function cookieSecret() {
    return auth.getSecret();
  }
  function authUser(req) {
    const cfg = getConfig();
    if (!cfg.requireAuth) return { id: '', employeeId: '', username: 'anonymous' };
    const headerToken = tokenFromHeader(req);
    if (headerToken) {
      let u = null;
      try { u = auth.verify(headerToken); } catch { u = null; }
      return u || null;
    }
    const raw = parseCookies(req)[COOKIE];
    if (!raw) return null;
    const dot = raw.lastIndexOf('.');
    if (dot <= 0) return null;
    const userId = raw.slice(0, dot);
    const sig = raw.slice(dot + 1);
    const expect = sign(cookieSecret(), userId);
    if (sig.length !== expect.length) return null;
    try {
      if (!crypto.timingSafeEqual(Buffer.from(sig), Buffer.from(expect))) return null;
    } catch { return null; }
    return auth.getActiveUser(userId);
  }

  async function handle(req, res, url, { base = '' } = {}) {
    const cfg = getConfig();
    const method = req.method || 'GET';
    const p = url.pathname;

    // 执行页是 Vue + Element Plus 构建产物（web/dist/ai-run.html）；静态资源在端口模式下由本服务直出。
    if (webDist && p.startsWith('/assets/')) {
      const assetsRoot = path.resolve(webDist, 'assets');
      const target = path.resolve(webDist, '.' + p);
      const insideAssets = target === assetsRoot || target.startsWith(assetsRoot + path.sep);
      let st = null;
      try { st = insideAssets ? fs.statSync(target) : null; } catch { st = null; }
      if (!st || !st.isFile()) { res.writeHead(404); res.end(); return; }
      res.writeHead(200, { 'Content-Type': staticContentType(target), 'Cache-Control': 'public, max-age=31536000, immutable' });
      res.end(fs.readFileSync(target));
      return;
    }

    if (p === '/__login' && method === 'POST') {
      let body = '';
      try { body = await readBody(req); } catch { return sendJson(res, 400, { error: 'bad-request' }); }
      const form = new URLSearchParams(body);
      const u = auth.verify(form.get('token') || '');
      if (!u) return sendHtml(res, 401, loginPage({ base, error: true }));
      res.writeHead(302, { 'Set-Cookie': cookieFor(cookieSecret(), u.id, base), Location: `${base}/` });
      res.end();
      return;
    }
    if (p === '/__logout') {
      res.writeHead(302, { 'Set-Cookie': clearCookie(base), Location: `${base}/` });
      res.end();
      return;
    }

    if (cfg.requireAuth) {
      const access = url.searchParams.get('access');
      if (access) {
        const u = auth.verify(access);
        if (u) {
          res.writeHead(302, { 'Set-Cookie': cookieFor(cookieSecret(), u.id, base), Location: `${base}/` });
          res.end();
          return;
        }
      }
    }

    const user = authUser(req);
    const isApiPath = p.startsWith('/__api/') || /^\/p\/[^/]+\/(api|run)$/.test(p) || /^\/__jsrun\/[^/]+/.test(p);
    if (!user) {
      if (isApiPath) return sendJson(res, 401, { error: 'unauthorized' });
      return sendHtml(res, 200, loginPage({ base }));
    }
    const roots = rootsOf(cfg);

    if (p === '/' && method === 'GET') {
      return sendHtml(res, 200, listPage({ base, plugins: listPlugins(roots), authenticated: cfg.requireAuth, pipeline: pipelineInfo() }));
    }

    const logoMatch = p.match(/^\/__assets\/logo\/([^/]+)$/);
    if (logoMatch && method === 'GET') {
      const logo = readLogo(roots, decodeURIComponent(logoMatch[1]));
      if (!logo) { res.writeHead(404); res.end(); return; }
      res.writeHead(200, { 'Content-Type': logo.contentType, 'Cache-Control': 'no-cache' });
      res.end(logo.data);
      return;
    }

    const pluginMetaMatch = p.match(/^\/__api\/plugin\/([^/]+)$/);
    if (pluginMetaMatch && method === 'GET') {
      let plugin;
      try { plugin = readPlugin(roots, decodeURIComponent(pluginMetaMatch[1])); } catch { return sendJson(res, 404, { error: 'not-found' }); }
      return sendJson(res, 200, {
        plugin: {
          name: plugin.name, type: plugin.type, title: plugin.title, description: plugin.description,
          fields: plugin.fields, ui: plugin.ui,
        },
        pipeline: isCodeWriterPlugin(plugin) ? pipelineInfo() : null,
      });
    }

    if (p === '/__api/exec' && method === 'POST') {
      let body = {};
      try { body = JSON.parse(await readBody(req, 10 * 1024 * 1024)); } catch { return sendJson(res, 400, { error: 'bad-json' }); }
      let plugin;
      try { plugin = readPlugin(roots, String(body.plugin || '')); } catch { return sendJson(res, 404, { error: 'not-found' }); }
      if (plugin.type !== 'js-action' && plugin.type !== 'js') return sendJson(res, 404, { error: 'not-found' });
      const rawValues = body.values && typeof body.values === 'object' ? body.values : {};
      const missing = (plugin.fields || []).filter((f) => f.required && !String(rawValues[f.key] ?? '').trim());
      if (missing.length) return sendJson(res, 400, { error: 'required', fields: missing.map((f) => f.key) });
      const allowed = new Set((plugin.fields || []).map((f) => f.key));
      const values = {};
      for (const k of Object.keys(rawValues)) {
        if (!allowed.size || allowed.has(k)) values[k] = String(rawValues[k] ?? '');
      }
      const startedAt = Date.now();
      const userLabel = user.username || user.employeeId || user.id || '';
      try {
        const out = await runJsPlugin({ plugin, payload: { body: values, query: {}, headers: req.headers || {} }, user, siteDir: siteRoot });
        if (user.employeeId) auth.recordUse?.(user.employeeId);
        const record = jsRuns.create({ plugin: plugin.name, pluginTitle: plugin.title, user: userLabel, userInfo: user, ui: plugin.ui, startedAt, finishedAt: Date.now(), result: out.result });
        const fileUrl = out.result.kind === 'file' ? `${base}/__jsrun/${encodeURIComponent(record.id)}/file` : '';
        return sendJson(res, 200, { ok: true, recordId: record.id, result: out.result, fileUrl });
      } catch (e) {
        logger?.warn?.('ai-site js exec failed', (e && e.message) || e);
        jsRuns.create({ plugin: plugin.name, pluginTitle: plugin.title, user: userLabel, userInfo: user, ui: plugin.ui, startedAt, finishedAt: Date.now(), error: String((e && e.message) || e) });
        return sendJson(res, 500, { error: (e && e.code) || 'handler-error', message: String((e && e.message) || e) });
      }
    }

    const formMatch = p.match(/^\/p\/([^/]+)$/);
    if (formMatch && method === 'GET') {
      let plugin;
      try { plugin = readPlugin(roots, decodeURIComponent(formMatch[1])); } catch { res.writeHead(404); res.end('Not Found'); return; }
      if (plugin.type === 'js') return sendHtml(res, 200, apiDocPage({ base, plugin }));
      if (plugin.type === 'js-action') {
        if ((plugin.fields || []).length) return sendHtml(res, 200, jsFormPage({ base, plugin }));
        return sendHtml(res, 200, actionPage({ base, plugin }));
      }
      return sendHtml(res, 200, formPage({ base, plugin, pipeline: isCodeWriterPlugin(plugin) ? pipelineInfo() : null }));
    }

    const jsApiMatch = p.match(/^\/p\/([^/]+)\/api$/);
    if (jsApiMatch && method === 'POST') {
      let plugin;
      try { plugin = readPlugin(roots, decodeURIComponent(jsApiMatch[1])); } catch { return sendJson(res, 404, { error: 'not-found' }); }
      if (plugin.type !== 'js') return sendJson(res, 404, { error: 'not-found' });
      let body = {};
      try {
        const raw = await readBody(req, 10 * 1024 * 1024);
        body = raw ? JSON.parse(raw) : {};
      } catch { return sendJson(res, 400, { error: 'bad-json' }); }
      const query = {};
      for (const [k, v] of url.searchParams.entries()) query[k] = v;
      try {
        const out = await runJsPlugin({ plugin, payload: { body, query, headers: req.headers || {} }, user, siteDir: siteRoot });
        if (user.employeeId) auth.recordUse?.(user.employeeId);
        return sendJsResult(res, out);
      } catch (e) {
        logger?.warn?.('ai-site js api failed', (e && e.message) || e);
        return sendJson(res, 500, { error: (e && e.code) || 'handler-error', message: String((e && e.message) || e) });
      }
    }

    const jsRunMatch = p.match(/^\/p\/([^/]+)\/run$/);
    if (jsRunMatch && method === 'POST') {
      let plugin;
      try { plugin = readPlugin(roots, decodeURIComponent(jsRunMatch[1])); } catch { res.writeHead(404); res.end('Not Found'); return; }
      if (plugin.type !== 'js-action') { res.writeHead(404); res.end('Not Found'); return; }
      let body = {};
      try {
        const raw = await readBody(req, 10 * 1024 * 1024);
        const ct = String(req.headers?.['content-type'] || '').toLowerCase();
        if (raw) {
          if (ct.includes('application/json')) body = JSON.parse(raw);
          else {
            const form = new URLSearchParams(raw);
            for (const [k, v] of form.entries()) body[k] = v;
          }
        }
      } catch { body = {}; }
      const missing = (plugin.fields || []).filter((f) => f.required && !String(body[f.key] ?? '').trim());
      if (missing.length) return sendJson(res, 400, { error: 'required', fields: missing.map((f) => f.key) });
      const allowed = new Set((plugin.fields || []).map((f) => f.key));
      const values = {};
      if (allowed.size) {
        for (const k of Object.keys(body)) if (allowed.has(k)) values[k] = String(body[k] ?? '');
      }
      const startedAt = Date.now();
      let record;
      try {
        const out = await runJsPlugin({ plugin, payload: { body: values, query: {}, headers: req.headers || {} }, user, siteDir: siteRoot });
        if (user.employeeId) auth.recordUse?.(user.employeeId);
        record = jsRuns.create({ plugin: plugin.name, pluginTitle: plugin.title, user: user.username || user.employeeId || '', userInfo: user, ui: plugin.ui, startedAt, finishedAt: Date.now(), result: out.result });
      } catch (e) {
        logger?.warn?.('ai-site js action failed', (e && e.message) || e);
        record = jsRuns.create({ plugin: plugin.name, pluginTitle: plugin.title, user: user.username || user.employeeId || '', userInfo: user, ui: plugin.ui, startedAt, finishedAt: Date.now(), error: String((e && e.message) || e) });
      }
      res.writeHead(303, { Location: `${base}/__jsrun/${encodeURIComponent(record.id)}` });
      res.end();
      return;
    }

    const jsResultMatch = p.match(/^\/__jsrun\/([^/]+)$/);
    if (jsResultMatch && method === 'GET') {
      const rec = jsRuns.get(decodeURIComponent(jsResultMatch[1]));
      if (!rec) { res.writeHead(404, { 'Content-Type': 'text/plain; charset=utf-8' }); res.end('Not Found'); return; }
      return sendHtml(res, 200, jsResultPage({ base, record: rec }));
    }

    const jsFileMatch = p.match(/^\/__jsrun\/([^/]+)\/file$/);
    if (jsFileMatch && method === 'GET') {
      const rec = jsRuns.get(decodeURIComponent(jsFileMatch[1]));
      if (!rec || !rec.result || rec.result.kind !== 'file') { res.writeHead(404, { 'Content-Type': 'text/plain; charset=utf-8' }); res.end('Not Found'); return; }
      let abs;
      try { abs = resolveJsResultFile(path.join(siteRoot, 'plugin-data', rec.plugin), rec.result.file); }
      catch { res.writeHead(404, { 'Content-Type': 'text/plain; charset=utf-8' }); res.end('Not Found'); return; }
      let data;
      try { data = fs.readFileSync(abs); } catch { res.writeHead(404, { 'Content-Type': 'text/plain; charset=utf-8' }); res.end('Not Found'); return; }
      const fn = String(rec.result.file || 'file').split('/').pop();
      res.writeHead(200, { 'Content-Type': staticContentType(abs), 'Content-Length': String(data.length), 'Content-Disposition': `attachment; filename="${encodeURIComponent(fn)}"`, 'Cache-Control': 'no-store' });
      res.end(data);
      return;
    }

    // 执行终端：独立页签展示实时输出，不再挤在表单页里。
    const runPageMatch = p.match(/^\/__run\/([^/]+)$/);
    if (runPageMatch && method === 'GET') {
      const runId = decodeURIComponent(runPageMatch[1]);
      if (!runner.getRun(runId)) { res.writeHead(404, { 'Content-Type': 'text/plain; charset=utf-8' }); res.end('Not Found'); return; }
      const built = webDist ? path.join(webDist, 'ai-run.html') : '';
      if (built && fs.existsSync(built)) return sendHtml(res, 200, fs.readFileSync(built, 'utf8'));
      return sendHtml(res, 200, runPage({ base, runId }));
    }

    if (p === '/__api/run' && method === 'POST') {
      let body = {};
      try { body = JSON.parse(await readBody(req, 64 * 1024 * 1024)); } catch { return sendJson(res, 400, { error: 'bad-json' }); }
      let plugin;
      try { plugin = readPlugin(roots, String(body.plugin || '')); } catch { return sendJson(res, 404, { error: 'not-found' }); }
      if (plugin.type !== 'workflow') return sendJson(res, 404, { error: 'not-found' });
      const payload = cleanRunPayload(plugin, body);
      if (payload.error) return sendJson(res, 400, { error: payload.error });
      if (payload.missing.length) return sendJson(res, 400, { error: 'required', fields: payload.missing.map((f) => f.key) });
      let run;
      try {
        run = runner.createRun({
          pluginName: plugin.name, pluginTitle: plugin.title, pluginDir: plugin.dir,
          workflowPath: path.join(plugin.dir, plugin.workflow),
          values: payload.values, files: payload.files,
          env: {
            ...(apiBase ? { DEVFLOW_API_BASE: apiBase } : {}),
            DEVFLOW_USER_EMPLOYEE_ID: String(user.employeeId || ''),
            DEVFLOW_USER_USERNAME: String(user.username || ''),
          },
          user: user.username || user.employeeId || user.id || 'anonymous', ip: clientIp(req),
        });
      } catch (e) {
        logger?.warn?.('ai-site run failed', (e && e.message) || e);
        return sendJson(res, 500, { error: 'run-failed' });
      }
      if (user.employeeId) auth.recordUse(user.employeeId);
      return sendJson(res, 200, { runId: run.id });
    }

    const streamMatch = p.match(/^\/__api\/stream\/([^/]+)$/);
    if (streamMatch && method === 'GET') {
      const runId = decodeURIComponent(streamMatch[1]);
      const run = runner.getRun(runId);
      if (!run) { res.writeHead(404); res.end(); return; }
      res.writeHead(200, { 'Content-Type': 'text/event-stream; charset=utf-8', 'Cache-Control': 'no-cache', Connection: 'keep-alive' });
      res.flushHeaders?.();
      const send = (type, data) => res.write(`event: ${type}\ndata: ${JSON.stringify(data)}\n\n`);
      const off = runner.subscribe(runId, (ev) => send(ev.type, ev.type === 'chunk' ? { data: ev.data } : ev));
      const keep = setInterval(() => { if (!res.writableEnded) res.write(': ping\n\n'); }, 15000);
      keep.unref?.();
      req.on('close', () => { clearInterval(keep); off(); if (!res.writableEnded) res.end(); });
      return;
    }

    const runInputMatch = p.match(/^\/__api\/runs\/([^/]+)\/input$/);
    if (runInputMatch && method === 'POST') {
      const runId = decodeURIComponent(runInputMatch[1]);
      let body = {};
      try { body = JSON.parse(await readBody(req)); } catch { return sendJson(res, 400, { error: 'bad-json' }); }
      const text = String(body.text ?? '');
      if (!text) return sendJson(res, 400, { error: 'empty' });
      return runner.write(runId, text)
        ? sendJson(res, 200, { ok: true })
        : sendJson(res, 409, { error: 'not-running' });
    }

    const runMetaMatch = p.match(/^\/__api\/runs\/([^/]+)$/);
    if (runMetaMatch && method === 'GET') {
      const runId = decodeURIComponent(runMetaMatch[1]);
      const run = runner.snapshot(runId);
      if (!run) return sendJson(res, 404, { error: 'not-found' });
      return sendJson(res, 200, run);
    }

    const filesMatch = p.match(/^\/__api\/runs\/([^/]+)\/files$/);
    if (filesMatch && method === 'GET') {
      const runId = decodeURIComponent(filesMatch[1]);
      if (!runner.getRun(runId)) return sendJson(res, 404, { error: 'not-found' });
      return sendJson(res, 200, { items: runner.listFiles(runId) });
    }

    const fileMatch = p.match(/^\/__api\/runs\/([^/]+)\/file$/);
    if (fileMatch && method === 'GET') {
      const runId = decodeURIComponent(fileMatch[1]);
      const filePath = url.searchParams.get('path') || '';
      let file;
      try { file = runner.readFile(runId, filePath); }
      catch (e) { return sendJson(res, e.code === 'bad-path' ? 400 : 404, { error: e.code || 'not-found' }); }
      const ext = String(filePath).slice(String(filePath).lastIndexOf('.')).toLowerCase();
      const inlineImg = ['.png', '.jpg', '.jpeg', '.gif', '.webp', '.svg', '.pdf'].includes(ext);
      const ct = inlineImg ? staticContentType(filePath) : 'text/plain; charset=utf-8';
      const headers = { 'Content-Type': ct, 'Cache-Control': 'no-cache', 'Content-Length': String(file.size) };
      if (url.searchParams.get('download') === '1' || !inlineImg) headers['Content-Disposition'] = `attachment; filename="${encodeURIComponent(String(filePath).split('/').pop())}"`;
      res.writeHead(200, headers);
      res.end(file.data);
      return;
    }

    const zipMatch = p.match(/^\/__api\/runs\/([^/]+)\/zip$/);
    if (zipMatch && method === 'GET') {
      const runId = decodeURIComponent(zipMatch[1]);
      if (!runner.getRun(runId)) return sendJson(res, 404, { error: 'not-found' });
      const zip = runner.zipOutput(runId);
      res.writeHead(200, { 'Content-Type': 'application/zip', 'Content-Disposition': `attachment; filename="output-${runId}.zip"`, 'Content-Length': String(zip.length) });
      res.end(zip);
      return;
    }

    res.writeHead(404, { 'Content-Type': 'text/plain; charset=utf-8' });
    res.end('Not Found');
  }

  return { handle };
}
