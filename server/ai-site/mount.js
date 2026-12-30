import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { listPlugins, readPlugin } from './plugins.js';
import { installAiPluginZipBuffer } from './plugin-upload.js';
import { createJsRunStore, jsPluginDataDir, resolveJsResultFile, runJsPlugin } from './js-runner.js';
import { cleanRunPayload } from './run-input.js';
import { staticContentType } from '../proxy/proxy-static.js';

function sendJson(res, status, obj) {
  res.writeHead(status, { 'Content-Type': 'application/json; charset=utf-8' });
  res.end(JSON.stringify(obj));
}
function sendErr(res, code) {
  const status = code === 'not-found' ? 404 : code === 'duplicate-employee' ? 409 : 400;
  sendJson(res, status, { error: code || 'bad-request' });
}
function readBody(req) {
  return new Promise((resolve, reject) => {
    const chunks = [];
    req.on('data', (c) => { chunks.push(c); });
    req.on('end', () => resolve(Buffer.concat(chunks.map((c) => Buffer.from(c))).toString('utf8')));
    req.on('error', reject);
  });
}
function readBuffer(req, limit = 20 * 1024 * 1024) {
  return new Promise((resolve, reject) => {
    const chunks = [];
    let total = 0;
    req.on('data', (c) => {
      total += c.length;
      if (total > limit) { reject(Object.assign(new Error('too-large'), { code: 'too-large' })); try { req.destroy(); } catch { /* ignore */ } return; }
      chunks.push(c);
    });
    req.on('end', () => resolve(Buffer.concat(chunks)));
    req.on('error', reject);
  });
}

