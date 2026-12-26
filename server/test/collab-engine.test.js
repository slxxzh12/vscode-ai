import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { CollabEngine, createPairHarness } from '../collaboration/engine.js';
import { CollabStore } from '../collaboration/store.js';
import { loadIdentity } from '../collaboration/identity.js';

function tmp() { return fs.mkdtempSync(path.join(os.tmpdir(), 'collab-eng-')); }

// A 开启访问（verifyAccessToken）并建群；B 粘贴链接入群
async function groupUp(A, B) {
  A.verifyAccessToken = (tk) => tk === 'good';
  A.ensureGroup();
  const r = await B.joinByLink({ host: '127.0.0.1', port: 39991, token: 'good' });
  assert.equal(r.code, 'joined');
  return r.group;
}

test('multi-group: ensureGroup 幂等且成员去重', () => {
  return createPairHarness({ skipSkills: true }).then(async (h) => {
    try {
      const A = h.nodes[0];
      const g1 = A.ensureGroup();
      const g2 = A.ensureGroup();
      assert.equal(g1.id, A.pub.machineId);
      assert.equal(g2.id, A.pub.machineId);
      assert.equal(g1.name, `${A.pub.username}@${A.pub.host}:${A.pub.port}`);
      assert.equal(A.store.getGroup().members.length, 1);
      assert.equal(A.store.getGroup().hubId, A.pub.machineId);
      assert.equal(A.store.listGroups().length, 1);
    } finally { await h.stop(); }
  });
});

test('setAdvertised 刷新自有群名为 工号@IP:端口', async () => {
  const h = await createPairHarness({ skipSkills: true });
  try {
    const [A] = h.nodes;
    A.store.upsertGroup({ id: 'legacy', name: 'test', hubId: A.pub.machineId, createdAt: 1, members: [{ ...A.pub }] });
    A.identity.employeeId = 'E5';
    A.setAdvertised({ host: '10.1.2.3', port: 8888 });
    assert.equal(A.store.findGroup('legacy').name, 'E5@10.1.2.3:8888');
  } finally { await h.stop(); }
});

test('setAdvertised 收到 loopback host 时改用真实网卡 IP', async () => {
  const h = await createPairHarness({ skipSkills: true });
  try {
    const [A] = h.nodes;
    A.setAdvertised({ host: '127.0.0.1', port: 22222 });
    assert.notEqual(A.pub.host, '127.0.0.1');
    assert.ok(!A.pub.host.startsWith('127.'));
  } finally { await h.stop(); }
});

test('setAdvertised 收到通配 host 时改用真实网卡 IP', async () => {
  const h = await createPairHarness({ skipSkills: true });
  try {
    const [A] = h.nodes;
    A.setAdvertised({ host: '0.0.0.0', port: 22222 });
    assert.notEqual(A.pub.host, '0.0.0.0');
    assert.ok(A.pub.host.length > 0);
  } finally { await h.stop(); }
});

test('multi-group: joinByLink 校验令牌后入群并记录 hub', async () => {
  const h = await createPairHarness({ skipSkills: true });
  try {
    const [A, B] = h.nodes;
    A.verifyAccessToken = (tk) => tk === 'good';
    A.ensureGroup();
    B.ensureGroup();
    const bad = await B.joinByLink({ host: '127.0.0.1', port: 39991, token: 'bad' });
    assert.equal(bad.code, 'bad-token');
    const ok = await B.joinByLink({ host: '127.0.0.1', port: 39991, token: 'good' });
    assert.equal(ok.code, 'joined');
    assert.equal(B.store.findGroup(ok.group.id).members.length, 2);
    assert.equal(B.store.findGroup(ok.group.id).hubId, A.pub.machineId);
    assert.equal(A.store.getGroup().members.length, 2);
    assert.equal(B.store.listGroups().length, 2, 'B 自有群 + 加入的群');
    assert.ok(B.store.ownedGroup(B.pub.machineId), 'B 自有群保留');
    assert.ok(B.store.findGroup(ok.group.id), 'B 含 A 的群');
  } finally { await h.stop(); }
});

