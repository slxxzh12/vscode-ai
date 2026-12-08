import fs from 'node:fs';
import path from 'node:path';
import { spawn } from 'node:child_process';

const README_NAMES = ['README.md', 'README.zh-CN.md', 'readme.md'];
const DEFAULT_TIMEOUT = 5 * 60 * 1000;

// 只接受 http(s):// 与 git@host:owner/repo 形式的远端；拒绝本地路径、file://、ssh://、参数注入与 shell 字符。
const HTTP_RE = /^https?:\/\/[^\s]+$/i;
const SSH_RE = /^git@[A-Za-z0-9._-]+:[A-Za-z0-9._\/-]+(?:\.git)?$/i;
const BAD_CHARS_RE = /[\s;|&`$<>"']/;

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
  s = s.replace(/^[^@/]+@/, '');                            // 去掉 https 内嵌 userinfo
  s = s.replace(/\/+$/, '').replace(/\.git$/, '');
  return s;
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

// 读取 <base>/README.md、README.zh-CN.md、readme.md，返回 { file, url }。
export function detectReadmeRepoUrl(base) {
  const root = String(base || '').trim();
  if (!root) return null;
  for (const name of README_NAMES) {
    const file = path.join(root, name);
    let text;
    try {
      if (!fs.statSync(file).isFile()) continue;
      text = fs.readFileSync(file, 'utf8');
    } catch {
      continue;
    }
    return { file, url: pickFirstUrl(text) };
  }
  return null;
}

// 从任意 README 文本中提取第一个合法代码仓地址（供测试/复用）。
export function extractRepoUrl(text) {
  return pickFirstUrl(text);
}

function sanitize(text) {
  return String(text == null ? '' : text)
    .replace(/\/\/[^/@\s]+:[^/@\s]+@/g, '//***@')
    .trim();
}

function runGit(args, { cwd, timeoutMs = DEFAULT_TIMEOUT } = {}) {
  return new Promise((resolve) => {
    let child;
    try {
      child = spawn('git', args, {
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

async function gitOrigin(dir, git = runGit) {
  const r = await git(['-C', dir, 'remote', 'get-url', 'origin'], { timeoutMs: 15000 });
  return r.code === 0 ? r.stdout.trim() : '';
}

const BAD_MESSAGES = {
  'bad-base': 'base directory does not exist',
  'no-readme': 'README not found',
  'no-url': 'no code repo url found in README',
  'bad-url': 'invalid code repo url',
  'not-a-repo': 'target directory is not a git repo',
  'remote-mismatch': 'target git origin does not match code repo url',
  'clone-failed': 'git clone failed',
  'pull-failed': 'git pull failed',
};

function fail(error, extra = {}) {
  return { ok: false, error, message: extra.message || BAD_MESSAGES[error] || error, ...extra };
}

// 解析 README 识别代码仓地址并 clone/pull 到目标目录。
// layout: auto | subdir | root。git 可注入以便测试（默认 spawn('git', args)）。
export async function fetchCodeRepo(baseInput, { url, layout = 'auto', logger, timeoutMs = DEFAULT_TIMEOUT, git = runGit } = {}) {
  const raw = String(baseInput == null ? '' : baseInput).trim();
  if (!raw) return fail('bad-base');
  const base = path.resolve(raw);
  if (!isDir(base)) return fail('bad-base');

  const layoutInput = ['auto', 'subdir', 'root'].includes(layout) ? layout : 'auto';

  let repoUrl = '';
  let source = '';
  if (url != null && String(url).trim()) {
    repoUrl = validateRemoteUrl(url);
    if (!repoUrl) return fail('bad-url');
    source = 'manual';
  } else {
    const readme = detectReadmeRepoUrl(base);
    if (!readme) return fail('no-readme');
    if (!readme.url) return fail('no-url', { file: readme.file });
    repoUrl = readme.url;
    source = 'readme';
  }

  const codeDir = path.join(base, 'code');
  const codeIsRepo = await isGitRepo(codeDir, git);
  const rootIsRepo = await isGitRepo(base, git);
  const codeOrigin = codeIsRepo ? await gitOrigin(codeDir, git) : '';
  const rootOrigin = rootIsRepo ? await gitOrigin(base, git) : '';

  let targetLayout = layoutInput;
  if (layoutInput === 'auto') {
    if (codeIsRepo && isSameRemote(codeOrigin, repoUrl)) targetLayout = 'subdir';
    else if (rootIsRepo && isSameRemote(rootOrigin, repoUrl)) targetLayout = 'root';
    else targetLayout = 'subdir';
  }

  const target = targetLayout === 'root' ? base : codeDir;
  const result = (action, extra = {}) => ({
    ok: true,
    url: repoUrl,
    source,
    path: target,
    layout: targetLayout,
    action,
    message: null,
    ...extra,
  });

  if (targetLayout === 'root') {
    if (rootIsRepo) {
      if (!isSameRemote(rootOrigin, repoUrl)) return fail('remote-mismatch', { path: base, origin: rootOrigin });
      return pullOrExists(base, repoUrl, result, { logger, timeoutMs, git });
    }
    // 根目录布局、但 <base> 不是 git 仓库：仅允许空目录 clone，避免把代码混进已有文档根。
    if (!isEmptyDir(base)) return fail('not-a-repo', { path: base });
    const cloned = await git(['clone', '--', repoUrl, base], { timeoutMs });
    if (cloned.code !== 0) return fail('clone-failed', { path: base, message: sanitize(cloned.stderr) });
    return result('cloned');
  }

  // 子目录布局：<base>/code
  if (codeIsRepo) {
    if (!isSameRemote(codeOrigin, repoUrl)) return fail('remote-mismatch', { path: codeDir, origin: codeOrigin });
    return pullOrExists(codeDir, repoUrl, result, { logger, timeoutMs, git });
  }
  if (isDir(codeDir) && !isEmptyDir(codeDir)) return fail('not-a-repo', { path: codeDir });
  const cloned = await git(['clone', '--', repoUrl, codeDir], { timeoutMs });
  if (cloned.code !== 0) return fail('clone-failed', { path: codeDir, message: sanitize(cloned.stderr) });
  return result('cloned');
}

async function pullOrExists(dir, repoUrl, result, { logger, timeoutMs, git }) {
  const pulled = await git(['pull', '--ff-only'], { cwd: dir, timeoutMs });
  if (pulled.code !== 0) {
    const msg = sanitize(pulled.stderr).toLowerCase();
    // 无远端分支/离线等场景下不改动已有目录，标记为已存在而非报错。
    if (/no tracking|couldn't find remote ref|not currently on a branch|no such remote/.test(msg)) {
      return result('exists', { url: repoUrl });
    }
    return fail('pull-failed', { path: dir, message: sanitize(pulled.stderr) });
  }
  logger?.info?.(`code repo pulled: ${dir}`);
  return result('pulled');
}
