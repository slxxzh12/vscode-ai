import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { syncAgentsRules } from '../pipeline/agents-rules-sync.js';

function tmpRepo() {
  return fs.mkdtempSync(path.join(os.tmpdir(), 'df-rules-'));
}

test('syncAgentsRules：复制 AGENTS.md 引用的合法相对 .md（保留相对路径）', () => {
  const repo = tmpRepo();
  const rules = path.join(tmpRepo(), '.opencode', 'rules');
  fs.mkdirSync(path.join(repo, 'docs'), { recursive: true });
  fs.writeFileSync(path.join(repo, 'docs', 'a.md'), '# A\n', 'utf8');
  fs.writeFileSync(path.join(repo, 'guide.md'), '# G\n', 'utf8');
  fs.mkdirSync(path.join(repo, 'docs', 'dir.md'), { recursive: true });
  fs.writeFileSync(path.join(repo, 'AGENTS.md'), [
    'Read [A](docs/a.md#section) and `guide.md`.',
    'Also [out](../escape.md), [web](https://example.com/x.md), [abs](' + path.join(repo, 'guide.md').replace(/\\/g, '/') + '), docs/dir.md, missing.md',
  ].join('\n'), 'utf8');
  const r = syncAgentsRules(repo, rules);
  assert.equal(r.ok, true);
  assert.equal(r.copied, 2);
  assert.equal(fs.readFileSync(path.join(rules, 'docs', 'a.md'), 'utf8'), '# A\n');
  assert.equal(fs.readFileSync(path.join(rules, 'guide.md'), 'utf8'), '# G\n');
  assert.ok(r.skipped >= 4);
  assert.equal(fs.existsSync(path.join(rules, '..', 'escape.md')), false);
});

test('syncAgentsRules：无 AGENTS.md 时返回零计数', () => {
  const repo = tmpRepo();
  const rules = path.join(repo, '.opencode', 'rules');
  const r = syncAgentsRules(repo, rules);
  assert.equal(r.ok, true);
  assert.equal(r.copied, 0);
  assert.equal(r.skipped, 0);
});

test('syncAgentsRules：同名覆盖已有规则文件', () => {
  const repo = tmpRepo();
  const rules = path.join(tmpRepo(), 'rules');
  fs.mkdirSync(rules, { recursive: true });
  fs.writeFileSync(path.join(repo, 'one.md'), 'new\n', 'utf8');
  fs.writeFileSync(path.join(rules, 'one.md'), 'old\n', 'utf8');
  fs.writeFileSync(path.join(repo, 'AGENTS.md'), 'see one.md\n', 'utf8');
  const r = syncAgentsRules(repo, rules);
  assert.equal(r.copied, 1);
  assert.equal(fs.readFileSync(path.join(rules, 'one.md'), 'utf8'), 'new\n');
});
