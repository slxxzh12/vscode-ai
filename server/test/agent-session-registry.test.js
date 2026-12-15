import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createAgentSessionRegistry } from '../agent-session-registry.js';

test('agent-session-registry：启动记录 → 发现会话 ID 后挂到 sessionId 下', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'df-asr-'));
  try {
    const file = path.join(dir, 'agent-sessions.json');
    const reg = createAgentSessionRegistry({ file });
    reg.recordLaunch({ jobId: 'j_1', agentId: 'nga', cwd: 'D:/repo', env: { XDG_DATA_HOME: 'D:/port/opencode-data' }, name: 'US1' });
    assert.equal(reg.find('ses_1'), null);
    reg.attachSession('j_1', 'ses_1', { agentId: 'nga', cwd: 'D:/repo', env: { XDG_DATA_HOME: 'D:/port/opencode-data' } });
    const hit = reg.find('ses_1', { agentId: 'nga' });
    assert.equal(hit.cwd, 'D:/repo');
    assert.equal(hit.jobId, 'j_1');
    assert.deepEqual(hit.env, { XDG_DATA_HOME: 'D:/port/opencode-data' });
    assert.equal(reg.find('ses_1', { agentId: 'claudecode' }), null);
    const raw = JSON.parse(fs.readFileSync(file, 'utf8'));
    assert.equal(raw.records['job:j_1'], undefined);
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }
});

test('agent-session-registry：findByJob 支持启动中暂存与 attach 后的记录', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'df-asr-job-'));
  try {
    const reg = createAgentSessionRegistry({ file: path.join(dir, 'agent-sessions.json') });
    reg.recordLaunch({ jobId: 'j_9', agentId: 'nga', cwd: 'D:/repo' });
    assert.equal(reg.findByJob('j_9').cwd, 'D:/repo');
    reg.attachSession('j_9', 'ses_9', { agentId: 'nga', cwd: 'D:/repo' });
    assert.equal(reg.findByJob('j_9').agentSessionId, 'ses_9');
    assert.equal(reg.findByJob('j_none'), null);
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }
});

test('agent-session-registry：recordSession 直接按会话 ID 记录并可覆盖更新', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'df-asr-'));
  try {
    const reg = createAgentSessionRegistry({ file: path.join(dir, 'agent-sessions.json') });
    reg.recordSession('ses_x', { agentId: 'nga', cwd: 'D:/a' });
    reg.recordSession('ses_x', { name: '新标题' });
    const hit = reg.find('ses_x');
    assert.equal(hit.cwd, 'D:/a');
    assert.equal(hit.name, '新标题');
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }
});
