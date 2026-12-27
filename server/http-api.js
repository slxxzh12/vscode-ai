import fs from 'node:fs';
import path from 'node:path';
import { transformSync } from 'esbuild';
import { collectGitChanges, runGitRaw } from './git-log.js';
import { collectDocStats } from './doc-stats.js';
import { DOC_SLOTS } from './doc-update-store.js';
import { updateGitDirs } from './git-update.js';
import { initDocSamples, SAMPLE_SLOTS } from './doc-samples.js';
import { ensureDocsAgents, docsRepoRootOf } from './docs-agents.js';
import { detectDocDefaults, normalizeDocRoot } from './pipeline/doc-defaults.js';
import { collectCodeStats } from './code-count.js';
import { scanSecrets } from './secret-scan.js';
import { createCodeGroups } from './code-groups.js';
import { createCodePrefs } from './code-prefs.js';import { createComposerPrefs } from './composer-prefs.js';
import { createSessionProjects } from './session-projects.js';
import { createWindowState } from './window-state.js';
import { createStartupPrefs } from './startup-prefs.js';
import { collectSessionMemory } from './session-memory.js';
import { buildZip, safeZipName } from './collaboration/zip.js';
import { pickFolder, pickAnyFile } from './native-dialog.js';
import { revealInOs } from './reveal.js';
import { runScript, RUNNABLE_EXT } from './run-script.js';
import { runCurl } from './curl-run.js';
import { streamProject, replaceProject } from './project-search.js';
import { savePastedImage } from './paste-image.js';

export const requireAuthHttp = async () => true; // TODO(安全): 认证暂缓，接入反向代理 Token 后在此实现

// 方案统计：前端可显式传入文档目录 [{key, dir, kind}] 或 ["<dir>", ...]；
// 未传（非数组）时回落到代码流水线（doc-update）已勾选目录。
function normalizeDocStatCategories(raw) {
  if (!Array.isArray(raw)) return [];
  const out = [];
  const seen = new Set();
  let auto = 0;
  for (const it of raw) {
    let key = '';
    let dir = '';
    let kind = 'files';
    if (typeof it === 'string') {
      dir = it.trim();
    } else if (it && typeof it === 'object') {
      key = String(it.key || '').trim();
      dir = String(it.dir || '').trim();
      kind = it.kind === 'version' ? 'version' : 'files';
    } else {
      continue;
    }
    if (!dir) continue;
    if (!key) key = 'dir:' + (auto++);
    if (key.length > 64) key = key.slice(0, 64);
    const dedupe = key + '\u0000' + dir;
    if (seen.has(dedupe)) continue;
    seen.add(dedupe);
    out.push({ key, dir, kind });
  }
  return out;
}

// —— git 分支列表：本地分支在前，远端分支去掉 remote 前缀后去重补齐 ——
function parseBranchRefs(out) {
  return String(out || '').split(/\r?\n/).map((s) => s.trim()).filter(Boolean);
}
function shortRemoteRef(ref) {
  const i = ref.indexOf('/');
  return i >= 0 ? ref.slice(i + 1) : ref;
}
async function listLocalBranches(root) {
  return parseBranchRefs(await runGitRaw(['-C', root, 'branch', '--format=%(refname:short)'], { timeout: 10000 }));
}
async function listRemoteBranches(root) {
  try {
    const out = await runGitRaw(['-C', root, 'branch', '-r', '--format=%(refname:short)'], { timeout: 10000 });
    return parseBranchRefs(out).filter((r) => r && !r.endsWith('/HEAD'));
  } catch {
    return [];
  }
}

const RAW_MIME = {
  '.png': 'image/png', '.jpg': 'image/jpeg', '.jpeg': 'image/jpeg', '.gif': 'image/gif',
  '.svg': 'image/svg+xml', '.webp': 'image/webp', '.bmp': 'image/bmp', '.ico': 'image/x-icon',
  '.pdf': 'application/pdf',
};

// 读取任意绝对路径的文本文件（供对比面板“其他目录文件”用；路径来自服务端原生文件对话框）
function readAbsText(abs, maxBytes = 1024 * 1024) {
  const st = fs.statSync(abs);
  const size = st.size;
  const base = { name: path.basename(abs), path: abs, size, mtime: st.mtimeMs, abs };
  if (size > 0) {
    const probeLen = Math.min(size, 64 * 1024);
    const buf = Buffer.alloc(probeLen);
    const fd = fs.openSync(abs, 'r');
    try {
      fs.readSync(fd, buf, 0, probeLen, 0);
      if (buf.includes(0)) return { ...base, binary: true };
    } finally {
      fs.closeSync(fd);
    }
  }
  if (size > maxBytes) { const e = new Error('file too large'); e.code = 'too-large'; throw e; }
  return { ...base, binary: false, content: fs.readFileSync(abs, 'utf8') };
}