test('reconnectHub：Server 换 IP/端口后用已保存 token 直接重连并替换旧群', async () => {
  const h = await createPairHarness({ skipSkills: true });
  try {
    const [A, B] = h.nodes;
    A.verifyAccessToken = (tk) => tk === 'good';
    A.ensureGroup();
    const first = await B.joinByLink({ host: '127.0.0.1', port: 39991, token: 'good' });
    assert.equal(first.code, 'joined');
    const oldId = first.group.id;
    assert.equal(B.store.getHubToken(oldId), 'good');

    // 模拟 Server 换 IP 并换端口：machineId/群 id 变化
    A.identity.machineId = '10.0.0.9:39992';
    const newGroup = A.ensureGroup();
    assert.notEqual(newGroup.id, oldId);

    const r = await B.reconnectHub({ groupId: oldId, host: '10.0.0.9', port: 39992 });
    assert.equal(r.code, 'joined');
    assert.equal(r.group.id, newGroup.id);
    assert.equal(B.store.getHubToken(newGroup.id), 'good');
    assert.equal(B.store.findGroup(oldId), null, '旧群记录已移除');
    const joined = B.store.findGroup(newGroup.id);
    const hub = joined.members.find((m) => m.machineId === A.pub.machineId);
    assert.equal(hub.host, '10.0.0.9');
    assert.equal(hub.port, 39992);
  } finally { await h.stop(); }
});

test('reconnectHub：没有 token 时返回 no-token，不发起连接', async () => {
  const h = await createPairHarness({ skipSkills: true });
  try {
    const [A, B] = h.nodes;
    A.verifyAccessToken = () => null;
    B.store.upsertGroup({ id: 'g-old', name: 'old', hubId: 'h-old', createdAt: 1, members: [{ machineId: B.pub.machineId }] });
    const r = await B.reconnectHub({ groupId: 'g-old', host: '10.0.0.9', port: 22222 });
    assert.equal(r.code, 'no-token');
  } finally { await h.stop(); }
});

test('joinByLink：JWT 校验返回工号时，群主记录成员为 JWT 的 employeeId', async () => {
  const h = await createPairHarness({ skipSkills: true });
  try {
    const [A, B] = h.nodes;
    B.identity.employeeId = 'SELF-ID';
    A.verifyAccessToken = (tk) => (tk === 'jwt-token' ? { employeeId: 'E778', username: 'jwt-user' } : null);
    A.ensureGroup();
    const r = await B.joinByLink({ host: '127.0.0.1', port: 39991, token: 'jwt-token' });
    assert.equal(r.code, 'joined');
    const member = A.store.getGroup().members.find((m) => m.machineId === B.pub.machineId);
    assert.ok(member);
    assert.equal(member.employeeId, 'E778');
    assert.equal(member.username, 'jwt-user');
    assert.deepEqual(r.user, { username: 'jwt-user', employeeId: 'E778' });
    // 成员后续上报自有资料（MEMBER_INFO）也不能覆盖 JWT 认定的工号与用户名
    await B.registerSelfAssets();
    const again = A.store.getGroup().members.find((m) => m.machineId === B.pub.machineId);
    assert.equal(again.employeeId, 'E778');
    assert.equal(again.username, 'jwt-user');
  } finally { await h.stop(); }
});

