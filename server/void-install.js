import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { dataHome } from './data-home.js';

function winVoidCmd(appDir) {
  const root = String(appDir || '').replace(/[\\/]+$/, '');
  return [
    '@echo off',
    `if exist "${root}\\runtime\\node.exe" (`,
    `  "${root}\\runtime\\node.exe" "${root}\\server\\cli\\void.js" %*`,
    ') else (',
    `  node "${root}\\server\\cli\\void.js" %*`,
    ')',
    '',
  ].join('\r\n');
}

function shQuote(s) {
  return `'${String(s || '').replace(/'/g, `'\\''`)}'`;
}

function voidSh(appDir) {
  const root = String(appDir || '').replace(/[\\/]+$/, '').replace(/\\/g, '/');
  return [
    '#!/bin/sh',
    `DIR=${shQuote(root)}`,
    'if [ -x "$DIR/runtime/node" ]; then',
    '  exec "$DIR/runtime/node" "$DIR/server/cli/void.js" "$@"',
    'fi',
    'exec node "$DIR/server/cli/void.js" "$@"',
    '',
  ].join('\n');
}

// 命令包装脚本放在共享数据目录（~/.local/share/void/bin）而不是具体版本目录：
// 便携包目录可能变化，由启动时重写脚本内的目标路径来跟随（类似桌面快捷方式改指向）。
export function ensureVoidWrapper({ appDir, platform = process.platform, shareDir = dataHome() } = {}) {
  const binDir = path.join(shareDir, 'bin');
  fs.mkdirSync(binDir, { recursive: true });
  if (platform === 'win32') {
    const file = path.join(binDir, 'void.cmd');
    fs.writeFileSync(file, winVoidCmd(appDir), 'utf8');
    return { binDir, file, appDir };
  }
  const file = path.join(binDir, 'void');
  fs.writeFileSync(file, voidSh(appDir), 'utf8');
  try { fs.chmodSync(file, 0o755); } catch { /* best-effort */ }
  return { binDir, file, appDir };
}

export function mergePath(current, binDir, platform = process.platform) {
  const sep = platform === 'win32' ? ';' : ':';
  const norm = (s) => {
    const v = String(s || '').trim().replace(/[\\/]+$/, '');
    return platform === 'win32' ? v.toLowerCase() : v;
  };
  const target = norm(binDir);
  const parts = String(current || '').split(sep).filter((x) => x.trim() !== '');
  if (parts.some((x) => norm(x) === target)) return { path: parts.join(sep), added: false };
  return { path: [binDir, ...parts].join(sep), added: true };
}

function readWindowsUserPath() {
  const r = spawnSync('powershell.exe', ['-NoProfile', '-Command', "[Environment]::GetEnvironmentVariable('Path','User')"], {
    encoding: 'utf8',
    windowsHide: true,
  });
  if (r.status !== 0) throw new Error(String(r.stderr || 'read PATH failed').trim());
  return String(r.stdout || '').replace(/\r?\n$/, '');
}

function writeWindowsUserPath(next) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'df-void-path-'));
  const valueFile = path.join(dir, 'path.txt');
  const scriptFile = path.join(dir, 'set-path.ps1');
  fs.writeFileSync(valueFile, String(next || ''), 'utf8');
  fs.writeFileSync(scriptFile, [
    'param([string]$ValueFile)',
    '$v = Get-Content -LiteralPath $ValueFile -Raw -Encoding UTF8',
    "New-ItemProperty -Path 'HKCU:\\Environment' -Name Path -PropertyType ExpandString -Value $v -Force | Out-Null",
    '',
  ].join('\r\n'), 'utf8');
  try {
    const r = spawnSync('powershell.exe', ['-NoProfile', '-ExecutionPolicy', 'Bypass', '-File', scriptFile, '-ValueFile', valueFile], {
      encoding: 'utf8',
      windowsHide: true,
    });
    if (r.status !== 0) throw new Error(String(r.stderr || 'write PATH failed').trim());
  } finally {
    try { fs.rmSync(dir, { recursive: true, force: true }); } catch { /* ignore */ }
  }
}

export function installVoid({
  appDir,
  platform = process.platform,
  shareDir = dataHome(),
  readPath = readWindowsUserPath,
  writePath = writeWindowsUserPath,
} = {}) {
  const wrapper = ensureVoidWrapper({ appDir, platform, shareDir });
  if (platform !== 'win32') return { ...wrapper, added: false, unsupported: true };
  const cur = readPath();
  const merged = mergePath(cur, wrapper.binDir, platform);
  if (merged.added) writePath(merged.path);
  return { ...wrapper, added: merged.added, unsupported: false };
}
