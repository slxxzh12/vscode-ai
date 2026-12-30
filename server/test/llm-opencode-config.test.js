import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { readActiveConfig, validateManaged, normalizeProviderKeys, mergeAndWrite, mergeClientProviders } from '../llm-opencode-config.js';

function tmpDir() { return fs.mkdtempSync(path.join(os.tmpdir(), 'dfocc-')); }

test('readActiveConfig 读 opencode.json，缺文件返回空配置', () => {
  const dir = tmpDir();
  fs.writeFileSync(path.join(dir, 'opencode.json'), JSON.stringify({ model: 'a/m', provider: { a: { options: { baseURL: 'https://a/v1', apiKey: 'K' } } } }));
  const r = readActiveConfig({ dir });
  assert.equal(r.format, 'json');
  assert.equal(r.exists, true);
  assert.equal(r.config.model, 'a/m');
  assert.equal(r.config.provider.a.options.apiKey, 'K');
  assert.match(r.path, /opencode\.json$/);

  const empty = readActiveConfig({ dir: tmpDir() });
  assert.equal(empty.exists, false);
  assert.equal(empty.format, null);
  assert.deepEqual(empty.config, {});
});

test('readActiveConfig 读 .jsonc 去注释，坏文件 config=null', () => {
  const dir = tmpDir();
  fs.writeFileSync(path.join(dir, 'opencode.jsonc'), '{ // note\n "provider": { "a": {} } }');
  const r = readActiveConfig({ dir });
  assert.equal(r.format, 'jsonc');
  assert.deepEqual(Object.keys(r.config.provider), ['a']);

  const bad = tmpDir();
  fs.writeFileSync(path.join(bad, 'opencode.json'), '{ not json');
  assert.equal(readActiveConfig({ dir: bad }).config, null);
});

test('readActiveConfig 兼容 UTF-8 BOM（json/jsonc）', () => {
  const jsoncDir = tmpDir();
  fs.writeFileSync(path.join(jsoncDir, 'opencode.jsonc'), '\uFEFF{ // note\n "provider": { "a": {} } }');
  const jsonc = readActiveConfig({ dir: jsoncDir });
  assert.equal(jsonc.format, 'jsonc');
  assert.deepEqual(Object.keys(jsonc.config.provider), ['a']);

  const jsonDir = tmpDir();
  fs.writeFileSync(path.join(jsonDir, 'opencode.json'), '\uFEFF{ "provider": { "b": {} } }');
  assert.deepEqual(Object.keys(readActiveConfig({ dir: jsonDir }).config.provider), ['b']);
});

test('normalizeProviderKeys：0 删、1 apiKey、N apiKeys 去重', () => {
  assert.deepEqual(normalizeProviderKeys({ options: { baseURL: 'x', apiKey: '' } }).options, { baseURL: 'x' });
  assert.deepEqual(normalizeProviderKeys({ options: { baseURL: 'x', apiKey: 'K' } }).options, { baseURL: 'x', apiKey: 'K' });
  assert.deepEqual(normalizeProviderKeys({ options: { apiKeys: ['A', 'B', 'A'] } }).options, { apiKeys: ['A', 'B'] });
  assert.equal(normalizeProviderKeys({}).options, undefined);
});

test('validateManaged 拒绝非法结构（bad-config）', () => {
  assert.throws(() => validateManaged({ provider: 'x', model: '' }), (e) => e.code === 'bad-config');
  assert.throws(() => validateManaged({ provider: { a: { models: { m: 1 } } }, model: '' }), (e) => e.code === 'bad-config');
  assert.throws(() => validateManaged({ provider: { a: { options: { apiKeys: 'K' } } }, model: '' }), (e) => e.code === 'bad-config');
  assert.throws(() => validateManaged({ provider: {}, model: 5 }), (e) => e.code === 'bad-config');
  assert.doesNotThrow(() => validateManaged({ provider: { a: { options: { baseURL: 'x', apiKeys: ['K'] }, models: { m: {} } } }, model: 'a/m' }));
});

