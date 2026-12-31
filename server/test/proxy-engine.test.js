import { test } from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { buildForwardPath, forwardHeaders, matchPrefix, createProxyEngine } from '../proxy/proxy-engine.js';

function mdvConfig(html) {
  const m = /<script type="application\/json" id="mdv-config">([\s\S]*?)<\/script>/.exec(html);
  assert.ok(m, 'mdv-config should exist');
  return JSON.parse(m[1]);
}

const RULE = {
  id: 'r1', name: 'r', mode: 'path', listenHost: '127.0.0.1', listenPort: 0,
  pathPrefix: '/app1', stripPrefix: true, target: { protocol: 'http', host: '127.0.0.1', port: 9 },
  tlsInsecure: true, headers: [{ name: 'X-Custom', value: 'v' }], capture: false, enabled: true,
};

test('buildForwardPath：去前缀', () => {
  assert.equal(buildForwardPath(RULE, '/app1/foo?x=1'), '/foo?x=1');
  assert.equal(buildForwardPath(RULE, '/app1'), '/');
  assert.equal(buildForwardPath({ ...RULE, stripPrefix: false }, '/app1/foo'), '/app1/foo');
  assert.equal(buildForwardPath({ ...RULE, mode: 'port' }, '/foo'), '/foo');
});

test('buildForwardPath：路径改写按顺序命中第一条', () => {
  const r = { ...RULE, mode: 'port', rewrites: [{ from: '/app1', to: '/api' }] };
  assert.equal(buildForwardPath(r, '/app1/foo?x=1'), '/api/foo?x=1');
  assert.equal(buildForwardPath(r, '/app1'), '/api');
  assert.equal(buildForwardPath(r, '/app1/'), '/api/');
  assert.equal(buildForwardPath(r, '/app10/x'), '/app10/x');
  assert.equal(buildForwardPath({ ...r, rewrites: [{ from: '/app1', to: '' }] }, '/app1/foo'), '/foo');
  const multi = { ...r, rewrites: [{ from: '/app1', to: '/api' }, { from: '/app1/deep', to: '/other' }] };
  assert.equal(buildForwardPath(multi, '/app1/deep/x'), '/api/deep/x');
  assert.equal(buildForwardPath({ ...RULE, rewrites: [{ from: '/app1', to: '/api' }] }, '/app1/foo'), '/api/foo');
});

test('自定义请求头 Cookie 覆盖客户端发来的 Cookie', () => {
  const req = { headers: { host: 'me:2222', cookie: 'client=1' }, socket: { remoteAddress: '2.2.2.2' } };
  const h = forwardHeaders({ ...RULE, headers: [{ name: 'Cookie', value: 'server=2' }] }, req);
  assert.equal(h.cookie, 'server=2');
});

test('forwardHeaders：加 X-Forwarded-* 且应用自定义头', () => {
  const req = { headers: { host: 'me:2222', 'x-forwarded-for': '1.1.1.1' }, socket: { remoteAddress: '2.2.2.2' } };
  const h = forwardHeaders(RULE, req);
  assert.equal(h['x-forwarded-for'], '1.1.1.1, 2.2.2.2');
  assert.equal(h['x-forwarded-proto'], 'http');
  assert.equal(h['x-forwarded-host'], 'me:2222');
  assert.equal(h['x-custom'], 'v');
  assert.equal(h.host, undefined);
});

test('matchPrefix', () => {
  assert.equal(matchPrefix('/app1', '/app1/foo'), true);
  assert.equal(matchPrefix('/app1', '/app1'), true);
  assert.equal(matchPrefix('/app1', '/app10'), false);
});

function listen(server) { return new Promise((r) => server.listen(0, '127.0.0.1', () => r(server.address().port))); }
async function startUpstream(handler) {
  const srv = http.createServer(handler);
  const port = await listen(srv);
  return { srv, port };
}

test('端到端：端口规则 HTTP 转发 + 头改写', async () => {
  const up = await startUpstream((req, res) => {
    res.writeHead(200, { 'content-type': 'text/plain' });
    res.end(JSON.stringify({ url: req.url, host: req.headers.host, xf: req.headers['x-forwarded-for'], custom: req.headers['x-custom'] }));
  });
  const rule = {
    id: 'e2e1', name: 'e2e', mode: 'port', listenHost: '127.0.0.1', listenPort: 0,
    pathPrefix: '', stripPrefix: true, target: { protocol: 'http', host: '127.0.0.1', port: up.port },
    tlsInsecure: true, headers: [{ name: 'X-Custom', value: 'z' }], capture: false, enabled: true,
  };
  const store = { list: () => [rule], get: () => rule };
  const engine = createProxyEngine({ store, capture: null, logger: console });
  await engine.start(rule);
  const addr = engine._instanceServer(rule.id).address();
  const body = await new Promise((resolve) => {
    http.get({ host: '127.0.0.1', port: addr.port, path: '/x/y' }, (res) => {
      let s = ''; res.on('data', (c) => { s += c; }); res.on('end', () => resolve(s));
    });
  });
  const j = JSON.parse(body);
  assert.equal(j.url, '/x/y');
  assert.equal(j.xf.includes('127.0.0.1'), true);
  assert.equal(j.custom, 'z');
  engine.stop(rule.id);
  up.srv.close();
});

test('Host 默认保留访问地址', async () => {
  const up = await startUpstream((req, res) => {
    res.writeHead(200, { 'content-type': 'text/plain' });
    res.end(JSON.stringify({ host: req.headers.host }));
  });
  const rule = {
    id: 'e2e-host', name: 'host', mode: 'port', listenHost: '127.0.0.1', listenPort: 0,
    pathPrefix: '', stripPrefix: true, target: { protocol: 'http', host: '127.0.0.1', port: up.port },
    tlsInsecure: true, headers: [], capture: false, enabled: true,
  };
  const store = { list: () => [rule], get: () => rule };
  const engine = createProxyEngine({ store, capture: null, logger: console });
  await engine.start(rule);
  const addr = engine._instanceServer(rule.id).address();
  const body = await new Promise((resolve) => {
    http.get({ host: '127.0.0.1', port: addr.port, path: '/', headers: { Host: 'nginx.local:22224' } }, (res) => {
      let s = ''; res.on('data', (c) => { s += c; }); res.on('end', () => resolve(s));
    });
  });
  assert.equal(JSON.parse(body).host, 'nginx.local:22224');
  engine.stop(rule.id);
  up.srv.close();
});

