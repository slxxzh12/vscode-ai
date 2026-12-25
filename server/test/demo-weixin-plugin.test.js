import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);
const plugin = require('../../demo_plugins/msg/weixin.js');
const { MessageChannel } = require('../../demo_plugins/msg/interface.js');

test('demo_plugins/msg：weixin 实现 MessageChannel 接口', () => {
  assert.ok(plugin instanceof MessageChannel);
  assert.equal(plugin.name, 'weixin');
  assert.equal(plugin.implemented, true);
  assert.equal(plugin.id, 'weixin');
  assert.equal(typeof plugin.start, 'function');
  assert.equal(typeof plugin.stop, 'function');
  assert.equal(typeof plugin.send, 'function');
});

test('demo_plugins/msg/weixin：环境变量 > 界面配置 > ini，且按启用开关决定 enabled', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'weixin-cfg-'));
  const ini = path.join(dir, 'gitee-release.ini');
  fs.writeFileSync(ini, '[gitee]\ntoken=x\n\n[weixin]\nbot_id=file-bot\nsecret=file-sec\nenabled=1\n', 'utf8');
  const saved = {
    id: process.env.DEVFLOW_WEIXIN_BOT_ID,
    secret: process.env.DEVFLOW_WEIXIN_SECRET,
    file: process.env.DEVFLOW_WEIXIN_CONFIG_FILE,
  };
  const restore = (name, value) => {
    if (value === undefined) delete process.env[name];
    else process.env[name] = value;
  };
  try {
    delete process.env.DEVFLOW_WEIXIN_BOT_ID;
    delete process.env.DEVFLOW_WEIXIN_SECRET;
    delete process.env.DEVFLOW_WEIXIN_CONFIG_FILE;

    const fromFile = plugin.resolveConfig({ envFile: ini });
    assert.equal(fromFile.config.botId, 'file-bot');
    assert.equal(fromFile.config.secret, 'file-sec');
    assert.equal(fromFile.meta.source, 'file');
    assert.equal(fromFile.enabled, true);

    const fromStored = plugin.resolveConfig({
      storedConfig: { botId: 'cfg-bot', secret: 'cfg-sec' }, envFile: ini,
    });
    assert.equal(fromStored.config.botId, 'cfg-bot');
    assert.equal(fromStored.meta.source, 'config');
    assert.equal(fromStored.enabled, true);

    const disabledByUser = plugin.resolveConfig({
      storedConfig: { botId: 'cfg-bot', secret: 'cfg-sec' }, storedEnabled: false, enabledByUser: true,
    });
    assert.equal(disabledByUser.enabled, false);

    process.env.DEVFLOW_WEIXIN_BOT_ID = 'env-bot';
    process.env.DEVFLOW_WEIXIN_SECRET = 'env-sec';
    const fromEnv = plugin.resolveConfig({
      storedConfig: { botId: 'cfg-bot', secret: 'cfg-sec' }, envFile: ini,
    });
    assert.equal(fromEnv.config.botId, 'env-bot');
    assert.equal(fromEnv.meta.source, 'env');
    assert.equal(fromEnv.meta.envOverride, true);
  } finally {
    restore('DEVFLOW_WEIXIN_BOT_ID', saved.id);
    restore('DEVFLOW_WEIXIN_SECRET', saved.secret);
    restore('DEVFLOW_WEIXIN_CONFIG_FILE', saved.file);
  }
});

