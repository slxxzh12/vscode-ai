import { test } from 'node:test';
import assert from 'node:assert/strict';
import { extractUsCommands } from '../pipeline/us-commands.js';

test('us-commands：pipeline.json 优先，字段级回退', () => {
  const r = extractUsCommands({
    'pipeline.json': JSON.stringify({ build: 'npm run build' }),
    '01-需求分析.md': '---\npackage: npm run pack\n---\n',
    '05-构建发布.md': '## 测试\n```bash\nnpm test\n```\n',
  });
  assert.equal(r.error, undefined);
  assert.equal(r.build, 'npm run build');
  assert.equal(r.package, 'npm run pack');
  assert.equal(r.test, 'npm test');
});

test('us-commands：frontmatter 去引号', () => {
  const r = extractUsCommands({
    '01-需求分析.md': '---\nbuild: "pnpm build"\ntest: \'pnpm test\'\n---\n',
  });
  assert.equal(r.build, 'pnpm build');
  assert.equal(r.test, 'pnpm test');
});

test('us-commands：05 文档按标题取第一个代码块', () => {
  const md = [
    '# 构建发布', '',
    '## 构建', '说明', '```bash', 'npm ci', 'npm run build', '```', '',
    '## 打包', '```powershell', 'npm run package', '```',
  ].join('\n');
  const r = extractUsCommands({ '05-构建发布.md': md });
  assert.equal(r.build, 'npm ci\nnpm run build');
  assert.equal(r.package, 'npm run package');
});

test('us-commands：缺少 build 返回错误', () => {
  const r = extractUsCommands({ 'pipeline.json': '{"test":"npm test"}' });
  assert.equal(r.error, 'missing_build');
});

test('us-commands：新结构（方案设计.md 的 json 代码块）能提取 build', () => {
  const plan = [
    '# 方案设计',
    '',
    '## 8. 流水线命令',
    '',
    '```json',
    '{ "test": "npm.cmd test", "build": "npm.cmd run build:web", "package": "" }',
    '```',
  ].join('\n');
  const r = extractUsCommands({ '方案设计.md': plan, '验收清单.md': '| A1 | x | 待实施 |' });
  assert.equal(r.error, undefined);
  assert.equal(r.build, 'npm.cmd run build:web');
  assert.equal(r.test, 'npm.cmd test');
});

test('us-commands：方案设计.md 的「构建」小节也能提取', () => {
  const plan = ['# 方案设计', '', '## 构建', '```powershell', 'npm.cmd run build:web', '```'].join('\n');
  const r = extractUsCommands({ '方案设计.md': plan });
  assert.equal(r.build, 'npm.cmd run build:web');
});
