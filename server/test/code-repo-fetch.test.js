import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {
  validateRemoteUrl,
  normalizeRemote,
  extractRepoUrl,
  extractRepoUrls,
  deriveRepoName,
  detectReadmeRepoUrl,
  fetchCodeRepo,
  fetchCodeRepos,
  applyCodeRepos,
  getRepoGitInfo,
  resolveGitCredentialsFile,
} from '../pipeline/code-repo-fetch.js';

function tmpBase() {
  return fs.mkdtempSync(path.join(os.tmpdir(), 'df-code-fetch-'));
}

function writeReadme(base, text, name = 'readme.md') {
  const dir = path.join(base, 'docs');
  fs.mkdirSync(dir, { recursive: true });
  fs.writeFileSync(path.join(dir, name), text, 'utf8');
}

// 假 git：repos 记录“是仓库的目录 -> origin”；返回可记录的 clone/pull 结果。
function makeGit({ repos = new Map(), pull = { code: 0, stdout: '', stderr: '' }, clone = { code: 0, stdout: '', stderr: '' } } = {}) {
  const calls = [];
  async function git(args, opts = {}) {
    calls.push({ args, opts });
    if (args[0] === '-C' && args[2] === 'rev-parse') {
      if (!repos.has(args[1])) return { code: 128, stdout: '', stderr: 'not a git repository' };
      if (args[3] === '--show-toplevel') return { code: 0, stdout: path.resolve(args[1]), stderr: '' };
      return { code: 0, stdout: '.git', stderr: '' };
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

test('detectReadmeRepoUrl：读取 docs/readme.md，缺失时回退 docs/README.zh-CN.md', () => {
  const a = tmpBase();
  writeReadme(a, '[code](https://gitee.com/o/r.git)');
  const ra = detectReadmeRepoUrl(a);
  assert.ok(ra);
  assert.equal(ra.url, 'https://gitee.com/o/r.git');

  const b = tmpBase();
  writeReadme(b, '[code](https://gitee.com/o/r.git)', 'README.zh-CN.md');
  const rb = detectReadmeRepoUrl(b);
  assert.ok(rb);
  assert.equal(rb.url, 'https://gitee.com/o/r.git');
});

test('detectReadmeRepoUrl：文档目录为 document/doc/documents 时也能读到 readme', () => {
  for (const name of ['document', 'doc', 'documents']) {
    const base = tmpBase();
    const dir = path.join(base, name);
    fs.mkdirSync(dir, { recursive: true });
    fs.writeFileSync(path.join(dir, 'readme.md'), '[code](https://gitee.com/o/r.git)', 'utf8');
    const r = detectReadmeRepoUrl(base);
    assert.ok(r, name);
    assert.equal(r.url, 'https://gitee.com/o/r.git');
    assert.equal(r.file, path.join(dir, 'readme.md'));
  }
});

test('fetchCodeRepo：bad-base（空/不存在）返回 bad-base', async () => {
  assert.equal((await fetchCodeRepo('', { git: makeGit() })).error, 'bad-base');
  assert.equal((await fetchCodeRepo(path.join(tmpBase(), 'missing'), { git: makeGit() })).error, 'bad-base');
});

test('fetchCodeRepo：显式非法地址返回 bad-url 错误', async () => {
  const base = tmpBase();
  const r = await fetchCodeRepo(base, { url: 'file:///tmp/x', git: makeGit() });
  assert.equal(r.ok, false);
  assert.equal(r.error, 'bad-url');
});

test('fetchCodeRepo：无 docs/readme.md 且外层无代码 → skipped no-readme，不 clone', async () => {
  const base = tmpBase();
  const git = makeGit();
  const r = await fetchCodeRepo(base, { git });
  assert.equal(r.ok, true);
  assert.equal(r.action, 'skipped');
  assert.equal(r.reason, 'no-readme');
  assert.equal(git.calls.some((c) => c.args[0] === 'clone'), false);
});

test('fetchCodeRepo：docs/readme.md 无地址 → skipped no-url', async () => {
  const base = tmpBase();
  writeReadme(base, '这里没有代码仓地址');
  const r = await fetchCodeRepo(base, { git: makeGit() });
  assert.equal(r.action, 'skipped');
  assert.equal(r.reason, 'no-url');
});

test('fetchCodeRepo：docs/readme.md 地址非法 → skipped bad-url', async () => {
  const base = tmpBase();
  writeReadme(base, '[code](file:///tmp/local-repo)');
  const r = await fetchCodeRepo(base, { git: makeGit() });
  assert.equal(r.action, 'skipped');
  assert.equal(r.reason, 'bad-url');
});

test('fetchCodeRepo：外层没有代码 + README 有地址 → clone 到 <base>/code', async () => {
  const base = tmpBase();
  writeReadme(base, '[repo](https://github.com/owner/repo)');
  const git = makeGit();
  const r = await fetchCodeRepo(base, { git });
  assert.equal(r.ok, true);
  assert.equal(r.action, 'cloned');
  assert.equal(r.layout, 'subdir');
  assert.equal(r.path, path.join(base, 'code'));
  assert.equal(r.url, 'https://github.com/owner/repo');
  const cloneCall = git.calls.find((c) => c.args[0] === 'clone');
  assert.deepEqual(cloneCall.args, ['clone', '--', 'https://github.com/owner/repo', path.join(base, 'code')]);
});

test('fetchCodeRepo：<base>/code 已是同源 git 仓库 → pull（subdir）', async () => {
  const base = tmpBase();
  const codeDir = path.join(base, 'code');
  fs.mkdirSync(codeDir);
  writeReadme(base, 'https://github.com/owner/repo');
  const repos = new Map([[codeDir, 'git@github.com:owner/repo.git']]);
  const git = makeGit({ repos });
  const r = await fetchCodeRepo(base, { git });
  assert.equal(r.ok, true);
  assert.equal(r.action, 'pulled');
  assert.equal(r.layout, 'subdir');
  assert.equal(r.path, codeDir);
});

test('fetchCodeRepo：<base> 本身是同源 git 仓库 → pull（root 复用，不 clone）', async () => {
  const base = tmpBase();
  writeReadme(base, 'https://github.com/owner/repo.git');
  const repos = new Map([[base, 'https://github.com/owner/repo']]);
  const git = makeGit({ repos });
  const r = await fetchCodeRepo(base, { git });
  assert.equal(r.ok, true);
  assert.equal(r.action, 'pulled');
  assert.equal(r.layout, 'root');
  assert.equal(r.path, base);
  assert.equal(git.calls.some((c) => c.args[0] === 'clone'), false);
});

test('fetchCodeRepo：外层已有代码但无 README → skipped has-code，不 clone 不 pull', async () => {
  const base = tmpBase();
  const repos = new Map([[base, 'https://github.com/owner/repo']]);
  const git = makeGit({ repos });
  const r = await fetchCodeRepo(base, { git });
  assert.equal(r.ok, true);
  assert.equal(r.action, 'skipped');
  assert.equal(r.reason, 'has-code');
  assert.equal(r.path, base);
  assert.equal(git.calls.some((c) => c.args[0] === 'clone' || c.args[0] === 'pull'), false);
});

test('fetchCodeRepo：origin 与 README 地址不一致 → 仍按本地 origin pull，标记 mismatch（不 clone、不改 remote）', async () => {
  const base = tmpBase();
  const codeDir = path.join(base, 'code');
  fs.mkdirSync(codeDir);
  writeReadme(base, 'https://github.com/owner/repo');
  const repos = new Map([[codeDir, 'https://github.com/other/repo']]);
  const git = makeGit({ repos });
  const r = await fetchCodeRepo(base, { git });
  assert.equal(r.ok, true);
  assert.equal(r.action, 'pulled');
  assert.equal(r.originMismatch, true);
  assert.equal(git.calls.some((c) => c.args[0] === 'clone'), false);
  assert.equal(git.calls.some((c) => c.args[0] === 'pull'), true);
});

test('fetchCodeRepo：<base>/code 非 git 仓库且非空 → not-a-repo，不覆盖', async () => {
  const base = tmpBase();
  const codeDir = path.join(base, 'code');
  fs.mkdirSync(codeDir);
  fs.writeFileSync(path.join(codeDir, 'keep.txt'), 'x', 'utf8');
  writeReadme(base, 'https://github.com/owner/repo');
  const r = await fetchCodeRepo(base, { git: makeGit() });
  assert.equal(r.ok, false);
  assert.equal(r.error, 'not-a-repo');
});

test('fetchCodeRepo：根目录布局且 <base> 非空非仓库 → not-a-repo', async () => {
  const base = tmpBase();
  fs.writeFileSync(path.join(base, 'doc.md'), 'x', 'utf8');
  const r = await fetchCodeRepo(base, { url: 'https://github.com/owner/repo', layout: 'root', git: makeGit() });
  assert.equal(r.error, 'not-a-repo');
});

test('fetchCodeRepo：根目录布局且 <base> 为空 → clone 到根', async () => {
  const base = tmpBase();
  const git = makeGit();
  const r = await fetchCodeRepo(base, { url: 'https://github.com/owner/repo', layout: 'root', git });
  assert.equal(r.ok, true);
  assert.equal(r.layout, 'root');
  assert.equal(r.action, 'cloned');
  assert.equal(r.path, base);
});

test('fetchCodeRepo：clone 失败返回 clone-failed', async () => {
  const base = tmpBase();
  writeReadme(base, 'https://github.com/owner/repo');
  const git = makeGit({ clone: { code: 128, stdout: '', stderr: 'fatal: could not clone' } });
  const r = await fetchCodeRepo(base, { git });
  assert.equal(r.ok, false);
  assert.equal(r.error, 'clone-failed');
});

test('extractRepoUrls：提取全部合法地址并按仓库去重', () => {
  const text = [
    '[a](https://github.com/owner/a.git)',
    'and git@gitee.com:team/b.git',
    'dup https://github.com/owner/a',
    'bad file:///tmp/x and ftp://host/x',
    'plain https://github.com/owner/c',
  ].join('\n');
  assert.deepEqual(extractRepoUrls(text), [
    'https://github.com/owner/a.git',
    'git@gitee.com:team/b.git',
    'https://github.com/owner/c',
  ]);
  assert.deepEqual(extractRepoUrls('no urls'), []);
});

test('deriveRepoName：安全化仓库名', () => {
  assert.equal(deriveRepoName('https://github.com/owner/my-repo.git'), 'my-repo');
  assert.equal(deriveRepoName('git@gitee.com:team/app.git'), 'app');
  assert.equal(deriveRepoName('https://example.com/x/weird%20name/'), 'weird-20name');
  assert.equal(deriveRepoName('https://example.com/'), 'repo');
});

test('fetchCodeRepos：多仓 clone 到 <base>/code/<name>，同名追加序号', async () => {
  const base = tmpBase();
  const git = makeGit();
  const r = await fetchCodeRepos(base, [
    'https://github.com/a/repo.git',
    'https://github.com/b/repo.git',
    'https://github.com/c/other',
  ], { git });
  assert.equal(r.ok, true);
  assert.equal(r.codeDir, path.join(base, 'code'));
  assert.deepEqual(r.results.map((x) => [x.name, x.action, x.path]), [
    ['repo', 'cloned', path.join(base, 'code', 'repo')],
    ['repo-2', 'cloned', path.join(base, 'code', 'repo-2')],
    ['other', 'cloned', path.join(base, 'code', 'other')],
  ]);
  const clones = git.calls.filter((c) => c.args[0] === 'clone');
  assert.equal(clones.length, 3);
  assert.deepEqual(clones[0].args, ['clone', '--', 'https://github.com/a/repo.git', path.join(base, 'code', 'repo')]);
});

test('fetchCodeRepos：已有同源仓库 pull；origin 不匹配/占用目录跳过不覆盖', async () => {
  const base = tmpBase();
  const codeDir = path.join(base, 'code');
  fs.mkdirSync(path.join(codeDir, 'same'), { recursive: true });
  fs.mkdirSync(path.join(codeDir, 'diff'), { recursive: true });
  fs.mkdirSync(path.join(codeDir, 'occupied'), { recursive: true });
  fs.writeFileSync(path.join(codeDir, 'occupied', 'keep.txt'), 'x', 'utf8');
  const repos = new Map([
    [path.join(codeDir, 'same'), 'git@github.com:owner/same.git'],
    [path.join(codeDir, 'diff'), 'https://github.com/other/diff.git'],
  ]);
  const git = makeGit({ repos });
  const r = await fetchCodeRepos(base, [
    'https://github.com/owner/same.git',
    'https://github.com/owner/diff.git',
    'https://github.com/owner/occupied.git',
    'file:///tmp/bad',
  ], { git });
  assert.equal(r.ok, true);
  assert.deepEqual(r.results.map((x) => [x.name, x.action, x.reason || null]), [
    ['same', 'pulled', null],
    ['diff', 'skipped', 'origin-mismatch'],
    ['occupied', 'skipped', 'target-occupied'],
    [null, 'skipped', 'bad-url'],
  ]);
  assert.equal(fs.readFileSync(path.join(codeDir, 'occupied', 'keep.txt'), 'utf8'), 'x');
  assert.equal(git.calls.some((c) => c.args[0] === 'clone'), false);
  const diff = r.results.find((x) => x.name === 'diff');
  assert.equal(diff.originMismatch, true);
});

test('fetchCodeRepos：兼容旧 <base>/code 本身为 git 仓库', async () => {
  const base = tmpBase();
  const codeDir = path.join(base, 'code');
  fs.mkdirSync(codeDir, { recursive: true });
  const git = makeGit({ repos: new Map([[codeDir, 'https://github.com/owner/old.git']]) });
  const r = await fetchCodeRepos(base, ['https://github.com/owner/new.git'], { git });
  assert.equal(r.ok, true);
  assert.equal(r.legacyCodeRepo, true);
  assert.equal(r.results[0].path, path.join(codeDir, 'new'));
  assert.equal(r.results[0].action, 'cloned');
});

test('fetchCodeRepos：clone 失败记录 failed 但继续其它仓库', async () => {
  const base = tmpBase();
  let n = 0;
  async function git(args, opts = {}) {
    if (args[0] === '-C' && args[2] === 'rev-parse') return { code: 128, stdout: '', stderr: '' };
    if (args[0] === '-C' && args[2] === 'remote') return { code: 1, stdout: '', stderr: '' };
    if (args[0] === 'clone') {
      n += 1;
      return n === 1 ? { code: 128, stdout: '', stderr: 'fatal: bad' } : { code: 0, stdout: '', stderr: '' };
    }
    return { code: 0, stdout: '', stderr: '' };
  }
  const r = await fetchCodeRepos(base, ['https://github.com/owner/bad1.git', 'https://github.com/owner/good.git'], { git });
  assert.equal(r.ok, true);
  assert.deepEqual(r.results.map((x) => [x.name, x.action, x.error || null]), [
    ['bad1', 'failed', 'clone-failed'],
    ['good', 'cloned', null],
  ]);
});

test('fetchCodeRepo：pull 失败返回 pull-failed 且不泄露令牌', async () => {
  const base = tmpBase();
  const codeDir = path.join(base, 'code');
  fs.mkdirSync(codeDir);
  // 用拼接构造带凭据的远端地址，避免源码中出现形如 scheme://user:pass@ 的字面量。
  const scheme = 'https' + '://';
  const credUrl = scheme + 'user' + ':' + 'secret-token' + '@github.com/owner/repo.git';
  const repos = new Map([[codeDir, credUrl]]);
  const git = makeGit({ repos, pull: { code: 1, stdout: '', stderr: `fatal: ${credUrl} failed` } });
  const r = await fetchCodeRepo(base, { url: 'https://github.com/owner/repo', git });
  assert.equal(r.ok, false);
  assert.equal(r.error, 'pull-failed');
  assert.equal(String(r.message).includes('secret-token'), false);
});

test('applyCodeRepos: clone by branch into base/code/<name>; target outside code falls back', async () => {
  const base = tmpBase();
  const calls = [];
  const git = async (args, opts = {}) => {
    calls.push(args);
    if (args[0] === '-C' && args[2] === 'rev-parse') return { code: 128, stdout: '', stderr: '' };
    return { code: 0, stdout: '', stderr: '' };
  };
  const outside = path.join(base, 'elsewhere');
  const r = await applyCodeRepos(base, [
    { url: 'https://github.com/owner/repo.git', branch: 'main', name: 'repo', targetDir: path.join(base, 'code', 'repo') },
    { url: 'https://github.com/owner/other.git', branch: 'dev', name: 'other', targetDir: outside },
    { url: 'https://user:pass@github.com/owner/x.git', name: 'x' },
  ], { git });
  assert.equal(r.ok, true);
  const clone1 = calls.find((a) => a[0] === 'clone' && a.some((x) => String(x).endsWith(path.join('code', 'repo'))));
  assert.ok(clone1);
  assert.ok(clone1.includes('-b') && clone1.includes('main'));
  assert.ok(clone1.includes('--'));
  const clone2 = calls.find((a) => a[0] === 'clone' && a.some((x) => String(x).endsWith(path.join('code', 'other'))));
  assert.ok(clone2, 'outside target should fall back to base/code/<name>');
  assert.ok(clone2.includes('-b') && clone2.includes('dev'));
  assert.deepEqual(r.results.map((x) => x.action), ['cloned', 'cloned', 'skipped']);
  assert.equal(r.results[2].reason, 'bad-url');
});

test('applyCodeRepos: same-origin existing repo fetches/checkouts/pulls branch; mismatch/occupied skipped', async () => {
  const base = tmpBase();
  const codeDir = path.join(base, 'code');
  const same = path.join(codeDir, 'repo');
  const mismatch = path.join(codeDir, 'repo2');
  const occupied = path.join(codeDir, 'repo3');
  fs.mkdirSync(same, { recursive: true });
  fs.mkdirSync(mismatch, { recursive: true });
  fs.mkdirSync(occupied, { recursive: true });
  fs.writeFileSync(path.join(occupied, 'a.txt'), 'x', 'utf8');
  const repos = new Map([
    [same, 'https://github.com/owner/repo.git'],
    [mismatch, 'https://github.com/owner/other.git'],
  ]);
  const calls = [];
  const git = async (args, opts = {}) => {
    calls.push(args);
    if (args[0] === '-C' && args[2] === 'rev-parse') {
      if (!repos.has(args[1])) return { code: 128, stdout: '', stderr: '' };
      if (args[3] === '--show-toplevel') return { code: 0, stdout: path.resolve(args[1]), stderr: '' };
      return { code: 0, stdout: '.git', stderr: '' };
    }
    if (args[0] === '-C' && args[2] === 'remote') return { code: 0, stdout: repos.get(args[1]) || '', stderr: '' };
    return { code: 0, stdout: '', stderr: '' };
  };
  const r = await applyCodeRepos(base, [
    { url: 'https://github.com/owner/repo.git', branch: 'dev', name: 'repo' },
    { url: 'https://github.com/owner/repo2.git', name: 'repo2' },
    { url: 'https://github.com/owner/repo3.git', name: 'repo3' },
  ], { git });
  assert.deepEqual(r.results.map((x) => [x.action, x.reason || null]), [
    ['pulled', null],
    ['skipped', 'origin-mismatch'],
    ['skipped', 'target-occupied'],
  ]);
  assert.ok(calls.some((a) => a[0] === 'fetch' && a.includes('origin') && a.includes('dev')));
  assert.ok(calls.some((a) => a[0] === 'checkout' && a.includes('dev')));
  assert.ok(calls.some((a) => a[0] === 'pull' && a.includes('origin') && a.includes('dev')));
});

test('resolveGitCredentialsFile 优先读取 DEVFLOW_ENV_DIR/env/git-credentials', () => {
  const dir = tmpBase();
  fs.mkdirSync(path.join(dir, 'env'), { recursive: true });
  const file = path.join(dir, 'env', 'git-credentials');
  fs.writeFileSync(file, 'placeholder\n', 'utf8');
  const prev = process.env.DEVFLOW_ENV_DIR;
  process.env.DEVFLOW_ENV_DIR = dir;
  try {
    assert.equal(resolveGitCredentialsFile(), file);
  } finally {
    if (prev === undefined) delete process.env.DEVFLOW_ENV_DIR;
    else process.env.DEVFLOW_ENV_DIR = prev;
  }
});

test('getRepoGitInfo returns origin and current branch', async () => {
  const dir = tmpBase();
  const git = async (args) => {
    if (args.includes('--git-dir')) return { code: 0, stdout: '.git', stderr: '' };
    if (args.includes('remote')) return { code: 0, stdout: 'https://github.com/o/r.git', stderr: '' };
    if (args.includes('--abbrev-ref')) return { code: 0, stdout: 'dev\n', stderr: '' };
    return { code: 0, stdout: '', stderr: '' };
  };
  const info = await getRepoGitInfo(dir, { git });
  assert.equal(info.isRepo, true);
  assert.equal(info.origin, 'https://github.com/o/r.git');
  assert.equal(info.branch, 'dev');
});
