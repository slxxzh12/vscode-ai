import { spawn } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';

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

// 同一用户多个方案并行生成时的独立分支（每个 US 一个分支，避免并行 push/PR 互相覆盖）。
export function usBranchFor(user, us) {
  const seg = String(us || '')
    .replace(/\\/g, '/')
    .split('/')
    .filter(Boolean)
    .pop()
    .replace(/[^A-Za-z0-9._-]+/g, '-')
    .replace(/\.{2,}/g, '-')
    .replace(/^[-.]+|[-.]+$/g, '')
    .slice(0, 80);
  const base = branchFor(user);
  if (base && seg) return `${base}-${seg}`;
  if (base) return base;
  return seg ? `devflow/${seg}` : '';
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
  return pushToBranch(cwd, fromBranch, target);
}

// 把 fromBranch 推到远端指定分支（允许 force-with-lease 覆盖历史，附带超时后的远端核对）。
export async function pushToBranch(cwd, fromBranch, targetBranch) {
  const target = String(targetBranch || '').trim();
  if (!target) return { error: 'missing-target-branch' };
  const src = String(fromBranch || '').trim();
  if (!src) return { error: 'bad-args' };
  // 目标分支允许强更（覆盖旧的分叉/残留），但仍用 lease 防止误删他人新提交。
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

// 为单个 US 准备独立 git worktree（并行生成代码用）：不存在则新建独立分支并挂载 worktree，
// 已存在（重试/续跑）则复用原工作区；allowDirty 时沿用上次失败留下的改动。
export async function ensureWorktree(workDir, { repoDir, base = 'master', branch, allowDirty = false } = {}) {
  const wd = String(workDir || '').trim();
  const repo = String(repoDir || '').trim();
  const br = String(branch || '').trim();
  if (!wd || !repo || !br) return { error: 'bad-args' };
  const b = String(base || '').trim() || 'master';
  const fetched = await run(repo, ['fetch', 'origin']);
  if (fetched.code !== 0) return { error: 'fetch-failed', message: fetched.stderr.trim() };
  let exists = false;
  try { exists = fs.statSync(wd).isDirectory(); } catch { exists = false; }
  if (exists) {
    const inside = await run(wd, ['rev-parse', '--is-inside-work-tree']);
    if (inside.code !== 0 || inside.stdout.trim() !== 'true') {
      try {
        if (!fs.readdirSync(wd).length) fs.rmdirSync(wd); else return { error: 'worktree-invalid' };
      } catch { return { error: 'worktree-invalid' }; }
      exists = false;
    }
  }
  if (!exists) {
    try { fs.mkdirSync(path.dirname(wd), { recursive: true }); } catch { /* git 会报错 */ }
    const remote = await run(repo, ['show-ref', '--verify', '--quiet', `refs/remotes/origin/${b}`]);
    const startRef = remote.code === 0 ? `origin/${b}` : b;
    const hasBranch = await run(repo, ['show-ref', '--verify', '--quiet', `refs/heads/${br}`]);
    const args = hasBranch.code === 0
      ? ['worktree', 'add', wd, br]
      : ['worktree', 'add', '-b', br, wd, startRef];
    const added = await run(repo, args);
    if (added.code !== 0) return { error: 'worktree-add-failed', message: added.stderr.trim() };
  } else {
    const cur = await run(wd, ['rev-parse', '--abbrev-ref', 'HEAD']);
    if (cur.code === 0 && cur.stdout.trim() !== br) {
      const co = await run(wd, ['checkout', br]);
      if (co.code !== 0) return { error: 'checkout-failed', message: co.stderr.trim() };
    }
  }
  if (!allowDirty) {
    const status = await run(wd, ['status', '--porcelain']);
    if (status.stdout.trim()) return { error: 'dirty-worktree' };
  }
  return { workBranch: br };
}

async function worktreeBranchHolder(repoDir, branch) {
  const r = await run(repoDir, ['worktree', 'list', '--porcelain']);
  if (r.code !== 0) return '';
  let cur = '';
  for (const line of r.stdout.split(/\r?\n/)) {
    if (line.startsWith('worktree ')) cur = line.slice('worktree '.length).trim();
    else if (line.startsWith('branch ') && line.slice('branch '.length).trim() === `refs/heads/${branch}`) return cur;
  }
  return '';
}

// 编码前准备用户上传分支 feature/<工号>：
//   - workDir 为独立 worktree（也兼容传主仓目录）；不存在则创建 worktree；
//   - 本地已有该分支 → 直接挂载；本地无、远端有 → 从远端建（保留之前开发提交）；都没有 → 从最新目标分支新建；
//   - 随后把最新目标分支合并进来，再开始按文档开发；
//   - 该分支已被主仓或其他 worktree 占用时返回 branch-in-use。
export async function prepareUserWorktree(workDir, { repoDir, base = 'master', user, allowDirty = false } = {}) {
  const wd = String(workDir || '').trim();
  const repo = String(repoDir || '').trim();
  const u = sanitizeBranchUser(user);
  if (!wd || !repo) return { error: 'bad-args' };
  if (!u) return { error: 'missing-user-name' };
  const branch = branchFor(u);
  const b = String(base || '').trim() || 'master';
  const fetched = await run(repo, ['fetch', 'origin']);
  if (fetched.code !== 0) return { error: 'fetch-failed', message: fetched.stderr.trim() };

  const sameDir = (a, c) => path.resolve(a).replace(/\\/g, '/').toLowerCase() === path.resolve(c).replace(/\\/g, '/').toLowerCase();
  try { await run(repo, ['worktree', 'prune']); } catch { /* ignore */ }
  let exists = false;
  try { exists = fs.statSync(wd).isDirectory(); } catch { exists = false; }
  if (exists) {
    const inside = await run(wd, ['rev-parse', '--is-inside-work-tree']);
    if (inside.code !== 0 || inside.stdout.trim() !== 'true') {
      if (sameDir(wd, repo)) return { error: 'worktree-invalid' };
      try { fs.rmSync(wd, { recursive: true, force: true, maxRetries: 20, retryDelay: 250 }); } catch { return { error: 'worktree-invalid' }; }
      exists = false;
    }
  }
  const holder = await worktreeBranchHolder(repo, branch);
  if (holder && !sameDir(holder, wd)) return { error: 'branch-in-use', message: holder };
  const hasRef = async (ref) => (await run(repo, ['show-ref', '--verify', '--quiet', ref])).code === 0;
  const hasRemote = await hasRef(`refs/remotes/origin/${branch}`);
  const hasLocal = await hasRef(`refs/heads/${branch}`);
  const hasRemoteBase = await hasRef(`refs/remotes/origin/${b}`);
  const baseRef = hasRemoteBase ? `origin/${b}` : b;

  if (exists) {
    const cur = await run(wd, ['rev-parse', '--abbrev-ref', 'HEAD']);
    if (cur.code === 0 && cur.stdout.trim() !== branch) {
      const co = hasLocal
        ? await run(wd, ['checkout', branch])
        : await run(wd, ['checkout', '-b', branch, ...(hasRemote ? [`origin/${branch}`] : [baseRef])]);
      if (co.code !== 0) return { error: 'checkout-failed', message: co.stderr.trim() };
    }
  } else {
    try { fs.mkdirSync(path.dirname(wd), { recursive: true }); } catch { /* git 会报错 */ }
    const startRef = hasRemote ? `origin/${branch}` : baseRef;
    const args = hasLocal
      ? ['worktree', 'add', wd, branch]
      : ['worktree', 'add', '-b', branch, wd, startRef];
    const added = await run(repo, args);
    if (added.code !== 0) return { error: 'worktree-add-failed', message: added.stderr.trim() };
  }

  // 远端存在上传分支时以远端为准：本地分支落后或与远端分叉时对齐到 origin/<branch>
  // （本地未推送旧提交不参与开发，留在 reflog）；仅本地领先（如上次 push 失败留下提交）时保留本地提交。
  if (hasRemote) {
    const isAnc = await run(wd, ['merge-base', '--is-ancestor', `origin/${branch}`, 'HEAD']);
    if (isAnc.code !== 0) {
      const st = await run(wd, ['status', '--porcelain']);
      const dirty = st.code === 0 && !!st.stdout.trim();
      if (!dirty) {
        const aligned = await run(wd, ['reset', '--hard', `origin/${branch}`]);
        if (aligned.code !== 0) return { error: 'reset-failed', message: aligned.stderr.trim() };
      }
    }
  }

  const merged = await run(wd, ['merge', '--no-edit', baseRef]);
  if (merged.code !== 0) {
    await run(wd, ['merge', '--abort']);
    return { error: 'sync-failed', message: merged.stderr.trim() || merged.stdout.trim() };
  }
  if (!allowDirty) {
    const status = await run(wd, ['status', '--porcelain']);
    if (status.stdout.trim()) return { error: 'dirty-worktree' };
  }
  return { workBranch: branch };
}

export async function removeWorktree(repoDir, workDir) {
  const repo = String(repoDir || '').trim();
  const wd = String(workDir || '').trim();
  if (!repo || !wd) return { error: 'bad-args' };
  await run(repo, ['worktree', 'remove', '--force', wd]);
  try {
    if (fs.existsSync(wd)) fs.rmSync(wd, { recursive: true, force: true, maxRetries: 20, retryDelay: 250 });
  } catch { /* best-effort */ }
  await run(repo, ['worktree', 'prune']);
  return { ok: true };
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
  if (first.code === 0) return { ok: true, target: branch, rebased: false };
  const pull = await run(cwd, ['pull', '--rebase', 'origin', branch]);
  if (pull.code !== 0) {
    await run(cwd, ['rebase', '--abort']);
    return { ok: false, error: 'push-rejected', message: first.stderr.trim() };
  }
  const second = await run(cwd, ['push', '-u', 'origin', branch]);
  return second.code === 0
    ? { ok: true, target: branch, rebased: true }
    : { ok: false, error: 'push-rejected', message: second.stderr.trim() };
}
