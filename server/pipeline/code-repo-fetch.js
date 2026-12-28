import fs from 'node:fs';
import path from 'node:path';
import { spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { detectDocsDir } from './doc-defaults.js';

// 代码仓地址写在文档仓的 <docsDir>/readme.md（兼容 README.md / README.zh-CN.md）；
// <docsDir> 为 docs/doc/document/documents 中命中的目录，找不到回退 docs。
const README_NAMES = ['readme.md', 'README.md', 'README.zh-CN.md'];
const DEFAULT_TIMEOUT = 5 * 60 * 1000;

// 只接受 http(s):// 与 git@host:owner/repo 形式的远端；拒绝本地路径、file://、ssh://、参数注入与 shell 字符。
const HTTP_RE = /^https?:\/\/[^\s]+$/i;
const SSH_RE = /^git@[A-Za-z0-9._-]+:[A-Za-z0-9._\/-]+(?:\.git)?$/i;
const BAD_CHARS_RE = /[\s;|&`$<>"']/;
// 用于判断 README 里“像地址但都不合法”的情形（→ skipped bad-url）。
const URL_CANDIDATE_RE = /[a-z][a-z0-9+.-]*:\/\/[^\s)>\]"'`]+|git@[A-Za-z0-9._-]+:[^\s)>\]"'`]+/i;

export function validateRemoteUrl(raw) {
  const url = String(raw == null ? '' : raw).trim();
  if (!url || url.length > 2048) return '';
  if (url.startsWith('-')) return '';                       // 防止被当成 git 选项
  if (BAD_CHARS_RE.test(url)) return '';                    // shell 元字符/空白
  if (/^(?:file|ssh|git):\/\//i.test(url)) return '';       // 明确禁止的协议
  if (!HTTP_RE.test(url) && !SSH_RE.test(url)) return '';
  return url;
}

// 归一化远端地址用于比较：git@host:owner/repo 与 https://host/owner/repo(.git) 视为同一仓库。
export function normalizeRemote(url) {
  let s = String(url == null ? '' : url).trim().toLowerCase();
  if (!s) return '';
  s = s.replace(/^git@([^:]+):/, '$1/');
  s = s.replace(/^[a-z]+:\/\//, '');
  s = s.replace(/^[^@/]+@/, '');                            // 去 https 里嵌入 userinfo
  s = s.replace(/\/+$/, '').replace(/\.git$/, '');
  return s;
}

const BRANCH_RE = /^[A-Za-z0-9._/-]+$/;
export function normalizeBranch(raw) {
  const s = String(raw == null ? '' : raw).trim();
  if (!s || s.startsWith('-') || s.length > 120) return '';
  if (!BRANCH_RE.test(s) || s.includes('..')) return '';
  return s;
}

export async function getRepoGitInfo(dir, { git = runGit } = {}) {
  if (!isDir(dir)) return { isRepo: false, origin: '', branch: '' };
  const inside = await isGitRepo(dir, git);
  if (!inside) return { isRepo: false, origin: '', branch: '' };
  const origin = await gitOrigin(dir, git);
  const b = await git(['-C', dir, 'rev-parse', '--abbrev-ref', 'HEAD'], { timeoutMs: 15000 });
  let branch = b.code === 0 ? b.stdout.trim() : '';
  if (branch === 'HEAD') branch = '';
  return { isRepo: true, origin, branch: normalizeBranch(branch) };
}

function isSameRemote(a, b) {
  const na = normalizeRemote(a);
  const nb = normalizeRemote(b);
  return !!na && na === nb;
}

function isDir(p) {
  try { return fs.statSync(p).isDirectory(); } catch { return false; }
}

function isEmptyDir(p) {
  try { return fs.readdirSync(p).length === 0; } catch { return false; }
}

function pickFirstUrl(text) {
  const re = /https?:\/\/[^\s)>\]"'`]+|git@[A-Za-z0-9._-]+:[^\s)>\]"'`]+/gi;
  let m;
  while ((m = re.exec(String(text || '')))) {
    const url = validateRemoteUrl(m[0]);
    if (url) return url;
  }
  return '';
}

// 读取 <base>/<docsDir>/readme.md → README.md → README.zh-CN.md。
// 返回 { file, text, url, hasCandidate }：url 为第一个合法地址；hasCandidate 表示文中存在地址样式片段。
export function detectReadmeRepoUrl(base) {
  const root = String(base || '').trim();
  if (!root) return null;
  const docsDir = path.join(root, detectDocsDir(root));
  for (const name of README_NAMES) {
    const file = path.join(docsDir, name);
    let text;
    try {
      if (!fs.statSync(file).isFile()) continue;
      text = fs.readFileSync(file, 'utf8');
    } catch {
      continue;
    }
    const url = pickFirstUrl(text);
    return { file, text, url, hasCandidate: !url && URL_CANDIDATE_RE.test(text) };
  }
  return null;
}

// 从任意 README 文本中提取第一个合法代码仓地址（供测试/复用）。
export function extractRepoUrl(text) {
  return pickFirstUrl(text);
}

// 从任意 README 文本中提取全部合法代码仓地址（按 normalizeRemote 去重，保留首次出现的写法）。
export function extractRepoUrls(text) {
  const out = [];
  const seen = new Set();
  const re = /https?:\/\/[^\s)>\]"'`]+|git@[A-Za-z0-9._-]+:[^\s)>\]"'`]+/gi;
  let m;
  while ((m = re.exec(String(text || '')))) {
    const url = validateRemoteUrl(m[0]);
    if (!url) continue;
    const key = normalizeRemote(url);
    if (!key || seen.has(key)) continue;
    seen.add(key);
    out.push(url);
  }
  return out;
}

