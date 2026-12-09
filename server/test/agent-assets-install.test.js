import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { installAgentAssets, defaultAgentAssetTargets } from '../agent-assets-install.js';

function tmp(prefix = 'df-assets-') { return fs.mkdtempSync(path.join(os.tmpdir(), prefix)); }
function write(p, content = 'x') { fs.mkdirSync(path.dirname(p), { recursive: true }); fs.writeFileSync(p, content, 'utf8'); }

test('installAgentAssets：skills/workflows/agents 装到 opencode 与 Claude，缺失才补', () => {
  const sourceRoot = tmp();
  write(path.join(sourceRoot, '.opencode', 'skills', 'grp', 's1', 'SKILL.md'), 'skill');
  write(path.join(sourceRoot, '.opencode', 'workflows', '100_wf', '100_p.md'), 'prompt');
  write(path.join(sourceRoot, '.opencode', 'agents', 'developer.md'), 'agent');
  const opencodeRoot = tmp('df-oc-');
  const claudeRoot = tmp('df-cc-');
  const targets = defaultAgentAssetTargets({ opencodeRoot, claudeRoot });
  assert.deepEqual(targets.map((t) => t.id), ['opencode', 'claudecode']);

  const r = installAgentAssets({ sourceRoot, targets });
  assert.equal(r.installed, 6);
  for (const root of [opencodeRoot, claudeRoot]) {
    assert.ok(fs.existsSync(path.join(root, 'skills', 'grp', 's1', 'SKILL.md')));
    assert.ok(fs.existsSync(path.join(root, 'workflows', '100_wf', '100_p.md')));
    assert.ok(fs.existsSync(path.join(root, 'agents', 'developer.md')));
  }

  const again = installAgentAssets({ sourceRoot, targets });
  assert.equal(again.installed, 0);
});

test('installAgentAssets：不覆盖已存在条目', () => {
  const sourceRoot = tmp();
  write(path.join(sourceRoot, '.opencode', 'agents', 'a.md'), 'new');
  const opencodeRoot = tmp('df-oc-');
  write(path.join(opencodeRoot, 'agents', 'a.md'), 'old');
  const r = installAgentAssets({ sourceRoot, targets: [{ id: 'opencode', root: opencodeRoot }] });
  assert.equal(r.installed, 0);
  assert.equal(fs.readFileSync(path.join(opencodeRoot, 'agents', 'a.md'), 'utf8'), 'old');
});

test('defaultAgentAssetTargets：目录不存在则不纳入', () => {
  const opencodeRoot = tmp('df-oc-');
  const missingClaude = path.join(tmp('df-none-'), 'nope');
  const list = defaultAgentAssetTargets({ opencodeRoot, claudeRoot: missingClaude });
  assert.deepEqual(list.map((t) => t.id), ['opencode']);
});