test('demo_plugins/msg/weixin：后台定时器未配置不连接，配置后自动连接并收发消息，失效断开', async () => {
  const Module = require('node:module');
  const origLoad = Module._load;
  const sockets = [];
  const sent = [];
  class FakeWebSocket {
    constructor(url) {
      this.url = url;
      this.readyState = 0;
      this.handlers = new Map();
      sockets.push(this);
      queueMicrotask(() => { this.readyState = 1; this.emit('open'); });
    }
    on(ev, fn) {
      if (!this.handlers.has(ev)) this.handlers.set(ev, []);
      this.handlers.get(ev).push(fn);
      return this;
    }
    once(ev, fn) {
      const wrap = (...a) => { this.off(ev, wrap); fn(...a); };
      return this.on(ev, wrap);
    }
    off(ev, fn) {
      const list = this.handlers.get(ev);
      if (!list) return;
      const i = list.indexOf(fn);
      if (i >= 0) list.splice(i, 1);
    }
    emit(ev, ...args) {
      for (const fn of [...(this.handlers.get(ev) || [])]) fn(...args);
    }
    removeAllListeners() { this.handlers.clear(); }
    send(data) {
      const frame = JSON.parse(String(data));
      sent.push(frame);
      const ack = (errcode = 0) => queueMicrotask(() => this.emit('message', Buffer.from(JSON.stringify({
        headers: { req_id: frame.headers?.req_id }, errcode, errmsg: errcode === 0 ? 'ok' : 'fail',
      }))));
      if (frame.cmd === 'aibot_subscribe' || frame.cmd === 'aibot_send_msg' || frame.cmd === 'ping') ack(0);
    }
    terminate() {
      if (this.readyState === 3) return;
      this.readyState = 3;
      this.emit('close');
    }
    close() { this.terminate(); }
  }
  Module._load = function patched(request, parent, isMain) {
    if (request === 'ws') return FakeWebSocket;
    return origLoad.call(this, request, parent, isMain);
  };
  const states = [];
  const got = [];
  try {
    let current = { enabled: false, config: {} };
    plugin.startWatch({
      getConfig: () => current,
      onState: (s) => states.push(s),
      onMessage: (m) => got.push(m),
      logger: { info() {}, warn() {} },
      watchIntervalMs: 25,
    });
    await new Promise((r) => setTimeout(r, 45));
    assert.equal(sockets.length, 0, '未配置时不应建立连接');
    assert.ok(states.some((s) => s.running === false));

    const mark = states.length;
    current = { enabled: true, config: { botId: 'bot-1', secret: 'sec-1' } };
    await new Promise((r) => setTimeout(r, 70));
    assert.equal(sockets.length, 1, '配置好后定时器应自动建立连接');
    assert.ok(sent.some((f) => f.cmd === 'aibot_subscribe' && f.body.bot_id === 'bot-1' && f.body.secret === 'sec-1'));
    assert.ok(states.slice(mark).some((s) => s.running === true));

    sockets[0].emit('message', Buffer.from(JSON.stringify({
      cmd: 'aibot_msg_callback',
      headers: { req_id: 'req-1' },
      body: { msgid: 'm1', aibotid: 'bot-1', chattype: 'single', from: { userid: 'u1' }, msgtype: 'text', text: { content: '你好' } },
    })));
    await new Promise((r) => setTimeout(r, 10));
    assert.equal(got.length, 1);
    assert.equal(got[0].userId, 'u1');
    assert.equal(got[0].conversationId, 'u1');
    assert.equal(got[0].text, '你好');
    assert.equal(got[0].extra.msgId, 'm1');

    sockets[0].emit('message', Buffer.from(JSON.stringify({
      cmd: 'aibot_msg_callback',
      headers: { req_id: 'req-2' },
      body: { msgid: 'm2', aibotid: 'bot-1', chattype: 'group', chatid: 'g1', chatname: '研发群', from: { userid: 'u1' }, msgtype: 'text', text: { content: '群里好' } },
    })));
    await new Promise((r) => setTimeout(r, 10));
    assert.equal(got.length, 2);
    assert.equal(got[1].conversationId, 'g1');
    assert.equal(got[1].extra.chatName, '研发群');

    await plugin.send({ conversationId: 'u1', userId: 'u1', text: '回复', extra: got[0].extra });
    const sendFrame = sent.find((f) => f.cmd === 'aibot_send_msg');
    assert.ok(sendFrame);
    assert.equal(sendFrame.body.chatid, 'u1');
    assert.equal(sendFrame.body.msgtype, 'markdown');
    assert.equal(sendFrame.body.markdown.content, '回复');

    current = { enabled: false, config: {} };
    await new Promise((r) => setTimeout(r, 70));
    assert.equal(states.at(-1).running, false);
  } finally {
    plugin.stopWatch();
    Module._load = origLoad;
  }
});
