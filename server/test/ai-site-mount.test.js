import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createAiSiteMount } from '../ai-site/mount.js';

function call(mount, { method = 'GET', path: p = '/api/ai-site/config', body = null } = {}) {
  return new Promise((resolve) => {
    const req = {
      method, url: p, headers: {},
      on(ev, cb) {
        if (ev === 'data' && body) cb(Buffer.from(JSON.stringify(body)));
        if (ev === 'end') cb();
      },
    };
    const chunks = [];
    const res = {
      statusCode: 0, headers: {},
      writeHead(s, h) { this.statusCode = s; this.headers = h || {}; },
      end(s) { chunks.push(s || ''); resolve({ status: this.statusCode, body: JSON.parse(Buffer.concat(chunks.map((c) => Buffer.from(String(c)))).toString('utf8') || '{}') }); },
    };
    mount(req, res, new URL(p, 'http://x'));
  });
}

function setup() {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'df-aisite-mount-'));
  const pluginRoot = path.join(root, 'plugins');
  fs.mkdirSync(path.join(pluginRoot, 'p1'), { recursive: true });
  fs.writeFileSync(path.join(pluginRoot, 'p1', 'manifest.json'), JSON.stringify({ name: 'P1', workflow: 'w.md', fields: [{ key: 'x', label: 'X', type: 'text' }] }));
  fs.writeFileSync(path.join(pluginRoot, 'p1', 'w.md'), 'x');
  return { root, pluginRoot, applied: [] };
}

test('mount: run endpoint creates a run and exposes meta/files/input', async () => {
  const { pluginRoot } = setup();
  const store = {
    cfg: { pluginRoot: '', mode: 'port', listenPort: 22300, pathPrefix: '/ai', enabled: false, requireAuth: true, listenHost: '0.0.0.0' },
    get() { return { ...this.cfg }; },
    save(patch) { this.cfg = { ...this.cfg, ...patch }; return { ...this.cfg }; },
  };
  let created = null;
  const runner = {
    createRun: (args) => { created = args; return { id: 'r1' }; },
    getRun: (id) => (id === 'r1' ? { id: 'r1', status: 'running' } : null),
    snapshot: (id) => (id === 'r1' ? { id: 'r1', status: 'running', log: 'ok' } : null),
    listFiles: () => [{ path: 'a.txt', size: 3 }],
    write: (id) => id === 'r1',
  };
  const mount = createAiSiteMount({
    configStore: store, runner, pluginsRoot: () => pluginRoot,
    apply: async () => {}, status: () => ({ status: 'stopped' }),
  });
  const r = await call(mount, { method: 'POST', path: '/api/ai-site/run', body: { plugin: 'p1', values: { x: '1' } } });
  assert.equal(r.status, 200);
  assert.equal(r.body.runId, 'r1');
  assert.equal(created.pluginName, 'p1');
  assert.equal(created.values.x, '1');
  const meta = await call(mount, { path: '/api/ai-site/runs/r1' });
  assert.equal(meta.body.log, 'ok');
  const files = await call(mount, { path: '/api/ai-site/runs/r1/files' });
  assert.equal(files.body.items.length, 1);
  const input = await call(mount, { method: 'POST', path: '/api/ai-site/runs/r1/input', body: { text: 'hi\n' } });
  assert.equal(input.status, 200);
});

test('mount：本地运行注入 localEmployeeId 与 apiBase 环境变量', async () => {
  const { pluginRoot } = setup();
  const store = {
    cfg: { pluginRoot: '', mode: 'path', listenPort: 22300, pathPrefix: '/ai', enabled: false, requireAuth: true, listenHost: '0.0.0.0' },
    get() { return { ...this.cfg }; },
    save(patch) { this.cfg = { ...this.cfg, ...patch }; return { ...this.cfg }; },
  };
  let created = null;
  const runner = { createRun: (args) => { created = args; return { id: 'r1' }; } };
  const mount = createAiSiteMount({
    configStore: store, runner, pluginsRoot: () => pluginRoot,
    apply: async () => {}, status: () => ({ status: 'stopped' }),
    apiBase: 'http://127.0.0.1:22222', localEmployeeId: () => 'E10086',
  });
  const r = await call(mount, { method: 'POST', path: '/api/ai-site/run', body: { plugin: 'p1', values: { x: '1' } } });
  assert.equal(r.status, 200);
  assert.equal(created.env.DEVFLOW_API_BASE, 'http://127.0.0.1:22222');
  assert.equal(created.env.DEVFLOW_USER_EMPLOYEE_ID, 'E10086');
});

