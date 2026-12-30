import fs from 'node:fs';
import path from 'node:path';
import { readGiteeReleaseIni } from './us-merge.js';
import { getRepoGitInfo, normalizeRemote } from './code-repo-fetch.js';
import { t } from '../i18n.js';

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

// 判断 MR 链接属于文档仓还是代码仓：比较 MR 的仓库标识与 codeDir/solutionDir 的 git origin。
// 命中 codeDir → 'code'；命中 solutionDir → 'docs'；都不命中回退 'docs'（保持现有行为）。
export async function classifyMergeRepo({ url, solutionDir = '', codeDir = '', getInfo = getRepoGitInfo } = {}) {
  const mr = parseMergeUrl(url);
  if (!mr.number) throw err('bad-merge-url');
  const mrKey = normalizeRemote(`https://${mr.host}/${mr.repoPath}`);
  const originKeyOf = async (dir) => {
    const d = String(dir || '').trim();
    if (!d) return '';
    try {
      const info = await getInfo(d);
      return normalizeRemote((info && info.origin) || '');
    } catch { return ''; }
  };
  const codeKey = await originKeyOf(codeDir);
  if (mrKey && codeKey && mrKey === codeKey) return { kind: 'code', provider: mr.provider, host: mr.host, number: mr.number, mr };
  const docKey = await originKeyOf(solutionDir);
  if (mrKey && docKey && mrKey === docKey) return { kind: 'docs', provider: mr.provider, host: mr.host, number: mr.number, mr };
  return { kind: 'docs', provider: mr.provider, host: mr.host, number: mr.number, mr };
}

function countDiffLines(diff) {
  let additions = 0;
  let deletions = 0;
  for (const line of String(diff || '').split(/\r?\n/)) {
    if (line.startsWith('+++') || line.startsWith('---')) continue;
    if (line.startsWith('+')) additions += 1;
    else if (line.startsWith('-')) deletions += 1;
  }
  return { additions, deletions };
}

async function fetchGithubChanges(mr, metaOnly, fetchFn) {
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
    if (!filePath) continue;
    const status = String(row?.status || 'modified');
    const item = {
      path: filePath, status: status === 'removed' ? 'removed' : status,
      additions: Number(row?.additions) || 0, deletions: Number(row?.deletions) || 0,
      data: null,
    };
    if (!metaOnly && item.status !== 'removed') {
      const encPath = filePath.split('/').map((x) => encodeURIComponent(x)).join('/');
      const rawBase = mr.host === 'github.com'
        ? `https://raw.githubusercontent.com/${repo}/${encodeURIComponent(headSha)}`
        : `${mr.protocol}//${mr.host}/raw/${repo}/${encodeURIComponent(headSha)}`;
      const res = await fetchWithTimeout(fetchFn, `${rawBase}/${encPath}`, { headers: token ? { Authorization: `Bearer ${token}` } : {} });
      if (res && res.ok) item.data = Buffer.from(await res.arrayBuffer());
      else item.error = 'mr-file-fetch-failed';
    }
    out.push(item);
  }
  return out;
}

async function fetchGitlabChanges(mr, metaOnly, fetchFn) {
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
    if (!filePath) continue;
    const removed = !!ch?.deleted_file;
    const status = removed ? 'removed' : (ch?.new_file ? 'added' : (ch?.renamed_file ? 'renamed' : 'modified'));
    const { additions, deletions } = countDiffLines(ch?.diff);
    const item = { path: filePath, status, additions, deletions, data: null };
    if (!metaOnly && !removed) {
      const encPath = encodeURIComponent(filePath);
      const url = `${apiBase}/projects/${enc}/repository/files/${encPath}/raw${headSha ? `?ref=${encodeURIComponent(headSha)}` : ''}`;
      const res = await fetchWithTimeout(fetchFn, url, { headers });
      if (res && res.ok) item.data = Buffer.from(await res.arrayBuffer());
      else item.error = 'mr-file-fetch-failed';
    }
    out.push(item);
  }
  return out;
}

async function fetchGiteeChanges(mr, metaOnly, fetchFn) {
  const token = tokenFor('gitee');
  const apiBase = `${mr.protocol}//${mr.host}/api/v5`;
  const repo = `${mr.owner}/${mr.repo}`;
  const q = token ? `?access_token=${encodeURIComponent(token)}` : '';
  const prRes = await fetchWithTimeout(fetchFn, `${apiBase}/repos/${repo}/pulls/${mr.number}${q}`);
  const pr = await readJson(prRes, 'mr-fetch-failed');
  const headSha = String(pr?.head?.sha || pr?.head_sha || '');
  const filesRes = await fetchWithTimeout(fetchFn, `${apiBase}/repos/${repo}/pulls/${mr.number}/files${q}`);
  const rawFiles = await readJson(filesRes, 'mr-fetch-failed');
  const rows = Array.isArray(rawFiles) ? rawFiles : (Array.isArray(rawFiles?.files) ? rawFiles.files : []);
  const out = [];
  for (const row of rows) {
    const filePath = String(row?.filename || row?.new_path || row?.path || '');
    if (!filePath) continue;
    const rawStatus = String(row?.status || 'modified');
    const removed = /^(removed|deleted)$/i.test(rawStatus);
    const item = {
      path: filePath, status: removed ? 'removed' : rawStatus,
      additions: Number(row?.additions) || 0, deletions: Number(row?.deletions) || 0,
      data: null,
    };
    if (!metaOnly && !removed) {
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
        if (res && res.ok) {
          const obj = await res.json().catch(() => null);
          const b64 = String(obj?.content || '').replace(/\s+/g, '');
          if (b64) data = Buffer.from(b64, 'base64');
        }
      }
      if (data) item.data = data;
      else item.error = 'mr-file-fetch-failed';
    }
    out.push(item);
  }
  return out;
}

