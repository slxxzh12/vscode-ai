import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import crypto from 'node:crypto';
import { readPluginZip } from '../proxy/relay-plugins.js';
import { US_RE, FEATURE_RE } from './us-detect.js';

export const PLAN_ZIP_MAX_BYTES = 50 * 1024 * 1024;

function err(code, message) {
  const e = new Error(message || code);
  e.code = code;
  return e;
}

function safeSeg(s) {
  return !!s && s !== '.' && s !== '..' && !/[<>:"|?*\u0000-\u001f]/.test(s) && !s.includes('/') && !s.includes('\\');
}

// 支持两种方案目录：US000001-... 与 特性目录/US000001-...（如 F0002-xxx/US000002-...）。
export function normalizeUsDirName(raw) {
  const s = String(raw || '').trim().replace(/\\/g, '/').replace(/\/+$/, '');
  if (!s) throw err('bad-us');
  const parts = s.split('/');
  if (parts.length === 1) {
    if (!safeSeg(parts[0]) || !US_RE.test(parts[0])) throw err('bad-us');
    return parts[0];
  }
  if (parts.length === 2) {
    const [feat, us] = parts;
    if (!safeSeg(feat) || !FEATURE_RE.test(feat) || !safeSeg(us) || !US_RE.test(us)) throw err('bad-us');
    return `${feat}/${us}`;
  }
  throw err('bad-us');
}

// 从 zip 条目路径推断方案目录名：优先匹配 `<特性目录>/<US目录>`，否则取第一个 US 目录。
function detectUsFromEntries(entries) {
  const names = entries.map((e) => String(e.name || '').replace(/\\/g, '/'));
  for (const name of names) {
    const segs = name.split('/').filter(Boolean);
    for (let i = 0; i + 1 < segs.length; i += 1) {
      if (FEATURE_RE.test(segs[i]) && US_RE.test(segs[i + 1])) return `${segs[i]}/${segs[i + 1]}`;
    }
  }
  for (const name of names) {
    const segs = name.split('/').filter(Boolean);
    for (const seg of segs) if (US_RE.test(seg)) return seg;
  }
  return '';
}

function sanitizeUsSlug(s) {
  return String(s || '')
    .replace(/\.zip$/i, '')
    .replace(/^US\d{6}-(?:\d{8}|\d{4})-/i, '')
    .replace(/[\\/:*?"<>|]/g, '-')
    .replace(/\s+/g, '-')
    .replace(/-+/g, '-')
    .replace(/^-|-$/g, '')
    .slice(0, 80) || 'plan';
}

function nextUsNumber(root) {
  let max = 0;
  const scan = (dir) => {
    try {
      for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
        if (!e.isDirectory()) continue;
        const m = /^US(\d{6})-/i.exec(e.name);
        if (m) { max = Math.max(max, Number(m[1]) || 0); continue; }
        if (FEATURE_RE.test(e.name)) scan(path.join(dir, e.name));
      }
    } catch { /* ignore */ }
  };
  scan(root);
  return max + 1;
}

function usFromFilename(root, filename) {
  const base = String(filename || '').replace(/^.*[\\/]/, '').replace(/\.zip$/i, '').trim();
  let date = '';
  let rest = base;
  const m = /^(\d{4})[-_]?(\d{2})[-_]?(\d{2})[-_\s]+(.+)$/.exec(base);
  if (m) {
    date = `${m[1]}${m[2]}${m[3]}`;
    rest = m[4];
  } else {
    const d = new Date();
    date = `${d.getFullYear()}${String(d.getMonth() + 1).padStart(2, '0')}${String(d.getDate()).padStart(2, '0')}`;
  }
  const num = String(nextUsNumber(root)).padStart(6, '0');
  return normalizeUsDirName(`US${num}-${date}-${sanitizeUsSlug(rest)}`);
}

// 把方案 zip 解压到流水线方案目录下：
//   - 支持平铺 `US.../...` 与两级 `F0002-特性/US.../...`（保留特性目录）；
//   - us 为空时从 zip 条目自动识别；识别不到时按 zip 文件名兜底生成 US 目录；
//   - zip 内若带额外包装目录/同名 US 顶层目录，会按 US 目录定位后去掉多余前缀。
export async function putPlanZip({ solutionDir, us, zipBuffer, filename = '' }) {
  if (!Buffer.isBuffer(zipBuffer) || !zipBuffer.length) throw err('empty-zip');
  if (zipBuffer.length > PLAN_ZIP_MAX_BYTES) throw err('zip-too-large');
  const root = String(solutionDir || '').trim();
  if (!root) throw err('bad-solution-dir');
  let st = null;
  try { st = fs.statSync(root); } catch { st = null; }
  if (st && !st.isDirectory()) throw err('bad-solution-dir');
  if (!st) fs.mkdirSync(root, { recursive: true });
  const absRoot = path.resolve(root);

  const tmp = path.join(os.tmpdir(), `df-plan-${crypto.randomUUID()}.zip`);
  let entries;
  try {
    fs.writeFileSync(tmp, zipBuffer);
    entries = await readPluginZip(tmp, { maxBytes: PLAN_ZIP_MAX_BYTES });
  } catch (e) {
    const msg = String((e && e.message) || e);
    if (/zip-too-large/.test(msg)) throw err('zip-too-large');
    if (/unsafe-zip-entry/.test(msg)) throw err('bad-zip-entry');
    throw err('bad-zip');
  } finally {
    try { fs.rmSync(tmp, { force: true }); } catch { /* ignore */ }
  }
  if (!entries.length) throw err('empty-zip');

  const rawUs = String(us || '').trim();
  const detectedUs = rawUs ? '' : detectUsFromEntries(entries);
  let usRef;
  if (rawUs) usRef = normalizeUsDirName(rawUs);
  else if (detectedUs) usRef = normalizeUsDirName(detectedUs);
  else {
    const fallbackName = String(filename || '').trim() || String(entries[0]?.name || '').replace(/^.*[\\/]/, '');
    usRef = usFromFilename(absRoot, fallbackName);
  }
  if (rawUs && !usRef.includes('/')) {
    const detected = detectUsFromEntries(entries);
    if (detected.includes('/') && detected.split('/').pop().toLowerCase() === usRef.toLowerCase()) {
      usRef = normalizeUsDirName(detected);
    }
  }
  const usSeg = usRef.split('/').pop();
  const dest = path.resolve(absRoot, ...usRef.split('/'));
  if (!(dest === absRoot || dest.startsWith(absRoot + path.sep))) throw err('bad-us');
  const prefix = `${usSeg.toLowerCase()}/`;
  const flatStrip = entries.every((e) => String(e.name).replace(/\\/g, '/').toLowerCase().startsWith(prefix));
  fs.mkdirSync(dest, { recursive: true });
  let count = 0;
  for (const e of entries) {
    let rel = String(e.name).replace(/\\/g, '/');
    while (rel.startsWith('./')) rel = rel.slice(2);
    if (!rel || rel.endsWith('/')) continue;
    const segs = rel.split('/').filter(Boolean);
    if (segs.some((seg) => seg === '..' || seg === '.' || seg.includes('\0'))) throw err('bad-path');
    const usIdx = segs.findIndex((seg) => seg.toLowerCase() === usSeg.toLowerCase());
    if (usIdx >= 0) rel = segs.slice(usIdx + 1).join('/');
    else if (flatStrip) rel = rel.slice(usSeg.length + 1);
    if (!rel) continue;
    const out = path.resolve(dest, rel);
    if (!(out === dest || out.startsWith(dest + path.sep))) throw err('bad-path');
    fs.mkdirSync(path.dirname(out), { recursive: true });
    fs.writeFileSync(out, e.data);
    count += 1;
  }
  if (!count) throw err('empty-zip');
  return { us: usRef, dir: dest, solutionDir: absRoot };
}

// 把已取到的方案文件（相对 US 目录的路径 + Buffer）写入 solutionDir/<us>/。
export function putPlanFiles({ solutionDir, us, files = [] }) {
  const root = String(solutionDir || '').trim();
  if (!root) throw err('bad-solution-dir');
  let st = null;
  try { st = fs.statSync(root); } catch { st = null; }
  if (st && !st.isDirectory()) throw err('bad-solution-dir');
  if (!st) fs.mkdirSync(root, { recursive: true });
  const absRoot = path.resolve(root);
  const usName = normalizeUsDirName(us);
  const dest = path.resolve(absRoot, ...usName.split('/'));
  if (!(dest === absRoot || dest.startsWith(absRoot + path.sep))) throw err('bad-us');
  const list = Array.isArray(files) ? files : [];
  if (!list.length) throw err('no-files');
  fs.mkdirSync(dest, { recursive: true });
  let count = 0;
  for (const f of list) {
    const rel = String(f?.rel || '').replace(/\\/g, '/').replace(/^\/+/, '');
    if (!rel || rel.includes('\0') || rel.split('/').some((seg) => !seg || seg === '.' || seg === '..')) throw err('bad-path');
    const out = path.resolve(dest, rel);
    if (!(out === dest || out.startsWith(dest + path.sep))) throw err('bad-path');
    fs.mkdirSync(path.dirname(out), { recursive: true });
    fs.writeFileSync(out, f.data);
    count += 1;
  }
  return { us: usName, dir: dest, solutionDir: absRoot, files: count };
}
