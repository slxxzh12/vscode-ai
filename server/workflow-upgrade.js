// 工作流目录升级：备份 / 官方标记 / 非官方内容恢复。
// - 启动时给包内官方工作流目录打 void.done 标记；用户自建工作流不带该标记。
// - 版本升级时先备份 workflows / workflows_timer（按升级时间精确到秒命名，保留最近 5 个版本），
//   再用新包官方内容重建；随后把备份中非官方（无 void.done）的内容 copy 回来。
// - 从 2026-12-28 及更早版本升级（或备份中没有任何 void.done，视为首次升级）时不做数据迁移，直接丢弃旧数据。
import fs from 'node:fs';
import path from 'node:path';

export const OFFICIAL_MARKER = 'void.done';
export const BACKUP_KEEP = 5;
export const MIGRATION_AFTER_DATE = 20261228; // 仅晚于该日期的旧版本才做数据迁移

export function versionDateNumber(version) {
  const m = String(version || '').match(/(\d{8})/);
  return m ? Number(m[1]) : 0;
}

export function canMigrateFromVersion(version) {
  return versionDateNumber(version) > MIGRATION_AFTER_DATE;
}

export function isOfficialDir(dir) {
  try { return fs.existsSync(path.join(dir, OFFICIAL_MARKER)); } catch { return false; }
}

export function markOfficialDir(dir) {
  if (!dir) return false;
  try {
    fs.mkdirSync(dir, { recursive: true });
    const file = path.join(dir, OFFICIAL_MARKER);
    if (!fs.existsSync(file)) fs.writeFileSync(file, '', 'utf8');
    return true;
  } catch { return false; }
}

export function formatBackupStamp(ms = Date.now()) {
  const d = new Date(ms);
  const p = (n) => String(n).padStart(2, '0');
  return `${d.getFullYear()}${p(d.getMonth() + 1)}${p(d.getDate())}${p(d.getHours())}${p(d.getMinutes())}${p(d.getSeconds())}`;
}

function escapeRe(s) {
  return String(s).replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

export function listDirBackups(parent, base) {
  let names = [];
  try { names = fs.readdirSync(parent); } catch { return []; }
  const re = new RegExp(`^${escapeRe(base)}\\.bak-(\\d{14})(?:_(\\d+))?$`);
  return names.map((name) => {
    const m = String(name).match(re);
    if (!m) return null;
    return { name, path: path.join(parent, name), stamp: m[1], seq: Number(m[2] || 1) };
  }).filter(Boolean).sort((a, b) => a.stamp.localeCompare(b.stamp) || a.seq - b.seq);
}

export function pruneDirBackups(parent, base, keep = BACKUP_KEEP) {
  const list = listDirBackups(parent, base);
  if (list.length <= keep) return [];
  const removed = list.slice(0, list.length - keep);
  for (const item of removed) {
    try { fs.rmSync(item.path, { recursive: true, force: true }); } catch { /* ignore */ }
  }
  return removed.map((x) => x.name);
}

// 备份一个工作流目录到同级 <name>.bak-<YYYYMMDDHHmmss>；空目录/不存在不备份。保留最近 keep 个版本。
export function backupWorkflowDir(dir, { now = Date.now(), keep = BACKUP_KEEP } = {}) {
  if (!dir) return '';
  let entries = [];
  try { entries = fs.readdirSync(dir); } catch { return ''; }
  if (!entries.length) return '';
  const base = path.basename(dir);
  const parent = path.dirname(dir);
  const stamp = formatBackupStamp(now);
  let backup = path.join(parent, `${base}.bak-${stamp}`);
  let n = 2;
  while (fs.existsSync(backup)) {
    backup = path.join(parent, `${base}.bak-${stamp}_${n}`);
    n += 1;
  }
  fs.cpSync(dir, backup, { recursive: true });
  pruneDirBackups(parent, base, keep);
  return backup;
}

// 收集 root 下所有含 void.done 的目录（相对路径）。
export function findOfficialDirs(root) {
  const out = new Set();
  const walk = (dir, rel) => {
    let entries = [];
    try { entries = fs.readdirSync(dir, { withFileTypes: true }); } catch { return; }
    if (rel && entries.some((e) => e.isFile() && e.name === OFFICIAL_MARKER)) {
      out.add(rel);
      return;
    }
    for (const e of entries) {
      if (!e.isDirectory()) continue;
      walk(path.join(dir, e.name), rel ? path.join(rel, e.name) : e.name);
    }
  };
  walk(root, '');
  return out;
}

// 把备份目录中非官方（不在任何含 void.done 的目录内）的文件/目录 copy 到 targetDir。
// 备份中一个 void.done 都没有时返回 skipped（首次升级，不 copy 任何东西）。
export function restoreNonOfficial({ backupDir, targetDir }) {
  if (!backupDir || !fs.existsSync(backupDir)) return { copied: 0, official: 0, skipped: true };
  const official = findOfficialDirs(backupDir);
  if (!official.size) return { copied: 0, official: 0, skipped: true };
  const insideOfficial = (rel) => {
    for (const o of official) {
      if (rel === o || rel.startsWith(o + path.sep)) return true;
    }
    return false;
  };
  let copied = 0;
  const walk = (srcDir, rel) => {
    let entries = [];
    try { entries = fs.readdirSync(srcDir, { withFileTypes: true }); } catch { return; }
    for (const e of entries) {
      const childRel = rel ? path.join(rel, e.name) : e.name;
      if (insideOfficial(childRel)) continue;
      const from = path.join(srcDir, e.name);
      const to = path.join(targetDir, childRel);
      if (e.isDirectory()) {
        try { fs.mkdirSync(to, { recursive: true }); } catch { continue; }
        walk(from, childRel);
      } else if (e.isFile()) {
        try {
          fs.mkdirSync(path.dirname(to), { recursive: true });
          fs.copyFileSync(from, to);
          copied += 1;
        } catch { /* ignore single file failure */ }
      }
    }
  };
  try { fs.mkdirSync(targetDir, { recursive: true }); } catch { /* ignore */ }
  walk(backupDir, '');
  return { copied, official: official.size, skipped: false };
}
