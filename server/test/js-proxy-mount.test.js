import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { createVault } from '../llm-vault.js';
import { createAuth } from '../auth/store.js';
import { createLlmMount } from '../proxy/llm-mount.js';

function tmpDir(prefix) { return fs.mkdtempSync(path.join(os.tmpdir(), prefix)); }
function jget(server, url) {
  return new Promise((resolve, reject) => {
    http.get({ host: '127.0.0.1', port: server.address().port, path: url }, (res) => {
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
      res.on('end', () => resolve({ status: res.statusCode, body: b }));
    });
    req.on('error', reject);
    req.end(data);
  });
}

test('JS 代理供应商：网页读取接口列表、保存配置、中转请求与客户端配置', async (t) => {
  const oc = tmpDir('df-jsproxy-oc-');
  const customPlugins = tmpDir('df-jsproxy-pl-');
  const defaultPlugins = tmpDir('df-jsproxy-def-');
  fs.writeFileSync(path.join(defaultPlugins, 'default.mjs'), `
export default {
  name: 'js-default',
  priority: 5,
  providerName: () => 'JS代理',
  models: () => ({ chat: ['m1', 'm2'], embedding: ['e1'] }),
  endpoints: [
    { type: 'chat', method: 'POST', path: '/v1/chat/completions' },
    { type: 'embedding', method: 'POST', path: '/v1/embeddings' },
  ],
  async proxy(ctx) {
    ctx.send(200, { 'content-type': 'application/json; charset=utf-8' }, {
      ok: true, providerId: ctx.providerId, model: ctx.model, modelType: ctx.modelType,
    });
  },
};
`, 'utf8');

  const prev = process.env.DEVFLOW_OPENCODE_CONFIG;
  process.env.DEVFLOW_OPENCODE_CONFIG = oc;
  t.after(() => {
    if (prev === undefined) delete process.env.DEVFLOW_OPENCODE_CONFIG;
    else process.env.DEVFLOW_OPENCODE_CONFIG = prev;
  });

  const vault = createVault({ file: path.join(tmpDir('df-jsproxy-vault-'), 'llm.vault.json') });
  vault.init('pw');
  const auth = createAuth({ dir: path.join(tmpDir('df-jsproxy-auth-'), 'auth') });
  auth.createUser({ employeeId: 'E1' });
  const tok = auth.issueToken('E1');
  const mount = createLlmMount({
    vault, auth, host: '127.0.0.1', port: 1234, opencodeDir: oc,
    pluginsDir: customPlugins, defaultPluginsDir: defaultPlugins,
  });
  await mount.ready;
  const server = http.createServer((req, res) => { const url = new URL(req.url, 'http://x'); mount(req, res, url); });
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  t.after(() => server.close());

  const ocFile = JSON.parse((await jget(server, '/api/llm-admin/opencode')).body);
  assert.deepEqual(ocFile.jsProxyEndpoints.map((e) => e.path), ['/v1/chat/completions', '/v1/embeddings']);
  assert.deepEqual(ocFile.jsProxyEndpoints[0].models, ['m1', 'm2']);
  assert.deepEqual(ocFile.jsProxyModels, { chat: ['m1', 'm2'], embedding: ['e1'] });
  assert.equal(ocFile.jsProxyName, 'JS代理');
  assert.equal('jsProxyNames' in ocFile, false);
  assert.equal('jsProxyModelsByProvider' in ocFile, false);
  assert.equal('jsProxyEndpointsByProvider' in ocFile, false);

  const saved = await jpost(server, '/api/llm-admin/opencode', {
    providers: [{ id: 'myjs', name: 'My JS', jsProxy: true, apiKey: '', baseURL: '', models: [] }],
    remove: [],
    model: '',
  });
  assert.equal(saved.status, 200);
  assert.deepEqual(JSON.parse(saved.body).skipped, []);
  const disk = JSON.parse(fs.readFileSync(path.join(oc, 'opencode.json'), 'utf8'));
  assert.equal(disk.provider.myjs.options.jsProxy, true);
  assert.equal(disk.provider.myjs.options.baseURL, undefined);
  assert.equal(disk.provider.myjs.name, 'JS代理');
  assert.deepEqual(Object.keys(disk.provider.myjs.models), ['m1', 'm2', 'e1']);

  const st = JSON.parse((await jget(server, '/api/llm-admin/status')).body);
  const p = st.providers.find((x) => x.id === 'myjs');
  assert.equal(p.jsProxy, true);
  assert.equal(p.name, 'JS代理');
  assert.deepEqual(p.models, ['m1', 'm2', 'e1']);
  assert.equal(p.basePath, '/v1');
  assert.equal(st.jsProxyEndpoints.length, 2);
  assert.deepEqual(st.jsProxyModels, { chat: ['m1', 'm2'], embedding: ['e1'] });
  const ocAfter = JSON.parse((await jget(server, '/api/llm-admin/opencode')).body);
  assert.equal(ocAfter.jsProxyName, 'JS代理');
  assert.equal('jsProxyNames' in ocAfter, false);
  const epRes = JSON.parse((await jget(server, '/api/llm-admin/js-proxy?provider=myjs')).body);
  assert.equal(epRes.endpoints[0].type, 'chat');
  assert.deepEqual(epRes.endpoints[0].models, ['m1', 'm2']);
  assert.deepEqual(epRes.models, { chat: ['m1', 'm2'], embedding: ['e1'] });

  const relay = await jpost(server, '/api/llm/myjs/v1/chat/completions', { model: 'm1' }, { Authorization: `Bearer ${tok.jwt}` });
  assert.equal(relay.status, 200);
  assert.deepEqual(JSON.parse(relay.body), { ok: true, providerId: 'myjs', model: 'm1', modelType: 'chat' });

  const cfg = JSON.parse((await jget(server, `/api/llm-admin/opencode-config?token=${tok.id}&pid=myjs&model=m1`)).body);
  const parsed = JSON.parse(cfg.config);
  assert.equal(parsed.provider['devflow-myjs'].options.baseURL, 'http://127.0.0.1:1234/api/llm/myjs/v1');
  assert.deepEqual(Object.keys(parsed.provider['devflow-myjs'].models), ['m1']);

  // 顶层 model 指向 JS代理 本身时，写入本机 opencode.json 会改指生成的 devflow-* 客户端条目
  const withBrokenModel = JSON.parse(fs.readFileSync(path.join(oc, 'opencode.json'), 'utf8'));
  withBrokenModel.model = 'myjs/m1';
  fs.writeFileSync(path.join(oc, 'opencode.json'), JSON.stringify(withBrokenModel, null, 2), 'utf8');
  const applied = await jpost(server, '/api/llm-admin/opencode-apply', { token: tok.id, providers: [{ id: 'myjs', models: ['m1'] }] });
  assert.equal(applied.status, 200);
  const afterApply = JSON.parse(fs.readFileSync(path.join(oc, 'opencode.json'), 'utf8'));
  assert.equal(afterApply.model, 'devflow-myjs/m1');
  assert.equal(afterApply.provider['devflow-myjs'].options.baseURL, 'http://127.0.0.1:1234/api/llm/myjs/v1');
});
