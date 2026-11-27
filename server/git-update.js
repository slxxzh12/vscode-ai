import fs from 'node:fs';
import { runGitRaw } from './git-log.js';

export const UPDATE_TIMEOUT_MS = 120 * 1000;
export const CHECK_TIMEOUT_MS = 15 * 1000;

// 逐目录更新：先确认是 git 工作树，再 git pull --ff-only 拉取最新提交。
// 遇到分叉时可选择自动 rebase：工作树必须干净，保留本地提交，冲突自动 --abort。
// 不做 reset/force；失败只返回该目录结果，不影响其它目录。
const DIVERGED_RE = /not possible to fast-forward|divergent branches|would be overwritten|need to specify how to reconcile/i;

async function autoRebaseDir(dir, runGit) {
  const status = await runGit(['-C', dir, 'status', '--porcelain'], { timeout: CHECK_TIMEOUT_MS });
  if (String(status || '').trim()) {
    return { ok: false, code: 'dirty-worktree', message: 'working tree has local changes; skip auto-rebase' };
  }
  const branchOut = await runGit(['-C', dir, 'rev-parse', '--abbrev-ref', 'HEAD'], { timeout: CHECK_TIMEOUT_MS });
  const branch = String(branchOut || '').trim();
  if (!branch || branch === 'HEAD') {
    return { ok: false, code: 'detached-head', message: 'HEAD is detached; skip auto-rebase' };
  }
  await runGit(['-C', dir, 'fetch', 'origin'], { timeout: UPDATE_TIMEOUT_MS });
  try {
    const out = await runGit(['-C', dir, 'rebase', `origin/${branch}`], { timeout: UPDATE_TIMEOUT_MS });
    return { ok: true, code: 'rebased', message: String(out || '').trim() || `rebased onto origin/${branch}` };
  } catch (e) {
    try { await runGit(['-C', dir, 'rebase', '--abort'], { timeout: CHECK_TIMEOUT_MS }); } catch { /* ignore */ }
    return { ok: false, code: 'rebase-conflict', message: String((e && e.message) || e) };
  }
}

export async function updateGitDirs(dirs, { runGit = runGitRaw, exists = fs.existsSync, autoRebase = false } = {}) {
  const list = [...new Set((Array.isArray(dirs) ? dirs : [])
    .map((d) => String(d || '').trim())
    .filter(Boolean))];
  const results = [];
  for (const dir of list) {
    if (!exists(dir)) {
      results.push({ dir, ok: false, code: 'not-found', message: 'directory not found' });
      continue;
    }
    try {
      await runGit(['-C', dir, 'rev-parse', '--is-inside-work-tree'], { timeout: CHECK_TIMEOUT_MS });
    } catch (e) {
      results.push({ dir, ok: false, code: 'not-a-repo', message: String((e && e.message) || e) });
      continue;
    }
    try {
      const out = await runGit(['-C', dir, 'pull', '--ff-only'], { timeout: UPDATE_TIMEOUT_MS });
      results.push({ dir, ok: true, code: 'ok', message: String(out || '').trim() });
    } catch (e) {
      const message = String((e && e.message) || e);
      if (autoRebase && DIVERGED_RE.test(message)) {
        try {
          results.push({ dir, ...(await autoRebaseDir(dir, runGit)) });
        } catch (re) {
          results.push({ dir, ok: false, code: (re && re.code) || 'git-failed', message: String((re && re.message) || re) });
        }
        continue;
      }
      results.push({ dir, ok: false, code: (e && e.code) || 'git-failed', message });
    }
  }
  return { results };
}
