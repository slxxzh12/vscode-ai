import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import http from 'node:http';
import { UsagePeersStore } from '../usage-peers.js';
import { createUsageReporter } from '../usage-report.js';
import { createUsageMount } from '../usage-mount.js';

function tmp(name) {
  return path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'df-umount-')), name);
}

async function start({ token = 'good', checkToken, peers, reporter, onReport, pullFromHub, probe, loadProbe, saveProbe, setCwd, isHub, selfId, onMultimodal } = {}) {
  const p = peers || new UsagePeersStore({ file: tmp('usage-peers.json') });
  const r = reporter || createUsageReporter({
    file: tmp('usage-report.json'), identity: () => ({ machineId: 'm1' }),
    collect: async () => ({ sessions: 1 }), fetchFn: async () => ({ ok: true, json: async () => ({ ok: true }) }),
  });
  const check = typeof checkToken === 'function' ? checkToken : (tk) => tk === token;
  const mount = createUsageMount({ peers: p, reporter: r, checkToken: check, onReport, pullFromHub, probe, loadProbe, saveProbe, setCwd, isHub, selfId, onMultimodal });
  const server = http.createServer((req, res) => mount(req, res, new URL(req.url, 'http://localhost')));
  await new Promise((res) => server.listen(0, '127.0.0.1', res));
  return { peers: p, reporter: r, port: server.address().port, server };
}

function call(port, method, p, { headers = {}, body } = {}) {
  return fetch(`http://127.0.0.1:${port}${p}`, {
    method, headers: { 'Content-Type': 'application/json', ...headers },
    body: body === undefined ? undefined : JSON.stringify(body),
  }).then(async (res) => ({ status: res.status, body: await res.json() }));
}

test('POST /api/usage/report：正确令牌 → 落库 + 触发 onReport', async (t) => {
  const seen = [];
  const A = await start({ onReport: (rec) => seen.push(rec) });
  t.after(() => A.server.close());
  const r = await call(A.port, 'POST', '/api/usage/report', {
    headers: { 'X-DF-Token': 'good' },
    body: { machineId: 'slave1', username: 'u1', host: '10.0.0.2', port: 22222, hostname: 'slave-pc', usage: { sessions: 3, days: 7, messages: 9, input: 111, output: 22 } },
  });
  assert.equal(r.status, 200);
  assert.deepEqual(r.body, { ok: true });
  assert.equal(A.peers.get('slave1').sessions, 3);
  assert.equal(A.peers.get('slave1').input, 111);
  assert.equal(seen.length, 1);
  assert.equal(seen[0].machineId, 'slave1');
  assert.ok(A.peers.get('slave1').receivedAt > 0);
  assert.equal(A.peers.get('slave1').remoteIp, '10.0.0.2');
  assert.equal(A.peers.get('slave1').port, 22222);
  assert.equal(A.peers.get('slave1').hostname, 'slave-pc');
});

test('POST /api/usage/report：上报 loopback 时回退为非本地 IP', async (t) => {
  const A = await start();
  t.after(() => A.server.close());
  const r = await call(A.port, 'POST', '/api/usage/report', {
    headers: { 'X-DF-Token': 'good' },
    body: { machineId: '192.168.2.8:22222', host: '127.0.0.1', port: 22222, usage: { sessions: 1 } },
  });
  assert.equal(r.status, 200);
  assert.equal(A.peers.get('192.168.2.8:22222').remoteIp, '192.168.2.8');
});

test('POST /api/usage/report：支持 Bearer JWT，并用 JWT 工号覆盖上报工号', async (t) => {
  const A = await start({ checkToken: (tk) => (tk === 'jwt' ? { employeeId: 'E900' } : null) });
  t.after(() => A.server.close());
  const r = await call(A.port, 'POST', '/api/usage/report', {
    headers: { Authorization: 'Bearer jwt' },
    body: { machineId: 'm-jwt', employeeId: 'OLD', usage: { sessions: 2, messages: 5 } },
  });
  assert.equal(r.status, 200);
  assert.equal(A.peers.get('m-jwt').employeeId, 'E900');
  const bad = await call(A.port, 'POST', '/api/usage/report', {
    headers: { Authorization: 'Bearer bad' },
    body: { machineId: 'm-jwt2', usage: { sessions: 1 } },
  });
  assert.equal(bad.status, 403);
});