test('preserveHost=false 时 Host 使用上游地址', async () => {
  const up = await startUpstream((req, res) => {
    res.writeHead(200, { 'content-type': 'text/plain' });
    res.end(JSON.stringify({ host: req.headers.host }));
  });
  const rule = {
    id: 'e2e-host-off', name: 'host-off', mode: 'port', listenHost: '127.0.0.1', listenPort: 0,
    pathPrefix: '', stripPrefix: true, target: { protocol: 'http', host: '127.0.0.1', port: up.port },
    tlsInsecure: true, headers: [], capture: false, enabled: true, preserveHost: false,
  };
  const store = { list: () => [rule], get: () => rule };
  const engine = createProxyEngine({ store, capture: null, logger: console });
  await engine.start(rule);
  const addr = engine._instanceServer(rule.id).address();
  const body = await new Promise((resolve) => {
    http.get({ host: '127.0.0.1', port: addr.port, path: '/', headers: { Host: 'nginx.local:22224' } }, (res) => {
      let s = ''; res.on('data', (c) => { s += c; }); res.on('end', () => resolve(s));
    });
  });
  assert.equal(JSON.parse(body).host, `127.0.0.1:${up.port}`);
  engine.stop(rule.id);
  up.srv.close();
});

test('自定义 Host 头优先于 preserveHost', async () => {
  const up = await startUpstream((req, res) => {
    res.writeHead(200, { 'content-type': 'text/plain' });
    res.end(JSON.stringify({ host: req.headers.host }));
  });
  const rule = {
    id: 'e2e-host-custom', name: 'host-custom', mode: 'port', listenHost: '127.0.0.1', listenPort: 0,
    pathPrefix: '', stripPrefix: true, target: { protocol: 'http', host: '127.0.0.1', port: up.port },
    tlsInsecure: true, headers: [{ name: 'Host', value: 'fixed.example:1234' }], capture: false, enabled: true, preserveHost: true,
  };
  const store = { list: () => [rule], get: () => rule };
  const engine = createProxyEngine({ store, capture: null, logger: console });
  await engine.start(rule);
  const addr = engine._instanceServer(rule.id).address();
  const body = await new Promise((resolve) => {
    http.get({ host: '127.0.0.1', port: addr.port, path: '/', headers: { Host: 'nginx.local:22224' } }, (res) => {
      let s = ''; res.on('data', (c) => { s += c; }); res.on('end', () => resolve(s));
    });
  });
  assert.equal(JSON.parse(body).host, 'fixed.example:1234');
  engine.stop(rule.id);
  up.srv.close();
});

test('响应替换：文本响应全局替换并重算长度', async () => {
  const up = await startUpstream((req, res) => {
    res.writeHead(200, { 'content-type': 'text/html; charset=utf-8' });
    res.end('<html><script src="/old.js"></script></html>');
  });
  const rule = {
    id: 'e2e-replace', name: 'replace', mode: 'port', listenHost: '127.0.0.1', listenPort: 0,
    pathPrefix: '', stripPrefix: true, target: { protocol: 'http', host: '127.0.0.1', port: up.port },
    tlsInsecure: true, headers: [], capture: false, enabled: true,
    responseReplace: [{ from: '/old.js', to: '/new.js' }],
  };
  const store = { list: () => [rule], get: () => rule };
  const engine = createProxyEngine({ store, capture: null, logger: console });
  await engine.start(rule);
  const addr = engine._instanceServer(rule.id).address();
  const result = await new Promise((resolve) => {
    http.get({ host: '127.0.0.1', port: addr.port, path: '/index.html' }, (res) => {
      let s = ''; res.on('data', (c) => { s += c; }); res.on('end', () => resolve({ body: s, headers: res.headers }));
    });
  });
  assert.match(result.body, /\/new\.js/);
  assert.doesNotMatch(result.body, /\/old\.js/);
  assert.equal(Number(result.headers['content-length']), Buffer.byteLength(result.body));
  engine.stop(rule.id);
  up.srv.close();
});

test('响应头：自定义头直接覆盖，Set-Cookie 不再合并上游', async () => {
  const up = await startUpstream((req, res) => {
    res.writeHead(200, { 'content-type': 'text/plain', 'set-cookie': 'up=1', 'x-up': '1' });
    res.end('ok');
  });
  const rule = {
    id: 'e2e-res-header', name: 'res-header', mode: 'port', listenHost: '127.0.0.1', listenPort: 0,
    pathPrefix: '', stripPrefix: true, target: { protocol: 'http', host: '127.0.0.1', port: up.port },
    tlsInsecure: true, headers: [], capture: false, enabled: true,
    responseHeaders: [
      { name: 'X-Custom', value: 'yes' },
      { name: 'Set-Cookie', value: 'a=1' },
      { name: 'Set-Cookie', value: 'b=2' },
    ],
  };
  const store = { list: () => [rule], get: () => rule };
  const engine = createProxyEngine({ store, capture: null, logger: console });
  await engine.start(rule);
  const addr = engine._instanceServer(rule.id).address();
  const result = await new Promise((resolve) => {
    http.get({ host: '127.0.0.1', port: addr.port, path: '/' }, (res) => {
      let s = ''; res.on('data', (c) => { s += c; }); res.on('end', () => resolve({ body: s, headers: res.headers }));
    });
  });
  assert.equal(result.headers['x-custom'], 'yes');
  assert.deepEqual(result.headers['set-cookie'], ['a=1', 'b=2']);
  engine.stop(rule.id);
  up.srv.close();
});

test('自定义 Set-Cookie 直接覆盖上游全部 Cookie', async () => {
  const up = await startUpstream((req, res) => {
    res.writeHead(200, { 'content-type': 'text/plain', 'set-cookie': ['sid=old; Path=/', 'keep=1; Path=/'] });
    res.end('ok');
  });
  const rule = {
    id: 'e2e-cookie-override', name: 'cookie-override', mode: 'port', listenHost: '127.0.0.1', listenPort: 0,
    pathPrefix: '', stripPrefix: true, target: { protocol: 'http', host: '127.0.0.1', port: up.port },
    tlsInsecure: true, headers: [], capture: false, enabled: true,
    responseHeaders: [{ name: 'Set-Cookie', value: 'sid=new; Path=/' }],
  };
  const store = { list: () => [rule], get: () => rule };
  const engine = createProxyEngine({ store, capture: null, logger: console });
  await engine.start(rule);
  const addr = engine._instanceServer(rule.id).address();
  const result = await new Promise((resolve) => {
    http.get({ host: '127.0.0.1', port: addr.port, path: '/' }, (res) => {
      let s = ''; res.on('data', (c) => { s += c; }); res.on('end', () => resolve({ headers: res.headers }));
    });
  });
  assert.deepEqual(result.headers['set-cookie'], ['sid=new; Path=/']);
  engine.stop(rule.id);
  up.srv.close();
});