export function createAiSiteMount({ configStore, apply, status, pluginsRoot, dataPluginRoot, runner, siteDir = '', jsRuns: injectedRuns = null, apiBase = '', lanHost = '', localEmployeeId = '' }) {
  const siteRoot = siteDir ? path.resolve(siteDir) : '';
  const jsRuns = injectedRuns || createJsRunStore({ dir: path.join(siteRoot || path.join(os.tmpdir(), 'df-ai-site'), 'js-runs') });
  // 局域网 IP 可能变化：支持传入函数，每次请求实时获取当前地址。
  const lanHostNow = () => {
    try { return typeof lanHost === 'function' ? String(lanHost() || '') : String(lanHost || ''); } catch { return ''; }
  };
  const localEmployeeIdNow = () => {
    try { return typeof localEmployeeId === 'function' ? String(localEmployeeId() || '') : String(localEmployeeId || ''); } catch { return ''; }
  };
  return async function mount(req, res, url) {
    const seg = url.pathname.replace(/^\/api\/ai-site\/?/, '').split('/').filter(Boolean);
    const head = seg[0] || '';
    const method = req.method;
    let body = {};
    try {
      if (method === 'POST' || method === 'PATCH') {
        const raw = await readBody(req);
        body = raw ? JSON.parse(raw) : {};
      }
    } catch { body = {}; }

    try {
      // 统一用户授权后，旧用户/吊销管理端点下线（统一走 /api/auth/*）
      if (head === 'users' || head === 'revoke') {
        return sendJson(res, 410, { error: 'gone' });
      }
      if (head === 'config' && !seg[1]) {
        if (method === 'GET') return sendJson(res, 200, { config: configStore.get(), status: status(), lanHost: lanHostNow() });
        if (method === 'POST') {
          const saved = configStore.save(body);
          await apply(saved);
          return sendJson(res, 200, { ok: true, config: saved, status: status(), lanHost: lanHostNow() });
        }
      }
      if (head === 'start' && method === 'POST') {
        const saved = configStore.save({ enabled: true });
        await apply(saved);
        return sendJson(res, 200, { ok: true, config: saved, status: status(), lanHost: lanHostNow() });
      }
      if (head === 'stop' && method === 'POST') {
        const saved = configStore.save({ enabled: false });
        await apply(saved);
        return sendJson(res, 200, { ok: true, config: saved, status: status(), lanHost: lanHostNow() });
      }
      if (head === 'plugins' && method === 'GET') {
        return sendJson(res, 200, { items: listPlugins(pluginsRoot()) });
      }
      if (head === 'plugins' && seg[1] === 'upload' && method === 'POST') {
        const dir = typeof dataPluginRoot === 'function' ? dataPluginRoot() : dataPluginRoot;
        if (!dir) return sendJson(res, 400, { error: 'no-data-plugins-dir' });
        let buf;
        try { buf = await readBuffer(req); } catch (e) {
          return sendJson(res, e && e.code === 'too-large' ? 413 : 400, { error: String((e && e.message) || e || 'bad-body') });
        }
        try {
          const r = await installAiPluginZipBuffer(buf, dir, { name: url.searchParams.get('name') || '' });
          return sendJson(res, 200, { ok: true, plugin: r.name, items: listPlugins(pluginsRoot()) });
        } catch (e) {
          return sendJson(res, 400, { error: (e && e.code) || String((e && e.message) || e || 'upload-failed') });
        }
      }
      if (head === 'records' && method === 'GET' && !seg[1]) {
        const items = jsRuns.list().map((rec) => ({
          ...rec,
          fileUrl: rec.result && rec.result.kind === 'file'
            ? `/api/ai-site/plugin-file?plugin=${encodeURIComponent(rec.plugin)}&path=${encodeURIComponent(rec.result.file || '')}`
            : '',
        }));
        return sendJson(res, 200, { items });
      }
      if (head === 'plugin-file' && method === 'GET') {
        const pluginName = String(url.searchParams.get('plugin') || '');
        const rel = String(url.searchParams.get('path') || '');
        if (!siteRoot || !pluginName || !rel) return sendJson(res, 404, { error: 'not-found' });
        let abs;
        try { abs = resolveJsResultFile(jsPluginDataDir(siteRoot, pluginName), rel); } catch { return sendJson(res, 404, { error: 'not-found' }); }
        let data;
        try { data = fs.readFileSync(abs); } catch { return sendJson(res, 404, { error: 'not-found' }); }
        const fn = path.basename(abs);
        res.writeHead(200, {
          'Content-Type': staticContentType(abs),
          'Content-Length': String(data.length),
          'Content-Disposition': `attachment; filename="${encodeURIComponent(fn)}"`,
          'Cache-Control': 'no-store',
        });
        return res.end(data);
      }
      if (head === 'run' && method === 'POST') {
        const plugin = readPlugin(pluginsRoot(), String(body.plugin || ''));
        if (plugin.type === 'js-action' || plugin.type === 'js') {
          const values = body.values && typeof body.values === 'object' ? body.values : {};
          const missing = plugin.fields.filter((f) => f.required && !String(values[f.key] ?? '').trim());
          if (missing.length) return sendJson(res, 400, { error: 'required', fields: missing.map((f) => f.key) });
          const clean = {};
          for (const f of plugin.fields) if (values[f.key] !== undefined) clean[f.key] = String(values[f.key] ?? '');
          const startedAt = Date.now();
          const localUser = { id: '', employeeId: localEmployeeIdNow(), username: 'local' };
          try {
            const out = await runJsPlugin({ plugin, payload: { body: clean, query: {}, headers: {} }, user: localUser, siteDir: siteRoot });
            const rec = jsRuns.create({ plugin: plugin.name, pluginTitle: plugin.title, user: 'local', userInfo: localUser, ui: plugin.ui, startedAt, finishedAt: Date.now(), result: out.result });
            const fileUrl = out.result.kind === 'file'
              ? `/api/ai-site/plugin-file?plugin=${encodeURIComponent(plugin.name)}&path=${encodeURIComponent(out.result.file || '')}`
              : '';
            return sendJson(res, 200, { ok: true, recordId: rec.id, result: out.result, fileUrl });
          } catch (e) {
            jsRuns.create({ plugin: plugin.name, pluginTitle: plugin.title, user: 'local', userInfo: localUser, ui: plugin.ui, startedAt, finishedAt: Date.now(), error: String((e && e.message) || e) });
            return sendJson(res, 500, { error: (e && e.code) || 'handler-error', message: String((e && e.message) || e) });
          }
        }
        const payload = cleanRunPayload(plugin, body);
        if (payload.error) return sendJson(res, 400, { error: payload.error });
        if (payload.missing.length) return sendJson(res, 400, { error: 'required', fields: payload.missing.map((f) => f.key) });
        const emp = localEmployeeIdNow();
        const run = runner.createRun({
          pluginName: plugin.name, pluginTitle: plugin.title, pluginDir: plugin.dir,
          workflowPath: path.join(plugin.dir, plugin.workflow),
          values: payload.values, files: payload.files,
          env: {
            ...(apiBase ? { DEVFLOW_API_BASE: apiBase } : {}),
            ...(emp ? { DEVFLOW_USER_EMPLOYEE_ID: emp } : {}),
          },
          user: 'local', ip: '',
        });
        return sendJson(res, 200, { ok: true, runId: run.id });
      }
      if (head === 'runs' && seg[1]) {
        const id = decodeURIComponent(seg[1]);
        const sub = seg[2] || '';
        if (method === 'GET' && !sub) {
          const run = runner.snapshot(id);
          if (!run) return sendJson(res, 404, { error: 'not-found' });
          return sendJson(res, 200, run);
        }
        if (method === 'GET' && sub === 'files') {
          if (!runner.getRun(id)) return sendJson(res, 404, { error: 'not-found' });
          return sendJson(res, 200, { items: runner.listFiles(id) });
        }
        if (method === 'GET' && sub === 'file') {
          const filePath = url.searchParams.get('path') || '';
          let file;
          try { file = runner.readFile(id, filePath); }
          catch (e) { return sendJson(res, e.code === 'bad-path' ? 400 : 404, { error: e.code || 'not-found' }); }
          const ext = String(filePath).slice(String(filePath).lastIndexOf('.')).toLowerCase();
          const inlineImg = ['.png', '.jpg', '.jpeg', '.gif', '.webp', '.svg', '.pdf'].includes(ext);
          const headers = { 'Content-Type': inlineImg ? staticContentType(filePath) : 'text/plain; charset=utf-8', 'Cache-Control': 'no-cache' };
          if (url.searchParams.get('download') === '1' || !inlineImg) headers['Content-Disposition'] = `attachment; filename="${encodeURIComponent(String(filePath).split('/').pop())}"`;
          res.writeHead(200, headers);
          return res.end(file.data);
        }
        if (method === 'GET' && sub === 'zip') {
          if (!runner.getRun(id)) return sendJson(res, 404, { error: 'not-found' });
          const zip = runner.zipOutput(id);
          res.writeHead(200, { 'Content-Type': 'application/zip', 'Content-Disposition': `attachment; filename="output-${id}.zip"` });
          return res.end(zip);
        }
        if (method === 'POST' && sub === 'input') {
          const text = String(body.text ?? '');
          if (!text) return sendJson(res, 400, { error: 'empty' });
          return runner.write(id, text)
            ? sendJson(res, 200, { ok: true })
            : sendJson(res, 409, { error: 'not-running' });
        }
      }
      return sendJson(res, 404, { error: 'not-found' });
    } catch (e) {
      return sendErr(res, (e && e.code) || 'bad-request');
    }
  };
}
