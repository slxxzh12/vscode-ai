import test from 'node:test';
import assert from 'node:assert/strict';
import packFilter from '../../scripts/pack-filter.js';

const dir = (name) => ({ name, isDirectory: () => true });
const file = (name) => ({ name, isDirectory: () => false });

test('pack-filter：skills 与 workflows 跳过名称包含 void 的目录', () => {
  const { isSkipPackEntry } = packFilter;
  for (const name of ['void_queue_task', 'void_verify_client', 'my_void_skill']) {
    assert.equal(isSkipPackEntry('skills', dir(name)), true, name);
    assert.equal(isSkipPackEntry('workflows', dir(name)), true, name);
  }
  for (const name of ['000_void常用工作流', '000_void_Common_Workflows', 'void']) {
    assert.equal(isSkipPackEntry('workflows', dir(name)), true, name);
  }
  assert.equal(isSkipPackEntry('skills', dir('doc-gate')), false);
  assert.equal(isSkipPackEntry('workflows', dir('100_需求工作流')), false);
  assert.equal(isSkipPackEntry('workflows', dir('zh-CN')), false);
});

test('pack-filter：只跳过目录，普通文件名含 void 不跳过；skills-checked.json 跳过', () => {
  const { isSkipPackEntry } = packFilter;
  assert.equal(isSkipPackEntry('skills', file('void.md')), false);
  assert.equal(isSkipPackEntry('skills', file('skills-checked.json')), true);
  assert.equal(isSkipPackEntry('workflows', file('skills-checked.json')), true);
});

test('pack-filter：其他 .opencode 子目录不做 void 名称过滤', () => {
  const { isSkipPackEntry } = packFilter;
  assert.equal(isSkipPackEntry('agents', dir('void_agent')), false);
});
