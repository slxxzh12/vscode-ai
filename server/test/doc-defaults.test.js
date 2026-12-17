import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { detectDocDefaults, normalizeDocRoot } from '../pipeline/doc-defaults.js';

function tmpRoot() {
  return fs.mkdtempSync(path.join(os.tmpdir(), 'df-doc-defaults-'));
}

test('doc-defaults：优先识别 .opencode / .claude 下的 skills、rules', () => {
  const root = tmpRoot();
  for (const rel of ['docs/knowledge', 'docs/version', 'docs/learn', 'docs/memory', '.opencode/skills', '.opencode/rules']) {
    fs.mkdirSync(path.join(root, rel), { recursive: true });
  }
  const r = detectDocDefaults(root);
  assert.equal(r.paths.knowledge, path.join(root, 'docs/knowledge'));
  assert.equal(r.paths.skills, path.join(root, '.opencode/skills'));
  assert.equal(r.paths.rules, path.join(root, '.opencode/rules'));
  assert.equal(r.detected.skills, '.opencode/skills');
});

test('doc-defaults：识别 .void 配置目录与 Claude 目录', () => {
  const root = tmpRoot();
  for (const rel of ['.void/skills', '.claude/rules', 'docs/knowledge']) {
    fs.mkdirSync(path.join(root, rel), { recursive: true });
  }
  const r = detectDocDefaults(root);
  assert.equal(r.paths.skills, path.join(root, '.void/skills'));
  assert.equal(r.paths.rules, path.join(root, '.claude/rules'));
});

test('doc-defaults：没识别到配置目录时回退到默认结构（.opencode）', () => {
  const root = tmpRoot();
  fs.mkdirSync(path.join(root, 'docs/knowledge'), { recursive: true });
  const r = detectDocDefaults(root);
  assert.equal(r.paths.skills, path.join(root, '.opencode', 'skills'));
  assert.equal(r.paths.rules, path.join(root, '.opencode', 'rules'));
  assert.equal(r.detected.skills, '');
});

test('doc-defaults：create 时创建缺失的默认目录', () => {
  const root = tmpRoot();
  const r = detectDocDefaults(root, { create: true });
  assert.equal(r.failed.length, 0);
  for (const rel of ['docs/knowledge', 'docs/version', 'docs/learn', 'docs/memory', '.opencode/skills', '.opencode/rules', 'code']) {
    assert.ok(fs.statSync(path.join(root, rel)).isDirectory());
  }
  assert.equal(r.created.length, 7);
});

test('doc-defaults：create 不重复创建已存在的目录', () => {
  const root = tmpRoot();
  fs.mkdirSync(path.join(root, 'docs/knowledge'), { recursive: true });
  fs.mkdirSync(path.join(root, '.opencode/skills'), { recursive: true });
  const r = detectDocDefaults(root, { create: true });
  assert.ok(!r.created.includes(path.join(root, 'docs/knowledge')));
  assert.ok(!r.created.includes(path.join(root, '.opencode/skills')));
  assert.ok(fs.existsSync(path.join(root, '.opencode/skills')));
  assert.ok(!fs.existsSync(path.join(root, 'skills')));
});

test('doc-defaults：根目录不存在返回错误', () => {
  assert.equal(detectDocDefaults(path.join(tmpRoot(), 'missing')).error, 'bad-root');
});

test('doc-defaults：识别 document / doc / documents 等文档目录名', () => {
  for (const name of ['document', 'doc', 'documents']) {
    const root = tmpRoot();
    for (const rel of [`${name}/knowledge`, `${name}/version`, `${name}/learn`, `${name}/memory`]) {
      fs.mkdirSync(path.join(root, rel), { recursive: true });
    }
    const r = detectDocDefaults(root);
    assert.equal(r.docsDir, name);
    assert.equal(r.paths.knowledge, path.join(root, name, 'knowledge'));
    assert.equal(r.paths.solution, path.join(root, name, 'version'));
    assert.equal(r.paths.workflow, path.join(root, name, 'learn'));
    assert.equal(r.paths.experience, path.join(root, name, 'memory'));
  }
});

test('doc-defaults：识别到大写文档目录名时沿用其真实名字', () => {
  const root = tmpRoot();
  fs.mkdirSync(path.join(root, 'Docs', 'knowledge'), { recursive: true });
  const r = detectDocDefaults(root);
  assert.equal(r.docsDir, 'Docs');
  assert.equal(r.paths.knowledge, path.join(root, 'Docs', 'knowledge'));
});

test('doc-defaults：命中文档目录后 create 缺失子目录也落在该目录下', () => {
  const root = tmpRoot();
  fs.mkdirSync(path.join(root, 'document'), { recursive: true });
  const r = detectDocDefaults(root, { create: true });
  assert.equal(r.failed.length, 0);
  for (const rel of ['document/knowledge', 'document/version', 'document/learn', 'document/memory']) {
    assert.ok(fs.statSync(path.join(root, rel)).isDirectory());
  }
  assert.ok(!fs.existsSync(path.join(root, 'docs')));
});

test('doc-defaults：没有任何文档目录时回退到默认 docs', () => {
  const root = tmpRoot();
  const r = detectDocDefaults(root, { create: true });
  assert.equal(r.docsDir, 'docs');
  assert.ok(fs.statSync(path.join(root, 'docs', 'knowledge')).isDirectory());
});

test('doc-defaults：normalizeDocRoot 命中 docs/document 结尾自动取上一级', () => {
  assert.equal(normalizeDocRoot('D:\\repo\\docs'), 'D:\\repo');
  assert.equal(normalizeDocRoot('D:\\repo\\document\\'), 'D:\\repo');
  assert.equal(normalizeDocRoot('/repo/documents'), '/repo');
  assert.equal(normalizeDocRoot('D:\\docs'), 'D:\\');
  assert.equal(normalizeDocRoot('/repo/docs/version'), '/repo/docs/version');
});

test('doc-defaults：传入文档目录本身时按上一级仓库根识别', () => {
  const root = tmpRoot();
  fs.mkdirSync(path.join(root, 'docs', 'knowledge'), { recursive: true });
  const r = detectDocDefaults(path.join(root, 'docs'));
  assert.equal(r.root, root);
  assert.equal(r.docsDir, 'docs');
  assert.equal(r.paths.knowledge, path.join(root, 'docs', 'knowledge'));
});
