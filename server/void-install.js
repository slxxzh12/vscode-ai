import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { dataHome } from './data-home.js';

// 公共 JS 入口放在共享目录（~/.local/share/void/bin/void.js），不随版本目录变化：
// 包频繁升级时只改写这里的 void.js / void-app.txt / 启动器，文件关联注册表始终指向固定路径。
export const VOID_SHARED_JS = [
  '// Void shared command entry (stable path across app upgrades).',
  "const fs = require('node:fs');",
  "const path = require('node:path');",
  "const { pathToFileURL } = require('node:url');",
  'let appDir = "";',
  'try {',
  "  appDir = fs.readFileSync(path.join(__dirname, 'void-app.txt'), 'utf16le').replace(/^\\uFEFF/, '').trim();",
  '} catch { /* ignore */ }',
  "if (!appDir) { console.error('Void app path is not configured (void-app.txt).'); process.exit(1); }",
  "const entry = path.join(appDir, 'server', 'cli', 'void.js');",
  'import(pathToFileURL(entry).href).catch((e) => {',
  '  console.error(String((e && e.stack) || e));',
  '  process.exit(1);',
  '});',
  '',
].join('\n');

// 文件关联的稳定入口（Windows）：经 wscript 隐藏启动公共 JS 打开文件。
export const VOID_OPEN_VBS = [
  "' Void file-association entry: open a file in Void without a console window.",
  'Option Explicit',
  'Dim fso, sh, scriptDir, arg, appDir, nodeExe, cmd, ts',
  'Set fso = CreateObject("Scripting.FileSystemObject")',
  'scriptDir = fso.GetParentFolderName(WScript.ScriptFullName)',
  'Set sh = CreateObject("WScript.Shell")',
  'If WScript.Arguments.Count > 0 Then arg = WScript.Arguments(0) Else arg = ""',
  'appDir = ""',
  'On Error Resume Next',
  'Set ts = fso.OpenTextFile(scriptDir & "\\void-app.txt", 1, False, -1)',
  'If Err.Number = 0 Then',
  '  appDir = Trim(ts.ReadAll)',
  '  ts.Close',
  'End If',
  'On Error GoTo 0',
  'If Len(appDir) > 0 Then',
  '  If AscW(Left(appDir, 1)) = 65279 Then appDir = Mid(appDir, 2)',
  'End If',
  'If Right(appDir, 1) = "\\" Then appDir = Left(appDir, Len(appDir) - 1)',
  'nodeExe = appDir & "\\runtime\\node.exe"',
  'If Not fso.FileExists(nodeExe) Then nodeExe = "node"',
  'cmd = Q(nodeExe) & " " & Q(scriptDir & "\\void.js") & " open " & Q(arg)',
  'sh.Run cmd, 0, False',
  'Function Q(s)',
  '  Q = """" & s & """"',
  'End Function',
  '',
].join('\r\n');

function winVoidCmd(appDir, binDir) {
  const root = String(appDir || '').replace(/[\\/]+$/, '');
  const bin = String(binDir || '').replace(/[\\/]+$/, '');
  return [
    '@echo off',
    `if exist "${root}\\runtime\\node.exe" (`,
    `  "${root}\\runtime\\node.exe" "${bin}\\void.js" %*`,
    ') else (',
    `  node "${bin}\\void.js" %*`,
    ')',
    '',
  ].join('\r\n');
}

function shQuote(s) {
  return `'${String(s || '').replace(/'/g, `'\\''`)}'`;
}

function voidSh(appDir, binDir) {
  const root = String(appDir || '').replace(/[\\/]+$/, '').replace(/\\/g, '/');
  const bin = String(binDir || '').replace(/[\\/]+$/, '').replace(/\\/g, '/');
  return [
    '#!/bin/sh',
    `DIR=${shQuote(root)}`,
    `VOID_JS=${shQuote(`${bin}/void.js`)}`,
    'if [ -x "$DIR/runtime/node" ]; then',
    '  exec "$DIR/runtime/node" "$VOID_JS" "$@"',
    'fi',
    'exec node "$VOID_JS" "$@"',
    '',
  ].join('\n');
}

function writeUtf16(file, text) {
  fs.writeFileSync(file, `\uFEFF${text}`, 'utf16le');
}

// 命令包装脚本与公共 JS 一起放在共享数据目录（~/.local/share/void/bin）：
// 包升级/目录变化时只改写这些固定路径的文件，不改 PATH，也不改文件关联注册表。
export function ensureVoidWrapper({ appDir, platform = process.platform, shareDir = dataHome() } = {}) {
  const root = String(appDir || '').replace(/[\\/]+$/, '');
  const binDir = path.join(shareDir, 'bin');
  fs.mkdirSync(binDir, { recursive: true });
  const commonJs = path.join(binDir, 'void.js');
  fs.writeFileSync(commonJs, VOID_SHARED_JS, 'utf8');
  writeUtf16(path.join(binDir, 'void-app.txt'), root);
  if (platform === 'win32') {
    try { fs.rmSync(path.join(binDir, 'void'), { force: true }); } catch { /* ignore stale sh wrapper */ }
    const openVbs = path.join(binDir, 'void-open.vbs');
    fs.writeFileSync(openVbs, VOID_OPEN_VBS, 'utf8');
    const file = path.join(binDir, 'void.cmd');
    fs.writeFileSync(file, winVoidCmd(root, binDir), 'utf8');
    return { binDir, file, commonJs, openVbs, appDir: root };
  }
  const file = path.join(binDir, 'void');
  fs.writeFileSync(file, voidSh(root, binDir), 'utf8');
  try { fs.chmodSync(file, 0o755); } catch { /* best-effort */ }
  return { binDir, file, commonJs, appDir: root };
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
    "try {",
    "  $sig = '[DllImport(\"user32.dll\", CharSet=CharSet.Auto)] public static extern IntPtr SendMessageTimeout(IntPtr hWnd, uint Msg, UIntPtr wParam, string lParam, uint fuFlags, uint uTimeout, out UIntPtr lpdwResult);'",
    "  if (-not ('VoidEnv.Notify' -as [type])) { Add-Type -MemberDefinition $sig -Name Notify -Namespace VoidEnv }",
    "  $res = [UIntPtr]::Zero; [void][VoidEnv.Notify]::SendMessageTimeout([IntPtr]0xffff, 0x001A, [UIntPtr]::Zero, 'Environment', 2, 5000, [ref]$res)",
    "} catch { }",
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
