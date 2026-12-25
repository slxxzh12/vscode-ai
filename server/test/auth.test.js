import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createAuth } from '../auth/store.js';
import { createAuthMount } from '../auth/mount.js';

function tmpDir() {
  return path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'df-auth-')), 'auth');
}
function mkAuth(opts = {}) {
  return createAuth({ dir: tmpDir(), logger: { warn() {}, info() {}, error() {} }, ...opts });
}
function withToken(auth, employeeId = 'E1001', extra = {}) {
  const user = auth.createUser({ employeeId, ...extra });
  const token = auth.issueToken(employeeId);
  return { user, token };
}

test('store：自动创建 secret/users/tokens 文件，secret 48 hex', () => {
  const dir = tmpDir();
  const auth = createAuth({ dir, logger: { warn() {} } });
  assert.equal(fs.existsSync(path.join(dir, 'secret.json')), true);
  assert.equal(fs.existsSync(path.join(dir, 'users.json')), true);
  assert.equal(fs.existsSync(path.join(dir, 'tokens.json')), true);
  const secret = auth.getSecret();
  assert.match(secret, /^[0-9a-f]{48}$/);
  const again = createAuth({ dir, logger: { warn() {} } });
  assert.equal(again.getSecret(), secret);
});

test('store：employeeId 唯一（大小写不敏感），重复创建抛 duplicate-employee', () => {
  const auth = mkAuth();
  auth.createUser({ employeeId: 'E1001' });
  assert.throws(() => auth.createUser({ employeeId: 'e1001' }), (e) => e.code === 'duplicate-employee');
  assert.throws(() => auth.createUser({ employeeId: '' }), (e) => e.code === 'bad-request');
  assert.throws(() => auth.createUser({ employeeId: 'bad id' }), (e) => e.code === 'bad-request');
});

test('store：issueToken JWT 声明 sub/jti/exp/iat 且用 secret 签名，verify 通过', () => {
  const auth = mkAuth();
  const { token } = withToken(auth, 'E1001', { expiresAt: Date.now() + 86400000 });
  const [h, b, s] = token.jwt.split('.');
  assert.equal([h, b, s].every(Boolean), true);
  const payload = JSON.parse(Buffer.from(b, 'base64url').toString('utf8'));
  assert.equal(payload.sub, 'E1001');
  assert.equal(payload.jti, token.jti);
  assert.equal(payload.exp, token.exp);
  assert.ok(payload.iat > 0);
  const u = auth.verify(token.jwt);
  assert.equal(u.employeeId, 'E1001');
  assert.equal(u.hasToken, true);
});

test('store：verify 拒绝签名错误、未登记 jti、撤销 token、停用、撤销用户、过期', () => {
  const auth = mkAuth();
  const { user, token } = withToken(auth, 'E1001', { expiresAt: Date.now() + 86400000 });
  assert.ok(auth.verify(token.jwt));
  // 签名错误
  assert.equal(auth.verify(token.jwt + 'x'), null);
  assert.equal(auth.verify('not-a-jwt'), null);
  // 未登记 jti（用正确 secret 签一个未登记的）
  const fake = auth.issueJwtFor({ employeeId: 'E1001', jti: 'nope', exp: token.exp, iat: token.iat });
  assert.equal(auth.verify(fake), null);
  // 撤销 token
  auth.revokeToken(token.id, true);
  assert.equal(auth.verify(token.jwt), null);
  auth.revokeToken(token.id, false);
  assert.ok(auth.verify(token.jwt));
  // 停用
  auth.setEnabled('E1001', false);
  assert.equal(auth.verify(token.jwt), null);
  auth.setEnabled('E1001', true);
  // 撤销用户
  auth.revokeUser('E1001', true);
  assert.equal(auth.verify(token.jwt), null);
  auth.revokeUser('E1001', false);
  // 用户过期
  auth.updateUser(user.id, { expiresAt: Date.now() - 1000 });
  assert.equal(auth.verify(token.jwt), null);
  // token 过期（用户不过期）
  auth.updateUser(user.id, { expiresAt: Date.now() + 86400000 });
  auth.revokeToken(token.id, true);
  const expired = auth.issueToken('E1001', { exp: Math.floor(Date.now() / 1000) - 1 });
  assert.equal(auth.verify(expired.jwt), null);
});