test('mergeAndWrite 只替换 provider/model，保留其余顶层键并补 $schema', () => {
  const dir = tmpDir();
  fs.writeFileSync(path.join(dir, 'opencode.json'), JSON.stringify({ agent: { a: {} }, provider: { old: {} }, model: 'old/m', $schema: 'X' }));
  const r = mergeAndWrite({ dir, provider: { a: { options: { baseURL: 'https://a/v1', apiKey: 'K' }, models: { m1: {} } } }, model: 'a/m1', now: new Date('2026-09-18T10:20:30') });
  const saved = JSON.parse(fs.readFileSync(r.path, 'utf8'));
  assert.deepEqual(saved.agent, { a: {} });
  assert.equal(saved.$schema, 'X');
  assert.deepEqual(Object.keys(saved.provider), ['a']);
  assert.equal(saved.model, 'a/m1');
  assert.deepEqual(r.backups.map((b) => path.basename(b)), ['opencode.20260918-102030.bak']);
  assert.equal(fs.existsSync(path.join(dir, 'opencode.json.tmp')), false);
});

test('mergeAndWrite 转换 .jsonc：改名备份后写 opencode.json', () => {
  const dir = tmpDir();
  fs.writeFileSync(path.join(dir, 'opencode.jsonc'), '{ "provider": { "a": {} } }');
  mergeAndWrite({ dir, provider: {}, model: '', now: new Date('2026-09-18T10:20:30') });
  assert.equal(fs.existsSync(path.join(dir, 'opencode.jsonc')), false);
  assert.equal(fs.existsSync(path.join(dir, 'opencode.jsonc.20260918-102030.bak')), true);
  const saved = JSON.parse(fs.readFileSync(path.join(dir, 'opencode.json'), 'utf8'));
  assert.equal(saved.$schema, 'https://opencode.ai/config.json');
  assert.equal('model' in saved, false);
  assert.deepEqual(saved.provider, {});
});

test('mergeAndWrite 坏文件拒绝（bad-existing）', () => {
  const dir = tmpDir();
  fs.writeFileSync(path.join(dir, 'opencode.json'), '{ broken');
  assert.throws(() => mergeAndWrite({ dir, provider: {}, model: '' }), (e) => e.code === 'bad-existing');
});

test('mergeAndWrite 无文件时新建', () => {
  const dir = tmpDir();
  const r = mergeAndWrite({ dir, provider: { a: { models: { m: {} } } }, model: 'a/m' });
  assert.equal(fs.existsSync(r.path), true);
  assert.deepEqual(r.backups, []);
  assert.equal(JSON.parse(fs.readFileSync(r.path, 'utf8')).model, 'a/m');
});

test('mergeClientProviders：只同步 devflow-*，保留其它 provider 与 model', () => {
  const dir = tmpDir();
  fs.writeFileSync(path.join(dir, 'opencode.json'), JSON.stringify({
    model: 'mine/m',
    provider: { mine: { options: { baseURL: 'https://m' } }, 'devflow-old': {} },
  }));
  const r = mergeClientProviders({
    dir,
    providers: { 'devflow-corp': { options: { baseURL: 'http://127.0.0.1:1234/api/llm/corp/v1', apiKey: 'JWT' }, models: { a: {} } } },
    now: new Date('2026-09-18T10:20:30'),
  });
  const saved = JSON.parse(fs.readFileSync(r.path, 'utf8'));
  assert.deepEqual(Object.keys(saved.provider).sort(), ['devflow-corp', 'mine']);
  assert.equal(saved.model, 'mine/m');
  assert.equal(saved.provider['devflow-corp'].options.baseURL, 'http://127.0.0.1:1234/api/llm/corp/v1');
  assert.deepEqual(r.backups.map((b) => path.basename(b)), ['opencode.20260918-102030.bak']);
});

test('mergeClientProviders：空 providers 清空所有 devflow-*', () => {
  const dir = tmpDir();
  fs.writeFileSync(path.join(dir, 'opencode.json'), JSON.stringify({ provider: { 'devflow-a': {}, keep: {} } }));
  const r = mergeClientProviders({ dir, providers: {} });
  assert.deepEqual(Object.keys(JSON.parse(fs.readFileSync(r.path, 'utf8')).provider), ['keep']);
});

