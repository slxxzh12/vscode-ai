import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);
const plugin = require('../../demo_plugins/msg/welink.js');
const { MessageChannel } = require('../../demo_plugins/msg/interface.js');

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

async function waitFor(fn, timeoutMs = 1500) {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    if (fn()) return true;
    await sleep(10);
  }
  return false;
}

test('demo_plugins/msg：welink 实现 MessageChannel 接口与配置字段', () => {
  assert.ok(plugin instanceof MessageChannel);
  assert.equal(plugin.name, 'welink');
  assert.equal(plugin.implemented, true);
  assert.equal(plugin.id, 'welink');
  assert.equal(typeof plugin.start, 'function');
  assert.equal(typeof plugin.stop, 'function');
  assert.equal(typeof plugin.send, 'function');
  const keys = (plugin.meta.fields || []).map((f) => f.key);
  assert.deepEqual(keys, ['getUrl', 'sendUrl', 'token', 'pollIntervalMs']);
  assert.equal(plugin.meta.fields.find((f) => f.key === 'token').secret, true);
});

test('demo_plugins/msg/welink：环境变量 > 界面配置 > ini，扫描频率钳制', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'welink-cfg-'));
  const ini = path.join(dir, 'gitee-release.ini');
  fs.writeFileSync(ini, '[welink]\nget_url=http://file.invalid/get\nsend_url=http://file.invalid/send\ntoken=file-tok\npoll_interval_ms=8000\nenabled=1\n', 'utf8');
  const saved = {
    get: process.env.DEVFLOW_WELINK_GET_URL,
    send: process.env.DEVFLOW_WELINK_SEND_URL,
    token: process.env.DEVFLOW_WELINK_TOKEN,
    poll: process.env.DEVFLOW_WELINK_POLL_MS,
    file: process.env.DEVFLOW_WELINK_CONFIG_FILE,
  };
  const restore = (name, value) => {
    if (value === undefined) delete process.env[name];
    else process.env[name] = value;
  };
  try {
    delete process.env.DEVFLOW_WELINK_GET_URL;
    delete process.env.DEVFLOW_WELINK_SEND_URL;
    delete process.env.DEVFLOW_WELINK_TOKEN;
    delete process.env.DEVFLOW_WELINK_POLL_MS;
    delete process.env.DEVFLOW_WELINK_CONFIG_FILE;

    const fromFile = plugin.resolveConfig({ envFile: ini });
    assert.equal(fromFile.config.getUrl, 'http://file.invalid/get');
    assert.equal(fromFile.config.sendUrl, 'http://file.invalid/send');
    assert.equal(fromFile.config.token, 'file-tok');
    assert.equal(fromFile.config.pollIntervalMs, 8000);
    assert.equal(fromFile.meta.source, 'file');
    assert.equal(fromFile.enabled, true);

    const fromStored = plugin.resolveConfig({
      storedConfig: { getUrl: 'http://cfg.invalid/get', sendUrl: 'http://cfg.invalid/send', pollIntervalMs: '50' },
      envFile: ini,
    });
    assert.equal(fromStored.config.getUrl, 'http://cfg.invalid/get');
    assert.equal(fromStored.config.token, 'file-tok');
    assert.equal(fromStored.config.pollIntervalMs, 100, '过小扫描频率应钳制到下限');
    assert.equal(fromStored.meta.source, 'config');
    assert.equal(fromStored.enabled, true);

    const badPoll = plugin.resolveConfig({
      storedConfig: { getUrl: 'http://cfg.invalid/get', sendUrl: 'http://cfg.invalid/send', pollIntervalMs: 'abc' },
      envFile: ini,
    });
    assert.equal(badPoll.config.pollIntervalMs, 5000, '非法扫描频率回落到默认值');

    const disabledByUser = plugin.resolveConfig({
      storedConfig: { getUrl: 'http://cfg.invalid/get', sendUrl: 'http://cfg.invalid/send' },
      storedEnabled: false,
      enabledByUser: true,
      envFile: ini,
    });
    assert.equal(disabledByUser.enabled, false);

    process.env.DEVFLOW_WELINK_GET_URL = 'http://env.invalid/get';
    process.env.DEVFLOW_WELINK_SEND_URL = 'http://env.invalid/send';
    process.env.DEVFLOW_WELINK_TOKEN = 'env-tok';
    process.env.DEVFLOW_WELINK_POLL_MS = '1500';
    const fromEnv = plugin.resolveConfig({
      storedConfig: { getUrl: 'http://cfg.invalid/get', sendUrl: 'http://cfg.invalid/send' },
      envFile: ini,
    });
    assert.equal(fromEnv.config.getUrl, 'http://env.invalid/get');
    assert.equal(fromEnv.config.sendUrl, 'http://env.invalid/send');
    assert.equal(fromEnv.config.token, 'env-tok');
    assert.equal(fromEnv.config.pollIntervalMs, 1500);
    assert.equal(fromEnv.meta.source, 'env');
    assert.equal(fromEnv.meta.envOverride, true);
  } finally {
    restore('DEVFLOW_WELINK_GET_URL', saved.get);
    restore('DEVFLOW_WELINK_SEND_URL', saved.send);
    restore('DEVFLOW_WELINK_TOKEN', saved.token);
    restore('DEVFLOW_WELINK_POLL_MS', saved.poll);
    restore('DEVFLOW_WELINK_CONFIG_FILE', saved.file);
  }
});

