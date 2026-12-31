import test from 'node:test';
import assert from 'node:assert/strict';
import { tokenFromReq, isEmbedMemberUser, isEmbedShellPath, createEmbedAuth } from '../embed-auth.js';

test('tokenFromReq 支持 X-DF-Token / Bearer / query token', () => {
  assert.equal(tokenFromReq({ headers: { 'x-df-token': ' a ' }, url: '/' }), 'a');
  assert.equal(tokenFromReq({ headers: { authorization: 'Bearer b' }, url: '/' }), 'b');
  assert.equal(tokenFromReq({ headers: {}, url: '/embed?token=c' }), 'c');
  assert.equal(tokenFromReq({ headers: {}, url: '/' }), '');
});

test('isEmbedMemberUser 仅匹配本 Server 群成员身份', () => {
  const groups = [{ hubId: 'me', members: [{ employeeId: 'E1', authEmployeeId: 'E1', username: 'alice' }] }];
  assert.equal(isEmbedMemberUser({ user: { employeeId: 'E1' }, groups, selfId: 'me' }), true);
  assert.equal(isEmbedMemberUser({ user: { username: 'alice' }, groups, selfId: 'me' }), true);
  assert.equal(isEmbedMemberUser({ user: { employeeId: 'E2' }, groups, selfId: 'me' }), false);
  assert.equal(isEmbedMemberUser({ user: { employeeId: 'E1' }, groups, selfId: 'other' }), false);
});

test('isEmbedShellPath 只放行 /embed 与静态资源', () => {
  assert.equal(isEmbedShellPath('/embed'), true);
  assert.equal(isEmbedShellPath('/assets/index-abc.js'), true);
  assert.equal(isEmbedShellPath('/favicon.svg'), true);
  assert.equal(isEmbedShellPath('/api/pipeline/pipelines'), false);
  assert.equal(isEmbedShellPath('/api/scheduler/jobs'), false);
  assert.equal(isEmbedShellPath('/other'), false);
});

test('createEmbedAuth 校验 Server 模式 + JWT + 群成员', () => {
  const groups = [{ hubId: 'me', members: [{ employeeId: 'E1' }] }];
  const resolve = createEmbedAuth({
    auth: { verify: (tk) => (tk === 'good' ? { id: 'u1', employeeId: 'E1', username: 'alice' } : null) },
    getGroups: () => groups,
    getSelfId: () => 'me',
    isServerModeOn: () => true,
  });
  assert.ok(resolve({ headers: { 'x-df-token': 'good' }, url: '/' }));
  assert.equal(resolve({ headers: { 'x-df-token': 'bad' }, url: '/' }), null);
  const off = createEmbedAuth({
    auth: { verify: () => ({ employeeId: 'E1' }) },
    getGroups: () => groups, getSelfId: () => 'me', isServerModeOn: () => false,
  });
  assert.equal(off({ headers: { 'x-df-token': 'good' }, url: '/' }), null);
});
