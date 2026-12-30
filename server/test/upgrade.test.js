import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { buildZip } from '../collaboration/zip.js';
import { compareVersion, createUpgradeChecker, masterSoftDirUrl, pickSoftPackageFromListing, pickUpgradeAsset, UPGRADE_PAGE_URL } from '../upgrade.js';

function makeLocalZip(version) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'df-upgdir-'));
  const name = `void-ai-windows-x64-${version}.zip`;
  const zipPath = path.join(dir, name);
  fs.writeFileSync(zipPath, buildZip([
    { name: `void-ai-windows-x64-${version}/version.txt`, data: version + '\n' },
  ]));
  return { dir, name, zipPath };
}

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

test('createUpgradeChecker：本地目录有更新 zip 时触发升级（远端不可用也能检测）', async () => {
  const version = 'v20261229_120000';
  const { dir, name, zipPath } = makeLocalZip(version);
  const checker = createUpgradeChecker({
    currentVersion: 'v20260101_000000',
    platform: 'win32',
    arch: 'x64',
    bundledOpencode: false,
    fetchImpl: async () => { throw new Error('offline'); },
    getLocalDir: () => dir,
  });
  const r = await checker.check();
  assert.equal(r.ok, true);
  assert.equal(r.hasUpdate, true);
  assert.equal(r.latest, version);
  assert.equal(r.source, 'local');
  assert.equal(r.localZipPath, zipPath);
  assert.equal(r.assetName, name);
  assert.equal(r.error, undefined);
});

test('createUpgradeChecker：本地目录与远端同时有更新时取更高版本，同版本优先本地', async () => {
  const localVersion = 'v20261229_120000';
  const { dir } = makeLocalZip(localVersion);
  const remoteRes = (tag) => ({
    ok: true,
    json: async () => ([{
      tag_name: tag,
      assets: [{ name: `void-ai-windows-x64-${tag}.zip`, browser_download_url: `http://x/${tag}.zip` }],
    }]),
  });
  const remoteNewer = createUpgradeChecker({
    currentVersion: 'v20260101_000000',
    platform: 'win32', arch: 'x64',
    fetchImpl: async () => remoteRes('v20261230_000000'),
    getLocalDir: () => dir,
  });
  const r1 = await remoteNewer.check(true, { manual: true });
  assert.equal(r1.source, 'remote');
  assert.equal(r1.latest, 'v20261230_000000');
  assert.equal(r1.hasUpdate, true);

  const same = createUpgradeChecker({
    currentVersion: 'v20260101_000000',
    platform: 'win32', arch: 'x64',
    fetchImpl: async () => remoteRes(localVersion),
    getLocalDir: () => dir,
  });
  const r2 = await same.check(true, { manual: true });
  assert.equal(r2.source, 'local');
  assert.equal(r2.latest, localVersion);
  assert.equal(r2.hasUpdate, true);
});

test('createUpgradeChecker：本地目录无更高版本时不触发升级；目录不存在静默忽略', async () => {
  const { dir } = makeLocalZip('v20260101_000000');
  const checker = createUpgradeChecker({
    currentVersion: 'v20260101_000000',
    platform: 'win32', arch: 'x64',
    fetchImpl: async () => okRes('v20260101_000000'),
    getLocalDir: () => path.join(dir, 'missing'),
  });
  const r = await checker.check(true);
  assert.equal(r.ok, true);
  assert.equal(r.hasUpdate, false);
});

test('createUpgradeChecker：远端 http-403 但本地检测目录可用时不报失败', async () => {
  const { dir } = makeLocalZip('v20260101_000000');
  const checker = createUpgradeChecker({
    currentVersion: 'v20260101_000000',
    platform: 'win32', arch: 'x64',
    fetchImpl: async () => ({ ok: false, status: 403, json: async () => ({}) }),
    getLocalDir: () => dir,
  });
  const r = await checker.check(true, { manual: true });
  assert.equal(r.ok, true);
  assert.equal(r.hasUpdate, false);
  assert.equal(r.source, 'local');
  assert.equal(r.latest, 'v20260101_000000');
  assert.equal(r.error, undefined);

  const noDir = createUpgradeChecker({
    currentVersion: 'v20260101_000000',
    platform: 'win32', arch: 'x64',
    fetchImpl: async () => ({ ok: false, status: 403, json: async () => ({}) }),
    getLocalDir: () => path.join(dir, 'missing'),
  });
  const bad = await noDir.check(true, { manual: true });
  assert.equal(bad.ok, false);
  assert.equal(bad.error, 'http-403');
});

