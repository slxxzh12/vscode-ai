#!/usr/bin/env node
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawnSync, spawn } from 'node:child_process';

const ROOTS = ['D:\\soft\\void-ai-server', 'D:\\soft\\void-ai-client'];
const DIST_DIR = 'D:\\root\\devflow\\devflow\\dist-portable';
const TARGET_NAME = 'void-ai-windows-x64';

function log(msg) { console.log(msg); }

function listEntries(root) {
  try { return fs.readdirSync(root, { withFileTypes: true }); } catch { return []; }
}

function voidAiEntries(root) {
  return listEntries(root).filter((e) => e.name.startsWith('void-ai'));
}

function removePath(p) {
  for (let i = 0; i < 5; i += 1) {
    try {
      if (!fs.existsSync(p)) return true;
      fs.rmSync(p, { recursive: true, force: true });
      if (!fs.existsSync(p)) return true;
    } catch { /* retry */ }
    const end = Date.now() + 500;
    while (Date.now() < end) { /* wait handle release */ }
  }
  return !fs.existsSync(p);
}

function runStopBats(root) {
  let count = 0;
  for (const e of voidAiEntries(root)) {
    if (!e.isDirectory()) continue;
    const dir = path.join(root, e.name);
    const bat = path.join(dir, 'stop.bat');
    if (!fs.existsSync(bat)) continue;
    log(`STOP: ${bat}`);
    const r = spawnSync('cmd.exe', ['/c', 'stop.bat'], { cwd: dir, windowsHide: true, timeout: 60000, encoding: 'utf8' });
    if (r.stdout) process.stdout.write(r.stdout);
    if (r.stderr) process.stderr.write(r.stderr);
    count += 1;
  }
  if (!count) log(`NO_STOP_BAT: ${root}`);
  return count;
}

function deleteVoidAi(root) {
  for (const e of voidAiEntries(root)) {
    const full = path.join(root, e.name);
    const ok = removePath(full);
    log(`${ok ? 'DELETED' : 'DELETE_FAILED'}: ${full}`);
  }
}

function backupData(root) {
  // 优先 root\data，其次旧 void-ai* 目录里的 data
  const candidates = [];
  const rootData = path.join(root, 'data');
  if (fs.existsSync(rootData) && fs.statSync(rootData).isDirectory()) candidates.push(rootData);
  for (const e of voidAiEntries(root)) {
    if (!e.isDirectory()) continue;
    const d = path.join(root, e.name, 'data');
    if (fs.existsSync(d) && fs.statSync(d).isDirectory()) candidates.push(d);
  }
  if (!candidates.length) return '';
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'void-verify-data-'));
  const backup = path.join(tmp, 'data');
  for (const src of candidates) {
    for (const entry of fs.readdirSync(src, { withFileTypes: true })) {
      fs.cpSync(path.join(src, entry.name), path.join(backup, entry.name), { recursive: true, force: true });
    }
  }
  log(`BACKUP_DATA: ${candidates.join(', ')} -> ${backup}`);
  return backup;
}

function extractZip(zip, dest) {
  const ps = `Expand-Archive -LiteralPath '${zip.replace(/'/g, "''")}' -DestinationPath '${dest.replace(/'/g, "''")}' -Force`;
  const r = spawnSync('powershell.exe', ['-NoProfile', '-ExecutionPolicy', 'Bypass', '-Command', ps], {
    encoding: 'utf8', timeout: 300000,
  });
  if (r.status !== 0) throw new Error(`Expand-Archive failed: ${r.stderr || r.stdout || r.status}`);
}

function findLatestZip() {
  const files = listEntries(DIST_DIR)
    .filter((e) => e.isFile() && /^void-ai-windows-x64-.*\.zip$/i.test(e.name))
    .map((e) => {
      const full = path.join(DIST_DIR, e.name);
      return { name: e.name, full, mtime: fs.statSync(full).mtimeMs };
    })
    .sort((a, b) => b.mtime - a.mtime);
  if (!files.length) throw new Error(`no release zip in ${DIST_DIR}`);
  return files[0];
}