test('同一应用换 JWT 重新入群：顶替旧身份，不产生第二条成员', async () => {
  const h = await createPairHarness({ skipSkills: true });
  try {
    const [A, B] = h.nodes;
    A.verifyAccessToken = (tk) => (tk === 'jwt-old' ? { employeeId: 'E001', username: 'old-user' }
      : (tk === 'jwt-new' ? { employeeId: 'E002', username: 'new-user' } : null));
    A.ensureGroup();
    const first = await B.joinByLink({ host: '127.0.0.1', port: 39991, token: 'jwt-old' });
    assert.equal(first.code, 'joined');
    assert.equal(A.store.getGroup().members.find((m) => m.machineId === B.pub.machineId).employeeId, 'E001');

    const dropped = [];
    A.peers = { remove: (ids) => { dropped.push(...(Array.isArray(ids) ? ids : [ids])); return ids.length; }, get: () => null, list: () => ({}) };
    const second = await B.joinByLink({ host: '127.0.0.1', port: 39991, token: 'jwt-new' });
    assert.equal(second.code, 'joined');
    const members = A.store.getGroup().members.filter((m) => m.machineId === B.pub.machineId);
    assert.equal(members.length, 1);
    assert.equal(members[0].employeeId, 'E002');
    assert.equal(members[0].username, 'new-user');
    assert.equal(A.store.getGroup().members.length, 2);
    assert.deepEqual(dropped, [B.pub.machineId]);
  } finally { await h.stop(); }
});

test('同一 IP+端口以新身份（新 machineId 或新密钥）重新入群：顶替旧成员', async () => {
  const h = await createPairHarness({ skipSkills: true });
  try {
    const [A, B] = h.nodes;
    A.verifyAccessToken = () => ({ employeeId: 'E1', username: 'u' });
    A.ensureGroup();
    const r1 = await B.joinByLink({ host: '127.0.0.1', port: 39991, token: 't' });
    assert.equal(r1.code, 'joined');
    const oldId = B.pub.machineId;
    const oldAddr = { host: B.pub.host, port: B.pub.port };
    assert.equal(A.store.getGroup().members.length, 2);

    // 同地址、新 machineId（旧式随机身份）重新接入
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'collab-rejoin-'));
    const store2 = new CollabStore({ file: path.join(dir, 'collab.json') });
    const id2 = loadIdentity({ file: path.join(dir, 'identity.json'), username: 'bob2', host: '127.0.0.1', port: 0 });
    const C = new CollabEngine({ store: store2, identity: id2 });
    C.setAdvertised({ host: oldAddr.host, port: oldAddr.port });
    assert.notEqual(C.pub.machineId, oldId);
    C.peer = { post: (host, port, envelope) => A.handleIncoming(JSON.parse(JSON.stringify(envelope))).then((r) => (r.ok ? { ok: true, data: r.data } : { ok: false, error: r.error })) };
    const dropped = [];
    A.peers = { remove: (ids) => { dropped.push(...(Array.isArray(ids) ? ids : [ids])); return ids.length; }, get: () => null, list: () => ({}) };
    const joined = await C.joinByLink({ host: '127.0.0.1', port: 39991, token: 't' });
    assert.equal(joined.code, 'joined');
    const ids = A.store.getGroup().members.map((m) => m.machineId);
    assert.equal(ids.includes(oldId), false, '旧身份已被顶替');
    assert.equal(ids.includes(C.pub.machineId), true);
    assert.equal(A.store.getGroup().members.length, 2);
    assert.deepEqual(dropped, [oldId]);

    // 同 machineId、同地址但换了密钥对（应用重装身份）也顶替旧公钥
    const oldPub = A.store.getGroup().members.find((m) => m.machineId === C.pub.machineId).publicKey;
    const dir3 = fs.mkdtempSync(path.join(os.tmpdir(), 'collab-rejoin-'));
    const id3 = loadIdentity({ file: path.join(dir3, 'identity.json'), username: 'bob3', host: '127.0.0.1', port: 0 });
    const D = new CollabEngine({ store: new CollabStore({ file: path.join(dir3, 'collab.json') }), identity: id3 });
    D.identity.machineId = C.pub.machineId;
    D.setAdvertised({ host: oldAddr.host, port: oldAddr.port });
    D.peer = { post: (host, port, envelope) => A.handleIncoming(JSON.parse(JSON.stringify(envelope))).then((r) => (r.ok ? { ok: true, data: r.data } : { ok: false, error: r.error })) };
    const re = await D.joinByLink({ host: '127.0.0.1', port: 39991, token: 't' });
    assert.equal(re.code, 'joined');
    const member = A.store.getGroup().members.find((m) => m.machineId === C.pub.machineId);
    assert.equal(member.publicKey, D.pub.publicKey);
    assert.notEqual(member.publicKey, oldPub);
  } finally { await h.stop(); }
});

