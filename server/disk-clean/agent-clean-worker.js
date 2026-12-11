import fs from 'node:fs';
import path from 'node:path';

// 由 server/disk-clean/agent-cleanup.js 通过子进程拉起：
//  - OpenCode/nga：删旧会话（级联 message/part/event/...）+ 清旧日志/缓存 + VACUUM
//  - Claude Code（claudecode/codeagentcli）：删 ~/.claude 下的旧历史/会话文件
// 结果/进度写回 job 目录，主进程轮询读取。

const CLAUDE_CLEAN_DIRS = ['projects', 'todos', 'shell-snapshots', 'statsig', 'backups', 'ide', 'sessions', 'file-history', 'plans', 'logs'];

const jobFile = process.argv[2];
const outDir = path.dirname(jobFile);
const progressFile = path.join(outDir, 'progress.json');
const resultFile = path.join(outDir, 'result.json');

function writeJson(file, value) {
  try {
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.writeFileSync(file, JSON.stringify(value), 'utf8');
  } catch { /* ignore */ }
}

const statSize = (file) => { try { return fs.statSync(file).size; } catch { return 0; } };

// 删除 dir 下 mtime 早于阈值的普通文件，返回 {files, bytes}。
function deleteOldFiles(dir, cutoffMs) {
  const out = { files: 0, bytes: 0 };
  const walk = (d) => {
    let entries;
    try { entries = fs.readdirSync(d, { withFileTypes: true }); } catch { return; }
    for (const e of entries) {
      const p = path.join(d, e.name);
      if (e.isDirectory()) { walk(p); continue; }
      if (!e.isFile()) continue;
      try {
        const st = fs.statSync(p);
        if (st.mtimeMs >= cutoffMs) continue;
        fs.unlinkSync(p);
        out.files += 1;
        out.bytes += st.size;
      } catch { /* ignore */ }
    }
  };
  walk(dir);
  return out;
}

// 递归删除空子目录（不删 root 本身）。
function removeEmptyDirs(root) {
  let entries;
  try { entries = fs.readdirSync(root, { withFileTypes: true }); } catch { return; }
  for (const e of entries) {
    if (!e.isDirectory()) continue;
    const p = path.join(root, e.name);
    removeEmptyDirs(p);
    try {
      if (fs.readdirSync(p).length === 0) fs.rmdirSync(p);
    } catch { /* ignore */ }
  }
}

function deleteSessionFiles(dir, ids) {
  const out = { files: 0, bytes: 0 };
  const base = path.join(dir, 'storage', 'session_diff');
  for (const id of ids) {
    for (const name of [`${id}.json`, `${id}`]) {
      const p = path.join(base, name);
      try {
        const st = fs.statSync(p);
        if (!st.isFile()) continue;
        fs.unlinkSync(p);
        out.files += 1;
        out.bytes += st.size;
      } catch { /* ignore */ }
    }
  }
  return out;
}

function tryExec(db, sql) {
  try { db.exec(sql); return true; } catch { return false; }
}

function cleanOpencodeDb(DatabaseSync, dbPath, cutoffMs, vacuum) {
  const before = statSize(dbPath);
  const result = { sessions: 0, ids: [], dbBefore: before, dbAfter: before, vacuum: 'skipped' };
  let db;
  try { db = new DatabaseSync(dbPath); } catch { return result; }
  try {
    const cutoff = Math.floor(Number(cutoffMs));
    if (!Number.isFinite(cutoff)) return result;
    tryExec(db, 'PRAGMA journal_mode=WAL');
    tryExec(db, 'DROP TABLE IF EXISTS temp._df_old');
    tryExec(db, `CREATE TEMP TABLE _df_old AS SELECT id FROM session WHERE time_updated < ${cutoff}`);
    result.ids = db.prepare('SELECT id FROM _df_old').all().map((r) => String(r.id));
    result.sessions = result.ids.length;
    if (result.sessions > 0) {
      tryExec(db, 'BEGIN');
      tryExec(db, 'DELETE FROM part WHERE session_id IN (SELECT id FROM _df_old)');
      tryExec(db, 'DELETE FROM message WHERE session_id IN (SELECT id FROM _df_old)');
      tryExec(db, 'DELETE FROM event WHERE aggregate_id IN (SELECT id FROM _df_old)');
      tryExec(db, 'DELETE FROM todo WHERE session_id IN (SELECT id FROM _df_old)');
      tryExec(db, 'DELETE FROM session_share WHERE session_id IN (SELECT id FROM _df_old)');
      tryExec(db, 'DELETE FROM session_context_epoch WHERE session_id IN (SELECT id FROM _df_old)');
      tryExec(db, 'DELETE FROM session_input WHERE session_id IN (SELECT id FROM _df_old)');
      tryExec(db, 'DELETE FROM session_message WHERE session_id IN (SELECT id FROM _df_old)');
      tryExec(db, 'DELETE FROM session WHERE id IN (SELECT id FROM _df_old)');
      tryExec(db, 'COMMIT');
    }
    tryExec(db, 'DROP TABLE IF EXISTS temp._df_old');
    tryExec(db, 'PRAGMA wal_checkpoint(TRUNCATE)');
    if (vacuum) {
      try { db.exec('VACUUM'); result.vacuum = 'ok'; }
      catch (e) { result.vacuum = `failed: ${String((e && e.message) || e)}`; }
    }
  } finally {
    try { db.close(); } catch { /* ignore */ }
  }
  result.dbAfter = statSize(dbPath);
  return result;
}

