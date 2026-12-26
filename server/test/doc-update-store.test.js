import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createDocUpdateStore, selectedDocDirs, normalizeDocState, DOC_SLOTS } from '../doc-update-store.js';

function tmpFile() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'df-doc-update-'));
  return path.join(dir, 'doc-update.json');
}

test('doc-update-store：默认 7 个实际槽位为空且未勾选，含 base 根目录', () => {
  const file = tmpFile();
  const store = createDocUpdateStore({ file });
  const s = store.read();
  assert.deepEqual([...DOC_SLOTS], ['code', 'knowledge', 'solution', 'verify', 'workflow', 'experience', 'skills', 'rules']);
  assert.deepEqual(Object.keys(s), ['base', ...DOC_SLOTS]);
  for (const slot of DOC_SLOTS) assert.deepEqual(s[slot], { path: '', selected: false });
  assert.deepEqual(s.base, { path: '', selected: false });
});

test('doc-update-store：写入后读回，非法项被归一化', () => {
  const file = tmpFile();
  const store = createDocUpdateStore({ file });
  store.write({
    base: { path: 'D:\\root', selected: true },
    code: { path: 'D:\\code', selected: true },
    knowledge: { path: 'D:\\kb', selected: true },
    solution: { path: 123, selected: 'yes' },
    workflow: null,
  });
  const s = store.read();
  assert.deepEqual(s.base, { path: 'D:\\root', selected: true });
  assert.deepEqual(s.code, { path: 'D:\\code', selected: true });
  assert.deepEqual(s.knowledge, { path: 'D:\\kb', selected: true });
  assert.deepEqual(s.solution, { path: '', selected: false });
  assert.deepEqual(s.workflow, { path: '', selected: false });
});

test('doc-update-store：旧数据无 base 时以旧 code 回填，code 保持旧值', () => {
  const s = normalizeDocState({
    code: { path: 'D:\\legacy', selected: true },
    knowledge: { path: 'D:\\kb', selected: true },
  });
  assert.equal(s.base.path, 'D:\\legacy');
  assert.equal(s.code.path, 'D:\\legacy');
  assert.equal(s.knowledge.path, 'D:\\kb');
});

test('selectedDocDirs：只取 7 个实际目录中勾选且非空路径，去重；base 不参与拉取', () => {
  const s = {
    base: { path: 'D:\\root', selected: true },
    code: { path: 'D:\\code', selected: true },
    knowledge: { path: 'D:\\kb', selected: true },
    solution: { path: 'D:\\kb', selected: true },
    workflow: { path: 'D:\\wf', selected: false },
  };
  const list = selectedDocDirs(s);
  assert.deepEqual(list, ['D:\\code', 'D:\\kb']);
  assert.equal(list.includes('D:\\root'), false);
});
