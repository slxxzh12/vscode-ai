import { test } from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import {
  normalizeEndpoints, normalizeModels, resolveJsProxyEndpoints, resolveJsProxyModels, resolveJsProxyProviderName,
  modelsList, attachEndpointModels, endpointsModels, matchEndpoint, chatBasePath, forwardUpstream,
} from '../proxy/js-proxy.js';
import { createProxyHandler } from '../proxy/llm-proxy.js';

test('JS 代理 endpoints 规范化、模型汇总、接口匹配与 chat basePath', () => {
  const eps = normalizeEndpoints([
    { type: 'chat', method: 'post', path: '/v1/chat/completions/', models: ['m1', { id: 'm2' }] },
    { path: 'v1/embeddings', models: ['e1'] },
    'bad',
  ]);
  assert.deepEqual(eps, [
    { type: 'chat', method: 'POST', path: '/v1/chat/completions', models: ['m1', 'm2'] },
    { type: 'chat', method: '', path: '/v1/embeddings', models: ['e1'] },
  ]);
  assert.deepEqual(endpointsModels(eps), ['m1', 'm2', 'e1']);
  assert.equal(matchEndpoint(eps, 'POST', '/v1/chat/completions').models[0], 'm1');
  assert.equal(matchEndpoint(eps, 'GET', '/v1/chat/completions'), null);
  assert.equal(matchEndpoint(eps, 'GET', '/v1/embeddings').path, '/v1/embeddings');
  assert.equal(chatBasePath(eps), '/v1');
});

test('JS 代理模型统一从插件 models 函数按类型分组获取', () => {
  const plugin = {
    name: 'js-models',
    endpoints: [
      { type: 'chat', method: 'POST', path: '/v1/chat/completions' },
      { type: 'embedding', method: 'POST', path: '/v1/embeddings' },
    ],
    models(providerId) {
      return {
        chat: [`${providerId}-m1`, { id: 'm2' }, 'm2'],
        embedding: ['e1'],
        image: ['img1'],
      };
    },
    proxy() {},
  };
  const grouped = resolveJsProxyModels([plugin], 'p1');
  assert.deepEqual(grouped, { chat: ['p1-m1', 'm2'], embedding: ['e1'], image: ['img1'] });
  assert.deepEqual(modelsList(grouped), ['p1-m1', 'm2', 'e1', 'img1']);
  const eps = attachEndpointModels(resolveJsProxyEndpoints([plugin], 'p1'), grouped);
  assert.deepEqual(eps.map((e) => e.models), [['p1-m1', 'm2'], ['e1']]);
  assert.deepEqual(normalizeModels({ chat: [' a ', 'a', ''], bad: 'x' }), { chat: ['a'] });
});

test('JS 代理名称从插件 providerName 读取', () => {
  assert.equal(resolveJsProxyProviderName([{ proxy() {}, providerName: 'A' }], 'p1'), 'A');
  assert.equal(resolveJsProxyProviderName([{ proxy() {}, providerName: (id) => `P-${id}` }], 'p2'), 'P-p2');
  assert.equal(resolveJsProxyProviderName([{ proxy() {}, providerName: () => '' }], 'p1'), '');
});

test('插件未导出 models 函数时回落 endpoints[].models', () => {
  const plugin = {
    name: 'js-legacy',
    endpoints: [
      { type: 'chat', method: 'POST', path: '/v1/chat/completions', models: ['m1', 'm2'] },
      { type: 'embedding', method: 'POST', path: '/v1/embeddings', models: ['e1'] },
    ],
    proxy() {},
  };
  assert.deepEqual(resolveJsProxyModels([plugin]), { chat: ['m1', 'm2'], embedding: ['e1'] });
});

test('forwardUpstream 流式透传上游响应', async (t) => {
  let seen = null;
  const upstream = http.createServer((req, res) => {
    const chunks = [];
    req.on('data', (c) => chunks.push(c));
    req.on('end', () => {
      seen = { method: req.method, url: req.url, body: Buffer.concat(chunks).toString('utf8'), auth: req.headers['x-up-key'] };
      res.writeHead(200, { 'content-type': 'text/event-stream' });
      res.write('data: a\n\n');
      setTimeout(() => { res.end('data: b\n\n'); }, 20);
    });
  });
  await new Promise((r) => upstream.listen(0, '127.0.0.1', r));
  t.after(() => upstream.close());
  const upUrl = `http://127.0.0.1:${upstream.address().port}/v1/chat/completions?x=1`;

  const front = http.createServer((req, res) => {
    const chunks = [];
    req.on('data', (c) => chunks.push(c));
    req.on('end', async () => {
      await forwardUpstream({
        res,
        url: upUrl,
        method: 'POST',
        headers: { 'content-type': 'application/json', 'x-up-key': 'UK' },
        body: Buffer.concat(chunks),
      });
    });
  });
  await new Promise((r) => front.listen(0, '127.0.0.1', r));
  t.after(() => front.close());

  const r = await fetch(`http://127.0.0.1:${front.address().port}/`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: '{"model":"m1"}',
  });
  assert.equal(r.status, 200);
  assert.match(r.headers.get('content-type'), /text\/event-stream/);
  assert.equal(await r.text(), 'data: a\n\ndata: b\n\n');
  assert.deepEqual(seen, { method: 'POST', url: '/v1/chat/completions?x=1', body: '{"model":"m1"}', auth: 'UK' });
});