async function main() {
  let DatabaseSync;
  try { ({ DatabaseSync } = await import('node:sqlite')); }
  catch { DatabaseSync = null; }

  const spec = JSON.parse(fs.readFileSync(jobFile, 'utf8'));
  const { opencodeDirs = [], claudeDirs = [], cutoffMs, vacuum } = spec;
  writeJson(progressFile, { status: 'running', phase: 'start', removedSessions: 0, filesDeleted: 0, bytes: 0 });

  let removedSessions = 0;
  let filesDeleted = 0;
  let bytes = 0;
  const opencode = [];
  const claude = [];

  if (DatabaseSync) {
    for (const dir of opencodeDirs) {
      const dbPath = path.join(dir, 'opencode.db');
      let row = { path: dir, sessions: 0, dbBefore: 0, dbAfter: 0, files: 0, fileBytes: 0, vacuum: 'skipped' };
      let ids = [];
      if (fs.existsSync(dbPath)) {
        try {
          const r = cleanOpencodeDb(DatabaseSync, dbPath, cutoffMs, vacuum);
          ids = r.ids || [];
          row = { ...row, ...r, path: dir };
          delete row.ids;
        } catch (e) {
          row.vacuum = `error: ${String((e && e.message) || e)}`;
        }
      }
      let dirFiles = 0;
      let dirBytes = 0;
      const byId = deleteSessionFiles(dir, ids);
      dirFiles += byId.files;
      dirBytes += byId.bytes;
      for (const sub of ['log', 'tool-output', 'snapshot', path.join('storage', 'session_diff')]) {
        const r = deleteOldFiles(path.join(dir, sub), Number(cutoffMs));
        dirFiles += r.files;
        dirBytes += r.bytes;
      }
      row.files = dirFiles;
      row.fileBytes = dirBytes;
      removedSessions += Number(row.sessions) || 0;
      filesDeleted += dirFiles;
      bytes += dirBytes;
      opencode.push(row);
      writeJson(progressFile, { status: 'running', phase: 'opencode', removedSessions, filesDeleted, bytes });
    }
  }

  for (const dir of claudeDirs) {
    let dirFiles = 0;
    let dirBytes = 0;
    let dirSessions = 0;
    for (const sub of CLAUDE_CLEAN_DIRS) {
      const target = path.join(dir, sub);
      const before = countOldJsonl(target, Number(cutoffMs));
      const r = deleteOldFiles(target, Number(cutoffMs));
      dirFiles += r.files;
      dirBytes += r.bytes;
      dirSessions += before;
    }
    try {
      const hj = path.join(dir, 'history.jsonl');
      const st = fs.statSync(hj);
      if (st.mtimeMs < Number(cutoffMs)) { fs.unlinkSync(hj); dirFiles += 1; dirBytes += st.size; }
    } catch { /* ignore */ }
    try { removeEmptyDirs(path.join(dir, 'projects')); } catch { /* ignore */ }
    removedSessions += dirSessions;
    filesDeleted += dirFiles;
    bytes += dirBytes;
    claude.push({ path: dir, sessions: dirSessions, files: dirFiles, fileBytes: dirBytes });
    writeJson(progressFile, { status: 'running', phase: 'claude', removedSessions, filesDeleted, bytes });
  }

  writeJson(resultFile, { status: 'done', removedSessions, filesDeleted, bytes, opencode, claude });
}

// 统计将被删除的会话文件数（projects 下过期 .jsonl），仅用于展示。
function countOldJsonl(dir, cutoffMs) {
  let n = 0;
  const walk = (d) => {
    let entries;
    try { entries = fs.readdirSync(d, { withFileTypes: true }); } catch { return; }
    for (const e of entries) {
      const p = path.join(d, e.name);
      if (e.isDirectory()) { walk(p); continue; }
      if (!e.isFile() || !e.name.endsWith('.jsonl')) continue;
      try { if (fs.statSync(p).mtimeMs < cutoffMs) n += 1; } catch { /* ignore */ }
    }
  };
  walk(dir);
  return n;
}

main().catch((e) => writeJson(resultFile, { status: 'error', error: String((e && e.message) || e) }));
