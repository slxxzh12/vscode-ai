import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { EventEmitter } from 'node:events';
import { Readable } from 'node:stream';
import { fileURLToPath } from 'node:url';
import { createChannelStore } from '../channels/store.js';
import { createChannels } from '../channels/core.js';
import { createChannelsMount } from '../channels/mount.js';
import { setLocale } from '../i18n.js';

setLocale('zh-CN');
process.env.DEVFLOW_DINGTALK_CONFIG_FILE = path.join(os.tmpdir(), `df-no-dingtalk-${process.pid}.ini`);
process.env.DEVFLOW_WEIXIN_CONFIG_FILE = path.join(os.tmpdir(), `df-no-weixin-${process.pid}.ini`);

const REPO_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');
const tmp = () => fs.mkdtempSync(path.join(os.tmpdir(), 'channels-js-'));

class FakeSessionManager extends EventEmitter {
  constructor() {
    super();
    this.sessions = new Map();
    this.writes = [];
    this.n = 0;
  }
  async create(opts = {}) {
    const s = { id: `s${++this.n}`, alive: true, ...opts };
    this.sessions.set(s.id, s);
    return s;
  }
  get(id) { return this.sessions.get(id) || null; }
  write(id, data) {
    this.writes.push({ id, data: String(data) });
    const s = this.sessions.get(id);
    if (!s) return false;
    const m = String(data).match(/DF_DONE[:：]\\?"[、,，]\\?"([0-9a-f]+)/);
    if (m) {
      const idPart = m[1];
      const startTok = `DFREPLYSTART${idPart}`;
      const endTok = `DFREPLYEND${idPart}`;
      const marker = `DF_DONE:${idPart}:0`;
      const reply = globalThis.__jsReply || { status: 'ok', reply: '最终答案内容' };
      setTimeout(() => this.emit('data', s, `${startTok}\r\n`), 5);
      setTimeout(() => this.emit('data', s, `${JSON.stringify(reply)}\r\n${endTok}\r\n${marker}\r\n`), 15);
    }
    return true;
  }
  kill(id) {
    const s = this.sessions.get(id);
    if (s) s.alive = false;
    this.sessions.delete(id);
    return true;
  }
}

test('js 通道：默认启用、免配置；用户显式关闭后生效', () => {
  const dir = tmp();
  const store = createChannelStore({ dir, root: REPO_ROOT, logger: { info() {}, warn() {} } });
  const pub = store.publicConfig();
  const js = pub.channels.find((c) => c.id === 'js');
  assert.ok(js, '应自动发现 demo_plugins/msg/js.js');
  assert.equal(js.enabled, true, '默认已连通');
  assert.equal(store.effectiveChannel('js').enabled, true);
  store.update({ js: { enabled: false } });
  assert.equal(store.effectiveChannel('js').enabled, false);
});

test('js 接口：默认用默认 Agent/默认工作目录处理并返回固定 JSON', async () => {
  const dir = tmp();
  const workDir = tmp();
  globalThis.__jsReply = { status: 'ok', reply: '当前工作目录是 ' + workDir };
  const sm = new FakeSessionManager();
  const agents = [{ id: 'a1', name: 'Alpha', cmd: 'agent-one' }];
  const core = createChannels({
    dir, root: REPO_ROOT, sessionManager: sm,
    projects: { listProjects: () => [] },
    resolveAgent: () => agents[0], listAgents: () => agents,
    logger: { info() {}, warn() {} }, launchDelayMs: 0, turnIdleMs: 1000, enableChannelGateway: false,
  });
  await core.updateConfig({ accessMode: 'all', workDir, defaultAgent: 'a1' });
  await core.start();
  const r = await core.jsRequest({ text: '当前工作目录是什么？' });
  assert.deepEqual(r, { status: 'ok', reply: '当前工作目录是 ' + workDir });
  const session = [...sm.sessions.values()][0];
  assert.ok(session, '应创建默认 Agent 会话');
  assert.equal(session.agentId, 'a1');
  assert.equal(session.cwd, workDir);
  await core.stop();
});

test('js 接口：Agent 返回 failed 时透传 failed 状态与 reply', async () => {
  const dir = tmp();
  const workDir = tmp();
  globalThis.__jsReply = { status: 'failed', reply: '处理不了' };
  const sm = new FakeSessionManager();
  const agents = [{ id: 'a1', name: 'Alpha', cmd: 'agent-one' }];
  const core = createChannels({
    dir, root: REPO_ROOT, sessionManager: sm,
    projects: { listProjects: () => [] },
    resolveAgent: () => agents[0], listAgents: () => agents,
    logger: { info() {}, warn() {} }, launchDelayMs: 0, turnIdleMs: 1000, enableChannelGateway: false,
  });
  await core.updateConfig({ accessMode: 'all', workDir, defaultAgent: 'a1' });
  await core.start();
  const r = await core.jsRequest({ text: '问一下' });
  assert.deepEqual(r, { status: 'failed', reply: '处理不了' });
  const r2 = await core.jsRequest({ text: '' });
  assert.equal(r2.status, 'failed');
  await core.stop();
});

function callMount(mount, { method = 'POST', path: p = '/', body = null, ip = '127.0.0.1' } = {}) {
  const payload = body == null ? '' : JSON.stringify(body);
  const req = body == null ? Readable.from([]) : Readable.from([Buffer.from(payload, 'utf8')]);
  req.method = method;
  req.url = p;
  req.headers = { 'content-type': 'application/json' };
  req.socket = { remoteAddress: ip };
  const res = {
    status: 0, headers: null, body: '',
    writeHead(s, h) { this.status = s; this.headers = h; },
    end(s) { if (s != null) this.body += String(s); },
  };
  return { req, res };
}

test('JS 接口路由：本机返回固定 JSON，非本机拒绝', async () => {
  const mount = createChannelsMount({
    channels: {
      jsRequest: async (body) => ({ status: 'ok', reply: `收到: ${body.text}` }),
    },
    logger: { error() {} },
  });
  const a = callMount(mount, { path: '/api/channels/js/message', body: { text: '你好' } });
  await mount(a.req, a.res);
  assert.equal(a.res.status, 200);
  assert.deepEqual(JSON.parse(a.res.body), { status: 'ok', reply: '收到: 你好' });

  const b = callMount(mount, { path: '/api/channels/js/message', body: { text: '你好' }, ip: '10.0.0.8' });
  await mount(b.req, b.res);
  assert.equal(b.res.status, 403);
  assert.equal(JSON.parse(b.res.body).status, 'failed');
});
