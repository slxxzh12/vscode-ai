import { test } from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createVault } from '../llm-vault.js';
import { createAuth } from '../auth/store.js';
import { createLlmMount } from '../proxy/llm-mount.js';
import { readZip, buildZip } from '../collaboration/zip.js';

function tmpVault() { return createVault({ file: path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'dfm-')), 'llm.vault.json') }); }
function tmpAuth() { return createAuth({ dir: path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'dfauth-')), 'auth') }); }
function makeToken(auth, employeeId = 'E1') {
  auth.createUser({ employeeId });
  return auth.issueToken(employeeId);
}

async function start(vault, auth = tmpAuth()) {
  const mount = createLlmMount({ vault, auth, host: '127.0.0.1', port: 1234 });
  await mount.ready;
  const server = http.createServer((req, res) => { const url = new URL(req.url, 'http://x'); mount(req, res, url); });
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  return server;
}
function jpost(server, url, obj) {
  return new Promise((resolve, reject) => {
    const data = JSON.stringify(obj);
    const req = http.request({ host: '127.0.0.1', port: server.address().port, path: url, method: 'POST', headers: { 'Content-Type': 'application/json', 'Content-Length': Buffer.byteLength(data) } }, (res) => { let b = ''; res.on('data', (d) => (b += d)); res.on('end', () => resolve({ status: res.statusCode, body: b })); });
    req.on('error', reject); req.end(data);
  });
}
function jget(server, url) {
  return new Promise((resolve, reject) => {
    http.get({ host: '127.0.0.1', port: server.address().port, path: url }, (res) => { let b = ''; res.on('data', (d) => (b += d)); res.on('end', () => resolve({ status: res.statusCode, headers: res.headers, body: b })); }).on('error', reject);
  });
}

test('relay() 只暴露中转路径，不暴露管理接口', async (t) => {
  const vault = tmpVault();
  vault.init('pw');
  const mount = createLlmMount({ vault, auth: tmpAuth(), host: '127.0.0.1', port: 22223 });
  await mount.ready;
  assert.equal(typeof mount.relay, 'function');
  const server = http.createServer((req, res) => { const url = new URL(req.url, 'http://x'); mount.relay(req, res, url); });
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  t.after(() => server.close());
  assert.equal((await jget(server, '/api/llm-admin/status')).status, 404);
  assert.equal((await jget(server, '/api/llm/deepseek/v1/chat/completions')).status, 401);
});

test('旧令牌/密钥管理端点下线返回 410，status 仍可读', async (t) => {
  const vault = tmpVault();
  vault.init('pw');
  const auth = tmpAuth();
  const server = await start(vault, auth);
  t.after(() => server.close());
  assert.equal((await jget(server, '/api/llm-admin/status')).status, 200);
  assert.equal((await jget(server, '/api/llm-admin/tokens')).status, 410);
  assert.equal((await jpost(server, '/api/llm-admin/tokens', { employeeId: 'E1', days: 30 })).status, 410);
  const del = await new Promise((resolve, reject) => {
    const req = http.request({ host: '127.0.0.1', port: server.address().port, path: '/api/llm-admin/tokens/x', method: 'DELETE' }, (res) => { res.resume(); res.on('end', () => resolve(res.statusCode)); });
    req.on('error', reject); req.end();
  });
  assert.equal(del, 410);
  assert.equal((await jpost(server, '/api/llm-admin/secret', {})).status, 410);
  assert.equal((await jpost(server, '/api/llm-admin/secret/regenerate', {})).status, 410);
  const st = JSON.parse((await jget(server, '/api/llm-admin/status')).body);
  assert.equal(st.hasSecret, true);
});

test('密钥库未解锁时管理接口仍可用、默认启用，status 可读', async (t) => {
  const vault = tmpVault();
  vault.init('pw');
  vault.lock();
  const server = await start(vault);
  t.after(() => server.close());
  const st = JSON.parse((await jget(server, '/api/llm-admin/status')).body);
  assert.equal(st.enabled, true);
  assert.equal((await jpost(server, '/api/llm-admin/enabled', { enabled: true })).status, 200);
});

test('重置密钥库：锁定态也可重置并回到未初始化', async (t) => {
  const vault = tmpVault();
  vault.init('pw');
  vault.update((d) => { d.jwtSecret = 'S'; });
  vault.lock();
  const server = await start(vault);
  t.after(() => server.close());
  const r = await jpost(server, '/api/llm-admin/vault/reset', {});
  assert.equal(r.status, 200);
  assert.deepEqual(JSON.parse(r.body).vault, { initialized: false, unlocked: false });
  assert.equal((await jpost(server, '/api/llm-admin/enabled', { enabled: true })).status, 200);
  assert.equal((await jpost(server, '/api/llm-admin/vault/init', { passphrase: 'pw2' })).status, 200);
});