test('hubOnline：已连接的 Server 可达为在线，不可达为离线', async () => {
  const h = await createPairHarness({ skipSkills: true });
  try {
    const [A, B] = h.nodes;
    A.verifyAccessToken = () => ({ employeeId: 'E1', username: 'u' });
    A.ensureGroup();
    const r = await B.joinByLink({ host: '127.0.0.1', port: 39991, token: 't' });
    assert.equal(r.code, 'joined');
    const on = await B.hubOnline();
    assert.equal(on.online, true);
    assert.equal(on.code, 'ok');
    B.peer = { post: async () => ({ ok: false, error: 'down' }) };
    const off = await B.hubOnline();
    assert.equal(off.online, false);
    assert.equal(off.code, 'unreachable');
  } finally { await h.stop(); }
});

test('membersOnline：探测群成员在线状态（本机恒在线，可达成员在线）', async () => {
  const h = await createPairHarness({ skipSkills: true });
  try {
    const [A, B] = h.nodes;
    A.verifyAccessToken = () => ({ employeeId: 'E1', username: 'u' });
    const g = A.ensureGroup();
    const r = await B.joinByLink({ host: '127.0.0.1', port: 39991, token: 't' });
    assert.equal(r.code, 'joined');
    const on = await A.membersOnline(g.id);
    assert.equal(on.code, 'ok');
    assert.equal(on.online[A.pub.machineId], true);
    assert.equal(on.online[B.pub.machineId], true);
    const orig = A.peer.post;
    A.peer = { post: async (host, port, env, headers, path, opts) => (
      env && env.type === 'update-check' ? { ok: false, error: 'down' } : orig(host, port, env, headers, path, opts)
    ) };
    const off = await A.membersOnline(g.id);
    assert.equal(off.online[A.pub.machineId], true);
    assert.equal(off.online[B.pub.machineId], false);
  } finally { await h.stop(); }
});

test('发布任务按有效期清理：已过期任务被删除，未过期任务保留', async () => {
  const h = await createPairHarness({ skipSkills: true });
  try {
    const [A] = h.nodes;
    const now = Date.now();
    A.store.addWorkflowTask({ id: 'old', groupId: A.pub.machineId, name: 'old.zip', createdAt: now - 1000, expiresAt: now - 1, targets: [] });
    A.store.addWorkflowTask({ id: 'new', groupId: A.pub.machineId, name: 'new.zip', createdAt: now - 1000, expiresAt: now + 60000, targets: [] });
    A.store.setWorkflowRun('old', { taskId: 'old', status: 'done' });
    const list = A.listWorkflowTasks();
    assert.deepEqual(list.map((t) => t.id), ['new']);
    assert.equal(A.store.findWorkflowTask('old'), null);
    assert.equal(A.store.getWorkflowRun('old'), null);
  } finally { await h.stop(); }
});

test('群内分发 skill → 对方 inbox → 安装', async () => {
  const h = await createPairHarness({ skipSkills: false });
  try {
    const [A, B] = h.nodes;
    // 给 A 造一个本机 skill
    const skillDir = path.join(A.skillsRoot, 'demo');
    fs.mkdirSync(skillDir, { recursive: true });
    fs.writeFileSync(path.join(skillDir, 'SKILL.md'), '# demo', 'utf8');
    const g = await groupUp(A, B);
    const dist = await A.distributeToGroup(g.id, ['demo']);
    assert.equal(dist.failures.length, 0, JSON.stringify(dist.failures));
    const inbox = B.store.listInbox();
    assert.equal(inbox.length, 1, 'B inbox 有一条');
    const item = inbox[0];
    assert.equal(item.skillName, 'demo');
    await B.installInbox(item.id);
    assert.equal(B.store.findInbox(item.id).status, 'installed');
    assert.ok(fs.existsSync(path.join(B.skillsRoot, 'demo', 'SKILL.md')), '已安装到 B 技能目录');
  } finally { await h.stop(); }
});

