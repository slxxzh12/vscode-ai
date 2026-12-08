import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { measureTarget } from '../disk-clean/scan-worker.js';
import { createDiskCleanScanner } from '../disk-clean/scan.js';

function tmp() {
  return fs.mkdtempSync(path.join(os.tmpdir(), 'df-dc-worker-'));
}

class FakeWorker {
  constructor() { this.handlers = {}; this.terminated = false; }
  on(evt, cb) { this.handlers[evt] = cb; return this; }
  emit(evt, arg) { const h = this.handlers[evt]; if (h) h(arg); }
  terminate() { this.terminated = true; return Promise.resolve(0); }
}

test('measureTarget：contents 统计大小/文件数并应用排除', () => {
  const dir = tmp();
  fs.writeFileSync(path.join(dir, 'a.txt'), 'aaaa');
  fs.writeFileSync(path.join(dir, 'b.log'), 'bb');
  fs.mkdirSync(path.join(dir, 'sub'));
  fs.writeFileSync(path.join(dir, 'sub', 'c.txt'), 'cccccc');
  const r = measureTarget({ mode: 'contents', path: dir }, { dirs: [], patterns: ['*.log'] });
  assert.equal(r.files, 2);
  assert.equal(r.bytes, 10);
});

test('measureTarget：entry 只按模式匹配文件', () => {
  const dir = tmp();
  fs.writeFileSync(path.join(dir, 'x.part'), '123');
  fs.writeFileSync(path.join(dir, 'y.tmp'), '12');
  fs.writeFileSync(path.join(dir, 'z.txt'), '1234567');
  const r = measureTarget({ mode: 'entry', path: dir, patterns: ['*.part', '*.tmp'] }, { dirs: [], patterns: [] });
  assert.equal(r.files, 2);
  assert.equal(r.bytes, 5);
});

test('measureTarget：file 统计单个文件；不存在为 0', () => {
  const dir = tmp();
  const f = path.join(dir, 'one.bin');
  fs.writeFileSync(f, '12345');
  assert.deepEqual(measureTarget({ mode: 'file', path: f }, {}), { bytes: 5, files: 1, truncated: false });
  assert.deepEqual(measureTarget({ mode: 'file', path: path.join(dir, 'nope') }, {}), { bytes: 0, files: 0, truncated: false });
});

test('measureTarget：recycle-bin 测量 $Recycle.Bin 子目录', () => {
  const dir = tmp();
  fs.mkdirSync(path.join(dir, '$Recycle.Bin'));
  fs.writeFileSync(path.join(dir, '$Recycle.Bin', 'r.bin'), '9999');
  const r = measureTarget({ mode: 'recycle-bin', path: dir }, {});
  assert.equal(r.files, 1);
  assert.equal(r.bytes, 4);
});

test('measureTarget：未知模式返回 0', () => {
  assert.deepEqual(measureTarget({ mode: 'nope', path: tmp() }, {}), { bytes: 0, files: 0, truncated: false });
});

test('scanner：注入假 Worker 时按消息更新任务，done 后终止', async () => {
  const dir = tmp();
  let fake = null;
  let plan = null;
  const scanner = createDiskCleanScanner({
    listCategories: () => [{ id: 'x', group: 'custom', risk: 'safe', defaultChecked: true, needsAdmin: false, minAgeDays: 0 }],
    resolveTargets: () => [{ path: dir, mode: 'contents', minAgeDays: 0 }],
    readSettings: () => ({ exclusions: { dirs: [], patterns: [] }, customDirs: [] }),
    createWorker: (workerData) => { plan = workerData; fake = new FakeWorker(); return fake; },
  });
  const { scanId } = scanner.start();
  await new Promise((r) => setImmediate(r));
  assert.ok(fake);
  assert.equal(plan.categories[0].targets[0].mode, 'contents');
  assert.equal(scanner.get(scanId).categories[0].status, 'pending');

  fake.emit('message', { type: 'category-start', id: 'x' });
  assert.equal(scanner.get(scanId).categories[0].status, 'scanning');

  fake.emit('message', { type: 'category-done', id: 'x', bytes: 4, files: 1, truncated: false, error: null });
  const done = scanner.get(scanId).categories[0];
  assert.equal(done.status, 'done');
  assert.equal(done.bytes, 4);
  assert.equal(done.files, 1);

  fake.emit('message', { type: 'done' });
  assert.equal(fake.terminated, true);
});

test('scanner：过期任务返回 null 并终止 Worker', () => {
  let fake = null;
  let now = 0;
  const scanner = createDiskCleanScanner({
    listCategories: () => [{ id: 'x', group: 'custom', risk: 'safe', defaultChecked: true, needsAdmin: false, minAgeDays: 0 }],
    resolveTargets: () => [{ path: tmp(), mode: 'contents', minAgeDays: 0 }],
    readSettings: () => ({ exclusions: { dirs: [], patterns: [] }, customDirs: [] }),
    ttlMs: 10,
    now: () => now,
    createWorker: () => { fake = new FakeWorker(); return fake; },
  });
  const { scanId } = scanner.start();
  assert.ok(scanner.get(scanId));
  now = 100;
  assert.equal(scanner.get(scanId), null);
  assert.equal(fake.terminated, true);
});