test('demo_plugins/msg/welink：按扫描频率轮询获取消息、推进时间戳并 POST 发送', async () => {
  const calls = [];
  let round = 0;
  const origFetch = globalThis.fetch;
  globalThis.fetch = async (url, init = {}) => {
    calls.push({ url: String(url), init });
    if (init.method === 'POST') return { ok: true, status: 200, json: async () => ({}) };
    round++;
    if (round === 1) {
      return {
        ok: true,
        status: 200,
        json: async () => ({
          messages: [
            { requestId: 'r1', timestamp: 1000, userId: 'u1', responseBody: '你好' },
            { requestId: 'r2', timestamp: 2000, userId: 'u2', chatid: 'g1', responseBody: '群里好', extra: { chatName: '研发群' } },
            { requestId: 'r3', timestamp: 3000, userId: 'u3', responseBody: '' },
          ],
        }),
      };
    }
    return { ok: true, status: 200, json: async () => ({ messages: [] }) };
  };
  const got = [];
  const logs = [];
  plugin.since = 0;
  try {
    await plugin.start({
      config: {
        getUrl: 'http://127.0.0.1:18080/messages',
        sendUrl: 'http://127.0.0.1:18080/send',
        token: 'tok-1',
        pollIntervalMs: 100,
      },
      onMessage: (m) => got.push(m),
      logger: { info: (m) => logs.push(['info', m]), warn: (m) => logs.push(['warn', m]) },
    });
    assert.ok(await waitFor(() => got.length === 2), '应轮询到两条有效消息');
    assert.ok(await waitFor(() => calls.filter((c) => c.init.method === 'GET').length >= 2), '应按频率继续轮询');
    assert.equal(got[0].userId, 'u1');
    assert.equal(got[0].conversationId, 'u1');
    assert.equal(got[0].text, '你好');
    assert.equal(got[0].extra.requestId, 'r1');
    assert.equal(got[0].extra.msgId, 'r1');
    assert.equal(got[0].extra.timestamp, 1000);
    assert.equal(got[1].userId, 'u2');
    assert.equal(got[1].conversationId, 'g1');
    assert.equal(got[1].text, '群里好');
    assert.equal(got[1].extra.requestId, 'r2');
    assert.equal(got[1].extra.timestamp, 2000);
    assert.equal(got[1].extra.chatName, '研发群');

    const firstGet = calls.find((c) => c.init.method === 'GET');
    assert.equal(firstGet.url, 'http://127.0.0.1:18080/messages');
    assert.equal(firstGet.init.headers.Authorization, 'Bearer tok-1');
    const secondGet = calls.filter((c) => c.init.method === 'GET')[1];
    assert.ok(secondGet.url.includes('since=2000'), '后续轮询应带上最后消息时间戳');

    await plugin.send({ conversationId: 'u1', userId: 'u1', text: '回复', extra: { requestId: 'r1', msgId: 'r1' } });
    const post = calls.find((c) => c.init.method === 'POST');
    assert.ok(post);
    assert.equal(post.url, 'http://127.0.0.1:18080/send');
    assert.equal(post.init.headers.Authorization, 'Bearer tok-1');
    assert.equal(post.init.headers['Content-Type'], 'application/json');
    const body = JSON.parse(post.init.body);
    assert.equal(body.requestId, 'r1');
    assert.equal(body.responseBody, '回复');
    assert.equal(body.conversationId, 'u1');
    assert.equal(body.userId, 'u1');
    assert.equal(body.text, '回复');
    assert.equal(body.extra.requestId, 'r1');

    await plugin.send({ conversationId: 'u1', userId: 'u1', text: '   ' });
    assert.equal(plugin.running, true);

    await plugin.stop();
    assert.equal(plugin.running, false);
    const countAfterStop = calls.length;
    await sleep(180);
    assert.equal(calls.length, countAfterStop, 'stop 后不应继续轮询');
  } finally {
    await plugin.stop();
    plugin.since = 0;
    globalThis.fetch = origFetch;
  }
});

