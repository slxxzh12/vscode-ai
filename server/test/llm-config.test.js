import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { loadOpencodeProviders, resolveApiKey, resolveApiKeys, listProviders, getProvider, buildOpencodeConfig, buildOpencodeConfigMulti, detectEmployeeId, resolveRelayModel } from '../llm-config.js';

function dirWith(obj, name = 'opencode.json') {
  const d = fs.mkdtempSync(path.join(os.tmpdir(), 'dfoc-'));
  fs.writeFileSync(path.join(d, name), typeof obj === 'string' ? obj : JSON.stringify(obj));
  return d;
}

function b64url(obj) { return Buffer.from(JSON.stringify(obj)).toString('base64').replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, ''); }
function fakeJwt(sub) { return `${b64url({ alg: 'HS256', typ: 'JWT' })}.${b64url({ sub })}.sig`; }

test('detectEmployeeId 从 opencode 配置的 DevFlow JWT sub 取工号', () => {
  const dir = dirWith({ provider: { 'devflow-corp': { options: { baseURL: 'http://x/api/llm/corp/v1', apiKey: fakeJwt('E10086') } } } });
  assert.equal(detectEmployeeId({ dir, env: {} }), 'E10086');
});

test('detectEmployeeId 环境变量优先，缺配置返回空', () => {
  const dir = dirWith({ provider: { 'devflow-corp': { options: { apiKey: fakeJwt('E1') } } } });
  assert.equal(detectEmployeeId({ dir, env: { DEVFLOW_EMPLOYEE_ID: 'E9' } }), 'E9');
  const empty = fs.mkdtempSync(path.join(os.tmpdir(), 'dfoc-'));
  assert.equal(detectEmployeeId({ dir: empty, env: {} }), '');
});

test('解析 provider 列表与默认 provider', () => {
  const dir = dirWith({
    model: 'corp/gpt-4o',
    provider: { corp: { name: 'Corp', options: { baseURL: 'https://gw/v1', apiKey: 'K' }, models: { 'gpt-4o': {}, 'gpt-4o-mini': {} } }, openai: { options: { baseURL: 'https://api.openai.com/v1', apiKey: '{env:OPENAI_API_KEY}' } } },
  });
  const { providers, defaultProvider } = loadOpencodeProviders({ dir });
  assert.equal(defaultProvider, 'corp');
  assert.equal(providers.length, 2);
  assert.deepEqual(providers[0].models, ['gpt-4o', 'gpt-4o-mini']);
});

test('未配 baseURL 时用已知 provider 默认值；显式配置优先', () => {
  const dir = dirWith({
    provider: {
      deepseek: { options: { apiKey: 'K' }, models: { 'deepseek-v4-flash': {} } },
      corp: { options: { baseURL: 'https://gw/v1', apiKey: 'K' }, models: {} },
    },
  });
  const { providers } = loadOpencodeProviders({ dir });
  const ds = providers.find((p) => p.id === 'deepseek');
  assert.equal(ds.baseURL, 'https://api.deepseek.com/v1');
  const corp = providers.find((p) => p.id === 'corp');
  assert.equal(corp.baseURL, 'https://gw/v1');
});

test('resolveApiKey 支持 {env:}', () => {
  assert.equal(resolveApiKey('{env:FOO}', { FOO: 'bar' }), 'bar');
  assert.equal(resolveApiKey('plain', {}), 'plain');
});

test('listProviders 不泄露 key，只给 hasKey', () => {
  const dir = dirWith({ provider: { corp: { options: { baseURL: 'https://gw/v1', apiKey: 'SECRET' } } } });
  const { providers } = listProviders({ dir });
  assert.equal(providers[0].hasKey, true);
  assert.equal(providers[0].apiKey, undefined);
});

test('getProvider 解析出 key', () => {
  const dir = dirWith({ provider: { corp: { options: { baseURL: 'https://gw/v1', apiKey: 'S' } } } });
  const p = getProvider('corp', { dir });
  assert.equal(p.apiKey, 'S');
});