export function createHttpApi({ projects, saveProjects = null, logger = console, repoRoot = process.cwd(), codeGroups = createCodeGroups({}), codePrefs = createCodePrefs({}), scanCacheDir = '', docUpdateStore = null, composerPrefs = createComposerPrefs({}), sessionProjects = createSessionProjects({}), windowState = createWindowState({}), startupPrefs = createStartupPrefs({}), currentProjectStore = null, startupAvailable = () => false, sessionManager = null, sessionMemory = collectSessionMemory, sessionLedger = null, pickFolderFn = pickFolder, pickAnyFileFn = pickAnyFile, revealInOsFn = revealInOs, runScriptFn = runScript, runCurlFn = runCurl, postmanHistory = null, notepadStore = null, fileStores = null, uploadDir = '' }) {
  const sendJson = (res, status, obj) => {
    res.writeHead(status, { 'Content-Type': 'application/json; charset=utf-8' });
    res.end(JSON.stringify(obj));
  };
  const NDJSON_HEADERS = { 'Content-Type': 'application/x-ndjson; charset=utf-8', 'Cache-Control': 'no-store' };
  const startNdjson = (res) => { res.writeHead(200, NDJSON_HEADERS); };
  const writeNdjson = (res, ev) => { if (!res.writableEnded) res.write(JSON.stringify(ev) + '\n'); };
  // 把一次搜索以 NDJSON 流写出；客户端断开即停止消费生成器。
  const streamSearchTo = async (res, root, opts) => {
    startNdjson(res);
    let closed = false;
    res.on('close', () => { closed = true; });
    try {
      for await (const ev of streamProject(root, opts)) {
        if (closed || res.writableEnded) break;
        writeNdjson(res, ev);
      }
    } finally {
      if (!res.writableEnded) res.end();
    }
  };
  const readJsonBody = (req, limit = 4 * 1024 * 1024) =>
    new Promise((resolve, reject) => {
      const chunks = [];
      let total = 0;
      req.on('data', (c) => {
        total += c.length;
        if (total > limit) { const e = new Error('body too large'); e.code = 'too-large'; reject(e); req.destroy(); return; }
        chunks.push(c);
      });
      req.on('end', () => {
        if (!chunks.length) { resolve({}); return; }
        try { resolve(JSON.parse(Buffer.concat(chunks).toString('utf8'))); } catch (e) { reject(e); }
      });
      req.on('error', reject);
    });
  const treeStatusOf = (code) => (code === 'exists' ? 409 : code === 'not-found' ? 404 : code === 'too-large' ? 413 : code === 'bad-path' || code === 'bad-id' || code === 'empty' ? 400 : 500);
  // 通用左侧文件树路由：notepad / yaml / js / translate 各用一份独立目录，逻辑一致。
  // sub 形如 /tree、/file、/folder、/move（已去掉 /api/notepad 或 /api/files/<tool> 前缀）。
  const handleFiles = async (store, sub, url, req, res) => {
    try {
      if (sub === '/tree' && req.method === 'GET') {
        sendJson(res, 200, store?.list?.() ?? { items: [], folders: [] });
        return;
      }
      if (sub === '/search' && req.method === 'GET') {
        const q = (url.searchParams.get('q') || '').trim();
        if (!q) { sendJson(res, 400, { error: 'q required' }); return; }
        const caseSensitive = ['1', 'true'].includes(url.searchParams.get('case'));
        const searchName = !['0', 'false'].includes(url.searchParams.get('name'));
        const searchContent = !['0', 'false'].includes(url.searchParams.get('content'));
        const skipIgnores = !['1', 'true'].includes(url.searchParams.get('all'));
        await streamSearchTo(res, store?.dir, { query: q, caseSensitive, searchName, searchContent, skipIgnores });
        return;
      }
      if (sub === '/file' && req.method === 'GET') {
        sendJson(res, 200, store.read(url.searchParams.get('id') || ''));
        return;
      }
      if (sub === '/file' && req.method === 'PUT') {
        const body = await readJsonBody(req);
        sendJson(res, 200, { ok: true, ...store.write(String(body.id ?? ''), body.content) });
        return;
      }
      if (sub === '/file' && req.method === 'POST') {
        const body = await readJsonBody(req);
        sendJson(res, 200, { ok: true, ...store.createFile(String(body.folder ?? ''), String(body.name ?? '')) });
        return;
      }
      if (sub === '/file' && req.method === 'PATCH') {
        const body = await readJsonBody(req);
        sendJson(res, 200, { ok: true, id: store.renameItem(String(body.id ?? ''), String(body.name ?? '')) });
        return;
      }
      if (sub === '/file' && req.method === 'DELETE') {
        const ok = store.removeItem(url.searchParams.get('id') || '');
        sendJson(res, ok ? 200 : 404, ok ? { ok: true } : { error: 'not-found' });
        return;
      }
      if (sub === '/folder' && req.method === 'POST') {
        const body = await readJsonBody(req);
        sendJson(res, 200, { ok: true, path: store.createFolder(String(body.path ?? '')) });
        return;
      }
      if (sub === '/folder' && req.method === 'PATCH') {
        const body = await readJsonBody(req);
        sendJson(res, 200, { ok: true, path: store.renameFolder(String(body.path ?? ''), String(body.name ?? '')) });
        return;
      }
      if (sub === '/folder' && req.method === 'DELETE') {
        const ok = store.removeFolder(url.searchParams.get('path') || '');
        sendJson(res, ok ? 200 : 404, ok ? { ok: true } : { error: 'not-found' });
        return;
      }
      if (sub === '/move' && req.method === 'POST') {
        const body = await readJsonBody(req);
        const ok = store.moveItem(String(body.id ?? ''), String(body.folder ?? ''));
        sendJson(res, ok ? 200 : 404, ok ? { ok: true } : { error: 'not-found' });
        return;
      }
      sendJson(res, 404, { error: 'not-found' });
    } catch (e) { sendJson(res, treeStatusOf(e?.code), { error: e?.code || 'failed' }); }
  };
  return async (req, res) => {
    if (!(await requireAuthHttp(req, res))) { sendJson(res, 401, { error: 'unauthorized' }); return; }
    const url = new URL(req.url, 'http://localhost');
    try {
      if (url.pathname === '/api/projects' && req.method === 'GET') {
        sendJson(res, 200, { projects: projects.listProjects() });
        return;
      }
      if (url.pathname === '/api/projects/current') {
        if (req.method === 'GET') {
          sendJson(res, 200, { projectId: currentProjectStore?.read?.() || '' });
          return;
        }
        if (req.method === 'POST') {
          let body;
          try { body = await readJsonBody(req); } catch { sendJson(res, 400, { error: 'bad body' }); return; }
          const id = currentProjectStore?.write?.(String(body.projectId || '')) || '';
          sendJson(res, 200, { ok: true, projectId: id });
          return;
        }
      }
      if (url.pathname === '/api/open-file' && req.method === 'POST') {
        const body = await readJsonBody(req);
        const r = projects.resolveAbsolute(String(body.path || ''));
        // 临时项目也要落盘：重启后工作目录与已打开的文件页签才能恢复
        if (r.project?.temp) { try { saveProjects?.(); } catch { /* ignore */ } }
        sendJson(res, 200, { ok: true, project: r.project, rel: r.rel });
        return;
      }
      if (url.pathname === '/api/projects/pick' && req.method === 'POST') {
        logger?.info?.('pick-folder: dialog opened');
        const r = await pickFolderFn();
        logger?.info?.('pick-folder:', r.error || (r.path ? 'ok' : 'cancelled'));
        if (r.error) return sendJson(res, 200, { error: r.error, message: r.message || null });
        if (r.cancelled || !r.path) return sendJson(res, 200, { cancelled: true });
        return sendJson(res, 200, { path: r.path });
      }
      if (url.pathname.startsWith('/api/projects/') && req.method === 'DELETE') {
        const id = decodeURIComponent(url.pathname.slice('/api/projects/'.length));
        if (!id || !projects.removeProject(id)) return sendJson(res, 404, { error: 'not-found' });
        try { saveProjects?.(); } catch { /* ignore */ }
        try { sessionLedger?.reload?.(); } catch { /* ignore */ }
        sendJson(res, 200, { ok: true });
        return;
      }
      if (url.pathname === '/api/projects' && req.method === 'POST') {
        let body;
        try { body = await readJsonBody(req); } catch { sendJson(res, 400, { error: 'bad body' }); return; }
        const raw = typeof body.path === 'string' ? body.path.trim() : '';
        if (!raw) { sendJson(res, 400, { error: 'path required' }); return; }
        const abs = path.resolve(raw);
        let st;
        try { st = fs.statSync(abs); } catch { sendJson(res, 404, { error: 'path not found' }); return; }
        if (!st.isDirectory()) { sendJson(res, 400, { error: 'not a directory' }); return; }
        const list = projects.rawProjects();
        const norm = abs.replace(/[\\/]+$/, '').toLowerCase();
        if (list.some((p) => path.resolve(p.root).replace(/[\\/]+$/, '').toLowerCase() === norm)) {
          sendJson(res, 409, { error: 'already added' });
          return;
        }
        const base = path.basename(abs) || abs;
        const slug = base.toLowerCase().replace(/[^a-z0-9_-]+/g, '-').replace(/^-+|-+$/g, '') || 'project';
        const ids = new Set(list.map((p) => p.id));
        let id = slug, i = 2;
        while (ids.has(id)) id = `${slug}-${i++}`;
        const name = (typeof body.name === 'string' && body.name.trim()) || base;
        const proj = projects.addProject({ id, name, root: abs });
        try { saveProjects?.(); } catch { /* ignore */ }
        try { sessionLedger?.reload?.(); } catch { /* ignore */ }
        sendJson(res, 200, { project: { id: proj.id, name: proj.name, root: proj.root } });
        return;
      }
      if (url.pathname === '/api/tree' && req.method === 'GET') {
        const project = url.searchParams.get('project');
        const rel = url.searchParams.get('path') || '';
        const items = projects.tree(project, rel);
        sendJson(res, 200, { items });
        return;
      }
      if (url.pathname === '/api/search' && req.method === 'GET') {
        const project = url.searchParams.get('project');
        const q = (url.searchParams.get('q') || '').trim();
        if (!q) { sendJson(res, 400, { error: 'q required' }); return; }
        const caseSensitive = ['1', 'true'].includes(url.searchParams.get('case'));
        const searchName = !['0', 'false'].includes(url.searchParams.get('name'));
        const searchContent = !['0', 'false'].includes(url.searchParams.get('content'));
        const skipIgnores = !['1', 'true'].includes(url.searchParams.get('all'));
        const root = projects.rootOf(project);
        await streamSearchTo(res, root, { query: q, caseSensitive, searchName, searchContent, skipIgnores });
        return;
      }
      if (url.pathname === '/api/search/replace' && req.method === 'POST') {
        const body = await readJsonBody(req);
        const project = String(body.project || '');
        const q = String(body.q || '').trim();
        if (!q) { sendJson(res, 400, { error: 'q required' }); return; }
        const caseSensitive = body.case === true || body.case === 1 || body.case === '1';
        const skipIgnores = body.all !== true;
        const replacement = typeof body.replace === 'string' ? body.replace : '';
        const root = projects.rootOf(project);
        const r = await replaceProject(root, { query: q, caseSensitive, skipIgnores }, replacement);
        sendJson(res, 200, { ok: true, ...r });
        return;
      }
      if (url.pathname === '/api/run-script' && req.method === 'POST') {
        const project = url.searchParams.get('project');
        const rel = url.searchParams.get('path') || '';
        const { abs } = projects.revealTarget(project, rel);
        const ext = path.extname(abs).toLowerCase().replace('.', '');
        if (!RUNNABLE_EXT.has(ext)) return sendJson(res, 400, { error: 'unsupported script type' });
        if (!runScriptFn(abs, ext)) return sendJson(res, 501, { error: 'platform not supported' });
        sendJson(res, 200, { ok: true, platform: process.platform });
        return;
      }
      if (url.pathname === '/api/explorer/reveal' && req.method === 'POST') {
        const project = url.searchParams.get('project');
        const rel = url.searchParams.get('path') || '';
        const { abs, isDir } = projects.revealTarget(project, rel);
        if (!fs.existsSync(abs)) return sendJson(res, 404, { error: 'file not found' });
        if (!revealInOsFn(abs, isDir)) return sendJson(res, 501, { error: 'platform not supported' });
        sendJson(res, 200, { ok: true, platform: process.platform });
        return;
      }
      if (url.pathname === '/api/explorer/reveal-cwd' && req.method === 'POST') {
        let body = {};
        try { body = await readJsonBody(req); } catch { body = {}; }
        const sid = typeof body.sessionId === 'string' ? body.sessionId : '';
        const pid = typeof body.projectId === 'string' ? body.projectId : '';
        let abs = '';
        if (sid) {
          const live = sessionManager && typeof sessionManager.get === 'function' ? sessionManager.get(sid) : null;
          if (live && typeof live.cwd === 'string' && live.cwd) abs = live.cwd;
          if (!abs && sessionLedger && typeof sessionLedger.read === 'function') {
            const hit = (sessionLedger.read().sessions || []).find((s) => s && s.id === sid);
            if (hit && typeof hit.cwd === 'string' && hit.cwd) abs = hit.cwd;
          }
        }
        if (!abs && pid) {
          try { abs = projects.revealTarget(pid, '').abs; } catch { abs = ''; }
        }
        if (!abs) return sendJson(res, 404, { error: 'not-found' });
        let isDir = false;
        try { isDir = fs.statSync(abs).isDirectory(); } catch { return sendJson(res, 404, { error: 'not-found' }); }
        if (!isDir) abs = path.dirname(abs);
        if (!revealInOsFn(abs, true)) return sendJson(res, 501, { error: 'platform not supported' });
        sendJson(res, 200, { ok: true, platform: process.platform });
        return;
      }
      if (url.pathname === '/api/file' && req.method === 'GET') {
        const project = url.searchParams.get('project');
        const rel = url.searchParams.get('path') || '';
        const f = projects.readText(project, rel);
        sendJson(res, 200, f);
        return;
      }
      if (url.pathname === '/api/file' && req.method === 'POST') {
        const project = url.searchParams.get('project');
        const rel = url.searchParams.get('path') || '';
        const body = await readJsonBody(req);
        if (body.create) {
          const f = body.dir
            ? projects.createDir(project, rel)
            : projects.createFile(project, rel, typeof body.content === 'string' ? body.content : '');
          sendJson(res, 200, f);
          return;
        }
        if (typeof body.content !== 'string') return sendJson(res, 400, { error: 'content required' });
        const f = projects.writeText(project, rel, body.content);
        sendJson(res, 200, f);
        return;
      }
      if (url.pathname === '/api/file' && req.method === 'PATCH') {
        const project = url.searchParams.get('project');
        const rel = url.searchParams.get('path') || '';
        const body = await readJsonBody(req);
        const name = String(body.name ?? '').trim();
        if (!name) return sendJson(res, 400, { error: 'name required' });
        sendJson(res, 200, { ok: true, ...projects.rename(project, rel, name) });
        return;
      }
      if (url.pathname === '/api/file' && req.method === 'DELETE') {
        const project = url.searchParams.get('project');
        const rel = url.searchParams.get('path') || '';
        sendJson(res, 200, { ok: true, ...projects.remove(project, rel) });
        return;
      }
      if (url.pathname === '/api/file/pick' && req.method === 'POST') {
        const r = await pickAnyFileFn();
        if (r.error) return sendJson(res, 200, { error: r.error, message: r.message || null });
        if (r.cancelled || !r.path) return sendJson(res, 200, { cancelled: true });
        sendJson(res, 200, readAbsText(r.path));
        return;
      }
      // 只返回所选文件路径（不读内容），供终端输入框插入「文本/图片路径」用
      if (url.pathname === '/api/file/pick-path' && req.method === 'POST') {
        const r = await pickAnyFileFn();
        if (r.error) return sendJson(res, 200, { error: r.error, message: r.message || null });
        if (r.cancelled || !r.path) return sendJson(res, 200, { cancelled: true });
        sendJson(res, 200, { path: r.path });
        return;
      }
      // 粘贴图片：把剪贴板图片落地为临时文件并返回路径，供终端输入框插入。
      if (url.pathname === '/api/file/paste-image' && req.method === 'POST') {
        if (!uploadDir) return sendJson(res, 500, { error: 'no-upload-dir' });
        let body;
        try { body = await readJsonBody(req, 25 * 1024 * 1024); } catch { return sendJson(res, 400, { error: 'bad body' }); }
        const saved = savePastedImage({ dataUrl: body.dataUrl, dir: uploadDir });
        sendJson(res, 200, saved);
        return;
      }
      if (url.pathname === '/api/file/meta' && req.method === 'GET') {
        const project = url.searchParams.get('project');
        const rel = url.searchParams.get('path') || '';
        sendJson(res, 200, projects.meta(project, rel));
        return;
      }
      if (url.pathname === '/api/file/hash' && req.method === 'GET') {
        const project = url.searchParams.get('project');
        const rel = url.searchParams.get('path') || '';
        sendJson(res, 200, await projects.hash(project, rel));
        return;
      }
      if (url.pathname === '/api/format' && req.method === 'POST') {
        const body = await readJsonBody(req);
        const name = String(body.name || '');
        const content = String(body.content ?? '');
        const ext = path.extname(name).toLowerCase().slice(1);
        let out;
        if (ext === 'json') {
          try { out = JSON.stringify(JSON.parse(content)); } catch (e) { return sendJson(res, 400, { error: 'invalid json', message: String(e?.message || e) }); }
        } else if (['js', 'mjs', 'cjs', 'jsx'].includes(ext)) {
          try {
            const r = transformSync(content, { minify: true, loader: ext === 'jsx' ? 'jsx' : 'js' });
            out = r.code.replace(/\n/g, '');   // 压成一�?
          } catch (e) { return sendJson(res, 400, { error: 'invalid javascript', message: String(e?.message || e) }); }
        } else {
          return sendJson(res, 400, { error: 'unsupported type' });
        }
        sendJson(res, 200, { content: out, size: Buffer.byteLength(out, 'utf8') });
        return;
      }
      if (url.pathname === '/api/curl' && req.method === 'POST') {
        const body = await readJsonBody(req);
        const command = String(body.command ?? '');
        if (!command.trim()) return sendJson(res, 400, { error: 'empty' });
        try {
          const result = await runCurlFn(command);
          try { postmanHistory?.record?.(command, result, { folder: String(body.folder ?? '') }); } catch (e) { logger?.warn?.('postman history write failed:', e?.message || e); }
          sendJson(res, 200, result);
        } catch (e) {
          sendJson(res, 400, { error: e?.code || 'bad-command', message: String(e?.message || e) });
        }
        return;
      }
      if (url.pathname === '/api/postman/history' && req.method === 'GET') {
        sendJson(res, 200, { items: postmanHistory?.list?.() ?? [], folders: postmanHistory?.listFolders?.() ?? [] });
        return;
      }
      if (url.pathname === '/api/postman/history' && req.method === 'DELETE') {
        const ok = postmanHistory?.remove?.(url.searchParams.get('id') || '') ?? false;
        sendJson(res, ok ? 200 : 404, ok ? { ok: true } : { error: 'not-found' });
        return;
      }
      if (url.pathname === '/api/postman/folder' && req.method === 'POST') {
        const body = await readJsonBody(req);
        try {
          const folder = postmanHistory?.createFolder?.(String(body.path ?? '')) ?? '';
          sendJson(res, 200, { ok: true, folder });
        } catch (e) {
          sendJson(res, 400, { error: e?.code || 'bad-path' });
        }
        return;
      }
      if (url.pathname === '/api/postman/folder' && req.method === 'PATCH') {
        const body = await readJsonBody(req);
        try {
          const folder = postmanHistory?.renameFolder?.(String(body.path ?? ''), String(body.name ?? '')) ?? '';
          sendJson(res, 200, { ok: true, path: folder });
        } catch (e) {
          sendJson(res, 400, { error: e?.code || 'bad-path' });
        }
        return;
      }
      if (url.pathname === '/api/postman/folder' && req.method === 'DELETE') {
        const ok = postmanHistory?.removeFolder?.(url.searchParams.get('path') || '') ?? false;
        sendJson(res, ok ? 200 : 404, ok ? { ok: true } : { error: 'not-found' });
        return;
      }
      if (url.pathname === '/api/postman/history' && req.method === 'PATCH') {
        const body = await readJsonBody(req);
        const ok = postmanHistory?.setRecordTitle?.(String(body.id ?? ''), String(body.title ?? '')) ?? false;
        sendJson(res, ok ? 200 : 404, ok ? { ok: true } : { error: 'not-found' });
        return;
      }
      if (url.pathname === '/api/postman/move' && req.method === 'POST') {
        const body = await readJsonBody(req);
        const ok = postmanHistory?.move?.(String(body.id ?? ''), String(body.folder ?? '')) ?? false;
        sendJson(res, ok ? 200 : 404, ok ? { ok: true } : { error: 'not-found' });
        return;
      }
      if (url.pathname.startsWith('/api/notepad/')) {
        await handleFiles(notepadStore, url.pathname.slice('/api/notepad'.length), url, req, res);
        return;
      }
      const filesMatch = url.pathname.match(/^\/api\/files\/([a-z]+)(\/.*)$/);
      if (filesMatch) {
        const store = fileStores?.[filesMatch[1]];
        if (!store) { sendJson(res, 404, { error: 'unknown-tool' }); return; }
        await handleFiles(store, filesMatch[2], url, req, res);
        return;
      }
      if (url.pathname === '/api/raw' && req.method === 'GET') {
        const project = url.searchParams.get('project');
        const rel = url.searchParams.get('path') || '';
        const { file, size, name } = projects.rawFile(project, rel);
        const ext = path.extname(name).toLowerCase();
        res.writeHead(200, {
          'Content-Type': RAW_MIME[ext] || 'application/octet-stream',
          'Content-Length': size,
          'Cache-Control': 'no-store',
        });
        fs.createReadStream(file).pipe(res);
        return;
      }
      if (url.pathname === '/api/git/branches' && req.method === 'GET') {
        const project = String(url.searchParams.get('project') || '');
        let root = '';
        try { root = projects.rootOf(project); } catch { return sendJson(res, 404, { error: 'not-found' }); }
        if (!root) return sendJson(res, 404, { error: 'not-found' });
        try {
          const inside = (await runGitRaw(['-C', root, 'rev-parse', '--is-inside-work-tree'], { timeout: 10000 })).trim();
          if (inside !== 'true') return sendJson(res, 200, { current: '', branches: [] });
          let current = (await runGitRaw(['-C', root, 'rev-parse', '--abbrev-ref', 'HEAD'], { timeout: 10000 })).trim();
          if (current === 'HEAD') current = '';
          const locals = await listLocalBranches(root);
          const remotes = (await listRemoteBranches(root)).map(shortRemoteRef);
          const seen = new Set(locals);
          const branches = [...locals];
          for (const b of remotes) {
            if (!b || seen.has(b)) continue;
            seen.add(b);
            branches.push(b);
          }
          return sendJson(res, 200, { current, branches });
        } catch (e) {
          return sendJson(res, 200, { current: '', branches: [], error: (e && e.code) || 'git-failed' });
        }
      }
      if (url.pathname === '/api/git/checkout' && req.method === 'POST') {
        const body = await readJsonBody(req);
        const project = String(body.project || '');
        const branch = String(body.branch || '').trim();
        if (!branch || branch.startsWith('-')) return sendJson(res, 400, { error: 'bad-branch' });
        let root = '';
        try { root = projects.rootOf(project); } catch { return sendJson(res, 404, { error: 'not-found' }); }
        if (!root) return sendJson(res, 404, { error: 'not-found' });
        try {
          const locals = await listLocalBranches(root);
          if (locals.includes(branch)) {
            await runGitRaw(['-C', root, 'checkout', branch], { timeout: 30000 });
            return sendJson(res, 200, { ok: true, branch });
          }
          // 本地没有：允许从远端分支创建同名本地分支（同名远端多个时优先 origin）
          const remotes = await listRemoteBranches(root);
          const matches = remotes.filter((r) => shortRemoteRef(r) === branch);
          if (!matches.length) return sendJson(res, 400, { error: 'unknown-branch' });
          const target = matches.find((r) => r.startsWith('origin/')) || matches[0];
          await runGitRaw(['-C', root, 'checkout', '-b', branch, target], { timeout: 30000 });
          try { await runGitRaw(['-C', root, 'branch', `--set-upstream-to=${target}`, branch], { timeout: 10000 }); } catch { /* 无 remote 配置时忽略 */ }
          return sendJson(res, 200, { ok: true, branch, tracking: target });
        } catch (e) {
          return sendJson(res, 200, { ok: false, error: (e && e.code) || 'checkout-failed', message: String((e && e.message) || '') });
        }
      }
      if (url.pathname === '/api/git/branch' && req.method === 'GET') {
        const project = String(url.searchParams.get('project') || '');
        let root = '';
        try { root = projects.rootOf(project); } catch { return sendJson(res, 404, { error: 'not-found' }); }
        if (!root) return sendJson(res, 404, { error: 'not-found' });
        try {
          const inside = (await runGitRaw(['-C', root, 'rev-parse', '--is-inside-work-tree'], { timeout: 10000 })).trim();
          if (inside !== 'true') return sendJson(res, 200, { branch: '' });
          let branch = (await runGitRaw(['-C', root, 'rev-parse', '--abbrev-ref', 'HEAD'], { timeout: 10000 })).trim();
          if (branch === 'HEAD') branch = '';
          return sendJson(res, 200, { branch });
        } catch (e) {
          return sendJson(res, 200, { branch: '', error: (e && e.code) || 'git-failed' });
        }
      }
      if (url.pathname === '/api/git/changes' && req.method === 'POST') {
        const body = await readJsonBody(req);
        sendJson(res, 200, await collectGitChanges({ repo: body.repo, since: body.since, until: body.until, filter: body.filter }));
        return;
      }
      if (url.pathname === '/api/git/update' && req.method === 'POST') {
        const body = await readJsonBody(req);
        sendJson(res, 200, await updateGitDirs(body.dirs));
        return;
      }
      if (url.pathname === '/api/code/groups' && req.method === 'GET') {
        sendJson(res, 200, codeGroups.read());
        return;
      }
      if (url.pathname === '/api/code/groups' && req.method === 'POST') {
        const body = await readJsonBody(req);
        sendJson(res, 200, codeGroups.write(body));
        return;
      }
      if (url.pathname === '/api/code/prefs' && req.method === 'GET') {
        sendJson(res, 200, codePrefs.read());
        return;
      }
      if (url.pathname === '/api/code/prefs' && req.method === 'POST') {
        const body = await readJsonBody(req);
        sendJson(res, 200, codePrefs.write(body));
        return;
      }
      if (url.pathname === '/api/doc-update' && req.method === 'GET') {
        sendJson(res, 200, docUpdateStore ? docUpdateStore.read() : {});
        return;
      }
      if (url.pathname === '/api/doc-update' && req.method === 'POST') {
        const body = await readJsonBody(req);
        sendJson(res, 200, docUpdateStore ? docUpdateStore.write(body) : {});
        return;
      }
      if (url.pathname === '/api/doc-update/init-samples' && req.method === 'POST') {
        let state = docUpdateStore ? docUpdateStore.read() : null;
        let createdDirs = 0;
        if (state && docUpdateStore) {
          const rawRoot = String(state.base?.path || state.code?.path || state.solution?.path || docsRepoRootOf(state) || '').trim();
          const root = normalizeDocRoot(rawRoot);
          if (root) {
            const d = detectDocDefaults(root, { create: true });
            if (!d.error) {
              createdDirs = Array.isArray(d.created) ? d.created.length : 0;
              let changed = false;
              if (state.base && typeof state.base === 'object' && state.base.path !== d.root) {
                state.base.path = d.root;
                changed = true;
              }
              const rootNorm = path.resolve(d.root);
              for (const slot of SAMPLE_SLOTS) {
                if (!state[slot] || typeof state[slot] !== 'object') state[slot] = { path: '', selected: false };
                const cur = String(state[slot].path || '').trim();
                // 槽位目录被误设成文档仓/代码仓根目录时，样例会散落到根目录；按默认子目录纠正。
                const atRoot = !!cur && path.resolve(cur) === rootNorm;
                if (!cur || atRoot) {
                  state[slot].path = d.paths[slot];
                  state[slot].selected = true;
                  changed = true;
                }
              }
              if (changed) state = docUpdateStore.write(state);
            }
          }
        }
        const out = initDocSamples(state, { includeUnselected: true });
        out.createdDirs = createdDirs;
        out.agents = ensureDocsAgents(docsRepoRootOf(state || {}));
        sendJson(res, 200, out);
        return;
      }
      if (url.pathname === '/api/doc-stats' && req.method === 'POST') {
        const body = await readJsonBody(req);
        let categories;
        if (Array.isArray(body.categories)) {
          categories = normalizeDocStatCategories(body.categories);
        } else {
          categories = [];
          const state = docUpdateStore ? docUpdateStore.read() : {};
          for (const slot of DOC_SLOTS) {
            if (slot === 'code') continue;
            const dir = String(state?.[slot]?.path || '').trim();
            if (!state?.[slot]?.selected || !dir) continue;
            categories.push({ key: slot, dir, kind: slot === 'solution' ? 'version' : 'files' });
          }
        }
        sendJson(res, 200, await collectDocStats({ since: body.since, until: body.until, categories }));
        return;
      }
      if (url.pathname === '/api/composer/prefs' && req.method === 'GET') {
        sendJson(res, 200, composerPrefs.read());
        return;
      }
      if (url.pathname === '/api/composer/prefs' && req.method === 'POST') {
        const body = await readJsonBody(req);
        sendJson(res, 200, composerPrefs.write(body));
        return;
      }
      if (url.pathname === '/api/startup/prefs' && req.method === 'GET') {
        sendJson(res, 200, { available: !!startupAvailable(), ...startupPrefs.read() });
        return;
      }
      if (url.pathname === '/api/startup/prefs' && req.method === 'POST') {
        const body = await readJsonBody(req);
        sendJson(res, 200, { available: !!startupAvailable(), ...startupPrefs.write(body) });
        return;
      }
      if (url.pathname === '/api/sessions' && req.method === 'GET') {
        const existsCache = new Map();
        const dirExists = (p) => {
          if (existsCache.has(p)) return existsCache.get(p);
          let ok = false;
          try { ok = fs.statSync(p).isDirectory(); } catch { ok = false; }
          existsCache.set(p, ok);
          return ok;
        };
        const sessions = (sessionLedger ? sessionLedger.read().sessions : []).map((s) => {
          const cwd = typeof s.cwd === 'string' ? s.cwd : '';
          return cwd ? { ...s, cwdExists: dirExists(cwd) } : s;
        });
        sendJson(res, 200, { sessions });
        return;
      }
      if (url.pathname === '/api/sessions/memory' && req.method === 'GET') {
        let memory = {};
        try { memory = await sessionMemory(sessionManager); } catch { memory = {}; }
        sendJson(res, 200, { memory });
        return;
      }
      if (url.pathname === '/api/session-projects' && req.method === 'GET') {
        sendJson(res, 200, sessionProjects.read());
        return;
      }
      if (url.pathname === '/api/window-state' && req.method === 'GET') {
        sendJson(res, 200, windowState.read());
        return;
      }
      if (url.pathname === '/api/window-state' && req.method === 'POST') {
        const body = await readJsonBody(req);
        sendJson(res, 200, windowState.write(body));
        return;
      }
      if (url.pathname === '/api/code/stats' && req.method === 'POST') {
        const body = await readJsonBody(req);
        sendJson(res, 200, await collectCodeStats({ dir: body.dir, filter: body.filter }));
        return;
      }
      if (url.pathname === '/api/code/secret-scan' && req.method === 'POST') {
        const body = await readJsonBody(req);
        sendJson(res, 200, await scanSecrets({ dir: body.dir, excludeDirs: body.excludeDirs, keywords: body.keywords, categories: body.categories, cacheDir: scanCacheDir }));
        return;
      }
      if (url.pathname === '/api/export/zip' && req.method === 'POST') {
        const body = await readJsonBody(req, 16 * 1024 * 1024);
        const files = Array.isArray(body.files) ? body.files : [];
        if (!files.length) return sendJson(res, 400, { error: 'bad-zip', message: 'no files' });
        if (files.length > 100) return sendJson(res, 413, { error: 'too-many-files' });
        let total = 0;
        const entries = [];
        for (const f of files) {
          const name = String((f && f.name) || '');
          if (!safeZipName(name)) return sendJson(res, 400, { error: 'bad-zip', message: name });
          const content = typeof f.content === 'string' ? f.content : '';
          total += Buffer.byteLength(content);
          entries.push({ name, data: Buffer.from(content, 'utf8') });
        }
        if (total > 8 * 1024 * 1024) return sendJson(res, 413, { error: 'too-large' });
        const raw = String(body.zipName || '').replace(/[^A-Za-z0-9._-]/g, '');
        const zipName = raw.endsWith('.zip') ? raw : `${raw || 'export'}.zip`;
        const zip = buildZip(entries);
        res.writeHead(200, { 'Content-Type': 'application/zip', 'Content-Disposition': `attachment; filename="${zipName}"`, 'Content-Length': zip.length });
        res.end(zip);
        return;
      }
    } catch (err) {
      if (err.code === 'bad-image') return sendJson(res, 400, { error: 'bad image' });
      if (err.code === 'bad-dir') return sendJson(res, 400, { error: 'bad dir', message: String(err.message) });
      if (err.code === 'not-a-repo') return sendJson(res, 400, { error: 'not a git repo' });      if (err.code === 'bad-repo') return sendJson(res, 400, { error: 'bad repo', message: String(err.message) });
      if (err.code === 'bad-date') return sendJson(res, 400, { error: 'bad date' });
      if (err.code === 'bad-range') return sendJson(res, 400, { error: 'bad range' });
      if (err.code === 'clone-failed') return sendJson(res, 400, { error: 'clone failed', message: String(err.message) });
      if (err.code === 'clone-timeout') return sendJson(res, 400, { error: 'clone timeout', message: String(err.message) });
      if (err.code === 'git-unavailable') return sendJson(res, 500, { error: 'git unavailable', message: String(err.message) });
      if (err.code === 'forbidden') return sendJson(res, 403, { error: 'forbidden' });
      if (err.code === 'not-found') return sendJson(res, 404, { error: 'not found' });
      if (err.code === 'bad-path') return sendJson(res, 400, { error: 'bad path' });
      if (err.code === 'not-file') return sendJson(res, 400, { error: 'not a file' });
      if (err.code === 'too-large') return sendJson(res, 413, { error: 'file too large' });
      if (err.code === 'exists') return sendJson(res, 409, { error: 'already exists' });
      sendJson(res, 500, { error: 'internal', message: String(err && err.message || err) });
      return;
    }
    sendJson(res, 404, { error: 'not found' });
  };
}
