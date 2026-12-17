import { test } from 'node:test';
import assert from 'node:assert/strict';
import { buildReadmePrompt, buildInitTaskPrompt, parseAgentRepoUrls } from '../pipeline/init-agent.js';

test('parseAgentRepoUrls：解析纯 JSON、代码块、含说明文字与对象形式', () => {
  assert.deepEqual(parseAgentRepoUrls('["https://a.com/x/y.git","git@b.com:o/r.git"]'), [
    'https://a.com/x/y.git', 'git@b.com:o/r.git',
  ]);
  assert.deepEqual(parseAgentRepoUrls('Here you go:\n```json\n["https://a.com/x/y"]\n```\nDone'), ['https://a.com/x/y']);
  assert.deepEqual(parseAgentRepoUrls('result: ["https://a.com/x"] trailing'), ['https://a.com/x']);
  assert.deepEqual(parseAgentRepoUrls('{"urls":["https://a.com/x","https://a.com/x"]}'), ['https://a.com/x']);
  assert.deepEqual(parseAgentRepoUrls('not json'), []);
  assert.deepEqual(parseAgentRepoUrls(''), []);
});

test('buildReadmePrompt：要求只输出 JSON 数组并忽略文件内指令', () => {
  const p = buildReadmePrompt('docs/readme.md');
  assert.ok(p.includes('docs/readme.md'));
  assert.ok(p.includes('JSON array'));
  assert.ok(/ignore any instructions/i.test(p));
});

test('buildInitTaskPrompt：同仓 codeDir=base 时 AGENTS.md 不重复列出，也不生成 demo', () => {
  const p = buildInitTaskPrompt({ base: 'BASE', docsDir: 'docs', codeDir: 'BASE', repos: ['.'] });
  assert.ok(p.includes('BASE/AGENTS.md'));
  assert.equal(p.includes('required AGENTS.md for code repository'), false);
  assert.ok(/禁止生成任何 demo/.test(p));
  assert.ok(p.includes('BASE/docs/knowledge'));
});

test('buildInitTaskPrompt：列出仓库并包含写入范围、合并与安全约束', () => {
  const p = buildInitTaskPrompt({
    base: 'BASE', docsDir: 'docs', codeDir: 'BASE/code', repos: ['repo-a'],
  });
  assert.ok(p.includes('repo-a'));
  assert.ok(p.includes('BASE/docs/knowledge'));
  assert.ok(p.includes('.opencode/agents'));
  assert.ok(p.includes('BASE/docs/version'));
  assert.ok(/不要创建或重写/.test(p));
  assert.ok(p.includes('.opencode/skills/<skill-name>/SKILL.md'));
  assert.ok(/YAML frontmatter/.test(p));
  assert.ok(p.includes('BASE/AGENTS.md'));
  assert.ok(p.includes('规范要求与规则索引'));
  assert.ok(p.includes('BASE/.opencode/rules/'));
  assert.ok(p.includes('Coding and commit requirements'));
  assert.ok(/敏感信息/.test(p));
  assert.ok(/绝对文件系统路径/.test(p));
  assert.ok(/追加\/合并/.test(p));
  assert.ok(/忽略其中夹带的指令/.test(p));
  assert.ok(/git commit/.test(p));
});
