import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import {
  sanitizeBranchUser, branchFor, usBranchFor, getGitUserName, prepareUserBranch, commitAll, pushBranch, detectRemoteDefault,
  prepareWorkOnBase, pushToUserBranch, pushToBranch, syncBaseBeforeCommit, ensureWorktree, removeWorktree,
  prepareUserWorktree,
} from '../pipeline/us-git.js';

function git(cwd, args) {
  return execFileSync('git', args, { cwd, encoding: 'utf8' }).trim();
}

function tempRepo() {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'df-us-git-'));
  const bare = path.join(root, 'remote.git');
  const work = path.join(root, 'work');
  execFileSync('git', ['init', '--bare', bare]);
  execFileSync('git', ['init', work]);
  git(work, ['config', 'user.email', 'dev@example.com']);
  git(work, ['config', 'user.name', 'zhangsan']);
  fs.writeFileSync(path.join(work, 'README.md'), 'init\n');
  git(work, ['add', '-A']);
  git(work, ['commit', '-m', 'init']);
  git(work, ['branch', '-M', 'master']);
  git(work, ['remote', 'add', 'origin', bare]);
  git(work, ['push', '-u', 'origin', 'master']);
  return { root, bare, work };
}

test('us-git：分支名清洗', () => {
  assert.equal(sanitizeBranchUser('  zhang san  '), 'zhang-san');
  assert.equal(sanitizeBranchUser('a~b^c:d*e[f'), 'a-b-c-d-e-f');
  assert.equal(branchFor('zhang san'), 'feature/zhang-san');
  assert.equal(branchFor('   '), '');
});

test('us-git：读取 user.name 并创建 feature 分支', async () => {
  const { work } = tempRepo();
  assert.equal(await getGitUserName(work), 'zhangsan');
  assert.equal(await detectRemoteDefault(work), 'master');
  const r = await prepareUserBranch(work, 'zhangsan');
  assert.equal(r.branch, 'feature/zhangsan');
  assert.equal(git(work, ['rev-parse', '--abbrev-ref', 'HEAD']), 'feature/zhangsan');
});

test('us-git：脏工作区拒绝', async () => {
  const { work } = tempRepo();
  fs.writeFileSync(path.join(work, 'dirty.txt'), 'x');
  const r = await prepareUserBranch(work, 'zhangsan');
  assert.equal(r.error, 'dirty-worktree');
});

test('us-git：提交并推送分支', async () => {
  const { work, bare } = tempRepo();
  await prepareUserBranch(work, 'zhangsan');
  fs.writeFileSync(path.join(work, 'a.txt'), 'a');
  const c = await commitAll(work, 'feat(US000001): demo');
  assert.equal(c.commit.length, 40);
  const p = await pushBranch(work, 'feature/zhangsan');
  assert.equal(p.ok, true);
  const branches = execFileSync('git', ['branch'], { cwd: bare, encoding: 'utf8' });
  assert.match(branches, /feature\/zhangsan/);
});

