import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {
  validateRemoteUrl,
  normalizeRemote,
  extractRepoUrl,
  detectReadmeRepoUrl,
  fetchCodeRepo,
} from '../pipeline/code-repo-fetch.js';

function tmpBase() {
  return fs.mkdtempSync(path.join(os.tmpdir(), 'df-code-fetch-'));
}

// 假 git：repos 记录“是仓库的目录 -> origin”；返回可记录的 clone/pull 结果。
function makeGit({ repos = new Map(), pull = { code: 0, stdout: '', stderr: '' }, clone = { code: 0, stdout: '', stderr: '' } } = {}) {
  const calls = [];
  async function git(args, opts = {}) {
    calls.push({ args, opts });
    if (args[0] === '-C' && args[2] === 'rev-parse') {
      return repos.has(args[1]) ? { code: 0, stdout: '.git', stderr: '' } : { code: 128, stdout: '', stderr: 'not a git repository' };
    }
    if (args[0] === '-C' && args[2] === 'remote') {
      return repos.has(args[1]) ? { code: 0, stdout: repos.get(args[1]), stderr: '' } : { code: 1, stdout: '', stderr: '' };
    }
    if (args[0] === 'clone') return clone;
    if (args[0] === 'pull') return pull;
    return { code: 0, stdout: '', stderr: '' };
  }
  git.calls = calls;
  return git;
}

test('validateRemoteUrl：只接受 http(s)/git@，拒绝本地路径与危险字符', () => {
  assert.equal(validateRemoteUrl('https://github.com/owner/repo.git'), 'https://github.com/owner/repo.git');
  assert.equal(validateRemoteUrl('http://intranet.local/team/repo'), 'http://intranet.local/team/repo');
  assert.equal(validateRemoteUrl('git@gitee.com:owner/repo.git'), 'git@gitee.com:owner/repo.git');

  assert.equal(validateRemoteUrl('file:///tmp/repo'), '');
  assert.equal(validateRemoteUrl('ssh://git@host/owner/repo'), '');
  assert.equal(validateRemoteUrl('C:\\code\\repo'), '');
  assert.equal(validateRemoteUrl('/home/user/repo'), '');
  assert.equal(validateRemoteUrl('https://github.com/a b/repo'), '');
  assert.equal(validateRemoteUrl('https://github.com/a;rm -rf/repo'), '');
  assert.equal(validateRemoteUrl('--upload-pack=calc'), '');
  assert.equal(validateRemoteUrl(''), '');
});

test('normalizeRemote：https 与 git@ 视为同一仓库', () => {
  assert.equal(normalizeRemote('https://github.com/owner/repo.git'), normalizeRemote('git@github.com:owner/repo.git'));
  assert.equal(normalizeRemote('https://gitee.com/owner/repo/'), 'gitee.com/owner/repo');
});

test('extractRepoUrl：README 多个链接只取第一个合法地址', () => {
  const text = 'see [bad](file:///c/tmp) and [repo](https://github.com/owner/repo.git) then https://github.com/other/x';
  assert.equal(extractRepoUrl(text), 'https://github.com/owner/repo.git');
  assert.equal(extractRepoUrl('代码仓：git@gitee.com:owner/repo.git'), 'git@gitee.com:owner/repo.git');
  assert.equal(extractRepoUrl('no links here'), '');
});

test('detectReadmeRepoUrl：README.md 缺失时回退 README.zh-CN.md', () => {
  const base = tmpBase();
  fs.writeFileSync(path.join(base, 'README.zh-CN.md'), '[code](https://gitee.com/o/r.git)', 'utf8');
  const r = detectReadmeRepoUrl(base);
  assert.ok(r);
  assert.equal(r.url, 'https://gitee.com/o/r.git');
});

test('fetchCodeRepo：无 README 返回 no-readme，不执行 clone', async () => {
  const base = tmpBase();
  const git = makeGit();
  const r = await fetchCodeRepo(base, { git });
  assert.equal(r.ok, false);
  assert.equal(r.error, 'no-readme');
  assert.equal(git.calls.some((c) => c.args[0] === 'clone'), false);
});

test('fetchCodeRepo：README 无地址返回 no-url', async () => {
  const base = tmpBase();
  fs.writeFileSync(path.join(base, 'README.md'), 'no repo url here', 'utf8');
  const r = await fetchCodeRepo(base, { git: makeGit() });
  assert.equal(r.error, 'no-url');
});

test('fetchCodeRepo：显式非法地址返回 bad-url', async () => {
  const base = tmpBase();
  const r = await fetchCodeRepo(base, { url: 'file:///tmp/x', git: makeGit() });
  assert.equal(r.error, 'bad-url');
});

