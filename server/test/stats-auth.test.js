import test from 'node:test';
import assert from 'node:assert/strict';
import { collectStatsAuthUsers, findStatsAuthUser, statsDisplayName, remapStatsNames } from '../stats-auth.js';

const USERS = [
  { id: 'u1', employeeId: 'z00196335', username: 'slxxzh11', name: '张三', enabled: true, revoked: false },
  { id: 'u2', employeeId: 'z00196336', username: '', name: '李四', enabled: true, revoked: false },
  { id: 'u3', employeeId: 'z00196337', username: 'dead', name: '', enabled: true, revoked: true },
  { id: 'u4', employeeId: 'z00196338', username: 'off', name: '', enabled: false, revoked: false },
];

test('collectStatsAuthUsers 只保留启用且未吊销的授权用户', () => {
  const list = collectStatsAuthUsers({ listUsers: () => USERS });
  assert.deepEqual(list.map((u) => u.employeeId), ['z00196335', 'z00196336']);
  assert.equal(list[0].username, 'slxxzh11');
});

test('collectStatsAuthUsers 附带在线状态与最近在线时间', () => {
  const list = collectStatsAuthUsers({ listUsers: () => USERS }, () => ({ u1: 12345 }));
  assert.equal(list[0].online, true);
  assert.equal(list[0].lastSeenAt, 12345);
  assert.equal(list[1].online, false);
  assert.equal(list[1].lastSeenAt, 0);
});

test('statsDisplayName 优先展示授权用户工号', () => {
  const list = collectStatsAuthUsers({ listUsers: () => USERS });
  assert.equal(statsDisplayName(list, 'u1', 'slxxzh11'), 'z00196335');
  assert.equal(statsDisplayName(list, '', 'slxxzh11'), 'z00196335');
  assert.equal(statsDisplayName(list, '', '张三'), 'z00196335');
  assert.equal(statsDisplayName(list, 'u2', ''), 'z00196336');
  assert.equal(statsDisplayName(list, 'unknown', 'raw-name'), 'raw-name');
});

test('findStatsAuthUser 按用户名/姓名/工号匹配', () => {
  const list = collectStatsAuthUsers({ listUsers: () => USERS });
  assert.equal(findStatsAuthUser(list, { userName: 'slxxzh11' })?.id, 'u1');
  assert.equal(findStatsAuthUser(list, { userName: '李四' })?.id, 'u2');
  assert.equal(findStatsAuthUser(list, { userId: 'z00196336' })?.id, 'u2');
});

test('remapStatsNames 把统计行里的 OS 用户名映射为工号', () => {
  const list = collectStatsAuthUsers({ listUsers: () => USERS });
  const out = remapStatsNames({
    users: [{ userId: '', userName: 'slxxzh11', messages: 2, chars: 4 }],
    months: [{ userId: '', userName: 'slxxzh11', month: '2026-10', messages: 2, chars: 4 }],
    days: [{ userId: 'u2', userName: '', day: '2026-10-01', messages: 1, chars: 1 }],
    voidSessionDays: [],
    sessions: [],
  }, list);
  assert.equal(out.users[0].userName, 'z00196335');
  assert.equal(out.months[0].userName, 'z00196335');
  assert.equal(out.days[0].userName, 'z00196336');
});