test('jsonc 去注释 + 缺文件降级', () => {
  const dir = dirWith('{ // c\n "provider": { "a": { "options": { "baseURL": "https://x/v1" } } } }', 'opencode.jsonc');
  const { providers } = loadOpencodeProviders({ dir });
  assert.equal(providers[0].id, 'a');
  const empty = fs.mkdtempSync(path.join(os.tmpdir(), 'dfoc-'));
  assert.deepEqual(loadOpencodeProviders({ dir: empty }), { providers: [], defaultProvider: null, model: '' });
});

test('loadOpencodeProviders 返回原始 model（供默认模型）', () => {
  const dir = dirWith({ model: 'corp/gpt-4o', provider: { corp: { options: { baseURL: 'https://gw/v1', apiKey: 'K' } } } });
  const r = loadOpencodeProviders({ dir });
  assert.equal(r.model, 'corp/gpt-4o');
  assert.equal(r.defaultProvider, 'corp');
});

test('buildOpencodeConfig 生成 opencode.json 结构', () => {
  const c = buildOpencodeConfig({ host: '192.168.1.5', port: 22222, providerId: 'corp', baseURL: 'https://gw/v1', token: 'JWT', models: ['gpt-4o'] });
  const p = c.provider['devflow-corp'];
  assert.equal(p.api, 'http://192.168.1.5:22222/api/llm/corp/v1');
  assert.equal(p.npm, undefined);
  assert.equal(p.name, 'void-ai');
  assert.equal(p.options.baseURL, 'http://192.168.1.5:22222/api/llm/corp/v1');
  assert.equal(p.options.apiKey, 'JWT');
  assert.deepEqual(p.models, { 'gpt-4o': {} });
});

test('buildOpencodeConfigMulti detailLog 写入 logLevel DEBUG', () => {
  const on = buildOpencodeConfigMulti({
    host: 'h', port: 1, token: 'JWT',
    providers: [{ id: 'deepseek', baseURL: 'https://api.deepseek.com/v1', models: ['deepseek-chat'] }],
    detailLog: true,
  });
  assert.equal(on.logLevel, 'DEBUG');
  const off = buildOpencodeConfigMulti({
    host: 'h', port: 1, token: 'JWT',
    providers: [{ id: 'deepseek', baseURL: 'https://api.deepseek.com/v1', models: ['deepseek-chat'] }],
  });
  assert.equal(off.logLevel, undefined);
});

test('resolveApiKeys 解析 {env:} 并去空去重', () => {
  assert.deepEqual(resolveApiKeys(['{env:K1}', 'k2', '', 'k2', 42], { K1: 'x' }), ['x', 'k2']);
  assert.deepEqual(resolveApiKeys([], {}), []);
});

test('getProvider 解析 apiKeys 数组，apiKey 为首个', () => {
  const dir = dirWith({ provider: { corp: { options: { baseURL: 'https://gw/v1', apiKeys: ['A', 'B', 'A'] } } } });
  const p = getProvider('corp', { dir });
  assert.deepEqual(p.apiKeys, ['A', 'B']);
  assert.equal(p.apiKey, 'A');
});

test('无 apiKeys 时回退单个 apiKey', () => {
  const dir = dirWith({ provider: { corp: { options: { baseURL: 'https://gw/v1', apiKey: 'S' } } } });
  const p = getProvider('corp', { dir });
  assert.deepEqual(p.apiKeys, ['S']);
  assert.equal(p.apiKey, 'S');
});

test('apiKeys 全空时 hasKey=false、apiKeys 为空', () => {
  const dir = dirWith({ provider: { corp: { options: { baseURL: 'https://gw/v1', apiKeys: ['', '{env:MISSING}'] } } } });
  assert.equal(listProviders({ dir }).providers[0].hasKey, false);
  assert.deepEqual(getProvider('corp', { dir }).apiKeys, []);
});

