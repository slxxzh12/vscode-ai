import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { spawn, spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { isExcluded } from './validate.js';

const defaultHelper = path.join(path.dirname(fileURLToPath(import.meta.url)), 'helper.ps1');

function psQuote(s) { return `'${String(s).replace(/'/g, "''")}'`; }

function makeBatLines(elevated) {
  if (elevated) {
    return [
      '@echo off',
      'title DevFlow Disk Cleanup',
      'cd /d "%~dp0"',
      'echo Requesting administrator privileges...',
      `powershell.exe -NoProfile -NonInteractive -ExecutionPolicy Bypass -Command "try { Start-Process -FilePath 'powershell.exe' -Verb RunAs -WindowStyle Normal -ArgumentList @('-NoProfile','-NonInteractive','-ExecutionPolicy','Bypass','-File','%~dp0helper.ps1','-Job','%~dp0job.json') } catch { exit 2 }"`,
      'if errorlevel 2 exit /b 2',
      'timeout /t 3 /nobreak >nul',
    ];
  }
  return [
    '@echo off',
    'title DevFlow Disk Cleanup',
    'cd /d "%~dp0"',
    'echo Cleaning scanned files...',
    'powershell.exe -NoProfile -NonInteractive -ExecutionPolicy Bypass -File "%~dp0helper.ps1" -Job "%~dp0job.json"',
    'echo.',
    'echo Cleanup finished.',
    'timeout /t 3 /nobreak >nul',
  ];
}

function safeTargets(targets, exclusions) {
  return targets.filter((t) => !isExcluded(t.path, exclusions));
}

export function createDiskCleanCleaner({
  jobsDir,
  helperPath = defaultHelper,
  resolveTargets,
  appendHistory = () => {},
  spawnFn = spawn,
  now = () => Date.now(),
  logger = console,
}) {
  const jobs = new Map();

  function start({ scan, categoryIds, permanent, confirmed = [] }) {
    if (!scan) return { error: 'scan_expired' };
    if (scan.expired) return { error: 'scan_expired' };
    const ids = Array.isArray(categoryIds) ? categoryIds : [];
    if (!ids.length) return { error: 'bad_category' };
    const cats = scan.categories.filter((c) => ids.includes(c.id));
    if (cats.length !== ids.length) return { error: 'bad_category' };
    const risky = cats.filter((c) => c.risk === 'risky').map((c) => c.id);
    if (risky.some((id) => !confirmed.includes(id))) return { error: 'need_confirm' };

    const jobId = crypto.randomUUID();
    const dir = path.join(jobsDir, jobId);
    fs.mkdirSync(dir, { recursive: true });
    const helperCopy = path.join(dir, 'helper.ps1');
    const rawHelper = fs.readFileSync(helperPath);
    const hasBom = rawHelper[0] === 0xef && rawHelper[1] === 0xbb && rawHelper[2] === 0xbf;
    fs.writeFileSync(helperCopy, Buffer.concat([Buffer.from([0xef, 0xbb, 0xbf]), hasBom ? rawHelper.subarray(3) : rawHelper]));

    const job = {
      jobId,
      createdAt: now(),
      mode: permanent ? 'permanent' : 'recycle',
      elevated: cats.some((c) => c.needsAdmin),
      exclusions: scan.exclusions || { dirs: [], patterns: [] },
      totalFiles: cats.reduce((s, c) => s + (Number(c.files) || 0), 0),
      totalBytes: cats.reduce((s, c) => s + (Number(c.bytes) || 0), 0),
      categories: cats.map((c) => ({
        id: c.id,
        minAgeDays: c.minAgeDays || 0,
        targets: safeTargets(resolveTargets(c.id, { customDirs: scan.customDirs }), scan.exclusions || {}),
      })).filter((c) => c.targets.length > 0),
    };
    const jobFile = path.join(dir, 'job.json');
    fs.writeFileSync(jobFile, JSON.stringify(job, null, 2), 'utf8');
    const batPath = path.join(dir, 'clean.bat');
    fs.writeFileSync(batPath, `${makeBatLines(job.elevated).join('\r\n')}\r\n`, 'utf8');

    const state = {
      dir, jobFile, batPath, startedAt: now(), elevated: job.elevated, childExit: null,
      child: null, cancelled: false,
      categoryIds: job.categories.map((c) => c.id),
    };
    jobs.set(jobId, state);

    // 新建可见控制台窗口运行临时 bat 并切到前台；launcher 本身隐藏。
    const launcher = [
      `$p = ${psQuote(batPath)};`,
      `$proc = Start-Process -FilePath 'cmd.exe' -ArgumentList '/c', ('"' + $p + '"') -WindowStyle Normal -PassThru;`,
      `Start-Sleep -Milliseconds 600;`,
      `try { [void](New-Object -ComObject WScript.Shell).AppActivate('DevFlow Disk Cleanup') } catch { }`,
      `$proc.WaitForExit();`,
      `exit $proc.ExitCode`,
    ].join(' ');
    const child = spawnFn('powershell.exe', ['-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-Command', launcher], { windowsHide: true });
    state.child = child;
    child.on?.('exit', (code) => { state.childExit = code; });
    return { jobId };
  }

  function get(jobId) {
    const state = jobs.get(jobId);
    if (!state) return null;
    const resultFile = path.join(state.dir, 'result.json');
    try {
      const result = JSON.parse(fs.readFileSync(resultFile, 'utf8'));
      if (result.status !== 'running') {
        if (!state.finished) {
          state.finished = true;
          appendHistory({
            ts: new Date().toISOString(),
            categories: state.categoryIds,
            removed: result.removed || 0,
            bytes: result.bytes || 0,
            failed: Array.isArray(result.failed) ? result.failed.length : 0,
            mode: result.mode,
            elevated: Boolean(result.elevated),
          });
        }
        return { ...result, jobId };
      }
    } catch { /* not ready */ }
    if (state.cancelled) return { status: 'cancelled', jobId };
    // 清理进行中：返回 helper 写入的进度快照
    try {
      const progress = JSON.parse(fs.readFileSync(path.join(state.dir, 'progress.json'), 'utf8'));
      return { ...progress, status: 'running', jobId, elevated: state.elevated, categoryIds: state.categoryIds };
    } catch { /* no progress yet */ }
    if (state.childExit === 2 && !fs.existsSync(resultFile)) return { status: 'cancelled', jobId };
    if (state.childExit !== null && state.childExit !== 0 && !fs.existsSync(resultFile)) {
      return { status: 'error', jobId, error: `helper exit ${state.childExit}` };
    }
    if (now() - state.startedAt > 30 * 60 * 1000) return { status: 'interrupted', jobId };
    return { status: 'running', jobId, elevated: state.elevated };
  }

  // 中途停止：结束 helper 子进程（非管理员路径可杀；管理员/UAC 提权进程无法可靠终止）。
  function stop(jobId) {
    const state = jobs.get(jobId);
    if (!state) return { error: 'not_found' };
    state.cancelled = true;
    try {
      const pidFile = path.join(state.dir, 'helper.pid');
      const pid = fs.existsSync(pidFile) ? Number(fs.readFileSync(pidFile, 'utf8').trim()) : 0;
      if (pid > 0) {
        try { spawnSync('taskkill', ['/PID', String(pid), '/T', '/F'], { windowsHide: true }); } catch { /* ignore */ }
      }
    } catch { /* ignore */ }
    try { state.child?.kill?.(); } catch { /* ignore */ }
    return { ok: true, elevated: Boolean(state.elevated) };
  }

  return { start, get, stop };
}
