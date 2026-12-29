import { test } from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import { resolveTarget, extractToken, injectUpstreamAuth, createProxyHandler } from '../proxy/llm-proxy.js';
import { createCache } from '../proxy/llm-cache.js';

test('resolveTarget 拼接 basePath（缺失则补、已含则用）', () => {
  assert.equal(resolveTarget('https://gw/v1', '/chat', '?a=1').toString(), 'https://gw/v1/chat?a=1');
  assert.equal(resolveTarget('https://gw/v1', '/v1/chat', '').toString(), 'https://gw/v1/chat');
  assert.equal(resolveTarget('https://gw', '/chat', '').toString(), 'https://gw/chat');
});

test('extractToken 支持 Bearer 与 x-api-key', () => {
  assert.equal(extractToken({ authorization: 'Bearer abc' }), 'abc');
  assert.equal(extractToken({ 'x-api-key': 'k' }), 'k');
  assert.equal(extractToken({}), '');
});

test('injectUpstreamAuth 覆盖鉴权头', () => {
  const h = injectUpstreamAuth({ authorization: 'Bearer client', 'x-api-key': 'client', 'content-type': 'application/json', host: 'x' }, 'UP');
  assert.equal(h.authorization, 'Bearer UP');
  assert.equal(h['x-api-key'], 'UP');
  assert.equal(h['content-type'], 'application/json');
  assert.equal(h.host, undefined);
});

test('createProxyHandler 校验 JWT 并透传上游', async (t) => {
  const upstream = http.createServer((req, res) => {
    res.writeHead(200, { 'Content-Type': 'application/json' });
    res.end(JSON.stringify({ got: req.headers['x-api-key'], path: req.url }));
  });
  await new Promise((r) => upstream.listen(0, '127.0.0.1', r));
  t.after(() => upstream.close());
  const baseURL = `http://127.0.0.1:${upstream.address().port}/v1`;

  const auth = { verify: (t) => (t === 'valid-token' ? { employeeId: 'e' } : null) };
  const handler = createProxyHandler({ auth, getProvider: () => ({ baseURL, apiKey: 'UPKEY' }), isEnabled: () => true });
  const token = 'valid-token';

  const front = http.createServer((req, res) => handler(req, res, { providerId: 'corp', rest: req.url, query: '' }));
  await new Promise((r) => front.listen(0, '127.0.0.1', r));
  t.after(() => front.close());

  const r = await fetch(`http://127.0.0.1:${front.address().port}/chat/completions`, {
    method: 'POST', headers: { authorization: `Bearer ${token}`, 'content-type': 'application/json' }, body: '{}',
  });
  assert.equal(r.status, 200);
  const j = await r.json();
  assert.equal(j.got, 'UPKEY');
  assert.equal(j.path, '/v1/chat/completions');
});

test('createProxyHandler 用统一 auth 校验 token：停用/撤销后立即 401', async (t) => {
  const upstream = http.createServer((req, res) => {
    res.writeHead(200, { 'Content-Type': 'application/json' });
    res.end('{}');
  });
  await new Promise((r) => upstream.listen(0, '127.0.0.1', r));
  t.after(() => upstream.close());
  const baseURL = `http://127.0.0.1:${upstream.address().port}/v1`;

  const { createAuth } = await import('../auth/store.js');
  const fs = await import('node:fs');
  const os = await import('node:os');
  const path = await import('node:path');
  const auth = createAuth({ dir: path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'dfauth-proxy-')), 'auth') });
  auth.createUser({ employeeId: 'E1' });
  const tok = auth.issueToken('E1');

  const handler = createProxyHandler({ auth, getProvider: () => ({ baseURL, apiKey: 'UP' }), isEnabled: () => true });
  const front = http.createServer((req, res) => handler(req, res, { providerId: 'corp', rest: req.url, query: '' }));
  await new Promise((r) => front.listen(0, '127.0.0.1', r));
  t.after(() => front.close());
  const url = `http://127.0.0.1:${front.address().port}/chat`;
  const opts = { method: 'POST', headers: { authorization: `Bearer ${tok.jwt}`, 'content-type': 'application/json' }, body: '{}' };

  assert.equal((await fetch(url, opts)).status, 200);
  auth.setEnabled('E1', false);
  assert.equal((await fetch(url, opts)).status, 401);
  auth.setEnabled('E1', true);
  assert.equal((await fetch(url, opts)).status, 200);
  auth.revokeUser('E1', true);
  assert.equal((await fetch(url, opts)).status, 401);
});

