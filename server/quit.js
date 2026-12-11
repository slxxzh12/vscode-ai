import { spawn } from 'node:child_process';

// 结束一整棵进程树：Windows 用 taskkill /F /T；类 Unix 先杀进程组，再兜底 SIGKILL。
export function killTree(pid, { platform = process.platform, spawnFn = spawn } = {}) {
  const id = Number(pid);
  if (!Number.isFinite(id) || id <= 0) return false;
  try {
    if (platform === 'win32') {
      spawnFn('taskkill', ['/F', '/T', '/PID', String(id)], { stdio: 'ignore', windowsHide: true });
      return true;
    }
    try {
      process.kill(-id, 'SIGKILL');
    } catch {
      try { process.kill(id, 'SIGKILL'); } catch { /* ignore */ }
    }
    return true;
  } catch { return false; }
}

// 全局结束本机所有 opencode 进程（含不是本应用启动的）。按映像名匹配，与安装路径无关。
export function killAllOpencodeProcesses({ platform = process.platform, spawnFn = spawn } = {}) {
  try {
    if (platform === 'win32') {
      spawnFn('taskkill', ['/F', '/T', '/IM', 'opencode.exe'], { stdio: 'ignore', windowsHide: true });
    } else {
      spawnFn('pkill', ['-9', '-f', 'opencode'], { stdio: 'ignore' });
    }
    return true;
  } catch { return false; }
}

// 关闭所有 agent 会话（结束各自 PTY 进程树），随后全局结束 opencode 进程。
export function killAllAgents({ sessionManager, platform = process.platform, spawnFn = spawn, logger = console } = {}) {
  let count = 0;
  let sessions = [];
  try { sessions = sessionManager?.live?.() || []; } catch { sessions = []; }
  for (const s of sessions) {
    if (!s || s.kind !== 'agent') continue;
    const pid = s.pty && s.pty.pid;
    if (pid) killTree(pid, { platform, spawnFn });
    try { sessionManager.kill(s.id); } catch { /* ignore */ }
    count += 1;
  }
  killAllOpencodeProcesses({ platform, spawnFn });
  try { logger?.info?.(`killed ${count} agent session(s) and all opencode processes`); } catch { /* ignore */ }
  return count;
}

// 退出前：先杀所有 opencode，再让调用方退出进程（默认延迟 600ms 让 taskkill 完成）。
export function quitAfterKill({
  sessionManager, platform = process.platform, spawnFn = spawn,
  exit = (code) => process.exit(code), delayMs = 600, logger = console,
} = {}) {
  const agents = killAllAgents({ sessionManager, platform, spawnFn, logger });
  setTimeout(() => { try { exit(0); } catch { /* ignore */ } }, Math.max(0, delayMs));
  return { agents };
}