test('demo_plugins/msg/welink：接口测试校验 GET/POST 并返回逐项结果', async () => {
  const origFetch = globalThis.fetch;
  const calls = [];
  globalThis.fetch = async (url, init = {}) => {
    calls.push({ url: String(url), init });
    if (init.method === 'POST') return { ok: true, status: 200, json: async () => ({}) };
    return {
      ok: true,
      status: 200,
      json: async () => ({
        messages: [
          { requestId: 'r1', timestamp: 1000, userId: 'u1', conversationId: 'c1', responseBody: 'hi' },
          { requestId: 'r2', timestamp: 2000, userId: 'u2', responseBody: 'ok' },
        ],
      }),
    };
  };
  try {
    const missing = await plugin.testInterface({});
    assert.equal(missing.ok, false);
    assert.equal(missing.code, 'missing_config');
    assert.ok(missing.checks.every((c) => c.error === 'missing_url'));

    const ok = await plugin.testInterface({ getUrl: 'http://127.0.0.1:18082/messages', sendUrl: 'http://127.0.0.1:18082/send', token: 't1' });
    assert.equal(ok.ok, true);
    assert.equal(ok.code, '');
    const getCheck = ok.checks.find((c) => c.name === 'get');
    const sendCheck = ok.checks.find((c) => c.name === 'send');
    assert.equal(getCheck.ok, true);
    assert.equal(getCheck.status, 200);
    assert.equal(getCheck.count, 2);
    assert.equal(getCheck.invalid, 0);
    assert.equal(sendCheck.ok, true);
    assert.equal(sendCheck.status, 200);
    const getCall = calls.find((c) => c.init.method === 'GET');
    assert.equal(getCall.init.headers.Authorization, 'Bearer t1');
    const postCall = calls.find((c) => c.init.method === 'POST');
    assert.equal(postCall.init.headers.Authorization, 'Bearer t1');
    const body = JSON.parse(postCall.init.body);
    assert.equal(body.requestId, '');
    assert.equal(body.responseBody, 'DevFlow interface test');
    assert.equal(body.conversationId, 'df-interface-test');
    assert.equal(body.extra.test, true);
  } finally { globalThis.fetch = origFetch; }
});

test('demo_plugins/msg/welink：接口测试识别非法结构、非法消息与 HTTP 错误', async () => {
  const origFetch = globalThis.fetch;
  try {
    globalThis.fetch = async (url, init = {}) => {
      if (init.method === 'POST') return { ok: false, status: 500, json: async () => ({}) };
      return { ok: true, status: 200, json: async () => ({ foo: 1 }) };
    };
    const badShape = await plugin.testInterface({ getUrl: 'http://x.invalid/get', sendUrl: 'http://x.invalid/send' });
    assert.equal(badShape.ok, false);
    assert.equal(badShape.checks.find((c) => c.name === 'get').error, 'invalid_shape');
    assert.equal(badShape.checks.find((c) => c.name === 'send').error, 'http_500');

    globalThis.fetch = async (url, init = {}) => {
      if (init.method === 'POST') return { ok: true, status: 204, json: async () => ({}) };
      return { ok: true, status: 200, json: async () => ({ messages: [{ requestId: 'r1', timestamp: 1000, userId: 'u1', responseBody: '' }] }) };
    };
    const badMsgs = await plugin.testInterface({ getUrl: 'http://x.invalid/get', sendUrl: 'http://x.invalid/send' });
    assert.equal(badMsgs.ok, false);
    const getCheck = badMsgs.checks.find((c) => c.name === 'get');
    assert.equal(getCheck.error, 'invalid_messages');
    assert.equal(getCheck.invalid, 1);

    globalThis.fetch = async () => ({ ok: false, status: 502, json: async () => ({}) });
    const httpErr = await plugin.testInterface({ getUrl: 'http://x.invalid/get', sendUrl: 'http://x.invalid/send' });
    assert.equal(httpErr.checks.find((c) => c.name === 'get').error, 'http_502');
  } finally { globalThis.fetch = origFetch; }
});

test('demo_plugins/msg/welink：发送失败抛出错误，轮询失败记录告警后重试', async () => {
  const origFetch = globalThis.fetch;
  let getCount = 0;
  let shouldFail = true;
  globalThis.fetch = async (url, init = {}) => {
    if (init.method === 'POST') return { ok: false, status: 500, json: async () => ({}) };
    getCount++;
    if (shouldFail) throw new Error('connect refused');
    return { ok: true, status: 200, json: async () => ({ messages: [] }) };
  };
  const logs = [];
  plugin.since = 0;
  try {
    await plugin.start({
      config: { getUrl: 'http://127.0.0.1:18081/messages', sendUrl: 'http://127.0.0.1:18081/send', pollIntervalMs: 100 },
      onMessage: () => {},
      logger: { info: (m) => logs.push(m), warn: (m) => logs.push(m) },
    });
    assert.ok(await waitFor(() => logs.some((m) => String(m).includes('welink poll failed'))));
    shouldFail = false;
    assert.ok(await waitFor(() => getCount >= 2 && logs.some((m) => String(m).includes('welink poll recovered'))));
    await assert.rejects(() => plugin.send({ conversationId: 'c1', userId: 'u1', text: 'x' }), /welink send failed/);
  } finally {
    await plugin.stop();
    plugin.since = 0;
    globalThis.fetch = origFetch;
  }
});