test('store：网页续期用户有效期后，旧 JWT Token 无需更换仍有效', () => {
  const auth = mkAuth();
  const { user, token } = withToken(auth, 'E1001', { expiresAt: Date.now() + 86400000 });
  assert.ok(auth.verify(token.jwt));
  const nextExp = Date.now() + 90 * 86400000;
  auth.updateUser(user.id, { expiresAt: nextExp });
  const v = auth.verify(token.jwt);
  assert.equal(v.employeeId, 'E1001');
  assert.ok(auth.getToken(token.id).exp >= Math.floor(nextExp / 1000) - 1);
});

test('store：recordUse 累加 uses/lastRunAt；轮换 secret 后旧 token 失效并可选重签', () => {
  const auth = mkAuth();
  const { user, token } = withToken(auth, 'E1001', { expiresAt: Date.now() + 86400000 });
  const used = auth.recordUse('E1001', { at: 1234567890 });
  assert.equal(used.uses, 1);
  assert.equal(used.lastRunAt, 1234567890);
  const before = auth.verify(token.jwt);
  assert.ok(before);
  const reissued = auth.rotateSecret({ reissue: true });
  assert.equal(reissued.length, 1);
  assert.notEqual(reissued[0].jwt, token.jwt);
  assert.equal(auth.verify(token.jwt), null);
  assert.equal(auth.verify(reissued[0].jwt).employeeId, 'E1001');
  assert.equal(auth.getToken(token.id).revoked, true);
  assert.equal(auth.getUser(user.id).name, null);
});

test('store：手工设置签名密钥（至少 24 位），留空自动生成 24 位以上随机密钥', () => {
  const dir = tmpDir();
  const auth = createAuth({ dir, logger: { warn() {} } });
  const { token } = withToken(auth, 'E1001', { expiresAt: Date.now() + 86400000 });
  assert.throws(() => auth.setSecret('short'), (e) => e.code === 'bad-request');
  const manual = 'my-custom-jwt-signing-secret-0123456789';
  const r = auth.setSecret(manual, { reissue: true });
  assert.equal(r.generated, false);
  assert.equal(auth.getSecret(), manual);
  assert.equal(auth.verify(token.jwt), null);
  assert.equal(r.reissued.length, 1);
  assert.ok(auth.verify(r.reissued[0].jwt));
  const reloaded = createAuth({ dir, logger: { warn() {} } });
  assert.equal(reloaded.getSecret(), manual);
  const auto = reloaded.setSecret('', { reissue: false });
  assert.equal(auto.generated, true);
  assert.match(reloaded.getSecret(), /^[0-9a-f]{48}$/);
});

test('store：reissueToken 默认撤销旧 token 并返回新 token', () => {
  const auth = mkAuth();
  const { user, token } = withToken(auth, 'E1001');
  const next = auth.reissueToken(user.id, { expiresAt: Date.now() + 2 * 86400000 });
  assert.notEqual(next.id, token.id);
  assert.equal(auth.getToken(token.id).revoked, true);
  assert.ok(auth.verify(next.jwt));
  assert.equal(auth.verify(token.jwt), null);
});

test('store：secret.json 损坏时自动重建，旧 token 失效但服务不崩溃', () => {
  const dir = tmpDir();
  const auth = createAuth({ dir, logger: { warn() {} } });
  const { token } = withToken(auth, 'E1001');
  assert.ok(auth.verify(token.jwt));
  fs.writeFileSync(path.join(dir, 'secret.json'), '{ broken', 'utf8');
  const next = createAuth({ dir, logger: { warn() {} } });
  assert.match(next.getSecret(), /^[0-9a-f]{48}$/);
  assert.equal(next.verify(token.jwt), null);
});

