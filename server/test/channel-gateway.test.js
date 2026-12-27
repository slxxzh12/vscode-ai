import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { createInbox } from '../channels/gateway/queue.js';
import { createChannelGateway } from '../channels/gateway/client.js';
import { createChannels } from '../channels/core.js';

const DAEMON = fileURLToPath(new URL('../channels/gateway/daemon.js', import.meta.url));
const tmp = (prefix = 'chgw-') => fs.mkdtempSync(path.join(os.tmpdir(), prefix));
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

async function waitFor(fn, timeoutMs = 8000, stepMs = 80) {
  const end = Date.now() + timeoutMs;
  while (Date.now() < end) {
    const v = await fn();
    if (v) return v;
    await sleep(stepMs);
  }
  return null;
}

test('gateway inbox：消息落盘、ack 删除、长轮询等待新消息', async () => {
  const dir = tmp();
  const q = createInbox(dir);
  const it = q.append('weixin', { userId: 'u1', conversationId: 'c1', text: 'hi', extra: { msgId: 'm1' } });
  assert.ok(it && it.qid);
  assert.equal(q.list('weixin').length, 1);

  // 重新打开（模拟守护进程重启）仍能读到未 ack 的消息
  const q2 = createInbox(dir);
  assert.equal(q2.list('weixin').length, 1);
  assert.equal(q2.list('weixin')[0].msg.text, 'hi');

  const waiting = q2.wait('weixin2', 2000);
  q2.append('weixin2', { userId: 'u2', conversationId: 'c2', text: 'later' });
  const got = await waiting;
  assert.equal(got.length, 1);
  assert.equal(got[0].msg.text, 'later');

  assert.equal(q2.ack('weixin', [it.qid]), 1);
  assert.equal(q2.list('weixin').length, 0);
  assert.equal(createInbox(dir).list('weixin').length, 0);
});

test('gateway client startConsumer：跳过停机积压旧消息（只 ack 不投递）', async () => {
  const dir = tmp('chgw-skip-');
  const gwDir = path.join(dir, 'gateway');
  fs.mkdirSync(gwDir, { recursive: true });
  fs.writeFileSync(path.join(gwDir, 'gateway.json'), JSON.stringify({ pid: 1, port: 45678, token: 'tk', startedAt: Date.now(), dir, root: dir }), 'utf8');
  const oldTs = Date.now() - 60000;
  const futureTs = Date.now() + 60000;
  const delivered = [];
  const acked = [];
  let inboxCalls = 0;
  const jsonRes = (payload) => ({ ok: true, status: 200, json: async () => payload, text: async () => JSON.stringify(payload) });
  const fetchFn = (url, opts = {}) => {
    const u = new URL(url);
    if (u.pathname === '/health') return Promise.resolve(jsonRes({ ok: true }));
    if (u.pathname === '/inbox') {
      inboxCalls++;
      if (inboxCalls === 1) {
        return Promise.resolve(jsonRes({
          ok: true,
          channel: 'fake',
          messages: [
            { qid: 'q-old', ts: oldTs, msg: { userId: 'u1', conversationId: 'c1', text: 'old' } },
            { qid: 'q-new', ts: futureTs, msg: { userId: 'u2', conversationId: 'c2', text: 'new' } },
          ],
        }));
      }
      return new Promise(() => {});
    }
    if (u.pathname === '/ack') {
      const body = JSON.parse(String(opts.body || '{}'));
      acked.push(...(body.ids || []));
      return Promise.resolve(jsonRes({ ok: true, removed: acked.length }));
    }
    return Promise.reject(new Error(`unexpected ${u.pathname}`));
  };
  const gw = createChannelGateway({ dir, root: dir, fetchFn });
  const consumer = gw.startConsumer('fake', (msg) => delivered.push(msg));
  try {
    await waitFor(() => delivered.length >= 1 && acked.length >= 2, 3000, 20);
    assert.equal(delivered.length, 1);
    assert.equal(delivered[0].text, 'new');
    assert.deepEqual(acked.slice().sort(), ['q-new', 'q-old']);
  } finally {
    consumer.stop();
  }
});

