import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createAccessLog, userFromRequest } from '../proxy/access-log.js';
import { createProxyEngine } from '../proxy/proxy-engine.js';

test('createAccessLog 按 JSON Lines 记录基本信息', async () => {
  const file = path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'df-access-')), 'logs', 'proxy-access.log');
  const log = createAccessLog({ file });
  log.log({
    proxy: 'llm',
    method: 'POST',
    url: '/api/llm/p1/v1/chat/completions',
    userId: 'E001',
    status: 200,
    reqBytes: 12,
    respBytes: 34,
    durationMs: 56,
    providerId: 'p1',
  });
  log.log({ proxy: 'nginx', method: 'GET', url: '/x', userId: 'E002', status: 404, reqBytes: 0, respBytes: 9, durationMs: 1 });
  await log.flush();
  const lines = fs.readFileSync(file, 'utf8').trim().split(/\r?\n/).map((x) => JSON.parse(x));
  assert.equal(lines.length, 2);
  assert.match(lines[0].time, /^\d{4}-\d{2}-\d{2}T/);
  assert.equal(lines[0].proxy, 'llm');
  assert.equal(lines[0].url, '/api/llm/p1/v1/chat/completions');
  assert.equal(lines[0].userId, 'E001');
  assert.equal(lines[0].status, 200);
  assert.equal(lines[0].reqBytes, 12);
  assert.equal(lines[0].respBytes, 34);
  assert.equal(lines[0].durationMs, 56);
  assert.equal(lines[0].providerId, 'p1');
  assert.equal(lines[1].proxy, 'nginx');
  assert.equal(lines[1].status, 404);
});

test('userFromRequest 支持 X-DF-Token / Bearer / Cookie 且不 touch 令牌', () => {
  const calls = [];
  const auth = {
    verify(token, opts) {
      calls.push([token, opts]);
      return token === 'good' ? { employeeId: 'E9' } : null;
    },
  };
  assert.equal(userFromRequest({ headers: { 'x-df-token': 'good' } }, auth), 'E9');
  assert.equal(userFromRequest({ headers: { authorization: 'Bearer good' } }, auth), 'E9');
  assert.equal(userFromRequest({ headers: { cookie: 'a=1; df_token=good' } }, auth), 'E9');
  assert.equal(userFromRequest({ headers: {} }, auth), '');
  assert.equal(userFromRequest({ headers: { authorization: 'Bearer bad' } }, auth), '');
  assert.ok(calls.every(([, opts]) => opts && opts.touch === false));
});

test('静态网站/反代请求写入统一访问日志（url/userId/长度/时间/状态）', async (t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'df-access-static-'));
  fs.writeFileSync(path.join(dir, 'a.txt'), 'hello-world');
  const rule = {
    id: 'static', name: 'static', mode: 'port', listenHost: '127.0.0.1', listenPort: 0,
    pathPrefix: '', stripPrefix: true, staticDir: dir,
    target: { protocol: 'http', host: '', port: 0 },
    tlsInsecure: true, headers: [], responseHeaders: [], capture: false, enabled: true,
  };
  const store = { list: () => [rule], get: () => rule };
  const entries = [];
  const accessLog = { log: (e) => entries.push(e) };
  const engine = createProxyEngine({
    store,
    capture: null,
    logger: console,
    accessLog,
    identifyUser: (req) => String(req.headers['x-user'] || ''),
  });
  await engine.start(rule);
  t.after(() => engine.stop(rule.id));
  const port = engine._instanceServer(rule.id).address().port;
  const res = await fetch(`http://127.0.0.1:${port}/a.txt`, { headers: { 'x-user': 'E7' } });
  assert.equal(res.status, 200);
  assert.equal(await res.text(), 'hello-world');
  for (let i = 0; i < 50 && !entries.length; i += 1) await new Promise((r) => setTimeout(r, 10));
  assert.equal(entries.length, 1);
  assert.equal(entries[0].proxy, 'static');
  assert.equal(entries[0].method, 'GET');
  assert.equal(entries[0].url, '/a.txt');
  assert.equal(entries[0].userId, 'E7');
  assert.equal(entries[0].status, 200);
  assert.equal(entries[0].respBytes, 'hello-world'.length);
  assert.ok(entries[0].durationMs >= 0);
  assert.equal(entries[0].ruleId, 'static');
});