function renameExtracted(root, zipName) {
  const want = zipName.replace(/\.zip$/i, '');
  let extracted = path.join(root, want);
  if (!fs.existsSync(extracted)) {
    const dirs = listEntries(root).filter((e) => e.isDirectory() && e.name.startsWith('void-ai-windows-x64')).map((e) => e.name);
    if (dirs.length === 1) extracted = path.join(root, dirs[0]);
  }
  if (!fs.existsSync(extracted)) throw new Error(`extracted folder not found under ${root}`);
  const target = path.join(root, TARGET_NAME);
  if (path.resolve(extracted) !== path.resolve(target)) {
    if (fs.existsSync(target)) removePath(target);
    fs.renameSync(extracted, target);
  }
  log(`RENAMED: ${extracted} -> ${target}`);
  return target;
}

function installData(root, newDir, backup) {
  // 移动 root\data 到新包内（合并后删除 root\data）
  const rootData = path.join(root, 'data');
  const destData = path.join(newDir, 'data');
  if (fs.existsSync(rootData) && fs.statSync(rootData).isDirectory()) {
    fs.cpSync(rootData, destData, { recursive: true, force: true });
    removePath(rootData);
    log(`MOVED_DATA: ${rootData} -> ${destData}`);
  }
  if (backup && fs.existsSync(backup)) {
    fs.cpSync(backup, destData, { recursive: true, force: true });
    removePath(path.dirname(backup));
    log(`RESTORED_DATA: ${destData}`);
  }
}

function startApps(root) {
  const dirs = voidAiEntries(root).filter((e) => e.isDirectory()).map((e) => path.join(root, e.name));
  let started = 0;
  for (const dir of dirs) {
    const bat = path.join(dir, 'start.bat');
    if (!fs.existsSync(bat)) { log(`SKIP_NO_START_BAT: ${dir}`); continue; }
    const child = spawn('cmd.exe', ['/c', 'start.bat'], {
      cwd: dir, detached: true, stdio: 'ignore', windowsHide: false,
    });
    child.unref();
    log(`STARTED: ${bat}`);
    started += 1;
  }
  return started;
}

function main() {
  const zip = findLatestZip();
  log(`LATEST_ZIP: ${zip.full}`);

  // 1. 备份 data，然后停止所有 void-ai* 目录里的 stop.bat
  const backups = new Map();
  for (const root of ROOTS) backups.set(root, backupData(root));
  log('== STEP 1: stop all void-ai* stop.bat ==');
  for (const root of ROOTS) runStopBats(root);
  const waitEnd = Date.now() + 1500;
  while (Date.now() < waitEnd) { /* allow processes to exit */ }

  // 2. 删除所有 void-ai* 文件/文件夹
  log('== STEP 2: delete all void-ai* entries ==');
  for (const root of ROOTS) deleteVoidAi(root);

  // 3. 复制最新 zip 到两个目录
  log('== STEP 3: copy latest zip ==');
  for (const root of ROOTS) {
    fs.mkdirSync(root, { recursive: true });
    const dst = path.join(root, zip.name);
    fs.copyFileSync(zip.full, dst);
    log(`COPIED_ZIP: ${zip.full} -> ${dst}`);
  }

  // 4. 解压并把解压目录的版本数字后缀去掉
  log('== STEP 4: extract and rename to void-ai-windows-x64 ==');
  for (const root of ROOTS) {
    extractZip(path.join(root, zip.name), root);
    const newDir = renameExtracted(root, zip.name);
    // 5. 把 data 目录放进 void-ai 开头的目录
    installData(root, newDir, backups.get(root));
  }

  // 6. 启动所有 void-ai* 目录里的 start.bat
  log('== STEP 6: start bat ==');
  for (const root of ROOTS) startApps(root);

  log('DONE');
}

try {
  main();
} catch (e) {
  console.error(`FAILED: ${e?.message || e}`);
  process.exitCode = 1;
}
