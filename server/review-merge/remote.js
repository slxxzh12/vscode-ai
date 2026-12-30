import { spawn } from 'node:child_process';
import { resolveProviderToken } from '../pipeline/mr-docs.js';

function err(code, message) {
  const e = new Error(message || code);
  e.code = code;
  return e;
}

function providerByHost(host) {
  const h = String(host || '').toLowerCase();
  if (h.includes('github')) return 'github';
  if (h.includes('gitlab')) return 'gitlab';
  if (h.includes('gitee')) return 'gitee';
  return '';
}

export function parseRepoRemote(rawUrl) {
  const s = String(rawUrl || '').trim();
  if (!s) throw err('bad-remote-url');
  let host = '';
  let pathPart = '';
  let protocol = 'https:';
  const sshLike = s.match(/^(?:ssh:\/\/)?(?:[^@/]+@)?([^:/]+)[:/](.+)$/i);
  if (/^https?:\/\//i.test(s)) {
    let u;
    try { u = new URL(s); } catch { throw err('bad-remote-url'); }
    host = u.hostname;
    protocol = u.protocol;
    pathPart = u.pathname;
  } else if (sshLike) {
    host = sshLike[1];
    pathPart = sshLike[2];
  } else {
    throw err('bad-remote-url');
  }
  const segs = pathPart.replace(/^\/+|\/+$/g, '').split('/').filter(Boolean);
  if (segs.length < 2) throw err('bad-remote-url');
  const repo = segs[segs.length - 1].replace(/\.git$/i, '');
  const owner = segs.slice(0, -1).join('/');
  const provider = providerByHost(host);
  if (!provider) throw err('unsupported-provider');
  return { provider, host, protocol, owner, repo, repoPath: `${owner}/${repo}`, url: s };
}

function runGit(cwd, args, { timeoutMs = 30000 } = {}) {
  return new Promise((resolve) => {
    let child;
    try {
      child = spawn('git', args, { cwd, stdio: ['ignore', 'pipe', 'pipe'], windowsHide: true });
    } catch (e) {
      return resolve({ code: -1, stdout: '', stderr: String((e && e.message) || e) });
    }
    let stdout = '';
    let stderr = '';
    const timer = timeoutMs > 0 ? setTimeout(() => child.kill('SIGKILL'), timeoutMs) : null;
    child.stdout.on('data', (c) => { stdout += String(c); });
    child.stderr.on('data', (c) => { stderr += String(c); });
    child.on('error', (e) => {
      if (timer) clearTimeout(timer);
      resolve({ code: -1, stdout, stderr: String((e && e.message) || e) });
    });
    child.on('close', (code) => {
      if (timer) clearTimeout(timer);
      resolve({ code: code ?? -1, stdout, stderr });
    });
  });
}

export async function resolveRepoRemote({ repoDir, run = runGit } = {}) {
  const dir = String(repoDir || '').trim();
  if (!dir) return { error: 'bad-repo-dir' };
  const r = await run(dir, ['remote', 'get-url', 'origin']);
  if (!r || r.code !== 0 || !String(r.stdout || '').trim()) {
    return { error: 'no-origin', message: String((r && r.stderr) || '').trim().slice(0, 200) };
  }
  try {
    return { remote: parseRepoRemote(String(r.stdout).trim()) };
  } catch (e) {
    return { error: (e && e.code) || 'bad-remote-url', message: String((e && e.message) || e).slice(0, 200) };
  }
}

async function readJson(res, code) {
  if (!res || !res.ok) {
    const status = res && res.status;
    throw err(status === 401 || status === 403 ? 'api-auth-failed' : code);
  }
  try { return await res.json(); } catch { throw err('bad-json'); }
}

async function fetchWithTimeout(fetchFn, url, opts = {}, timeoutMs = 30000) {
  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), timeoutMs);
  try { return await fetchFn(url, { ...opts, signal: ctrl.signal }); } finally { clearTimeout(timer); }
}

function normalizeItem(provider, raw) {
  if (!raw || typeof raw !== 'object') return null;
  const number = String(raw.number ?? raw.iid ?? raw.id ?? '').trim();
  if (!number) return null;
  const merged = provider === 'gitee'
    ? (String(raw.state || '').toLowerCase() === 'merged' || !!raw.merged_at)
    : (String(raw.state || '').toLowerCase() === 'merged' || !!raw.merged_at);
  const stateRaw = String(raw.state || '').toLowerCase();
  const state = merged ? 'merged' : (stateRaw === 'open' || stateRaw === 'opened' ? 'open' : 'closed');
  if (state === 'closed') return null;
  const sourceBranch = String(
    raw.head?.ref ?? raw.source_branch ?? raw.head_branch ?? raw.head?.label ?? '',
  ).trim();
  const sourceSha = String(
    raw.head?.sha ?? raw.sha ?? raw.head_sha ?? raw.merge_commit_sha ?? '',
  ).trim();
  const baseBranch = String(
    raw.base?.ref ?? raw.target_branch ?? raw.base_branch ?? raw.base?.label ?? '',
  ).trim();
  let conflict = null;
  if (state === 'open') {
    const flag = raw.mergeable ?? raw.has_conflicts;
    if (provider === 'gitlab') conflict = raw.has_conflicts === true ? true : (raw.has_conflicts === false ? false : null);
    else if (flag === false) conflict = true;
    else if (flag === true) conflict = false;
  }
  return {
    key: `${provider}:${number}`,
    number,
    title: String(raw.title || raw.name || '').trim(),
    url: String(raw.html_url || raw.web_url || raw.url || '').trim(),
    state,
    mergedAt: String(raw.merged_at || raw.mergedAt || '').trim(),
    sourceBranch,
    sourceSha,
    targetBranch: baseBranch,
    conflict,
  };
}