test('切换工具目录：分发源/安装目标跟所选工具走，upload 留档 + 群系统消息', async () => {
  const h = await createPairHarness({ skipSkills: true });
  try {
    const [A, B] = h.nodes;
    const customA = path.join(tmp(), 'custom-a');
    const customB = path.join(tmp(), 'custom-b');
    // A 切到自定义工具目录并造一个 skill；B 也切到另一个自定义目录作安装目标
    assert.equal(A.setTool({ agentId: 'custom', customRoot: customA }).root, customA);
    assert.equal(B.setTool({ agentId: 'custom', customRoot: customB }).root, customB);
    const skillDir = path.join(A.skillRoot(), 'demo');
    fs.mkdirSync(skillDir, { recursive: true });
    fs.writeFileSync(path.join(skillDir, 'SKILL.md'), '# demo', 'utf8');
    const g = await groupUp(A, B);
    const dist = await A.distributeToGroup(g.id, ['demo']);
    assert.equal(dist.failures.length, 0, JSON.stringify(dist.failures));
    // upload 目录留档 + outbox 记录
    assert.equal(A.store.listOutbox().length, 1);
    const out = A.store.listOutbox()[0];
    assert.equal(out.kind, 'skill');
    assert.ok(fs.existsSync(path.join(A.uploadDir, out.storedFile)), 'upload 目录存在 zip');
    const rm = A.removeOutbox(out.id);
    assert.equal(rm.code, 'ok');
    assert.equal(A.store.listOutbox().length, 0, '删除后 outbox 清空');
    assert.ok(!fs.existsSync(path.join(A.uploadDir, out.storedFile)), 'upload 留档同步删除');
    // B 收到的 zip 落在 download 目录；安装到 B 所选工具目录
    const item = B.store.listInbox()[0];
    assert.ok(item.zipPath.startsWith(B.downloadDir), 'zip 落 download 目录');
    await B.installInbox(item.id);
    assert.ok(fs.existsSync(path.join(customB, 'demo', 'SKILL.md')), '安装到 B 所选工具目录');
    // 分发后 A 群聊出现系统留痕
    const sys = A.store.listChatMessages(g.id).find((m) => m.kind === 'system');
    assert.ok(sys && sys.text.includes('demo'), '有分发留痕系统消息');
  } finally { await h.stop(); }
});

test('群内发文件：A 推送 → B 落 download 目录，sha256 校验 + 群系统消息', async () => {
  const h = await createPairHarness({ skipSkills: true });
  try {
    const [A, B] = h.nodes;
    const g = await groupUp(A, B);
    const payload = Buffer.from('hello-devflow-file', 'utf8');
    const sent = await A.sendFileToGroup(g.id, { fileName: 'notes.txt', data: payload });
    assert.equal(sent.code, 'ok', JSON.stringify(sent));
    assert.equal(sent.failures.length, 0, JSON.stringify(sent.failures));
    const inbox = B.store.listInbox();
    assert.equal(inbox.length, 1);
    const item = inbox[0];
    assert.equal(item.kind, 'file');
    assert.equal(item.fileName, 'notes.txt');
    assert.ok(item.zipPath.startsWith(B.downloadDir), '文件落 download 目录');
    assert.equal(fs.readFileSync(item.zipPath, 'utf8'), 'hello-devflow-file', '内容一致');
    // A 侧 outbox 留档 + upload 目录文件
    const out = A.store.listOutbox()[0];
    assert.equal(out.kind, 'file');
    assert.ok(fs.existsSync(path.join(A.uploadDir, out.storedFile)), 'upload 目录有文件留档');
    // sha256 篡改 → 拒收
    const bad = A._sign('file-push', { groupId: g.id, fileName: 'x.bin', hash: '0'.repeat(64), size: payload.length, b64: payload.toString('base64') });
    const r = await B.handleIncoming(bad);
    assert.equal(r.ok, false);
    assert.equal(B.store.listInbox().length, 1, '篡改文件未被接收');
    // 群系统留痕
    const sys = A.store.listChatMessages(g.id).find((m) => m.kind === 'system');
    assert.ok(sys && sys.text.includes('notes.txt'), '发文件留痕存在');
  } finally { await h.stop(); }
});