test('directResponse 直接返回配置结果，不请求上游', async () => {
  let hits = 0;
  const up = await startUpstream((req, res) => {
    hits += 1;
    res.writeHead(200, { 'content-type': 'text/plain' });
    res.end('upstream');
  });
  const rule = {
    id: 'e2e-direct', name: 'direct', mode: 'port', listenHost: '127.0.0.1', listenPort: 0,
    pathPrefix: '', stripPrefix: true, target: { protocol: 'http', host: '127.0.0.1', port: up.port },
    tlsInsecure: true, headers: [], capture: false, enabled: true,
    directResponse: true, directStatus: 201, directContentType: 'text/plain; charset=utf-8',
    directBody: 'mock-body', responseHeaders: [{ name: 'X-Mock', value: 'yes' }],
  };
  const store = { list: () => [rule], get: () => rule };
  const engine = createProxyEngine({ store, capture: null, logger: console });
  await engine.start(rule);
  const addr = engine._instanceServer(rule.id).address();
  const result = await new Promise((resolve) => {
    http.get({ host: '127.0.0.1', port: addr.port, path: '/any' }, (res) => {
      let s = ''; res.on('data', (c) => { s += c; }); res.on('end', () => resolve({ body: s, status: res.statusCode, headers: res.headers }));
    });
  });
  assert.equal(hits, 0);
  assert.equal(result.status, 201);
  assert.equal(result.body, 'mock-body');
  assert.equal(result.headers['x-mock'], 'yes');
  assert.match(String(result.headers['content-type']), /text\/plain/);
  assert.equal(Number(result.headers['content-length']), Buffer.byteLength('mock-body'));
  engine.stop(rule.id);
  up.srv.close();
});

test('响应替换：302 跳转的 Location 也会改写', async () => {
  const up = await startUpstream((req, res) => {
    res.writeHead(302, { location: 'https://api.example.com/oauth/authorize?x=1' });
    res.end();
  });
  const rule = {
    id: 'e2e-location', name: 'location', mode: 'port', listenHost: '127.0.0.1', listenPort: 0,
    pathPrefix: '', stripPrefix: true, target: { protocol: 'http', host: '127.0.0.1', port: up.port },
    tlsInsecure: true, headers: [], capture: false, enabled: true,
    responseReplace: [{ from: 'https://api.example.com', to: 'http://127.0.0.1:22224' }],
  };
  const store = { list: () => [rule], get: () => rule };
  const engine = createProxyEngine({ store, capture: null, logger: console });
  await engine.start(rule);
  const addr = engine._instanceServer(rule.id).address();
  const result = await new Promise((resolve) => {
    http.get({ host: '127.0.0.1', port: addr.port, path: '/login' }, (res) => {
      res.resume();
      res.on('end', () => resolve({ status: res.statusCode, headers: res.headers }));
    });
  });
  assert.equal(result.status, 302);
  assert.equal(result.headers.location, 'http://127.0.0.1:22224/oauth/authorize?x=1');
  engine.stop(rule.id);
  up.srv.close();
});

test('路径改写上的直接返回只对命中路径生效，其他路径继续转发', async () => {
  let hits = 0;
  const up = await startUpstream((req, res) => {
    hits += 1;
    res.writeHead(200, { 'content-type': 'text/plain' });
    res.end(`upstream:${req.url}`);
  });
  const rule = {
    id: 'e2e-rewrite-direct', name: 'rewrite-direct', mode: 'port', listenHost: '127.0.0.1', listenPort: 0,
    pathPrefix: '', stripPrefix: true, target: { protocol: 'http', host: '127.0.0.1', port: up.port },
    tlsInsecure: true, headers: [], capture: false, enabled: true,
    rewrites: [
      { from: '/mock', to: '', directResponse: true, directStatus: 418, directContentType: 'application/json', directBody: '{"mock":true}' },
      { from: '/redirect', to: '', directResponse: true, directStatus: 302, directHeaders: [{ name: 'Location', value: 'https://api.example.com/next' }] },
      { from: '/api', to: '/v1' },
    ],
    responseReplace: [{ from: 'https://api.example.com', to: 'http://proxy.local' }],
  };
  const store = { list: () => [rule], get: () => rule };
  const engine = createProxyEngine({ store, capture: null, logger: console });
  await engine.start(rule);
  const addr = engine._instanceServer(rule.id).address();
  const get = (path) => new Promise((resolve) => {
    http.get({ host: '127.0.0.1', port: addr.port, path }, (res) => {
      let s = ''; res.on('data', (c) => { s += c; }); res.on('end', () => resolve({ status: res.statusCode, body: s, headers: res.headers }));
    });
  });
  const mocked = await get('/mock/x');
  assert.equal(mocked.status, 418);
  assert.equal(mocked.body, '{"mock":true}');
  assert.equal(hits, 0);
  const redirect = await get('/redirect');
  assert.equal(redirect.status, 302);
  assert.equal(redirect.headers.location, 'http://proxy.local/next');
  const proxied = await get('/api/x');
  assert.equal(proxied.status, 200);
  assert.equal(proxied.body, 'upstream:/v1/x');
  assert.equal(hits, 1);
  engine.stop(rule.id);
  up.srv.close();
});

test('302 Location 指向上游自身时自动改为当前代理地址', async () => {
  const up = await startUpstream((req, res) => {
    res.writeHead(302, { location: `http://127.0.0.1:${up.port}/next` });
    res.end();
  });
  const rule = {
    id: 'e2e-location-auto', name: 'location-auto', mode: 'port', listenHost: '127.0.0.1', listenPort: 0,
    pathPrefix: '', stripPrefix: true, target: { protocol: 'http', host: '127.0.0.1', port: up.port },
    tlsInsecure: true, headers: [], capture: false, enabled: true,
  };
  const store = { list: () => [rule], get: () => rule };
  const engine = createProxyEngine({ store, capture: null, logger: console });
  await engine.start(rule);
  const addr = engine._instanceServer(rule.id).address();
  const result = await new Promise((resolve) => {
    http.get({ host: '127.0.0.1', port: addr.port, path: '/login' }, (res) => {
      res.resume();
      res.on('end', () => resolve({ status: res.statusCode, headers: res.headers }));
    });
  });
  assert.equal(result.status, 302);
  assert.equal(result.headers.location, `http://127.0.0.1:${addr.port}/next`);
  engine.stop(rule.id);
  up.srv.close();
});

