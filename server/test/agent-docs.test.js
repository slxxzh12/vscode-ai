import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { ensureAgentDocsConstraint, AGENT_DOCS_REF_MARKER } from '../agent-docs.js';

function tmpDir() {
  return fs.mkdtempSync(path.join(os.tmpdir(), 'df-agent-docs-'));
}

test('agent-docs: creates .void dir, rules file and AGENTS.md when missing', () => {
  const dir = tmpDir();
  const r = ensureAgentDocsConstraint(dir, { section: '# 约束\n- 方案放 docs/version/\n' });
  assert.equal(r.ok, true);
  assert.equal(r.createdVoid, true);
  assert.equal(r.wroteRules, true);
  assert.equal(r.agents, 'created');
  assert.ok(fs.existsSync(path.join(dir, '.void', 'devflow-docs-rules.md')));
  const rules = fs.readFileSync(path.join(dir, '.void', 'devflow-docs-rules.md'), 'utf8');
  assert.match(rules, /docs\/version/);
  const agents = fs.readFileSync(path.join(dir, 'AGENTS.md'), 'utf8');
  assert.ok(agents.includes(AGENT_DOCS_REF_MARKER));
  assert.match(agents, /\.void\/devflow-docs-rules\.md/);
});

test('agent-docs: prepends ref to the front of an existing AGENTS.md and is idempotent', () => {
  const dir = tmpDir();
  const agentsFile = path.join(dir, 'AGENTS.md');
  fs.writeFileSync(agentsFile, '# Project rules\n\nKEEP ME\n', 'utf8');
  const a = ensureAgentDocsConstraint(dir, { section: 'rules' });
  assert.equal(a.agents, 'prepended');
  const b = ensureAgentDocsConstraint(dir, { section: 'rules' });
  assert.equal(b.agents, 'exists');
  const text = fs.readFileSync(agentsFile, 'utf8');
  assert.match(text, /KEEP ME/);
  assert.equal(text.split(AGENT_DOCS_REF_MARKER).length - 1, 1);
  assert.ok(text.indexOf(AGENT_DOCS_REF_MARKER) < text.indexOf('KEEP ME'));
  assert.ok(text.startsWith(AGENT_DOCS_REF_MARKER));
});

test('agent-docs: does not overwrite existing rules file', () => {
  const dir = tmpDir();
  fs.mkdirSync(path.join(dir, '.void'), { recursive: true });
  fs.writeFileSync(path.join(dir, '.void', 'devflow-docs-rules.md'), 'ORIGINAL\n', 'utf8');
  const r = ensureAgentDocsConstraint(dir, { section: 'NEW' });
  assert.equal(r.wroteRules, false);
  assert.equal(fs.readFileSync(path.join(dir, '.void', 'devflow-docs-rules.md'), 'utf8'), 'ORIGINAL\n');
  assert.equal(r.createdVoid, false);
});