test('插件目录列表与重载接口', async (t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'dfpl-'));
  fs.writeFileSync(path.join(dir, 'p.mjs'), 'export default { name: "p", priority: 5 };');
  const defaultDir = fs.mkdtempSync(path.join(os.tmpdir(), 'dfpldef-'));
  fs.writeFileSync(path.join(defaultDir, 'default.mjs'), 'export default { name: "d", priority: 1 };');
  const vault = tmpVault();
  vault.init('pw');
  const mount = createLlmMount({ vault, auth: tmpAuth(), host: '127.0.0.1', port: 1234, pluginsDir: dir, defaultPluginsDir: defaultDir });
  await mount.ready;
  const server = http.createServer((req, res) => { const url = new URL(req.url, 'http://x'); mount(req, res, url); });
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  t.after(() => server.close());
  const list = JSON.parse((await jget(server, '/api/llm-admin/plugins')).body);
  assert.equal(list.dir, dir);
  assert.equal(list.defaultDir, defaultDir);
  assert.equal(list.defaultFile, path.join(defaultDir, 'default.mjs'));
  assert.match(list.defaultTemplate, /name: "d"/);
  assert.deepEqual(list.entries.map((e) => e.name), ['p', 'd']);
  const r = await jpost(server, '/api/llm-admin/plugins/reload', {});
  assert.equal(r.status, 200);
  assert.deepEqual(JSON.parse(r.body).entries.map((e) => e.name), ['p', 'd']);
});

test('未解锁时重载插件也可用、列表可读', async (t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'dfpl-'));
  const vault = tmpVault();
  vault.init('pw');
  vault.lock();
  const mount = createLlmMount({ vault, auth: tmpAuth(), host: '127.0.0.1', port: 1234, pluginsDir: dir });
  await mount.ready;
  const server = http.createServer((req, res) => { const url = new URL(req.url, 'http://x'); mount(req, res, url); });
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  t.after(() => server.close());
  assert.equal((await jget(server, '/api/llm-admin/plugins')).status, 200);
  assert.equal((await jpost(server, '/api/llm-admin/plugins/reload', {})).status, 200);
});

function postBinary(server, url, buf, contentType = 'application/zip') {
  return new Promise((resolve, reject) => {
    const req = http.request({
      host: '127.0.0.1', port: server.address().port, path: url, method: 'POST',
      headers: { 'Content-Type': contentType, 'Content-Length': buf.length },
    }, (res) => { let b = ''; res.on('data', (d) => (b += d)); res.on('end', () => resolve({ status: res.statusCode, body: b })); });
    req.on('error', reject);
    req.end(buf);
  });
}

test('上传 llm_js 插件 zip：保存到数据目录并解压为 default.mjs 后动态加载', async (t) => {
  const pluginsDir = fs.mkdtempSync(path.join(os.tmpdir(), 'dfpl-'));
  const defaultDir = fs.mkdtempSync(path.join(os.tmpdir(), 'dfpldef-'));
  fs.writeFileSync(path.join(defaultDir, 'default.mjs'), 'export default { name: "bundled", priority: 500 };');
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'dfdata-'));
  const dataPluginsDir = path.join(root, 'demo_plugins', 'llm_proxy');
  const stateFile = path.join(root, 'llm-proxy-plugin-state.json');
  const vault = tmpVault();
  vault.init('pw');
  const mount = createLlmMount({
    vault, auth: tmpAuth(), host: '127.0.0.1', port: 1234,
    pluginsDir, defaultPluginsDir: defaultDir, dataPluginsDir, pluginStateFile: stateFile, version: 'v20261229_000001',
  });
  await mount.ready;
  const server = await startMount(mount);
  t.after(() => server.close());
  const zip = buildZip([{ name: 'my.js', data: 'export default { name: "uploaded", priority: 5 };' }]);
  const r = await postBinary(server, '/api/llm-admin/plugins/upload', zip);
  assert.equal(r.status, 200, r.body);
  const body = JSON.parse(r.body);
  assert.equal(body.ok, true);
  assert.equal(body.file, 'default.mjs');
  assert.ok(body.entries.some((e) => e.name === 'uploaded'));
  assert.equal(fs.readFileSync(path.join(dataPluginsDir, 'default.mjs'), 'utf8'), 'export default { name: "uploaded", priority: 5 };');
  assert.ok(fs.existsSync(path.join(dataPluginsDir, 'plugin.zip')));
  const list = JSON.parse((await jget(server, '/api/llm-admin/plugins')).body);
  assert.equal(list.uploaded, true);
  assert.equal(list.dataDir, dataPluginsDir);
  assert.equal(list.defaultDir, dataPluginsDir);
});