test('POST /api/usage/report：voidSessionDays 规整后随快照落库', async (t) => {
  const A = await start();
  t.after(() => A.server.close());
  await call(A.port, 'POST', '/api/usage/report', {
    headers: { 'X-DF-Token': 'good' },
    body: {
      machineId: 'slave1',
      usage: { sessions: 1 },
      voidSessionDays: [
        { day: '2026-10-19', sessionId: 's1', tabName: 'a', messages: 2, chars: 5, extra: 'drop' },
        { day: 'bad-day', sessionId: 's2', messages: 1 },
        'nope',
      ],
    },
  });
  const rec = A.peers.get('slave1');
  assert.deepEqual(rec.voidSessionDays, [
    { day: '2026-10-19', sessionId: 's1', tabName: 'a', projectId: '', userId: '', userName: '', messages: 2, chars: 5 },
  ]);
});

test('POST /api/usage/report：voidMonths 规整后随快照落库', async (t) => {
  const A = await start();
  t.after(() => A.server.close());
  await call(A.port, 'POST', '/api/usage/report', {
    headers: { 'X-DF-Token': 'good' },
    body: {
      machineId: 'slave1',
      usage: { sessions: 1 },
      voidMonths: [
        { month: '2026-10', userId: 'u1', userName: 'Alice', messages: 3, chars: 12, extra: 'drop' },
        { month: 'bad-month', userId: 'u1', messages: 1 },
        'nope',
      ],
    },
  });
  const rec = A.peers.get('slave1');
  assert.deepEqual(rec.voidMonths, [
    { month: '2026-10', userId: 'u1', userName: 'Alice', messages: 3, chars: 12 },
  ]);
});

test('POST /api/usage/report：错误令牌 → 403 bad-token，不落库', async (t) => {
  const A = await start();
  t.after(() => A.server.close());
  const r = await call(A.port, 'POST', '/api/usage/report', { headers: { 'X-DF-Token': 'bad' }, body: { machineId: 'x', usage: {} } });
  assert.equal(r.status, 403);
  assert.equal(r.body.error, 'bad-token');
  assert.deepEqual(A.peers.snapshot().peers, {});
});

test('POST /api/usage/report：缺 machineId 或 usage 非对象 → 400 bad-body', async (t) => {
  const A = await start();
  t.after(() => A.server.close());
  const a = await call(A.port, 'POST', '/api/usage/report', { headers: { 'X-DF-Token': 'good' }, body: { usage: { sessions: 1 } } });
  assert.equal(a.status, 400);
  assert.equal(a.body.error, 'bad-body');
  const b = await call(A.port, 'POST', '/api/usage/report', { headers: { 'X-DF-Token': 'good' }, body: { machineId: 'm', usage: 'nope' } });
  assert.equal(b.status, 400);
  assert.equal(b.body.error, 'bad-body');
});

test('GET /api/usage/peers：返回 updatedAt 与 peers', async (t) => {
  const A = await start();
  t.after(() => A.server.close());
  await call(A.port, 'POST', '/api/usage/report', { headers: { 'X-DF-Token': 'good' }, body: { machineId: 'm9', usage: { sessions: 7 } } });
  const r = await call(A.port, 'GET', '/api/usage/peers');
  assert.equal(r.status, 200);
  assert.equal(r.body.peers.m9.sessions, 7);
  assert.ok(r.body.updatedAt > 0);
});

test('GET/POST /api/usage/reporter：配置读取、链接写入、坏链接 400', async (t) => {
  const A = await start();
  t.after(() => A.server.close());
  const before = await call(A.port, 'GET', '/api/usage/reporter');
  assert.equal(before.status, 200);
  assert.equal(before.body.config.masterUrl, '');

  const bad = await call(A.port, 'POST', '/api/usage/reporter', { body: { link: 'nope' } });
  assert.equal(bad.status, 400);
  assert.equal(bad.body.error, 'bad-link');

  const ok = await call(A.port, 'POST', '/api/usage/reporter', { body: { link: 'http://10.0.0.9:22222/?access=tk' } });
  assert.equal(ok.status, 200);
  assert.equal(ok.body.config.masterUrl, 'http://10.0.0.9:22222');
  assert.equal(ok.body.config.token, 'tk');

  const after = await call(A.port, 'GET', '/api/usage/reporter');
  assert.equal(after.body.config.masterUrl, 'http://10.0.0.9:22222');
});

