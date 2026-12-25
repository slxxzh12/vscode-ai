import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {
  isRemoteEnabled, isRemoteWebAllowed, loadRemoteAccess, saveRemoteAccess,
  resolveRemoteTtlMs, REMOTE_TTL_MAX_MS, REMOTE_TTL_DEFAULT_MS,
} from '../remote-access.js';

function tmpFile() {
  return path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'df-remote-access-')), 'collab', 'remote.json');
}

test('默认关闭：文件不存在/损坏/缺少有效期/已过期都视为不允许远程访问', () => {
  const file = tmpFile();
  const empty = { enabled: false, expiresAt: 0, webEnabled: false, accessToken: '' };
  assert.deepEqual(loadRemoteAccess(file), empty);
  assert.equal(isRemoteEnabled(null), false);
  assert.equal(isRemoteWebAllowed(null), false);
  assert.equal(isRemoteEnabled({ enabled: true, expiresAt: 0 }), false);
  assert.equal(isRemoteEnabled({ enabled: true, expiresAt: 1000 }, 1001), false);
  assert.equal(isRemoteEnabled({ enabled: true, expiresAt: 1000 }, 999), true);
  assert.equal(isRemoteWebAllowed({ enabled: true, expiresAt: 1000, webEnabled: false }, 999), false);
  assert.equal(isRemoteWebAllowed({ enabled: true, expiresAt: 1000, webEnabled: true }, 999), true);
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, 'not json', 'utf8');
  assert.deepEqual(loadRemoteAccess(file), empty);
  fs.writeFileSync(file, JSON.stringify({ enabled: true }), 'utf8');
  assert.deepEqual(loadRemoteAccess(file), empty);
});

test('saveRemoteAccess 落盘带有效期/网页允许/Token，loadRemoteAccess 读回（含自动建目录）', () => {
  const file = tmpFile();
  const exp = Date.now() + 3600000;
  saveRemoteAccess(file, { enabled: true, expiresAt: exp, webEnabled: true, accessToken: 'a.b.c' });
  assert.deepEqual(loadRemoteAccess(file), { enabled: true, expiresAt: exp, webEnabled: true, accessToken: 'a.b.c' });
  assert.equal(isRemoteEnabled(loadRemoteAccess(file)), true);
  assert.equal(isRemoteWebAllowed(loadRemoteAccess(file)), true);
  saveRemoteAccess(file, { enabled: true, expiresAt: exp });
  assert.deepEqual(loadRemoteAccess(file), { enabled: true, expiresAt: exp, webEnabled: false, accessToken: '' });
  assert.equal(isRemoteWebAllowed(loadRemoteAccess(file)), false);
  saveRemoteAccess(file, { enabled: false, expiresAt: exp });
  assert.deepEqual(loadRemoteAccess(file), { enabled: false, expiresAt: 0, webEnabled: false, accessToken: '' });
});

test('resolveRemoteTtlMs：默认 30 分钟，最长不超过 4 小时', () => {
  assert.equal(REMOTE_TTL_MAX_MS, 4 * 3600 * 1000);
  assert.equal(REMOTE_TTL_DEFAULT_MS, 30 * 60 * 1000);
  assert.equal(resolveRemoteTtlMs(), REMOTE_TTL_DEFAULT_MS);
  assert.equal(resolveRemoteTtlMs({}), REMOTE_TTL_DEFAULT_MS);
  assert.equal(resolveRemoteTtlMs({ hours: 0.5 }), 30 * 60 * 1000);
  assert.equal(resolveRemoteTtlMs({ hours: 1 }), 1 * 3600 * 1000);
  assert.equal(resolveRemoteTtlMs({ hours: 4 }), REMOTE_TTL_MAX_MS);
  assert.equal(resolveRemoteTtlMs({ hours: 100 }), REMOTE_TTL_MAX_MS);
  assert.equal(resolveRemoteTtlMs({ hours: -1 }), REMOTE_TTL_DEFAULT_MS);
});
