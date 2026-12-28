import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createPipelineRegistry } from '../pipeline/pipeline-store.js';

test('registry 增删查 + configStore（不再依赖 us-state）', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'reg-'));
  const reg = createPipelineRegistry({ dir, logger: { warn() {} } });
  const e = reg.add({ name: 'A', solutionDir: 'D:/d', codeDir: 'D:/c', verifyDir: 'D:/v' });
  assert.equal(reg.get(e.id).name, 'A');
  assert.equal(reg.get(e.id).verifyDir, 'D:/v');
  assert.equal(reg.stateStore, undefined);
  reg.update(e.id, { verifyDir: 'D:/v2' });
  assert.equal(reg.get(e.id).verifyDir, 'D:/v2');
  reg.configStore(e.id).write({ autoDev: true, autoMerge: false });
  assert.equal(reg.configStore(e.id).read().autoDev, true);
});

test('自动命名不覆盖用户手动改名', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'reg-'));
  const reg = createPipelineRegistry({ dir, logger: { warn() {} } });
  const e = reg.add({ solutionDir: 'D:/demo', codeDir: 'D:/demo/code' });
  assert.equal(e.nameCustom, false);
  reg.update(e.id, { name: 'demo', nameCustom: false });
  assert.equal(reg.get(e.id).name, 'demo');
  reg.update(e.id, { name: '自定义', nameCustom: true });
  assert.equal(reg.get(e.id).name, '自定义');
  assert.equal(reg.get(e.id).nameCustom, true);
  reg.update(e.id, { name: 'other', nameCustom: false });
  assert.equal(reg.get(e.id).name, '自定义');
});

test('任意流水线可删（含默认仓），但不能删空', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'reg-'));
  const reg = createPipelineRegistry({ dir, logger: { warn() {} } });
  // 只剩默认仓时不可删
  assert.deepEqual(reg.remove('default'), { ok: false, error: 'last-one' });
  const e = reg.add({ name: 'A', solutionDir: 'D:/d', codeDir: 'D:/c' });
  // 默认仓也可删，且删除后活动仓回落到剩余仓
  reg.setActive('default');
  const r = reg.remove('default');
  assert.equal(r.ok, true);
  assert.equal(r.activeId, e.id);
  assert.equal(reg.get('default'), null);
  // 剩下的最后一条不可删
  assert.deepEqual(reg.remove(e.id), { ok: false, error: 'last-one' });
});