test('buildOpencodeConfigMulti 生成多个 provider 条目', () => {
  const c = buildOpencodeConfigMulti({
    host: '192.168.1.5', port: 22222, token: 'JWT',
    providers: [
      { id: 'deepseek', baseURL: 'https://api.deepseek.com/v1', models: ['deepseek-chat'] },
      { id: 'glm', baseURL: 'https://open.bigmodel.cn/api/paas/v4', models: ['glm-4', 'glm-4-flash'] },
    ],
  });
  assert.equal(c.provider['devflow-deepseek'].options.apiKey, 'JWT');
  assert.equal(c.provider['devflow-deepseek'].options.baseURL, 'http://192.168.1.5:22222/api/llm/deepseek/v1');
  assert.deepEqual(Object.keys(c.provider['devflow-glm'].models), ['glm-4', 'glm-4-flash']);
  assert.deepEqual(Object.keys(c.provider).sort(), ['devflow-deepseek', 'devflow-glm']);
});

test('buildOpencodeConfigMulti 同一 provider 去重合并，不生成 devflow-devflow-*', () => {
  const c = buildOpencodeConfigMulti({
    host: '192.168.1.5', port: 22222, token: 'JWT',
    providers: [
      { id: 'deepseek', baseURL: 'https://api.deepseek.com/v1', models: ['a'] },
      { id: 'deepseek', baseURL: 'https://api.deepseek.com/v1', models: ['b'] },
      { id: 'devflow-deepseek', baseURL: 'http://relay/api/llm/deepseek/v1', models: ['c'] },
    ],
  });
  assert.deepEqual(Object.keys(c.provider), ['devflow-deepseek']);
  assert.deepEqual(Object.keys(c.provider['devflow-deepseek'].models), ['a', 'b', 'c']);
  assert.equal(c.provider['devflow-deepseek'].options.baseURL, 'http://192.168.1.5:22222/api/llm/deepseek/v1');
});

test('buildOpencodeConfig：图片/视觉模型补全 attachment 与 modalities', () => {
  const c = buildOpencodeConfig({
    host: 'h', port: 1, providerId: 'qwen', baseURL: 'https://x/v1', token: 'JWT',
    models: ['qwen-vl-max', 'qwen3-max', 'gpt-4o-image'],
  });
  const m = c.provider['devflow-qwen'].models;
  assert.equal(m['qwen-vl-max'].attachment, true);
  assert.deepEqual(m['qwen-vl-max'].modalities, { input: ['text', 'image'], output: ['text'] });
  assert.deepEqual(m['qwen3-max'], {});
  assert.equal(m['gpt-4o-image'].attachment, true);
  assert.deepEqual(m['gpt-4o-image'].modalities.input, ['text', 'image']);
});

test('buildOpencodeConfigMulti：models 参考当前 opencode.json 配置并写入默认 model', () => {
  const c = buildOpencodeConfigMulti({
    host: '192.168.1.5', port: 22222, token: 'JWT',
    providers: [
      { id: 'corp', baseURL: 'https://gw/v1', models: ['a', 'b'] },
      { id: 'glm', baseURL: 'https://glm/v1', models: ['g1'] },
    ],
    sourceConfig: {
      model: 'corp/b',
      provider: {
        corp: { models: { a: { name: 'A', attachment: true }, b: { name: 'B' } } },
        glm: { models: { g1: { name: 'G1' } } },
      },
    },
  });
  assert.equal(c.model, 'devflow-corp/b');
  assert.deepEqual(c.provider['devflow-corp'].models.a, { name: 'A', attachment: true, modalities: { input: ['text', 'image'], output: ['text'] } });
  assert.deepEqual(c.provider['devflow-corp'].models.b, { name: 'B' });
  assert.deepEqual(c.provider['devflow-glm'].models.g1, { name: 'G1' });
  const filtered = buildOpencodeConfigMulti({
    host: '192.168.1.5', port: 22222, token: 'JWT',
    providers: [{ id: 'corp', baseURL: 'https://gw/v1', models: ['a'] }],
    sourceConfig: { model: 'corp/b', provider: { corp: { models: { a: { name: 'A' } } } } },
  });
  assert.equal(filtered.model, 'devflow-corp/a');
});