test('验签失败的消息被丢弃（伪造信封直接进 inbound）', async () => {
  const h = await createPairHarness({ skipSkills: true });
  try {
    const [, B] = h.nodes;
    // 用 B 自己的 profile（公钥有效）但签名坏 → 应被拒
    const fake = { type: 'chat-send', from: { ...B.pub }, payload: {}, ts: Date.now(), sig: 'bad' };
    const result = await B.engine.handleIncoming(fake);
    assert.equal(result.ok, false);
  } finally { await h.stop(); }
});

test('pull-sync 拉取对方群与 groupSkills', async () => {
  const h = await createPairHarness({ skipSkills: false });
  try {
    const [A, B] = h.nodes;
    const skillDir = path.join(A.skillsRoot, 'demo');
    fs.mkdirSync(skillDir, { recursive: true });
    fs.writeFileSync(path.join(skillDir, 'SKILL.md'), '# demo', 'utf8');
    const g = await groupUp(A, B);
    await A.distributeToGroup(g.id, ['demo']);
    // B 向 A pull-sync 后应看到群与 skill 清单
    const r = await B.pullSync(A.pub.machineId, { groupIds: [g.id] });
    assert.equal(r.code, 'ok');
    B.applyPull(r.data);
    const gs = B.store.listGroupSkills(g.id);
    assert.ok(gs.some((s) => s.skillName === 'demo'), 'pull 后能看到群内 skill 清单');
  } finally { await h.stop(); }
});

test('publishUpdate 写 update.json 且只含选中文件；checkUpdate 版本比较', async () => {
  const h = await createPairHarness({ skipSkills: false });
  try {
    const [A, B] = h.nodes;
    await groupUp(A, B);
    A.writeDownload('group.json', Buffer.from('{"x":1}'), 'group');
    A.writeDownload('usage.json', Buffer.from('{"y":2}'), 'usage');
    const pub = A.publishUpdate(['group.json']);
    assert.equal(pub.code, 'ok');
    assert.equal(pub.update.files.length, 1);
    assert.equal(pub.update.files[0].name, 'group.json');
    assert.equal(A.readUpdate().version, pub.update.version);

    const chk = await B.checkUpdate(A.pub.machineId);
    assert.equal(chk.code, 'ok');
    assert.equal(chk.newer, true);
    assert.equal(chk.update.files[0].name, 'group.json');
  } finally { await h.stop(); }
});

test('applyUpdate accept 只拉选中文件；reject 也推进版本且不改文件', async () => {
  const h = await createPairHarness({ skipSkills: false });
  try {
    const [A, B] = h.nodes;
    await groupUp(A, B);
    A.writeDownload('group.json', Buffer.from('G'), 'group');
    A.writeDownload('usage.json', Buffer.from('U'), 'usage');
    A.publishUpdate(['group.json']);

    const acc = await B.applyUpdate({ masterId: A.pub.machineId, action: 'accept' });
    assert.equal(acc.code, 'ok');
    assert.deepEqual(acc.files, ['group.json']);
    assert.ok(fs.existsSync(path.join(B.downloadsDir, 'group.json')));
    assert.ok(!fs.existsSync(path.join(B.downloadsDir, 'usage.json')), '未勾选的不该被拉取');

    const pub2 = A.publishUpdate(['usage.json']);
    const rej = await B.applyUpdate({ masterId: A.pub.machineId, action: 'reject' });
    assert.equal(rej.action, 'reject');
    assert.equal(rej.version, pub2.update.version);
    const chk = await B.checkUpdate(A.pub.machineId);
    assert.equal(chk.newer, false, 'reject 后同版本不再提示');
  } finally { await h.stop(); }
});

