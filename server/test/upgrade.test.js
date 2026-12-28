import { test } from 'node:test';
import assert from 'node:assert/strict';
import { compareVersion, createUpgradeChecker, pickUpgradeAsset, UPGRADE_PAGE_URL } from '../upgrade.js';

const okRes = (tag) => ({ ok: true, json: async () => ({ tag_name: tag }) });

test('compareVersion：vYYYYMMDD / vYYYYMMDDHHmmss 数值比较；非日期回退字符串比较', () => {
  assert.equal(compareVersion('v20260929', 'v20260101'), 1);
  assert.equal(compareVersion('v20260101', 'v20260929'), -1);
  assert.equal(compareVersion('v20260929', 'v20260929'), 0);
  assert.equal(compareVersion('v20260929153012', 'v20260929153011'), 1);
  assert.equal(compareVersion('v20260929153011', 'v20260929153012'), -1);
  assert.equal(compareVersion('v20260929153012', 'v20260929153012'), 0);
  assert.equal(compareVersion('v20260929153012', 'v20260929'), 1);
  assert.equal(compareVersion('', 'v20260929'), -1);
  assert.equal(compareVersion('aaa', 'bbb'), -1);
  assert.equal(compareVersion('bbb', 'aaa'), 1);
});

test('compareVersion：支持 vYYYYMMDD_HHmmss 按日期与时间逐段比较', () => {
  assert.equal(compareVersion('v20261228_153012', 'v20261228_153011'), 1);
  assert.equal(compareVersion('v20261228_153011', 'v20261228_153012'), -1);
  assert.equal(compareVersion('v20261228_153012', 'v20261228_153012'), 0);
  assert.equal(compareVersion('v20261228_000001', 'v20260101_235959'), 1);
});

test('pickUpgradeAsset：按平台/架构/是否内置 opencode 选择对应产品包', () => {
  const assets = [
    { name: 'void-ai-windows-x64-v20260929.zip', browser_download_url: 'http://x/win.zip' },
    { name: 'void-ai-windows-x64-v20260929-opencode.zip', browser_download_url: 'http://x/win-oc.zip' },
    { name: 'void-ai-macos-arm64-v20260929.zip', browser_download_url: 'http://x/mac-arm.zip' },
    { name: 'source.zip', browser_download_url: 'http://x/src.zip' },
  ];
  assert.deepEqual(pickUpgradeAsset(assets, { platform: 'win32', arch: 'x64', bundledOpencode: false }),
    { name: 'void-ai-windows-x64-v20260929.zip', url: 'http://x/win.zip' });
  assert.deepEqual(pickUpgradeAsset(assets, { platform: 'win32', arch: 'x64', bundledOpencode: true }),
    { name: 'void-ai-windows-x64-v20260929-opencode.zip', url: 'http://x/win-oc.zip' });
  assert.deepEqual(pickUpgradeAsset(assets, { platform: 'darwin', arch: 'arm64', bundledOpencode: false }),
    { name: 'void-ai-macos-arm64-v20260929.zip', url: 'http://x/mac-arm.zip' });
  assert.equal(pickUpgradeAsset([], { platform: 'win32', arch: 'x64' }), null);
});

test('createUpgradeChecker：拉 tag_name 判新旧并缓存，refresh 强制重拉', async () => {
  const urls = [];
  const checker = createUpgradeChecker({
    currentVersion: 'v20260101', cacheMs: 1000, now: () => 1000,
    fetchImpl: async (u) => { urls.push(u); return okRes('v20260929'); },
  });
  const r = await checker.check();
  assert.equal(r.ok, true);
  assert.equal(r.latest, 'v20260929');
  assert.equal(r.hasUpdate, true);
  assert.equal(r.url, UPGRADE_PAGE_URL);
  await checker.check();
  assert.equal(urls.length, 1, '缓存命中不再 fetch');
  await checker.check(true);
  assert.equal(urls.length, 2, 'refresh 强制 fetch');
});