test('升级后首次启动才解压上传包，同版本后续启动不再解压', async (t) => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'dfdata-'));
  const dataPluginsDir = path.join(root, 'demo_plugins', 'llm_proxy');
  const stateFile = path.join(root, 'llm-proxy-plugin-state.json');
  fs.mkdirSync(dataPluginsDir, { recursive: true });
  fs.writeFileSync(path.join(dataPluginsDir, 'plugin.zip'), buildZip([
    { name: 'default.mjs', data: 'export default { name: "from-zip", priority: 5 };' },
  ]));
  const vault = tmpVault(); vault.init('pw');
  const first = createLlmMount({ vault, auth: tmpAuth(), host: '127.0.0.1', port: 1234, dataPluginsDir, pluginStateFile: stateFile, version: 'v20261229_000002' });
  await first.ready;
  assert.match(fs.readFileSync(path.join(dataPluginsDir, 'default.mjs'), 'utf8'), /from-zip/);
  const st1 = JSON.parse(fs.readFileSync(stateFile, 'utf8'));
  assert.equal(st1.count, 1);
  assert.equal(st1.version, 'v20261229_000002');
  assert.ok(st1.firstStartedAt > 0);

  // 同版本第二次启动：不再解压（手工改过的 default.mjs 不被覆盖）
  fs.writeFileSync(path.join(dataPluginsDir, 'default.mjs'), 'export default { name: "edited", priority: 5 };');
  const second = createLlmMount({ vault, auth: tmpAuth(), host: '127.0.0.1', port: 1234, dataPluginsDir, pluginStateFile: stateFile, version: 'v20261229_000002' });
  await second.ready;
  assert.match(fs.readFileSync(path.join(dataPluginsDir, 'default.mjs'), 'utf8'), /edited/);
  const st2 = JSON.parse(fs.readFileSync(stateFile, 'utf8'));
  assert.equal(st2.count, 2);

  // 升级到新版本后首次启动：重新解压
  const third = createLlmMount({ vault, auth: tmpAuth(), host: '127.0.0.1', port: 1234, dataPluginsDir, pluginStateFile: stateFile, version: 'v20261230_000001' });
  await third.ready;
  assert.match(fs.readFileSync(path.join(dataPluginsDir, 'default.mjs'), 'utf8'), /from-zip/);
});

function startMount(mount) {
  const server = http.createServer((req, res) => { const url = new URL(req.url, 'http://x'); mount(req, res, url); });
  return new Promise((resolve) => server.listen(0, '127.0.0.1', () => resolve(server)));
}

test('插件示例模板与一键生成（重名顺延）', async (t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'dfpl-'));
  const vault = tmpVault();
  vault.init('pw');
  const mount = createLlmMount({ vault, auth: tmpAuth(), host: '127.0.0.1', port: 1234, pluginsDir: dir });
  await mount.ready;
  const server = await startMount(mount);
  t.after(() => server.close());
  const list = JSON.parse((await jget(server, '/api/llm-admin/plugins')).body);
  assert.match(list.template, /my-plugin/);
  const r1 = await jpost(server, '/api/llm-admin/plugins/example', {});
  assert.equal(r1.status, 200);
  assert.equal(JSON.parse(r1.body).file, 'my-plugin.mjs');
  assert.deepEqual(JSON.parse(r1.body).entries.map((e) => e.name), ['my-plugin']);
  const r2 = await jpost(server, '/api/llm-admin/plugins/example', {});
  assert.equal(JSON.parse(r2.body).file, 'my-plugin-2.mjs');
});

