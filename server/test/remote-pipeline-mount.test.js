import test from 'node:test';
import assert from 'node:assert/strict';
import { createRemotePipelineMount } from '../pipeline/remote-mount.js';

function mkRes() {
  const out = { status: 0, body: null };
  return {
    out,
    writeHead(s) { out.status = s; },
    end(t) { try { out.body = JSON.parse(String(t || '{}')); } catch { out.body = t; } },
  };
}
function mkReq(method, url) { return { method, url, headers: {} }; }

function fakeEngine(pubOverride = {}) {
  return {
    pub: { machineId: 'me', host: '192.168.1.50', port: 22222, ...pubOverride },
    store: {
      listGroups: () => [
        { id: 'g1', name: 'Srv1', serverName: 'Server-1', hubId: 'hub1', members: [{ machineId: 'hub1', host: '10.0.0.5', port: 22222 }, { machineId: 'me' }] },
        { id: 'own', name: 'Self', hubId: 'me', members: [{ machineId: 'me' }] },
      ],
      getHubToken: (id) => (id === 'g1' ? 'jwt-token' : ''),
    },
  };
}

test('remote mount：非本机 403；servers 拉取流水线；embed 返回地址与令牌', async () => {
  const calls = [];
  const fetchFn = async (url, init) => {
    calls.push({ url, headers: init.headers });
    return { ok: true, json: async () => ({ activeId: 'p1', pipelines: [{ id: 'p1', name: 'Repo1' }, { id: 'p2', name: 'Repo2' }] }) };
  };
  const mount = createRemotePipelineMount({ engine: fakeEngine(), isLocal: (req) => req.local !== false, fetchFn });

  const denied = mkRes();
  const reqDenied = { method: 'GET', url: '/api/pipeline/remote/servers', headers: {}, local: false };
  await mount(reqDenied, denied, new URL('http://x/api/pipeline/remote/servers'));
  assert.equal(denied.out.status, 403);

  const sres = mkRes();
  await mount(mkReq('GET', '/api/pipeline/remote/servers'), sres, new URL('http://x/api/pipeline/remote/servers'));
  assert.equal(sres.out.status, 200);
  assert.equal(sres.out.body.servers.length, 1);
  assert.deepEqual(sres.out.body.servers[0].pipelines, [{ id: 'p1', name: 'Repo1' }, { id: 'p2', name: 'Repo2' }]);
  assert.equal(sres.out.body.servers[0].host, '10.0.0.5');
  assert.equal(calls[0].url, 'http://10.0.0.5:22222/api/pipeline/pipelines');
  assert.equal(calls[0].headers['X-DF-Token'], 'jwt-token');

  const eres = mkRes();
  await mount(mkReq('GET', '/api/pipeline/remote/embed?server=g1'), eres, new URL('http://x/api/pipeline/remote/embed?server=g1'));
  assert.equal(eres.out.status, 200);
  assert.equal(eres.out.body.url, 'http://10.0.0.5:22222/embed');
  assert.equal(eres.out.body.token, 'jwt-token');
});

test('remote mount：配置了路径即 ready，不看 watch/autoDev/初始化', async () => {
  const fetchFn = async (url) => {
    const u = String(url);
    if (u.endsWith('/api/pipeline/pipelines')) {
      return {
        ok: true, json: async () => ({
          activeId: 'p1',
          pipelines: [{ id: 'p1', name: 'Repo1', solutionDir: 'D:/docs/version', codeDir: 'D:/code', config: { watch: false, autoDev: false } }],
        }),
      };
    }
    return { ok: false, status: 404, json: async () => ({}) };
  };
  const mount = createRemotePipelineMount({ engine: fakeEngine(), isLocal: () => true, fetchFn, cacheMs: 0 });
  const res = mkRes();
  await mount(mkReq('GET', '/'), res, new URL('http://x/api/pipeline/remote/servers'));
  assert.equal(res.out.body.servers[0].ready, true);

  const fetchBlank = async (url) => {
    const u = String(url);
    if (u.endsWith('/api/pipeline/pipelines')) return { ok: true, json: async () => ({ activeId: 'p1', pipelines: [{ id: 'p1', name: 'Repo1', solutionDir: '', codeDir: '', config: { watch: true, autoDev: true } }] }) };
    return { ok: true, json: async () => ({}) };
  };
  const mount3 = createRemotePipelineMount({ engine: fakeEngine(), isLocal: () => true, fetchFn: fetchBlank, cacheMs: 0 });
  const res3 = mkRes();
  await mount3(mkReq('GET', '/'), res3, new URL('http://x/api/pipeline/remote/servers'));
  assert.equal(res3.out.body.servers[0].ready, false);
});

test('remote mount：本地同 IP+端口的 Server 也返回，便于本地验证', async () => {
  const fetchFn = async () => ({ ok: true, json: async () => ({ pipelines: [{ id: 'p1', name: 'Self' }] }) });
  const engine = {
    pub: { machineId: 'me', host: '10.0.0.5', port: 22222 },
    store: {
      listGroups: () => [
        { id: 'gself', name: 'Self', hubId: 'hubself', members: [{ machineId: 'hubself', host: '10.0.0.5', port: 22222 }, { machineId: 'me' }] },
        { id: 'gother', name: 'Other', hubId: 'hubother', members: [{ machineId: 'hubother', host: '10.0.0.9', port: 22222 }, { machineId: 'me' }] },
      ],
      getHubToken: () => 'tk',
    },
  };
  const mount = createRemotePipelineMount({ engine, isLocal: () => true, fetchFn, cacheMs: 0 });
  const res = mkRes();
  await mount(mkReq('GET', '/'), res, new URL('http://x/api/pipeline/remote/servers'));
  assert.equal(res.out.body.servers.length, 2);
  assert.deepEqual(res.out.body.servers.map((s) => s.id).sort(), ['gother', 'gself']);
});

test('remote mount：Server 不可达时返回 error 并保留上次列表', async () => {
  let fail = false;
  const fetchFn = async () => {
    if (fail) throw new Error('unreachable');
    return { ok: true, json: async () => ({ activeId: 'p1', pipelines: [{ id: 'p1', name: 'Repo1' }] }) };
  };
  const mount = createRemotePipelineMount({ engine: fakeEngine(), isLocal: () => true, fetchFn, cacheMs: 0 });
  const r1 = mkRes();
  await mount(mkReq('GET', '/'), r1, new URL('http://x/api/pipeline/remote/servers'));
  assert.equal(r1.out.body.servers[0].pipelines.length, 1);
  fail = true;
  const r2 = mkRes();
  await mount(mkReq('GET', '/'), r2, new URL('http://x/api/pipeline/remote/servers'));
  assert.equal(r2.out.status, 200);
  assert.equal(r2.out.body.servers[0].error, 'unreachable');
  assert.equal(r2.out.body.servers[0].pipelines.length, 1);
});
