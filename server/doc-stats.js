import { runGitRaw } from './git-log.js';
import { usRefOfPath } from './pipeline/us-detect.js';

const DATE_RE = /^\d{4}-\d{2}-\d{2}$/;
const STATUS_MAP = { A: 'added', M: 'modified', D: 'deleted', R: 'renamed', C: 'modified', T: 'modified' };
const SKIP_NAMES = new Set(['.gitkeep', '.devflow-monitor.json']);
const MAX_COMMITS = 2000;

function err(code, message) {
  const e = new Error(message || code);
  e.code = code;
  return e;
}

// 解析 `git log --name-status --pretty=format:@@%x01...` 输出。
export function parseNameStatus(out) {
  const commits = [];
  let cur = null;
  for (const line of String(out || '').split('\n')) {
    if (!line) continue;
    if (line.startsWith('@@')) {
      const p = line.split('\x01');
      const hash = p[1] || '';
      cur = {
        hash, short: hash.slice(0, 7), author: p[2] || '', email: p[3] || '',
        date: p[4] || '', subject: p.slice(5).join('\x01'), files: [],
      };
      commits.push(cur);
      continue;
    }
    if (!cur) continue;
    const m = line.match(/^([AMDRTC])\d*\t(.*)$/);
    if (!m) continue;
    const status = STATUS_MAP[m[1]];
    const rest = m[2];
    let path = rest;
    let oldPath = null;
    if ((m[1] === 'R' || m[1] === 'C') && rest.includes('\t')) {
      const i = rest.indexOf('\t');
      oldPath = rest.slice(0, i);
      path = rest.slice(i + 1);
    }
    cur.files.push({ status, path, ...(oldPath ? { oldPath } : {}) });
  }
  return commits;
}

function baseName(p) {
  const s = String(p || '').split(/[\\/]/);
  return s[s.length - 1] || '';
}

async function collectCategory({ key, dir, kind, since, until, runGit }) {
  const out = await runGit([
    '-C', dir, '-c', 'core.quotepath=false', 'log',
    `--since=${since}T00:00:00`, `--until=${until}T23:59:59`, '--no-merges', '-M', '--relative',
    '--name-status', '--pretty=format:@@%x01%H%x01%an%x01%ae%x01%aI%x01%s', '--', '.',
  ], { timeout: 30000 });
  const parsed = parseNameStatus(out);
  const commits = parsed.slice(0, MAX_COMMITS).map((c) => ({
    category: key, hash: c.hash, short: c.short, author: c.author, email: c.email, date: c.date, subject: c.subject,
    files: c.files.map((f) => ({ path: f.path, status: f.status })),
  }));
  const entries = [];
  const seen = new Set();
  // git 默认新→旧，反转成时间正序，取条目「首次新增」提交的作者/时间。
  for (const c of [...commits].reverse()) {
    for (const f of c.files) {
      if (f.status !== 'added') continue;
      if (SKIP_NAMES.has(baseName(f.path))) continue;
      let entry = f.path;
      let isVersion = false;
      if (kind === 'version') {
        const ref = usRefOfPath(f.path);
        if (!ref) continue;
        entry = ref;
        isVersion = true;
      }
      if (seen.has(entry)) continue;
      seen.add(entry);
      entries.push({ category: key, entry, isVersion, date: c.date, author: c.author, email: c.email });
    }
  }
  return { entries, commits, truncated: parsed.length > MAX_COMMITS };
}

export async function collectDocStats({ since, until, categories, runGit = runGitRaw } = {}) {
  if (!DATE_RE.test(since || '') || !DATE_RE.test(until || '')) throw err('bad-date');
  if (since > until) throw err('bad-range');
  const list = Array.isArray(categories) ? categories : [];
  const cats = [];
  const entries = [];
  const commits = [];
  for (const c of list) {
    const key = String((c && c.key) || '');
    const dir = String((c && c.dir) || '').trim();
    if (!key || !dir) continue;
    const kind = (c && c.kind) === 'version' ? 'version' : 'files';
    try {
      const r = await collectCategory({ key, dir, kind, since, until, runGit });
      cats.push({ key, dir, ok: true, ...(r.truncated ? { truncated: true } : {}) });
      entries.push(...r.entries);
      commits.push(...r.commits);
    } catch (e) {
      cats.push({ key, dir, ok: false, error: (e && e.code) || (e && e.message) || 'failed' });
    }
  }
  return { range: { since, until }, categories: cats, entries, commits };
}
