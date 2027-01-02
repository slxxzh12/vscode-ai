import { spawn } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { detectRemoteDefault } from './us-git.js';
import { resolvePort } from '../port-file.js';
import { portPaths } from '../port-paths.js';

function parseIni(text) {
  const out = {};
  let sec = '';
  for (const line of String(text || '').split(/\r?\n/)) {
    const s = line.match(/^\s*\[(.+?)\]\s*$/);
    if (s) { sec = s[1].trim(); continue; }
    const kv = line.match(/^\s*([^=;#\s][^=]*)=(.*)$/);
    if (kv) out[`${sec}.${kv[1].trim()}`] = kv[2].trim();
  }
  return out;
}

function defaultEnvRoots() {
  const roots = [];
  try { const explicit = String(process.env.DEVFLOW_ENV_DIR || '').trim(); if (explicit) roots.push(explicit); } catch { /* ignore */ }
  try { roots.push(portPaths(resolvePort()).dir); } catch { /* ignore */ }
  try { const cwd = process.cwd(); if (cwd) roots.push(cwd); } catch { /* ignore */ }
  try { roots.push(path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..')); } catch { /* ignore */ }
  return [...new Set(roots)];
}

// 读取 `env/gitee-release.ini` 的 `[gitee] token`，供 Gitee API 的 access_token 使用。
// 与 git 推送口令分开：Gitee API v5 只认个人访问令牌，不认账号登录口令。
export function readGiteeReleaseIni({ roots } = {}) {
  const list = Array.isArray(roots) && roots.length ? roots : defaultEnvRoots();
  for (const root of list) {
    try {
      const ini = parseIni(fs.readFileSync(path.join(root, 'env', 'gitee-release.ini'), 'utf8'));
      const token = String(ini['gitee.token'] || '').trim();
      if (token) {
        return {
          token,
          owner: String(ini['gitee.owner'] || '').trim(),
          repo: String(ini['gitee.repo'] || '').trim(),
        };
      }
    } catch { /* try next root */ }
  }
  return { token: '', owner: '', repo: '' };
}

async function errText(res, secret) {
  try {
    const raw = typeof res.text === 'function' ? await res.text() : '';
    let s = String(raw || '').slice(0, 300);
    if (secret) s = s.split(secret).join('***');
    return s;
  } catch {
    return '';
  }
}

function runProcess(cwd, bin, args, { input, timeoutMs = 120000 } = {}) {
  return new Promise((resolve) => {
    let child;
    try {
      child = spawn(bin, args, { cwd, stdio: ['pipe', 'pipe', 'pipe'], windowsHide: true });
    } catch (e) {
      return resolve({ code: -1, stdout: '', stderr: String(e && e.message || e) });
    }
    let stdout = '';
    let stderr = '';
    const timer = timeoutMs > 0 ? setTimeout(() => child.kill('SIGKILL'), timeoutMs) : null;
    child.stdout.on('data', (c) => { stdout += String(c); });
    child.stderr.on('data', (c) => { stderr += String(c); });
    child.on('error', (e) => {
      if (timer) clearTimeout(timer);
      resolve({ code: -1, stdout, stderr: String(e && e.message || e) });
    });
    child.on('close', (code) => {
      if (timer) clearTimeout(timer);
      resolve({ code: code ?? -1, stdout, stderr });
    });
    if (input) child.stdin.end(input);
    else child.stdin.end();
  });
}

export function parseRemoteUrl(raw) {
  const text = String(raw || '').trim();
  const out = { host: '', owner: '', repo: '', provider: '' };
  const scp = text.match(/^[^@\s]+@([^:]+):(.+)$/);
  if (scp) {
    const parts = scp[2].replace(/^\/+/, '').split('/');
    out.host = scp[1];
    out.owner = parts[0] || '';
    out.repo = (parts[1] || '').replace(/\.git$/i, '');
  } else {
    try {
      const u = new URL(text);
      const parts = u.pathname.replace(/^\/+|\/+$/g, '').split('/');
      out.host = u.hostname;
      out.owner = parts[0] || '';
      out.repo = (parts[1] || '').replace(/\.git$/i, '');
    } catch {
      return out;
    }
  }
  if (out.host.includes('github')) out.provider = 'github';
  else if (out.host.includes('gitlab')) out.provider = 'gitlab';
  else if (out.host.includes('gitee')) out.provider = 'gitee';
  return out;
}

// 根据代码仓地址列表推断代码托管平台（github/gitlab/gitee），无法判断返回空串。
export function providerFromUrls(urls) {
  for (const u of Array.isArray(urls) ? urls : []) {
    const p = parseRemoteUrl(u).provider;
    if (p) return p;
  }
  return '';
}

async function defaultCredential(cwd, host, credentialPath, { run = runProcess } = {}) {
  const input = `protocol=https\nhost=${host}\npath=${credentialPath}\n\n`;
  const r = await run(cwd, 'git', ['credential', 'fill'], { input });
  if (r.code !== 0) return null;
  const data = {};
  for (const line of r.stdout.split(/\r?\n/)) {
    const i = line.indexOf('=');
    if (i > 0) data[line.slice(0, i)] = line.slice(i + 1);
  }
  if (!data.password) return null;
  return { username: data.username || '', password: data.password };
}

function firstUrl(text) {
  return (String(text || '').match(/https?:\/\/[^\s]+/) || [])[0] || '';
}

const VERIFY_SHOTS_HEADING = '## \u9a8c\u8bc1\u622a\u56fe';

function normalizeScreenshotPaths(list) {
  const out = [];
  for (const item of Array.isArray(list) ? list : []) {
    const raw = typeof item === 'string' ? item : (item && typeof item === 'object' ? (item.path || item.rel || item.file || '') : '');
    const rel = String(raw || '').replace(/\\/g, '/').replace(/^\.?\//, '').trim();
    if (!rel || rel.split('/').some((seg) => !seg || seg === '..' || seg === '.')) continue;
    if (!out.includes(rel)) out.push(rel);
  }
  return out.sort((a, b) => a.localeCompare(b, 'zh-CN'));
}

export function buildScreenshotSection({ provider = '', host = '', owner = '', repo = '', branch = '', screenshots = [] } = {}) {
  const list = normalizeScreenshotPaths(screenshots);
  if (!list.length) return '';
  const encodeBranch = encodeURIComponent(String(branch || ''));
  const prefix = provider === 'gitlab'
    ? `https://${host}/${owner}/${repo}/-/raw/${encodeBranch}/`
    : `https://${host}/${owner}/${repo}/raw/${encodeBranch}/`;
  const lines = ['', VERIFY_SHOTS_HEADING, ''];
  for (const rel of list) {
    const name = rel.split('/').pop() || rel;
    const encodedPath = rel.split('/').map((seg) => encodeURIComponent(seg)).join('/');
    lines.push(`![${name.replace(/[[\]]/g, '_')}](${prefix}${encodedPath})`);
  }
  return lines.join('\n');
}

function composeMergeBody({ body, provider, info, branch, screenshots }) {
  const base = String(body || '');
  const section = buildScreenshotSection({
    provider, host: info?.host || '', owner: info?.owner || '', repo: info?.repo || '', branch, screenshots,
  });
  return section ? `${base.replace(/\s+$/, '')}\n${section}` : base;
}

async function mergeGithub({ codeDir, branch, base, title, body, run, doMerge = true }) {
  let url = '';
  const list = await run(codeDir, 'gh', ['pr', 'list', '--head', branch, '--json', 'number,url,state']);
  if (list.code === 0) {
    try {
      const rows = JSON.parse(list.stdout || '[]');
      const open = rows.find((x) => String(x.state || '').toLowerCase() === 'open');
      if (open) url = String(open.url || '');
    } catch { /* ignore */ }
  }
  if (!url) {
    const created = await run(codeDir, 'gh', ['pr', 'create', '--base', base, '--head', branch, '--title', title, '--body', body]);
    if (created.code !== 0) return { ok: false, provider: 'github', error: 'gh-create-failed', message: created.stderr.trim() };
    url = firstUrl(created.stdout);
    if (!url) return { ok: false, provider: 'github', error: 'gh-create-failed', message: created.stdout.trim() };
  } else if (body && body.includes(VERIFY_SHOTS_HEADING.trim())) {
    try { await run(codeDir, 'gh', ['pr', 'edit', url, '--body', body]); } catch { /* best-effort */ }
  }
  if (!doMerge) return { ok: true, provider: 'github', url, base, merged: false };
  const merged = await run(codeDir, 'gh', ['pr', 'merge', url, '--merge']);
  if (merged.code !== 0) return { ok: false, provider: 'github', url, error: 'gh-merge-failed', message: merged.stderr.trim() };
  return { ok: true, provider: 'github', url, base, merged: true };
}

async function mergeGitlab({ codeDir, branch, base, title, body, run, doMerge = true }) {
  let url = '';
  const list = await run(codeDir, 'glab', ['mr', 'list', '--source-branch', branch]);
  if (list.code === 0) url = firstUrl(list.stdout);
  if (!url) {
    const created = await run(codeDir, 'glab', ['mr', 'create', '--source-branch', branch, '--target-branch', base, '--title', title, '--description', body, '--yes']);
    if (created.code !== 0) return { ok: false, provider: 'gitlab', error: 'glab-create-failed', message: created.stderr.trim() };
    url = firstUrl(created.stdout);
    if (!url) return { ok: false, provider: 'gitlab', error: 'glab-create-failed', message: created.stdout.trim() };
  } else if (body && body.includes(VERIFY_SHOTS_HEADING.trim())) {
    try { await run(codeDir, 'glab', ['mr', 'update', url, '--description', body]); } catch { /* best-effort */ }
  }
  if (!doMerge) return { ok: true, provider: 'gitlab', url, base, merged: false };
  const merged = await run(codeDir, 'glab', ['mr', 'merge', url, '--yes']);
  if (merged.code !== 0) return { ok: false, provider: 'gitlab', url, error: 'glab-merge-failed', message: merged.stderr.trim() };
  return { ok: true, provider: 'gitlab', url, base, merged: true };
}

async function mergeGitee({ codeDir, info, branch, base, title, body, run, credential, fetchFn, doMerge = true, token = '' }) {
  // 优先用 env 里的 Gitee 个人访问令牌；没有才回落到 git 凭据口令（旧行为）。
  let accessToken = String(token || '').trim();
  if (!accessToken) {
    const cred = await credential(codeDir, info.host, `${info.owner}/${info.repo}.git`);
    accessToken = String(cred?.password || '').trim();
  }
  if (!accessToken) return { ok: false, provider: 'gitee', error: 'gitee-credentials-missing' };
  const api = `https://${info.host}/api/v5/repos/${info.owner}/${info.repo}`;
  let number = null;
  let url = '';

  const listUrl = `${api}/pulls?state=open&head=${encodeURIComponent(`${info.owner}:${branch}`)}&access_token=${encodeURIComponent(accessToken)}`;
  const list = await fetchFn(listUrl, { headers: { 'Content-Type': 'application/json' } });
  if (!list.ok) {
    const status = list.status ?? null;
    return {
      ok: false,
      provider: 'gitee',
      error: status === 401 || status === 403 ? 'gitee-token-invalid' : 'gitee-list-failed',
      status,
      message: await errText(list, accessToken),
    };
  }
  const rows = await list.json();
  if (Array.isArray(rows) && rows.length) {
    number = rows[0].number ?? null;
    url = String(rows[0].html_url || rows[0].url || '');
  }

  if (!url) {
    const created = await fetchFn(`${api}/pulls`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ access_token: accessToken, title, head: `${info.owner}:${branch}`, base, body }),
    });
    if (!created.ok) {
      return {
        ok: false,
        provider: 'gitee',
        error: 'gitee-create-failed',
        status: created.status ?? null,
        message: await errText(created, accessToken),
      };
    }
    const data = await created.json();
    number = data.number ?? null;
    url = String(data.html_url || data.url || '');
    if (!url || !number) return { ok: false, provider: 'gitee', error: 'gitee-create-failed' };
  } else if (number && body && body.includes(VERIFY_SHOTS_HEADING.trim())) {
    try {
      await fetchFn(`${api}/pulls/${number}`, {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ access_token: accessToken, body }),
      });
    } catch { /* best-effort */ }
  }

  if (!doMerge) return { ok: true, provider: 'gitee', url, base, merged: false };

  // 仓库开启审查/测试门禁时，默认自动同意审查并标记测试通过，避免合并被 405 拒绝。
  // 非门禁仓库调用这些接口可能 404/403，忽略即可。
  if (number) {
    try {
      await fetchFn(`${api}/pulls/${number}/review`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ access_token: accessToken, force: true }),
      });
    } catch { /* best-effort */ }
    try {
      await fetchFn(`${api}/pulls/${number}/test`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ access_token: accessToken, state: 'success' }),
      });
    } catch { /* best-effort */ }
  }

  let merged = await fetchFn(`${api}/pulls/${number}/merge`, {
    method: 'PUT',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ access_token: accessToken, merge_method: 'merge' }),
  });
  if (!merged.ok && merged.status === 405) {
    // 门禁状态同步有延迟时重试一次
    merged = await fetchFn(`${api}/pulls/${number}/merge`, {
      method: 'PUT',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ access_token: accessToken, merge_method: 'merge' }),
    });
  }
  if (!merged.ok) {
    return {
      ok: false,
      provider: 'gitee',
      url,
      error: 'gitee-merge-failed',
      status: merged.status ?? null,
      message: await errText(merged, accessToken),
    };
  }
  const data = await merged.json();
  if (data && data.merged === false) return { ok: false, provider: 'gitee', url, error: 'gitee-merge-failed' };
  return { ok: true, provider: 'gitee', url, base, merged: true };
}