test('JS 代理供应商：共用插件按 providerId/接口处理请求、流式转发并记录访问日志', async (t) => {
  const upstream = http.createServer((req, res) => {
    res.writeHead(200, { 'content-type': 'text/event-stream' });
    res.write(`data: ${req.url}\n\n`);
    setTimeout(() => res.end('data: end\n\n'), 10);
  });
  await new Promise((r) => upstream.listen(0, '127.0.0.1', r));
  t.after(() => upstream.close());
  const upBase = `http://127.0.0.1:${upstream.address().port}`;

  const captured = [];
  const plugin = {
    name: 'js-default',
    priority: 100,
    endpoints: [{ type: 'chat', method: 'POST', path: '/v1/chat/completions', models: ['m1', 'm2'] }],
    async proxy(ctx) {
      captured.push({
        providerId: ctx.providerId,
        path: ctx.path,
        type: ctx.endpoint && ctx.endpoint.type,
        modelType: ctx.modelType,
        model: ctx.model,
        userId: ctx.user && ctx.user.employeeId,
      });
      const json = { ...ctx.json, seenByJs: true };
      return ctx.forward(`${upBase}${ctx.path}${ctx.query ? `?${ctx.query}` : ''}`, {
        method: ctx.method,
        headers: { 'content-type': 'application/json', 'x-from-js': ctx.providerId },
        body: Buffer.from(JSON.stringify(json), 'utf8'),
      });
    },
  };
  const auth = { verify: (tk) => (tk === 'tok' ? { employeeId: 'E1' } : null) };
  const getProvider = (id) => (id === 'myjs' ? { id, name: 'My JS', baseURL: '', apiKey: '', models: [], jsProxy: true } : null);
  const entries = [];
  const accessLog = { log: (e) => entries.push(e) };
  const handler = createProxyHandler({ auth, getProvider, isEnabled: () => true, plugins: [plugin], logger: { warn() {} }, accessLog });
  const front = http.createServer((req, res) => {
    const url = new URL(req.url, 'http://x');
    const m = url.pathname.match(/^\/api\/llm\/([^/]+)(\/.*)?$/);
    if (!m) { res.writeHead(404); res.end(); return; }
    handler(req, res, { providerId: decodeURIComponent(m[1]), rest: m[2] || '/', query: url.search.replace(/^\?/, '') });
  });
  await new Promise((r) => front.listen(0, '127.0.0.1', r));
  t.after(() => front.close());

  const body = JSON.stringify({ model: 'm1', messages: [{ role: 'user', content: 'hi' }], stream: true });
  const r = await fetch(`http://127.0.0.1:${front.address().port}/api/llm/myjs/v1/chat/completions?k=1`, {
    method: 'POST',
    headers: { authorization: 'Bearer tok', 'content-type': 'application/json' },
    body,
  });
  assert.equal(r.status, 200);
  assert.equal(await r.text(), 'data: /v1/chat/completions?k=1\n\ndata: end\n\n');
  assert.deepEqual(captured[0], {
    providerId: 'myjs',
    path: '/v1/chat/completions',
    type: 'chat',
    modelType: 'chat',
    model: 'm1',
    userId: 'E1',
  });
  for (let i = 0; i < 50 && !entries.length; i += 1) await new Promise((res) => setTimeout(res, 10));
  assert.equal(entries.length, 1);
  assert.equal(entries[0].proxy, 'llm');
  assert.equal(entries[0].url, '/api/llm/myjs/v1/chat/completions?k=1');
  assert.equal(entries[0].userId, 'E1');
  assert.equal(entries[0].status, 200);
  assert.equal(entries[0].reqBytes, Buffer.byteLength(body));
  assert.ok(entries[0].respBytes > 0);
  assert.equal(entries[0].providerId, 'myjs');
  assert.ok(entries[0].durationMs >= 0);
});

test('JS 代理供应商缺少 proxy 插件时返回 502', async (t) => {
  const auth = { verify: () => ({ employeeId: 'E1' }) };
  const handler = createProxyHandler({
    auth,
    getProvider: (id) => ({ id, name: 'x', baseURL: '', apiKey: '', models: [], jsProxy: true }),
    isEnabled: () => true,
    plugins: [],
    logger: { warn() {} },
  });
  const front = http.createServer((req, res) => handler(req, res, { providerId: 'p', rest: req.url, query: '' }));
  await new Promise((r) => front.listen(0, '127.0.0.1', r));
  t.after(() => front.close());
  const r = await fetch(`http://127.0.0.1:${front.address().port}/v1/chat/completions`, {
    method: 'POST',
    headers: { authorization: 'Bearer x', 'content-type': 'application/json' },
    body: '{}',
  });
  assert.equal(r.status, 502);
  assert.equal((await r.json()).error, 'js-proxy-unavailable');
});