test('_inUpdateCheck/_inListDownloads 非成员被拒', () => {
  return createPairHarness({ skipSkills: true }).then(async (h) => {
    try {
      const [A, B] = h.nodes;
      A.ensureGroup();
      assert.equal(A._inUpdateCheck({ from: B.pub, payload: {} }).ok, false);
      assert.equal(A._inListDownloads({ from: B.pub, payload: {} }).ok, false);
    } finally { await h.stop(); }
  });
});

test('Ⱥ���棺Ⱥ�����ú��� member-sync �·�����Ա����Ⱥ������', async () => {
  const h = await createPairHarness({ skipSkills: true });
  try {
    const [A, B] = h.nodes;
    await groupUp(A, B);
    const r = await A.setAnnouncement('���� 18:00 ���棬�����°�ǰ�ύ');
    assert.equal(r.ok, true);
    await new Promise((res) => setTimeout(res, 200));
    assert.equal(A.store.getGroup().announcement, '���� 18:00 ���棬�����°�ǰ�ύ');
    assert.equal(B.store.getGroup().announcement, '���� 18:00 ���棬�����°�ǰ�ύ');
    const denied = await B.setAnnouncement('������Ч');
    assert.equal(denied.ok, false);
    assert.equal(denied.error, 'not-hub');
  } finally { await h.stop(); }
});

test('Ⱥ������ַ��renameGroup ǩ���㲥�󣬳�Ա��Ⱥ��ָ���µ�ַ', async () => {
  const h = await createPairHarness({ skipSkills: true });
  try {
    const [A, B] = h.nodes;
    await groupUp(A, B);
    // ģ�� A ���˶����ַ��host/port �仯���������ߣ�
    A.identity.host = '10.9.9.9';
    A.identity.port = 45678;
    const moved = await A.announceIfMoved();
    assert.equal(moved.ok, true, JSON.stringify(moved));
    await new Promise((res) => setTimeout(res, 200));
    const hubInB = B.store.getGroup().members.find((m) => m.machineId === A.pub.machineId);
    assert.equal(hubInB.host, '10.9.9.9');
    assert.equal(hubInB.port, 45678);
    assert.equal(B.store.getGroup().name, `${A.pub.username}@10.9.9.9:45678`);
    assert.equal(B.store.getGroup().hubId, A.pub.machineId);
    // ��ַû��ʱ������ν�㲥
    const again = await A.announceIfMoved();
    assert.equal(again.unchanged, true);
  } finally { await h.stop(); }
});

test('Ⱥ�����£���Ⱥ��ǩ����֪�� hubId����Ա�������Ⱥ��', async () => {
  const h = await createPairHarness({ skipSkills: true });
  try {
    const [A, B] = h.nodes;
    const g = await groupUp(A, B);
    const g2 = { ...A.store.getGroup(), hubId: B.pub.machineId, members: [...A.store.getGroup().members, { ...B.pub }] };
    await A._broadcastMemberSync(g2);
    await new Promise((res) => setTimeout(res, 200));
    assert.equal(B.store.getGroup().hubId, B.pub.machineId);
  } finally { await h.stop(); }
});

