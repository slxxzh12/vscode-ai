import { test } from 'node:test';
import assert from 'node:assert/strict';
import { resolveInviteDays, resolveInviteDaysAllowForever, DEFAULT_INVITE_DAYS, MAX_INVITE_DAYS, isPeerRequest, resolveBindHost, hostRestartNeeded, LOOPBACK_HOST, PUBLIC_HOST, rotatingPassword, verifyRotatingPassword, PASSWORD_ROTATE_MS } from '../remote-gate.js';

test('resolveInviteDays：默认 1 天，允许 1..100，>100 收敛到 100，非法回退默认', () => {
  assert.equal(resolveInviteDays({}), DEFAULT_INVITE_DAYS);
  assert.equal(resolveInviteDays({ days: 1 }), 1);
  assert.equal(resolveInviteDays({ days: 7 }), 7);
  assert.equal(resolveInviteDays({ days: 30 }), 30);
  assert.equal(resolveInviteDays({ days: MAX_INVITE_DAYS }), MAX_INVITE_DAYS);
  assert.equal(resolveInviteDays({ days: 101 }), MAX_INVITE_DAYS);
  assert.equal(resolveInviteDays({ days: 9999 }), MAX_INVITE_DAYS);
  assert.equal(resolveInviteDays({ days: 0 }), DEFAULT_INVITE_DAYS);
  assert.equal(resolveInviteDays({ days: -3 }), DEFAULT_INVITE_DAYS);
  assert.equal(resolveInviteDays({ days: 'x' }), DEFAULT_INVITE_DAYS);
  assert.equal(resolveInviteDays({ days: 2.6 }), 3);
});

test('resolveInviteDays：兼容旧 hours 字段', () => {
  assert.equal(resolveInviteDays({ hours: 48 }), 2);
  assert.equal(resolveInviteDays({ hours: 4 }), 1);
});

test('isPeerRequest：peer 与用量上报/多模态识别的 POST 放行，其余拒绝', () => {
  assert.equal(isPeerRequest('/api/collab/peer', 'POST'), true);
  assert.equal(isPeerRequest('/api/usage/report', 'POST'), true);
  assert.equal(isPeerRequest('/api/usage/multimodal', 'POST'), true);
  assert.equal(isPeerRequest('/api/usage/report', 'GET'), false);
  assert.equal(isPeerRequest('/api/usage/multimodal', 'GET'), false);
  assert.equal(isPeerRequest('/api/collab/downloads', 'POST'), false);
  assert.equal(isPeerRequest('/api/collab/stats', 'POST'), false);
});

test('resolveInviteDaysAllowForever：days=0 表示长期，其它沿用 resolveInviteDays', () => {
  assert.equal(resolveInviteDaysAllowForever({ days: 0 }), 0);
  assert.equal(resolveInviteDaysAllowForever({ days: '0' }), 0);
  assert.equal(resolveInviteDaysAllowForever({}), DEFAULT_INVITE_DAYS);
  assert.equal(resolveInviteDaysAllowForever({ days: 7 }), 7);
  assert.equal(resolveInviteDaysAllowForever({ days: 9999 }), MAX_INVITE_DAYS);
});

test('resolveBindHost��master ��ֻ��ػ���master ���� 0.0.0.0��env ��������', () => {
  assert.equal(LOOPBACK_HOST, '127.0.0.1');
  assert.equal(PUBLIC_HOST, '0.0.0.0');
  assert.equal(resolveBindHost({ masterOn: false }), '127.0.0.1');
  assert.equal(resolveBindHost({ masterOn: true }), '0.0.0.0');
  assert.equal(resolveBindHost({ masterOn: false, envHost: '0.0.0.0' }), '0.0.0.0');
  assert.equal(resolveBindHost({ masterOn: true, envHost: '192.168.1.9' }), '192.168.1.9');
  assert.equal(resolveBindHost({ masterOn: false, envHost: '   ' }), '127.0.0.1');
});

test('hostRestartNeeded���л� master ״̬�뵱ǰ�󶨲�һ��ʱҪ������', () => {
  assert.equal(hostRestartNeeded({ current: '127.0.0.1', masterOn: true }), true);
  assert.equal(hostRestartNeeded({ current: '0.0.0.0', masterOn: true }), false);
  assert.equal(hostRestartNeeded({ current: '0.0.0.0', masterOn: false }), true);
  assert.equal(hostRestartNeeded({ current: '127.0.0.1', masterOn: false }), false);
  assert.equal(hostRestartNeeded({ current: '127.0.0.1', masterOn: true, envHost: '127.0.0.1' }), false);
});

test('rotatingPassword：每小时轮换，接受当前与上一窗口', () => {
  const t0 = Date.UTC(2026, 0, 1, 0, 0, 0);
  assert.equal(PASSWORD_ROTATE_MS, 3600000);
  const p = rotatingPassword('invite-token', t0);
  assert.equal(p.length, 8);
  assert.equal(rotatingPassword('invite-token', t0 + 1000), p);
  assert.equal(verifyRotatingPassword('invite-token', p, t0 + 1000), true);
  const next = rotatingPassword('invite-token', t0 + PASSWORD_ROTATE_MS);
  assert.notEqual(next, p);
  assert.equal(verifyRotatingPassword('invite-token', p, t0 + PASSWORD_ROTATE_MS), true);
  assert.equal(verifyRotatingPassword('invite-token', next, t0 + PASSWORD_ROTATE_MS), true);
  assert.equal(verifyRotatingPassword('invite-token', p, t0 + PASSWORD_ROTATE_MS * 3), false);
});

