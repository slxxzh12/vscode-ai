import fs from 'node:fs';
import path from 'node:path';
import { readGiteeReleaseIni } from './us-merge.js';

function err(code, message) {
  const e = new Error(message || code);
  e.code = code;
  return e;
}

function readSimpleIni(file) {
  const out = {};
  try {
    const text = fs.readFileSync(file, 'utf8');
    let sec = '';
    for (const line of text.split(/\r?\n/)) {
      const s = line.match(/^\s*\[(.+?)\]\s*$/);
      if (s) { sec = s[1].trim().toLowerCase(); continue; }
      const kv = line.match(/^\s*([^=;#\s][^=]*)=(.*)$/);
      if (kv) out[`${sec}.${kv[1].trim().toLowerCase()}`] = kv[2].trim();
    }
  } catch { /* ignore */ }
  return out;
}

export function resolveProviderToken(provider) {
  return tokenFor(provider);
}

function tokenFor(provider) {
  const env = process.env;
  if (provider === 'github') {
    if (env.GH_TOKEN) return String(env.GH_TOKEN).trim();
    if (env.GITHUB_TOKEN) return String(env.GITHUB_TOKEN).trim();
    const ini = readSimpleIni(path.join(process.cwd(), 'env', 'github.ini'));
    return String(ini['github.token'] || '').trim();
  }
  if (provider === 'gitlab') {
    if (env.GITLAB_TOKEN) return String(env.GITLAB_TOKEN).trim();
    if (env.GL_TOKEN) return String(env.GL_TOKEN).trim();
    const ini = readSimpleIni(path.join(process.cwd(), 'env', 'gitlab.ini'));
    return String(ini['gitlab.token'] || ini['gitlab.private_token'] || '').trim();
  }
  if (provider === 'gitee') {
    if (env.GITEE_TOKEN) return String(env.GITEE_TOKEN).trim();
    return String(readGiteeReleaseIni().token || '').trim();
  }
  return '';
}

export function parseMergeUrl(raw) {
  const s = String(raw || '').trim();
  let u;
  try { u = new URL(s); } catch { throw err('bad-merge-url'); }
  if (u.protocol !== 'http:' && u.protocol !== 'https:') throw err('bad-merge-url');
  const host = u.hostname;
  const segs = u.pathname.split('/').filter(Boolean);
  const providerByHost = /github/i.test(host) ? 'github' : (/gitlab/i.test(host) ? 'gitlab' : (/gitee/i.test(host) ? 'gitee' : ''));
  // GitLab: /group/sub/repo/-/merge_requests/123
  const mrIdx = segs.indexOf('merge_requests');
  if (mrIdx >= 2 && segs[mrIdx - 1] === '-') {
    const repoPath = segs.slice(0, mrIdx - 1).join('/');
    return { provider: providerByHost || 'gitlab', host, protocol: u.protocol, repoPath, number: segs[mrIdx + 1] || '' };
  }
  if (mrIdx >= 1 && providerByHost === 'gitlab') {
    const repoPath = segs.slice(0, mrIdx).join('/');
    return { provider: 'gitlab', host, protocol: u.protocol, repoPath, number: segs[mrIdx + 1] || '' };
  }
  // GitHub/Gitee: /owner/repo/pull(s)/123
  const pullIdx = segs.findIndex((x) => x === 'pull' || x === 'pulls');
  if (pullIdx >= 2) {
    const owner = segs[0];
    const repo = segs[1];
    const number = segs[pullIdx + 1] || '';
    const provider = providerByHost || (segs[pullIdx] === 'pulls' ? 'gitee' : 'github');
    return { provider, host, protocol: u.protocol, owner, repo, repoPath: `${owner}/${repo}`, number };
  }
  throw err('unsupported-merge-url');
}

function pathMatchesUs(filePath, us) {
  const segs = String(filePath || '').replace(/\\/g, '/').split('/').filter(Boolean);
  const i = segs.findIndex((x) => x === us || x.toLowerCase() === us.toLowerCase());
  if (i < 0) return null;
  const rel = segs.slice(i + 1).join('/');
  return rel || null;
}

async function fetchWithTimeout(fetchFn, url, opts = {}, timeoutMs = 30000) {
  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), timeoutMs);
  try {
    return await fetchFn(url, { ...opts, signal: ctrl.signal });
  } finally {
    clearTimeout(timer);
  }
}

async function readJson(res, code = 'mr-fetch-failed') {
  if (!res || !res.ok) {
    const status = res && res.status;
    throw err(status === 401 || status === 403 ? 'mr-auth-failed' : code);
  }
  try { return await res.json(); } catch { throw err('mr-bad-json'); }
}

async function fetchGithub(mr, us, fetchFn) {
  const token = tokenFor('github');
  const apiBase = mr.host === 'github.com' ? 'https://api.github.com' : `${mr.protocol}//${mr.host}/api/v3`;
  const headers = { Accept: 'application/vnd.github+json', 'User-Agent': 'devflow' };
  if (token) headers.Authorization = `Bearer ${token}`;
  const repo = `${mr.owner}/${mr.repo}`;
  const pr = await readJson(await fetchWithTimeout(fetchFn, `${apiBase}/repos/${repo}/pulls/${mr.number}`, { headers }));
  const headSha = String(pr?.head?.sha || '');
  const rows = [];
  for (let page = 1; page <= 10; page++) {
    const list = await readJson(await fetchWithTimeout(fetchFn, `${apiBase}/repos/${repo}/pulls/${mr.number}/files?per_page=100&page=${page}`, { headers }));
    if (!Array.isArray(list) || !list.length) break;
    rows.push(...list);
    if (list.length < 100) break;
  }
  const out = [];
  for (const row of rows) {
    const filePath = String(row?.filename || '');
    if (!filePath || String(row?.status || '') === 'removed') continue;
    const rel = pathMatchesUs(filePath, us);
    if (!rel) continue;
    const encPath = filePath.split('/').map((x) => encodeURIComponent(x)).join('/');
    const rawBase = mr.host === 'github.com' ? `https://raw.githubusercontent.com/${repo}/${encodeURIComponent(headSha)}` : `${mr.protocol}//${mr.host}/raw/${repo}/${encodeURIComponent(headSha)}`;
    const res = await fetchWithTimeout(fetchFn, `${rawBase}/${encPath}`, { headers: token ? { Authorization: `Bearer ${token}` } : {} });
    if (!res || !res.ok) throw err('mr-file-fetch-failed');
    out.push({ rel, data: Buffer.from(await res.arrayBuffer()) });
  }
  return out;
}

async function fetchGitlab(mr, us, fetchFn) {
  const token = tokenFor('gitlab');
  const apiBase = `${mr.protocol}//${mr.host}/api/v4`;
  const headers = {};
  if (token) headers['PRIVATE-TOKEN'] = token;
  const enc = encodeURIComponent(mr.repoPath);
  const data = await readJson(await fetchWithTimeout(fetchFn, `${apiBase}/projects/${enc}/merge_requests/${mr.number}/changes`, { headers }));
  const headSha = String(data?.diff_refs?.head_sha || data?.sha || '');
  const changes = Array.isArray(data?.changes) ? data.changes : [];
  const out = [];
  for (const ch of changes) {
    const filePath = String(ch?.new_path || ch?.old_path || '');
    if (!filePath || ch?.deleted_file) continue;
    const rel = pathMatchesUs(filePath, us);
    if (!rel) continue;
    const encPath = encodeURIComponent(filePath);
    const url = `${apiBase}/projects/${enc}/repository/files/${encPath}/raw${headSha ? `?ref=${encodeURIComponent(headSha)}` : ''}`;
    const res = await fetchWithTimeout(fetchFn, url, { headers });
    if (!res || !res.ok) throw err('mr-file-fetch-failed');
    out.push({ rel, data: Buffer.from(await res.arrayBuffer()) });
  }
  return out;
}

async function fetchGitee(mr, us, fetchFn) {
  const token = tokenFor('gitee');
  const apiBase = `${mr.protocol}//${mr.host}/api/v5`;
  const repo = `${mr.owner}/${mr.repo}`;
  const q = `?access_token=${encodeURIComponent(token)}`;
  const prRes = await fetchWithTimeout(fetchFn, `${apiBase}/repos/${repo}/pulls/${mr.number}${token ? q : ''}`);
  const pr = await readJson(prRes, 'mr-fetch-failed');
  const headSha = String(pr?.head?.sha || pr?.head_sha || '');
  const filesRes = await fetchWithTimeout(fetchFn, `${apiBase}/repos/${repo}/pulls/${mr.number}/files${token ? q : ''}`);
  const rawFiles = await readJson(filesRes, 'mr-fetch-failed');
  const rows = Array.isArray(rawFiles) ? rawFiles : (Array.isArray(rawFiles?.files) ? rawFiles.files : []);
  const out = [];
  for (const row of rows) {
    const filePath = String(row?.filename || row?.new_path || row?.path || '');
    if (!filePath || /^(removed|deleted)$/i.test(String(row?.status || ''))) continue;
    const rel = pathMatchesUs(filePath, us);
    if (!rel) continue;
    let data = null;
    const rawUrl = String(row?.raw_url || '');
    if (rawUrl) {
      const res = await fetchWithTimeout(fetchFn, rawUrl);
      if (res && res.ok) data = Buffer.from(await res.arrayBuffer());
    }
    if (!data) {
      const encPath = filePath.split('/').map((x) => encodeURIComponent(x)).join('/');
      const params = [];
      if (token) params.push(`access_token=${encodeURIComponent(token)}`);
      if (headSha) params.push(`ref=${encodeURIComponent(headSha)}`);
      const qs = params.length ? `?${params.join('&')}` : '';
      const url = `${apiBase}/repos/${repo}/contents/${encPath}${qs}`;
      const res = await fetchWithTimeout(fetchFn, url);
      const obj = await readJson(res, 'mr-file-fetch-failed');
      const b64 = String(obj?.content || '').replace(/\s+/g, '');
      if (!b64) throw err('mr-file-fetch-failed');
      data = Buffer.from(b64, 'base64');
    }
    out.push({ rel, data });
  }
  return out;
}

// 从 Gitee/GitHub/GitLab 合并请求（MR/PR）链接获取其中变更的 US 方案文档。
export async function fetchMrDocs({ url, us, fetchFn = globalThis.fetch } = {}) {
  if (typeof fetchFn !== 'function') throw err('no-fetch');
  const mr = parseMergeUrl(url);
  if (!mr.number) throw err('bad-merge-url');
  const usName = String(us || '').trim();
  if (!usName) throw err('bad-us');
  let files = [];
  if (mr.provider === 'github') files = await fetchGithub(mr, usName, fetchFn);
  else if (mr.provider === 'gitlab') files = await fetchGitlab(mr, usName, fetchFn);
  else if (mr.provider === 'gitee') files = await fetchGitee(mr, usName, fetchFn);
  else throw err('unsupported-merge-url');
  if (!files.length) throw err('no-docs-in-mr');
  return { provider: mr.provider, host: mr.host, number: mr.number, files };
}
