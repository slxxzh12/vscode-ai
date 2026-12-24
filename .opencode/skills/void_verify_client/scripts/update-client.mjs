#!/usr/bin/env node
import fs from 'node:fs';
import path from 'node:path';
import { spawnSync, spawn } from 'node:child_process';

const CLIENT_ROOT = 'D:\\soft\\void-ai-client';
const SERVER_ROOT = 'D:\\soft\\void-ai-server';
const DIST_DIR = 'D:\\root\\devflow\\devflow\\dist-portable';

const VERSION_DIR_RE = /\d$/;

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

function stopVersionDirs(root) {
  const stopped = [];
  for (const name of listDirs(root)) {
    if (!VERSION_DIR_RE.test(name)) continue;
    const dir = path.join(root, name);
    const bat = path.join(dir, 'stop.bat');
    if (!fs.existsSync(bat)) {
      console.log(`SKIP_NO_STOP_BAT: ${dir}`);
      continue;
    }
    console.log(`STOP: ${name}`);
    const r = spawnSync('cmd.exe', ['/c', 'stop.bat'], { cwd: dir, windowsHide: true, timeout: 60000, encoding: 'utf8' });
    if (r.stdout) process.stdout.write(r.stdout);
    if (r.stderr) process.stderr.write(r.stderr);
    stopped.push({ dir, name });
  }
  return stopped;
}

function copyDirMerge(src, dst) {
  fs.mkdirSync(dst, { recursive: true });
  for (const entry of fs.readdirSync(src, { withFileTypes: true })) {
    const s = path.join(src, entry.name);
    const d = path.join(dst, entry.name);
    if (entry.isDirectory()) {
      fs.cpSync(s, d, { recursive: true, force: true });
    } else if (entry.isFile()) {
      fs.mkdirSync(path.dirname(d), { recursive: true });
      fs.copyFileSync(s, d);
    }
  }
}

function extractZip(zip, dest) {
  const ps = `Expand-Archive -LiteralPath '${zip.replace(/'/g, "''")}' -DestinationPath '${dest.replace(/'/g, "''")}' -Force`;
  const r = spawnSync('powershell.exe', ['-NoProfile', '-ExecutionPolicy', 'Bypass', '-Command', ps], {
    encoding: 'utf8', timeout: 300000,
  });
  if (r.status !== 0) throw new Error(`Expand-Archive failed: ${r.stderr || r.stdout || r.status}`);
}

function main() {
  console.log('== 1. stop running packaged apps ==');
  const stopped = [...stopVersionDirs(CLIENT_ROOT), ...stopVersionDirs(SERVER_ROOT)];
  console.log(`stopped=${stopped.length}`);

  console.log('== 2. delete stopped version dirs ==');
  for (const s of stopped) removeDir(s.dir, 'DELETED');

  console.log('== 3. find latest zip ==');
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

  console.log('== 4. clean destination version dirs and extract latest ==');
  for (const root of [SERVER_ROOT, CLIENT_ROOT]) {
    for (const name of listDirs(root)) {
      if (!VERSION_DIR_RE.test(name)) continue;
      // 旧版本和同版本目录都清空，确保最新包是干净副本
      removeDir(path.join(root, name), name === latestName ? 'CLEAN_OLD_CONTENT' : 'REMOVED_OLD_VERSION');
    }
    fs.mkdirSync(root, { recursive: true });
    extractZip(zip.full, root);
    const keep = path.join(root, latestName);
    if (!fs.existsSync(keep)) throw new Error(`extract missing dir: ${keep}`);
    console.log(`KEEP_VERSION: ${keep}`);
    for (const name of listDirs(root)) {
      if (VERSION_DIR_RE.test(name) && name !== latestName) {
        removeDir(path.join(root, name), 'REMOVED_OLD_VERSION');
      }
    }
  }

  console.log('== 5. migrate old client data dirs ==');
  const oldClient = path.join(CLIENT_ROOT, 'void-ai-windows-x64');
  const newClient = path.join(CLIENT_ROOT, latestName);
  if (fs.existsSync(oldClient)) {
    for (const entry of fs.readdirSync(oldClient, { withFileTypes: true })) {
      if (!entry.isDirectory()) continue;
      const src = path.join(oldClient, entry.name);
      const dst = path.join(newClient, entry.name);
      copyDirMerge(src, dst);
      console.log(`MIGRATED_DIR: ${entry.name} -> ${dst}`);
    }
  } else {
    console.log('OLD_CLIENT_DIR_NOT_FOUND: skip migrate');
  }

  console.log('== 6. start client and server ==');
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
