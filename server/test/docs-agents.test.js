import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { docsRepoRootOf, ensureDocsAgents, DOCS_AGENTS_MARKER, ensureLayoutSection, LAYOUT_START_MARKER, LAYOUT_END_MARKER } from '../docs-agents.js';

function tmpRoot() {
  return fs.mkdtempSync(path.join(os.tmpdir(), 'df-docs-agents-'));
}

test('docs-agents: docsRepoRootOf resolves the repo containing docs/', () => {
  assert.equal(docsRepoRootOf('D:/repo/docs/version'), 'D:/repo');
  assert.equal(docsRepoRootOf('D:\\repo\\docs\\version'), 'D:\\repo');
  assert.equal(docsRepoRootOf('D:/repo'), 'D:/repo');
  assert.equal(docsRepoRootOf({ code: 'D:/repo', solution: 'D:/repo/docs/version' }), 'D:/repo');
});

test('docs-agents: docsRepoRootOf also handles doc/document/documents folders', () => {
  assert.equal(docsRepoRootOf('D:/repo/doc/version'), 'D:/repo');
  assert.equal(docsRepoRootOf('D:/repo/document/knowledge'), 'D:/repo');
  assert.equal(docsRepoRootOf('D:\\repo\\documents\\memory'), 'D:\\repo');
});

test('docs-agents: creates AGENTS.md with solution naming rules', () => {
  const root = tmpRoot();
  const r = ensureDocsAgents(root);
  assert.equal(r.ok, true);
  assert.equal(r.action, 'created');
  const text = fs.readFileSync(path.join(root, 'AGENTS.md'), 'utf8');
  assert.ok(text.includes(DOCS_AGENTS_MARKER));
  assert.match(text, /方案编号>-<日期>-<方案名称/);
  assert.match(text, /docs\/version/);
  assert.match(text, /YYYYMMDD/);
});

test('docs-agents: prepend once to the front and keep existing content', () => {
  const root = tmpRoot();
  const file = path.join(root, 'AGENTS.md');
  fs.writeFileSync(file, '# Project rules\n\nKEEP ME\n', 'utf8');
  const a = ensureDocsAgents(root);
  assert.equal(a.action, 'prepended');
  const b = ensureDocsAgents(root);
  assert.equal(b.action, 'exists');
  const text = fs.readFileSync(file, 'utf8');
  assert.match(text, /KEEP ME/);
  assert.equal(text.split(DOCS_AGENTS_MARKER).length - 1, 1);
  // 系统提示必须在最前面（先于原有内容）
  assert.ok(text.indexOf(DOCS_AGENTS_MARKER) < text.indexOf('KEEP ME'));
  assert.ok(text.startsWith('<!-- devflow:docs-agents -->'));
});

test('docs-agents: ensureLayoutSection writes relative paths only, is idempotent and keeps other content', () => {
  const root = tmpRoot();
  const file = path.join(root, 'AGENTS.md');
  fs.writeFileSync(file, '# Keep\n\nMY CONTENT\n', 'utf8');
  const slots = {
    knowledge: path.join(root, 'docs', 'knowledge'),
    solution: path.join(root, 'docs', 'version'),
    workflow: path.join(root, 'docs', 'learn'),
    experience: path.join(root, 'docs', 'memory'),
    skills: path.join(root, '.opencode', 'skills'),
    rules: path.join(root, '.opencode', 'rules'),
    code: path.join(root, 'code'),
  };
  const a = ensureLayoutSection(root, slots, [{ path: path.join(root, 'code', 'repo'), branch: 'main', action: 'cloned' }]);
  assert.equal(a.ok, true);
  let text = fs.readFileSync(file, 'utf8');
  assert.ok(text.includes('MY CONTENT'));
  assert.ok(text.includes(LAYOUT_START_MARKER) && text.includes(LAYOUT_END_MARKER));
  assert.ok(text.includes('`docs/knowledge`'));
  assert.ok(text.includes('`code/repo`'));
  assert.ok(text.includes('`main`'));
  assert.equal(text.includes(root), false, 'AGENTS.md must not contain absolute base path');
  const b = ensureLayoutSection(root, slots, [{ path: path.join(root, 'code', 'repo'), branch: 'main', action: 'cloned' }]);
  assert.equal(b.action, 'exists');
  const c = ensureLayoutSection(root, { ...slots, knowledge: path.join(root, 'docs', 'k2') }, []);
  assert.equal(c.action, 'updated');
  text = fs.readFileSync(file, 'utf8');
  assert.ok(text.includes('`docs/k2`'));
  assert.equal(text.split(LAYOUT_START_MARKER).length - 1, 1);
  assert.ok(text.includes('MY CONTENT'));
});