test('buildOpencodeConfigMulti：默认模型优先选 flash 而不是 pro', () => {
  const c = buildOpencodeConfigMulti({
    host: '192.168.1.5', port: 22222, token: 'JWT',
    providers: [{ id: 'deepseek', baseURL: 'https://api.deepseek.com/v1', models: ['deepseek-v4-pro', 'deepseek-flash'] }],
  });
  assert.equal(c.model, 'devflow-deepseek/deepseek-flash');
  const fromPro = buildOpencodeConfigMulti({
    host: '192.168.1.5', port: 22222, token: 'JWT',
    providers: [{ id: 'deepseek', baseURL: 'https://api.deepseek.com/v1', models: ['deepseek-v4-pro', 'deepseek-flash'] }],
    sourceConfig: { model: 'deepseek/deepseek-v4-pro' },
  });
  assert.equal(fromPro.model, 'devflow-deepseek/deepseek-flash');
});

test('resolveRelayModel：image → 默认 provider（model 空）', () => {
  const opts = {
    loadProviders: () => ({ defaultProvider: 'a', providers: [{ id: 'a' }, { id: 'b' }] }),
    resolveProvider: (id) => ({ id, baseURL: 'https://' + id, apiKey: 'k', models: ['va', 'v1'] }),
  };
  assert.deepEqual(resolveRelayModel('image', opts), { provider: { id: 'a', baseURL: 'https://a', apiKey: 'k', models: ['va', 'v1'] }, model: '' });
});

test('resolveRelayModel：pid/model 用对应 provider + 裸名；裸名命中 provider；无命中回退默认', () => {
  const opts = {
    loadProviders: () => ({ defaultProvider: 'a', providers: [{ id: 'a' }, { id: 'b' }] }),
    resolveProvider: (id) => (id === 'b' ? { id: 'b', baseURL: 'https://b', apiKey: 'k', models: ['glm-4v-plus'] } : { id: 'a', baseURL: 'https://a', apiKey: 'k', models: ['x'] }),
  };
  assert.equal(resolveRelayModel('b/glm-4v-plus', opts).provider.id, 'b');
  assert.equal(resolveRelayModel('b/glm-4v-plus', opts).model, 'glm-4v-plus');
  assert.equal(resolveRelayModel('glm-4v-plus', opts).provider.id, 'b');
  assert.equal(resolveRelayModel('unknown-model', opts).provider.id, 'a');
  assert.equal(resolveRelayModel('unknown-model', opts).model, 'unknown-model');
});

test('resolveRelayModel：无 provider 返回 null', () => {
  const opts = { loadProviders: () => ({ defaultProvider: null, providers: [] }), resolveProvider: () => null };
  assert.equal(resolveRelayModel('x', opts), null);
  assert.equal(resolveRelayModel('image', opts), null);
});

test('JS 代理供应商与普通 LLM 中转供应商可同时返回', () => {
  const dir = dirWith({
    model: 'deepseek/x',
    provider: {
      deepseek: { options: { apiKey: 'K' }, models: { x: {} } },
      myjs: { options: { jsProxy: true }, models: { y: {} } },
    },
  });
  const r = loadOpencodeProviders({ dir });
  assert.deepEqual(r.providers.map((p) => p.id), ['deepseek', 'myjs']);
  assert.equal(r.defaultProvider, 'deepseek');
  assert.ok(getProvider('deepseek', { dir }));
  assert.equal(getProvider('myjs', { dir }).jsProxy, true);
});