test('createUpgradeChecker：同端口当天自动检查只请求一次，手动检查不受限，次日恢复', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'df-upgstate-'));
  const stateFile = path.join(dir, 'upgrade-last-check.json');
  let t = new Date(2026, 11, 29, 10, 0, 0).getTime();
  let n = 0;
  const checker = createUpgradeChecker({
    currentVersion: 'v20260101',
    stateFile,
    now: () => t,
    fetchImpl: async () => { n += 1; return okRes('v20260929'); },
  });
  const r1 = await checker.check();
  assert.equal(r1.ok, true);
  assert.equal(n, 1);
  const r2 = await checker.check(true);
  assert.equal(n, 1, '当天自动刷新不再请求远端');
  assert.equal(r2.latest, 'v20260929');
  t += 60 * 1000;
  await checker.check(true, { manual: true });
  assert.equal(n, 2, '手动检查不受当天限制');
  t = new Date(2026, 11, 30, 10, 0, 0).getTime();
  await checker.check(true);
  assert.equal(n, 3, '次日自动检查恢复');
});

test('createUpgradeChecker：当天复用缓存结果时按当前版本重新判定 hasUpdate（同版本/更低不提示）', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'df-upgstate-'));
  const stateFile = path.join(dir, 'upgrade-last-check.json');
  const t = new Date(2026, 11, 29, 10, 0, 0).getTime();
  let n = 0;
  const fetchImpl = async () => { n += 1; return okRes('v20261229_120000'); };
  const old = createUpgradeChecker({ currentVersion: 'v20261229_110000', stateFile, now: () => t, fetchImpl });
  assert.equal((await old.check()).hasUpdate, true);

  const same = createUpgradeChecker({ currentVersion: 'v20261229_120000', stateFile, now: () => t, fetchImpl });
  const rSame = await same.check();
  assert.equal(n, 1, '当天不重复请求远端');
  assert.equal(rSame.latest, 'v20261229_120000');
  assert.equal(rSame.current, 'v20261229_120000');
  assert.equal(rSame.hasUpdate, false, '与当前版本相同不提示升级');

  const newer = createUpgradeChecker({ currentVersion: 'v20261230_090000', stateFile, now: () => t, fetchImpl });
  const rNewer = await newer.check();
  assert.equal(rNewer.hasUpdate, false, '本地版本更高不提示升级');
});

test('createUpgradeChecker：自动检查失败也记为当天已检查，避免反复打接口', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'df-upgstate-'));
  const stateFile = path.join(dir, 'upgrade-last-check.json');
  let n = 0;
  const checker = createUpgradeChecker({
    currentVersion: 'v20260101',
    stateFile,
    now: () => new Date(2026, 11, 29, 10, 0, 0).getTime(),
    fetchImpl: async () => { n += 1; return { ok: false, status: 403, json: async () => ({}) }; },
  });
  const r1 = await checker.check();
  assert.equal(r1.ok, false);
  assert.equal(r1.error, 'http-403');
  await checker.check(true);
  assert.equal(n, 1);
  await checker.check(true, { manual: true });
  assert.equal(n, 2);
});

test('masterSoftDirUrl：加入 Server 后指向静态站点端口（主端口+3）的 /void/soft/ 目录', () => {
  assert.equal(masterSoftDirUrl('http://10.0.0.5:22222/'), 'http://10.0.0.5:22225/void/soft/');
  assert.equal(masterSoftDirUrl('http://h:33333'), 'http://h:33336/void/soft/');
  assert.equal(masterSoftDirUrl(''), '');
  assert.equal(masterSoftDirUrl('not-a-url'), '');
});

test('pickSoftPackageFromListing：按平台/架构/内置 opencode 取最高版本，忽略目录外链接', () => {
  const html = `<ul>
    <li><a href="void-ai-windows-x64-v20261229_120000.zip">old</a></li>
    <li><a href="void-ai-windows-x64-v20261230_090000.zip">win</a></li>
    <li><a href="void-ai-windows-x64-v20261230_100000-opencode.zip">oc</a></li>
    <li><a href="void-ai-macos-arm64-v20261231_000000.zip">mac</a></li>
    <li><a href="../void-ai-windows-x64-v20270101_000000.zip">escape</a></li>
  </ul>`;
  const base = 'http://10.0.0.5:22225/void/soft/';
  const plain = pickSoftPackageFromListing(html, base, { platform: 'win32', arch: 'x64', bundledOpencode: false });
  assert.equal(plain.version, 'v20261230_090000');
  assert.equal(plain.fileName, 'void-ai-windows-x64-v20261230_090000.zip');
  assert.equal(plain.url, 'http://10.0.0.5:22225/void/soft/void-ai-windows-x64-v20261230_090000.zip');
  const bundled = pickSoftPackageFromListing(html, base, { platform: 'win32', arch: 'x64', bundledOpencode: true });
  assert.equal(bundled.version, 'v20261230_100000');
  assert.equal(bundled.fileName, 'void-ai-windows-x64-v20261230_100000-opencode.zip');
  const mac = pickSoftPackageFromListing(html, base, { platform: 'darwin', arch: 'arm64', bundledOpencode: false });
  assert.equal(mac.version, 'v20261231_000000');
  assert.equal(pickSoftPackageFromListing(html, base, { platform: 'win32', arch: 'arm64' }), null);
});