test('跳转地址替换：locationReplace 专门改写 302 Location', async () => {
  const up = await startUpstream((req, res) => {
    res.writeHead(302, { location: 'https://auth.example.com/sso?next=%2Fhome' });
    res.end();
  });
  const rule = {
    id: 'e2e-location-replace', name: 'location-replace', mode: 'port', listenHost: '127.0.0.1', listenPort: 0,
    pathPrefix: '', stripPrefix: true, target: { protocol: 'http', host: '127.0.0.1', port: up.port },
    tlsInsecure: true, headers: [], capture: false, enabled: true,
    locationReplace: [{ from: 'https://auth.example.com', to: 'http://127.0.0.1:22224' }],
  };
  const store = { list: () => [rule], get: () => rule };
  const engine = createProxyEngine({ store, capture: null, logger: console });
  await engine.start(rule);
  const addr = engine._instanceServer(rule.id).address();
  const result = await new Promise((resolve) => {
    http.get({ host: '127.0.0.1', port: addr.port, path: '/login' }, (res) => {
      res.resume();
      res.on('end', () => resolve({ status: res.statusCode, headers: res.headers }));
    });
  });
  assert.equal(result.status, 302);
  assert.equal(result.headers.location, 'http://127.0.0.1:22224/sso?next=%2Fhome');
  engine.stop(rule.id);
  up.srv.close();
});

test('logRequests=true 时打印完整请求/响应头', async () => {
  const logs = [];
  const logger = { info: (msg) => logs.push(String(msg)), warn: () => {} };
  const up = await startUpstream((req, res) => {
    res.writeHead(200, { 'content-type': 'text/plain', 'set-cookie': 'sid=secret' });
    res.end('ok');
  });
  const rule = {
    id: 'e2e-log', name: 'log', mode: 'port', listenHost: '127.0.0.1', listenPort: 0,
    pathPrefix: '', stripPrefix: true, target: { protocol: 'http', host: '127.0.0.1', port: up.port },
    tlsInsecure: true, headers: [{ name: 'Authorization', value: 'Bearer secret-token' }],
    capture: false, enabled: true, logRequests: true,
  };
  const store = { list: () => [rule], get: () => rule };
  const engine = createProxyEngine({ store, capture: null, logger });
  await engine.start(rule);
  const addr = engine._instanceServer(rule.id).address();
  await new Promise((resolve) => {
    http.get({ host: '127.0.0.1', port: addr.port, path: '/x' }, (res) => { res.on('data', () => {}); res.on('end', resolve); });
  });
  const text = logs.join('\n');
  assert.match(text, /request headers/);
  assert.match(text, /response headers/);
  assert.match(text, /Bearer secret-token/);
  assert.match(text, /sid=secret/);
  engine.stop(rule.id);
  up.srv.close();
});

test('CORS 预检直接返回 204，不请求上游', async () => {
  let hits = 0;
  const up = await startUpstream((req, res) => { hits += 1; res.end('upstream'); });
  const rule = {
    id: 'e2e-cors', name: 'cors', mode: 'port', listenHost: '127.0.0.1', listenPort: 0,
    pathPrefix: '', stripPrefix: true, target: { protocol: 'http', host: '127.0.0.1', port: up.port },
    tlsInsecure: true, headers: [], capture: false, enabled: true, corsPreflight: true,
  };
  const store = { list: () => [rule], get: () => rule };
  const engine = createProxyEngine({ store, capture: null, logger: console });
  await engine.start(rule);
  const addr = engine._instanceServer(rule.id).address();
  const result = await new Promise((resolve) => {
    const req = http.request({
      host: '127.0.0.1', port: addr.port, path: '/api/x', method: 'OPTIONS',
      headers: {
        Origin: 'http://ui.local',
        'Access-Control-Request-Method': 'POST',
        'Access-Control-Request-Headers': 'content-type, authorization',
      },
    }, (res) => {
      let s = ''; res.on('data', (c) => { s += c; }); res.on('end', () => resolve({ status: res.statusCode, headers: res.headers, body: s }));
    });
    req.end();
  });
  assert.equal(result.status, 204);
  assert.equal(result.headers['access-control-allow-origin'], 'http://ui.local');
  assert.match(result.headers['access-control-allow-methods'], /POST/);
  assert.equal(result.headers['access-control-allow-headers'], 'content-type, authorization');
  assert.equal(hits, 0);
  engine.stop(rule.id);
  up.srv.close();
});

test('apply 同端口重载：先关闭旧监听再启动，不会 port-in-use', async () => {
  const rule = {
    id: 'e2e-apply', name: 'apply', mode: 'port', listenHost: '127.0.0.1', listenPort: 0,
    pathPrefix: '', stripPrefix: true, target: { protocol: 'http', host: '127.0.0.1', port: 9 },
    tlsInsecure: true, headers: [], capture: false, enabled: true,
  };
  const store = { list: () => [rule], get: () => rule };
  const engine = createProxyEngine({ store, capture: null, logger: console });
  await engine.start(rule);
  const actual = engine._instanceServer(rule.id).address().port;
  await engine.apply({ ...rule, listenPort: actual, name: 'apply-updated' });
  assert.equal(engine.status()[rule.id].status, 'running');
  engine.stop(rule.id);
});

test('reloadAll：按 store 最新列表重载并移除已删除规则', async () => {
  const a = {
    id: 'reload-a', name: 'a', mode: 'port', listenHost: '127.0.0.1', listenPort: 0,
    pathPrefix: '', stripPrefix: true, target: { protocol: 'http', host: '127.0.0.1', port: 9 },
    tlsInsecure: true, headers: [], capture: false, enabled: true,
  };
  const b = { ...a, id: 'reload-b', name: 'b' };
  const list = [a, b];
  const store = { list: () => list.slice(), get: (id) => list.find((x) => x.id === id) };
  const engine = createProxyEngine({ store, capture: null, logger: console });
  await engine.start(a);
  await engine.start(b);
  list.splice(1, 1);
  await engine.reloadAll();
  assert.equal(engine.status()[a.id].status, 'running');
  assert.equal(engine.status()[b.id], undefined);
  engine.stop(a.id);
});