test('打开插件目录调用 reveal；无目录 400', async (t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'dfpl-'));
  const vault = tmpVault();
  vault.init('pw');
  const calls = [];
  const mount = createLlmMount({ vault, auth: tmpAuth(), host: '127.0.0.1', port: 1234, pluginsDir: dir, reveal: (abs, isDir) => { calls.push([abs, isDir]); return true; } });
  await mount.ready;
  const server = await startMount(mount);
  t.after(() => server.close());
  const r = await jpost(server, '/api/llm-admin/plugins/reveal', {});
  assert.equal(r.status, 200);
  assert.deepEqual(calls, [[dir, true]]);

  const mount2 = createLlmMount({ vault, auth: tmpAuth(), host: '127.0.0.1', port: 1234, pluginsDir: null });
  await mount2.ready;
  const server2 = await startMount(mount2);
  t.after(() => server2.close());
  assert.equal((await jpost(server2, '/api/llm-admin/plugins/example', {})).status, 400);
  assert.equal((await jpost(server2, '/api/llm-admin/plugins/reveal', {})).status, 400);
});

test('provider-keys 返回指定 provider 的明文 key（单个/轮询）', async (t) => {
  const oc = fs.mkdtempSync(path.join(os.tmpdir(), 'dfpk-'));
  fs.writeFileSync(path.join(oc, 'opencode.json'), JSON.stringify({
    provider: {
      corp: { options: { baseURL: 'https://gw/v1', apiKey: 'SECRET-KEY' } },
      rot: { options: { baseURL: 'https://rot/v1', apiKeys: ['A', 'B'] } },
    },
  }));
  const prev = process.env.DEVFLOW_OPENCODE_CONFIG;
  process.env.DEVFLOW_OPENCODE_CONFIG = oc;
  t.after(() => { if (prev === undefined) delete process.env.DEVFLOW_OPENCODE_CONFIG; else process.env.DEVFLOW_OPENCODE_CONFIG = prev; });
  const vault = tmpVault();
  const mount = createLlmMount({ vault, auth: tmpAuth(), host: '127.0.0.1', port: 1234, opencodeDir: oc });
  await mount.ready;
  const server = await startMount(mount);
  t.after(() => server.close());
  const one = JSON.parse((await jget(server, '/api/llm-admin/provider-keys?provider=corp')).body);
  assert.equal(one.apiKey, 'SECRET-KEY');
  assert.deepEqual(one.apiKeys, ['SECRET-KEY']);
  const rot = JSON.parse((await jget(server, '/api/llm-admin/provider-keys?provider=rot')).body);
  assert.deepEqual(rot.apiKeys, ['A', 'B']);
  assert.equal((await jget(server, '/api/llm-admin/provider-keys?provider=nope')).status, 404);
});

test('opencode-config 使用统一 token，支持 pid/model 过滤（多 provider）', async (t) => {
  const oc = fs.mkdtempSync(path.join(os.tmpdir(), 'dfoc-'));
  fs.writeFileSync(path.join(oc, 'opencode.json'), JSON.stringify({
    provider: {
      corp: { options: { baseURL: 'https://gw/v1', apiKey: 'K' }, models: { a: {}, b: {}, c: {} } },
      glm: { options: { baseURL: 'https://glm/v1', apiKey: 'G' }, models: { g1: {}, g2: {} } },
    },
  }));
  const prev = process.env.DEVFLOW_OPENCODE_CONFIG;
  process.env.DEVFLOW_OPENCODE_CONFIG = oc;
  t.after(() => { if (prev === undefined) delete process.env.DEVFLOW_OPENCODE_CONFIG; else process.env.DEVFLOW_OPENCODE_CONFIG = prev; });

  const vault = tmpVault();
  vault.init('pw');
  const auth = tmpAuth();
  const mount = createLlmMount({ vault, auth, host: '127.0.0.1', port: 1234 });
  await mount.ready;
  const server = await startMount(mount);
  t.after(() => server.close());
  const tok = makeToken(auth);

  const filtered = JSON.parse((await jget(server, `/api/llm-admin/opencode-config?token=${tok.id}&pid=corp&model=a&pid=corp&model=c`)).body);
  assert.deepEqual(Object.keys(JSON.parse(filtered.config).provider['devflow-corp'].models), ['a', 'c']);

  const all = JSON.parse((await jget(server, `/api/llm-admin/opencode-config?token=${tok.id}&pid=corp`)).body);
  assert.deepEqual(Object.keys(JSON.parse(all.config).provider['devflow-corp'].models), ['a', 'b', 'c']);

  const manual = JSON.parse((await jget(server, `/api/llm-admin/opencode-config?token=${tok.id}&pid=corp&model=x&pid=corp&model=y`)).body);
  assert.deepEqual(Object.keys(JSON.parse(manual.config).provider['devflow-corp'].models), ['x', 'y']);

  const multi = JSON.parse((await jget(server, `/api/llm-admin/opencode-config?token=${tok.id}&pid=corp&model=a&pid=glm&model=g1`)).body);
  assert.deepEqual(Object.keys(JSON.parse(multi.config).provider).sort(), ['devflow-corp', 'devflow-glm']);

  // 兼容用户 id 作为 token 引用
  const byUser = JSON.parse((await jget(server, `/api/llm-admin/opencode-config?token=${encodeURIComponent(tok.employeeId)}&pid=corp`)).body);
  assert.ok(JSON.parse(byUser.config).provider['devflow-corp']);

  // 直接下载 opencode.json 实际返回 zip（含 opencode.json 与 Install.bat，双击 bat 覆盖配置）
  const dl = await getBuffer(server, `/api/llm-admin/opencode-config?token=${tok.id}&download=1`);
  assert.equal(dl.status, 200);
  assert.match(dl.headers['content-type'] || '', /application\/zip/);
  assert.match(dl.headers['content-disposition'] || '', /attachment; filename="devflow-opencode\.zip"/);
  const dlEntries = readZip(dl.body);
  assert.deepEqual(dlEntries.map((e) => e.name).sort(), ['Install.bat', 'opencode.json']);
  const dlConfig = JSON.parse(dlEntries.find((e) => e.name === 'opencode.json').data.toString('utf8'));
  assert.deepEqual(Object.keys(dlConfig.provider['devflow-corp'].models).sort(), ['a', 'b', 'c']);
  assert.deepEqual(Object.keys(dlConfig.provider['devflow-glm'].models).sort(), ['g1', 'g2']);
  const dlBat = dlEntries.find((e) => e.name === 'Install.bat').data.toString('utf8');
  assert.match(dlBat, /copy \/Y "%DEST%\\opencode\.json"/);
});