test('迁移：合并 ai-site 与 llm，严格状态、exp 取较晚，启用用户签发新 token，备份并幂等', () => {
  const base = fs.mkdtempSync(path.join(os.tmpdir(), 'df-auth-mig-'));
  const authDir = path.join(base, 'auth');
  const legacyAi = path.join(base, 'ai-site', 'users.json');
  const legacyLlm = path.join(base, 'llm.vault.json');
  fs.mkdirSync(path.dirname(legacyAi), { recursive: true });
  fs.writeFileSync(legacyAi, JSON.stringify({
    users: [
      { id: 'u-old', username: 'alice', exp: 2000000000, enabled: true, createdAt: 1000, uses: 3 },
      { id: 'u-old2', username: 'bob', exp: 2000000000, enabled: true },
      { id: 'u-old3', username: 'carol', exp: 2000000000, enabled: false },
    ],
    blacklist: ['bob'],
  }), 'utf8');
  fs.writeFileSync(legacyLlm, JSON.stringify({ v: 1 }), 'utf8');
  const legacyTokens = [
    { id: 't1', employeeId: 'alice', exp: 2100000000, iat: 1500, revoked: false },
    { id: 't2', employeeId: 'dave', exp: 1900000000, iat: 1600, revoked: false },
    { id: 't3', employeeId: 'erin', exp: 1900000000, iat: 1700, revoked: true },
  ];
  let stripped = 0;
  const auth = createAuth({
    dir: authDir,
    logger: { warn() {} },
    legacyAiSiteFile: legacyAi,
    legacyLlmFile: legacyLlm,
    getLegacyLlmTokens: () => ({ tokens: legacyTokens }),
    stripLegacyLlm: () => { stripped += 1; },
  });
  const r = auth.migrateLegacy();
  assert.equal(r.migrated, true);
  assert.equal(r.pending, false);
  assert.equal(r.users, 5);
  assert.equal(r.issued, 2); // alice + dave 启用且未撤销；bob/erin 撤销，carol 停用
  const users = auth.listUsers();
  const byId = Object.fromEntries(users.map((u) => [u.employeeId, u]));
  assert.equal(byId.alice.exp, 2100000000);
  assert.equal(byId.alice.hasToken, true);
  assert.equal(byId.bob.revoked, true);
  assert.equal(byId.bob.hasToken, false);
  assert.equal(byId.carol.enabled, false);
  assert.equal(byId.carol.hasToken, false);
  assert.equal(byId.dave.hasToken, true);
  assert.equal(byId.erin.revoked, true);
  assert.equal(byId.erin.hasToken, false);
  assert.equal(auth.meta().migrated, true);
  assert.equal(stripped, 1);
  const backups = fs.readdirSync(path.dirname(legacyAi)).filter((n) => n.startsWith('users.json.bak-'));
  assert.equal(backups.length, 1);
  const llmBackups = fs.readdirSync(path.dirname(legacyLlm)).filter((n) => n.startsWith('llm.vault.json.bak-'));
  assert.equal(llmBackups.length, 1);
  // 第二次迁移幂等
  const r2 = auth.migrateLegacy();
  assert.equal(r2.already, true);
  assert.equal(stripped, 1);
  assert.equal(fs.readdirSync(path.dirname(legacyAi)).filter((n) => n.startsWith('users.json.bak-')).length, 1);
});