test('端口被占 → 状态 error（不崩）', async () => {
  const up = await startUpstream(() => {});
  const rule = {
    id: 'e2e2', name: 'busy', mode: 'port', listenHost: '127.0.0.1', listenPort: up.port,
    pathPrefix: '', stripPrefix: true, target: { protocol: 'http', host: '127.0.0.1', port: up.port },
    tlsInsecure: true, headers: [], capture: false, enabled: true,
  };
  const store = { list: () => [rule], get: () => rule };
  const engine = createProxyEngine({ store, capture: null, logger: console });
  await engine.start(rule);
  assert.equal(engine.status()[rule.id].status, 'error');
  up.srv.close();
});

test('静态目录规则：直接返回本地文件与目录列表', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'df-proxy-static-'));
  fs.writeFileSync(path.join(dir, 'a.txt'), 'hello');
  fs.mkdirSync(path.join(dir, 'sub'));
  fs.writeFileSync(path.join(dir, 'sub', 'index.html'), '<h1>sub</h1>');
  const rule = {
    id: 'static', name: 'static', mode: 'port', listenHost: '127.0.0.1', listenPort: 0,
    pathPrefix: '', stripPrefix: true, staticDir: dir,
    target: { protocol: 'http', host: '', port: 0 },
    tlsInsecure: true, headers: [], responseHeaders: [], capture: false, enabled: true,
  };
  const store = { list: () => [rule], get: () => rule };
  const engine = createProxyEngine({ store, capture: null, logger: console });
  await engine.start(rule);
  const port = engine._instanceServer(rule.id).address().port;
  const base = `http://127.0.0.1:${port}`;
  const file = await fetch(`${base}/a.txt`);
  assert.equal(file.status, 200);
  assert.match(file.headers.get('content-type'), /text\/plain/);
  assert.equal(await file.text(), 'hello');
  const index = await fetch(`${base}/sub/`);
  assert.equal(await index.text(), '<h1>sub</h1>');
  const list = await fetch(`${base}/`);
  assert.match(await list.text(), /a\.txt/);
  const miss = await fetch(`${base}/nope.txt`);
  assert.equal(miss.status, 404);
  const traversal = await fetch(`${base}/%2e%2e/%2e%2e/secret.txt`);
  assert.ok([403, 404].includes(traversal.status));
  engine.stop(rule.id);
});

test('静态目录 SPA 回退：未知前端路由返回 index.html，缺失资源仍 404', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'df-proxy-spa-'));
  fs.writeFileSync(path.join(dir, 'index.html'), '<h1>spa</h1>');
  const rule = {
    id: 'spa', name: 'spa', mode: 'port', listenHost: '127.0.0.1', listenPort: 0,
    pathPrefix: '', stripPrefix: true, staticDir: dir, spaFallback: true,
    target: { protocol: 'http', host: '', port: 0 },
    tlsInsecure: true, headers: [], responseHeaders: [], capture: false, enabled: true,
  };
  const store = { list: () => [rule], get: () => rule };
  const engine = createProxyEngine({ store, capture: null, logger: console });
  await engine.start(rule);
  const port = engine._instanceServer(rule.id).address().port;
  const base = `http://127.0.0.1:${port}`;
  const route = await fetch(`${base}/dashboard/settings`);
  assert.equal(route.status, 200);
  assert.equal(await route.text(), '<h1>spa</h1>');
  const asset = await fetch(`${base}/missing.js`);
  assert.equal(asset.status, 404);
  const htmlAsset = await fetch(`${base}/missing.js`, { headers: { accept: 'text/html' } });
  assert.equal(htmlAsset.status, 200);
  assert.equal(await htmlAsset.text(), '<h1>spa</h1>');
  engine.stop(rule.id);
});

test('静态目录关闭 SPA 回退时未知路由仍 404', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'df-proxy-nospa-'));
  fs.writeFileSync(path.join(dir, 'index.html'), '<h1>spa</h1>');
  const rule = {
    id: 'nospa', name: 'nospa', mode: 'port', listenHost: '127.0.0.1', listenPort: 0,
    pathPrefix: '', stripPrefix: true, staticDir: dir, spaFallback: false,
    target: { protocol: 'http', host: '', port: 0 },
    tlsInsecure: true, headers: [], responseHeaders: [], capture: false, enabled: true,
  };
  const store = { list: () => [rule], get: () => rule };
  const engine = createProxyEngine({ store, capture: null, logger: console });
  await engine.start(rule);
  const port = engine._instanceServer(rule.id).address().port;
  const miss = await fetch(`http://127.0.0.1:${port}/dashboard`);
  assert.equal(miss.status, 404);
  engine.stop(rule.id);
});

test('静态目录中的 Markdown 渲染为 HTML 页面', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'df-proxy-md-'));
  fs.writeFileSync(path.join(dir, 'guide.md'), '# Title\n\n**bold**\n\n```js\nconst x = 1;\n```\n');
  const rule = {
    id: 'md', name: 'md', mode: 'port', listenHost: '127.0.0.1', listenPort: 0,
    pathPrefix: '', stripPrefix: true, staticDir: dir, spaFallback: true,
    target: { protocol: 'http', host: '', port: 0 },
    tlsInsecure: true, headers: [], responseHeaders: [], capture: false, enabled: true,
  };
  const store = { list: () => [rule], get: () => rule };
  const engine = createProxyEngine({ store, capture: null, logger: console });
  await engine.start(rule);
  const port = engine._instanceServer(rule.id).address().port;
  const res = await fetch(`http://127.0.0.1:${port}/guide.md`);
  assert.equal(res.status, 200);
  assert.match(res.headers.get('content-type'), /text\/html/);
  const html = await res.text();
  assert.match(html, /<article class="md-body md-page" data-mdv>/);
  assert.match(html, /href="\/_mdv\/style\.css"/);
  assert.match(html, /id="mdv-config"/);
  assert.match(html, /src="\/_mdv\/index\.js"/);
  assert.match(html, /<noscript>/);
  assert.doesNotMatch(html, /<h1>Title<\/h1>/);
  assert.doesNotMatch(html, /class="hljs/);
  const config = mdvConfig(html);
  assert.match(config.content, /^# Title/);
  assert.match(config.content, /\*\*bold\*\*/);
  engine.stop(rule.id);
});

