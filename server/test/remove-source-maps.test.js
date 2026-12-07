import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createRequire } from 'node:module';
const require = createRequire(import.meta.url);
const { removeSourceMaps } = require('../../scripts/remove-source-maps.js');

function makeTree() {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'df-prune-map-'));
  fs.writeFileSync(path.join(root, 'app.js.map'), 'a'.repeat(10));
  fs.writeFileSync(path.join(root, 'styles.css'), 'body{}');
  fs.writeFileSync(path.join(root, 'imap.js'), 'not-a-map');
  fs.writeFileSync(path.join(root, 'map.txt'), 'not-a-map');
  fs.mkdirSync(path.join(root, 'map'), { recursive: true });
  fs.writeFileSync(path.join(root, 'map', 'keep.js'), 'x');
  fs.mkdirSync(path.join(root, 'sub', 'deep'), { recursive: true });
  fs.writeFileSync(path.join(root, 'sub', 'deep', 'chunk.js.MAP'), 'b'.repeat(20));
  fs.writeFileSync(path.join(root, 'sub', 'deep', 'chunk.js'), 'keep');
  return root;
}

function listAll(dir, rel = '') {
  const out = [];
  for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
    const r = rel ? rel + '/' + e.name : e.name;
    if (e.isDirectory()) out.push(...listAll(path.join(dir, e.name), r));
    else out.push(r);
  }
  return out;
}

const quietLogger = { log() {} };

test('递归删除所有 .map/.MAP，保留其它文件与 map 目录', () => {
  const root = makeTree();
  try {
    const res = removeSourceMaps(root, { logger: quietLogger });
    assert.equal(res.files, 2);
    assert.equal(res.bytes, 10 + 20);
    assert.deepEqual(listAll(root).sort(), [
      'imap.js',
      'map.txt',
      'map/keep.js',
      'styles.css',
      'sub/deep/chunk.js',
    ]);
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test('重复调用幂等：第二次为 0', () => {
  const root = makeTree();
  try {
    assert.equal(removeSourceMaps(root, { logger: quietLogger }).files, 2);
    const second = removeSourceMaps(root, { logger: quietLogger });
    assert.deepEqual(second, { files: 0, bytes: 0 });
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test('目录不存在返回 0', () => {
  const missing = path.join(os.tmpdir(), 'df-prune-missing-' + Date.now() + '-' + Math.random());
  assert.deepEqual(removeSourceMaps(missing, { logger: quietLogger }), { files: 0, bytes: 0 });
});

test('空目录返回 0', () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'df-prune-empty-'));
  try {
    assert.deepEqual(removeSourceMaps(root, { logger: quietLogger }), { files: 0, bytes: 0 });
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});
