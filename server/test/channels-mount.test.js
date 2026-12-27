import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { EventEmitter } from 'node:events';
import { createChannelsMount } from '../channels/mount.js';

function tmp() { return fs.mkdtempSync(path.join(os.tmpdir(), 'ch-mount-')); }

function call(mount, method, urlStr, body, headers = {}, remoteAddress = '127.0.0.1') {
  const req = new EventEmitter();
  req.method = method; req.url = urlStr; req.headers = headers; req.destroy = () => {};
  req.socket = { remoteAddress };
  const res = { status: 0, body: '' };
  const p = new Promise((resolve) => {
    res.writeHead = (s) => { res.status = s; };
    res.end = (s) => { res.body = s || ''; resolve(res); };
  });
  const ret = mount(req, res);
  if (body !== undefined) req.emit('data', Buffer.from(JSON.stringify(body)));
  req.emit('end');
  return Promise.resolve(ret).then(() => p);
}

test('channels mount：读取/保存配置、项目列表、启停', async () => {
  const dir = tmp();
  const calls = [];
  const channels = {
    publicConfig: () => ({ accessMode: 'whitelist', whitelist: [], bindings: [], dingtalk: {}, custom: {}, status: { started: false, channels: {} }, logs: [] }),
    updateConfig: async (p) => { calls.push(p); return channels.publicConfig(); },
    status: () => ({ started: false, channels: {} }),
    logs: () => [],
    start: async () => { calls.push('start'); },
    stop: async () => { calls.push('stop'); },
    reload: async () => { calls.push('reload'); },
  };
  const mount = createChannelsMount({ channels, projects: { listProjects: () => [{ id: 'p1', name: 'P', root: '/x', exists: true }] } });
  const cfg = await call(mount, 'GET', '/api/channels/config');
  assert.equal(cfg.status, 200);
  assert.equal(JSON.parse(cfg.body).accessMode, 'whitelist');
  const saved = await call(mount, 'POST', '/api/channels/config', { accessMode: 'all' });
  assert.equal(saved.status, 200);
  assert.deepEqual(calls.at(-1), { accessMode: 'all' });
  const proj = await call(mount, 'GET', '/api/channels/projects');
  assert.equal(JSON.parse(proj.body).projects.length, 1);
  await call(mount, 'POST', '/api/channels/reload');
  assert.equal(calls.at(-1), 'reload');
  const nf = await call(mount, 'GET', '/api/channels/nope');
  assert.equal(nf.status, 404);
});

test('channels mount：/api/channels/send 仅本机可调并透传结果/错误', async () => {
  const seen = [];
  const channels = {
    sendMessage: async (payload) => {
      seen.push(payload);
      if (payload?.text === 'fail') return { ok: false, status: 409, error: 'channel-not-running' };
      return { ok: true, channel: payload.channel, conversationId: payload.conversationId };
    },
  };
  const mount = createChannelsMount({ channels });
  const ok = await call(mount, 'POST', '/api/channels/send', { channel: 'dingtalk', conversationId: 'cid1', userId: 'u1', text: 'hello' });
  assert.equal(ok.status, 200);
  assert.deepEqual(JSON.parse(ok.body), { ok: true, channel: 'dingtalk', conversationId: 'cid1' });
  assert.deepEqual(seen.at(-1), { channel: 'dingtalk', conversationId: 'cid1', userId: 'u1', text: 'hello' });
  const bad = await call(mount, 'POST', '/api/channels/send', { channel: 'dingtalk', conversationId: 'cid1', text: 'fail' });
  assert.equal(bad.status, 409);
  assert.equal(JSON.parse(bad.body).error, 'channel-not-running');
  const remote = await call(mount, 'POST', '/api/channels/send', { channel: 'dingtalk', conversationId: 'cid1', text: 'hi' }, {}, '10.0.0.5');
  assert.equal(remote.status, 403);
  assert.equal(JSON.parse(remote.body).error, 'local-only');
});
