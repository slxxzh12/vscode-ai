import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import crypto from 'node:crypto';
import { spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';

// Agent 历史数据清理：OpenCode / nga（同源，同一数据目录）+ Claude Code（claudecode / codeagentcli，同源 ~/.claude）。
// 只清理「历史/会话/日志」，不动配置、skills、agents、workflows 等资产。

const DEFAULT_DAYS = 60;
const MAX_DAYS = 3650;
const WORKER_PATH = fileURLToPath(new URL('./agent-clean-worker.js', import.meta.url));

// Claude Code 中可按时间清理的历史/会话目录（相对 ~/.claude）
export const CLAUDE_CLEAN_DIRS = ['projects', 'todos', 'shell-snapshots', 'statsig', 'backups', 'ide', 'sessions', 'file-history', 'plans', 'logs'];

export function clampDays(days) {
  const n = Math.floor(Number(days));
  if (!Number.isFinite(n) || n <= 0) return DEFAULT_DAYS;
  return Math.min(n, MAX_DAYS);
}

const isDir = (p) => { try { return fs.statSync(p).isDirectory(); } catch { return false; } };
const hasDb = (p) => { try { return fs.statSync(path.join(p, 'opencode.db')).isFile(); } catch { return false; } };
const statSize = (file) => { try { return fs.statSync(file).size; } catch { return 0; } };

function dirUsage(dir) {
  let bytes = 0;
  let files = 0;
  const walk = (d) => {
    let entries;
    try { entries = fs.readdirSync(d, { withFileTypes: true }); } catch { return; }
    for (const e of entries) {
      const p = path.join(d, e.name);
      if (e.isDirectory()) walk(p);
      else if (e.isFile()) { try { bytes += fs.statSync(p).size; files += 1; } catch { /* ignore */ } }
    }
  };
  walk(dir);
  return { bytes, files };
}

// ---- OpenCode / nga：全局（~/.local/share/opencode）+ 各端口调度用的 opencode-data ----
export function discoverOpencodeDirs({
  home = os.homedir(),
  xdgDataHome = process.env.XDG_DATA_HOME,
  dataHome = null,
} = {}) {
  const out = new Set();
  const add = (d) => { if (d && hasDb(d)) out.add(path.resolve(d)); };
  const candidates = [];
  if (xdgDataHome && String(xdgDataHome).trim()) candidates.push(path.join(String(xdgDataHome).trim(), 'opencode'));
  candidates.push(path.join(home, '.local', 'share', 'opencode'));
  for (const d of candidates) add(d);
  if (dataHome) {
    const portsRoot = path.join(dataHome, 'ports');
    let names = [];
    try { names = fs.readdirSync(portsRoot); } catch { names = []; }
    for (const name of names) {
      const base = path.join(portsRoot, name, 'opencode-data');
      add(base);
      add(path.join(base, 'opencode'));
    }
  }
  return [...out];
}

// ---- Claude Code（claudecode / codeagentcli）：~/.claude（可用 CLAUDE_CONFIG_DIR 覆盖）----
export function discoverClaudeDirs({ home = os.homedir(), configDir = process.env.CLAUDE_CONFIG_DIR } = {}) {
  const dirs = new Set();
  const add = (d) => { if (d && isDir(d)) dirs.add(path.resolve(d)); };
  add(configDir && String(configDir).trim() ? String(configDir).trim() : path.join(home, '.claude'));
  return [...dirs];
}

async function countOpencodeSessions(dbPath, cutoffMs) {
  let DatabaseSync;
  try { ({ DatabaseSync } = await import('node:sqlite')); } catch { return null; }
  let db;
  try { db = new DatabaseSync(dbPath, { readOnly: true }); } catch { return null; }
  try {
    const total = db.prepare('SELECT COUNT(*) AS c FROM session').get().c;
    const old = db.prepare('SELECT COUNT(*) AS c FROM session WHERE time_updated < ?').get(cutoffMs).c;
    return { total: Number(total) || 0, old: Number(old) || 0 };
  } catch {
    return null;
  } finally {
    try { db.close(); } catch { /* ignore */ }
  }
}

function claudeUsage(dir, cutoffMs) {
  let oldFiles = 0;
  let oldSessions = 0;
  let oldBytes = 0;
  const walk = (d, isProjects) => {
    let entries;
    try { entries = fs.readdirSync(d, { withFileTypes: true }); } catch { return; }
    for (const e of entries) {
      const p = path.join(d, e.name);
      if (e.isDirectory()) { walk(p, isProjects); continue; }
      if (!e.isFile()) continue;
      let st;
      try { st = fs.statSync(p); } catch { continue; }
      if (st.mtimeMs >= cutoffMs) continue;
      oldFiles += 1;
      oldBytes += st.size;
      if (isProjects && e.name.endsWith('.jsonl')) oldSessions += 1;
    }
  };
  for (const sub of CLAUDE_CLEAN_DIRS) walk(path.join(dir, sub), sub === 'projects');
  try {
    const st = fs.statSync(path.join(dir, 'history.jsonl'));
    if (st.mtimeMs < cutoffMs) { oldFiles += 1; oldBytes += st.size; }
  } catch { /* ignore */ }
  const total = CLAUDE_CLEAN_DIRS.reduce((s, sub) => s + dirUsage(path.join(dir, sub)).bytes, 0) + statSize(path.join(dir, 'history.jsonl'));
  return { oldFiles, oldSessions, oldBytes, totalBytes: total };
}

// 只读统计：按保留天数统计可回收的 OpenCode 会话/缓存与 Claude Code 历史。
export async function scanAgentData({ dataHome = null, home = os.homedir(), claudeDir = process.env.CLAUDE_CONFIG_DIR, opencodeDirs = null, claudeDirs = null, days = DEFAULT_DAYS, now = Date.now } = {}) {
  const ageDays = clampDays(days);
  const cutoffMs = now() - ageDays * 86400000;

  const ocDirs = Array.isArray(opencodeDirs) ? opencodeDirs : discoverOpencodeDirs({ home, dataHome });
  const opencodeRows = [];
  let ocOldSessions = 0;
  let ocReclaim = 0;
  for (const dir of ocDirs) {
    const dbPath = path.join(dir, 'opencode.db');
    const dbBytes = statSize(dbPath) + statSize(`${dbPath}-wal`);
    const logBytes = dirUsage(path.join(dir, 'log')).bytes;
    const cacheBytes = dirUsage(path.join(dir, 'tool-output')).bytes
      + dirUsage(path.join(dir, 'snapshot')).bytes
      + dirUsage(path.join(dir, 'storage', 'session_diff')).bytes;
    const counts = await countOpencodeSessions(dbPath, cutoffMs);
    const old = counts ? counts.old : 0;
    const reclaim = cacheBytes + (counts && counts.total > 0 ? Math.round(dbBytes * (old / counts.total)) : 0);
    opencodeRows.push({ path: dir, dbBytes, logBytes, cacheBytes, sessions: counts ? counts.total : null, oldSessions: counts ? counts.old : null });
    ocOldSessions += old;
    ocReclaim += reclaim;
  }

  const clDirs = Array.isArray(claudeDirs) ? claudeDirs : discoverClaudeDirs({ home, configDir: claudeDir });
  const claudeRows = [];
  let clOldSessions = 0;
  let clOldFiles = 0;
  let clReclaim = 0;
  for (const dir of clDirs) {
    const u = claudeUsage(dir, cutoffMs);
    claudeRows.push({ path: dir, totalBytes: u.totalBytes, oldFiles: u.oldFiles, oldSessions: u.oldSessions, reclaimBytes: u.oldBytes });
    clOldSessions += u.oldSessions;
    clOldFiles += u.oldFiles;
    clReclaim += u.oldBytes;
  }

  const tools = [];
  if (opencodeRows.length) tools.push({ id: 'opencode', dirs: opencodeRows, oldSessions: ocOldSessions, oldFiles: 0, reclaimBytes: ocReclaim });
  if (claudeRows.length) tools.push({ id: 'claude', dirs: claudeRows, oldSessions: clOldSessions, oldFiles: clOldFiles, reclaimBytes: clReclaim });

  return {
    days: ageDays,
    cutoffMs,
    tools,
    oldSessions: ocOldSessions + clOldSessions,
    oldFiles: clOldFiles,
    reclaimBytes: ocReclaim + clReclaim,
  };
}

// 后台清理任务：OpenCode 删旧会话（级联）+ VACUUM；Claude 删旧历史文件。重活放到独立子进程。
export function createAgentCleaner({
  jobsDir,
  workerPath = WORKER_PATH,
  nodePath = process.execPath,
  spawnFn = spawn,
  now = Date.now,
} = {}) {
  const jobs = new Map();

  function start({ opencodeDirs = [], claudeDirs = [], days = DEFAULT_DAYS, vacuum = true } = {}) {
    const oc = Array.isArray(opencodeDirs) ? opencodeDirs.filter((d) => isDir(d)) : [];
    const cl = Array.isArray(claudeDirs) ? claudeDirs.filter((d) => isDir(d)) : [];
    if (!oc.length && !cl.length) return { error: 'no_dirs' };
    const ageDays = clampDays(days);
    const jobId = crypto.randomUUID();
    const dir = path.join(jobsDir, jobId);
    fs.mkdirSync(dir, { recursive: true });
    const jobFile = path.join(dir, 'job.json');
    const spec = { opencodeDirs: oc, claudeDirs: cl, cutoffMs: now() - ageDays * 86400000, vacuum: vacuum !== false };
    fs.writeFileSync(jobFile, JSON.stringify(spec, null, 2), 'utf8');
    const state = { jobId, dir, startedAt: now(), childExit: null, child: null, cancelled: false };
    jobs.set(jobId, state);
    try {
      const child = spawnFn(nodePath, [workerPath, jobFile], { windowsHide: true, stdio: 'ignore' });
      state.child = child;
      child.on?.('exit', (code) => { state.childExit = code; });
    } catch (e) {
      fs.writeFileSync(path.join(dir, 'result.json'), JSON.stringify({ status: 'error', error: String((e && e.message) || e) }), 'utf8');
    }
    return { jobId };
  }

  function get(jobId) {
    const state = jobs.get(jobId);
    if (!state) return null;
    try {
      const result = JSON.parse(fs.readFileSync(path.join(state.dir, 'result.json'), 'utf8'));
      if (result.status !== 'running') return { ...result, jobId };
    } catch { /* not ready */ }
    if (state.cancelled) return { status: 'cancelled', jobId };
    try {
      const progress = JSON.parse(fs.readFileSync(path.join(state.dir, 'progress.json'), 'utf8'));
      return { ...progress, status: 'running', jobId };
    } catch { /* no progress yet */ }
    if (state.childExit !== null && state.childExit !== 0) {
      return { status: 'error', jobId, error: `worker exit ${state.childExit}` };
    }
    return { status: 'running', jobId };
  }

  // 中途停止：结束清理 worker 子进程。
  function stop(jobId) {
    const state = jobs.get(jobId);
    if (!state) return { error: 'not_found' };
    state.cancelled = true;
    try { state.child?.kill?.(); } catch { /* ignore */ }
    return { ok: true };
  }

  return { start, get, stop };
}