test('createProxyHandler 停用时 404', async () => {
  const handler = createProxyHandler({ auth: { verify: () => null }, getProvider: () => ({ baseURL: 'http://x/v1', apiKey: '' }), isEnabled: () => false });
  const fakeRes = { code: 0, writeHead(c) { this.code = c; }, end() {} };
  await handler({ method: 'GET', headers: {}, pipe() {} }, fakeRes, { providerId: 'corp', rest: '/x', query: '' });
  assert.equal(fakeRes.code, 404);
});

async function startProxy({ auth, getProvider, isEnabled, cache, plugins }) {
  const handler = createProxyHandler({ auth, getProvider, isEnabled, cache, plugins, logger: { warn() {} } });
  const front = http.createServer((req, res) => {
    const u = new URL(req.url, 'http://x');
    handler(req, res, { providerId: 'corp', rest: u.pathname, query: u.search.replace(/^\?/, '') });
  });
  await new Promise((r) => front.listen(0, '127.0.0.1', r));
  return front;
}

test('非流式同 body 二次请求命中缓存', async (t) => {
  let calls = 0;
  const upstream = http.createServer((req, res) => {
    calls += 1;
    let b = '';
    req.on('data', (c) => (b += c));
    req.on('end', () => { res.writeHead(200, { 'Content-Type': 'application/json' }); res.end(JSON.stringify({ n: calls, body: b })); });
  });
  await new Promise((r) => upstream.listen(0, '127.0.0.1', r));
  t.after(() => upstream.close());
  const baseURL = `http://127.0.0.1:${upstream.address().port}/v1`;
  const auth = { verify: (t) => (t === 'valid-token' ? { employeeId: 'e' } : null) };
  const front = await startProxy({ auth, getProvider: () => ({ baseURL, apiKey: 'UP' }), isEnabled: () => true, cache: createCache() });
  t.after(() => front.close());
  const token = 'valid-token';
  const url = `http://127.0.0.1:${front.address().port}/chat`;
  const opts = { method: 'POST', headers: { authorization: `Bearer ${token}`, 'content-type': 'application/json' }, body: '{"model":"m"}' };
  const r1 = await fetch(url, opts);
  assert.equal(r1.headers.get('x-devflow-cache'), null);
  assert.equal((await r1.json()).n, 1);
  const r2 = await fetch(url, opts);
  assert.equal(r2.headers.get('x-devflow-cache'), 'HIT');
  assert.equal((await r2.json()).n, 1);
  assert.equal(calls, 1);
});

test('流式请求不缓冲、不缓存、不跑 onResponse', async (t) => {
  let calls = 0;
  const upstream = http.createServer((req, res) => {
    calls += 1;
    res.writeHead(200, { 'Content-Type': 'text/event-stream' });
    res.write('data: 1\n\n');
    res.end('data: 2\n\n');
  });
  await new Promise((r) => upstream.listen(0, '127.0.0.1', r));
  t.after(() => upstream.close());
  const baseURL = `http://127.0.0.1:${upstream.address().port}/v1`;
  const auth = { verify: (t) => (t === 'valid-token' ? { employeeId: 'e' } : null) };
  let onResp = 0;
  const plugins = [{ name: 'r', onResponse: () => { onResp += 1; } }];
  const front = await startProxy({ auth, getProvider: () => ({ baseURL, apiKey: 'UP' }), isEnabled: () => true, cache: createCache(), plugins });
  t.after(() => front.close());
  const token = 'valid-token';
  const url = `http://127.0.0.1:${front.address().port}/chat`;
  const opts = { method: 'POST', headers: { authorization: `Bearer ${token}`, 'content-type': 'application/json' }, body: '{"stream":true}' };
  const r1 = await fetch(url, opts);
  assert.equal(r1.headers.get('x-devflow-cache'), null);
  await r1.text();
  const r2 = await fetch(url, opts);
  await r2.text();
  assert.equal(calls, 2);
  assert.equal(onResp, 0);
});

test('onCacheKey 返回 null 绕过缓存', async (t) => {
  let calls = 0;
  const upstream = http.createServer((req, res) => {
    calls += 1;
    req.on('data', () => {});
    req.on('end', () => { res.writeHead(200, { 'Content-Type': 'application/json' }); res.end('{}'); });
  });
  await new Promise((r) => upstream.listen(0, '127.0.0.1', r));
  t.after(() => upstream.close());
  const baseURL = `http://127.0.0.1:${upstream.address().port}/v1`;
  const auth = { verify: (t) => (t === 'valid-token' ? { employeeId: 'e' } : null) };
  const plugins = [{ name: 'k', onCacheKey: () => null }];
  const front = await startProxy({ auth, getProvider: () => ({ baseURL, apiKey: 'UP' }), isEnabled: () => true, cache: createCache(), plugins });
  t.after(() => front.close());
  const token = 'valid-token';
  const url = `http://127.0.0.1:${front.address().port}/chat`;
  const opts = { method: 'POST', headers: { authorization: `Bearer ${token}`, 'content-type': 'application/json' }, body: '{"model":"m"}' };
  await (await fetch(url, opts)).text();
  const r2 = await fetch(url, opts);
  assert.equal(r2.headers.get('x-devflow-cache'), null);
  await r2.text();
  assert.equal(calls, 2);
});

