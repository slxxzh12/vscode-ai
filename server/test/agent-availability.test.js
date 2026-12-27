import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { isCommandAvailable, pickUsableAgent } from '../agent-availability.js';

function tmp() { return fs.mkdtempSync(path.join(os.tmpdir(), 'agent-avail-')); }
function envFor(dir) { return { PATH: dir, Path: dir, PATHEXT: '.COM;.EXE;.BAT;.CMD' }; }

test('isCommandAvailable：在 PATH 目录里按 PATHEXT 查找命令', () => {
  const dir = tmp();
  fs.writeFileSync(path.join(dir, 'mytool.cmd'), '');
  const env = envFor(dir);
  assert.equal(isCommandAvailable('mytool', { env, platform: 'win32' }), true);
  assert.equal(isCommandAvailable('missing-tool-xyz', { env, platform: 'win32' }), false);
  assert.equal(isCommandAvailable('', { env, platform: 'win32' }), false);
});

test('pickUsableAgent：默认不可用时优先回退 opencode，再回退首个可用 Agent', () => {
  const dir = tmp();
  fs.writeFileSync(path.join(dir, 'opencode.cmd'), '');
  const env = envFor(dir);
  const preferred = { id: 'nga', cmd: 'nga' };
  const list = [{ id: 'claude', cmd: 'claude' }, { id: 'nga', cmd: 'nga' }, { id: 'opencode', cmd: 'opencode' }];
  assert.equal(pickUsableAgent(preferred, list, { env, platform: 'win32' }).id, 'opencode');

  const dir2 = tmp();
  fs.writeFileSync(path.join(dir2, 'other-agent.cmd'), '');
  const env2 = envFor(dir2);
  const list2 = [{ id: 'claude', cmd: 'claude' }, { id: 'nga', cmd: 'nga' }, { id: 'other', cmd: 'other-agent' }];
  assert.equal(pickUsableAgent(preferred, list2, { env: env2, platform: 'win32' }).id, 'other');

  const available = pickUsableAgent({ id: 'custom', cmd: 'other-agent' }, list2, { env: env2, platform: 'win32' });
  assert.equal(available.id, 'custom');
});
