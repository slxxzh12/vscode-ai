import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { createVault } from '../llm-vault.js';
import { createAuth } from '../auth/store.js';
import { createLlmMount } from '../proxy/llm-mount.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const repoRoot = path.resolve(__dirname, '..', '..');
const defaultPluginsDir = path.join(repoRoot, 'demo_plugins', 'llm_proxy');

function tmpDir(prefix) { return fs.mkdtempSync(path.join(os.tmpdir(), prefix)); }

function jget(server, url, headers = {}) {
  return new Promise((resolve, reject) => {
    http.get({ host: '127.0.0.1', port: server.address().port, path: url, headers }, (res) => {
      let b = '';
      res.on('data', (d) => { b += d; });
      res.on('end', () => resolve({ status: res.statusCode, body: b }));
    }).on('error', reject);
  });
}
function jpost(server, url, obj, headers = {}) {
  return new Promise((resolve, reject) => {
    const data = JSON.stringify(obj);
    const req = http.request({
      host: '127.0.0.1',
      port: server.address().port,
      path: url,
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'Content-Length': Buffer.byteLength(data), ...headers },
    }, (res) => {
      let b = '';
      res.on('data', (d) => { b += d; });
      res.on('end', () => resolve({ status: res.statusCode, body: b, headers: res.headers }));
    });
    req.on('error', reject);
    req.end(data);
  });
}

test('default.mjs 从 .env 读取上游配置：展示、转发、流式透传，重载后生效', async (t) => {
  const upstreamHits = [];
  const upstream = http.createServer((req, res) => {
    const chunks = [];
    req.on('data', (c) => chunks.push(c));
    req.on('end', () => {
      const raw = Buffer.concat(chunks).toString('utf8');
      let json = null;
      try { json = JSON.parse(raw || '{}'); } catch { json = null; }
      upstreamHits.push({ path: req.url, auth: req.headers.authorization || '', body: json });
      if (json && json.stream === true) {
        res.writeHead(200, { 'Content-Type': 'text/event-stream', 'Cache-Control': 'no-cache' });
        res.write('data: {"cho"');
        res.write('ice":"hi"}\n\n');
        res.write('data: [DONE]\n\n');
        res.end();
        return;
      }
      res.writeHead(200, { 'Content-Type': 'application/json; charset=utf-8' });
      res.end(JSON.stringify({ ok: true, model: json && json.model, auth: req.headers.authorization || '' }));
    });
  });
  await new Promise((r) => upstream.listen(0, '127.0.0.1', r));
  t.after(() => upstream.close());
  const upstreamPort = upstream.address().port;

  const work = tmpDir('df-llm-env-');
  const envFile = path.join(work, 'llm_proxy.env');
  const writeEnv = (name) => fs.writeFileSync(envFile, [
    `LLM_PROXY_NAME=${name}`,
    `LLM_PROXY_BASE_URL=http://127.0.0.1:${upstreamPort}/v1`,
    'LLM_PROXY_API_KEY=sk-test-env-key',
    'LLM_PROXY_MODELS=m1,m2',
    'LLM_PROXY_AUTH_MODE=bearer',
    '',
  ].join('\n'), 'utf8');
  writeEnv('My .env JS');

  const prevEnv = process.env.DEVFLOW_LLM_PROXY_ENV;
  process.env.DEVFLOW_LLM_PROXY_ENV = envFile;
  const oc = tmpDir('df-llm-env-oc-');
  const prevOc = process.env.DEVFLOW_OPENCODE_CONFIG;
  process.env.DEVFLOW_OPENCODE_CONFIG = oc;
  t.after(() => {
    if (prevEnv === undefined) delete process.env.DEVFLOW_LLM_PROXY_ENV;
    else process.env.DEVFLOW_LLM_PROXY_ENV = prevEnv;
    if (prevOc === undefined) delete process.env.DEVFLOW_OPENCODE_CONFIG;
    else process.env.DEVFLOW_OPENCODE_CONFIG = prevOc;
  });

  const vault = createVault({ file: path.join(tmpDir('df-llm-env-vault-'), 'llm.vault.json') });
  vault.init('pw');
  const auth = createAuth({ dir: path.join(tmpDir('df-llm-env-auth-'), 'auth') });
  auth.createUser({ employeeId: 'E1' });
  const tok = auth.issueToken('E1');
  const mount = createLlmMount({
    vault, auth, host: '127.0.0.1', port: 1234, opencodeDir: oc,
    pluginsDir: tmpDir('df-llm-env-pl-'), defaultPluginsDir,
  });
  await mount.ready;
  const server = http.createServer((req, res) => { const url = new URL(req.url, 'http://x'); mount(req, res, url); });
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  t.after(() => server.close());

  const ocFile = JSON.parse((await jget(server, '/api/llm-admin/opencode')).body);
  assert.equal(ocFile.jsProxyName, 'My .env JS');
  assert.deepEqual(ocFile.jsProxyModels, { chat: ['m1', 'm2'] });
  assert.equal(ocFile.jsProxyEndpoints[0].path, '/v1/chat/completions');

  const saved = await jpost(server, '/api/llm-admin/opencode', {
    providers: [{ id: 'myjs', name: 'My .env JS', jsProxy: true, apiKey: '', baseURL: '', models: [] }],
    remove: [],
    model: '',
  });
  assert.equal(saved.status, 200);
  const disk = JSON.parse(fs.readFileSync(path.join(oc, 'opencode.json'), 'utf8'));
  assert.equal(disk.provider.myjs.options.jsProxy, true);
  assert.deepEqual(Object.keys(disk.provider.myjs.models), ['m1', 'm2']);

  const relay = await jpost(server, '/api/llm/myjs/v1/chat/completions', {
    model: 'm1',
    messages: [{ role: 'user', content: '你好，这是 .env 测试' }],
  }, { Authorization: `Bearer ${tok.jwt}` });
  assert.equal(relay.status, 200);
  const relayJson = JSON.parse(relay.body);
  assert.equal(relayJson.ok, true);
  assert.equal(relayJson.model, 'm1');
  assert.equal(upstreamHits[0].path, '/v1/chat/completions');
  assert.equal(upstreamHits[0].auth, 'Bearer sk-test-env-key');

  const streamRes = await jpost(server, '/api/llm/myjs/v1/chat/completions', {
    model: 'm2', stream: true, messages: [{ role: 'user', content: 'hi stream' }],
  }, { Authorization: `Bearer ${tok.jwt}` });
  assert.equal(streamRes.status, 200);
  assert.match(streamRes.body, /data: \{"cho"ice":"hi"\}/);
  assert.match(streamRes.body, /\[DONE\]/);

  writeEnv('Reloaded .env JS');
  const reloaded = await jpost(server, '/api/llm-admin/plugins/reload', {});
  assert.equal(reloaded.status, 200);
  const ocAfter = JSON.parse((await jget(server, '/api/llm-admin/opencode')).body);
  assert.equal(ocAfter.jsProxyName, 'Reloaded .env JS');
});
