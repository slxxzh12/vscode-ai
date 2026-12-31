import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { commitPlanBranch, parseScheduleAt } from '../pipeline/plan-submit.js';

function git(cwd, args) {
  const r = spawnSync('git', args, { cwd, encoding: 'utf8', env: { ...process.env, GIT_TERMINAL_PROMPT: '0' } });
  if (r.error) throw r.error;
  if (r.status !== 0) throw new Error(`git ${args.join(' ')} failed: ${r.stderr || r.stdout}`);
  return r.stdout.trim();
}

test('parseScheduleAt：本地日期时间与毫秒时间戳', () => {
  const ms = parseScheduleAt('2026-12-30 22:00');
  assert.equal(ms, new Date(2026, 11, 30, 22, 0, 0, 0).getTime());
  assert.equal(parseScheduleAt('2026-12-30T22:00:05'), new Date(2026, 11, 30, 22, 0, 5, 0).getTime());
  assert.equal(parseScheduleAt('20261230220000'), new Date(2026, 11, 30, 22, 0, 0, 0).getTime());
  const now = Date.now();
  assert.equal(parseScheduleAt(now), Math.round(now));
  assert.equal(parseScheduleAt(''), null);
  assert.equal(parseScheduleAt('bad-time'), null);
});

test('commitPlanBranch：把方案文档提交到 feature/<工号> 分支并推送、发起合并', async () => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'plan-submit-'));
  const remote = path.join(tmp, 'remote.git');
  const repo = path.join(tmp, 'docsrepo');
  fs.mkdirSync(remote, { recursive: true });
  fs.mkdirSync(path.join(repo, 'docs', 'version'), { recursive: true });
  git(remote, ['init', '--bare']);
  git(repo, ['init']);
  git(repo, ['checkout', '-b', 'master']);
  git(repo, ['config', 'user.name', 'tester']);
  git(repo, ['config', 'user.email', 'tester@example.com']);
  fs.writeFileSync(path.join(repo, 'README.md'), '# docs\n', 'utf8');
  git(repo, ['add', '-A']);
  git(repo, ['commit', '-m', 'init']);
  git(repo, ['remote', 'add', 'origin', remote]);
  git(repo, ['push', '-u', 'origin', 'master']);

  const us = 'US000123-20261230-演示方案';
  const usDir = path.join(repo, 'docs', 'version', us);
  fs.mkdirSync(usDir, { recursive: true });
  fs.writeFileSync(path.join(usDir, '方案设计.md'), '# 方案设计\n', 'utf8');

  const calls = [];
  const r = await commitPlanBranch({
    solutionDir: path.join(repo, 'docs', 'version'),
    us,
    branchUser: 'E00123',
    base: 'master',
    merge: async (opts) => { calls.push(opts); return { ok: true, provider: 'gitee', url: 'https://gitee.com/a/b/pulls/1' }; },
  });
  assert.equal(r.ok, true);
  assert.equal(r.branch, 'feature/E00123');
  assert.equal(r.mergeUrl, 'https://gitee.com/a/b/pulls/1');
  assert.equal(calls.length, 1);
  assert.equal(calls[0].branch, 'feature/E00123');
  assert.equal(calls[0].autoMerge, false);

  const log = git(remote, ['log', '--format=%an', 'feature/E00123', '--', `docs/version/${us}`]);
  assert.equal(log, 'E00123', '文档提交作者应为登录工号');
  const files = git(remote, ['-c', 'core.quotepath=false', 'ls-tree', '-r', '--name-only', 'feature/E00123']);
  assert.match(files, new RegExp(`docs/version/${us}/`));
  assert.equal(git(repo, ['rev-parse', '--abbrev-ref', 'HEAD']), 'master', '不切换文档仓当前分支');
});

test('commitPlanBranch：当前分支就是 feature/<工号> 时保留源目录并提交推送', async () => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'plan-submit-same-'));
  const remote = path.join(tmp, 'remote.git');
  const repo = path.join(tmp, 'docsrepo');
  fs.mkdirSync(remote, { recursive: true });
  fs.mkdirSync(path.join(repo, 'docs', 'version'), { recursive: true });
  git(remote, ['init', '--bare']);
  git(repo, ['init']);
  git(repo, ['checkout', '-b', 'master']);
  git(repo, ['config', 'user.name', 'tester']);
  git(repo, ['config', 'user.email', 'tester@example.com']);
  fs.writeFileSync(path.join(repo, 'README.md'), '# docs\n', 'utf8');
  git(repo, ['add', '-A']);
  git(repo, ['commit', '-m', 'init']);
  git(repo, ['remote', 'add', 'origin', remote]);
  git(repo, ['push', '-u', 'origin', 'master']);
  git(repo, ['checkout', '-b', 'feature/E00123']);

  const us = 'US000124-20261230-同分支方案';
  const usDir = path.join(repo, 'docs', 'version', us);
  fs.mkdirSync(usDir, { recursive: true });
  fs.writeFileSync(path.join(usDir, '方案设计.md'), '# 同分支方案\n', 'utf8');

  const r = await commitPlanBranch({
    solutionDir: path.join(repo, 'docs', 'version'),
    us,
    branchUser: 'E00123',
    base: 'master',
    merge: async () => ({ ok: true, provider: 'gitee', url: 'https://gitee.com/a/b/pulls/2' }),
  });
  assert.equal(r.ok, true);
  assert.equal(r.branch, 'feature/E00123');
  assert.equal(fs.readFileSync(path.join(usDir, '方案设计.md'), 'utf8'), '# 同分支方案\n', '源目录不应被删除');
  const files = git(remote, ['-c', 'core.quotepath=false', 'ls-tree', '-r', '--name-only', 'feature/E00123']);
  assert.match(files, new RegExp(`docs/version/${us}/`));
});