async function listGithub({ remote, branch, token, fetchFn }) {
  const apiBase = remote.host === 'github.com' ? 'https://api.github.com' : `${remote.protocol}//${remote.host}/api/v3`;
  const headers = { Accept: 'application/vnd.github+json', 'User-Agent': 'devflow' };
  if (token) headers.Authorization = `Bearer ${token}`;
  const repo = `${remote.owner}/${remote.repo}`;
  const url = `${apiBase}/repos/${repo}/pulls?state=all&base=${encodeURIComponent(branch)}&sort=updated&direction=desc&per_page=50`;
  const list = await readJson(await fetchWithTimeout(fetchFn, url, { headers }), 'pr-list-failed');
  const rows = Array.isArray(list) ? list : [];
  const out = [];
  for (const pr of rows) {
    let item = pr;
    const normalized = normalizeItem('github', pr);
    if (normalized && normalized.state === 'open' && normalized.conflict == null && pr && pr.number) {
      try {
        const detail = await readJson(
          await fetchWithTimeout(fetchFn, `${apiBase}/repos/${repo}/pulls/${pr.number}`, { headers }),
          'pr-detail-failed',
        );
        item = { ...pr, mergeable: detail?.mergeable, head: detail?.head || pr.head, base: detail?.base || pr.base };
      } catch { /* keep list item */ }
    }
    const n = normalizeItem('github', item);
    if (n && (!n.targetBranch || n.targetBranch === branch)) out.push(n);
  }
  return out;
}

async function listGitlab({ remote, branch, token, fetchFn }) {
  const apiBase = `${remote.protocol}//${remote.host}/api/v4`;
  const headers = { Accept: 'application/json' };
  if (token) headers['PRIVATE-TOKEN'] = token;
  const project = encodeURIComponent(remote.repoPath || `${remote.owner}/${remote.repo}`);
  const url = `${apiBase}/projects/${project}/merge_requests?state=all&target_branch=${encodeURIComponent(branch)}&order_by=updated_at&sort=desc&per_page=50`;
  const list = await readJson(await fetchWithTimeout(fetchFn, url, { headers }), 'mr-list-failed');
  const rows = Array.isArray(list) ? list : [];
  const out = [];
  for (const mr of rows) {
    const n = normalizeItem('gitlab', { ...mr, web_url: mr.web_url || mr.webUrl });
    if (n && (!n.targetBranch || n.targetBranch === branch)) out.push(n);
  }
  return out;
}

async function listGitee({ remote, branch, token, fetchFn }) {
  const apiBase = `${remote.protocol}//${remote.host}/api/v5`;
  const repo = `${remote.owner}/${remote.repo}`;
  const params = [`state=all`, `base=${encodeURIComponent(branch)}`, 'per_page=50'];
  if (token) params.push(`access_token=${encodeURIComponent(token)}`);
  const url = `${apiBase}/repos/${repo}/pulls?${params.join('&')}`;
  const list = await readJson(await fetchWithTimeout(fetchFn, url, {}), 'pr-list-failed');
  const rows = Array.isArray(list) ? list : (Array.isArray(list?.items) ? list.items : []);
  const out = [];
  for (const pr of rows) {
    const n = normalizeItem('gitee', pr);
    if (n && (!n.targetBranch || n.targetBranch === branch)) out.push(n);
  }
  return out;
}

// 列出目标为 branch 的 open / merged 合并请求（closed 未合并的忽略）。
export async function listMergeRequests({
  remote, branch, fetchFn = globalThis.fetch, token = null, logger = console,
} = {}) {
  if (!remote || !remote.provider) return { items: [], error: 'bad-remote' };
  if (typeof fetchFn !== 'function') return { items: [], error: 'no-fetch' };
  const tk = token != null ? String(token).trim() : resolveProviderToken(remote.provider);
  try {
    if (remote.provider === 'github') return { items: await listGithub({ remote, branch, token: tk, fetchFn }) };
    if (remote.provider === 'gitlab') return { items: await listGitlab({ remote, branch, token: tk, fetchFn }) };
    if (remote.provider === 'gitee') return { items: await listGitee({ remote, branch, token: tk, fetchFn }) };
    return { items: [], error: 'unsupported-provider' };
  } catch (e) {
    logger?.warn?.('review-merge list requests failed', (e && e.message) || e);
    return { items: [], error: (e && e.code) || 'list-failed', message: String((e && e.message) || e).slice(0, 300) };
  }
}

export const __test = { runGit, normalizeItem, readJson };
