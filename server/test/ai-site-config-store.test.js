import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createAiSiteConfigStore, normalizeConfig } from '../ai-site/config-store.js';

function tmpFile() {
  return path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'df-aisite-cfg-')), 'ai-site', 'config.json');
}

test('config：默认值（不再生成独立 sessionSecret）+ 配置稳定', () => {
  const file = tmpFile();
  const s = createAiSiteConfigStore({ file });
  const c = s.get();
  assert.equal(c.mode, 'path');
  assert.equal(c.listenPort, 22225);
  assert.equal(c.pathPrefix, '/ai');
  assert.equal(c.enabled, false);
  assert.equal(c.requireAuth, true);
  assert.equal(c.sessionSecret, undefined);
  const again = createAiSiteConfigStore({ file: tmpFile() });
  assert.equal(again.get().requireAuth, true);
  const s2 = createAiSiteConfigStore({ file });
  assert.equal(s2.get().mode, c.mode);
});

test('config：共享站点端口与路径校验', () => {
  const s = createAiSiteConfigStore({ file: tmpFile() });
  assert.equal(s.save({ mode: 'bad' }).mode, 'path');
  assert.throws(() => s.save({ mode: 'port', listenPort: 0 }), (e) => e.code === 'bad-request');
  assert.throws(() => s.save({ mode: 'path', pathPrefix: 'ai' }), (e) => e.code === 'bad-request');
  assert.throws(() => s.save({ mode: 'path', pathPrefix: '/ai/' }), (e) => e.code === 'bad-request');
  assert.throws(() => s.save({ mode: 'path', pathPrefix: '/api' }), (e) => e.code === 'bad-request');
  const c = s.save({ mode: 'port', listenPort: 22345, pathPrefix: '/ai', enabled: true });
  assert.equal(c.mode, 'path');
  assert.equal(c.listenPort, 22345);
  assert.equal(c.pathPrefix, '/ai');
  assert.equal(c.enabled, true);
});

test('config：不保存页面展示的局域网 IP（仅保留通用监听地址）', () => {
  const file = tmpFile();
  const s = createAiSiteConfigStore({ file });
  const c = s.save({ listenHost: '192.168.170.142', lanHost: '192.168.170.142' });
  assert.equal(c.listenHost, '0.0.0.0');
  assert.equal(c.lanHost, undefined);
  const raw = JSON.parse(fs.readFileSync(file, 'utf8'));
  assert.equal(raw.listenHost, '0.0.0.0');
  assert.equal(raw.lanHost, undefined);
  assert.equal(s.save({ listenHost: '127.0.0.1' }).listenHost, '127.0.0.1');
});

test('config：插件根目录必须存在，前缀冲突拒绝', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'df-aisite-root-'));
  const s = createAiSiteConfigStore({ file: tmpFile(), isPrefixTaken: (p) => p === '/taken' });
  assert.equal(normalizeConfig({ pluginRoot: dir }).pluginRoot, path.resolve(dir));
  assert.throws(() => s.save({ pluginRoot: path.join(dir, 'nope') }), (e) => e.code === 'bad-static-dir');
  assert.throws(() => s.save({ mode: 'path', pathPrefix: '/taken' }), (e) => e.code === 'bad-request');
});

test('config：默认 pluginRoot 随应用走，不写入配置文件', () => {
  const def = path.join(os.tmpdir(), 'df-aisite-default-plugins');
  const file = tmpFile();
  const s = createAiSiteConfigStore({ file, defaultPluginRoot: def });
  assert.equal(s.get().pluginRoot, path.resolve(def));
  assert.equal(s.get().pluginRootDefault, true);
  const raw = JSON.parse(fs.readFileSync(file, 'utf8'));
  assert.equal(raw.pluginRoot, '');
  assert.equal(raw.pluginRootDefault, true);
});

test('config：用户自定义 pluginRoot 才保存；换应用默认目录不影响', () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'df-aisite-custom-'));
  const custom = path.join(root, 'my-plugins');
  fs.mkdirSync(custom, { recursive: true });
  const file = tmpFile();
  const s = createAiSiteConfigStore({ file, defaultPluginRoot: path.join(root, 'demo_plugins') });
  assert.equal(s.save({ pluginRoot: custom }).pluginRoot, path.resolve(custom));
  assert.equal(JSON.parse(fs.readFileSync(file, 'utf8')).pluginRoot, path.resolve(custom));
  const next = createAiSiteConfigStore({ file, defaultPluginRoot: path.join(root, 'another-app', 'demo_plugins') });
  assert.equal(next.get().pluginRoot, path.resolve(custom));
  assert.equal(next.get().pluginRootDefault, false);
  assert.equal(next.save({ pluginRoot: '', pluginRootDefault: true }).pluginRoot, path.join(root, 'another-app', 'demo_plugins'));
});

test('config：旧配置写死的 demo_plugins 路径迁移为默认目录', () => {
  const file = tmpFile();
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, JSON.stringify({ pluginRoot: path.join(os.tmpdir(), 'old-app', 'demo_plugins') }), 'utf8');
  const def = path.join(os.tmpdir(), 'new-app', 'demo_plugins');
  const s = createAiSiteConfigStore({ file, defaultPluginRoot: def });
  assert.equal(s.get().pluginRoot, def);
  assert.equal(s.get().pluginRootDefault, true);
});