test('Markdown 图表页加载 Mermaid 脚本（相对路径直出）', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'df-proxy-mm-'));
  fs.mkdirSync(path.join(dir, 'doc'));
  fs.writeFileSync(path.join(dir, 'doc', 'chart.md'), '# Chart\n\n```mermaid\npie title X\n  "a" : 1\n```\n');
  const rule = {
    id: 'mm', name: 'mm', mode: 'port', listenHost: '127.0.0.1', listenPort: 0,
    pathPrefix: '', stripPrefix: true, staticDir: dir, spaFallback: true,
    target: { protocol: 'http', host: '', port: 0 },
    tlsInsecure: true, headers: [], responseHeaders: [], capture: false, enabled: true,
  };
  const store = { list: () => [rule], get: () => rule };
  const engine = createProxyEngine({ store, capture: null, logger: console });
  await engine.start(rule);
  const port = engine._instanceServer(rule.id).address().port;
  const res = await fetch(`http://127.0.0.1:${port}/doc/chart.md`);
  assert.equal(res.status, 200);
  const html = await res.text();
  const config = mdvConfig(html);
  assert.match(config.content, /```mermaid/);
  assert.match(html, /href="\/_mdv\/style\.css"/);
  assert.match(html, /src="\/_mdv\/index\.js"/);
  const client = await fetch(`http://127.0.0.1:${port}/_mdv/index.js`);
  assert.equal(client.status, 200);
  assert.match(client.headers.get('content-type'), /javascript/);
  assert.match(await client.text(), /import\s*["']\.\/chunks\//);
  const style = await fetch(`http://127.0.0.1:${port}/_mdv/style.css`);
  assert.equal(style.status, 200);
  assert.match(style.headers.get('content-type'), /css/);
  engine.stop(rule.id);
});

test('Mermaid row 图块也会加载 Mermaid 本体脚本', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'df-proxy-mm-row-'));
  fs.writeFileSync(path.join(dir, 'row.md'), '# Row\n\n```mermaid row\ngraph LR\n  A-->B\n```\n\n```mermaid row\nsequenceDiagram\n  A->>B: hi\n```\n');
  const rule = {
    id: 'mmrow', name: 'mmrow', mode: 'port', listenHost: '127.0.0.1', listenPort: 0,
    pathPrefix: '', stripPrefix: true, staticDir: dir, spaFallback: true,
    target: { protocol: 'http', host: '', port: 0 },
    tlsInsecure: true, headers: [], responseHeaders: [], capture: false, enabled: true,
  };
  const store = { list: () => [rule], get: () => rule };
  const engine = createProxyEngine({ store, capture: null, logger: console });
  await engine.start(rule);
  const port = engine._instanceServer(rule.id).address().port;
  const res = await fetch(`http://127.0.0.1:${port}/row.md`);
  assert.equal(res.status, 200);
  const html = await res.text();
  const config = mdvConfig(html);
  assert.match(config.content, /```mermaid row/);
  assert.match(html, /src="\/_mdv\/index\.js"/);
  engine.stop(rule.id);
});

test('静态目录以 index.md 作为首页渲染', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'df-proxy-mdindex-'));
  fs.writeFileSync(path.join(dir, 'index.md'), '# Home\n');
  const rule = {
    id: 'mdhome', name: 'mdhome', mode: 'port', listenHost: '127.0.0.1', listenPort: 0,
    pathPrefix: '', stripPrefix: true, staticDir: dir, spaFallback: true,
    target: { protocol: 'http', host: '', port: 0 },
    tlsInsecure: true, headers: [], responseHeaders: [], capture: false, enabled: true,
  };
  const store = { list: () => [rule], get: () => rule };
  const engine = createProxyEngine({ store, capture: null, logger: console });
  await engine.start(rule);
  const port = engine._instanceServer(rule.id).address().port;
  const res = await fetch(`http://127.0.0.1:${port}/`);
  assert.equal(res.status, 200);
  const html = await res.text();
  assert.equal(mdvConfig(html).content.trim(), '# Home');
  engine.stop(rule.id);
});

test('静态目录 showTree：HTML / Markdown / 目录页注入左侧文件树，资源不注入', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'df-proxy-tree-'));
  fs.writeFileSync(path.join(dir, 'index.html'), '<!doctype html><body><h1>home</h1></body>');
  fs.writeFileSync(path.join(dir, 'a.txt'), 'hello');
  fs.writeFileSync(path.join(dir, 'readme.md'), '# Readme\n');
  fs.mkdirSync(path.join(dir, 'sub'));
  fs.writeFileSync(path.join(dir, 'sub', 'b.txt'), 'b');
  const rule = {
    id: 'tree', name: 'tree', mode: 'port', listenHost: '127.0.0.1', listenPort: 0,
    pathPrefix: '', stripPrefix: true, staticDir: dir, spaFallback: true, showTree: true,
    target: { protocol: 'http', host: '', port: 0 },
    tlsInsecure: true, headers: [], responseHeaders: [], capture: false, enabled: true,
  };
  const store = { list: () => [rule], get: () => rule };
  const engine = createProxyEngine({ store, capture: null, logger: console });
  await engine.start(rule);
  const port = engine._instanceServer(rule.id).address().port;
  const base = `http://127.0.0.1:${port}`;

  const home = await fetch(`${base}/`);
  const homeHtml = await home.text();
  assert.match(homeHtml, /id="df-tree"/);
  assert.match(homeHtml, /href="\/a\.txt"/);
  assert.match(homeHtml, /href="\/sub\/b\.txt"/);
  assert.match(homeHtml, /📁/);
  assert.match(homeHtml, /📄/);
  assert.match(homeHtml, /<h1>home<\/h1>/);

  const md = await fetch(`${base}/readme.md`);
  assert.match(await md.text(), /id="df-tree"/);

  const missing = await fetch(`${base}/nope`);
  assert.match(await missing.text(), /id="df-tree"/);

  const asset = await fetch(`${base}/a.txt`);
  const assetText = await asset.text();
  assert.equal(assetText, 'hello');
  engine.stop(rule.id);
});