test('mount：lanHost 支持函数，每次请求动态获取当前 IP', async () => {
  const { pluginRoot } = setup();
  const store = {
    cfg: { pluginRoot: '', mode: 'port', listenPort: 22300, pathPrefix: '/ai', enabled: false, requireAuth: true, listenHost: '0.0.0.0' },
    get() { return { ...this.cfg }; },
    save(patch) { this.cfg = { ...this.cfg, ...patch }; return { ...this.cfg }; },
  };
  let ip = '10.0.0.1';
  const mount = createAiSiteMount({
    configStore: store, runner: {}, pluginsRoot: () => pluginRoot,
    apply: async () => {}, status: () => ({ status: 'stopped' }),
    lanHost: () => ip,
  });
  const r1 = await call(mount, { path: '/api/ai-site/config' });
  assert.equal(r1.body.lanHost, '10.0.0.1');
  ip = '10.0.0.2';
  const r2 = await call(mount, { path: '/api/ai-site/config' });
  assert.equal(r2.body.lanHost, '10.0.0.2');
});

test('mount：js-action 插件本地执行返回结果，使用记录可查并包含用户信息与结果', async () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'df-aisite-mount-js-'));
  const pluginRoot = path.join(root, 'plugins');
  const dir = path.join(pluginRoot, 'greet');
  fs.mkdirSync(dir, { recursive: true });
  fs.writeFileSync(path.join(dir, 'manifest.json'), JSON.stringify({
    type: 'js-action', name: '问候查询', entry: 'index.mjs',
    fields: [{ key: 'who', label: '谁', type: 'text', required: true }],
    ui: { result: { type: 'table', rows: 'items', columns: [{ key: 'who', label: '谁' }] } },
  }));
  fs.writeFileSync(path.join(dir, 'index.mjs'), 'export default async (ctx) => ({ total: 1, items: [{ who: ctx.body.who, at: "t" }] });');
  const store = {
    cfg: { pluginRoot: '', mode: 'path', listenPort: 22300, pathPrefix: '/ai', enabled: false, requireAuth: true, listenHost: '0.0.0.0' },
    get() { return { ...this.cfg }; },
    save(patch) { this.cfg = { ...this.cfg, ...patch }; return { ...this.cfg }; },
  };
  const mount = createAiSiteMount({
    configStore: store, runner: { createRun: () => ({ id: 'r1' }) },
    pluginsRoot: () => pluginRoot, siteDir: path.join(root, 'site'),
    apply: async () => {}, status: () => ({ status: 'stopped' }),
  });
  const r = await call(mount, { method: 'POST', path: '/api/ai-site/run', body: { plugin: 'greet', values: { who: 'alice' } } });
  assert.equal(r.status, 200);
  assert.equal(r.body.ok, true);
  assert.ok(r.body.recordId);
  assert.deepEqual(r.body.result, { kind: 'json', json: { total: 1, items: [{ who: 'alice', at: 't' }] } });
  const rec = await call(mount, { path: '/api/ai-site/records' });
  assert.equal(rec.status, 200);
  assert.equal(rec.body.items.length, 1);
  const item = rec.body.items[0];
  assert.equal(item.plugin, 'greet');
  assert.equal(item.userInfo.username, 'local');
  assert.deepEqual(item.result, r.body.result);
  assert.equal(item.ui.result.type, 'table');
});

test('mount：配置读写、插件预览；旧用户端点 410', async () => {
  const { pluginRoot, applied } = setup();
  const store = {
    cfg: { pluginRoot: '', mode: 'port', listenPort: 22300, pathPrefix: '/ai', enabled: false, requireAuth: true, listenHost: '0.0.0.0' },
    get() { return { ...this.cfg }; },
    save(patch) { this.cfg = { ...this.cfg, ...patch }; return { ...this.cfg }; },
  };
  const mount = createAiSiteMount({
    configStore: store, pluginsRoot: () => pluginRoot,
    apply: async () => { applied.push(1); }, status: () => ({ status: 'stopped' }),
  });

  const c = await call(mount, { path: '/api/ai-site/config' });
  assert.equal(c.status, 200);
  assert.equal(c.body.config.listenPort, 22300);

  const saved = await call(mount, { method: 'POST', path: '/api/ai-site/config', body: { enabled: true, listenPort: 22301 } });
  assert.equal(saved.status, 200);
  assert.equal(applied.length, 1);

  const pl = await call(mount, { path: '/api/ai-site/plugins' });
  assert.equal(pl.body.items.length, 1);

  for (const method of ['GET', 'POST', 'PATCH', 'DELETE']) {
    const r = await call(mount, { method, path: '/api/ai-site/users', body: { username: 'alice' } });
    assert.equal(r.status, 410);
  }
  const rv = await call(mount, { method: 'POST', path: '/api/ai-site/revoke', body: { username: 'alice' } });
  assert.equal(rv.status, 410);
});