test('createUpgradeChecker：加入 Server 后检查静态 soft 目录，远端不可用也能升级', async () => {
  const softUrl = 'http://10.0.0.5:22225/void/soft/';
  const html = `<ul>
    <li><a href="void-ai-windows-x64-v20261229_120000.zip">old</a></li>
    <li><a href="void-ai-windows-x64-v20261230_090000.zip">new</a></li>
  </ul>`;
  const checker = createUpgradeChecker({
    currentVersion: 'v20260101_000000',
    platform: 'win32',
    arch: 'x64',
    bundledOpencode: false,
    getMasterUrls: () => ['http://10.0.0.5:22222'],
    fetchImpl: async (u) => {
      if (u === softUrl) return { ok: true, text: async () => html };
      throw new Error('offline');
    },
  });
  const r = await checker.check(true, { manual: true });
  assert.equal(r.ok, true);
  assert.equal(r.hasUpdate, true);
  assert.equal(r.latest, 'v20261230_090000');
  assert.equal(r.source, 'server');
  assert.equal(r.sourceUrl, softUrl);
  assert.equal(r.assetName, 'void-ai-windows-x64-v20261230_090000.zip');
  assert.equal(r.assetUrl, `${softUrl}void-ai-windows-x64-v20261230_090000.zip`);
  assert.equal(r.downloadUrl, r.assetUrl);
});

test('createUpgradeChecker：本地/Server/远端三个来源取最高版本，任一有高版本即可升级', async () => {
  const localVersion = 'v20261229_120000';
  const { dir } = makeLocalZip(localVersion);
  const softUrl = 'http://10.0.0.5:22225/void/soft/';
  const html = '<ul><li><a href="void-ai-windows-x64-v20261230_090000.zip">s</a></li></ul>';
  const fetchImpl = async (u) => {
    if (u === softUrl) return { ok: true, text: async () => html };
    return {
      ok: true,
      json: async () => ([{
        tag_name: 'v20261231_000000',
        assets: [{ name: 'void-ai-windows-x64-v20261231_000000.zip', browser_download_url: 'http://x/remote.zip' }],
      }]),
    };
  };
  const opts = {
    currentVersion: 'v20260101_000000',
    platform: 'win32', arch: 'x64',
    getLocalDir: () => dir,
    getMasterUrls: () => ['http://10.0.0.5:22222'],
    fetchImpl,
  };
  const manual = await createUpgradeChecker(opts).check(true, { manual: true });
  assert.equal(manual.latest, 'v20261231_000000');
  assert.equal(manual.source, 'remote');
  assert.equal(manual.hasUpdate, true);

  const noRemote = await createUpgradeChecker({ ...opts, fetchImpl: async (u) => {
    if (u === softUrl) return { ok: true, text: async () => html };
    throw new Error('offline');
  } }).check(true, { manual: true });
  assert.equal(noRemote.latest, 'v20261230_090000');
  assert.equal(noRemote.source, 'server');
  assert.equal(noRemote.hasUpdate, true);
});

test('createUpgradeChecker：自动检查 Server 已找到更新时不再请求远端', async () => {
  const softUrl = 'http://10.0.0.5:22225/void/soft/';
  let remoteCalls = 0;
  const checker = createUpgradeChecker({
    currentVersion: 'v20260101',
    platform: 'win32', arch: 'x64',
    getMasterUrls: () => ['http://10.0.0.5:22222'],
    fetchImpl: async (u) => {
      if (u === softUrl) return { ok: true, text: async () => '<a href="void-ai-windows-x64-v20261230.zip">x</a>' };
      remoteCalls += 1;
      return okRes('v20261231');
    },
  });
  const r = await checker.check();
  assert.equal(r.source, 'server');
  assert.equal(r.latest, 'v20261230');
  assert.equal(remoteCalls, 0);
});

test('createUpgradeChecker：自动检查本地已找到更新时不再请求远端，手动检查仍合并远端', async () => {
  const localVersion = 'v20261229_120000';
  const { dir } = makeLocalZip(localVersion);
  let n = 0;
  const remoteRes = {
    ok: true,
    json: async () => ([{
      tag_name: 'v20261230_000000',
      assets: [{ name: 'void-ai-windows-x64-v20261230_000000.zip', browser_download_url: 'http://x/new.zip' }],
    }]),
  };
  const checker = createUpgradeChecker({
    currentVersion: 'v20260101_000000',
    platform: 'win32', arch: 'x64',
    fetchImpl: async () => { n += 1; return remoteRes; },
    getLocalDir: () => dir,
  });
  const auto = await checker.check();
  assert.equal(auto.source, 'local');
  assert.equal(auto.latest, localVersion);
  assert.equal(n, 0, '本地已找到更新，自动检查不请求远端');
  const manual = await checker.check(true, { manual: true });
  assert.equal(manual.source, 'remote');
  assert.equal(manual.latest, 'v20261230_000000');
  assert.equal(n, 1);
});