test('mergeClientProviders：顶层 model 指向 JS代理 时改指 devflow-<id>/<model>', () => {
  const dir = tmpDir();
  fs.writeFileSync(path.join(dir, 'opencode.json'), JSON.stringify({
    model: 'test/deepseek-v4-pro',
    provider: {
      test: { options: { jsProxy: true }, models: { 'deepseek-v4-pro': {} } },
      'devflow-old': {},
    },
  }));
  mergeClientProviders({
    dir,
    providers: {
      'devflow-test': {
        options: { baseURL: 'http://127.0.0.1:22222/api/llm/test/v1', apiKey: 'JWT' },
        models: { 'deepseek-v4-pro': {} },
      },
    },
    model: 'devflow-test/deepseek-v4-pro',
  });
  const saved = JSON.parse(fs.readFileSync(path.join(dir, 'opencode.json'), 'utf8'));
  assert.equal(saved.model, 'devflow-test/deepseek-v4-pro');
});

test('mergeClientProviders：顶层 model 为 pro 且有 flash 时回退到 flash', () => {
  const dir = tmpDir();
  fs.writeFileSync(path.join(dir, 'opencode.json'), JSON.stringify({
    model: 'devflow-test/deepseek-v4-pro',
    provider: {
      'devflow-test': {
        options: { baseURL: 'http://127.0.0.1:22222/api/llm/test/v1' },
        models: { 'deepseek-v4-pro': {}, 'deepseek-flash': {} },
      },
    },
  }));
  mergeClientProviders({
    dir,
    providers: {
      'devflow-test': {
        options: { baseURL: 'http://127.0.0.1:22222/api/llm/test/v1' },
        models: { 'deepseek-v4-pro': {}, 'deepseek-flash': {} },
      },
    },
    model: 'devflow-test/deepseek-flash',
  });
  const saved = JSON.parse(fs.readFileSync(path.join(dir, 'opencode.json'), 'utf8'));
  assert.equal(saved.model, 'devflow-test/deepseek-flash');
});

test('mergeClientProviders：model 为空时写入默认模型，指向已移除 provider 时回退', () => {
  const dir = tmpDir();
  fs.writeFileSync(path.join(dir, 'opencode.json'), JSON.stringify({ provider: { keep: {} } }));
  mergeClientProviders({
    dir,
    providers: {
      'devflow-test': {
        options: { baseURL: 'http://127.0.0.1:22222/api/llm/test/v1' },
        models: { m1: {} },
      },
    },
    model: 'devflow-test/m1',
  });
  assert.equal(JSON.parse(fs.readFileSync(path.join(dir, 'opencode.json'), 'utf8')).model, 'devflow-test/m1');

  const dir2 = tmpDir();
  fs.writeFileSync(path.join(dir2, 'opencode.json'), JSON.stringify({
    model: 'devflow-gone/m1',
    provider: { 'devflow-gone': {} },
  }));
  mergeClientProviders({
    dir: dir2,
    providers: {
      'devflow-test': {
        options: { baseURL: 'http://127.0.0.1:22222/api/llm/test/v1' },
        models: { m1: {} },
      },
    },
    model: 'devflow-test/m1',
  });
  assert.equal(JSON.parse(fs.readFileSync(path.join(dir2, 'opencode.json'), 'utf8')).model, 'devflow-test/m1');
});

test('mergeClientProviders：嵌套 devflow-* 归一化并去重', () => {
  const dir = tmpDir();
  fs.writeFileSync(path.join(dir, 'opencode.json'), JSON.stringify({
    provider: { 'devflow-devflow-old': {}, keep: {} },
  }));
  const r = mergeClientProviders({
    dir,
    providers: {
      'devflow-devflow-test': { options: { baseURL: 'http://x' }, models: { a: {} } },
      'devflow-test': { options: { baseURL: 'http://x' }, models: { b: {} } },
    },
  });
  const saved = JSON.parse(fs.readFileSync(r.path, 'utf8'));
  assert.deepEqual(Object.keys(saved.provider).sort(), ['devflow-test', 'keep']);
  assert.deepEqual(Object.keys(saved.provider['devflow-test'].models).sort(), ['a', 'b']);
});

test('mergeClientProviders：无文件时新建并补 $schema', () => {
  const dir = tmpDir();
  const r = mergeClientProviders({ dir, providers: { 'devflow-x': { options: { baseURL: 'http://x' } } } });
  const saved = JSON.parse(fs.readFileSync(r.path, 'utf8'));
  assert.equal(saved.$schema, 'https://opencode.ai/config.json');
  assert.deepEqual(Object.keys(saved.provider), ['devflow-x']);
});
