import fs from 'node:fs';
import path from 'node:path';
import { runGitRaw } from '../git-log.js';

const SKIP_DIRS = new Set(['.git', 'node_modules']);

function isDir(p) {
  try { return fs.statSync(p).isDirectory(); } catch { return false; }
}

function newestFileMtime(dir, { limit = 20000 } = {}) {
  let max = 0;
  let count = 0;
  const stack = [dir];
  while (stack.length && count < limit) {
    const cur = stack.pop();
    let entries;
    try { entries = fs.readdirSync(cur, { withFileTypes: true }); } catch { continue; }
    for (const e of entries) {
      if (SKIP_DIRS.has(e.name)) continue;
      const full = path.join(cur, e.name);
      if (e.isDirectory()) { stack.push(full); continue; }
      if (!e.isFile()) continue;
      count += 1;
      if (count > limit) break;
      try {
        const st = fs.statSync(full);
        if (st.mtimeMs > max) max = st.mtimeMs;
      } catch { /* ignore */ }
    }
  }
  return max;
}

// 方案仓最新更新文档时间：优先取最新触及该目录的 git 提交时间，非 git 仓库回退文件最大 mtime。
export async function getSolutionLatest(dirInput, { git = runGitRaw } = {}) {
  const dir = String(dirInput || '').trim();
  if (!dir || !isDir(dir)) return { ok: false, error: 'bad-dir' };
  try {
    const out = await git(['-C', dir, 'log', '-1', '--format=%ct', '--', '.'], { timeout: 15000 });
    const first = String(out || '').trim().split(/\r?\n/)[0] || '';
    const sec = Number(first);
    if (Number.isFinite(sec) && sec > 0) {
      return { ok: true, dir, latestAt: sec * 1000, source: 'git' };
    }
  } catch { /* fall through to fs mtime */ }
  const ms = newestFileMtime(dir);
  return { ok: true, dir, latestAt: ms > 0 ? Math.round(ms) : 0, source: ms > 0 ? 'fs' : 'none' };
}
