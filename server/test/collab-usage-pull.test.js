import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createPairHarness } from '../collaboration/engine.js';

test('USAGE_PULL：成员向群主拉取用量汇总', async () => {
  const h = await createPairHarness({ skipSkills: true });
  try {
    const [A, B] = h.nodes;
    A.verifyAccessToken = (tk) => tk === 'good';
    A.ensureGroup();
    const jr = await B.joinByLink({ host: '127.0.0.1', port: 39991, token: 'good' });
    assert.equal(jr.code, 'joined');

    A.peers = { list: () => ({ m1: { machineId: 'm1', messages: 5 }, m2: { machineId: 'm2', messages: 8 } }) };
    const r = await B.pullUsageFrom();
    assert.equal(r.code, 'ok');
    assert.equal(r.members.m2.messages, 8);
  } finally { await h.stop(); }
});

test('USAGE_PULL：返回服务器端全部已连接成员（无上报也出现）并合并各自用量', async () => {
  const h = await createPairHarness({ skipSkills: true });
  try {
    const [A, B] = h.nodes;
    A.verifyAccessToken = (tk) => tk === 'good';
    A.ensureGroup();
    const jr = await B.joinByLink({ host: '127.0.0.1', port: 39991, token: 'good' });
    assert.equal(jr.code, 'joined');

    A.peers = { list: () => ({ m1: { machineId: 'm1', username: 'u1', messages: 5, input: 11 } }) };
    const r = await B.pullUsageFrom();
    assert.equal(r.code, 'ok');
    assert.equal(r.members.m1.messages, 5);
    assert.ok(r.members[A.pub.machineId], '服务器本机作为成员返回');
    assert.ok(r.members[B.pub.machineId], '已连接客户端即使未上报用量也返回');
    assert.equal(r.members[B.pub.machineId].host, B.pub.host);
  } finally { await h.stop(); }
});

test('USAGE_PULL：快照带全部成员的每日用量（按 days 取窗口），并合并 Server 本机黑洞统计', async () => {
  const h = await createPairHarness({ skipSkills: true });
  try {
    const [A, B] = h.nodes;
    A.verifyAccessToken = (tk) => tk === 'good';
    A.ensureGroup();
    const jr = await B.joinByLink({ host: '127.0.0.1', port: 39991, token: 'good' });
    assert.equal(jr.code, 'joined');

    let capturedDays = null;
    const oldId = 'old-same-user';
    A.peers = {
      list: () => ({
        m1: { machineId: 'm1', username: 'u1', messages: 5 },
        [oldId]: { machineId: oldId, username: A.pub.username, messages: 1 },
      }),
      listDaily: (mid, days) => {
        capturedDays = days;
        return {
          m1: { '2026-12-01': { messages: 3, chatMessages: 1 } },
          [oldId]: { '2026-12-01': { messages: 9 } },
        };
      },
    };
    A.setLocalUsageSnapshot(() => ({
      voidMessages: 9, voidChars: 99,
      voidSessionDays: [{ day: '2026-12-01', sessionId: 's1', tabName: 't1', messages: 9, chars: 99 }],
    }));

    const r = await B.pullUsageFrom(null, { days: 7 });
    assert.equal(r.code, 'ok');
    assert.equal(capturedDays, 7);
    assert.equal(r.daily.m1['2026-12-01'].messages, 3);
    assert.equal(r.daily[oldId], undefined, '旧身份不进入每日用量');
    assert.equal(r.members[A.pub.machineId].voidMessages, 9);
    assert.equal(r.members[A.pub.machineId].voidSessionDays.length, 1);
  } finally { await h.stop(); }
});

test('MEMBER_HEARTBEAT：客户端心跳写入 Server，快照在线状态一致且超时离线', async () => {
  const { COLLAB_HEARTBEAT_TIMEOUT_MS } = await import('@devflow/shared/collab');
  const h = await createPairHarness({ skipSkills: true });
  try {
    const [A, B] = h.nodes;
    A.verifyAccessToken = (tk) => tk === 'good';
    A.ensureGroup();
    await B.joinByLink({ host: '127.0.0.1', port: 39991, token: 'good' });

    const sent = await B.sendHeartbeats();
    assert.ok(sent.length >= 1);
    assert.ok(sent.every((x) => x.ok));
    assert.deepEqual(await A.sendHeartbeats(), []);

    const now = Date.now();
    const hubSnap = A.serverSnapshot(now);
    assert.equal(hubSnap.online[A.pub.machineId], true);
    assert.equal(hubSnap.online[B.pub.machineId], true);

    const pull = await B.pullUsageFrom();
    assert.equal(pull.code, 'ok');
    assert.equal(pull.online[A.pub.machineId], true);
    assert.equal(pull.online[B.pub.machineId], true);
    assert.equal(pull.server.id, A.pub.machineId);
    assert.equal(pull.server.host, '127.0.0.1');
    assert.deepEqual(Object.keys(pull.members).sort(), Object.keys(hubSnap.members).sort());

    A.store.setMemberHeartbeat(B.pub.machineId, now - COLLAB_HEARTBEAT_TIMEOUT_MS - 1000);
    assert.equal(A.serverSnapshot(now).online[B.pub.machineId], false);
  } finally { await h.stop(); }
});

test('MEMBER_HEARTBEAT：非成员被拒', async () => {
  const h = await createPairHarness({ skipSkills: true });
  try {
    const [A] = h.nodes;
    A.ensureGroup();
    const r = A._inHeartbeat({ from: { machineId: 'ghost' }, payload: {} });
    assert.equal(r.ok, false);
    assert.equal(r.error, 'not-member');
  } finally { await h.stop(); }
});

test('USAGE_PULL：非成员被拒', async () => {
  const h = await createPairHarness({ skipSkills: true });
  try {
    const [A] = h.nodes;
    A.ensureGroup();
    const r = A._inUsagePull({ from: { machineId: 'ghost' } });
    assert.equal(r.ok, false);
    assert.equal(r.error, 'not-member');
  } finally { await h.stop(); }
});

test('pullDownloads / _inPullDownloads 不再透传 usage，也不改本地 peers', async () => {
  const h = await createPairHarness({ skipSkills: true });
  try {
    const [A, B] = h.nodes;
    A.verifyAccessToken = (tk) => tk === 'good';
    A.ensureGroup();
    await B.joinByLink({ host: '127.0.0.1', port: 39991, token: 'good' });
    A.peers = { list: () => ({ m1: { machineId: 'm1', messages: 5 } }) };
    let upserted = 0;
    B.peers = { upsert: () => { upserted += 1; }, list: () => ({}) };

    const r = await B.pullDownloads();
    assert.equal(r.code, 'ok');
    assert.equal(upserted, 0, '不应把群主用量合并进本地 peers');

    const incoming = await A.handleIncoming(B._sign('pull-downloads', {}));
    assert.equal(incoming.ok, true);
    assert.equal(incoming.data.usage, undefined);
  } finally { await h.stop(); }
});