// 抓取 MR 全部变更文件（不按 US 过滤）：metaOnly=true 只取清单元数据，否则同时下载完整新版本全文。
export async function fetchMrChanges({ url, fetchFn = globalThis.fetch, metaOnly = false } = {}) {
  if (typeof fetchFn !== 'function') throw err('no-fetch');
  const mr = parseMergeUrl(url);
  if (!mr.number) throw err('bad-merge-url');
  let files = [];
  if (mr.provider === 'github') files = await fetchGithubChanges(mr, metaOnly, fetchFn);
  else if (mr.provider === 'gitlab') files = await fetchGitlabChanges(mr, metaOnly, fetchFn);
  else if (mr.provider === 'gitee') files = await fetchGiteeChanges(mr, metaOnly, fetchFn);
  else throw err('unsupported-merge-url');
  if (!files.length) throw err('no-files-in-mr');
  return { provider: mr.provider, host: mr.host, number: mr.number, files };
}

export const MR_DIFF_DIR_NAME = 'mr-diff';
const MR_DIFF_MAX_FILE_BYTES = 5 * 1024 * 1024;
const MR_DIFF_MAX_TOTAL_BYTES = 50 * 1024 * 1024;
const MR_DIFF_MAX_FILES = 200;

function safeRelPath(raw) {
  const rel = String(raw || '').replace(/\\/g, '/').replace(/^\/+/, '');
  if (!rel || rel.includes('\0')) throw err('bad-path');
  const segs = rel.split('/');
  if (segs.some((s) => !s || s === '.' || s === '..')) throw err('bad-path');
  return rel;
}

function escapeCell(v) {
  return String(v ?? '').replace(/\|/g, '\\|').replace(/\r?\n/g, ' ');
}

// 把 MR 变更文件全文写入 workflowDir/mr-diff/<仓库相对路径>，并生成 MANIFEST.md。
export function writeMrDiffFiles({ workflowDir, files = [] } = {}) {
  const root = String(workflowDir || '').trim();
  if (!root) throw err('bad-workflow-dir');
  let st = null;
  try { st = fs.statSync(root); } catch { st = null; }
  if (!st || !st.isDirectory()) throw err('bad-workflow-dir');
  const absRoot = path.resolve(root);
  const diffDir = path.resolve(absRoot, MR_DIFF_DIR_NAME);
  if (!(diffDir === absRoot || diffDir.startsWith(absRoot + path.sep))) throw err('bad-path');
  const list = Array.isArray(files) ? files.slice(0, MR_DIFF_MAX_FILES) : [];
  fs.mkdirSync(diffDir, { recursive: true });
  let written = 0;
  let totalBytes = 0;
  const rows = [];
  for (const f of list) {
    const rel = safeRelPath(f?.path || f?.rel || '');
    const status = String(f?.status || 'modified');
    const additions = Number(f?.additions) || 0;
    const deletions = Number(f?.deletions) || 0;
    const data = Buffer.isBuffer(f?.data) ? f.data : null;
    let wrote = '';
    if (status === 'removed') wrote = t('mr_diff.manifest.wrote_removed');
    else if (!data) wrote = t('mr_diff.manifest.wrote_nodata');
    else if (data.length > MR_DIFF_MAX_FILE_BYTES) wrote = t('mr_diff.manifest.wrote_too_large');
    else if (totalBytes + data.length > MR_DIFF_MAX_TOTAL_BYTES) wrote = t('mr_diff.manifest.wrote_total_limit');
    else {
      const out = path.resolve(diffDir, rel);
      if (!(out === diffDir || out.startsWith(diffDir + path.sep))) throw err('bad-path');
      fs.mkdirSync(path.dirname(out), { recursive: true });
      fs.writeFileSync(out, data);
      written += 1;
      totalBytes += data.length;
      wrote = t('mr_diff.manifest.wrote_ok');
    }
    rows.push({ rel, status, additions, deletions, wrote });
  }
  const lines = [
    `# ${t('mr_diff.manifest.title')}`,
    '',
    `- ${t('mr_diff.manifest.total', { n: rows.length })}`,
    `- ${t('mr_diff.manifest.written_count', { n: written })}`,
    `- ${t('mr_diff.manifest.dir', { dir: MR_DIFF_DIR_NAME })}`,
    '',
    `| ${t('mr_diff.manifest.col_path')} | ${t('mr_diff.manifest.col_status')} | ${t('mr_diff.manifest.col_lines')} | ${t('mr_diff.manifest.col_written')} |`,
    '| --- | --- | --- | --- |',
    ...rows.map((r) => `| ${escapeCell(r.rel)} | ${escapeCell(r.status)} | +${r.additions} / -${r.deletions} | ${escapeCell(r.wrote)} |`),
    '',
  ];
  const manifestPath = path.join(diffDir, 'MANIFEST.md');
  fs.writeFileSync(manifestPath, lines.join('\n'), 'utf8');
  return { dir: diffDir, rel: MR_DIFF_DIR_NAME, files: rows.length, written, manifest: manifestPath };
}
