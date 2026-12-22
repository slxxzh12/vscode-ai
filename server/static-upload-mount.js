import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import yauzl from 'yauzl';

const MAX_UPLOAD_BYTES = 150 * 1024 * 1024;
const MAX_EXTRACT_BYTES = 500 * 1024 * 1024;
const MAX_EXTRACT_FILES = 5000;
const MAX_RECORDS = 500;

function err(code, message) {
  const e = new Error(message || code);
  e.code = code;
  return e;
}

function sendJson(res, status, obj) {
  res.writeHead(status, { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store' });
  res.end(JSON.stringify(obj));
}

function readRaw(req, max = MAX_UPLOAD_BYTES) {
  return new Promise((resolve, reject) => {
    const chunks = [];
    let total = 0;
    req.on('data', (c) => {
      total += c.length;
      if (total > max) {
        reject(err('too-large'));
        req.destroy();
        return;
      }
      chunks.push(Buffer.from(c));
    });
    req.on('end', () => resolve(Buffer.concat(chunks)));
    req.on('error', reject);
  });
}

function tokenOf(req, url) {
  const x = String((req.headers && req.headers['x-df-token']) || '').trim();
  if (x) return x;
  const h = String((req.headers && req.headers.authorization) || '');
  const m = h.match(/^Bearer\s+(.+)$/i);
  if (m) return m[1].trim();
  return String(url.searchParams.get('token') || url.searchParams.get('access_token') || '').trim();
}

function badSegment(seg) {
  return !seg || seg === '.' || seg === '..' || seg.length > 255
    || /[:*?"<>|]/.test(seg) || /[\u0000-\u001f]/.test(seg);
}

export function normalizeUploadRelPath(input) {
  const raw = String(input || '').trim().replace(/\\/g, '/');
  if (!raw) return '';
  const parts = raw.replace(/^\/+|\/+$/g, '').split('/').filter(Boolean);
  if (parts.length > 32) throw err('bad-path');
  for (const p of parts) if (badSegment(p)) throw err('bad-path');
  return parts.join('/');
}

function safeZipEntryName(name) {
  const raw = String(name || '').replace(/\\/g, '/');
  if (raw.length > 2048) throw err('bad-zip-entry');
  const parts = raw.replace(/^\/+/, '').split('/').filter(Boolean);
  for (const p of parts) if (badSegment(p)) throw err('bad-zip-entry');
  return parts.join('/');
}

function isDirEntry(entry, name) {
  if (name.endsWith('/')) return true;
  const mode = (Number(entry.externalFileAttributes) >>> 16) & 0o170000;
  return mode === 0o040000;
}

export function extractZipBuffer(zipBuf, destDir) {
  return new Promise((resolve, reject) => {
    yauzl.fromBuffer(zipBuf, { lazyEntries: true }, (openErr, zipfile) => {
      if (openErr || !zipfile) { reject(err('bad-zip', String(openErr && openErr.message || openErr || 'invalid zip'))); return; }
      let settled = false;
      let files = 0;
      let bytes = 0;
      let pendingWrite = 0;
      let ended = false;
      const finish = (e, val) => {
        if (settled) return;
        if (e) {
          if (String(e.code || '') !== 'bad-zip' && String(e.code || '') !== 'bad-zip-entry' && String(e.code || '') !== 'too-large') {
            e = err('bad-zip', String(e.message || e));
          }
          settled = true;
          try { zipfile.close(); } catch { /* ignore */ }
          reject(e);
          return;
        }
        if (ended && pendingWrite === 0) {
          settled = true;
          resolve(val || { files, bytes });
        }
      };
      const fail = (e) => finish(e);
      zipfile.on('error', fail);
      zipfile.on('end', () => { ended = true; finish(null); });
      zipfile.on('entry', (entry) => {
        if (settled) return;
        let rel = '';
        try { rel = safeZipEntryName(entry.fileName); } catch (e) { fail(e); return; }
        if (!rel) { zipfile.readEntry(); return; }
        const abs = path.resolve(destDir, rel);
        const relToDest = path.relative(destDir, abs);
        if (!relToDest || relToDest.startsWith('..') || path.isAbsolute(relToDest)) { fail(err('bad-zip-entry')); return; }
        if (isDirEntry(entry, String(entry.fileName || ''))) {
          try { fs.mkdirSync(abs, { recursive: true }); } catch (e) { fail(e); return; }
          zipfile.readEntry();
          return;
        }
        if ((Number(entry.generalPurposeBitFlag) & 0x1) !== 0) { fail(err('encrypted-zip')); return; }
        files += 1;
        if (files > MAX_EXTRACT_FILES) { fail(err('too-many-files')); return; }
        pendingWrite += 1;
        zipfile.openReadStream(entry, (streamErr, stream) => {
          if (streamErr || !stream) { pendingWrite -= 1; fail(streamErr || err('bad-zip-entry')); return; }
          const chunks = [];
          let fileBytes = 0;
          let failed = false;
          stream.on('data', (d) => {
            if (failed) return;
            const buf = Buffer.isBuffer(d) ? d : Buffer.from(d);
            fileBytes += buf.length;
            bytes += buf.length;
            if (bytes > MAX_EXTRACT_BYTES) {
              failed = true;
              stream.destroy();
              pendingWrite -= 1;
              fail(err('too-large'));
              return;
            }
            chunks.push(buf);
          });
          stream.on('error', (e) => {
            if (failed) return;
            failed = true;
            pendingWrite -= 1;
            fail(e);
          });
          stream.on('end', () => {
            if (failed || settled) return;
            try {
              fs.mkdirSync(path.dirname(abs), { recursive: true });
              fs.writeFileSync(abs, Buffer.concat(chunks));
            } catch (e) {
              pendingWrite -= 1;
              fail(e);
              return;
            }
            pendingWrite -= 1;
            zipfile.readEntry();
          });
        });
      });
      zipfile.readEntry();
    });
  });
}

function loadRecords(file) {
  if (!file) return [];
  try {
    const raw = JSON.parse(fs.readFileSync(file, 'utf8'));
    return Array.isArray(raw?.items) ? raw.items : (Array.isArray(raw) ? raw : []);
  } catch { return []; }
}

function saveRecords(file, items) {
  if (!file) return;
  try {
    fs.mkdirSync(path.dirname(file), { recursive: true });
    const tmp = `${file}.${process.pid}.${crypto.randomBytes(4).toString('hex')}.tmp`;
    fs.writeFileSync(tmp, JSON.stringify({ items }, null, 2), 'utf8');
    fs.renameSync(tmp, file);
  } catch { /* ignore */ }
}

function normPrefix(v) {
  const s = String(v || '').trim().replace(/\\/g, '/').replace(/^\/+|\/+$/g, '');
  return s ? `/${s}` : '';
}

export function createStaticUploadMount({
  auth,
  store,
  defaultStaticDir = '',
  recordsFile = '',
  isLocal = null,
  logger = console,
} = {}) {
  let records = loadRecords(recordsFile);

  function staticRules() {
    try { return (store?.list?.() || []).filter((r) => r && (r.staticDir || r.defaultStatic)); } catch { return []; }
  }
  function dirOf(rule) {
    if (!rule) return '';
    return String(rule.staticDir || '').trim() || String(defaultStaticDir || '').trim();
  }
  function resolveSite(siteParam) {
    const rules = staticRules();
    const ask = String(siteParam || '').trim();
    if (ask) {
      const askPrefix = normPrefix(ask).toLowerCase();
      const hit = rules.find((r) => String(r.id || '') === ask)
        || rules.find((r) => String(r.name || '').trim() === ask)
        || rules.find((r) => normPrefix(r.sitePrefix).toLowerCase() === askPrefix);
      if (!hit) return null;
      return { rule: hit, root: dirOf(hit) };
    }
    const enabled = rules.filter((r) => r.enabled !== false);
    const pick = enabled.find((r) => r.defaultStatic)
      || enabled.find((r) => !normPrefix(r.sitePrefix))
      || enabled[0]
      || rules[0]
      || null;
    if (pick) return { rule: pick, root: dirOf(pick) };
    if (defaultStaticDir) {
      return {
        rule: { id: '', name: 'default', sitePrefix: '', defaultStatic: true },
        root: String(defaultStaticDir),
      };
    }
    return null;
  }

  function appendRecord(rec) {
    records.push(rec);
    if (records.length > MAX_RECORDS) records = records.slice(records.length - MAX_RECORDS);
    saveRecords(recordsFile, records);
  }

  function verify(req, url) {
    if (!auth || typeof auth.verify !== 'function') return null;
    try { return auth.verify(tokenOf(req, url)); } catch { return null; }
  }

  async function handleUpload(req, res, url) {
    let user = verify(req, url);
    if (!user && typeof isLocal === 'function') {
      try { if (isLocal(req)) user = { employeeId: '', username: 'local', name: 'local' }; } catch { /* ignore */ }
    }
    if (!user) return sendJson(res, 403, { error: 'bad-token' });
    let buf;
    try { buf = await readRaw(req); } catch (e) {
      return sendJson(res, e && e.code === 'too-large' ? 413 : 400, { error: e && e.code === 'too-large' ? 'too-large' : 'bad-body' });
    }
    let zipBuf = buf;
    let fileName = 'upload.zip';
    let relInput = url.searchParams.get('path') || url.searchParams.get('dir') || '';
    let siteParam = url.searchParams.get('site') || url.searchParams.get('siteId') || '';
    const ct = String(req.headers['content-type'] || '');
    if (ct.toLowerCase().startsWith('multipart/form-data')) {
      try {
        const form = await new Response(buf, { headers: { 'content-type': ct } }).formData();
        const file = form.get('file');
        if (!file || typeof file === 'string') return sendJson(res, 400, { error: 'file-required' });
        zipBuf = Buffer.from(await file.arrayBuffer());
        if (typeof file.name === 'string' && file.name) fileName = String(file.name);
        const p = form.get('path') ?? form.get('dir');
        if (typeof p === 'string') relInput = p;
        const s = form.get('site') ?? form.get('siteId');
        if (typeof s === 'string' && s.trim()) siteParam = s;
      } catch {
        return sendJson(res, 400, { error: 'invalid-form' });
      }
    }
    if (!zipBuf || !zipBuf.length) return sendJson(res, 400, { error: 'file-required' });
    if (zipBuf.length > MAX_UPLOAD_BYTES) return sendJson(res, 413, { error: 'too-large' });

    let relDir = '';
    try { relDir = normalizeUploadRelPath(relInput); } catch { return sendJson(res, 400, { error: 'bad-path' }); }
    const site = resolveSite(siteParam);
    if (!site || !site.root) return sendJson(res, 404, { error: 'no-static-site' });
    let root;
    try { root = path.resolve(site.root); } catch { return sendJson(res, 400, { error: 'bad-static-dir' }); }
    const target = path.resolve(root, relDir);
    const relCheck = path.relative(root, target);
    if (relCheck.startsWith('..') || path.isAbsolute(relCheck)) return sendJson(res, 400, { error: 'bad-path' });
    try { fs.mkdirSync(target, { recursive: true }); } catch (e) {
      logger?.warn?.('static upload mkdir failed', (e && e.message) || e);
      return sendJson(res, 400, { error: 'write-failed' });
    }
    let extracted;
    try {
      extracted = await extractZipBuffer(zipBuf, target);
    } catch (e) {
      const code = String((e && e.code) || 'bad-zip');
      const status = code === 'too-large' ? 413 : 400;
      return sendJson(res, status, { error: code });
    }
    const rule = site.rule || {};
    const rec = {
      id: crypto.randomUUID(),
      ts: Date.now(),
      fileName,
      size: zipBuf.length,
      path: relDir,
      siteId: String(rule.id || ''),
      siteName: String(rule.name || ''),
      sitePrefix: normPrefix(rule.sitePrefix),
      files: Number(extracted.files) || 0,
      bytes: Number(extracted.bytes) || 0,
      employeeId: String(user.employeeId || ''),
      username: String(user.username || ''),
      name: String(user.name || ''),
      targetDir: target,
    };
    appendRecord(rec);
    return sendJson(res, 200, { ok: true, record: rec });
  }

  return async function mount(req, res, url) {
    const u = url || new URL(req.url, 'http://localhost');
    try {
      if (u.pathname === '/api/static-upload' && req.method === 'POST') {
        return await handleUpload(req, res, u);
      }
      if (u.pathname === '/api/static-upload/records' && req.method === 'GET') {
        const limit = Math.max(1, Math.min(MAX_RECORDS, Number(u.searchParams.get('limit')) || 100));
        return sendJson(res, 200, { items: records.slice().reverse().slice(0, limit) });
      }
      return sendJson(res, 404, { error: 'not-found' });
    } catch (e) {
      logger?.warn?.('static upload mount error', (e && e.message) || e);
      return sendJson(res, 500, { error: 'internal' });
    }
  };
}
