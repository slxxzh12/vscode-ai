import fs from 'node:fs';
import path from 'node:path';
import { pathToFileURL } from 'node:url';

function parseArgs() {
  const out = {};
  const av = process.argv.slice(2);
  for (let i = 0; i < av.length; i += 1) {
    const a = av[i];
    if (!a.startsWith('--')) continue;
    const k = a.slice(2);
    if (k === 'help') { out.help = true; continue; }
    const v = av[i + 1] && !av[i + 1].startsWith('--') ? av[++i] : '';
    out[k] = v;
  }
  return out;
}
const opt = parseArgs();
if (opt.help) {
  console.log('Usage: node 100_Publish_static_assets.js (--dir <folder> | --zip <file.zip>) [--path <root path>] [--site <site>] [--token <JWT>] [--url <baseUrl>]');
  process.exit(0);
}

const ROOT = process.env.DEVFLOW_ROOT || process.cwd();

function readPort() {
  const envPort = Number(process.env.DEVFLOW_PORT);
  if (Number.isInteger(envPort) && envPort > 0) return envPort;
  try {
    const p = Number(fs.readFileSync(path.join(ROOT, 'data', 'port.txt'), 'utf8').trim());
    if (Number.isInteger(p) && p > 0) return p;
  } catch { /* ignore */ }
  return 22222;
}
const baseUrl = String(opt.url || process.env.DEVFLOW_URL || `http://127.0.0.1:${readPort()}`).replace(/\/+$/, '');
const token = String(opt.token || process.env.DEVFLOW_JWT || process.env.DF_JWT || '').trim();
const targetPath = String(opt.path || opt.dir || '').trim();
const site = String(opt.site || '').trim();

function collectDirEntries(dir, base = dir, out = []) {
  for (const ent of fs.readdirSync(dir, { withFileTypes: true })) {
    if (ent.name === '.' || ent.name === '..') continue;
    const full = path.join(dir, ent.name);
    if (ent.isDirectory()) collectDirEntries(full, base, out);
    else if (ent.isFile()) {
      const rel = path.relative(base, full).split(path.sep).join('/');
      out.push({ name: rel, data: fs.readFileSync(full) });
    }
  }
  return out;
}

let zipBuf;
let fileName = 'static.zip';
if (opt.zip) {
  const zipPath = path.resolve(String(opt.zip));
  if (!fs.existsSync(zipPath)) throw new Error(`zip file not found: ${zipPath}`);
  zipBuf = fs.readFileSync(zipPath);
  fileName = path.basename(zipPath);
  if (!/\.zip$/i.test(fileName)) fileName += '.zip';
} else if (opt.dir) {
  const dirPath = path.resolve(String(opt.dir));
  if (!fs.existsSync(dirPath) || !fs.statSync(dirPath).isDirectory()) throw new Error(`dir not found: ${dirPath}`);
  const entries = collectDirEntries(dirPath);
  if (!entries.length) throw new Error('dir is empty');
  const zipMod = await import(pathToFileURL(path.join(ROOT, 'server', 'collaboration', 'zip.js')).href);
  zipBuf = zipMod.buildZip(entries);
  fileName = `${path.basename(dirPath) || 'static'}.zip`;
} else {
  throw new Error('pass --dir <folder> or --zip <file.zip>');
}

const fd = new FormData();
fd.append('file', new Blob([zipBuf], { type: 'application/zip' }), fileName);
if (targetPath) fd.append('path', targetPath);
if (site) fd.append('site', site);
const headers = {};
if (token) headers.Authorization = `Bearer ${token}`;
const res = await fetch(`${baseUrl}/api/static-upload`, { method: 'POST', headers, body: fd });
const text = await res.text();
let json = null;
try { json = JSON.parse(text); } catch { json = text; }
if (!res.ok) {
  const msg = json && typeof json === 'object' ? (json.error || json.message || JSON.stringify(json)) : String(json || text);
  throw new Error(`upload failed: HTTP ${res.status} ${msg}`);
}
const rec = json && json.record ? json.record : json;
const prefix = String(rec?.sitePrefix || '').replace(/\/+$/, '');
const rel = String(rec?.path || '').replace(/^\/+|\/+$/g, '');
console.log(JSON.stringify({
  ok: true,
  site: rec?.siteName || rec?.siteId || '',
  sitePrefix: rec?.sitePrefix || '',
  path: rec?.path || '',
  publicPath: (!prefix && !rel) ? '/' : `${prefix}/${rel}`,
  fileName: rec?.fileName || fileName,
  files: rec?.files ?? 0,
  bytes: rec?.bytes ?? 0,
  zipSize: rec?.size ?? zipBuf.length,
  id: rec?.id || '',
}, null, 2));
