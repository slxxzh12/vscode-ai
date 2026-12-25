#!/usr/bin/env node
import fs from 'node:fs';
import path from 'node:path';
import { spawnSync, spawn } from 'node:child_process';

const ROOTS = [
  { name: 'void-ai-server', dir: 'D:\\soft\\void-agents\\server\\void-ai-server' },
  { name: 'void-ai-client', dir: 'D:\\soft\\void-agents\\server\\void-ai-client' },
];
const CONFIG_ROOT = 'D:\\soft\\void-agents\\config';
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

function listNodeProcesses() {
  const ps = "Get-CimInstance Win32_Process -Filter \"Name='node.exe'\" | Select-Object ProcessId,ExecutablePath,CommandLine | ConvertTo-Json -Compress";
  const r = spawnSync('powershell.exe', ['-NoProfile', '-ExecutionPolicy', 'Bypass', '-Command', ps], {
    encoding: 'utf8', windowsHide: true, timeout: 30000,
  });
  if (r.status !== 0 || !r.stdout || !r.stdout.trim()) return [];
  try {
    const data = JSON.parse(r.stdout);
    return Array.isArray(data) ? data : [data];
  } catch {
    return [];
  }
}

function isVoidPackageProcess(p, roots) {
  const exe = String(p.ExecutablePath || '').replace(/\//g, '\\').toLowerCase();
  for (const { dir } of roots) {
    const prefix = path.resolve(dir).toLowerCase() + '\\';
    if (!exe.startsWith(prefix)) continue;
    const rel = exe.slice(prefix.length);
    if (/^void-ai[^\\]*\\runtime\\node\.exe$/.test(rel)) return true;
  }
  return false;
}

function stopApps(roots) {
  const procs = listNodeProcesses();
  const pids = new Set();
  for (const p of procs) {
    if (isVoidPackageProcess(p, roots)) pids.add(Number(p.ProcessId));
  }
  if (!pids.size) { log('NO_RUNNING_APP'); return; }
  for (const pid of pids) {
    spawnSync('taskkill.exe', ['/F', '/T', '/PID', String(pid)], { windowsHide: true, stdio: 'ignore', timeout: 15000 });
    log(`STOPPED_PID: ${pid}`);
  }
  const end = Date.now() + 500;
  while (Date.now() < end) { /* allow processes to exit */ }
}

function deleteVoidAi(root) {
  for (const e of voidAiEntries(root)) {
    const full = path.join(root, e.name);
    const ok = removePath(full);
    log(`${ok ? 'DELETED' : 'DELETE_FAILED'}: ${full}`);
  }
}

function extractZip(zip, dest) {
  const r = spawnSync('tar.exe', ['-xf', zip, '-C', dest], {
    encoding: 'utf8', timeout: 300000,
  });
  if (r.status !== 0) throw new Error(`tar extract failed: ${r.stderr || r.stdout || r.status}`);
}

function isZipReady(full) {
  try {
    const st = fs.statSync(full);
    if (st.size <= 0) return false;
    const fd = fs.openSync(full, 'r');
    fs.closeSync(fd);
    return true;
  } catch {
    return false;
  }
}

function findLatestZip() {
  const files = listEntries(DIST_DIR)
    .filter((e) => e.isFile() && /^void-ai-windows-x64-.*\.zip$/i.test(e.name))
    .map((e) => {
      const full = path.join(DIST_DIR, e.name);
      return { name: e.name, full, mtime: fs.statSync(full).mtimeMs };
    })
    .sort((a, b) => b.mtime - a.mtime);
  const ready = files.find((f) => isZipReady(f.full));
  if (!ready) throw new Error(`no ready release zip in ${DIST_DIR}`);
  return ready;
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

function overlayConfig(rootName, newDir) {
  const configDir = path.join(CONFIG_ROOT, rootName, TARGET_NAME);
  if (!fs.existsSync(configDir) || !fs.statSync(configDir).isDirectory()) {
    log(`SKIP_CONFIG_OVERLAY: ${configDir}`);
    return;
  }
  for (const entry of fs.readdirSync(configDir, { withFileTypes: true })) {
    fs.cpSync(path.join(configDir, entry.name), path.join(newDir, entry.name), { recursive: true, force: true });
  }
  log(`OVERLAY_CONFIG: ${configDir} -> ${newDir}`);
}

function startApps(root) {
  const dirs = voidAiEntries(root).filter((e) => e.isDirectory()).map((e) => path.join(root, e.name));
  const wscript = path.join(process.env.SystemRoot || 'C:\\Windows', 'System32', 'wscript.exe');
  let started = 0;
  for (const dir of dirs) {
    const vbs = path.join(dir, 'script', 'start-hidden.vbs');
    if (!fs.existsSync(vbs)) { log(`SKIP_NO_START_SCRIPT: ${dir}`); continue; }
    const child = spawn(wscript, ['//nologo', vbs], {
      cwd: dir, detached: true, stdio: 'ignore', windowsHide: true,
    });
    child.unref();
    log(`STARTED: ${dir}`);
    started += 1;
  }
  return started;
}

function main() {
  const zip = findLatestZip();
  log(`LATEST_ZIP: ${zip.full}`);

  log('== STEP 1: stop running apps ==');
  stopApps(ROOTS);

  log('== STEP 2: delete all void-ai* entries ==');
  for (const { dir } of ROOTS) deleteVoidAi(dir);

  log('== STEP 3: copy latest zip ==');
  for (const { dir } of ROOTS) {
    fs.mkdirSync(dir, { recursive: true });
    const dst = path.join(dir, zip.name);
    fs.copyFileSync(zip.full, dst);
    log(`COPIED_ZIP: ${zip.full} -> ${dst}`);
  }

  log('== STEP 4: extract, rename, overlay config ==');
  for (const { name, dir } of ROOTS) {
    extractZip(path.join(dir, zip.name), dir);
    const newDir = renameExtracted(dir, zip.name);
    overlayConfig(name, newDir);
    removePath(path.join(dir, zip.name));
  }

  log('== STEP 5: start apps ==');
  for (const { dir } of ROOTS) startApps(dir);

  log('DONE');
}

try {
  main();
} catch (e) {
  console.error(`FAILED: ${e?.message || e}`);
  process.exitCode = 1;
}