test('导出 opencode.json：models 沿用当前配置字段，并写入默认 model', async (t) => {
  const oc = fs.mkdtempSync(path.join(os.tmpdir(), 'dfoc-'));
  fs.writeFileSync(path.join(oc, 'opencode.json'), JSON.stringify({
    model: 'corp/b',
    provider: {
      corp: {
        options: { baseURL: 'https://gw/v1', apiKey: 'K' },
        models: { a: { name: 'A', attachment: true }, b: { name: 'B' } },
      },
    },
  }));
  const prev = process.env.DEVFLOW_OPENCODE_CONFIG;
  process.env.DEVFLOW_OPENCODE_CONFIG = oc;
  t.after(() => { if (prev === undefined) delete process.env.DEVFLOW_OPENCODE_CONFIG; else process.env.DEVFLOW_OPENCODE_CONFIG = prev; });
  const vault = tmpVault();
  vault.init('pw');
  const auth = tmpAuth();
  const mount = createLlmMount({ vault, auth, host: '127.0.0.1', port: 1234, opencodeDir: oc });
  await mount.ready;
  const server = await startMount(mount);
  t.after(() => server.close());
  const tok = makeToken(auth);
  const r = JSON.parse((await jget(server, `/api/llm-admin/opencode-config?token=${tok.id}`)).body);
  const cfg = JSON.parse(r.config);
  assert.equal(cfg.model, 'devflow-corp/b');
  assert.deepEqual(cfg.provider['devflow-corp'].models.a, { name: 'A', attachment: true, modalities: { input: ['text', 'image'], output: ['text'] } });
  assert.deepEqual(cfg.provider['devflow-corp'].models.b, { name: 'B' });
});

