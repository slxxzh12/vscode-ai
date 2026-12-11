import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import crypto from 'node:crypto';
import { spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const DEFAULT_DAYS = 60;
const MAX_DAYS = 3650;
const WORKER_PATH = fileURLToPath(new URL('./opencode-clean-worker.js', import.meta.url));

export function clampDays(days) {
  const n = Math.floor(Number(days));
  if (!Number.isFinite(n) || n <= 0) return DEFAULT_DAYS;
  return Math.min(n, MAX_DAYS);
}

const isDir = (p) => { try { return fs.statSync(p).isDirectory(); } catch { return false; } };
const hasDb = (p) => { try { return fs.statSync(path.join(p, 'opencode.db')).isFile(); } catch { return false; } };

// 找出本机所有 opencode 数据目录：全局（~/.local/share/opencode）+ 各端口调度用的
// <数据目录>/ports/<端口>/opencode-data(/opencode)。只收录其中确实存在 opencode.db 的目录。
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

function statSize(file) { try { return fs.statSync(file).size; } catch { return 0; } }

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

async function countSessions(dbPath, cutoffMs) {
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

// 只读统计：各目录 DB/日志/缓存占用，以及早于阈值（默认 60 天）的会话数。
export async function scanOpencode({ dirs = [], days = DEFAULT_DAYS, now = Date.now } = {}) {
  const ageDays = clampDays(days);
  const cutoffMs = now() - ageDays * 86400000;
  const rows = [];
  let totalOld = 0;
  let totalDb = 0;
  let totalCache = 0;
  for (const dir of dirs || []) {
    const dbPath = path.join(dir, 'opencode.db');
    const dbBytes = statSize(dbPath) + statSize(`${dbPath}-wal`);
    const logBytes = dirUsage(path.join(dir, 'log')).bytes;
    const cacheBytes = dirUsage(path.join(dir, 'tool-output')).bytes
      + dirUsage(path.join(dir, 'snapshot')).bytes
      + dirUsage(path.join(dir, 'storage', 'session_diff')).bytes;
    const counts = await countSessions(dbPath, cutoffMs);
    rows.push({
      path: dir,
      dbBytes,
      logBytes,
      cacheBytes,
      sessions: counts ? counts.total : null,
      oldSessions: counts ? counts.old : null,
    });
    totalOld += counts ? counts.old : 0;
    totalDb += dbBytes;
    totalCache += logBytes + cacheBytes;
  }
  return { days: ageDays, cutoffMs, dirs: rows, totalOldSessions: totalOld, totalDbBytes: totalDb, totalCacheBytes: totalCache };
}

// 后台清理任务：删库内旧会话（级联 message/part/event/todo）+ 清旧日志/缓存 + VACUUM。
// VACUUM 可能耗时较久，放到独立子进程里跑，避免阻塞服务主线程。
export function createOpencodeCleaner({
  jobsDir,
  workerPath = WORKER_PATH,
  nodePath = process.execPath,
  spawnFn = spawn,
  now = Date.now,
} = {}) {
  const jobs = new Map();

  function start({ dirs = [], days = DEFAULT_DAYS, vacuum = true } = {}) {
    const list = Array.isArray(dirs) ? dirs.filter((d) => isDir(d)) : [];
    if (!list.length) return { error: 'no_dirs' };
    const ageDays = clampDays(days);
    const jobId = crypto.randomUUID();
    const dir = path.join(jobsDir, jobId);
    fs.mkdirSync(dir, { recursive: true });
    const jobFile = path.join(dir, 'job.json');
    const spec = { dirs: list, cutoffMs: now() - ageDays * 86400000, vacuum: vacuum !== false };
    fs.writeFileSync(jobFile, JSON.stringify(spec, null, 2), 'utf8');
    const state = { jobId, dir, startedAt: now(), childExit: null };
    jobs.set(jobId, state);
    try {
      const child = spawnFn(nodePath, [workerPath, jobFile], { windowsHide: true, stdio: 'ignore' });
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
    try {
      const progress = JSON.parse(fs.readFileSync(path.join(state.dir, 'progress.json'), 'utf8'));
      return { ...progress, status: 'running', jobId };
    } catch { /* no progress yet */ }
    if (state.childExit !== null && state.childExit !== 0) {
      return { status: 'error', jobId, error: `worker exit ${state.childExit}` };
    }
    return { status: 'running', jobId };
  }

  return { start, get };
}
