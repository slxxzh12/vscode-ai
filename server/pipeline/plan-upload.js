import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import crypto from 'node:crypto';
import { readPluginZip } from '../proxy/relay-plugins.js';
import { US_RE } from './us-detect.js';

export const PLAN_ZIP_MAX_BYTES = 50 * 1024 * 1024;

function err(code, message) {
  const e = new Error(message || code);
  e.code = code;
  return e;
}

export function normalizeUsDirName(raw) {
  const s = String(raw || '').trim().replace(/\\/g, '/');
  if (!s || s.includes('/') || s === '.' || s === '..' || /[<>:"|?*\u0000-\u001f]/.test(s)) throw err('bad-us');
  if (!US_RE.test(s)) throw err('bad-us');
  return s;
}

// 把方案 zip 解压到流水线方案目录下的 US 目录：solutionDir/<us>/
// zip 内若已带同名 US 顶层目录则自动去重一层，避免出现 US.../US.../。
export async function putPlanZip({ solutionDir, us, zipBuffer }) {
  if (!Buffer.isBuffer(zipBuffer) || !zipBuffer.length) throw err('empty-zip');
  if (zipBuffer.length > PLAN_ZIP_MAX_BYTES) throw err('zip-too-large');
  const root = String(solutionDir || '').trim();
  if (!root) throw err('bad-solution-dir');
  let st = null;
  try { st = fs.statSync(root); } catch { st = null; }
  if (!st || !st.isDirectory()) throw err('bad-solution-dir');
  const absRoot = path.resolve(root);
  const usName = normalizeUsDirName(us);
  const dest = path.resolve(absRoot, usName);
  if (!(dest === absRoot || dest.startsWith(absRoot + path.sep))) throw err('bad-us');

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
  const prefix = `${usName.toLowerCase()}/`;
  const strip = entries.every((e) => String(e.name).replace(/\\/g, '/').toLowerCase().startsWith(prefix));
  fs.mkdirSync(dest, { recursive: true });
  for (const e of entries) {
    let rel = String(e.name).replace(/\\/g, '/');
    if (strip) rel = rel.slice(usName.length + 1);
    if (!rel) continue;
    const out = path.resolve(dest, rel);
    if (!(out === dest || out.startsWith(dest + path.sep))) throw err('bad-path');
    fs.mkdirSync(path.dirname(out), { recursive: true });
    fs.writeFileSync(out, e.data);
  }
  return { us: usName, dir: dest, solutionDir: absRoot };
}

// 把已取到的方案文件（相对 US 目录的路径 + Buffer）写入 solutionDir/<us>/。
export function putPlanFiles({ solutionDir, us, files = [] }) {
  const root = String(solutionDir || '').trim();
  if (!root) throw err('bad-solution-dir');
  let st = null;
  try { st = fs.statSync(root); } catch { st = null; }
  if (!st || !st.isDirectory()) throw err('bad-solution-dir');
  const absRoot = path.resolve(root);
  const usName = normalizeUsDirName(us);
  const dest = path.resolve(absRoot, usName);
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