test('opencode-apply 把 devflow-* 写入本机 opencode.json，保留其它 provider 与 model', async (t) => {
  const oc = fs.mkdtempSync(path.join(os.tmpdir(), 'dfoc-'));
  fs.writeFileSync(path.join(oc, 'opencode.json'), JSON.stringify({
    model: 'mine/m',
    provider: {
      corp: { options: { baseURL: 'https://gw/v1', apiKey: 'K' }, models: { a: {}, b: {} } },
      mine: { options: { baseURL: 'https://m/v1', apiKey: 'M' }, models: { m: {} } },
      'devflow-old': { options: { baseURL: 'http://old' } },
    },
  }));
  const prev = process.env.DEVFLOW_OPENCODE_CONFIG;
  process.env.DEVFLOW_OPENCODE_CONFIG = oc;
  t.after(() => { if (prev === undefined) delete process.env.DEVFLOW_OPENCODE_CONFIG; else process.env.DEVFLOW_OPENCODE_CONFIG = prev; });

  const vault = tmpVault();
  vault.init('pw');
  const auth = tmpAuth();
  const mount = createLlmMount({ vault, auth, host: '127.0.0.1', port: 1234, opencodeDir: oc });
  await mount.ready;
  const server = await startMount(mount);
  t.after(() => server.close());
  const tok = makeToken(auth);

  const r = await jpost(server, '/api/llm-admin/opencode-apply', { token: tok.id, providers: [{ id: 'corp', models: ['a'] }] });
  assert.equal(r.status, 200);
  assert.deepEqual(JSON.parse(r.body).providers, ['devflow-corp']);
  const saved = JSON.parse(fs.readFileSync(path.join(oc, 'opencode.json'), 'utf8'));
  assert.equal(saved.model, 'mine/m');
  assert.deepEqual(Object.keys(saved.provider).sort(), ['corp', 'devflow-corp', 'mine']);
  assert.equal(saved.provider['devflow-corp'].options.baseURL, 'http://127.0.0.1:1234/api/llm/corp/v1');
  assert.ok(saved.provider['devflow-corp'].options.apiKey);

  const st = JSON.parse((await jget(server, '/api/llm-admin/status')).body);
  assert.equal(st.providers.some((p) => p.id.startsWith('devflow-')), false);

  const nested = await jpost(server, '/api/llm-admin/opencode-apply', { token: tok.id, providers: [{ id: 'devflow-corp', models: ['b'] }] });
  assert.equal(nested.status, 200);
  assert.deepEqual(JSON.parse(nested.body).providers, ['devflow-corp']);
  const savedNested = JSON.parse(fs.readFileSync(path.join(oc, 'opencode.json'), 'utf8'));
  assert.equal(Object.keys(savedNested.provider).some((id) => id.startsWith('devflow-devflow-')), false);
  assert.equal(savedNested.provider['devflow-corp'].options.baseURL, 'http://127.0.0.1:1234/api/llm/corp/v1');

  const bad = await jpost(server, '/api/llm-admin/opencode-apply', { token: 'nope', providers: [{ id: 'corp', models: ['a'] }] });
  assert.equal(bad.status, 404);

  auth.revokeTokensForUser(tok.employeeId);
  const revoked = await jpost(server, '/api/llm-admin/opencode-apply', { token: tok.id, providers: [{ id: 'corp', models: ['a'] }] });
  assert.equal(revoked.status, 400);
});

function getBuffer(server, url) {
  return new Promise((resolve, reject) => {
    http.get({ host: '127.0.0.1', port: server.address().port, path: url }, (res) => {
      const chunks = [];
      res.on('data', (d) => chunks.push(d));
      res.on('end', () => resolve({ status: res.statusCode, headers: res.headers, body: Buffer.concat(chunks) }));
    }).on('error', reject);
  });
}

test('opencode-bundle 返回含 opencode.json 与 Install.bat 的 zip', async (t) => {
  const oc = fs.mkdtempSync(path.join(os.tmpdir(), 'dfoc-'));
  fs.writeFileSync(path.join(oc, 'opencode.json'), JSON.stringify({
    provider: { corp: { options: { baseURL: 'https://gw/v1', apiKey: 'K' }, models: { a: {}, b: {}, c: {} } } },
  }));
  const prev = process.env.DEVFLOW_OPENCODE_CONFIG;
  process.env.DEVFLOW_OPENCODE_CONFIG = oc;
  t.after(() => { if (prev === undefined) delete process.env.DEVFLOW_OPENCODE_CONFIG; else process.env.DEVFLOW_OPENCODE_CONFIG = prev; });

  const vault = tmpVault();
  vault.init('pw');
  const auth = tmpAuth();
  const mount = createLlmMount({ vault, auth, host: '127.0.0.1', port: 1234 });
  await mount.ready;
  const server = await startMount(mount);
  t.after(() => server.close());

  const tok = makeToken(auth);

  const r = await getBuffer(server, `/api/llm-admin/opencode-bundle?token=${tok.id}&pid=corp&model=a`);
  assert.equal(r.status, 200);
  assert.equal(r.headers['content-type'], 'application/zip');
  const entries = readZip(r.body);
  const names = entries.map((e) => e.name).sort();
  assert.deepEqual(names, ['Install.bat', 'opencode.json']);
  const cfg = JSON.parse(entries.find((e) => e.name === 'opencode.json').data.toString('utf8'));
  assert.deepEqual(Object.keys(cfg.provider['devflow-corp'].models), ['a']);
  const bat = entries.find((e) => e.name === 'Install.bat').data.toString('utf8');
  assert.match(bat, /\.config\\opencode/);
  assert.match(bat, /opencode\.json\.bak/);

  const rAll = await getBuffer(server, `/api/llm-admin/opencode-bundle?token=${tok.id}`);
  assert.equal(rAll.status, 200);
  const entriesAll = readZip(rAll.body);
  const cfgAll = JSON.parse(entriesAll.find((e) => e.name === 'opencode.json').data.toString('utf8'));
  assert.deepEqual(Object.keys(cfgAll.provider['devflow-corp'].models), ['a', 'b', 'c']);

  assert.equal((await getBuffer(server, '/api/llm-admin/opencode-bundle?token=nope&pid=corp')).status, 404);
  assert.equal((await getBuffer(server, `/api/llm-admin/opencode-bundle?token=${tok.id}&pid=nope&model=x`)).status, 404);
});

