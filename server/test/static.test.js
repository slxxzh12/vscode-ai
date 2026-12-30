import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import http from 'node:http';
import zlib from 'node:zlib';
import { createStaticServer } from '../static.js';

function tmpSite() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'df-static-'));
  fs.mkdirSync(path.join(dir, 'assets'), { recursive: true });
  fs.writeFileSync(path.join(dir, 'index.html'), '<!doctype html><div>hi</div>'.repeat(50));
  fs.writeFileSync(path.join(dir, 'assets', 'main-abc.js'), 'console.log("hello");\n'.repeat(400));
  fs.writeFileSync(path.join(dir, 'favicon.ico'), Buffer.from([0, 1, 2, 3]));
  return dir;
}

function listen(root) {
  const handler = createStaticServer(root);
  const server = http.createServer((req, res) => handler(req, res, () => { res.writeHead(404); res.end('next'); }));
  return new Promise((resolve) => server.listen(0, '127.0.0.1', () => resolve(server)));
}

function rawGet(port, url, headers = {}) {
  return new Promise((resolve, reject) => {
    const req = http.request({ host: '127.0.0.1', port, path: url, headers }, (res) => {
      const chunks = [];
      res.on('data', (c) => chunks.push(c));
      res.on('end', () => resolve({ status: res.statusCode, headers: res.headers, body: Buffer.concat(chunks) }));
    });
    req.on('error', reject);
    req.end();
  });
}

test('静态服务：/assets 长缓存 + gzip 压缩，SPA fallback 不缓存', async (t) => {
  const root = tmpSite();
  const server = await listen(root);
  t.after(() => server.close());
  const port = server.address().port;

  const js = await rawGet(port, '/assets/main-abc.js', { 'Accept-Encoding': 'gzip' });
  assert.equal(js.status, 200);
  assert.equal(js.headers['cache-control'], 'public, max-age=31536000, immutable');
  assert.equal(js.headers['content-encoding'], 'gzip');
  assert.equal(js.headers.vary, 'Accept-Encoding');
  assert.match(zlib.gunzipSync(js.body).toString(), /console\.log/);

  const html = await rawGet(port, '/some/spa/route', { 'Accept-Encoding': 'identity' });
  assert.equal(html.status, 200);
  assert.equal(html.headers['cache-control'], 'no-cache');
  assert.ok(!html.headers['content-encoding']);
  assert.match(html.body.toString(), /<div>hi/);

  const ico = await rawGet(port, '/favicon.ico', { 'Accept-Encoding': 'gzip' });
  assert.equal(ico.status, 200);
  assert.ok(!ico.headers['content-encoding']);
  assert.equal(ico.body.length, 4);
});

test('静态服务：优先发预压缩 .br/.gz 并支持 304', async (t) => {
  const root = tmpSite();
  const jsFile = path.join(root, 'assets', 'main-abc.js');
  fs.writeFileSync(jsFile + '.br', zlib.brotliCompressSync(fs.readFileSync(jsFile)));
  const server = await listen(root);
  t.after(() => server.close());
  const port = server.address().port;

  const res = await rawGet(port, '/assets/main-abc.js', { 'Accept-Encoding': 'br, gzip' });
  assert.equal(res.headers['content-encoding'], 'br');
  assert.match(zlib.brotliDecompressSync(res.body).toString(), /console\.log/);

  const cached = await rawGet(port, '/assets/main-abc.js', { 'Accept-Encoding': 'br, gzip', 'If-None-Match': res.headers.etag });
  assert.equal(cached.status, 304);
  assert.equal(cached.body.length, 0);
});

test('静态服务：拒绝路径穿越', async (t) => {
  const root = tmpSite();
  const server = await listen(root);
  t.after(() => server.close());
  const port = server.address().port;
  const res = await rawGet(port, '/..%2f..%2fetc/passwd');
  assert.ok(res.status === 403 || res.status === 404);
});
