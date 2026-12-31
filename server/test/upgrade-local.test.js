import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { buildZip } from '../collaboration/zip.js';
import {
  upgradeConfigFile, normalizeUpgradeDir, readUpgradeConfig, writeUpgradeConfig,
  checkLocalDir, versionFromName, readZipVersion, listLocalPackages, defaultUpgradeDir,
} from '../upgrade-local.js';

function tmpRoot() {
  return fs.mkdtempSync(path.join(os.tmpdir(), 'df-upglocal-'));
}

function writeZip(dir, name, version, rootFolder = 'pkg') {
  const prefix = rootFolder ? rootFolder + '/' : '';
  const buf = buildZip([
    { name: `${prefix}version.txt`, data: version + '\n' },
    { name: `${prefix}start.bat`, data: '@echo off\n' },
  ]);
  const p = path.join(dir, name);
  fs.writeFileSync(p, buf);
  return p;
}

test('upgradeConfigFile：跨端口共享配置文件位于数据目录根', () => {
  assert.equal(upgradeConfigFile('/data'), path.join('/data', 'upgrade.json'));
});

test('读写配置：默认用户下载目录、可保存与清除，保留含引号的粘贴路径', () => {
  const root = tmpRoot();
  const file = path.join(root, 'upgrade.json');
  assert.equal(defaultUpgradeDir(), path.join(os.homedir(), 'Downloads'));
  assert.deepEqual(readUpgradeConfig(file), { dir: defaultUpgradeDir() });
  assert.equal(normalizeUpgradeDir('  "D:\\soft\\updates"  '), 'D:\\soft\\updates');
  assert.equal(writeUpgradeConfig(file, { dir: 'D:\\soft\\updates' }).dir, 'D:\\soft\\updates');
  assert.deepEqual(readUpgradeConfig(file), { dir: 'D:\\soft\\updates' });
  assert.equal(writeUpgradeConfig(file, { dir: '  ' }).dir, '');
  assert.deepEqual(readUpgradeConfig(file), { dir: '' });
});

test('checkLocalDir：留空合法，拒绝相对路径/不存在/非目录', () => {
  const root = tmpRoot();
  assert.deepEqual(checkLocalDir(''), { ok: true, dir: '' });
  assert.equal(checkLocalDir(root).ok, true);
  assert.equal(checkLocalDir('relative/dir').ok, false);
  assert.equal(checkLocalDir(path.join(root, 'missing')).ok, false);
  const file = path.join(root, 'a.txt');
  fs.writeFileSync(file, 'x');
  assert.equal(checkLocalDir(file).ok, false);
});

test('versionFromName：从产品包文件名解析版本', () => {
  assert.equal(versionFromName('void-ai-windows-x64-v20261228_153012.zip'), 'v20261228_153012');
  assert.equal(versionFromName('void-ai-windows-x64-v20261228_153012-opencode.zip'), 'v20261228_153012');
  assert.equal(versionFromName('void-ai-windows-x64-v20261228.zip'), 'v20261228');
  assert.equal(versionFromName('other.zip'), '');
});

test('readZipVersion：读取 zip 内 version.txt（含根目录/单层目录），坏包返回 null', async () => {
  const root = tmpRoot();
  const nested = writeZip(root, 'a.zip', 'v20261228_153012', 'pkg');
  assert.equal(await readZipVersion(nested), 'v20261228_153012');
  const top = writeZip(root, 'b.zip', 'v20261229_000001', '');
  assert.equal(await readZipVersion(top), 'v20261229_000001');
  const bad = path.join(root, 'bad.zip');
  fs.writeFileSync(bad, 'not a zip');
  assert.equal(await readZipVersion(bad), null);
});

test('listLocalPackages：只选当前平台/架构包，优先匹配是否内置 opencode，并读取版本', async () => {
  const root = tmpRoot();
  writeZip(root, 'void-ai-windows-x64-v20261228_153012.zip', 'v20261228_153012');
  writeZip(root, 'void-ai-windows-x64-v20261229_101010.zip', 'v20261229_101010');
  writeZip(root, 'void-ai-windows-x64-v20261229_101010-opencode.zip', 'v20261229_101010');
  writeZip(root, 'void-ai-macos-arm64-v20261229_101010.zip', 'v20261229_101010');
  fs.writeFileSync(path.join(root, 'void-ai-windows-x64-v20261230_000000.zip'), 'broken');

  const std = await listLocalPackages(root, { platform: 'win32', arch: 'x64', bundledOpencode: false });
  assert.deepEqual(std.map((x) => x.version).sort(), ['v20261228_153012', 'v20261229_101010'].sort());
  assert.equal(std.every((x) => !/-opencode\.zip$/i.test(x.fileName)), true);

  const bundled = await listLocalPackages(root, { platform: 'win32', arch: 'x64', bundledOpencode: true });
  assert.deepEqual(bundled.map((x) => x.version), ['v20261229_101010']);
  assert.equal(bundled[0].fileName, 'void-ai-windows-x64-v20261229_101010-opencode.zip');
  assert.equal(path.isAbsolute(bundled[0].path), true);

  assert.deepEqual(await listLocalPackages(path.join(root, 'missing'), { platform: 'win32', arch: 'x64' }), []);
});
