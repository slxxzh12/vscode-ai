import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { buildZip } from '../collaboration/zip.js';
import {
  safeEntryPath, safeZipFileName, extractZipToDir, createSelfUpgrader,
} from '../self-upgrade.js';

function tmpRoot() {
  return fs.mkdtempSync(path.join(os.tmpdir(), 'df-selfupg-'));
}

function makeApp(root, version = 'v20260101_000000') {
  const app = path.join(root, 'void-ai-windows-x64-' + version);
  fs.mkdirSync(path.join(app, 'script'), { recursive: true });
  fs.writeFileSync(path.join(app, 'start.bat'), '@echo off\n', 'utf8');
  fs.writeFileSync(path.join(app, 'version.txt'), version + '\n', 'utf8');
  return app;
}

function packageZip(folder, version) {
  return buildZip([
    { name: `${folder}/version.txt`, data: version + '\n' },
    { name: `${folder}/start.bat`, data: '@echo off\n' },
    { name: `${folder}/script/start-hidden.vbs`, data: "' hidden\n" },
    { name: `${folder}/server/index.js`, data: '// new server\n' },
  ]);
}

async function waitState(up, want, timeoutMs = 4000) {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    const st = up.status();
    if (st.state === want || st.state === 'error') return st;
    await new Promise((r) => setTimeout(r, 20));
  }
  return up.status();
}

test('safeEntryPath：拒绝越界/绝对路径/反斜杠，接受正常目录与文件', () => {
  assert.equal(safeEntryPath('../evil.txt'), null);
  assert.equal(safeEntryPath('a/../../evil.txt'), null);
  assert.equal(safeEntryPath('/abs.txt'), null);
  assert.equal(safeEntryPath('C:/abs.txt'), null);
  assert.equal(safeEntryPath('a\\b.txt'), null);
  assert.equal(safeEntryPath('a/b:c.txt'), null);
  assert.equal(safeEntryPath(''), null);
  assert.deepEqual(safeEntryPath('a/b.txt'), { rel: path.join('a', 'b.txt'), isDir: false });
  assert.deepEqual(safeEntryPath('a/b/'), { rel: path.join('a', 'b'), isDir: true });
});

test('safeZipFileName：保留安全压缩包名，非法字符替换并补 .zip', () => {
  assert.equal(safeZipFileName('void-ai-windows-x64-v20260929.zip'), 'void-ai-windows-x64-v20260929.zip');
  assert.equal(safeZipFileName('a/b/name', 'v1'), 'name.zip');
  assert.equal(safeZipFileName('', 'v1'), 'void-ai-upgrade-v1.zip');
  assert.equal(safeZipFileName('a b?.zip', 'v1'), 'a_b_.zip');
});

test('extractZipToDir：解压保留目录结构', async () => {
  const root = tmpRoot();
  const zipPath = path.join(root, 'p.zip');
  fs.writeFileSync(zipPath, packageZip('pkg', 'v20260929_120000'));
  const dest = path.join(root, 'out');
  await extractZipToDir(zipPath, dest);
  assert.equal(fs.readFileSync(path.join(dest, 'pkg', 'version.txt'), 'utf8').trim(), 'v20260929_120000');
  assert.equal(fs.existsSync(path.join(dest, 'pkg', 'script', 'start-hidden.vbs')), true);
});

test('createSelfUpgrader：先下载到系统临时目录，完成后拷贝到父目录、解压同级新版本目录并触发启动', async () => {
  const root = tmpRoot();
  const app = makeApp(root);
  const tmpDir = tmpRoot();
  const newVersion = 'v20260929_120000';
  const folder = 'void-ai-windows-x64-' + newVersion;
  const zipBuf = packageZip(folder, newVersion);
  const calls = [];
  let launched = null;
  const up = createSelfUpgrader({
    appDir: app,
    version: 'v20260101_000000',
    getPort: () => 45678,
    env: {},
    platform: 'win32',
    tmpDir,
    check: async () => ({
      ok: true, hasUpdate: true, latest: newVersion,
      assetName: folder + '.zip', assetUrl: 'https://example.test/' + folder + '.zip',
    }),
    fetchFn: async (url) => {
      calls.push(url);
      return new Response(zipBuf, { status: 200, headers: { 'content-length': String(zipBuf.length) } });
    },
    launchNext: async (info) => { launched = info; },
    logger: { info() {}, warn() {} },
    now: () => 1700000000000,
  });
  const first = await up.start();
  assert.equal(first.state, 'downloading');
  const st = await waitState(up, 'restarting');
  assert.equal(st.state, 'restarting', st.error);
  assert.equal(calls.length, 1);
  assert.equal(st.percent, 100);
  assert.equal(st.downloaded, zipBuf.length);
  const target = path.join(root, folder);
  assert.equal(st.targetDir, target);
  assert.equal(st.zipPath, path.join(root, folder + '.zip'));
  assert.equal(fs.existsSync(st.zipPath), true, '压缩包保留在父目录（与当前版本相同的软件目录）');
  assert.equal(fs.readFileSync(path.join(target, 'version.txt'), 'utf8').trim(), newVersion);
  assert.equal(fs.readFileSync(path.join(target, 'data', 'port.txt'), 'utf8').trim(), '45678');
  assert.equal(fs.readFileSync(path.join(app, 'version.txt'), 'utf8').trim(), 'v20260101_000000', '当前版本目录不被覆盖');
  assert.ok(launched && launched.targetDir === target && launched.port === 45678);
  assert.equal(fs.readdirSync(root).some((n) => n.startsWith('.void-upgrade-')), false, '临时解压目录已清理');
  assert.equal(fs.readdirSync(tmpDir).length, 0, '系统临时目录中的下载文件已清理');
});

