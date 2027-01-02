import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { extractUsCommands } from '../pipeline/us-commands.js';

function tmpUs() {
  return fs.mkdtempSync(path.join(os.tmpdir(), 'us-cmds-'));
}

test('us-commands：从 05-构建发布.md 测试/构建/打包小节提取命令', () => {
  const dir = tmpUs();
  fs.writeFileSync(path.join(dir, '05-构建发布.md'), [
    '# 05 构建发布',
    '',
    '## 测试',
    '',
    '```bash',
    'npm.cmd test',
    '```',
    '',
    '## 构建',
    '',
    '```bash',
    'npm --prefix web run typecheck',
    '```',
    '',
    '## 打包',
    '',
    '```bash',
    'npm.cmd run build:portable',
    '```',
    '',
  ].join('\n'), 'utf8');
  const r = extractUsCommands(dir);
  assert.equal(r.error, undefined);
  assert.deepEqual(r.commands, {
    test: 'npm.cmd test',
    build: 'npm --prefix web run typecheck',
    package: 'npm.cmd run build:portable',
  });
});

test('us-commands：pipeline.json 优先，缺少 test/build 报错', () => {
  const dir = tmpUs();
  fs.writeFileSync(path.join(dir, '05-构建发布.md'), '# x\n## 测试\n```bash\nold test\n```\n## 构建\n```bash\nold build\n```\n', 'utf8');
  fs.writeFileSync(path.join(dir, 'pipeline.json'), JSON.stringify({ test: 'new test', build: 'new build', package: '' }), 'utf8');
  const r = extractUsCommands(dir);
  assert.equal(r.commands.test, 'new test');
  assert.equal(r.commands.build, 'new build');
  assert.equal(r.commands.package, '');

  const empty = tmpUs();
  assert.equal(extractUsCommands(empty).error, 'missing_test');
  fs.writeFileSync(path.join(empty, '05-构建发布.md'), '## 测试\n```bash\nnpm test\n```\n', 'utf8');
  assert.equal(extractUsCommands(empty).error, 'missing_build');
});

test('us-commands：兼容方案设计.md 小节/JSON 与 01 前置元数据', () => {
  const dir = tmpUs();
  fs.writeFileSync(path.join(dir, '方案设计.md'), '## 测试\n```bash\nplan test\n```\n', 'utf8');
  fs.writeFileSync(path.join(dir, '01-需求分析.md'), '---\nbuild: "front build"\npackage: front package\n---\n# req\n', 'utf8');
  const r = extractUsCommands(dir);
  assert.equal(r.error, undefined);
  assert.equal(r.commands.test, 'plan test');
  assert.equal(r.commands.build, 'front build');
  assert.equal(r.commands.package, 'front package');
});
