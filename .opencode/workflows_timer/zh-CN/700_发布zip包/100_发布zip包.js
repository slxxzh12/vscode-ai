import fs from 'node:fs';
import path from 'node:path';

function args() {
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
const opt = args();
if (opt.help) {
  console.log('Usage: node 100_发布zip包.js --body-file <file> [--version <v...>] [--owner <owner>] [--repo <repo>] [--body <text>]');
  process.exit(0);
}

const ROOT = process.env.DEVFLOW_ROOT || process.cwd();
const OUT = path.join(ROOT, 'dist-portable');
function latestVersion() {
  if (!fs.existsSync(OUT)) return '';
  const dirs = fs.readdirSync(OUT, { withFileTypes: true })
    .filter((d) => d.isDirectory() && fs.existsSync(path.join(OUT, d.name, 'version.txt')))
    .map((d) => ({ name: d.name, mtime: fs.statSync(path.join(OUT, d.name, 'version.txt')).mtimeMs }))
    .sort((a, b) => b.mtime - a.mtime);
  if (!dirs.length) return '';
  return fs.readFileSync(path.join(OUT, dirs[0].name, 'version.txt'), 'utf8').trim();
}

const VERSION = String(opt.version || latestVersion()).trim();
if (!VERSION) throw new Error('no version found: dist-portable/*/version.txt missing');
const OWNER = String(opt.owner || 'slxxzh12').trim();
const REPO = String(opt.repo || 'vscode-ai').trim();
const tag = VERSION;
const zipName = `void-ai-windows-x64-${VERSION}.zip`;
const zipPath = path.join(OUT, zipName);
if (!fs.existsSync(zipPath)) throw new Error(`missing release zip: ${zipName}`);
let body = '';
if (opt['body-file']) body = fs.readFileSync(path.resolve(String(opt['body-file'])), 'utf8').trim();
else if (opt.body) body = String(opt.body).trim();
if (!body) throw new Error('release body required: pass --body-file <file> or --body <text>');

const iniPath = path.join(ROOT, 'env', 'gitee-release.ini');
if (!fs.existsSync(iniPath)) throw new Error('missing env/gitee-release.ini');
const iniText = fs.readFileSync(iniPath, 'utf8');
const ini = Object.fromEntries(
  iniText.split(/\r?\n/)
    .map((l) => l.trim())
    .filter((l) => l && !l.startsWith('#') && !l.startsWith(';') && l.includes('='))
    .map((l) => { const i = l.indexOf('='); return [l.slice(0, i).trim(), l.slice(i + 1).trim()]; })
);
const token = ini.token;
if (!token) throw new Error('missing token in env/gitee-release.ini');

const name = `void-ai ${tag}`;
const base = `https://gitee.com/api/v5/repos/${encodeURIComponent(OWNER)}/${encodeURIComponent(REPO)}`;
async function req(method, p, opts = {}) {
  const res = await fetch(`${base}${p}`, {
    method,
    headers: { Authorization: `Bearer ${token}`, ...(opts.headers || {}) },
    body: opts.body,
  });
  const text = await res.text();
  let json = null;
  try { json = JSON.parse(text); } catch { json = text; }
  return { status: res.status, ok: res.ok, json };
}
function fail(label, r) {
  const msg = r && r.json && typeof r.json === 'object' ? (r.json.message || JSON.stringify(r.json)) : String(r && r.json);
  throw new Error(`${label} failed: status=${r && r.status} ${msg}`.slice(0, 800));
}

const list = await req('GET', '/releases?per_page=100');
if (!list.ok || !Array.isArray(list.json)) fail('list releases', list);
let release = list.json.find((r) => r && r.tag_name === tag) || null;
if (release) {
  const upd = await req('PATCH', `/releases/${release.id}`, {
    headers: { 'Content-Type': 'application/json; charset=utf-8' },
    body: JSON.stringify({ tag_name: tag, name, body, prerelease: false }),
  });
  if (!upd.ok) fail('update release', upd);
} else {
  const created = await req('POST', '/releases', {
    headers: { 'Content-Type': 'application/json; charset=utf-8' },
    body: JSON.stringify({ tag_name: tag, target_commitish: 'master', name, body, prerelease: false }),
  });
  if (!created.ok) fail('create release', created);
  release = created.json;
}
let rel = release;
if (!rel || !rel.id) {
  const got = await req('GET', `/releases/tags/${encodeURIComponent(tag)}`);
  if (!got.ok || !got.json || !got.json.id) fail('get release by tag', got);
  rel = got.json;
}
const releaseId = rel.id;

const att = await req('GET', `/releases/${releaseId}/attach_files`);
const assets = att.ok && Array.isArray(att.json) ? att.json : (Array.isArray(rel.assets) ? rel.assets : []);
for (const a of assets) {
  if (a && a.name === zipName) {
    const del = await req('DELETE', `/releases/${releaseId}/attach_files/${a.id}`);
    if (!del.ok && del.status !== 404) fail('delete old attachment', del);
  }
}
const blob = await fs.openAsBlob(zipPath, { type: 'application/zip' });
const fd = new FormData();
fd.append('file', blob, zipName);
const up = await req('POST', `/releases/${releaseId}/attach_files`, { body: fd });
if (!up.ok) fail('upload attachment', up);

const after = await req('GET', `/releases/${releaseId}`);
const htmlUrl = (after.ok && after.json && after.json.html_url) || `https://gitee.com/${OWNER}/${REPO}/releases/tag/${tag}`;
const att2 = await req('GET', `/releases/${releaseId}/attach_files`);
const finalAssets = att2.ok && Array.isArray(att2.json) ? att2.json : [];
const mine = finalAssets.find((a) => a && a.name === zipName) || null;
console.log(JSON.stringify({
  tag,
  releaseId,
  url: htmlUrl,
  asset: mine ? { name: mine.name, size: mine.size } : null,
  localZip: { name: zipName, size: fs.statSync(zipPath).size },
}, null, 2));
