import { spawn } from 'node:child_process';

function run(cwd, args, { timeoutMs = 120000 } = {}) {
  return new Promise((resolve) => {
    let child;
    try {
      child = spawn('git', args, { cwd, stdio: ['ignore', 'pipe', 'pipe'], windowsHide: true });
    } catch (e) {
      return resolve({ code: -1, stdout: '', stderr: String(e && e.message || e) });
    }
    let stdout = '';
    let stderr = '';
    const timer = timeoutMs > 0 ? setTimeout(() => child.kill('SIGKILL'), timeoutMs) : null;
    child.stdout.on('data', (c) => { stdout += String(c); });
    child.stderr.on('data', (c) => { stderr += String(c); });
    child.on('error', (e) => {
      if (timer) clearTimeout(timer);
      resolve({ code: -1, stdout, stderr: String(e && e.message || e) });
    });
    child.on('close', (code) => {
      if (timer) clearTimeout(timer);
      resolve({ code: code ?? -1, stdout, stderr });
    });
  });
}

export function sanitizeBranchUser(name) {
  return String(name || '').trim()
    .replace(/[\s~^:?*[\\\x00-\x1f]+/g, '-')
    .replace(/^-+|-+$/g, '');
}

export function branchFor(user) {
  const u = sanitizeBranchUser(user);
  return u ? `feature/${u}` : '';
}

export async function getGitUserName(cwd) {
  const r = await run(cwd, ['config', 'user.name']);
  return r.code === 0 ? r.stdout.trim() : '';
}

async function defaultBranch(cwd) {
  const head = await run(cwd, ['symbolic-ref', '--short', 'refs/remotes/origin/HEAD']);
  if (head.code === 0 && head.stdout.trim()) return head.stdout.trim();
  for (const name of ['origin/main', 'origin/master']) {
    const ok = await run(cwd, ['show-ref', '--verify', '--quiet', `refs/remotes/${name}`]);
    if (ok.code === 0) return name;
  }
  return '';
}

export async function detectRemoteDefault(cwd) {
  const full = await defaultBranch(cwd);
  return full ? full.replace(/^origin\//, '') : '';
}

export async function syncBranchToRemote(cwd, branch, base) {
  if (!branch || !base) return { ok: false, error: 'bad-args' };
  const fetched = await run(cwd, ['fetch', 'origin']);
  if (fetched.code !== 0) return { ok: false, error: 'fetch-failed', message: fetched.stderr.trim() };
  const checked = await run(cwd, ['checkout', branch]);
  if (checked.code !== 0) return { ok: false, error: 'checkout-failed', message: checked.stderr.trim() };
  const merged = await run(cwd, ['merge', '--ff-only', `origin/${base}`]);
  return merged.code === 0
    ? { ok: true }
    : { ok: false, error: 'sync-failed', message: merged.stderr.trim() };
}

export async function prepareUserBranch(cwd, user) {
  const branch = branchFor(user);
  if (!branch) return { error: 'missing-user-name' };

  const fetched = await run(cwd, ['fetch', 'origin']);
  if (fetched.code !== 0) return { error: 'fetch-failed', message: fetched.stderr.trim() };

  const local = await run(cwd, ['show-ref', '--verify', '--quiet', `refs/heads/${branch}`]);
  let checked;
  if (local.code === 0) {
    checked = await run(cwd, ['checkout', branch]);
  } else {
    const remote = await run(cwd, ['show-ref', '--verify', '--quiet', `refs/remotes/origin/${branch}`]);
    if (remote.code === 0) checked = await run(cwd, ['checkout', '-b', branch, '--track', `origin/${branch}`]);
    else {
      const base = await defaultBranch(cwd);
      if (!base) return { error: 'no-default-branch' };
      checked = await run(cwd, ['checkout', '-b', branch, base]);
    }
  }
  if (checked.code !== 0) return { error: 'checkout-failed', message: checked.stderr.trim() };

  const status = await run(cwd, ['status', '--porcelain']);
  if (status.stdout.trim()) return { error: 'dirty-worktree' };
  return { branch };
}

async function mergeOriginBase(cwd, b) {
  const merged = await run(cwd, ['merge', '--no-edit', `origin/${b}`]);
  if (merged.code === 0) return { ok: true };
  await run(cwd, ['merge', '--abort']);
  return { ok: false, error: 'sync-failed', message: merged.stderr.trim() };
}

// 提交前拉取最新基准分支并自动合并（本地领先/分叉时自动 merge）
export async function syncBaseBeforeCommit(cwd, { base = 'master' } = {}) {
  const b = String(base || '').trim() || 'master';
  const fetched = await run(cwd, ['fetch', 'origin']);
  if (fetched.code !== 0) return { error: 'fetch-failed', message: fetched.stderr.trim() };
  const merged = await mergeOriginBase(cwd, b);
  if (merged.error) return merged;
  return { ok: true };
}

// 在目标分支（默认 master）上直接工作：确保本地切到 base 并拉取最新 origin/base（分叉时自动合并），且工作区干净。
// 不创建/切到用户分支；用户分支只在提交后由 pushToUserBranch 推送。
export async function prepareWorkOnBase(cwd, { base = 'master', allowDirty = false } = {}) {
  const b = String(base || '').trim() || 'master';
  const fetched = await run(cwd, ['fetch', 'origin']);
  if (fetched.code !== 0) return { error: 'fetch-failed', message: fetched.stderr.trim() };
  const head = await run(cwd, ['rev-parse', '--abbrev-ref', 'HEAD']);
  const cur = head.code === 0 ? head.stdout.trim() : '';
  if (cur !== b) {
    const co = await run(cwd, ['checkout', b]);
    if (co.code !== 0) return { error: 'checkout-failed', message: co.stderr.trim() };
  }
  const merged = await mergeOriginBase(cwd, b);
  if (merged.error) return merged;
  if (!allowDirty) {
    const status = await run(cwd, ['status', '--porcelain']);
    if (status.stdout.trim()) return { error: 'dirty-worktree' };
  }
  return { workBranch: b };
}

// 不切换本地分支：直接把 fromBranch 的当前提交推到远端用户分支 origin/feature/<user>。
export async function pushToUserBranch(cwd, fromBranch, user) {
  const target = branchFor(user);
  if (!target) return { error: 'missing-user-name' };
  const src = String(fromBranch || '').trim();
  if (!src) return { error: 'bad-args' };
  // 用户分支是目标分支的镜像，允许强更（覆盖旧的分叉/残留），但仍用 lease 防止误删他人新提交。
  // 大仓/含构建产物时 push 可能超过 2 分钟，给足超时避免远端已更新但本地超时误判失败。
  const pushed = await run(cwd, ['push', '--force-with-lease', 'origin', `${src}:${target}`], { timeoutMs: 600000 });
  if (pushed.code === 0) return { ok: true, target };
  // 超时/异常后核对远端是否已指向本次提交；已更新则按成功处理，避免后续 merge 被误跳过。
  try {
    const local = await run(cwd, ['rev-parse', 'HEAD'], { timeoutMs: 15000 });
    const remote = await run(cwd, ['ls-remote', 'origin', `refs/heads/${target}`], { timeoutMs: 30000 });
    const remoteSha = String(remote.stdout || '').trim().split(/\s+/)[0] || '';
    if (local.code === 0 && remote.code === 0 && remoteSha && remoteSha === local.stdout.trim()) {
      return { ok: true, target, verified: true };
    }
  } catch { /* fall through */ }
  return { error: 'push-rejected', message: pushed.stderr.trim() };
}

// 相对 base 的改动文件：受控文件（diff）+ 未跟踪文件（ls-files --others），用于自验证报告。
export async function changedFilesSince(cwd, base) {
  const set = new Set();
  const b = String(base || '').trim();
  if (b) {
    const diff = await run(cwd, ['diff', '--name-only', b]);
    if (diff.code === 0) {
      for (const line of diff.stdout.split(/\r?\n/)) {
        const p = line.trim();
        if (p) set.add(p);
      }
    }
  }
  const others = await run(cwd, ['ls-files', '--others', '--exclude-standard']);
  if (others.code === 0) {
    for (const line of others.stdout.split(/\r?\n/)) {
      const p = line.trim();
      if (p) set.add(p);
    }
  }
  return [...set].sort((a, b2) => a.localeCompare(b2));
}

export async function headCommit(cwd) {
  const r = await run(cwd, ['rev-parse', 'HEAD']);
  return r.code === 0 ? r.stdout.trim() : '';
}

export async function commitAll(cwd, message) {
  const status = await run(cwd, ['status', '--porcelain']);
  if (!status.stdout.trim()) return { commit: null };
  const added = await run(cwd, ['add', '-A']);
  if (added.code !== 0) return { error: 'git-add-failed', message: added.stderr.trim() };
  const committed = await run(cwd, ['commit', '-m', message]);
  if (committed.code !== 0) return { error: 'git-commit-failed', message: committed.stderr.trim() };
  const head = await run(cwd, ['rev-parse', 'HEAD']);
  return { commit: head.stdout.trim() };
}

export async function pushBranch(cwd, branch) {
  const first = await run(cwd, ['push', '-u', 'origin', branch]);
  if (first.code === 0) return { ok: true, rebased: false };
  const pull = await run(cwd, ['pull', '--rebase', 'origin', branch]);
  if (pull.code !== 0) {
    await run(cwd, ['rebase', '--abort']);
    return { ok: false, error: 'push-rejected', message: first.stderr.trim() };
  }
  const second = await run(cwd, ['push', '-u', 'origin', branch]);
  return second.code === 0
    ? { ok: true, rebased: true }
    : { ok: false, error: 'push-rejected', message: second.stderr.trim() };
}
