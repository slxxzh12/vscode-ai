import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { loadPlugins, runRequestPlugins, runUpstreamPlugins, runResponsePlugins, pluginCacheKeyOverride, seedPlugins, EXAMPLE_PLUGIN, writeExamplePlugin, installPluginZipBuffer, extractUploadedPlugin, UPLOADED_PLUGIN_ZIP, UPLOADED_PLUGIN_FILE } from '../proxy/relay-plugins.js';
import { buildZip } from '../collaboration/zip.js';

const noLog = { warn() {} };
function tmpDir() { return fs.mkdtempSync(path.join(os.tmpdir(), 'dfp-')); }
function write(dir, file, code) { fs.writeFileSync(path.join(dir, file), code); }

test('loadPlugins 按 priority 排序并汇报加载失败', async () => {
  const dir = tmpDir();
  write(dir, 'b.mjs', 'export default { name: "b", priority: 200, onRequest: () => {} };');
  write(dir, 'a.mjs', 'export default { name: "a", priority: 10, onRequest: () => {} };');
  write(dir, 'bad.mjs', 'export default { notAPlugin: true };');
  const { plugins, entries } = await loadPlugins(dir);
  assert.deepEqual(plugins.map((p) => p.name), ['a', 'b']);
  assert.equal(entries.find((e) => e.file === 'bad.mjs').error, 'no-plugin-export');
});

test('目录不存在返回空集', async () => {
  const { plugins, entries } = await loadPlugins(path.join(tmpDir(), 'nope'));
  assert.deepEqual(plugins, []);
  assert.deepEqual(entries, []);
});

test('runRequestPlugins 支持 match 过滤与对象返回改写', async () => {
  const plugins = [
    { name: 'only-post', priority: 1, match: (c) => c.method === 'POST', onRequest: (c) => { c.headers['x-a'] = '1'; } },
    { name: 'rewrite', priority: 2, onRequest: () => ({ path: '/new', providerId: 'p2' }) },
  ];
  const ctx = { method: 'GET', path: '/old', providerId: 'p1', headers: {}, body: Buffer.from('') };
  await runRequestPlugins(plugins, ctx, noLog);
  assert.equal(ctx.headers['x-a'], undefined);
  assert.equal(ctx.path, '/new');
  assert.equal(ctx.providerId, 'p2');
});

test('onRequest 抛错默认抛出，failOpen 跳过', async () => {
  const boom = { name: 'boom', onRequest: () => { throw new Error('x'); } };
  await assert.rejects(runRequestPlugins([boom], { headers: {} }, noLog));
  const ctx = { headers: {}, path: '/x' };
  await runRequestPlugins([{ ...boom, failOpen: true }], ctx, noLog);
  assert.equal(ctx.path, '/x');
});

test('runUpstreamPlugins 可设置上游请求头与参数，且 loadPlugins 支持多目录', async () => {
  const dirA = tmpDir();
  const dirB = tmpDir();
  write(dirA, 'a.mjs', 'export default { name: "a", priority: 10, onUpstream: (c) => { c.headers["x-a"] = c.upstreamKey; } };');
  write(dirB, 'b.mjs', 'export default { name: "b", priority: 20, onRequest: (c) => { if (c.json) { c.json.temperature = 0.2; c.body = Buffer.from(JSON.stringify(c.json)); } } };');
  const { plugins } = await loadPlugins([dirA, dirB]);
  assert.deepEqual(plugins.map((p) => p.name), ['a', 'b']);
  const ctx = { headers: {}, upstreamKey: 'UP', json: {}, body: Buffer.from('{}') };
  await runUpstreamPlugins(plugins, ctx, noLog);
  assert.equal(ctx.headers['x-a'], 'UP');
  await runRequestPlugins(plugins, ctx, noLog);
  assert.equal(ctx.json.temperature, 0.2);
});

test('runResponsePlugins 改写响应', async () => {
  const p = { name: 'r', onResponse: () => ({ status: 201, body: Buffer.from('ok') }) };
  const ctx = { status: 200, headers: {}, body: Buffer.from('') };
  await runResponsePlugins([p], ctx, noLog);
  assert.equal(ctx.status, 201);
  assert.equal(ctx.body.toString(), 'ok');
});

test('pluginCacheKeyOverride 返回 null 绕过、对象覆盖', () => {
  assert.equal(pluginCacheKeyOverride([{ name: 'k', onCacheKey: () => null }], {}), null);
  assert.deepEqual(pluginCacheKeyOverride([{ name: 'k', onCacheKey: () => ({ key: 'K', ttlMs: 5 }) }], {}), { key: 'K', ttlMs: 5 });
});

test('seedPlugins 只补缺失、不覆盖', () => {
  const src = tmpDir();
  write(src, 'README.md', 'r');
  write(src, 'example-x.mjs.example', 'e');
  const dst = path.join(tmpDir(), 'plugins');
  const first = seedPlugins(dst, src).sort();
  assert.deepEqual(first, ['README.md', 'example-x.mjs.example']);
  write(dst, 'README.md', 'custom');
  assert.deepEqual(seedPlugins(dst, src), []);
  assert.equal(fs.readFileSync(path.join(dst, 'README.md'), 'utf8'), 'custom');
});

test('installPluginZipBuffer：上传 zip 解压到 default.mjs，清掉旧内容并保留 zip', async () => {
  const dir = path.join(tmpDir(), 'demo_plugins', 'llm_proxy');
  fs.mkdirSync(dir, { recursive: true });
  write(dir, 'old.mjs', 'export default { name: "old" };');
  const zip = buildZip([
    { name: 'pkg/helper.js', data: 'export const x = 1;' },
    { name: 'pkg/my.js', data: 'export default { name: "uploaded", priority: 7 };' },
  ]);
  const r = await installPluginZipBuffer(zip, dir);
  assert.equal(r.file, path.join(dir, UPLOADED_PLUGIN_FILE));
  assert.ok(fs.existsSync(path.join(dir, UPLOADED_PLUGIN_ZIP)));
  assert.ok(fs.existsSync(path.join(dir, 'pkg', 'helper.js')));
  assert.equal(fs.existsSync(path.join(dir, 'old.mjs')), false);
  assert.match(fs.readFileSync(path.join(dir, UPLOADED_PLUGIN_FILE), 'utf8'), /name: "uploaded"/);
  const { plugins } = await loadPlugins(dir);
  assert.deepEqual(plugins.map((p) => p.name), ['uploaded']);
});

test('installPluginZipBuffer：拒绝无 JS / 非 zip', async () => {
  const dir = path.join(tmpDir(), 'demo_plugins', 'llm_proxy');
  await assert.rejects(installPluginZipBuffer(Buffer.from('not-a-zip'), dir), /not-a-zip/);
  const zip = buildZip([{ name: 'readme.txt', data: 'hi' }]);
  await assert.rejects(installPluginZipBuffer(zip, dir), /no-js-in-zip/);
  assert.equal(await extractUploadedPlugin(dir), '');
});

test('writeExamplePlugin 写入默认名、重名顺延、不覆盖', () => {
  const dir = path.join(tmpDir(), 'plugins');
  assert.equal(writeExamplePlugin(dir), 'my-plugin.mjs');
  assert.match(fs.readFileSync(path.join(dir, 'my-plugin.mjs'), 'utf8'), /name: 'my-plugin'/);
  assert.equal(writeExamplePlugin(dir), 'my-plugin-2.mjs');
  assert.equal(writeExamplePlugin(dir), 'my-plugin-3.mjs');
  assert.match(EXAMPLE_PLUGIN, /onRequest/);
});