test('迁移：旧 llm 密钥库锁定时延后合并，解锁后补齐用户与 token', () => {
  const base = fs.mkdtempSync(path.join(os.tmpdir(), 'df-auth-mig-pending-'));
  const legacyLlm = path.join(base, 'llm.vault.json');
  fs.writeFileSync(legacyLlm, JSON.stringify({ v: 1 }), 'utf8');
  let unlocked = false;
  let stripped = 0;
  const auth = createAuth({
    dir: path.join(base, 'auth'),
    logger: { warn() {} },
    legacyLlmFile: legacyLlm,
    getLegacyLlmTokens: () => (unlocked ? { tokens: [{ id: 't1', employeeId: 'E9', exp: 2000000000, iat: 1000, revoked: false }] } : null),
    stripLegacyLlm: () => { stripped += 1; },
  });
  const first = auth.migrateLegacy();
  assert.equal(first.migrated, true);
  assert.equal(first.pending, true);
  assert.equal(auth.listUsers().length, 0);
  assert.equal(stripped, 0);

  unlocked = true;
  const second = auth.migrateLegacy();
  assert.equal(second.migrated, true);
  assert.equal(second.pending, false);
  const users = auth.listUsers();
  assert.equal(users.length, 1);
  assert.equal(users[0].employeeId, 'E9');
  assert.equal(users[0].hasToken, true);
  assert.equal(stripped, 1);
  assert.equal(fs.readdirSync(base).filter((n) => n.startsWith('llm.vault.json.bak-')).length, 1);
});

test('迁移：旧 JWT 全部失效，新 token 可用', () => {
  const base = fs.mkdtempSync(path.join(os.tmpdir(), 'df-auth-mig2-'));
  const legacyAi = path.join(base, 'ai-site', 'users.json');
  fs.mkdirSync(path.dirname(legacyAi), { recursive: true });
  fs.writeFileSync(legacyAi, JSON.stringify({
    users: [{ id: 'u1', username: 'alice', jwt: 'old.jwt.value', exp: 2000000000, enabled: true }],
    blacklist: [],
  }), 'utf8');
  const auth = createAuth({
    dir: path.join(base, 'auth'),
    logger: { warn() {} },
    legacyAiSiteFile: legacyAi,
    legacyLlmFile: '',
  });
  const r = auth.migrateLegacy();
  assert.equal(r.migrated, true);
  assert.equal(auth.verify('old.jwt.value'), null);
  const u = auth.listUsers()[0];
  assert.equal(u.hasToken, true);
  const tok = auth.listTokensForUser('alice').find((t) => !t.revoked);
  assert.ok(tok?.jwt);
  assert.equal(auth.verify(tok.jwt).employeeId, 'alice');
});

test('迁移：数据损坏时不写 migrated，保留旧文件', () => {
  const base = fs.mkdtempSync(path.join(os.tmpdir(), 'df-auth-mig3-'));
  const legacyAi = path.join(base, 'ai-site', 'users.json');
  fs.mkdirSync(path.dirname(legacyAi), { recursive: true });
  fs.writeFileSync(legacyAi, '{ broken', 'utf8');
  const auth = createAuth({
    dir: path.join(base, 'auth'),
    logger: { warn() {} },
    legacyAiSiteFile: legacyAi,
    legacyLlmFile: '',
  });
  const r = auth.migrateLegacy();
  assert.equal(r.migrated, false);
  assert.equal(auth.meta().migrated, false);
  assert.equal(fs.readFileSync(legacyAi, 'utf8'), '{ broken');
});

function callMount(mount, { method = 'GET', path: p = '/api/auth/users', body = null, remoteAddress = '127.0.0.1' } = {}) {
  return new Promise((resolve) => {
    const req = {
      method, url: p, headers: {}, socket: { remoteAddress },
      on(ev, cb) {
        if (ev === 'data' && body) cb(Buffer.from(JSON.stringify(body)));
        if (ev === 'end') cb();
      },
    };
    const chunks = [];
    const res = {
      statusCode: 0, headers: {},
      writeHead(s, h) { this.statusCode = s; this.headers = h || {}; },
      end(s) { chunks.push(s || ''); resolve({ status: this.statusCode, body: JSON.parse(Buffer.concat(chunks.map((c) => Buffer.from(String(c)))).toString('utf8') || '{}') }); },
    };
    mount(req, res, new URL(p, 'http://x'));
  });
}

