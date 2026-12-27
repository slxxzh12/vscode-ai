import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { parseRemoteUrl, providerFromUrls, mergeUsBranch, readGiteeReleaseIni } from '../pipeline/us-merge.js';

test('us-merge：解析 HTTPS 与 SSH 远端', () => {
  assert.deepEqual(
    parseRemoteUrl('https://gitee.com/wglj/devflow.git'),
    { host: 'gitee.com', owner: 'wglj', repo: 'devflow', provider: 'gitee' },
  );
  assert.deepEqual(
    parseRemoteUrl('git@github.com:owner/repo.git'),
    { host: 'github.com', owner: 'owner', repo: 'repo', provider: 'github' },
  );
  assert.deepEqual(
    parseRemoteUrl('https://gitlab.example.com/group/sub/repo.git'),
    { host: 'gitlab.example.com', owner: 'group', repo: 'sub', provider: 'gitlab' },
  );
  assert.equal(parseRemoteUrl('https://example.com/a/b.git').provider, '');
});

test('providerFromUrls：按代码仓地址自动识别代码托管平台', () => {
  assert.equal(providerFromUrls(['https://gitee.com/o/r.git']), 'gitee');
  assert.equal(providerFromUrls(['git@github.com:o/r.git']), 'github');
  assert.equal(providerFromUrls(['https://example.com/a/b.git', 'https://gitlab.example.com/g/r.git']), 'gitlab');
  assert.equal(providerFromUrls(['https://example.com/a/b.git']), '');
  assert.equal(providerFromUrls([]), '');
});

test('us-merge：GitHub 用 gh 创建并合并 PR', async () => {
  const calls = [];
  const run = async (_cwd, bin, args) => {
    calls.push([bin, ...args]);
    if (bin === 'git' && args[0] === 'remote') return { code: 0, stdout: 'https://github.com/owner/repo.git\n', stderr: '' };
    if (bin === 'gh' && args[0] === 'pr' && args[1] === 'list') return { code: 0, stdout: '[]', stderr: '' };
    if (bin === 'gh' && args[0] === 'pr' && args[1] === 'create') return { code: 0, stdout: 'https://github.com/owner/repo/pull/7\n', stderr: '' };
    if (bin === 'gh' && args[0] === 'pr' && args[1] === 'merge') return { code: 0, stdout: '', stderr: '' };
    return { code: 1, stdout: '', stderr: 'unexpected' };
  };
  const r = await mergeUsBranch({
    codeDir: '/repo', branch: 'feature/zhangsan', us: 'US000001-2021-A',
    title: 'feat(US000001): A', body: 'body', base: 'master', run,
  });
  assert.equal(r.ok, true);
  assert.equal(r.provider, 'github');
  assert.equal(r.url, 'https://github.com/owner/repo/pull/7');
  assert.ok(calls.some((c) => c[0] === 'gh' && c[1] === 'pr' && c[2] === 'merge'));
});

test('us-merge：Gitee 用 git 凭据调 API 创建并合并', async () => {
  const requests = [];
  const run = async (_cwd, bin, args) => {
    if (bin === 'git' && args[0] === 'remote') return { code: 0, stdout: 'https://gitee.com/wglj/devflow.git\n', stderr: '' };
    return { code: 1, stdout: '', stderr: 'unexpected' };
  };
  const credential = async () => ({ username: 'wglj', password: 'tok' });
  const readEnvToken = () => ({ token: '' });
  const fetchFn = async (url, init = {}) => {
    requests.push({ url, method: init.method || 'GET', body: init.body });
    if (String(url).includes('/pulls?') && !init.method) return { ok: true, json: async () => [] };
    if (String(url).endsWith('/pulls') && init.method === 'POST') {
      return { ok: true, json: async () => ({ number: 5, html_url: 'https://gitee.com/wglj/devflow/pulls/5' }) };
    }
    if (String(url).endsWith('/pulls/5/merge') && init.method === 'PUT') {
      return { ok: true, json: async () => ({ merged: true }) };
    }
    return { ok: false, status: 404, json: async () => ({ message: 'not found' }) };
  };
  const r = await mergeUsBranch({
    codeDir: '/repo', branch: 'feature/zhangsan', us: 'US000001-2021-A',
    title: 'feat(US000001): A', body: 'body', base: 'master', run, credential, readEnvToken, fetchFn,
  });
  assert.equal(r.ok, true);
  assert.equal(r.provider, 'gitee');
  assert.equal(r.url, 'https://gitee.com/wglj/devflow/pulls/5');
  assert.ok(requests.some((x) => x.method === 'PUT' && x.url.includes('/pulls/5/merge')));
  assert.equal(JSON.stringify(r).includes('tok'), false);
});