test('test-example 返回流式/非流式 curl；test-script 写 bat', async (t) => {
  const oc = fs.mkdtempSync(path.join(os.tmpdir(), 'dfoc-'));
  fs.writeFileSync(path.join(oc, 'opencode.json'), JSON.stringify({
    provider: { corp: { options: { baseURL: 'https://gw/v1', apiKey: 'K' }, models: { a: {}, b: {} } } },
  }));
  const prev = process.env.DEVFLOW_OPENCODE_CONFIG;
  process.env.DEVFLOW_OPENCODE_CONFIG = oc;
  const prevHome = process.env.DEVFLOW_DATA_HOME;
  process.env.DEVFLOW_DATA_HOME = fs.mkdtempSync(path.join(os.tmpdir(), 'dfhome-'));
  t.after(() => {
    if (prev === undefined) delete process.env.DEVFLOW_OPENCODE_CONFIG; else process.env.DEVFLOW_OPENCODE_CONFIG = prev;
    if (prevHome === undefined) delete process.env.DEVFLOW_DATA_HOME; else process.env.DEVFLOW_DATA_HOME = prevHome;
  });

  const vault = tmpVault();
  vault.init('pw');
  const auth = tmpAuth();
  const mount = createLlmMount({ vault, auth, host: '127.0.0.1', port: 1234 });
  await mount.ready;
  const server = await startMount(mount);
  t.after(() => server.close());
  const tok = makeToken(auth);

  const ex = JSON.parse((await jget(server, `/api/llm-admin/test-example?token=${tok.id}&pid=corp&model=a`)).body);
  assert.match(ex.nonStream, /chat\/completions/);
  assert.ok(ex.nonStream.includes(tok.jwt), 'curl 带真实 token');
  assert.match(ex.nonStream, /Authorization: Bearer/);
  assert.ok(!ex.nonStream.includes('\n'), '单行可直接执行');
  assert.ok(ex.stream.includes('\\"stream\\":true'));
  assert.match(ex.stream, /-N /);

  const r = await jpost(server, '/api/llm-admin/test-script', { token: tok.id, pid: 'corp', model: 'a', stream: true });
  assert.equal(r.status, 200);
  const p = JSON.parse(r.body).path;
  assert.ok(fs.existsSync(p));
  const bat = fs.readFileSync(p, 'utf8');
  assert.match(bat, /curl/);
  assert.match(bat, /pause/);

  assert.equal((await jget(server, '/api/llm-admin/test-example?token=nope&pid=corp&model=a')).status, 404);
  assert.equal((await jget(server, `/api/llm-admin/test-example?token=${tok.id}&pid=nope&model=a`)).status, 404);
});