test('mount：CRUD/重发/查看 token/轮换，契约与错误码', async () => {
  const auth = mkAuth();
  const mount = createAuthMount({ auth, logger: { warn() {} } });

  const bad = await callMount(mount, { path: '/api/auth/users', remoteAddress: '10.0.0.2' });
  assert.equal(bad.status, 403);

  const created = await callMount(mount, { method: 'POST', path: '/api/auth/users', body: { employeeId: 'E1', name: 'Alice', expiresAt: Date.now() + 86400000 } });
  assert.equal(created.status, 200);
  assert.ok(created.body.token.jwt);
  assert.equal(created.body.user.employeeId, 'E1');
  assert.equal(created.body.user.hasToken, true);
  const id = created.body.user.id;

  const dup = await callMount(mount, { method: 'POST', path: '/api/auth/users', body: { employeeId: 'e1' } });
  assert.equal(dup.status, 409);
  assert.equal(dup.body.error, 'duplicate-employee');

  const list = await callMount(mount, { path: '/api/auth/users?q=ali' });
  assert.equal(list.status, 200);
  assert.equal(list.body.users.length, 1);
  assert.equal(list.body.users[0].jwt, undefined);

  const patched = await callMount(mount, { method: 'PATCH', path: `/api/auth/users/${id}`, body: { name: 'Bob', enabled: false } });
  assert.equal(patched.status, 200);
  assert.equal(patched.body.user.name, 'Bob');
  assert.equal(patched.body.user.enabled, false);

  const rev = await callMount(mount, { method: 'POST', path: `/api/auth/users/${id}/revoke`, body: { revoked: true } });
  assert.equal(rev.status, 200);
  assert.equal(rev.body.user.revoked, true);
  const back = await callMount(mount, { method: 'POST', path: `/api/auth/users/${id}/revoke`, body: { revoked: false } });
  assert.equal(back.body.user.revoked, false);
  const enabled = await callMount(mount, { method: 'PATCH', path: `/api/auth/users/${id}`, body: { enabled: true } });
  assert.equal(enabled.body.user.enabled, true);

  const tokens = await callMount(mount, { path: `/api/auth/users/${id}/token` });
  assert.equal(tokens.status, 200);
  assert.equal(tokens.body.tokens.length, 1);
  assert.ok(tokens.body.tokens[0].jwt);

  const reissued = await callMount(mount, { method: 'POST', path: `/api/auth/users/${id}/token`, body: { revokeOld: true } });
  assert.equal(reissued.status, 200);
  assert.ok(reissued.body.token.jwt);
  assert.equal(auth.verify(created.body.token.jwt), null);
  assert.ok(auth.verify(reissued.body.token.jwt));

  const rot = await callMount(mount, { method: 'POST', path: '/api/auth/rotate-secret', body: { reissue: true } });
  assert.equal(rot.status, 200);
  assert.equal(rot.body.rotated, true);
  assert.equal(rot.body.reissued.length, 1);
  assert.equal(auth.verify(reissued.body.token.jwt), null);
  assert.ok(auth.verify(rot.body.reissued[0].jwt));

  const setSec = await callMount(mount, { method: 'POST', path: '/api/auth/secret', body: { secret: 'm'.repeat(24), reissue: false } });
  assert.equal(setSec.status, 200);
  assert.equal(setSec.body.generated, false);
  const shortSec = await callMount(mount, { method: 'POST', path: '/api/auth/secret', body: { secret: 'short' } });
  assert.equal(shortSec.status, 400);

  const missing = await callMount(mount, { path: '/api/auth/users/nope/token' });
  assert.equal(missing.status, 404);
  const removed = await callMount(mount, { method: 'DELETE', path: `/api/auth/users/${id}` });
  assert.equal(removed.status, 200);
  const removedAgain = await callMount(mount, { method: 'DELETE', path: `/api/auth/users/${id}` });
  assert.equal(removedAgain.status, 404);
});

test('mount：用户列表返回在线状态与最近在线时间', async () => {
  const auth = mkAuth();
  const user = auth.createUser({ employeeId: 'E-ONLINE', name: 'Online User' });
  const mount = createAuthMount({ auth, logger: { warn() {} }, onlineUsers: () => ({ [user.id]: 98765 }) });
  const list = await callMount(mount, { path: '/api/auth/users' });
  assert.equal(list.status, 200);
  assert.equal(list.body.users[0].online, true);
  assert.equal(list.body.users[0].lastSeenAt, 98765);
});