test('createSelfUpgrader：非绿色包 / 端口被环境变量固定 / 无更新 / 无升级包 → 对应错误码', async () => {
  const root = tmpRoot();
  const app = makeApp(root);
  const base = {
    appDir: app, version: 'v20260101_000000', platform: 'win32', logger: { warn() {} },
    check: async () => ({ ok: true, hasUpdate: true, latest: 'v20260929_120000', assetUrl: 'https://x/a.zip' }),
  };
  await assert.rejects(
    createSelfUpgrader({ ...base, appDir: path.join(root, 'not-packaged'), env: {} }).start(),
    (e) => e.code === 'not-packaged',
  );
  await assert.rejects(
    createSelfUpgrader({ ...base, env: { DEVFLOW_PORT: '33333' } }).start(),
    (e) => e.code === 'env-port-pinned',
  );
  await assert.rejects(
    createSelfUpgrader({ ...base, env: {}, check: async () => ({ ok: true, hasUpdate: false }) }).start(),
    (e) => e.code === 'no-update',
  );
  await assert.rejects(
    createSelfUpgrader({ ...base, env: {}, check: async () => ({ ok: true, hasUpdate: true, latest: 'v20260929_120000', assetUrl: '' }) }).start(),
    (e) => e.code === 'no-asset',
  );
});

test('createSelfUpgrader：下载失败 / 包版本不比当前新 → 状态 error 且清理临时目录', async () => {
  const root = tmpRoot();
  const app = makeApp(root);
  const tmpDir = tmpRoot();
  const base = {
    appDir: app, version: 'v20260101_000000', getPort: () => 45678, env: {}, platform: 'win32',
    tmpDir, logger: { warn() {} }, launchNext: async () => {},
  };
  const badDownload = createSelfUpgrader({
    ...base,
    check: async () => ({ ok: true, hasUpdate: true, latest: 'v20260929_120000', assetName: 'a.zip', assetUrl: 'https://x/a.zip' }),
    fetchFn: async () => new Response('no', { status: 500 }),
  });
  await badDownload.start();
  const e1 = await waitState(badDownload, 'error');
  assert.equal(e1.state, 'error');
  assert.equal(e1.code, 'download-failed');

  const oldPkg = createSelfUpgrader({
    ...base,
    check: async () => ({ ok: true, hasUpdate: true, latest: 'v20260929_120000', assetName: 'old.zip', assetUrl: 'https://x/old.zip' }),
    fetchFn: async () => new Response(packageZip('void-ai-windows-x64-v20250101_000000', 'v20250101_000000'), { status: 200 }),
  });
  await oldPkg.start();
  const e2 = await waitState(oldPkg, 'error');
  assert.equal(e2.state, 'error');
  assert.equal(e2.code, 'invalid-package');
  assert.equal(fs.existsSync(path.join(root, 'void-ai-windows-x64-v20250101_000000')), false, '无效包解压目录已清理');
  assert.equal(fs.readdirSync(root).some((n) => n.startsWith('.void-upgrade-')), false);
  assert.equal(fs.readdirSync(tmpDir).length, 0, '失败时系统临时目录也已清理');
});

test('createSelfUpgrader：从本地目录 zip 直接升级，不下载且保留源压缩包', async () => {
  const root = tmpRoot();
  const app = makeApp(root);
  const srcDir = tmpRoot();
  const newVersion = 'v20260929_120000';
  const folder = 'void-ai-windows-x64-' + newVersion;
  const localZip = path.join(srcDir, folder + '.zip');
  fs.writeFileSync(localZip, packageZip(folder, newVersion));
  let fetchCalls = 0;
  let launched = null;
  const up = createSelfUpgrader({
    appDir: app,
    version: 'v20260101_000000',
    getPort: () => 45678,
    env: {},
    platform: 'win32',
    check: async () => ({
      ok: true, hasUpdate: true, latest: newVersion,
      source: 'local', localZipPath: localZip, assetName: folder + '.zip',
    }),
    fetchFn: async () => { fetchCalls += 1; return new Response('x', { status: 500 }); },
    launchNext: async (info) => { launched = info; },
    logger: { info() {}, warn() {} },
  });
  const first = await up.start();
  assert.equal(first.state, 'extracting');
  const st = await waitState(up, 'restarting');
  assert.equal(st.state, 'restarting', st.error);
  assert.equal(fetchCalls, 0, '本地升级不发起网络下载');
  const target = path.join(root, folder);
  assert.equal(st.targetDir, target);
  assert.equal(st.zipPath, localZip);
  assert.equal(fs.existsSync(localZip), true, '源目录中的压缩包保留');
  assert.equal(fs.readFileSync(path.join(target, 'version.txt'), 'utf8').trim(), newVersion);
  assert.equal(fs.readFileSync(path.join(target, 'data', 'port.txt'), 'utf8').trim(), '45678');
  assert.ok(launched && launched.targetDir === target && launched.port === 45678);
});

test('createSelfUpgrader：本地升级包路径不存在时返回 no-asset', async () => {
  const root = tmpRoot();
  const app = makeApp(root);
  const up = createSelfUpgrader({
    appDir: app, version: 'v20260101_000000', env: {}, platform: 'win32',
    logger: { warn() {} },
    check: async () => ({
      ok: true, hasUpdate: true, latest: 'v20260929_120000',
      source: 'local', localZipPath: path.join(root, 'missing.zip'),
    }),
  });
  await assert.rejects(up.start(), (e) => e.code === 'no-asset');
});
