import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);
const plugin = require('../../demo_plugins/msg/dingtalk.js');
const { MessageChannel } = require('../../demo_plugins/msg/interface.js');
const dingtalkConfig = plugin;

test('demo_plugins/dingtalk：send 优先用 sessionWebhook 回发消息', async () => {
  const calls = [];
  const orig = globalThis.fetch;
  globalThis.fetch = async (url, init) => {
    calls.push({ url, init });
    return { ok: true, status: 200, json: async () => ({ errcode: 0 }) };
  };
  try {
    await plugin.send({
      conversationId: 'c1', userId: 'u1', text: '你好',
      extra: { sessionWebhook: 'https://example.invalid/webhook', sessionWebhookExpiredTime: Date.now() + 3600000, conversationType: '2' },
    });
    assert.equal(calls.length, 1);
    assert.equal(calls[0].url, 'https://example.invalid/webhook');
    const body = JSON.parse(calls[0].init.body);
    assert.equal(body.msgtype, 'markdown');
    assert.equal(body.markdown.text, '你好');
    assert.deepEqual(body.at, { atUserIds: ['u1'], isAtAll: false });
  } finally { globalThis.fetch = orig; }
});

test('demo_plugins/msg：dingtalk 实现 MessageChannel 接口', () => {
  assert.ok(plugin instanceof MessageChannel);
  assert.equal(plugin.name, 'dingtalk');
  assert.equal(plugin.implemented, true);
  assert.equal(typeof plugin.start, 'function');
  assert.equal(typeof plugin.stop, 'function');
  assert.equal(typeof plugin.send, 'function');
});

test('demo_plugins/msg/dingtalk：环境变量 > 界面配置 > ini，且按启用开关决定 enabled', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'dingtalk-cfg-'));
  const ini = path.join(dir, 'gitee-release.ini');
  fs.writeFileSync(ini, '[gitee]\ntoken=x\n\n[dingtalk]\napp_key=file-key\napp_secret=file-sec\nenabled=1\n', 'utf8');
  const saved = {
    key: process.env.DEVFLOW_DINGTALK_APP_KEY,
    secret: process.env.DEVFLOW_DINGTALK_APP_SECRET,
    file: process.env.DEVFLOW_DINGTALK_CONFIG_FILE,
  };
  const restore = (name, value) => {
    if (value === undefined) delete process.env[name];
    else process.env[name] = value;
  };
  try {
    delete process.env.DEVFLOW_DINGTALK_APP_KEY;
    delete process.env.DEVFLOW_DINGTALK_APP_SECRET;
    delete process.env.DEVFLOW_DINGTALK_CONFIG_FILE;

    const fromFile = dingtalkConfig.resolveConfig({ envFile: ini });
    assert.equal(fromFile.config.appKey, 'file-key');
    assert.equal(fromFile.meta.source, 'file');
    assert.equal(fromFile.enabled, true);

    const fromStored = dingtalkConfig.resolveConfig({
      storedConfig: { appKey: 'cfg-key', appSecret: 'cfg-sec' }, envFile: ini,
    });
    assert.equal(fromStored.config.appKey, 'cfg-key');
    assert.equal(fromStored.meta.source, 'config');
    assert.equal(fromStored.enabled, true);

    const disabledByUser = dingtalkConfig.resolveConfig({
      storedConfig: { appKey: 'cfg-key', appSecret: 'cfg-sec' }, storedEnabled: false, enabledByUser: true,
    });
    assert.equal(disabledByUser.enabled, false);

    process.env.DEVFLOW_DINGTALK_APP_KEY = 'env-key';
    process.env.DEVFLOW_DINGTALK_APP_SECRET = 'env-sec';
    const fromEnv = dingtalkConfig.resolveConfig({
      storedConfig: { appKey: 'cfg-key', appSecret: 'cfg-sec' }, envFile: ini,
    });
    assert.equal(fromEnv.config.appKey, 'env-key');
    assert.equal(fromEnv.meta.source, 'env');
    assert.equal(fromEnv.meta.envOverride, true);
  } finally {
    restore('DEVFLOW_DINGTALK_APP_KEY', saved.key);
    restore('DEVFLOW_DINGTALK_APP_SECRET', saved.secret);
    restore('DEVFLOW_DINGTALK_CONFIG_FILE', saved.file);
  }
});

test('demo_plugins/msg/dingtalk：后台定时器未配置不连接，配置后自动连接、失效断开', async () => {
  const Module = require('node:module');
  const origLoad = Module._load;
  const connects = [];
  const disconnects = [];
  Module._load = function patched(request, parent, isMain) {
    if (request === 'dingtalk-stream') {
      return {
        TOPIC_ROBOT: '/robot',
        DWClient: class {
          constructor(opts) { this.opts = opts; this.connected = false; }
          registerCallbackListener() { /* noop */ }
          async connect() { connects.push(this.opts.clientId); this.connected = true; }
          disconnect() { disconnects.push(this.opts.clientId); this.connected = false; }
          socketCallBackResponse() { /* noop */ }
        },
      };
    }
    return origLoad.call(this, request, parent, isMain);
  };
  const states = [];
  try {
    let current = { enabled: false, config: {} };
    plugin.startWatch({
      getConfig: () => current,
      onState: (s) => states.push(s),
      logger: { info() {}, warn() {} },
      watchIntervalMs: 25,
    });
    await new Promise((r) => setTimeout(r, 45));
    assert.equal(connects.length, 0, '未配置时不应建立连接');
    assert.ok(states.some((s) => s.running === false));

    const mark = states.length;
    current = { enabled: true, config: { appKey: 'k1', appSecret: 's1' } };
    await new Promise((r) => setTimeout(r, 70));
    assert.equal(connects.length, 1, '配置好后定时器应自动建立连接');
    assert.ok(states.slice(mark).some((s) => s.running === true));

    current = { enabled: false, config: {} };
    await new Promise((r) => setTimeout(r, 70));
    assert.ok(disconnects.length >= 1, '配置失效后应断开连接');
    assert.equal(states.at(-1).running, false);
  } finally {
    plugin.stopWatch();
    Module._load = origLoad;
  }
});

test('demo_plugins/dingtalk：群聊无 sessionWebhook 时走 groupMessages/send 主动发送', async () => {
  const calls = [];
  const orig = globalThis.fetch;
  globalThis.fetch = async (url, init) => {
    calls.push({ url, init });
    if (String(url).includes('/oauth2/accessToken')) {
      return { ok: true, status: 200, json: async () => ({ accessToken: 'tok', expireIn: 7200 }) };
    }
    return { ok: true, status: 200, json: async () => ({}) };
  };
  try {
    await plugin.send({
      conversationId: 'open-conv-1', userId: 'u1', text: '群消息',
      extra: { conversationType: '2', robotCode: 'robot-code' },
    });
    assert.equal(calls.length, 2);
    assert.ok(String(calls[0].url).includes('/oauth2/accessToken'));
    assert.equal(calls[1].url, 'https://api.dingtalk.com/v1.0/robot/groupMessages/send');
    const body = JSON.parse(calls[1].init.body);
    assert.equal(body.robotCode, 'robot-code');
    assert.equal(body.openConversationId, 'open-conv-1');
    assert.equal(body.msgKey, 'sampleMarkdown');
    const msgParam = JSON.parse(body.msgParam);
    assert.equal(msgParam.text, '群消息');
  } finally { globalThis.fetch = orig; }
});
