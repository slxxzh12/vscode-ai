import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { loadServerMode, saveServerMode, loadServerName, saveServerName, loadServerModeConfig, defaultServerName } from '../server-mode.js';

function tmpFile() {
  return path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'df-server-mode-')), 'collab', 'server-mode.json');
}

test('Server 模式开关默认关闭，损坏文件按关闭处理', () => {
  const file = tmpFile();
  assert.equal(loadServerMode(file), false);
  assert.equal(loadServerMode(''), false);
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, 'not json', 'utf8');
  assert.equal(loadServerMode(file), false);
  fs.writeFileSync(file, JSON.stringify({ enabled: 'yes' }), 'utf8');
  assert.equal(loadServerMode(file), false);
});

test('saveServerMode 持久化开关并能读回', () => {
  const file = tmpFile();
  assert.equal(saveServerMode(file, true), true);
  assert.equal(loadServerMode(file), true);
  assert.equal(saveServerMode(file, false), false);
  assert.equal(loadServerMode(file), false);
});

test('Server 名称默认取本机用户名，可自定义并持久化，开关切换不丢名称', () => {
  const file = tmpFile();
  assert.equal(loadServerName(file), defaultServerName());
  assert.equal(loadServerModeConfig(file).name, defaultServerName());

  assert.equal(saveServerName(file, '  研发服务器  '), '研发服务器');
  assert.equal(loadServerName(file), '研发服务器');

  saveServerMode(file, true);
  assert.equal(loadServerName(file), '研发服务器');
  saveServerMode(file, false);
  assert.equal(loadServerName(file), '研发服务器');

  // 清空名称回落到默认用户名
  assert.equal(saveServerName(file, '   '), defaultServerName());
  assert.equal(loadServerName(file), defaultServerName());
});
