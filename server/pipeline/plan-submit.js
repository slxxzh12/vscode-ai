import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import crypto from 'node:crypto';
import { spawn } from 'node:child_process';
import { branchFor, sanitizeBranchUser } from './us-git.js';
import { mergeUsBranch } from './us-merge.js';
import { normalizeUsDirName } from './plan-upload.js';
import { runGitRaw } from '../git-log.js';

function err(code, message) {
  const e = new Error(message || code);
  e.code = code;
  return e;
}

function git(cwd, args, { timeoutMs = 120000 } = {}) {
  return new Promise((resolve) => {
    let child;
    try {
      child = spawn('git', args, {
        cwd,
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
      resolve({ code: code ?? -1, stdout, stderr });
    });
  });
}

// 解析定时执行时间：支持本地时间「YYYY-MM-DD HH:mm[:ss]」「YYYY-MM-DDTHH:mm[:ss]」「YYYYMMDDHHmmss」与毫秒时间戳。
export function parseScheduleAt(raw) {
  if (raw == null || raw === '') return null;
  if (typeof raw === 'number') return Number.isFinite(raw) && raw > 0 ? Math.round(raw) : null;
  const s = String(raw).trim();
  if (!s) return null;
  if (/^\d{11,13}$/.test(s)) {
    const n = Number(s);
    if (Number.isFinite(n) && n > 1e11) return Math.round(n);
  }
  if (/^\d{12}$|^\d{14}$/.test(s)) {
    const pad = s.length === 12 ? `${s}00` : s;
    const m = pad.match(/^(\d{4})(\d{2})(\d{2})(\d{2})(\d{2})(\d{2})$/);
    if (m) {
      const d = new Date(Number(m[1]), Number(m[2]) - 1, Number(m[3]), Number(m[4]), Number(m[5]), Number(m[6]), 0);
      return Number.isFinite(d.getTime()) ? d.getTime() : null;
    }
  }
  const m = s.match(/^(\d{4})[-/](\d{1,2})[-/](\d{1,2})(?:[ T](\d{1,2}):(\d{2})(?::(\d{2}))?)?$/);
  if (m) {
    const y = Number(m[1]);
    const mo = Number(m[2]);
    const d = Number(m[3]);
    const hh = Number(m[4] ?? '0');
    const mi = Number(m[5] ?? '0');
    const ss = Number(m[6] ?? '0');
    if (mo < 1 || mo > 12 || d < 1 || d > 31 || hh > 23 || mi > 59 || ss > 59) return null;
    const dt = new Date(y, mo - 1, d, hh, mi, ss, 0);
    return Number.isFinite(dt.getTime()) ? dt.getTime() : null;
  }
  const t = Date.parse(s);
  return Number.isFinite(t) && t > 0 ? t : null;
}

// 把方案文档提交到文档仓的 feature/<工号> 分支，推送并发起合并请求（MR/PR）。
// 用临时 git worktree 操作，避免干扰文档仓当前工作区与未提交改动。
export async function commitPlanBranch({
  solutionDir, us, branchUser, base = 'master', provider = '', title = '', body = '', logger = console,
  merge = mergeUsBranch,
} = {}) {
  const root = String(solutionDir || '').trim();
  if (!root) throw err('bad-solution-dir');
  const usName = normalizeUsDirName(us);
  const user = sanitizeBranchUser(branchUser);
  const branch = branchFor(user);
  if (!branch) throw err('bad-branch-user');
  const srcDir = path.join(path.resolve(root), usName);
  let st = null;
  try { st = fs.statSync(srcDir); } catch { st = null; }
  if (!st || !st.isDirectory()) throw err('us-dir-missing');

  let repoRoot = '';
  try {
    repoRoot = String(await runGitRaw(['-C', root, 'rev-parse', '--show-toplevel'], { timeout: 15000 }) || '').trim();
  } catch { throw err('not-git-repo'); }
  if (!repoRoot) throw err('not-git-repo');
  const rel = path.relative(repoRoot, srcDir).split(path.sep).join('/');
  if (!rel || rel.startsWith('..')) throw err('bad-path');

  const fetched = await git(repoRoot, ['fetch', 'origin']);
  if (fetched.code !== 0) throw err('fetch-failed', fetched.stderr.trim());

  let baseRef = '';
  for (const ref of [`refs/remotes/origin/${base}`, `refs/heads/${base}`]) {
    const r = await git(repoRoot, ['show-ref', '--verify', '--quiet', ref]);
    if (r.code === 0) { baseRef = ref.startsWith('refs/remotes/') ? ref.slice('refs/remotes/'.length) : ref; break; }
  }
  if (!baseRef) {
    const r = await git(repoRoot, ['symbolic-ref', '--short', 'refs/remotes/origin/HEAD']);
    baseRef = r.code === 0 && r.stdout.trim() ? r.stdout.trim() : 'HEAD';
  }

  const cur = await git(repoRoot, ['rev-parse', '--abbrev-ref', 'HEAD']);
  const curBranch = cur.code === 0 ? cur.stdout.trim() : '';
  let workDir = repoRoot;
  let tmpWork = '';
  if (curBranch !== branch) {
    tmpWork = path.join(os.tmpdir(), `df-plan-wt-${crypto.randomUUID()}`);
    const localHas = await git(repoRoot, ['show-ref', '--verify', '--quiet', `refs/heads/${branch}`]);
    let added;
    if (localHas.code === 0) {
      added = await git(repoRoot, ['worktree', 'add', tmpWork, branch]);
    } else {
      const remoteHas = await git(repoRoot, ['show-ref', '--verify', '--quiet', `refs/remotes/origin/${branch}`]);
      added = remoteHas.code === 0
        ? await git(repoRoot, ['worktree', 'add', '-b', branch, tmpWork, `origin/${branch}`])
        : await git(repoRoot, ['worktree', 'add', '-b', branch, tmpWork, baseRef]);
    }
    if (added.code !== 0) throw err('worktree-failed', added.stderr.trim());
    workDir = tmpWork;
  }

  try {
    const dest = path.join(workDir, ...rel.split('/'));
    if (path.resolve(dest).toLowerCase() !== path.resolve(srcDir).toLowerCase()) {
      fs.rmSync(dest, { recursive: true, force: true });
      fs.mkdirSync(path.dirname(dest), { recursive: true });
      fs.cpSync(srcDir, dest, { recursive: true });
    }
    const addedFiles = await git(workDir, ['add', '--', rel]);
    if (addedFiles.code !== 0) throw err('git-add-failed', addedFiles.stderr.trim());
    const staged = await git(workDir, ['diff', '--cached', '--quiet']);
    if (staged.code !== 0) {
      const scope = usName.split('-')[0] || 'plan';
      const committed = await git(workDir, [
        '-c', `user.name=${user}`, '-c', `user.email=${user}@devflow.local`,
        'commit', '-m', `docs(${scope}): submit ${usName}`, '--', rel,
      ]);
      if (committed.code !== 0) throw err('git-commit-failed', committed.stderr.trim());
    }
    const head = await git(workDir, ['rev-parse', 'HEAD']);
    const commit = head.code === 0 ? head.stdout.trim() : '';
    const pushed = await git(workDir, ['push', '-u', 'origin', branch]);
    if (pushed.code !== 0) throw err('git-push-failed', pushed.stderr.trim());

    const merged = await merge({
      codeDir: repoRoot,
      branch,
      us: usName,
      base,
      title: title || `docs: ${usName}`,
      body: body || `US: ${usName}\nBranch: ${branch}\n`,
      autoMerge: false,
      provider: provider || 'auto',
      logger,
    });
    if (!merged || !merged.ok) {
      return { ok: false, branch, commit, merge: merged || null, error: (merged && merged.error) || 'merge-failed' };
    }
    return { ok: true, branch, commit, merge: merged, mergeUrl: merged.url || '' };
  } finally {
    if (tmpWork) {
      try { await git(repoRoot, ['worktree', 'remove', '--force', tmpWork]); } catch { /* ignore */ }
      try { fs.rmSync(tmpWork, { recursive: true, force: true }); } catch { /* ignore */ }
      try { await git(repoRoot, ['worktree', 'prune']); } catch { /* ignore */ }
    }
  }
}