test('createUpgradeChecker：优先取产品包 asset 作为 downloadUrl，缺省回退下载页', async () => {
  const assets = [
    { name: 'v20260929.zip', browser_download_url: 'http://x/src.zip' },
    { name: 'void-ai-windows-x64-v20260929.zip', browser_download_url: 'http://x/win.zip' },
    { name: 'v20260929.tar.gz', browser_download_url: 'http://x/src.tgz' },
  ];
  const checker = createUpgradeChecker({
    currentVersion: 'v20260101',
    fetchImpl: async () => ({ ok: true, json: async () => ({ tag_name: 'v20260929', assets }) }),
  });
  const r = await checker.check();
  assert.equal(r.downloadUrl, 'http://x/win.zip');
  assert.equal(r.url, UPGRADE_PAGE_URL);

  const noAssets = createUpgradeChecker({
    currentVersion: 'v20260101',
    fetchImpl: async () => ({ ok: true, json: async () => ({ tag_name: 'v20260929' }) }),
  });
  assert.equal((await noAssets.check()).downloadUrl, UPGRADE_PAGE_URL);
});

test('createUpgradeChecker：相同版本不提示', async () => {
  const checker = createUpgradeChecker({ currentVersion: 'v20260929', fetchImpl: async () => okRes('v20260929') });
  assert.equal((await checker.check()).hasUpdate, false);
});

test('createUpgradeChecker：最新 release 无匹配包时跳过，取最近一个带产品包的 release', async () => {
  const releases = [
    { tag_name: 'v20261228_181418', assets: [
      { name: 'void-ai-windows-x64-v20261228_181418.zip', browser_download_url: 'http://x/older.zip' },
    ] },
    { tag_name: 'v20261228_205936', assets: [
      { name: 'v20261228_205936.zip', browser_download_url: 'http://x/src.zip' },
    ] },
  ];
  const skipped = createUpgradeChecker({
    currentVersion: 'v20261228_181418',
    fetchImpl: async () => ({ ok: true, json: async () => releases }),
  });
  const same = await skipped.check();
  assert.equal(same.latest, 'v20261228_181418', '跳过没有产品包的最新 release');
  assert.equal(same.hasUpdate, false, '当前已是最新可安装版本');
  assert.equal(same.assetUrl, 'http://x/older.zip');

  const older = createUpgradeChecker({
    currentVersion: 'v20261227_233014',
    fetchImpl: async () => ({ ok: true, json: async () => releases }),
  });
  const up = await older.check();
  assert.equal(up.latest, 'v20261228_181418');
  assert.equal(up.hasUpdate, true);
  assert.equal(up.assetName, 'void-ai-windows-x64-v20261228_181418.zip');
});

test('createUpgradeChecker：最新 release 缺产品包时用短缓存，上传后可及时识别', async () => {
  let n = 0;
  let now = 1000;
  const releases = [
    { tag_name: 'v20261228_205936', assets: [] },
    { tag_name: 'v20261228_181418', assets: [
      { name: 'void-ai-windows-x64-v20261228_181418.zip', browser_download_url: 'http://x/older.zip' },
    ] },
  ];
  const checker = createUpgradeChecker({
    currentVersion: 'v20261228_181418',
    cacheMs: 15 * 24 * 3600 * 1000,
    shortCacheMs: 1000,
    now: () => now,
    fetchImpl: async () => { n += 1; return { ok: true, json: async () => releases }; },
  });
  await checker.check();
  await checker.check();
  assert.equal(n, 1, '短缓存内不重复请求');
  now += 1001;
  await checker.check();
  assert.equal(n, 2, '超过短缓存后重新请求');
});

test('createUpgradeChecker：失败时有缓存回退 stale；无缓存 ok:false', async () => {
  let fail = false;
  const checker = createUpgradeChecker({
    currentVersion: 'v20260101', cacheMs: 0,
    fetchImpl: async () => { if (fail) throw new Error('down'); return okRes('v20260929'); },
  });
  await checker.check();
  fail = true;
  const stale = await checker.check(true);
  assert.equal(stale.ok, true);
  assert.equal(stale.stale, true);
  const fresh = createUpgradeChecker({ currentVersion: 'v20260101', fetchImpl: async () => { throw new Error('down'); } });
  const bad = await fresh.check();
  assert.equal(bad.ok, false);
  assert.equal(bad.hasUpdate, false);
});
