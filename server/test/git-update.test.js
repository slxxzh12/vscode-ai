import { test } from 'node:test';
import assert from 'node:assert/strict';
import { updateGitDirs } from '../git-update.js';

test('updateGitDirs：去空去重，依次 rev-parse + pull --ff-only', async () => {
  const calls = [];
  const r = await updateGitDirs([' D:\\a ', '', 'D:\\a'], {
    exists: () => true,
    runGit: async (args) => { calls.push(args); return 'Already up to date.\n'; },
  });
  assert.equal(r.results.length, 1);
  assert.deepEqual(r.results[0], { dir: 'D:\\a', ok: true, code: 'ok', message: 'Already up to date.' });
  assert.deepEqual(calls[0], ['-C', 'D:\\a', 'rev-parse', '--is-inside-work-tree']);
  assert.deepEqual(calls[1], ['-C', 'D:\\a', 'pull', '--ff-only']);
});

test('updateGitDirs：目录不存在返回 not-found 且不调用 git', async () => {
  const calls = [];
  const r = await updateGitDirs(['D:\\missing'], {
    exists: () => false,
    runGit: async (args) => { calls.push(args); return ''; },
  });
  assert.equal(calls.length, 0);
  assert.deepEqual(r.results, [{ dir: 'D:\\missing', ok: false, code: 'not-found', message: 'directory not found' }]);
});

test('updateGitDirs：非 git 目录返回 not-a-repo，且继续处理其它目录', async () => {
  const r = await updateGitDirs(['D:\\plain', 'D:\\repo'], {
    exists: () => true,
    runGit: async (args) => {
      if (args[1] === 'D:\\plain') { const e = new Error('not a git repository'); e.code = 'git-failed'; throw e; }
      return 'up to date';
    },
  });
  assert.equal(r.results[0].ok, false);
  assert.equal(r.results[0].code, 'not-a-repo');
  assert.equal(r.results[1].ok, true);
});

test('updateGitDirs：pull 失败返回 git-failed 与该目录错误信息', async () => {
  const r = await updateGitDirs(['D:\\repo'], {
    exists: () => true,
    runGit: async (args) => {
      if (args.includes('rev-parse')) return 'true';
      const e = new Error('fatal: Not possible to fast-forward'); e.code = 'git-failed';
      throw e;
    },
  });
  assert.equal(r.results[0].ok, false);
  assert.equal(r.results[0].code, 'git-failed');
  assert.match(r.results[0].message, /fast-forward/);
});

function divergedRun(calls, overrides = {}) {
  return async (args) => {
    calls.push(args);
    if (args.includes('--is-inside-work-tree')) return 'true';
    if (args.includes('pull')) {
      const e = new Error('fatal: Not possible to fast-forward, aborting.');
      e.code = 'git-failed';
      throw e;
    }
    if (args.includes('status')) return overrides.status ?? '';
    if (args.includes('--abbrev-ref')) return overrides.branch ?? 'master\n';
    if (args.includes('fetch')) return '';
    if (args.includes('rebase') && args.includes('--abort')) return '';
    if (args.includes('rebase')) {
      if (overrides.rebaseError) throw new Error(overrides.rebaseError);
      return 'Successfully rebased and updated refs/heads/master.\n';
    }
    return '';
  };
}

test('updateGitDirs：分叉且 autoRebase 时自动 rebase 保留本地提交', async () => {
  const calls = [];
  const r = await updateGitDirs(['D:\\repo'], {
    autoRebase: true,
    exists: () => true,
    runGit: divergedRun(calls),
  });
  assert.equal(r.results[0].ok, true);
  assert.equal(r.results[0].code, 'rebased');
  assert.match(r.results[0].message, /rebased/);
  assert.ok(calls.some((a) => a.includes('fetch')));
  assert.ok(calls.some((a) => a.includes('rebase') && a.includes('origin/master')));
});

test('updateGitDirs：工作树有本地改动时不做 autoRebase', async () => {
  const calls = [];
  const r = await updateGitDirs(['D:\\repo'], {
    autoRebase: true,
    exists: () => true,
    runGit: divergedRun(calls, { status: ' M a.js\n' }),
  });
  assert.equal(r.results[0].ok, false);
  assert.equal(r.results[0].code, 'dirty-worktree');
  assert.ok(!calls.some((a) => a.includes('fetch')));
});

test('updateGitDirs：autoRebase 冲突时 abort 并返回 rebase-conflict', async () => {
  const calls = [];
  const r = await updateGitDirs(['D:\\repo'], {
    autoRebase: true,
    exists: () => true,
    runGit: divergedRun(calls, { rebaseError: 'CONFLICT (content): Merge conflict in a.js' }),
  });
  assert.equal(r.results[0].ok, false);
  assert.equal(r.results[0].code, 'rebase-conflict');
  assert.ok(calls.some((a) => a.includes('rebase') && a.includes('--abort')));
});

test('updateGitDirs：detached HEAD 时不做 autoRebase', async () => {
  const calls = [];
  const r = await updateGitDirs(['D:\\repo'], {
    autoRebase: true,
    exists: () => true,
    runGit: divergedRun(calls, { branch: 'HEAD\n' }),
  });
  assert.equal(r.results[0].ok, false);
  assert.equal(r.results[0].code, 'detached-head');
  assert.ok(!calls.some((a) => a.includes('fetch')));
});
