import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { CollabEngine } from '../collaboration/engine.js';
import { CollabStore } from '../collaboration/store.js';
import { loadIdentity, rememberAuthEmployeeId } from '../collaboration/identity.js';

const quiet = { info() {}, warn() {}, error() {} };

function tmpDir(prefix) {
  return fs.mkdtempSync(path.join(os.tmpdir(), prefix));
}

function makeNode(base, name, host, port) {
  const dir = path.join(base, name);
  fs.mkdirSync(dir, { recursive: true });
  return {
    dir,
    storeFile: path.join(dir, 'collab.json'),
    identityFile: path.join(dir, 'identity.json'),
    store: new CollabStore({ file: path.join(dir, 'collab.json'), logger: quiet }),
    identity: loadIdentity({ file: path.join(dir, 'identity.json'), username: name, host, port }),
  };
}

async function deliver(eng, env) {
  const r = await eng.handleIncoming(JSON.parse(JSON.stringify(env)));
  return r.ok ? { ok: true, data: r.data } : { ok: false, error: r.error };
}

function wire(a, b) {
  a.peer = { post: (host, port, env) => deliver(b, env) };
  b.peer = { post: (host, port, env) => deliver(a, env) };
}

test('joinIdentity 与邀请令牌持久化，重新加载后保留', () => {
  const dir = tmpDir('collab-joinid-');
  const file = path.join(dir, 'collab.json');
  const s1 = new CollabStore({ file, logger: quiet });
  s1.upsertGroup({ id: 'g1', name: 'g', hubId: 'h1', createdAt: 1, members: [] });
  s1.setHubToken('g1', 'invite-jwt');
  s1.setJoinIdentity('g1', { employeeId: 'E778', username: 'jwt-user', masterUrl: 'http://10.0.0.1:22222' });

  const s2 = new CollabStore({ file, logger: quiet });
  assert.equal(s2.getHubToken('g1'), 'invite-jwt');
  assert.equal(s2.getJoinIdentity('g1').employeeId, 'E778');
  assert.equal(s2.latestJoinIdentity().username, 'jwt-user');

  s2.removeGroup('g1');
  const s3 = new CollabStore({ file, logger: quiet });
  assert.equal(s3.getJoinIdentity('g1'), null);
});

test('rememberAuthEmployeeId 把邀请码工号写入 identity 文件并保留密钥/machineId', () => {
  const dir = tmpDir('collab-authid-');
  const file = path.join(dir, 'identity.json');
  const id = loadIdentity({ file, username: 'bob', employeeId: '', host: '10.0.0.5', port: 39992 });
  rememberAuthEmployeeId({ file, identity: id, user: { employeeId: 'E778', username: 'jwt-user' } });
  assert.equal(id.employeeId, 'E778');

  const again = loadIdentity({ file, username: 'bob', employeeId: '', host: '10.0.0.5', port: 39992 });
  assert.equal(again.employeeId, 'E778');
  assert.equal(again.machineId, id.machineId);
  assert.equal(again.publicKey, id.publicKey);
});

test('重启后凭保存的邀请令牌自动重连并恢复心跳（本机 IP 变化也不丢）', async () => {
  const base = tmpDir('collab-resume-');
  const A0 = makeNode(base, 'serverA', '127.0.0.1', 39991);
  const B0 = makeNode(base, 'clientB', '127.0.0.1', 39992);
  const A = new CollabEngine({ store: A0.store, identity: A0.identity, logger: quiet });
  const B = new CollabEngine({ store: B0.store, identity: B0.identity, logger: quiet });
  wire(A, B);
  A.verifyAccessToken = (tk) => (tk === 'invite-jwt'
    ? { employeeId: 'E778', username: 'jwt-user', name: 'JWT User' }
    : null);
  A.ensureGroup();
  B.onJoined = ({ user }) => rememberAuthEmployeeId({ file: B0.identityFile, identity: B.identity, user });

  const joined = await B.joinByLink({ host: '127.0.0.1', port: 39991, token: 'invite-jwt' });
  assert.equal(joined.code, 'joined');
  assert.equal(B.pub.employeeId, 'E778');
  assert.equal(B.store.getHubToken(joined.group.id), 'invite-jwt');
  assert.equal(B.store.getJoinIdentity(joined.group.id).employeeId, 'E778');
  assert.equal(B.store.getJoinIdentity(joined.group.id).username, 'jwt-user');

  // 模拟重启：从磁盘重新加载，并模拟本机 IP 变化导致 machineId 重新生成
  const B2 = makeNode(base, 'clientB', '10.0.0.9', 39992);
  assert.notEqual(B2.identity.machineId, B.pub.machineId);
  assert.equal(B2.identity.employeeId, 'E778');
  const B2engine = new CollabEngine({ store: B2.store, identity: B2.identity, logger: quiet });
  wire(A, B2engine);

  const resumed = await B2engine.resumeJoinedGroups();
  assert.ok(resumed.some((x) => x && x.code === 'joined'), JSON.stringify(resumed));

  const member = A.store.getGroup().members.find((m) => m.machineId === B2engine.pub.machineId);
  assert.ok(member, '重启后应以新身份重新入群');
  assert.equal(member.employeeId, 'E778');
  assert.equal(member.username, 'jwt-user');

  const beats = await B2engine.sendHeartbeats();
  assert.ok(beats.some((x) => x && x.ok === true), JSON.stringify(beats));
  assert.ok((A.store.listMemberHeartbeats()[B2engine.pub.machineId] || 0) > 0, '服务端应记录到新身份心跳');
});

test('成员心跳携带黑洞版本并刷新 Server 侧成员资料', () => {
  const dir = tmpDir('collab-hb-ver-');
  const A0 = makeNode(dir, 'serverA', '127.0.0.1', 39981);
  A0.identity.version = 'v1';
  const A = new CollabEngine({ store: A0.store, identity: A0.identity, logger: quiet });
  const g0 = A.ensureGroup();
  g0.members.push({ machineId: 'c1:22222', username: 'u', host: '10.0.0.2', port: 33333, hostname: 'pc1', version: 'v1', publicKey: 'PK' });
  A.store.upsertGroup(g0);
  const r = A._inHeartbeat({
    from: { machineId: 'c1:22222' },
    payload: { groupId: g0.id, version: 'v2', host: '10.0.0.2', port: 33333, hostname: 'pc2' },
  });
  assert.equal(r.ok, true);
  const m = A.store.getGroup().members.find((x) => x.machineId === 'c1:22222');
  assert.equal(m.version, 'v2');
  assert.equal(m.hostname, 'pc2');
});