test('us-merge：provider 配置可覆盖远端自动识别', async () => {
  const calls = [];
  const run = async (_cwd, bin, args) => {
    calls.push([bin, ...args]);
    if (bin === 'git' && args[0] === 'remote') return { code: 0, stdout: 'https://code.example.com/owner/repo.git\n', stderr: '' };
    if (bin === 'gh' && args[0] === 'pr' && args[1] === 'list') return { code: 0, stdout: '[]', stderr: '' };
    if (bin === 'gh' && args[0] === 'pr' && args[1] === 'create') return { code: 0, stdout: 'https://code.example.com/owner/repo/pull/3\n', stderr: '' };
    if (bin === 'gh' && args[0] === 'pr' && args[1] === 'merge') return { code: 0, stdout: '', stderr: '' };
    return { code: 1, stdout: '', stderr: 'unexpected' };
  };
  const r = await mergeUsBranch({
    codeDir: '/repo', branch: 'feature/zhangsan', us: 'US000001-2021-A', base: 'master',
    provider: 'github', run,
  });
  assert.equal(r.ok, true);
  assert.equal(r.provider, 'github');
  assert.ok(calls.some((c) => c[0] === 'gh' && c[1] === 'pr' && c[2] === 'merge'));
});

test('us-merge：验证截图以 Markdown 图片附到 PR/MR 描述', async () => {
  const requests = [];
  const run = async (_cwd, bin, args) => {
    if (bin === 'git' && args[0] === 'remote') return { code: 0, stdout: 'https://gitee.com/wglj/devflow.git\n', stderr: '' };
    return { code: 1, stdout: '', stderr: '' };
  };
  const credential = async () => ({ username: 'wglj', password: 'tok' });
  const readEnvToken = () => ({ token: '' });
  const fetchFn = async (url, init = {}) => {
    requests.push({ url, method: init.method || 'GET', body: init.body });
    if (String(url).includes('/pulls?') && !init.method) return { ok: true, json: async () => [] };
    if (String(url).endsWith('/pulls') && init.method === 'POST') {
      return { ok: true, json: async () => ({ number: 8, html_url: 'https://gitee.com/wglj/devflow/pulls/8' }) };
    }
    return { ok: false, status: 404, json: async () => ({}) };
  };
  const r = await mergeUsBranch({
    codeDir: '/repo', branch: 'feature/zhangsan', us: 'US000001-2021-A',
    title: 'feat(US000001): A', body: 'body', base: 'master', run, credential, readEnvToken, fetchFn, autoMerge: false,
    screenshots: ['.devflow/verify/US000001-2021-A/01-home.png'],
  });
  assert.equal(r.ok, true);
  const post = requests.find((x) => x.method === 'POST' && String(x.url).endsWith('/pulls'));
  const body = JSON.parse(String(post.body)).body;
  assert.ok(body.includes('## 验证截图'));
  assert.ok(body.includes('![01-home.png](https://gitee.com/wglj/devflow/raw/feature%2Fzhangsan/.devflow/verify/US000001-2021-A/01-home.png)'));
});

test('us-merge：远端不受支持时返回错误', async () => {
  const run = async (_cwd, bin, args) => {
    if (bin === 'git' && args[0] === 'remote') return { code: 0, stdout: 'https://example.com/a/b.git\n', stderr: '' };
    return { code: 1, stdout: '', stderr: '' };
  };
  const r = await mergeUsBranch({ codeDir: '/repo', branch: 'feature/x', us: 'US000001-2021-A', run, base: 'master' });
  assert.equal(r.ok, false);
  assert.equal(r.error, 'unsupported-remote');
});

test('us-merge：autoMerge=false 只发起 PR，不调用合并接口', async () => {
  const requests = [];
  const run = async (_cwd, bin, args) => {
    if (bin === 'git' && args[0] === 'remote') return { code: 0, stdout: 'https://gitee.com/wglj/devflow.git\n', stderr: '' };
    return { code: 1, stdout: '', stderr: '' };
  };
  const credential = async () => ({ username: 'wglj', password: 'tok' });
  const readEnvToken = () => ({ token: '' });
  const fetchFn = async (url, init = {}) => {
    requests.push({ url, method: init.method || 'GET' });
    if (String(url).includes('/pulls?') && !init.method) return { ok: true, json: async () => [] };
    if (String(url).endsWith('/pulls') && init.method === 'POST') {
      return { ok: true, json: async () => ({ number: 9, html_url: 'https://gitee.com/wglj/devflow/pulls/9' }) };
    }
    return { ok: false, status: 404, json: async () => ({}) };
  };
  const r = await mergeUsBranch({
    codeDir: '/repo', branch: 'feature/zhangsan', us: 'US000001-2021-A',
    title: 'feat(US000001): A', body: 'body', base: 'master', run, credential, readEnvToken, fetchFn, autoMerge: false,
  });
  assert.equal(r.ok, true);
  assert.equal(r.merged, false);
  assert.equal(r.url, 'https://gitee.com/wglj/devflow/pulls/9');
  assert.ok(!requests.some((x) => x.method === 'PUT'));
});