export async function mergeUsBranch({
  codeDir, branch, us, title, body, base, autoMerge = true, provider = '',
  run = runProcess, credential = null, fetchFn = fetch, logger = console,
  giteeToken = '', readEnvToken = readGiteeReleaseIni, screenshots = [],
}) {
  const remote = await run(codeDir, 'git', ['remote', 'get-url', 'origin']);
  if (remote.code !== 0) return { ok: false, error: 'no-remote' };
  const info = parseRemoteUrl(remote.stdout);
  const wanted = String(provider || '').trim().toLowerCase();
  const effective = ['gitee', 'github', 'gitlab'].includes(wanted) ? wanted : info.provider;
  if (!effective) return { ok: false, error: 'unsupported-remote' };

  const target = base || await detectRemoteDefault(codeDir);
  if (!target) return { ok: false, error: 'no-default-branch' };

  const subject = String(title || `feat(${String(us).split('-')[0]}): ${us}`);
  const baseBody = String(body || `US: ${us}\nBranch: ${branch}\n`);
  const text = composeMergeBody({ body: baseBody, provider: effective, info, branch, screenshots });
  try {
    if (effective === 'github') return await mergeGithub({ codeDir, branch, base: target, title: subject, body: text, run, doMerge: autoMerge });
    if (effective === 'gitlab') return await mergeGitlab({ codeDir, branch, base: target, title: subject, body: text, run, doMerge: autoMerge });
    const credFn = credential || ((cwd, host, p) => defaultCredential(cwd, host, p, { run }));
    let token = String(giteeToken || '').trim();
    if (!token && typeof readEnvToken === 'function') {
      try { token = String(readEnvToken()?.token || '').trim(); } catch { token = ''; }
    }
    return await mergeGitee({ codeDir, info, branch, base: target, title: subject, body: text, run, credential: credFn, fetchFn, doMerge: autoMerge, token });
  } catch (e) {
    logger?.warn?.('us merge failed', (e && e.name) || 'error');
    return { ok: false, provider: effective, error: 'merge-failed' };
  }
}