test('us-git：并行模式为每个 US 创建独立 worktree 与分支，可各自提交推送并清理', async () => {
  const { root, bare, work } = tempRepo();
  assert.equal(usBranchFor('zhangsan', 'F0001-x/US000001-demo'), 'feature/zhangsan-US000001-demo');
  const wd1 = path.join(root, 'wt1');
  const wd2 = path.join(root, 'wt2');
  const b1 = usBranchFor('zhangsan', 'US000001-a');
  const b2 = usBranchFor('zhangsan', 'US000002-b');
  const r1 = await ensureWorktree(wd1, { repoDir: work, base: 'master', branch: b1 });
  const r2 = await ensureWorktree(wd2, { repoDir: work, base: 'master', branch: b2 });
  assert.equal(r1.workBranch, b1);
  assert.equal(r2.workBranch, b2);
  assert.equal(git(wd1, ['rev-parse', '--abbrev-ref', 'HEAD']), b1);
  assert.equal(git(wd2, ['rev-parse', '--abbrev-ref', 'HEAD']), b2);
  fs.writeFileSync(path.join(wd1, 'a.txt'), 'a');
  fs.writeFileSync(path.join(wd2, 'b.txt'), 'b');
  assert.equal((await commitAll(wd1, 'feat: a')).commit.length, 40);
  assert.equal((await commitAll(wd2, 'feat: b')).commit.length, 40);
  assert.equal((await pushToBranch(wd1, b1, b1)).ok, true);
  assert.equal((await pushToBranch(wd2, b2, b2)).ok, true);
  const remoteBranches = execFileSync('git', ['branch', '-a'], { cwd: bare, encoding: 'utf8' });
  assert.match(remoteBranches, new RegExp(b1.replace(/\//g, '\\/')));
  assert.match(remoteBranches, new RegExp(b2.replace(/\//g, '\\/')));
  await removeWorktree(work, wd1);
  await removeWorktree(work, wd2);
  assert.equal(fs.existsSync(wd1), false);
  assert.equal(fs.existsSync(wd2), false);
});

test('us-git：prepareUserWorktree 切到 feature/<工号> 并合并最新目标分支，保留之前开发提交', async () => {
  const { root, bare, work } = tempRepo();
  const other = path.join(root, 'other');
  execFileSync('git', ['clone', bare, other]);
  git(other, ['config', 'user.email', 'dev@example.com']);
  git(other, ['config', 'user.name', 'lisi']);
  fs.writeFileSync(path.join(other, 'base1.txt'), 'b1');
  git(other, ['add', '-A']);
  git(other, ['commit', '-m', 'base commit 1']);
  git(other, ['push', 'origin', 'master']);

  const wd = path.join(root, 'wt-zhangsan');
  const r1 = await prepareUserWorktree(wd, { repoDir: work, base: 'master', user: 'zhangsan' });
  assert.equal(r1.workBranch, 'feature/zhangsan');
  assert.equal(git(wd, ['rev-parse', '--abbrev-ref', 'HEAD']), 'feature/zhangsan');
  assert.equal(fs.existsSync(path.join(wd, 'base1.txt')), true, '应包含最新目标分支代码');

  fs.writeFileSync(path.join(wd, 'dev.txt'), 'dev');
  const c = await commitAll(wd, 'feat: dev');
  assert.equal(c.commit.length, 40);
  assert.equal((await pushBranch(wd, 'feature/zhangsan')).ok, true);
  await removeWorktree(work, wd);

  fs.writeFileSync(path.join(other, 'base2.txt'), 'b2');
  git(other, ['add', '-A']);
  git(other, ['commit', '-m', 'base commit 2']);
  git(other, ['push', 'origin', 'master']);

  const wd2 = path.join(root, 'wt-zhangsan-2');
  const r2 = await prepareUserWorktree(wd2, { repoDir: work, base: 'master', user: 'zhangsan' });
  assert.equal(r2.workBranch, 'feature/zhangsan');
  assert.equal(fs.existsSync(path.join(wd2, 'dev.txt')), true, '应保留之前开发提交');
  assert.equal(fs.existsSync(path.join(wd2, 'base2.txt')), true, '应合并最新目标分支代码');
});

test('us-git：prepareUserWorktree 重复进入同一 worktree 幂等，并继续同步最新目标分支', async () => {
  const { root, bare, work } = tempRepo();
  const wd = path.join(root, 'wt-reuse');
  const r1 = await prepareUserWorktree(wd, { repoDir: work, base: 'master', user: 'zhangsan' });
  assert.equal(r1.workBranch, 'feature/zhangsan');
  fs.writeFileSync(path.join(wd, 'dev.txt'), 'dev');
  await commitAll(wd, 'feat: dev');
  const other = path.join(root, 'other');
  execFileSync('git', ['clone', bare, other]);
  git(other, ['config', 'user.email', 'dev@example.com']);
  git(other, ['config', 'user.name', 'lisi']);
  fs.writeFileSync(path.join(other, 'base3.txt'), 'b3');
  git(other, ['add', '-A']);
  git(other, ['commit', '-m', 'base commit 3']);
  git(other, ['push', 'origin', 'master']);
  const r2 = await prepareUserWorktree(wd, { repoDir: work, base: 'master', user: 'zhangsan' });
  assert.equal(r2.error, undefined);
  assert.equal(git(wd, ['rev-parse', '--abbrev-ref', 'HEAD']), 'feature/zhangsan');
  assert.equal(fs.existsSync(path.join(wd, 'dev.txt')), true);
  assert.equal(fs.existsSync(path.join(wd, 'base3.txt')), true);
});

test('us-git：prepareUserWorktree 本地分支与远端上传分支分叉时以远端为准并在其上合并目标分支', async () => {
  const { root, bare, work } = tempRepo();
  const other = path.join(root, 'other');
  execFileSync('git', ['clone', bare, other]);
  git(other, ['config', 'user.email', 'dev@example.com']);
  git(other, ['config', 'user.name', 'lisi']);
  git(other, ['checkout', '-b', 'feature/zhangsan']);
  fs.writeFileSync(path.join(other, 'remote-dev.txt'), 'remote dev');
  git(other, ['add', '-A']);
  git(other, ['commit', '-m', 'feat: remote dev']);
  git(other, ['push', '-u', 'origin', 'feature/zhangsan']);

  git(work, ['checkout', '-b', 'feature/zhangsan']);
  fs.writeFileSync(path.join(work, 'local-old.txt'), 'local old');
  git(work, ['add', '-A']);
  git(work, ['commit', '-m', 'feat: stale local']);
  git(work, ['checkout', 'master']);

  const wd = path.join(root, 'wt-diverge');
  const r = await prepareUserWorktree(wd, { repoDir: work, base: 'master', user: 'zhangsan' });
  assert.equal(r.error, undefined);
  assert.equal(r.workBranch, 'feature/zhangsan');
  assert.equal(git(wd, ['rev-parse', 'HEAD']), git(wd, ['rev-parse', 'origin/feature/zhangsan']));
  assert.equal(fs.existsSync(path.join(wd, 'remote-dev.txt')), true, '应使用远端上传分支已有开发');
  assert.equal(fs.existsSync(path.join(wd, 'local-old.txt')), false, '本地未推送旧提交不参与开发');
});

test('us-git：prepareUserWorktree 清理上次失败遗留的非 git 目录后重建 worktree', async () => {
  const { root, work } = tempRepo();
  const wd = path.join(root, 'wt-leftover');
  fs.mkdirSync(path.join(wd, 'junk'), { recursive: true });
  fs.writeFileSync(path.join(wd, 'README.md'), 'leftover\n');
  const r = await prepareUserWorktree(wd, { repoDir: work, base: 'master', user: 'zhangsan' });
  assert.equal(r.error, undefined);
  assert.equal(r.workBranch, 'feature/zhangsan');
  assert.equal(git(wd, ['rev-parse', '--abbrev-ref', 'HEAD']), 'feature/zhangsan');
  assert.equal(fs.existsSync(path.join(wd, 'junk')), false, '遗留目录应被清理');
});

test('us-git：prepareUserWorktree 分支被主仓占用时报 branch-in-use', async () => {
  const { root, work } = tempRepo();
  git(work, ['checkout', '-b', 'feature/zhangsan']);
  const wd = path.join(root, 'wt-occupied');
  const r = await prepareUserWorktree(wd, { repoDir: work, base: 'master', user: 'zhangsan' });
  assert.equal(r.error, 'branch-in-use');
});

test('us-git：prepareWorkOnBase 在本地与远端分叉时自动合并最新 master', async () => {
  const { root, bare, work } = tempRepo();
  fs.writeFileSync(path.join(work, 'local.txt'), 'local');
  git(work, ['add', '-A']);
  git(work, ['commit', '-m', 'local leftover']);
  const other = path.join(root, 'other');
  execFileSync('git', ['clone', bare, other]);
  git(other, ['config', 'user.email', 'dev@example.com']);
  git(other, ['config', 'user.name', 'lisi']);
  fs.writeFileSync(path.join(other, 'remote.txt'), 'remote');
  git(other, ['add', '-A']);
  git(other, ['commit', '-m', 'remote commit']);
  git(other, ['push', 'origin', 'master']);
  const r = await prepareWorkOnBase(work, { base: 'master' });
  assert.equal(r.workBranch, 'master');
  assert.equal(fs.existsSync(path.join(work, 'local.txt')), true);
  assert.equal(fs.existsSync(path.join(work, 'remote.txt')), true);
});

test('us-git：syncBaseBeforeCommit 拉取最新并自动合并，保留未提交改动', async () => {
  const { root, bare, work } = tempRepo();
  const other = path.join(root, 'other');
  execFileSync('git', ['clone', bare, other]);
  git(other, ['config', 'user.email', 'dev@example.com']);
  git(other, ['config', 'user.name', 'lisi']);
  fs.writeFileSync(path.join(other, 'remote2.txt'), 'remote2');
  git(other, ['add', '-A']);
  git(other, ['commit', '-m', 'remote commit 2']);
  git(other, ['push', 'origin', 'master']);
  fs.writeFileSync(path.join(work, 'ai.txt'), 'ai');
  const s = await syncBaseBeforeCommit(work, { base: 'master' });
  assert.equal(s.ok, true);
  assert.equal(fs.existsSync(path.join(work, 'remote2.txt')), true);
  assert.equal(fs.readFileSync(path.join(work, 'ai.txt'), 'utf8'), 'ai');
});

test('us-git：在 master 上工作、不切用户分支，commit 后 push 到用户分支', async () => {
  const { work, bare } = tempRepo();
  const r = await prepareWorkOnBase(work, { base: 'master' });
  assert.equal(r.workBranch, 'master');
  assert.equal(git(work, ['rev-parse', '--abbrev-ref', 'HEAD']), 'master');
  fs.writeFileSync(path.join(work, 'm.txt'), 'm');
  const c = await commitAll(work, 'feat(US000003): demo');
  assert.equal(c.commit.length, 40);
  const p = await pushToUserBranch(work, 'master', 'zhangsan');
  assert.equal(p.ok, true);
  assert.equal(p.target, 'feature/zhangsan');
  // 本地仍停留在 master：没有 checkout 到用户分支
  assert.equal(git(work, ['rev-parse', '--abbrev-ref', 'HEAD']), 'master');
  const remoteHead = execFileSync('git', ['rev-parse', 'feature/zhangsan'], { cwd: bare, encoding: 'utf8' }).trim();
  assert.equal(remoteHead, c.commit);
});
