import { test } from 'node:test';
import assert from 'node:assert/strict';
import { resolveAgentRunArgsTemplate, agentRunFamily, buildAgentRunArgs } from '../agent-run-args.js';

test('codex 非交互参数与家族', () => {
  const codex = { id: 'codex', cmd: 'codex.cmd' };
  assert.equal(agentRunFamily(codex), 'codex');
  assert.equal(
    resolveAgentRunArgsTemplate(codex),
    'exec --skip-git-repo-check --dangerously-bypass-approvals-and-sandbox {prompt}',
  );
  assert.deepEqual(
    buildAgentRunArgs(resolveAgentRunArgsTemplate(codex), 'do it'),
    ['exec', '--skip-git-repo-check', '--dangerously-bypass-approvals-and-sandbox', 'do it'],
  );
});

test('codex 配置了 runArgs 时优先用配置', () => {
  assert.equal(resolveAgentRunArgsTemplate({ id: 'codex', cmd: 'codex.cmd', runArgs: 'exec {prompt}' }), 'exec {prompt}');
});
