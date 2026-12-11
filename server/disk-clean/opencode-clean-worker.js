import fs from 'node:fs';
import path from 'node:path';

// 由 server/disk-clean/opencode.js 通过子进程拉起：删旧会话 + 清旧日志/缓存 + VACUUM。
// 结果/进度写回 job 目录，主进程轮询读取。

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

function tryExec(db, sql) {
  try { db.exec(sql); return true; } catch { return false; }
}

function cleanDb(DatabaseSync, dbPath, cutoffMs, vacuum) {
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
    const rows = db.prepare('SELECT id FROM _df_old').all();
    result.ids = rows.map((r) => String(r.id));
    result.sessions = result.ids.length;
    if (result.sessions > 0) {
      tryExec(db, 'BEGIN');
      // 会话内的所有附属数据一并删除（消息/分段/事件/待办/分享/输入/上下文），缺表/缺列的语句各自忽略。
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

// 按已删除的会话 id 精确删除会话专属文件（如 storage/session_diff/<id>.json）。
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

async function main() {
  let DatabaseSync;
  try { ({ DatabaseSync } = await import('node:sqlite')); }
  catch (e) { writeJson(resultFile, { status: 'error', error: `sqlite_unavailable: ${String((e && e.message) || e)}` }); return; }

  const spec = JSON.parse(fs.readFileSync(jobFile, 'utf8'));
  const { dirs = [], cutoffMs, vacuum } = spec;
  writeJson(progressFile, { status: 'running', phase: 'start', removedSessions: 0, filesDeleted: 0, bytes: 0 });

  let removedSessions = 0;
  let filesDeleted = 0;
  let bytes = 0;
  const perDir = [];

  for (const dir of dirs) {
    const dbPath = path.join(dir, 'opencode.db');
    let row = { path: dir, sessions: 0, dbBefore: 0, dbAfter: 0, files: 0, fileBytes: 0, vacuum: 'skipped' };
    let ids = [];
    if (fs.existsSync(dbPath)) {
      try {
        const dbResult = cleanDb(DatabaseSync, dbPath, cutoffMs, vacuum);
        ids = dbResult.ids || [];
        row = { ...row, ...dbResult, path: dir };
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
    perDir.push(row);
    writeJson(progressFile, { status: 'running', phase: 'dir', removedSessions, filesDeleted, bytes, dirs: perDir });
  }

  writeJson(resultFile, { status: 'done', removedSessions, filesDeleted, bytes, dirs: perDir });
}

main().catch((e) => writeJson(resultFile, { status: 'error', error: String((e && e.message) || e) }));
