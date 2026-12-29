import { test } from 'node:test';
import assert from 'node:assert/strict';
import { openGitSwitchConsole, isSafeBranchName } from '../git-switch-console.js';

function fakeSpawn(record) {
  return (file, args, opts) => {
    record.push({ file, args, opts });
    return { unref() { record.push({ file: 'unref' }); } };
  };
}

test('isSafeBranchName 校验分支名，拒绝命令注入字符', () => {
  assert.equal(isSafeBranchName('feature/x'), true);
  assert.equal(isSafeBranchName('release-1.2_hotfix'), true);
  assert.equal(isSafeBranchName(''), false);
  assert.equal(isSafeBranchName('-x'), false);
  assert.equal(isSafeBranchName('a&&calc'), false);
  assert.equal(isSafeBranchName('a;rm'), false);
});

test('openGitSwitchConsole: win 拉起 cmd /k git switch 且脱离当前进程', () => {
  const rec = [];
  const ok = openGitSwitchConsole('C:\\repo', 'feature/x', { platform: 'win32', spawn: fakeSpawn(rec) });
  assert.equal(ok, true);
  assert.match(rec[0].file, /cmd(\.exe)?$/i);
  assert.deepEqual(rec[0].args, ['/k', 'git switch feature/x']);
  assert.equal(rec[0].opts.cwd, 'C:\\repo');
  assert.equal(rec[0].opts.detached, true);
  assert.equal(rec[0].opts.windowsHide, false);
  assert.equal(rec[1].file, 'unref');
});

test('openGitSwitchConsole: 非 win 直接拉起 git switch；非法分支不 spawn', () => {
  const rec = [];
  assert.equal(openGitSwitchConsole('/repo', 'dev', { platform: 'linux', spawn: fakeSpawn(rec) }), true);
  assert.equal(rec[0].file, 'git');
  assert.deepEqual(rec[0].args, ['switch', 'dev']);
  assert.equal(rec[0].opts.detached, true);

  const rec2 = [];
  assert.equal(openGitSwitchConsole('C:\\repo', 'a;rm', { platform: 'win32', spawn: fakeSpawn(rec2) }), false);
  assert.equal(rec2.length, 0);
});
