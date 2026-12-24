#!/usr/bin/env node
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawnSync, spawn } from 'node:child_process';

const CLIENT_ROOT = 'D:\\soft\\void-ai-client';
const SERVER_ROOT = 'D:\\soft\\void-ai-server';
const DIST_DIR = 'D:\\root\\devflow\\devflow\\dist-portable';

// 版本目录形如 void-ai-windows-x64-v20261224_162407（不能把无版本号的 void-ai-windows-x64 误判为版本目录）
const VERSION_DIR_RE = /-v\d{8}_\d{6}$/i;

function listDirs(root) {
  try {
    return fs.readdirSync(root, { withFileTypes: true })
      .filter((d) => d.isDirectory())
      .map((d) => d.name)
      .sort();
  } catch { return []; }
}

function removeDir(dir, label = 'DELETE') {
  for (let i = 0; i < 5; i += 1) {
    try {
      if (!fs.existsSync(dir)) return true;
      fs.rmSync(dir, { recursive: true, force: true });
      if (!fs.existsSync(dir)) {
        console.log(`${label}: ${dir}`);
        return true;
      }
    } catch (e) {
      if (i === 4) console.warn(`WARN ${label} failed: ${dir} (${e?.message || e})`);
    }
    const end = Date.now() + 600;
    while (Date.now() < end) { /* wait for file handle release */ }
  }
  return false;
}

function stopDirs(root) {
  const stopped = [];
  for (const name of listDirs(root)) {
    if (!/\d$/.test(name)) continue;
    const dir = path.join(root, name);
    const bat = path.join(dir, 'stop.bat');
    if (!fs.existsSync(bat)) {
      console.log(`SKIP_NO_STOP_BAT: ${dir}`);
      continue;
    }
    console.log(`STOP: ${name}`);
    const r = spawnSync('cmd.exe', ['/c', 'stop.bat'], {
      cwd: dir, windowsHide: true, timeout: 60000, encoding: 'utf8',
    });
    if (r.stdout) process.stdout.write(r.stdout);
    if (r.stderr) process.stderr.write(r.stderr);
    stopped.push({ dir, name });
  }
  return stopped;
}

function extractZip(zip, dest) {
  const ps = `Expand-Archive -LiteralPath '${zip.replace(/'/g, "''")}' -DestinationPath '${dest.replace(/'/g, "''")}' -Force`;
  const r = spawnSync('powershell.exe', ['-NoProfile', '-ExecutionPolicy', 'Bypass', '-Command', ps], {
    encoding: 'utf8', timeout: 300000,
  });
  if (r.status !== 0) throw new Error(`Expand-Archive failed: ${r.stderr || r.stdout || r.status}`);
}

function backupData(root, key, tmpRoot) {
  const backupDir = path.join(tmpRoot, key, 'data');
  const candidates = listDirs(root)
    .map((name) => ({ name, full: path.join(root, name) }))
    .filter((x) => fs.existsSync(path.join(x.full, 'data')))
    .map((x) => ({ ...x, mtime: fs.statSync(path.join(x.full, 'data')).mtimeMs }))
    .sort((a, b) => a.mtime - b.mtime);
  if (!candidates.length) return '';
  for (const c of candidates) {
    fs.cpSync(path.join(c.full, 'data'), backupDir, { recursive: true, force: true });
    console.log(`BACKUP_DATA: ${path.join(c.full, 'data')} -> ${backupDir}`);
  }
  return backupDir;
}

function main() {
  console.log('== 1. stop running packaged apps ==');
  const stopped = [...stopDirs(CLIENT_ROOT), ...stopDirs(SERVER_ROOT)];
  console.log(`stopped=${stopped.length}`);

  console.log('== 2. find latest zip ==');
  const zips = fs.existsSync(DIST_DIR)
    ? fs.readdirSync(DIST_DIR, { withFileTypes: true })
      .filter((d) => d.isFile() && d.name.toLowerCase().endsWith('.zip'))
      .map((d) => {
        const full = path.join(DIST_DIR, d.name);
        return { name: d.name, full, mtime: fs.statSync(full).mtimeMs };
      })
      .sort((a, b) => b.mtime - a.mtime)
    : [];
  if (!zips.length) throw new Error(`no zip found in ${DIST_DIR}`);
  const zip = zips[0];
  const latestName = zip.name.replace(/\.zip$/i, '');
  console.log(`LATEST_ZIP: ${zip.full}`);
  console.log(`LATEST_VERSION_DIR: ${latestName}`);

  console.log('== 3. backup runtime data dirs ==');
  const tmpRoot = path.join(os.tmpdir(), `df-verify-backup-${Date.now()}`);
  fs.mkdirSync(tmpRoot, { recursive: true });
  const backups = {
    [CLIENT_ROOT]: backupData(CLIENT_ROOT, 'client', tmpRoot),
    [SERVER_ROOT]: backupData(SERVER_ROOT, 'server', tmpRoot),
  };

  console.log('== 4. clear old files and copy latest package ==');
  for (const root of [SERVER_ROOT, CLIENT_ROOT]) {
    for (const name of listDirs(root)) {
      if (!/\d$/.test(name)) continue;
      removeDir(path.join(root, name), VERSION_DIR_RE.test(name) ? 'REMOVED_OLD_VERSION' : 'REMOVED_OLD_DIR');
    }
    fs.mkdirSync(root, { recursive: true });
    extractZip(zip.full, root);
    const keep = path.join(root, latestName);
    if (!fs.existsSync(keep)) throw new Error(`extract missing dir: ${keep}`);
    console.log(`KEEP_VERSION: ${keep}`);
    for (const name of listDirs(root)) {
      if (/\d$/.test(name) && name !== latestName) {
        removeDir(path.join(root, name), 'REMOVED_OLD_VERSION');
      }
    }
    const backup = backups[root];
    if (backup && fs.existsSync(backup)) {
      fs.cpSync(backup, path.join(keep, 'data'), { recursive: true, force: true });
      console.log(`RESTORED_DATA: ${path.join(keep, 'data')}`);
    }
  }
  try { fs.rmSync(tmpRoot, { recursive: true, force: true }); } catch { /* ignore */ }

  console.log('== 5. start client and server ==');
  for (const root of [CLIENT_ROOT, SERVER_ROOT]) {
    const dir = path.join(root, latestName);
    const bat = path.join(dir, 'start.bat');
    if (!fs.existsSync(bat)) {
      console.log(`START_BAT_MISSING: ${bat}`);
      continue;
    }
    const child = spawn('cmd.exe', ['/c', 'start.bat'], {
      cwd: dir, detached: true, stdio: 'ignore', windowsHide: false,
    });
    child.unref();
    console.log(`STARTED: ${bat}`);
  }
  console.log('DONE');
}

try {
  main();
} catch (e) {
  console.error(`FAILED: ${e?.message || e}`);
  process.exitCode = 1;
}
