import { test } from 'node:test';
import assert from 'node:assert/strict';
import { validateTask } from '../scheduler/store.js';

test('validateTask 接受 codegen 并校验参数', () => {
  const base = { name: 'x', type: 'codegen', schedule: { mode: 'interval', interval: { every: 365, unit: 'day' } } };
  assert.equal(validateTask({ ...base, codegen: { us: 'US1', docsDir: 'D', codeDir: 'C' } }).error, undefined);
  assert.equal(validateTask({ ...base, codegen: { us: 'US1' } }).error, 'codegen args required');
  assert.equal(validateTask({ ...base, type: 'nope', codegen: {} }).error, 'type must be shell|ai|docs|codegen');
});