test('POST /api/usage/reporter/now：立即上报并回状态', async (t) => {
  const reporter = createUsageReporter({
    file: tmp('usage-report.json'), identity: () => ({ machineId: 'm1' }),
    collect: async () => ({ sessions: 2 }),
    fetchFn: async () => ({ ok: true, json: async () => ({ ok: true }) }),
  });
  reporter.setConfig({ masterUrl: 'http://a:22222', token: 'tk' });
  const A = await start({ reporter });
  t.after(() => A.server.close());
  const r = await call(A.port, 'POST', '/api/usage/reporter/now');
  assert.equal(r.status, 200);
  assert.equal(r.body.status.lastOk, true);
});

test('GET/POST /api/usage/probe：GET 空缓存回 none；POST 现场采集并写缓存，GET 回缓存', async (t) => {
  let cached = null;
  const A = await start({
    probe: async () => ({ cmdline: 'opencode stats --days 7', ok: true, raw: 'Sessions 1' }),
    loadProbe: () => cached,
    saveProbe: (r) => { cached = r; },
  });
  t.after(() => A.server.close());
  const none = await call(A.port, 'GET', '/api/usage/probe');
  assert.equal(none.status, 200);
  assert.equal(none.body.none, true);
  const post = await call(A.port, 'POST', '/api/usage/probe');
  assert.equal(post.body.cmdline, 'opencode stats --days 7');
  assert.equal(post.body.raw, 'Sessions 1');
  assert.equal(cached.raw, 'Sessions 1');
  const got = await call(A.port, 'GET', '/api/usage/probe');
  assert.equal(got.body.cached, true);
  assert.equal(got.body.cmdline, 'opencode stats --days 7');
});

test('POST /api/usage/cwd：记录用户当前选中目录根并回显', async (t) => {
  const seen = [];
  const A = await start({ setCwd: (root) => seen.push(root) });
  t.after(() => A.server.close());
  const r = await call(A.port, 'POST', '/api/usage/cwd', { body: { root: '  C:\\proj\\app  ' } });
  assert.equal(r.status, 200);
  assert.deepEqual(r.body, { ok: true, root: 'C:\\proj\\app' });
  assert.deepEqual(seen, ['C:\\proj\\app']);
});

test('未知 /api/usage/* 路径 → 404', async (t) => {
  const A = await start();
  t.after(() => A.server.close());
  const r = await call(A.port, 'GET', '/api/usage/nope');
  assert.equal(r.status, 404);
});

test('GET /api/usage/daily������ÿ�����棨��ѡ���������ˣ�', async (t) => {
  const A = await start();
  t.after(() => A.server.close());
  await call(A.port, 'POST', '/api/usage/report', { headers: { 'X-DF-Token': 'good' }, body: { machineId: 'm1', usage: { messages: 3, output: 9 } } });
  const all = await call(A.port, 'GET', '/api/usage/daily');
  assert.equal(all.status, 200);
  assert.equal(Object.keys(all.body.daily).length, 1);
  const one = await call(A.port, 'GET', '/api/usage/daily?machineId=m1');
  const days = Object.keys(one.body.daily.m1);
  assert.equal(days.length, 1);
  assert.equal(one.body.daily.m1[days[0]].messages, 3);
  assert.equal(one.body.daily.m1[days[0]].output, 9);
  const none = await call(A.port, 'GET', '/api/usage/daily?machineId=nope');
  assert.deepEqual(none.body.daily, {});
});

test('GET /api/usage/peers?fresh=1：成功返回群主汇总（含在线状态与服务器信息）', async (t) => {
  const A = await start({ pullFromHub: async () => ({ code: 'ok', updatedAt: 123, members: { m2: { machineId: 'm2', messages: 9 } }, online: { m2: true }, server: { id: 'm2', name: 'srv', host: '1.1.1.1', port: 22222 } }) });
  t.after(() => A.server.close());
  const r = await call(A.port, 'GET', '/api/usage/peers?fresh=1');
  assert.equal(r.status, 200);
  assert.equal(r.body.peers.m2.messages, 9);
  assert.equal(r.body.online.m2, true);
  assert.equal(r.body.server.name, 'srv');
  assert.equal(r.body.stale, undefined);
});

