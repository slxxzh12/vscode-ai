import { test } from 'node:test';
import assert from 'node:assert/strict';
import { buildReadmePrompt, parseAgentRepoUrls } from '../pipeline/init-agent.js';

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