test('us-merge：优先用 env 的 Gitee 令牌（不再用 git 凭据口令）', async () => {
  const requests = [];
  let credentialCalled = false;
  const run = async (_cwd, bin, args) => {
    if (bin === 'git' && args[0] === 'remote') return { code: 0, stdout: 'https://gitee.com/wglj/devflow.git\n', stderr: '' };
    return { code: 1, stdout: '', stderr: '' };
  };
  const credential = async () => { credentialCalled = true; return { username: 'wglj', password: 'gitpw' }; };
  const readEnvToken = () => ({ token: 'envtok', owner: 'wglj', repo: 'devflow' });
  const fetchFn = async (url, init = {}) => {
    requests.push({ url, method: init.method || 'GET', body: init.body });
    if (String(url).includes('/pulls?') && !init.method) return { ok: true, json: async () => [] };
    if (String(url).endsWith('/pulls') && init.method === 'POST') {
      return { ok: true, json: async () => ({ number: 3, html_url: 'https://gitee.com/wglj/devflow/pulls/3' }) };
    }
    return { ok: false, status: 404, json: async () => ({}) };
  };
  const r = await mergeUsBranch({
    codeDir: '/repo', branch: 'feature/z', us: 'US000011-2026-A', base: 'master',
    run, credential, readEnvToken, fetchFn, autoMerge: false,
  });
  assert.equal(r.ok, true);
  assert.ok(requests.some((x) => x.method === 'GET' && x.url.includes('access_token=envtok')));
  assert.ok(requests.some((x) => x.method === 'POST' && String(x.body || '').includes('envtok')));
  assert.equal(JSON.stringify(requests).includes('gitpw'), false);
  assert.equal(credentialCalled, false);
  assert.equal(JSON.stringify(r).includes('envtok'), false);
});

test('us-merge：读取 env/gitee-release.ini 的令牌（缺文件返回空）', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'df-gitee-env-'));
  fs.mkdirSync(path.join(dir, 'env'));
  fs.writeFileSync(path.join(dir, 'env', 'gitee-release.ini'), '[gitee]\ntoken = abc123\nowner = o\nrepo = r\n');
  assert.deepEqual(readGiteeReleaseIni({ roots: [dir] }), { token: 'abc123', owner: 'o', repo: 'r' });
  assert.deepEqual(readGiteeReleaseIni({ roots: [path.join(dir, 'nope')] }), { token: '', owner: '', repo: '' });
  fs.rmSync(dir, { recursive: true, force: true });
});

test('us-merge：DEVFLOW_ENV_DIR 优先作为 env 根目录', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'df-gitee-envdir-'));
  fs.mkdirSync(path.join(dir, 'env'));
  fs.writeFileSync(path.join(dir, 'env', 'gitee-release.ini'), '[gitee]\ntoken = envdir-token\n');
  const prev = process.env.DEVFLOW_ENV_DIR;
  process.env.DEVFLOW_ENV_DIR = dir;
  try {
    assert.equal(readGiteeReleaseIni().token, 'envdir-token');
  } finally {
    if (prev === undefined) delete process.env.DEVFLOW_ENV_DIR;
    else process.env.DEVFLOW_ENV_DIR = prev;
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('us-merge：端口数据目录 env/gitee-release.ini 优先于 cwd/包根', () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'df-gitee-port-'));
  const portDir = path.join(root, 'ports', '45678');
  fs.mkdirSync(path.join(portDir, 'env'), { recursive: true });
  fs.writeFileSync(path.join(portDir, 'env', 'gitee-release.ini'), '[gitee]\ntoken = port-token\n');
  const prevData = process.env.DEVFLOW_DATA_HOME;
  const prevPort = process.env.DEVFLOW_PORT;
  const prevEnv = process.env.DEVFLOW_ENV_DIR;
  process.env.DEVFLOW_DATA_HOME = root;
  process.env.DEVFLOW_PORT = '45678';
  delete process.env.DEVFLOW_ENV_DIR;
  try {
    assert.equal(readGiteeReleaseIni().token, 'port-token');
  } finally {
    if (prevData === undefined) delete process.env.DEVFLOW_DATA_HOME; else process.env.DEVFLOW_DATA_HOME = prevData;
    if (prevPort === undefined) delete process.env.DEVFLOW_PORT; else process.env.DEVFLOW_PORT = prevPort;
    if (prevEnv === undefined) delete process.env.DEVFLOW_ENV_DIR; else process.env.DEVFLOW_ENV_DIR = prevEnv;
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test('us-merge：Gitee 令牌无效返回 gitee-token-invalid', async () => {
  const run = async (_cwd, bin, args) => {
    if (bin === 'git' && args[0] === 'remote') return { code: 0, stdout: 'https://gitee.com/wglj/devflow.git\n', stderr: '' };
    return { code: 1, stdout: '', stderr: '' };
  };
  const fetchFn = async () => ({ ok: false, status: 401, text: async () => '{"message":"Bad credentials"}' });
  const r = await mergeUsBranch({
    codeDir: '/repo', branch: 'feature/z', us: 'US000015-2026-A', base: 'master',
    run, readEnvToken: () => ({ token: 'bad-token' }), fetchFn, autoMerge: false,
  });
  assert.equal(r.ok, false);
  assert.equal(r.error, 'gitee-token-invalid');
  assert.equal(r.status, 401);
});