test('fetchCodeRepo：当前目录没有代码时 clone 到 <base>/code', async () => {
  const base = tmpBase();
  fs.writeFileSync(path.join(base, 'README.md'), '[repo](https://github.com/owner/repo)', 'utf8');
  const git = makeGit();
  const r = await fetchCodeRepo(base, { git });
  assert.equal(r.ok, true);
  assert.equal(r.layout, 'subdir');
  assert.equal(r.action, 'cloned');
  assert.equal(r.path, path.join(base, 'code'));
  assert.equal(r.url, 'https://github.com/owner/repo');
  const cloneCall = git.calls.find((c) => c.args[0] === 'clone');
  assert.deepEqual(cloneCall.args, ['clone', '--', 'https://github.com/owner/repo', path.join(base, 'code')]);
});

test('fetchCodeRepo：auto 命中根目录仓库 origin 时在根目录 pull', async () => {
  const base = tmpBase();
  fs.writeFileSync(path.join(base, 'README.md'), 'https://github.com/owner/repo.git', 'utf8');
  const repos = new Map([[base, 'git@github.com:owner/repo.git']]);
  const git = makeGit({ repos });
  const r = await fetchCodeRepo(base, { git });
  assert.equal(r.ok, true);
  assert.equal(r.layout, 'root');
  assert.equal(r.action, 'pulled');
  assert.equal(r.path, base);
});

test('fetchCodeRepo：auto 命中 code 子目录仓库 origin 时在子目录 pull', async () => {
  const base = tmpBase();
  const codeDir = path.join(base, 'code');
  fs.mkdirSync(codeDir);
  fs.writeFileSync(path.join(base, 'README.md'), 'https://github.com/owner/repo', 'utf8');
  const repos = new Map([[codeDir, 'https://github.com/owner/repo.git']]);
  const git = makeGit({ repos });
  const r = await fetchCodeRepo(base, { git });
  assert.equal(r.ok, true);
  assert.equal(r.layout, 'subdir');
  assert.equal(r.action, 'pulled');
  assert.equal(r.path, codeDir);
});

test('fetchCodeRepo：origin 不一致返回 remote-mismatch，不覆盖', async () => {
  const base = tmpBase();
  const codeDir = path.join(base, 'code');
  fs.mkdirSync(codeDir);
  const repos = new Map([[codeDir, 'https://github.com/other/repo']]);
  const git = makeGit({ repos });
  const r = await fetchCodeRepo(base, { url: 'https://github.com/owner/repo', git });
  assert.equal(r.ok, false);
  assert.equal(r.error, 'remote-mismatch');
  assert.equal(git.calls.some((c) => c.args[0] === 'clone' || c.args[0] === 'pull'), false);
});

test('fetchCodeRepo：code 子目录非 git 仓库且非空返回 not-a-repo', async () => {
  const base = tmpBase();
  const codeDir = path.join(base, 'code');
  fs.mkdirSync(codeDir);
  fs.writeFileSync(path.join(codeDir, 'keep.txt'), 'x', 'utf8');
  const r = await fetchCodeRepo(base, { url: 'https://github.com/owner/repo', git: makeGit() });
  assert.equal(r.error, 'not-a-repo');
});

test('fetchCodeRepo：根目录布局且 <base> 非空非仓库拒绝 clone', async () => {
  const base = tmpBase();
  fs.writeFileSync(path.join(base, 'doc.md'), 'x', 'utf8');
  const r = await fetchCodeRepo(base, { url: 'https://github.com/owner/repo', layout: 'root', git: makeGit() });
  assert.equal(r.error, 'not-a-repo');
});

test('fetchCodeRepo：根目录布局且 <base> 为空时 clone 到根', async () => {
  const base = tmpBase();
  const git = makeGit();
  const r = await fetchCodeRepo(base, { url: 'https://github.com/owner/repo', layout: 'root', git });
  assert.equal(r.ok, true);
  assert.equal(r.layout, 'root');
  assert.equal(r.action, 'cloned');
  assert.equal(r.path, base);
});

test('fetchCodeRepo：pull 失败返回 pull-failed 且不泄露令牌', async () => {
  const base = tmpBase();
  const codeDir = path.join(base, 'code');
  fs.mkdirSync(codeDir);
  // 用拼接构造带凭据的远端地址，避免源码中出现形如 scheme://user:pass@ 的字面量。
  const credUrl = ['https://', 'user', ':', 'secret-token', '@github.com/owner/repo.git'].join('');
  const repos = new Map([[codeDir, credUrl]]);
  const git = makeGit({ repos, pull: { code: 1, stdout: '', stderr: `fatal: ${credUrl} failed` } });
  const r = await fetchCodeRepo(base, { url: 'https://github.com/owner/repo', git });
  assert.equal(r.ok, false);
  assert.equal(r.error, 'pull-failed');
  assert.equal(String(r.message).includes('secret-token'), false);
});

test('fetchCodeRepo：clone 失败返回 clone-failed', async () => {
  const base = tmpBase();
  const git = makeGit({ clone: { code: 128, stdout: '', stderr: 'fatal: could not clone' } });
  const r = await fetchCodeRepo(base, { url: 'https://github.com/owner/repo', git });
  assert.equal(r.ok, false);
  assert.equal(r.error, 'clone-failed');
});
