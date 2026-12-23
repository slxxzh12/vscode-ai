import { test } from 'node:test';
import assert from 'node:assert/strict';
import { COLLAB_HEARTBEAT_TIMEOUT_MS } from '@devflow/shared/collab';
import { collectMemberOnlineUsers } from '../auth/online.js';

function makeEngine({ selfEmp = '', groups = [], heartbeats = {} } = {}) {
  return {
    pub: { machineId: 'self:22222', employeeId: selfEmp },
    store: {
      listMemberHeartbeats: () => heartbeats,
      listGroups: () => groups,
    },
  };
}

test('collectMemberOnlineUsers：本机自身始终在线，并带 employeeId', () => {
  const out = collectMemberOnlineUsers({ engine: makeEngine({ selfEmp: 'E-SELF' }), now: 5000 });
  assert.equal(out['E-SELF'], 5000);
});

test('collectMemberOnlineUsers：成员心跳按 JWT 身份展示在线，超时后离线', () => {
  const now = 100000;
  const groups = [{
    hubId: 'self:22222',
    members: [
      { machineId: 'self:22222', authEmployeeId: 'E-SELF' },
      { machineId: 'c1:22222', authEmployeeId: 'E-1', employeeId: 'E-1' },
      { machineId: 'c2:22222', employeeId: 'E-2' },
      { machineId: 'c3:22222', employeeId: 'E-3' },
    ],
  }];
  const heartbeats = {
    'c1:22222': now - 1000,
    'c2:22222': now - COLLAB_HEARTBEAT_TIMEOUT_MS - 1,
  };
  const out = collectMemberOnlineUsers({ engine: makeEngine({ selfEmp: 'E-SELF', groups, heartbeats }), now });
  assert.equal(out['E-SELF'], now);
  assert.equal(out['E-1'], now - 1000);
  assert.equal(out['E-2'], undefined);
  assert.equal(out['E-3'], undefined);
});

test('collectMemberOnlineUsers：无 engine / 无身份时安全返回', () => {
  assert.deepEqual(collectMemberOnlineUsers({ engine: null }), {});
  const out = collectMemberOnlineUsers({ engine: makeEngine({ groups: [{ members: [{ machineId: 'x' }] }] }), now: 10 });
  assert.deepEqual(out, {});
});