test('gateway daemon：独立进程收消息入队、server 拉取 ack、经网关发送回复', async () => {
  const root = tmp('chgw-root-');
  const dir = tmp('chgw-data-');
  const pluginDir = path.join(root, 'demo_plugins', 'msg');
  fs.mkdirSync(pluginDir, { recursive: true });
  fs.writeFileSync(path.join(pluginDir, 'fake.js'), `
const fs = require('node:fs');
const path = require('node:path');
module.exports = {
  id: 'fake', name: 'fake',
  meta: {},
  implemented: true,
  resolveConfig: ({ storedConfig, storedEnabled, enabledByUser }) => ({
    config: storedConfig || {},
    enabled: enabledByUser ? !!storedEnabled : !!storedEnabled,
    meta: {},
  }),
  startWatch(ctx) {
    this.ctx = ctx;
    setTimeout(() => {
      ctx.onState({ running: true, error: null });
      ctx.onMessage({ userId: 'u1', conversationId: 'c1', text: 'hello', extra: { msgId: 'm1' } });
    }, 50);
  },
  stopWatch() { this.ctx = null; },
  send: async (msg) => {
    fs.appendFileSync(path.join(__dirname, 'sent.jsonl'), JSON.stringify(msg) + '\\n', 'utf8');
  },
  start() {},
  stop() {},
};
`, 'utf8');
  fs.writeFileSync(path.join(dir, 'config.json'), JSON.stringify({
    accessMode: 'all',
    channels: {
      fake: { enabled: true, enabledByUser: true, pluginPath: 'demo_plugins/msg/fake.js', config: {} },
    },
  }), 'utf8');

  const spawnFn = (_bin, _args, opts = {}) => spawn(process.execPath, [DAEMON, '--dir', dir, '--root', root], {
    cwd: opts.cwd || root,
    stdio: 'ignore',
    detached: true,
  });
  const gw = createChannelGateway({ dir, root, spawnFn });
  try {
    const info = await gw.ensure();
    assert.ok(info && info.port && info.token);

    const q = await waitFor(async () => {
      const r = await gw.request('GET', '/inbox?channel=fake');
      return r.messages && r.messages.length ? r.messages : null;
    });
    assert.ok(q, '网关应把插件消息写入队列');
    assert.equal(q[0].msg.text, 'hello');
    assert.equal(q[0].msg.extra.msgId, 'm1');

    await gw.request('POST', '/ack', { channel: 'fake', ids: [q[0].qid] });
    const after = await gw.request('GET', '/inbox?channel=fake');
    assert.equal(after.messages.length, 0);

    await gw.send('fake', { conversationId: 'c1', userId: 'u1', text: '回复文本', extra: { msgId: 'm1' }, attachments: [{ path: '/tmp/a.pdf' }] });
    const sentFile = path.join(pluginDir, 'sent.jsonl');
    const sent = await waitFor(() => (fs.existsSync(sentFile) ? fs.readFileSync(sentFile, 'utf8') : ''));
    assert.match(sent, /回复文本/);
    assert.match(sent, /a\.pdf/, '网关应透传 attachments');
  } finally {
    await gw.shutdown().catch(() => {});
    await sleep(300);
  }
});

test('channels core：仅启用长连接通道才接入网关，关闭后停止消费并关闭网关', async () => {
  const root = tmp('chgw-core-root-');
  const dir = tmp('chgw-core-data-');
  const pluginDir = path.join(root, 'demo_plugins', 'msg');
  fs.mkdirSync(pluginDir, { recursive: true });
  fs.writeFileSync(path.join(pluginDir, 'fakewatch.js'), `
module.exports = {
  id: 'fakewatch', name: 'fakewatch', meta: {}, implemented: true,
  startWatch() {}, stopWatch() {}, start() {}, stop() {},
  send: async () => {},
};
`, 'utf8');

  const calls = { ensure: 0, shutdown: 0, consumers: [], stopped: [], monitors: 0 };
  const fakeGateway = {
    ensure: async () => { calls.ensure++; return { pid: 1234 }; },
    send: async () => ({ ok: true }),
    startConsumer: (channel) => {
      calls.consumers.push(channel);
      return { stop() { calls.stopped.push(channel); } };
    },
    startMonitor: () => { calls.monitors++; return { stop() {} }; },
    reload: async () => ({ ok: true }),
    shutdown: async () => { calls.shutdown++; return { ok: true }; },
  };
  const core = createChannels({
    dir, root,
    logger: { info() {}, warn() {} },
    channelGatewayFactory: () => fakeGateway,
  });

  await core.start();
  assert.equal(calls.ensure, 0, '未启用通道不启动网关');
  assert.ok(calls.shutdown >= 1, '没有启用的网关通道时关闭网关');
  assert.equal(core.status().channels.fakewatch.running, false);

  await core.updateConfig({ fakewatch: { enabled: true, pluginPath: 'demo_plugins/msg/fakewatch.js', config: {} } });
  assert.equal(calls.ensure, 1, '启用长连接通道后拉起网关');
  assert.deepEqual(calls.consumers, ['fakewatch']);
  assert.equal(core.status().channels.fakewatch.running, true);

  calls.shutdown = 0;
  await core.updateConfig({ fakewatch: { enabled: false } });
  assert.deepEqual(calls.stopped, ['fakewatch']);
  assert.ok(calls.shutdown >= 1, '关闭通道后停止网关');
  assert.equal(core.status().channels.fakewatch.running, false);
});