test('opencode 配置 GET/POST：预设选择写盘、保留其余顶层键与非预设 provider', async (t) => {
  const oc = fs.mkdtempSync(path.join(os.tmpdir(), 'dfoc-'));
  fs.writeFileSync(path.join(oc, 'opencode.json'), JSON.stringify({
    agent: { a: {} },
    provider: {
      corp: { options: { baseURL: 'https://gw/v1', apiKey: 'K' }, models: { m1: {} } },
      deepseek: { options: { baseURL: 'old', apiKey: 'OLD' }, models: { 'deepseek-v4-flash': { name: 'Legacy' } } },
    },
    model: 'corp/m1',
  }));
  const vault = tmpVault();
  vault.init('pw');
  vault.lock();
  const mount = createLlmMount({ vault, auth: tmpAuth(), host: '127.0.0.1', port: 1234, opencodeDir: oc });
  await mount.ready;
  const server = await startMount(mount);
  t.after(() => server.close());

  const g = await jget(server, '/api/llm-admin/opencode');
  assert.equal(g.status, 200);
  assert.equal(JSON.parse(g.body).config.provider.corp.options.apiKey, 'K');

  const r = await jpost(server, '/api/llm-admin/opencode', {
    providers: [
      { id: 'deepseek', apiKey: '', models: ['deepseek-v4-flash', 'deepseek-v4-flash-vision-exp'] },
      { id: 'qwen', apiKey: '', models: ['qwen3-max'] },
    ],
    model: 'deepseek/deepseek-v4-flash',
  });
  assert.equal(r.status, 200);
  const body = JSON.parse(r.body);
  assert.deepEqual(body.skipped, ['qwen']);

  const saved = JSON.parse(fs.readFileSync(path.join(oc, 'opencode.json'), 'utf8'));
  assert.deepEqual(Object.keys(saved.provider).sort(), ['corp', 'deepseek']);
  assert.equal(saved.provider.corp.options.apiKey, 'K');
  assert.equal(saved.provider.deepseek.options.baseURL, 'https://api.deepseek.com/v1');
  assert.equal(saved.provider.deepseek.options.apiKey, 'OLD');
  assert.equal(saved.provider.deepseek.models['deepseek-v4-flash'].name, 'Legacy');
  assert.equal(saved.provider.deepseek.models['deepseek-v4-flash-vision-exp'].attachment, true);
  assert.equal(saved.model, 'deepseek/deepseek-v4-flash');
  assert.deepEqual(saved.agent, { a: {} });
});

test('opencode 配置 POST 非法体 400、坏文件 400', async (t) => {
  const oc = fs.mkdtempSync(path.join(os.tmpdir(), 'dfoc-'));
  fs.writeFileSync(path.join(oc, 'opencode.json'), '{ broken');
  const vault = tmpVault();
  vault.init('pw');
  const mount = createLlmMount({ vault, auth: tmpAuth(), host: '127.0.0.1', port: 1234, opencodeDir: oc });
  await mount.ready;
  const server = await startMount(mount);
  t.after(() => server.close());
  assert.equal((await jpost(server, '/api/llm-admin/opencode', { providers: 'x', model: '' })).status, 400);
  assert.equal((await jpost(server, '/api/llm-admin/opencode', { providers: [{ id: 'nope', models: [] }], model: '' })).status, 400);
  assert.equal((await jpost(server, '/api/llm-admin/opencode', { providers: [{ id: 'my-ai', models: [] }], model: '' })).status, 400);
});

test('opencode 配置 POST：写自定义 provider、按 remove 删除', async (t) => {
  const oc = fs.mkdtempSync(path.join(os.tmpdir(), 'dfoc-'));
  fs.writeFileSync(path.join(oc, 'opencode.json'), JSON.stringify({
    provider: {
      corp: { options: { baseURL: 'https://gw/v1', apiKey: 'K' }, models: { m1: {} } },
      dead: { options: { baseURL: 'https://dead/v1', apiKey: 'D' }, models: { x: {} } },
    },
    model: '',
  }));
  const vault = tmpVault();
  vault.init('pw');
  vault.lock();
  const mount = createLlmMount({ vault, auth: tmpAuth(), host: '127.0.0.1', port: 1234, opencodeDir: oc });
  await mount.ready;
  const server = await startMount(mount);
  t.after(() => server.close());

  const r = await jpost(server, '/api/llm-admin/opencode', {
    providers: [{ id: 'my-ai', name: 'MyAI', baseURL: 'https://my.ai/v1', apiKey: 'MK', models: ['my-model', 'my-vl'] }],
    remove: ['dead'],
    model: '',
  });
  assert.equal(r.status, 200);
  assert.deepEqual(JSON.parse(r.body).skipped, []);

  const saved = JSON.parse(fs.readFileSync(path.join(oc, 'opencode.json'), 'utf8'));
  assert.deepEqual(Object.keys(saved.provider).sort(), ['corp', 'my-ai']);
  assert.equal(saved.provider['my-ai'].name, 'MyAI');
  assert.equal(saved.provider['my-ai'].options.baseURL, 'https://my.ai/v1');
  assert.equal(saved.provider['my-ai'].options.apiKey, 'MK');
  assert.equal(saved.provider['my-ai'].models['my-vl'].attachment, true);
  assert.equal(saved.provider.corp.options.apiKey, 'K');
});