test('GET /api/usage/peers?fresh=1：群主不可达回退本地并带 stale', async (t) => {
  const p = new UsagePeersStore({ file: tmp('usage-peers.json') });
  p.upsert({ machineId: 'm1', messages: 2 });
  const A = await start({ peers: p, pullFromHub: async () => ({ code: 'unreachable' }) });
  t.after(() => A.server.close());
  const r = await call(A.port, 'GET', '/api/usage/peers?fresh=1&masterId=M');
  assert.equal(r.body.peers.m1.messages, 2);
  assert.equal(r.body.stale, true);
});

test('GET /api/usage/peers?fresh=1：成功后缓存，失败回退缓存', async (t) => {
  let ok = true;
  const pull = async () => (ok ? { code: 'ok', updatedAt: 1, members: { m2: { machineId: 'm2', messages: 9 } } } : { code: 'unreachable' });
  const A = await start({ pullFromHub: pull });
  t.after(() => A.server.close());
  const a = await call(A.port, 'GET', '/api/usage/peers?fresh=1&masterId=M');
  assert.equal(a.body.peers.m2.messages, 9);
  ok = false;
  const b = await call(A.port, 'GET', '/api/usage/peers?fresh=1&masterId=M');
  assert.equal(b.body.peers.m2.messages, 9);
  assert.equal(b.body.stale, true);
});

test('POST /api/usage/peers/remove：仅 hub 可删，过滤自身，空目标 400', async (t) => {
  const A = await start({ isHub: (g) => g === 'g1', selfId: () => 'me' });
  t.after(() => A.server.close());
  A.peers.upsert({ machineId: 'm1', sessions: 1 }, 1000);
  A.peers.upsert({ machineId: 'me', sessions: 9 }, 1000);

  const bad = await call(A.port, 'POST', '/api/usage/peers/remove', { body: { groupId: 'nope', machineIds: ['m1'] } });
  assert.equal(bad.status, 403);
  assert.equal(bad.body.error, 'not-master');

  const none = await call(A.port, 'POST', '/api/usage/peers/remove', { body: { groupId: 'g1', machineIds: ['me'] } });
  assert.equal(none.status, 400);
  assert.equal(none.body.error, 'no-target');

  const r = await call(A.port, 'POST', '/api/usage/peers/remove', { body: { groupId: 'g1', machineIds: ['m1', 'me'] } });
  assert.equal(r.status, 200);
  assert.deepEqual(r.body.removed, ['m1']);
  assert.equal(A.peers.get('m1'), null);
  assert.ok(A.peers.get('me'));
});

test('POST /api/usage/multimodal：令牌校验、bad-body、成功转发（model 缺省 image）', async (t) => {
  let seen = null;
  const A = await start({ onMultimodal: async ({ messages, model }) => { seen = { messages, model }; return { content: 'ok', model: 'glm-4v-plus' }; } });
  t.after(() => A.server.close());

  const bad = await call(A.port, 'POST', '/api/usage/multimodal', { headers: { 'X-DF-Token': 'bad' }, body: { messages: [{ role: 'user', content: 'x' }] } });
  assert.equal(bad.status, 403);
  assert.equal(bad.body.error, 'bad-token');

  const nob = await call(A.port, 'POST', '/api/usage/multimodal', { headers: { 'X-DF-Token': 'good' }, body: {} });
  assert.equal(nob.status, 400);
  assert.equal(nob.body.error, 'bad-body');

  const ok = await call(A.port, 'POST', '/api/usage/multimodal', { headers: { 'X-DF-Token': 'good' }, body: { messages: [{ role: 'user', content: 'x' }] } });
  assert.equal(ok.status, 200);
  assert.equal(ok.body.content, 'ok');
  assert.equal(ok.body.model, 'glm-4v-plus');
  assert.equal(seen.model, 'image');
});

test('POST /api/usage/multimodal：上游错误码映射', async (t) => {
  const A = await start({ onMultimodal: async () => { const e = new Error('x'); e.code = 'no-key'; throw e; } });
  t.after(() => A.server.close());
  const r = await call(A.port, 'POST', '/api/usage/multimodal', { headers: { 'X-DF-Token': 'good' }, body: { messages: [{ role: 'user', content: 'x' }] } });
  assert.equal(r.status, 400);
  assert.equal(r.body.error, 'no-key');
});