test('onUpstream 可自定义上游请求头并拿到 upstreamKey', async (t) => {
  let seen = {};
  const upstream = http.createServer((req, res) => {
    seen = req.headers;
    req.on('data', () => {});
    req.on('end', () => { res.writeHead(200, { 'Content-Type': 'application/json' }); res.end('{}'); });
  });
  await new Promise((r) => upstream.listen(0, '127.0.0.1', r));
  t.after(() => upstream.close());
  const baseURL = `http://127.0.0.1:${upstream.address().port}/v1`;
  const auth = { verify: (tok) => (tok === 'valid-token' ? { employeeId: 'e' } : null) };
  const plugins = [{ name: 'up', onUpstream: (ctx) => { ctx.headers['x-custom-auth'] = ctx.upstreamKey; ctx.headers.authorization = `Custom ${ctx.upstreamKey}`; } }];
  const front = await startProxy({ auth, getProvider: () => ({ baseURL, apiKey: 'UPKEY' }), isEnabled: () => true, cache: createCache(), plugins });
  t.after(() => front.close());
  const url = `http://127.0.0.1:${front.address().port}/chat`;
  const r = await fetch(url, { method: 'POST', headers: { authorization: 'Bearer valid-token', 'content-type': 'application/json' }, body: '{"model":"m"}' });
  await r.text();
  assert.equal(seen['x-custom-auth'], 'UPKEY');
  assert.equal(seen.authorization, 'Custom UPKEY');
});

test('流式请求同样执行请求转换，并支持 onStreamResponse / onStreamChunk 与 ctx.target 重定向', async (t) => {
  let seen = {};
  let seenBody = '';
  const upstream = http.createServer((req, res) => {
    seen = { headers: req.headers, url: req.url };
    req.on('data', (c) => { seenBody += c; });
    req.on('end', () => {
      res.writeHead(200, { 'Content-Type': 'text/event-stream' });
      res.write('data: 1\n\n');
      res.end('data: 2\n\n');
    });
  });
  await new Promise((r) => upstream.listen(0, '127.0.0.1', r));
  t.after(() => upstream.close());
  const upPort = upstream.address().port;
  const baseURL = 'http://127.0.0.1:1/v1';   // 被 onUpstream 的 ctx.target 覆盖
  const auth = { verify: (tok) => (tok === 'valid-token' ? { employeeId: 'e' } : null) };
  const plugins = [{
    name: 'stream-all',
    onRequest(ctx) {
      ctx.headers['x-req-hook'] = 'yes';
      if (ctx.json) ctx.setJson({ ...ctx.json, marker: 'changed' });
    },
    onUpstream(ctx) {
      ctx.headers['x-up-hook'] = ctx.upstreamKey;
      ctx.target = `http://127.0.0.1:${upPort}/redirected/chat`;
    },
    onStreamResponse(ctx) {
      ctx.headers['x-stream-hook'] = 'yes';
    },
    onStreamChunk(ctx) {
      ctx.chunk = Buffer.from(ctx.chunk.toString('utf8').replace('1', 'ONE'), 'utf8');
    },
  }];
  const front = await startProxy({ auth, getProvider: () => ({ baseURL, apiKey: 'UPKEY' }), isEnabled: () => true, cache: createCache(), plugins });
  t.after(() => front.close());
  const url = `http://127.0.0.1:${front.address().port}/chat`;
  const r = await fetch(url, { method: 'POST', headers: { authorization: 'Bearer valid-token', 'content-type': 'application/json' }, body: '{"model":"m","stream":true}' });
  assert.equal(r.status, 200);
  assert.equal(r.headers.get('x-stream-hook'), 'yes');
  const text = await r.text();
  assert.match(text, /ONE/);
  assert.match(text, /data: 2/);
  assert.equal(seen.url, '/redirected/chat');
  assert.equal(seen.headers['x-req-hook'], 'yes');
  assert.equal(seen.headers['x-up-hook'], 'UPKEY');
  assert.equal(JSON.parse(seenBody).marker, 'changed');
  assert.equal(JSON.parse(seenBody).stream, true);
});