test('静态目录列表与文件树不展示隐藏文件（点前缀与 Windows 隐藏属性）', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'df-proxy-hidden-'));
  fs.writeFileSync(path.join(dir, 'visible.txt'), 'v');
  fs.writeFileSync(path.join(dir, '.dot.txt'), 'd');
  fs.mkdirSync(path.join(dir, 'sub'));
  fs.writeFileSync(path.join(dir, 'sub', 'shown.txt'), 's');
  fs.writeFileSync(path.join(dir, 'sub', '.hidden-dot.txt'), 'x');
  if (process.platform === 'win32') {
    const wh = path.join(dir, 'winhidden.txt');
    fs.writeFileSync(wh, 'w');
    spawnSync('attrib', ['+h', wh], { windowsHide: true });
    const subHidden = path.join(dir, 'sub', 'winhidden-sub.txt');
    fs.writeFileSync(subHidden, 'w');
    spawnSync('attrib', ['+h', subHidden], { windowsHide: true });
  }
  const rule = {
    id: 'hidden', name: 'hidden', mode: 'port', listenHost: '127.0.0.1', listenPort: 0,
    pathPrefix: '', stripPrefix: true, staticDir: dir, spaFallback: true, showTree: true,
    target: { protocol: 'http', host: '', port: 0 },
    tlsInsecure: true, headers: [], responseHeaders: [], capture: false, enabled: true,
  };
  const store = { list: () => [rule], get: () => rule };
  const engine = createProxyEngine({ store, capture: null, logger: console });
  await engine.start(rule);
  const port = engine._instanceServer(rule.id).address().port;
  const base = `http://127.0.0.1:${port}`;

  const treeHtml = await (await fetch(`${base}/`)).text();
  assert.match(treeHtml, /visible\.txt/);
  assert.match(treeHtml, /sub\/shown\.txt/);
  assert.doesNotMatch(treeHtml, /\.dot\.txt/);
  assert.doesNotMatch(treeHtml, /\.hidden-dot\.txt/);
  if (process.platform === 'win32') {
    assert.doesNotMatch(treeHtml, /winhidden\.txt/);
    assert.doesNotMatch(treeHtml, /winhidden-sub\.txt/);
  }

  const subHtml = await (await fetch(`${base}/sub/`)).text();
  assert.match(subHtml, /shown\.txt/);
  assert.doesNotMatch(subHtml, /\.hidden-dot\.txt/);
  if (process.platform === 'win32') assert.doesNotMatch(subHtml, /winhidden-sub\.txt/);

  engine.stop(rule.id);
  fs.rmSync(dir, { recursive: true, force: true });
});

test('静态目录网站前缀：根路径跳转、前缀内可访问、前缀外 404', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'df-proxy-prefix-'));
  fs.writeFileSync(path.join(dir, 'index.html'), '<h1>home</h1>');
  fs.writeFileSync(path.join(dir, 'a.txt'), 'hello');
  const rule = {
    id: 'prefix', name: 'prefix', mode: 'port', listenHost: '127.0.0.1', listenPort: 0,
    pathPrefix: '', stripPrefix: true, staticDir: dir, sitePrefix: '/compute', showTree: true,
    target: { protocol: 'http', host: '', port: 0 },
    tlsInsecure: true, headers: [], responseHeaders: [], capture: false, enabled: true,
  };
  const store = { list: () => [rule], get: () => rule };
  const engine = createProxyEngine({ store, capture: null, logger: console });
  await engine.start(rule);
  const port = engine._instanceServer(rule.id).address().port;
  const base = `http://127.0.0.1:${port}`;

  const root = await fetch(`${base}/`, { redirect: 'manual' });
  assert.equal(root.status, 302);
  assert.equal(root.headers.get('location'), '/compute/');

  const noSlash = await fetch(`${base}/compute`, { redirect: 'manual' });
  assert.equal(noSlash.status, 302);
  assert.equal(noSlash.headers.get('location'), '/compute/');

  const home = await fetch(`${base}/compute/`);
  const homeHtml = await home.text();
  assert.equal(home.status, 200);
  assert.match(homeHtml, /<h1>home<\/h1>/);
  assert.match(homeHtml, /href="\/compute\/a\.txt"/);

  const file = await fetch(`${base}/compute/a.txt`);
  assert.equal(await file.text(), 'hello');

  const outside = await fetch(`${base}/other`);
  assert.equal(outside.status, 404);
  engine.stop(rule.id);
});

test('静态规则不走主服务路径，由共享站点 dispatchStatic 按固定前缀直出', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'df-proxy-dispatch-'));
  fs.writeFileSync(path.join(dir, 'index.html'), '<h1>demo</h1>');
  const rule = {
    id: 'static-dispatch', name: 'demo_ppt', mode: 'path', listenHost: '0.0.0.0', listenPort: 0,
    pathPrefix: '/demo_ppt', sitePrefix: '/demo_ppt', stripPrefix: true, staticDir: dir,
    target: { protocol: 'http', host: '', port: 0 },
    tlsInsecure: true, headers: [], responseHeaders: [], capture: false, enabled: true,
  };
  const store = { list: () => [rule], get: () => rule };
  const engine = createProxyEngine({ store, capture: null, logger: console });
  await engine.start(rule);
  assert.equal(engine.matchPath('/demo_ppt/'), false);
  const srv = http.createServer((req, res) => {
    const url = new URL(req.url, 'http://localhost');
    if (!engine.dispatchStatic(req, res, url)) { res.writeHead(404); res.end('nf'); }
  });
  const port = await listen(srv);
  try {
    const home = await fetch(`http://127.0.0.1:${port}/demo_ppt/`);
    assert.equal(home.status, 200);
    assert.match(await home.text(), /<h1>demo<\/h1>/);
    const noSlash = await fetch(`http://127.0.0.1:${port}/demo_ppt`, { redirect: 'manual' });
    assert.equal(noSlash.status, 301);
    assert.equal(noSlash.headers.get('location'), '/demo_ppt/');
    const outside = await fetch(`http://127.0.0.1:${port}/other`);
    assert.equal(outside.status, 404);
  } finally {
    engine.stop(rule.id);
    await new Promise((r) => srv.close(r));
  }
});

test('根路径静态网站：dispatchStatic 直接按站点根路径直出', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'df-proxy-root-'));
  fs.writeFileSync(path.join(dir, 'index.html'), '<h1>root home</h1>');
  fs.writeFileSync(path.join(dir, 'a.txt'), 'hello');
  const rule = {
    id: 'static-root', name: 'root', mode: 'path', listenHost: '0.0.0.0', listenPort: 0,
    pathPrefix: '', sitePrefix: '', stripPrefix: true, staticDir: dir,
    target: { protocol: 'http', host: '', port: 0 },
    tlsInsecure: true, headers: [], responseHeaders: [], capture: false, enabled: true,
  };
  const store = { list: () => [rule], get: () => rule };
  const engine = createProxyEngine({ store, capture: null, logger: console });
  await engine.start(rule);
  assert.equal(engine.matchPath('/'), false);
  const srv = http.createServer((req, res) => {
    const url = new URL(req.url, 'http://localhost');
    if (!engine.dispatchStatic(req, res, url)) { res.writeHead(404); res.end('nf'); }
  });
  const port = await listen(srv);
  try {
    const home = await fetch(`http://127.0.0.1:${port}/`);
    assert.equal(home.status, 200);
    assert.match(await home.text(), /<h1>root home<\/h1>/);
    const file = await fetch(`http://127.0.0.1:${port}/a.txt`);
    assert.equal(file.status, 200);
    assert.equal(await file.text(), 'hello');
  } finally {
    engine.stop(rule.id);
    await new Promise((r) => srv.close(r));
  }
});