test('mount：用户列表返回成员 IP+端口 与黑洞版本', async () => {
  const auth = mkAuth();
  const user = auth.createUser({ employeeId: 'E-INFO', name: 'Info User' });
  const mount = createAuthMount({
    auth,
    logger: { warn() {} },
    onlineUsers: () => ({ [user.employeeId]: 98765 }),
    userInfo: () => ({
      [user.employeeId]: {
        online: true, lastSeenAt: 98765,
        host: '10.0.0.8', port: 33333, hostname: 'pc8', version: 'v20261225',
      },
    }),
  });
  const list = await callMount(mount, { path: '/api/auth/users' });
  assert.equal(list.status, 200);
  assert.equal(list.body.users[0].online, true);
  assert.equal(list.body.users[0].lastSeenAt, 98765);
  assert.equal(list.body.users[0].host, '10.0.0.8');
  assert.equal(list.body.users[0].port, 33333);
  assert.equal(list.body.users[0].version, 'v20261225');
});

test('store：全局分组清单持久化，内置默认群组全员必属，大小写不敏感去重', () => {
  const dir = tmpDir();
  const auth = createAuth({ dir, logger: { warn() {} } });
  const DEF = '默认群组';
  assert.deepEqual(auth.listGroups(), [DEF]);
  auth.addGroup(' 研发部 ');
  auth.addGroup('研发部');
  assert.deepEqual(auth.listGroups(), [DEF, '研发部']);
  const user = auth.createUser({ employeeId: 'E1', groups: ['测试组', '研发部'] });
  assert.deepEqual(user.groups, [DEF, '测试组', '研发部']);
  const noGroups = auth.createUser({ employeeId: 'E2' });
  assert.deepEqual(noGroups.groups, [DEF]);
  auth.updateUser(user.id, { groups: ['运维组'] });
  assert.deepEqual(auth.getUser(user.id).groups, [DEF, '运维组']);
  assert.deepEqual(auth.listGroups(), [DEF, '研发部', '测试组', '运维组']);
  assert.throws(() => auth.addGroup(''), (e) => e.code === 'bad-request');
  assert.throws(() => auth.addGroup('x'.repeat(33)), (e) => e.code === 'bad-request');
  const reloaded = createAuth({ dir, logger: { warn() {} } });
  assert.deepEqual(reloaded.listGroups(), [DEF, '研发部', '测试组', '运维组']);
  assert.deepEqual(reloaded.getUserByEmployeeId('E2').groups, [DEF]);
});

test('mount：全局分组接口 GET/POST，含默认群组、去重与参数校验', async () => {
  const auth = mkAuth();
  const DEF = '默认群组';
  const mount = createAuthMount({ auth, logger: { warn() {} } });
  const empty = await callMount(mount, { path: '/api/auth/groups' });
  assert.equal(empty.status, 200);
  assert.deepEqual(empty.body.groups, [DEF]);
  assert.equal(empty.body.defaultGroup, DEF);
  const added = await callMount(mount, { method: 'POST', path: '/api/auth/groups', body: { name: ' 研发部 ' } });
  assert.equal(added.status, 200);
  assert.equal(added.body.group, '研发部');
  assert.deepEqual(added.body.groups, [DEF, '研发部']);
  const dup = await callMount(mount, { method: 'POST', path: '/api/auth/groups', body: { name: '研发部' } });
  assert.equal(dup.status, 200);
  assert.deepEqual(dup.body.groups, [DEF, '研发部']);
  const bad = await callMount(mount, { method: 'POST', path: '/api/auth/groups', body: { name: '' } });
  assert.equal(bad.status, 400);
  const after = await callMount(mount, { path: '/api/auth/groups' });
  assert.deepEqual(after.body.groups, [DEF, '研发部']);
});