test('onRequest 可改写 providerId 实现按内容路由', async (t) => {
  const hits = [];
  const mk = (name) => http.createServer((req, res) => {
    hits.push(name);
    req.on('data', () => {});
    req.on('end', () => { res.writeHead(200, { 'Content-Type': 'application/json' }); res.end(JSON.stringify({ up: name })); });
  });
  const upA = mk('A');
  const upB = mk('B');
  await new Promise((r) => upA.listen(0, '127.0.0.1', r));
  await new Promise((r) => upB.listen(0, '127.0.0.1', r));
  t.after(() => { upA.close(); upB.close(); });
  const providers = {
    a: { baseURL: `http://127.0.0.1:${upA.address().port}/v1`, apiKey: 'A' },
    b: { baseURL: `http://127.0.0.1:${upB.address().port}/v1`, apiKey: 'B' },
  };
  const auth = { verify: (t) => (t === 'valid-token' ? { employeeId: 'e' } : null) };
  const plugins = [{ name: 'route', onRequest: (c) => ({ providerId: c.json && c.json.model === 'b' ? 'b' : 'a' }) }];
  const handler = createProxyHandler({ auth, getProvider: (id) => providers[id], isEnabled: () => true, plugins, logger: { warn() {} } });
  const front = http.createServer((req, res) => { const u = new URL(req.url, 'http://x'); handler(req, res, { providerId: 'a', rest: u.pathname, query: '' }); });
  await new Promise((r) => front.listen(0, '127.0.0.1', r));
  t.after(() => front.close());
  const token = 'valid-token';
  const url = `http://127.0.0.1:${front.address().port}/chat`;
  const r = await fetch(url, { method: 'POST', headers: { authorization: `Bearer ${token}`, 'content-type': 'application/json' }, body: '{"model":"b"}' });
  assert.equal((await r.json()).up, 'B');
  assert.deepEqual(hits, ['B']);
});

test('多 apiKey 轮询：连续三次请求依次用 k1/k2/k1', async (t) => {
  const seen = [];
  const upstream = http.createServer((req, res) => {
    seen.push(req.headers.authorization);
    req.on('data', () => {});
    req.on('end', () => { res.writeHead(200, { 'Content-Type': 'application/json' }); res.end('{}'); });
  });
  await new Promise((r) => upstream.listen(0, '127.0.0.1', r));
  t.after(() => upstream.close());
  const baseURL = `http://127.0.0.1:${upstream.address().port}/v1`;
  const auth = { verify: (t) => (t === 'valid-token' ? { employeeId: 'e' } : null) };
  const front = await startProxy({ auth, getProvider: () => ({ baseURL, apiKey: 'k1', apiKeys: ['k1', 'k2'] }), isEnabled: () => true });
  t.after(() => front.close());
  const token = 'valid-token';
  const url = `http://127.0.0.1:${front.address().port}/chat`;
  const headers = { authorization: `Bearer ${token}`, 'content-type': 'application/json' };
  await (await fetch(url, { method: 'POST', headers, body: '{"i":1}' })).text();
  await (await fetch(url, { method: 'POST', headers, body: '{"i":2}' })).text();
  await (await fetch(url, { method: 'POST', headers, body: '{"i":3}' })).text();
  assert.deepEqual(seen, ['Bearer k1', 'Bearer k2', 'Bearer k1']);
});

test('上游 429 后冷却该 key，下次跳过', async (t) => {
  const seen = [];
  const upstream = http.createServer((req, res) => {
    const auth = req.headers.authorization;
    seen.push(auth);
    req.on('data', () => {});
    req.on('end', () => {
      if (auth === 'Bearer k1') { res.writeHead(429, { 'Content-Type': 'application/json' }); res.end('{"e":"rate"}'); }
      else { res.writeHead(200, { 'Content-Type': 'application/json' }); res.end('{}'); }
    });
  });
  await new Promise((r) => upstream.listen(0, '127.0.0.1', r));
  t.after(() => upstream.close());
  const baseURL = `http://127.0.0.1:${upstream.address().port}/v1`;
  const auth = { verify: (t) => (t === 'valid-token' ? { employeeId: 'e' } : null) };
  const front = await startProxy({ auth, getProvider: () => ({ baseURL, apiKey: 'k1', apiKeys: ['k1', 'k2'] }), isEnabled: () => true });
  t.after(() => front.close());
  const token = 'valid-token';
  const url = `http://127.0.0.1:${front.address().port}/chat`;
  const headers = { authorization: `Bearer ${token}`, 'content-type': 'application/json' };
  await (await fetch(url, { method: 'POST', headers, body: '{"i":1}' })).text();
  await (await fetch(url, { method: 'POST', headers, body: '{"i":2}' })).text();
  await (await fetch(url, { method: 'POST', headers, body: '{"i":3}' })).text();
  assert.deepEqual(seen, ['Bearer k1', 'Bearer k2', 'Bearer k2']);
});