// 由远端地址推导安全的仓库目录名：取末段去 .git，仅保留 [A-Za-z0-9._-]，空则 'repo'。
export function deriveRepoName(url) {
  const raw = String(url == null ? '' : url).trim().replace(/[?#].*$/, '').replace(/\/+$/, '');
  let tail = '';
  if (/^git@[^:]+:/i.test(raw)) tail = raw.slice(raw.indexOf(':') + 1);
  else {
    try { tail = new URL(raw).pathname; } catch { tail = raw; }
  }
  tail = String(tail || '').split(/[\\/]/).filter(Boolean).pop() || '';
  tail = tail.replace(/\.git$/i, '');
  let name = tail.replace(/[^A-Za-z0-9._-]+/g, '-').replace(/^[.-]+/, '').replace(/[.-]+$/, '');
  if (!name || name === '.' || name === '..') name = 'repo';
  return name.slice(0, 80);
}

function sanitize(text) {
  return String(text == null ? '' : text)
    .replace(/\/\/[^/@\s]+:[^/@\s]+@/g, '//***@')
    .trim();
}

export function resolveGitCredentialsFile() {
  const roots = [];
  try { const explicit = String(process.env.DEVFLOW_ENV_DIR || '').trim(); if (explicit) roots.push(explicit); } catch { /* ignore */ }
  try { roots.push(process.cwd()); } catch { /* ignore */ }
  try { roots.push(path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..')); } catch { /* ignore */ }
  const seen = new Set();
  for (const root of roots) {
    const key = path.resolve(root).toLowerCase();
    if (seen.has(key)) continue;
    seen.add(key);
    const file = path.join(root, 'env', 'git-credentials');
    try { if (fs.statSync(file).isFile()) return file; } catch { /* try next root */ }
  }
  return '';
}

function runGit(args, { cwd, timeoutMs = DEFAULT_TIMEOUT } = {}) {
  return new Promise((resolve) => {
    let child;
    try {
      const credFile = resolveGitCredentialsFile();
      const gitArgs = credFile
        ? ['-c', 'credential.helper=', '-c', `credential.helper=store --file=${credFile.replace(/\\/g, '/')}`, ...args]
        : args;
      child = spawn('git', gitArgs, {
        cwd: cwd || process.cwd(),
        stdio: ['ignore', 'pipe', 'pipe'],
        windowsHide: true,
        env: { ...process.env, GIT_TERMINAL_PROMPT: '0' },
      });
    } catch (e) {
      return resolve({ code: -1, stdout: '', stderr: String((e && e.message) || e) });
    }
    let stdout = '';
    let stderr = '';
    const timer = timeoutMs > 0 ? setTimeout(() => { try { child.kill('SIGKILL'); } catch { /* ignore */ } }, timeoutMs) : null;
    child.stdout.on('data', (c) => { stdout += String(c); });
    child.stderr.on('data', (c) => { stderr += String(c); });
    child.on('error', (e) => {
      if (timer) clearTimeout(timer);
      resolve({ code: -1, stdout, stderr: String((e && e.message) || e) });
    });
    child.on('close', (code) => {
      if (timer) clearTimeout(timer);
      resolve({ code: code == null ? -1 : code, stdout, stderr });
    });
  });
}

async function isGitRepo(dir, git = runGit) {
  if (!isDir(dir)) return false;
  const r = await git(['-C', dir, 'rev-parse', '--git-dir'], { timeoutMs: 15000 });
  return r.code === 0;
}

function sameFsPath(a, b) {
  const norm = (p) => path.resolve(String(p || '')).replace(/\\/g, '/').replace(/\/+$/, '');
  const na = norm(a);
  const nb = norm(b);
  return process.platform === 'win32' ? na.toLowerCase() === nb.toLowerCase() : na === nb;
}

// 必须是仓库根目录本身：仅位于某个 git 仓库的子目录（如 <base>/code 位于 <base> 仓库内）不算。
async function isGitRepoRoot(dir, git = runGit) {
  if (!isDir(dir)) return false;
  const r = await git(['-C', dir, 'rev-parse', '--show-toplevel'], { timeoutMs: 15000 });
  if (r.code !== 0) return false;
  const top = String(r.stdout || '').trim();
  return !!top && sameFsPath(top, dir);
}

async function gitOrigin(dir, git = runGit) {
  const r = await git(['-C', dir, 'remote', 'get-url', 'origin'], { timeoutMs: 15000 });
  return r.code === 0 ? r.stdout.trim() : '';
}

const BAD_MESSAGES = {
  'bad-base': 'base directory does not exist',
  'bad-url': 'invalid code repo url',
  'not-a-repo': 'target directory is not a git repo',
  'remote-mismatch': 'target git origin does not match code repo url',
  'clone-failed': 'git clone failed',
  'pull-failed': 'git pull failed',
};

function fail(error, extra = {}) {
  return { ok: false, error, message: extra.message || BAD_MESSAGES[error] || error, ...extra };
}

async function pullOrExists(dir, result, { logger, timeoutMs, git }) {
  const pulled = await git(['pull', '--ff-only'], { cwd: dir, timeoutMs });
  if (pulled.code !== 0) {
    const msg = sanitize(pulled.stderr).toLowerCase();
    // 无远端分支/离线等场景下不改动已有目录，标记为已存在而非报错。
    if (/no tracking|couldn't find remote ref|not currently on a branch|no such remote/.test(msg)) {
      return result('exists');
    }
    return fail('pull-failed', { path: dir, message: sanitize(pulled.stderr) });
  }
  logger?.info?.(`code repo pulled: ${dir}`);
  return result('pulled');
}

// 解析 docs/readme.md 识别代码仓地址并 clone/pull 到目标目录。
// 初始化时先看外层目录是否已有代码：已有则复用（不 clone），没有才按 README 地址 clone 到 <base>/code。
// layout: auto | subdir | root。git 可注入以便测试（默认 spawn('git', args)）。
export async function fetchCodeRepo(baseInput, { url, layout = 'auto', logger, timeoutMs = DEFAULT_TIMEOUT, git = runGit } = {}) {
  const raw = String(baseInput == null ? '' : baseInput).trim();
  if (!raw) return fail('bad-base');
  const base = path.resolve(raw);
  if (!isDir(base)) return fail('bad-base');

  const layoutInput = ['auto', 'subdir', 'root'].includes(layout) ? layout : 'auto';

  // 1. 解析期望的代码仓地址：显式 url 优先，否则读 docs/readme.md。
  let repoUrl = '';
  let source = 'none';
  let readme = null;
  if (url != null && String(url).trim()) {
    repoUrl = validateRemoteUrl(url);
    if (!repoUrl) return fail('bad-url');
    source = 'manual';
  } else {
    readme = detectReadmeRepoUrl(base);
    if (readme && readme.url) { repoUrl = readme.url; source = 'readme'; }
    else source = readme ? 'readme' : 'none';
  }

  const codeDir = path.join(base, 'code');
  const codeIsRepo = await isGitRepoRoot(codeDir, git);
  const rootIsRepo = await isGitRepoRoot(base, git);
  const codeOrigin = codeIsRepo ? await gitOrigin(codeDir, git) : '';
  const rootOrigin = rootIsRepo ? await gitOrigin(base, git) : '';

  const result = (action, extra = {}) => ({
    ok: true,
    url: repoUrl || null,
    source,
    path: codeDir,
    layout: 'subdir',
    action,
    reason: null,
    message: null,
    ...extra,
  });
  const skipped = (reason, extra = {}) => result('skipped', { reason, ...extra });

  // 2. 外层已有代码（<base>/code 或 <base> 本身是 git 仓库）→ 不 clone，按 origin 复用。
  if (codeIsRepo || rootIsRepo) {
    let reuseLayout;
    if (layoutInput === 'subdir' && codeIsRepo) reuseLayout = 'subdir';
    else if (layoutInput === 'root' && rootIsRepo) reuseLayout = 'root';
    else if (layoutInput === 'auto') {
      if (codeIsRepo && isSameRemote(codeOrigin, repoUrl)) reuseLayout = 'subdir';
      else if (rootIsRepo && isSameRemote(rootOrigin, repoUrl)) reuseLayout = 'root';
      else reuseLayout = codeIsRepo ? 'subdir' : 'root';
    } else reuseLayout = codeIsRepo ? 'subdir' : 'root';

    const target = reuseLayout === 'root' ? base : codeDir;
    const targetOrigin = reuseLayout === 'root' ? rootOrigin : codeOrigin;
    // 没有文档地址时无法确认是否同一仓库：保守跳过，不覆盖（保持原行为）。
    if (!repoUrl) return skipped('has-code', { path: target, layout: reuseLayout });
    // origin 与文档地址不一致：不再跳过/报错，按本地已有 origin 继续 pull（不改写 remote），仅标记 mismatch。
    const originMismatch = !isSameRemote(targetOrigin, repoUrl);
    return pullOrExists(
      target,
      (action) => result(action, {
        path: target, layout: reuseLayout,
        originMismatch, origin: targetOrigin || null, expectedUrl: repoUrl,
      }),
      { logger, timeoutMs, git },
    );
  }

  // 3. 外层没有代码：需要 README 提供地址才 clone。
  if (!repoUrl) {
    if (!readme && source === 'none') return skipped('no-readme');
    if (readme && readme.hasCandidate) return skipped('bad-url');
    return skipped('no-url');
  }

  // 4. clone：根目录布局要求 <base> 为空；子目录布局 <base>/code 需不存在或为空。
  if (layoutInput === 'root') {
    if (!isEmptyDir(base)) return fail('not-a-repo', { path: base, layout: 'root' });
    const cloned = await git(['clone', '--', repoUrl, base], { timeoutMs });
    if (cloned.code !== 0) return fail('clone-failed', { path: base, layout: 'root', message: sanitize(cloned.stderr) });
    return result('cloned', { path: base, layout: 'root' });
  }
  if (isDir(codeDir) && !isEmptyDir(codeDir)) return fail('not-a-repo', { path: codeDir, layout: 'subdir' });
  const cloned = await git(['clone', '--', repoUrl, codeDir], { timeoutMs });
  if (cloned.code !== 0) return fail('clone-failed', { path: codeDir, message: sanitize(cloned.stderr) });
  return result('cloned');
}

// 多仓克隆/更新：逐个仓库落到 <base>/code/<仓库名>，返回逐仓结果（不因单仓失败中断）。
// 已存在同源 git 仓库 → pull --ff-only；origin 不匹配或非空非 git 目录 → skipped，不覆盖。
export async function fetchCodeRepos(baseInput, urls, { logger, timeoutMs = DEFAULT_TIMEOUT, git = runGit } = {}) {
  const raw = String(baseInput == null ? '' : baseInput).trim();
  if (!raw) return fail('bad-base');
  const base = path.resolve(raw);
  if (!isDir(base)) return fail('bad-base');

  const codeDir = path.join(base, 'code');
  if (fs.existsSync(codeDir) && !isDir(codeDir)) return fail('not-a-repo', { path: codeDir });

  const results = [];
  const seen = new Set();
  const usedNames = new Set();
  const list = Array.isArray(urls) ? urls : [];
  const entries = [];
  for (const item of list) {
    const url = validateRemoteUrl(item);
    if (!url) {
      entries.push({ bad: true, result: { url: String(item == null ? '' : item), name: null, path: null, action: 'skipped', reason: 'bad-url', error: null } });
      continue;
    }
    const key = normalizeRemote(url);
    if (!key || seen.has(key)) continue;
    seen.add(key);
    entries.push({ bad: false, url });
  }
  const planned = entries.filter((e) => !e.bad).map((e) => e.url);

  if (!planned.length) {
    for (const e of entries) if (e.bad) results.push(e.result);
    return { ok: true, codeDir, results, legacyCodeRepo: false };
  }

  try { fs.mkdirSync(codeDir, { recursive: true }); } catch (e) {
    return fail('not-a-repo', { path: codeDir, message: (e && e.message) || String(e) });
  }
  const legacyCodeRepo = await isGitRepoRoot(codeDir, git);

  for (const entry of entries) {
    if (entry.bad) { results.push(entry.result); continue; }
    const url = entry.url;
    const baseName = deriveRepoName(url);
    let name = baseName;
    for (let i = 2; usedNames.has(name.toLowerCase()); i++) name = `${baseName}-${i}`;
    usedNames.add(name.toLowerCase());
    const target = path.join(codeDir, name);
    const insideCode = path.relative(codeDir, target);
    if (!insideCode || insideCode.startsWith('..') || path.isAbsolute(insideCode)) {
      results.push({ url, name: null, path: null, action: 'skipped', reason: 'bad-url', error: null });
      continue;
    }

    if (fs.existsSync(target)) {
      if (!isDir(target)) {
        results.push({ url, name, path: target, action: 'skipped', reason: 'target-occupied', error: null });
        continue;
      }
      const targetIsRepo = await isGitRepoRoot(target, git);
      if (targetIsRepo) {
        const origin = await gitOrigin(target, git);
        if (!isSameRemote(origin, url)) {
          results.push({
            url, name, path: target, action: 'skipped', reason: 'origin-mismatch',
            originMismatch: true, origin: origin || null, error: null,
          });
          continue;
        }
        const pulled = await git(['pull', '--ff-only'], { cwd: target, timeoutMs });
        if (pulled.code === 0) {
          logger?.info?.(`code repo pulled: ${target}`);
          results.push({ url, name, path: target, action: 'pulled', reason: null, error: null });
        } else {
          const msg = sanitize(pulled.stderr).toLowerCase();
          if (/no tracking|couldn't find remote ref|not currently on a branch|no such remote/.test(msg)) {
            results.push({ url, name, path: target, action: 'exists', reason: null, error: null });
          } else {
            results.push({
              url, name, path: target, action: 'failed', reason: null,
              error: 'pull-failed', message: sanitize(pulled.stderr),
            });
          }
        }
        continue;
      }
      if (!isEmptyDir(target)) {
        results.push({ url, name, path: target, action: 'skipped', reason: 'target-occupied', error: null });
        continue;
      }
    }

    const cloned = await git(['clone', '--', url, target], { timeoutMs });
    if (cloned.code !== 0) {
      results.push({
        url, name, path: target, action: 'failed', reason: null,
        error: 'clone-failed', message: sanitize(cloned.stderr),
      });
      continue;
    }
    logger?.info?.(`code repo cloned: ${target}`);
    results.push({ url, name, path: target, action: 'cloned', reason: null, error: null });
  }

  return { ok: true, codeDir, results, legacyCodeRepo };
}

// 按用户确认的仓库列表（可选分支/目标目录）clone/pull：
// 目标目录必须位于 <base>/code 内；同源已有仓库按所选分支 fetch/checkout/pull；
// 非同源或占用目录跳过不覆盖；单仓失败继续其它仓。
export async function applyCodeRepos(baseInput, repos, { logger, timeoutMs = DEFAULT_TIMEOUT, git = runGit } = {}) {
  const raw = String(baseInput == null ? '' : baseInput).trim();
  if (!raw) return fail('bad-base');
  const base = path.resolve(raw);
  if (!isDir(base)) return fail('bad-base');
  const codeRoot = path.join(base, 'code');
  if (fs.existsSync(codeRoot) && !isDir(codeRoot)) return fail('not-a-repo', { path: codeRoot });
  try { fs.mkdirSync(codeRoot, { recursive: true }); } catch (e) {
    return fail('not-a-repo', { path: codeRoot, message: (e && e.message) || String(e) });
  }

  const results = [];
  const seen = new Set();
  const usedNames = new Set();
  const list = Array.isArray(repos) ? repos : [];
  for (const item of list) {
    if (!item || typeof item !== 'object') continue;
    if (item.enabled === false) continue;
    const rawUrl = String(item.url == null ? '' : item.url).trim();
    if (/^[a-z][a-z0-9+.-]*:\/\/[^/]*@/i.test(rawUrl)) {
      results.push({ url: rawUrl, name: null, branch: null, path: null, action: 'skipped', reason: 'bad-url', error: null });
      continue;
    }
    const url = validateRemoteUrl(rawUrl);
    if (!url) {
      results.push({ url: rawUrl, name: null, branch: null, path: null, action: 'skipped', reason: 'bad-url', error: null });
      continue;
    }
    const key = normalizeRemote(url);
    if (!key || seen.has(key)) continue;
    seen.add(key);

    const branch = normalizeBranch(item.branch);
    const baseName = deriveRepoName(url);
    const rawName = String(item.name == null ? '' : item.name).trim();
    const candidateName = /^[A-Za-z0-9._-]+$/.test(rawName) && rawName !== '.' && rawName !== '..' ? rawName.slice(0, 80) : baseName;
    let name = candidateName;
    for (let i = 2; usedNames.has(name.toLowerCase()); i++) name = `${candidateName}-${i}`;
    usedNames.add(name.toLowerCase());

    const defaultTarget = path.join(codeRoot, name);
    let target = defaultTarget;
    const rawTarget = String(item.targetDir == null ? '' : item.targetDir).trim();
    if (rawTarget) {
      const resolved = path.isAbsolute(rawTarget) ? path.resolve(rawTarget) : path.resolve(base, rawTarget);
      const rel = path.relative(codeRoot, resolved);
      if (rel && !rel.startsWith('..') && !path.isAbsolute(rel)) target = resolved;
    }

    const entry = (action, extra = {}) => ({
      url, name, branch: branch || null, path: target, action, reason: null, error: null, ...extra,
    });

    if (fs.existsSync(target)) {
      if (!isDir(target)) {
        results.push(entry('skipped', { reason: 'target-occupied' }));
        continue;
      }
      const targetIsRepo = await isGitRepoRoot(target, git);
      if (!targetIsRepo && !isEmptyDir(target)) {
        results.push(entry('skipped', { reason: 'target-occupied' }));
        continue;
      }
      if (targetIsRepo) {
        const origin = await gitOrigin(target, git);
        if (!isSameRemote(origin, url)) {
          results.push(entry('skipped', { reason: 'origin-mismatch', originMismatch: true, origin: origin || null }));
          continue;
        }
        let ok = true;
        let errMsg = '';
        if (branch) {
          const fetched = await git(['fetch', 'origin', branch], { cwd: target, timeoutMs });
          if (fetched.code !== 0) { ok = false; errMsg = sanitize(fetched.stderr); }
          if (ok) {
            const co = await git(['checkout', branch], { cwd: target, timeoutMs });
            if (co.code !== 0) { ok = false; errMsg = sanitize(co.stderr); }
          }
        }
        if (ok) {
          const pulled = await git(branch ? ['pull', '--ff-only', 'origin', branch] : ['pull', '--ff-only'], { cwd: target, timeoutMs });
          if (pulled.code !== 0) {
            const msg = sanitize(pulled.stderr).toLowerCase();
            if (!branch && /no tracking|couldn't find remote ref|not currently on a branch|no such remote/.test(msg)) {
              results.push(entry('exists'));
              continue;
            }
            ok = false; errMsg = sanitize(pulled.stderr);
          }
        }
        if (ok) {
          logger?.info?.(`code repo pulled: ${target}`);
          results.push(entry('pulled'));
        } else {
          results.push(entry('failed', { error: errMsg || 'pull-failed' }));
        }
        continue;
      }
    }

    try { fs.mkdirSync(path.dirname(target), { recursive: true }); } catch { /* clone 会报错 */ }
    const args = ['clone'];
    if (branch) args.push('-b', branch);
    args.push('--', url, target);
    const cloned = await git(args, { timeoutMs });
    if (cloned.code !== 0) {
      results.push(entry('failed', { error: sanitize(cloned.stderr) || 'clone-failed' }));
      continue;
    }
    logger?.info?.(`code repo cloned: ${target}`);
    results.push(entry('cloned'));
  }

  return { ok: true, codeDir: codeRoot, results };
}