test('Ⱥ������ַ����ʹȺ��û�䣬Ⱥ��������¼�� host/port ����Ҳ���Զ��㲥', async () => {
  const h = await createPairHarness({ skipSkills: true });
  try {
    const [A, B] = h.nodes;
    await groupUp(A, B);
    const g = A.store.getGroup();
    const hub = g.members.find((m) => m.machineId === A.pub.machineId);
    hub.port = 1111;                       // ���졸���ؼ�¼�¾ɡ���Ⱥ��ǡ�õ��ڵ�ǰ �û���@host:port
    g.name = `${A.pub.username}@${A.pub.host}:${A.pub.port}`;
    A.store.upsertGroup(g);

    const r = await A.announceIfMoved();
    assert.equal(r.ok, true);
    await new Promise((res) => setTimeout(res, 200));
    const hubInB = B.store.getGroup().members.find((m) => m.machineId === A.pub.machineId);
    assert.equal(hubInB.port, A.pub.port);
  } finally { await h.stop(); }
});

test('joinByLink 用实际连通地址覆盖服务器自报地址，同机多端口入群不覆盖群主地址', async () => {
  const h = await createPairHarness({ skipSkills: true });
  try {
    const [A, B] = h.nodes;
    A.verifyAccessToken = (tk) => tk === 'good';
    const g0 = A.ensureGroup();
    const badHub = g0.members.find((m) => m.machineId === A.pub.machineId);
    badHub.host = '0.0.0.0';
    badHub.port = 1;
    A.store.upsertGroup(g0);
    const r = await B.joinByLink({ host: '127.0.0.1', port: 39991, token: 'good' });
    assert.equal(r.code, 'joined');
    const hubInB = B.store.getGroup().members.find((m) => m.machineId === A.pub.machineId);
    assert.equal(hubInB.host, '127.0.0.1');
    assert.equal(hubInB.port, 39991);

    const before = A.store.getGroup().members.find((m) => m.machineId === A.pub.machineId);
    const keptHost = before.host;
    const keptPort = before.port;
    const res = await A._inJoin({ from: { ...A.pub, host: '127.0.0.1', port: 55555 }, payload: { token: 'good' } });
    assert.equal(res.ok, true);
    const after = A.store.getGroup().members.find((m) => m.machineId === A.pub.machineId);
    assert.equal(after.host, A.pub.host);
    assert.equal(after.port, A.pub.port);
    assert.notEqual(after.port, 55555);
    assert.ok(keptPort > 0 && keptHost.length > 0);
  } finally { await h.stop(); }
});

test('Server 名称随群资料下发给成员，修改后广播同步', async () => {
  const h = await createPairHarness({ skipSkills: true });
  try {
    const [A, B] = h.nodes;
    A.serverName = '研发服务器';
    await groupUp(A, B);
    await new Promise((res) => setTimeout(res, 120));
    assert.equal(B.store.getGroup().serverName, '研发服务器');
    await A.setServerName('测试服务器');
    await new Promise((res) => setTimeout(res, 120));
    assert.equal(B.store.getGroup().serverName, '测试服务器');
  } finally { await h.stop(); }
});

test('leaveGroup: client leaves joined server group and hub removes member', async () => {
  const h = await createPairHarness({ skipSkills: true });
  try {
    const [A, B] = h.nodes;
    A.verifyAccessToken = (tk) => tk === 'good';
    A.ensureGroup();
    const joined = await B.joinByLink({ host: '127.0.0.1', port: 39991, token: 'good' });
    assert.equal(joined.code, 'joined');
    const gid = joined.group.id;
    assert.ok(B.store.listGroups().some((g) => g.id === gid));
    assert.ok(A.store.getGroup().members.some((m) => m.machineId === B.pub.machineId));

    const own = await A.leaveGroup(gid);
    assert.equal(own.code, 'own-group');
    const r = await B.leaveGroup(gid);
    assert.equal(r.code, 'ok');
    assert.equal(B.store.findGroup(gid), null);
    assert.equal(A.store.getGroup().members.some((m) => m.machineId === B.pub.machineId), false);
  } finally { await h.stop(); }
});
