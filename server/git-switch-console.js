import { spawn as nodeSpawn } from 'node:child_process';

// 分支名只允许 git 常见安全字符，避免拼进 cmd 命令时被注入。
const SAFE_BRANCH_RE = /^[A-Za-z0-9._/@+-]+$/;

export function isSafeBranchName(branch) {
  const b = String(branch || '').trim();
  return !!b && !b.startsWith('-') && SAFE_BRANCH_RE.test(b);
}

// 直接拉起独立命令行窗口执行 git switch，不在 Node 进程里等待。
// Windows 用 cmd /k（保留黑框便于查看输出/错误）；其他平台直接后台执行 git switch。
export function openGitSwitchConsole(root, branch, { platform = process.platform, spawn = nodeSpawn } = {}) {
  const b = String(branch || '').trim();
  if (!root || !isSafeBranchName(b)) return false;
  if (platform === 'win32') {
    const comspec = process.env.ComSpec || 'cmd.exe';
    const p = spawn(comspec, ['/k', `git switch ${b}`], {
      cwd: root,
      detached: true,
      stdio: 'ignore',
      windowsHide: false,
    });
    p.unref?.();
    return true;
  }
  const p = spawn('git', ['switch', b], { cwd: root, detached: true, stdio: 'ignore' });
  p.unref?.();
  return true;
}