test('静态规则目录缺失时状态标记为 error(bad-static-dir)', async () => {
  const rule = {
    id: 'static-missing', name: 'missing', mode: 'path', listenHost: '0.0.0.0', listenPort: 0,
    pathPrefix: '', sitePrefix: '', stripPrefix: true, staticDir: path.join(os.tmpdir(), 'df-missing-dir-should-not-exist'),
    target: { protocol: 'http', host: '', port: 0 },
    tlsInsecure: true, headers: [], responseHeaders: [], capture: false, enabled: true,
  };
  const store = { list: () => [rule], get: () => rule };
  const engine = createProxyEngine({ store, capture: null, logger: console });
  await engine.start(rule);
  assert.equal(engine.status()[rule.id].status, 'error');
  assert.equal(engine.status()[rule.id].error, 'bad-static-dir');
  engine.stop(rule.id);
});

test('未配置 demo_ppt 时默认在 /void 直出当前包 demo_ppt 目录', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'df-builtin-ppt-'));
  fs.writeFileSync(path.join(dir, 'index.html'), '<h1>default ppt</h1>');
  fs.writeFileSync(path.join(dir, 'a.txt'), 'hello');
  const store = { list: () => [], get: () => null };
  const engine = createProxyEngine({ store, capture: null, logger: console, defaultPptRoot: dir });
  assert.equal(engine.matchStaticPath('/void/'), true);
  assert.equal(engine.matchStaticPath('/demo_ppt/'), true);
  assert.equal(engine.matchStaticPath('/other'), false);
  const srv = http.createServer((req, res) => {
    const url = new URL(req.url, 'http://localhost');
    if (!engine.dispatchStatic(req, res, url)) { res.writeHead(404); res.end('nf'); }
  });
  const port = await listen(srv);
  try {
    const home = await fetch(`http://127.0.0.1:${port}/void/`);
    assert.equal(home.status, 200);
    const homeHtml = await home.text();
    assert.match(homeHtml, /<h1>default ppt<\/h1>/);
    assert.match(homeHtml, /id="df-tree"/, '默认静态网站默认显示左侧文件树');
    const file = await fetch(`http://127.0.0.1:${port}/void/a.txt`);
    assert.equal(file.status, 200);
    assert.equal(await file.text(), 'hello');
    const noSlash = await fetch(`http://127.0.0.1:${port}/void`, { redirect: 'manual' });
    assert.equal(noSlash.status, 301);
    assert.equal(noSlash.headers.get('location'), '/void/');
    const legacy = await fetch(`http://127.0.0.1:${port}/demo_ppt/a.txt`);
    assert.equal(legacy.status, 200);
    assert.equal(await legacy.text(), 'hello');
    const outside = await fetch(`http://127.0.0.1:${port}/other`);
    assert.equal(outside.status, 404);
  } finally {
    await new Promise((r) => srv.close(r));
  }
});

test('共享站点 dispatchStatic 下 Markdown 页能加载根路径 /_mdv 资源', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'df-shared-mdv-'));
  fs.mkdirSync(path.join(dir, 'ppt'));
  fs.writeFileSync(path.join(dir, 'ppt', 'cover.md'), '# Cover\n');
  const store = { list: () => [], get: () => null };
  const engine = createProxyEngine({ store, capture: null, logger: console, defaultPptRoot: dir });
  const srv = http.createServer((req, res) => {
    const url = new URL(req.url, 'http://localhost');
    if (!engine.dispatchStatic(req, res, url)) { res.writeHead(404); res.end('nf'); }
  });
  const port = await listen(srv);
  try {
    const base = `http://127.0.0.1:${port}`;
    const page = await fetch(`${base}/void/ppt/cover.md`);
    assert.equal(page.status, 200);
    assert.match(page.headers.get('content-type'), /text\/html/);
    const html = await page.text();
    assert.match(html, /<article class="md-body md-page" data-mdv>/);
    assert.match(html, /src="\/_mdv\/index\.js"/);
    assert.match(mdvConfig(html).content, /# Cover/);
    const client = await fetch(`${base}/_mdv/index.js`);
    assert.equal(client.status, 200);
    assert.match(client.headers.get('content-type'), /javascript/);
    const style = await fetch(`${base}/_mdv/style.css`);
    assert.equal(style.status, 200);
    assert.match(style.headers.get('content-type'), /css/);
  } finally {
    srv.closeAllConnections?.();
    await new Promise((r) => srv.close(r));
  }
});

test('静态目录中的 CSV 渲染为表格页', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'df-proxy-csv-'));
  fs.writeFileSync(path.join(dir, 'data.csv'), 'name,age\r\nAlice,28\r\nBob,34\r\n');
  const rule = {
    id: 'csv', name: 'csv', mode: 'port', listenHost: '127.0.0.1', listenPort: 0,
    pathPrefix: '', stripPrefix: true, staticDir: dir,
    target: { protocol: 'http', host: '', port: 0 },
    tlsInsecure: true, headers: [], responseHeaders: [], capture: false, enabled: true,
  };
  const store = { list: () => [rule], get: () => rule };
  const engine = createProxyEngine({ store, capture: null, logger: console });
  await engine.start(rule);
  const port = engine._instanceServer(rule.id).address().port;
  const res = await fetch(`http://127.0.0.1:${port}/data.csv`);
  assert.equal(res.status, 200);
  assert.match(res.headers.get('content-type'), /text\/html/);
  const html = await res.text();
  assert.match(html, /<table class="csv-table">/);
  assert.match(html, /<th>name<\/th>/);
  assert.match(html, /<td>Alice<\/td>/);
  assert.match(html, /<td>34<\/td>/);
  assert.doesNotMatch(html, /^name,age/);
  engine.stop(rule.id);
});
