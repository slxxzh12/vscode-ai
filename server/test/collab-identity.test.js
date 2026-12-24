import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { loadIdentity } from '../collaboration/identity.js';
import { saveRemoteAccess } from '../remote-access.js';

function tmpFile() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'collab-id-'));
  return path.join(dir, 'identity.json');
}

test('首次生成 identity 并持久化；二次加载复用', () => {
  const f = tmpFile();
  const a = loadIdentity({ file: f, username: 'alice', host: '192.168.1.5', port: 3001 });
  assert.ok(a.machineId);
  assert.equal(a.username, 'alice');
  assert.ok(a.publicKey.includes('PUBLIC KEY'));
  assert.ok(a.privateKey.includes('PRIVATE KEY'));
  const b = loadIdentity({ file: f, username: 'alice', host: '192.168.1.5', port: 3001 });
  assert.equal(b.machineId, a.machineId);
  assert.equal(b.publicKey, a.publicKey);
  assert.equal(b.privateKey, a.privateKey);
});

test('用户名/host/port 更新会被刷新', () => {
  const f = tmpFile();
  loadIdentity({ file: f, username: 'alice', host: '192.168.1.5', port: 3001 });
  const c = loadIdentity({ file: f, username: 'bob', host: '0.0.0.0', port: 3999 });
  assert.equal(c.username, 'bob');
  assert.notEqual(c.host, '0.0.0.0');
  assert.notEqual(c.host, '127.0.0.1');
  assert.equal(c.port, 3999);
});

test('loopback 绑定地址不写入对外 host，改用本机非回环地址', () => {
  const f = tmpFile();
  const id = loadIdentity({ file: f, host: '127.0.0.1', port: 3001 });
  assert.ok(!/^127\./.test(id.host));
  assert.ok(id.machineId.startsWith(`${id.host}:`));
});

test('工号 employeeId 持久化；未探测到时不覆盖已存值', () => {
  const f = tmpFile();
  loadIdentity({ file: f, username: 'alice', employeeId: 'E123', host: '192.168.1.5', port: 3001 });
  const again = loadIdentity({ file: f, username: 'alice', host: '192.168.1.5', port: 3001 });
  assert.equal(again.employeeId, 'E123');
  const explicit = loadIdentity({ file: f, username: 'alice', employeeId: 'E999', host: '192.168.1.5', port: 3001 });
  assert.equal(explicit.employeeId, 'E999');
});

test('缺 username 时回退系统用户名', () => {
  const f = tmpFile();
  const id = loadIdentity({ file: f, host: '127.0.0.1', port: 3001 });
  assert.ok(id.username.length > 0);
});

test('开关远程访问（开关落盘）不重置公钥/私钥与 machineId', () => {
  const idFile = tmpFile();
  const remoteFile = path.join(path.dirname(idFile), 'remote.json');
  const before = loadIdentity({ file: idFile, host: '127.0.0.1', port: 3001 });

  saveRemoteAccess(remoteFile, { enabled: true, expiresAt: Date.now() + 3600000 });   // 开启
  const opened = loadIdentity({ file: idFile, host: '0.0.0.0', port: 3001 });
  assert.equal(opened.machineId, before.machineId);
  assert.equal(opened.publicKey, before.publicKey);
  assert.equal(opened.privateKey, before.privateKey);

  saveRemoteAccess(remoteFile, { enabled: false, expiresAt: 0 });         // 关闭
  const closed = loadIdentity({ file: idFile, host: '127.0.0.1', port: 3001 });
  assert.equal(closed.machineId, before.machineId);
  assert.equal(closed.publicKey, before.publicKey);
  assert.equal(closed.privateKey, before.privateKey);
});

test('每个应用实例独立身份：不同端口各自 machineId（IP+端口）与公私钥', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'collab-id-'));
  const a = loadIdentity({ file: path.join(dir, 'ports', '111', 'identity.json'), host: '127.0.0.1', port: 111 });
  const b = loadIdentity({ file: path.join(dir, 'ports', '222', 'identity.json'), host: '127.0.0.1', port: 222 });
  assert.notEqual(a.machineId, b.machineId);
  assert.notEqual(a.publicKey, b.publicKey);
  assert.notEqual(a.privateKey, b.privateKey);
  assert.ok(a.machineId.endsWith(':111'));
  assert.ok(b.machineId.endsWith(':222'));
  assert.equal(a.port, 111);
  assert.equal(b.port, 222);
});

test('同一 IP+端口重启保持身份与密钥；换 IP 生成新身份', () => {
  const f = tmpFile();
  const a = loadIdentity({ file: f, host: '192.168.1.5', port: 3001 });
  const again = loadIdentity({ file: f, host: '192.168.1.5', port: 3001 });
  assert.equal(a.machineId, '192.168.1.5:3001');
  assert.equal(again.machineId, a.machineId);
  assert.equal(again.publicKey, a.publicKey);
  assert.equal(again.privateKey, a.privateKey);
  const moved = loadIdentity({ file: f, host: '10.0.0.9', port: 3001 });
  assert.equal(moved.machineId, '10.0.0.9:3001');
  assert.notEqual(moved.publicKey, a.publicKey);
});

test('端口未知（0）时退回随机 UUID 并持久化', () => {
  const f = tmpFile();
  const a = loadIdentity({ file: f, host: '127.0.0.1', port: 0 });
  assert.ok(a.machineId);
  assert.ok(!a.machineId.endsWith(':0'));
  const b = loadIdentity({ file: f, host: '127.0.0.1', port: 0 });
  assert.equal(b.machineId, a.machineId);
  assert.equal(b.publicKey, a.publicKey);
});
