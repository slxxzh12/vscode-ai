import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { parseJsonc, readHistory, writeHistory, appendHistory, applyHistoryOps } from '../message-history.js';

function tmpFile() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'msg-history-'));
  return path.join(dir, 'message-history.jsonc');
}

test('parseJsonc 支持注释与尾随逗号', () => {
  const text = `// head\n{\n  "messages": [\n    "a", // inline\n    /* block */ "b",\n  ],\n}\n`;
  assert.deepEqual(parseJsonc(text), { messages: ['a', 'b'] });
});

test('空文件返回空数组', () => {
  assert.deepEqual(readHistory(tmpFile()), []);
});

test('写入后可读回，且落盘为 jsonc（含注释）', () => {
  const f = tmpFile();
  writeHistory(f, ['一', '二']);
  const raw = fs.readFileSync(f, 'utf8');
  assert.ok(raw.startsWith('//'));
  assert.deepEqual(readHistory(f).map((x) => x.text), ['一', '二']);
});

test('appendHistory 置顶、去重、过滤非字符串', () => {
  const f = tmpFile();
  appendHistory(f, 'a');
  appendHistory(f, 'b');
  appendHistory(f, 'a');            // 去重后置顶
  assert.deepEqual(readHistory(f).map((x) => x.text), ['a', 'b']);
  assert.ok(readHistory(f)[0].ts > 0);
  appendHistory(f, '   ');          // 空串忽略
  assert.deepEqual(readHistory(f).map((x) => x.text), ['a', 'b']);
});

test('writeHistory 只保留字符串并裁剪上限', () => {
  const f = tmpFile();
  writeHistory(f, ['x', 1, null, 'y'], 1);
  assert.deepEqual(readHistory(f).map((x) => x.text), ['x']);
});

test('writeHistory/appendHistory 默认不截断历史条数', () => {
  const f = tmpFile();
  const list = Array.from({ length: 250 }, (_, i) => `m${i}`);
  writeHistory(f, list);
  assert.equal(readHistory(f).length, 250);
  appendHistory(f, 'newest');
  assert.equal(readHistory(f).length, 251);
  assert.equal(readHistory(f)[0].text, 'newest');
});

test('readHistory 兼容旧版纯字符串并补 ts=0', () => {
  const f = tmpFile();
  writeHistory(f, ['legacy1', 'legacy2']);
  fs.writeFileSync(f, '// head\n["legacy1","legacy2"]\n', 'utf8');
  assert.deepEqual(readHistory(f), [{ text: 'legacy1', ts: 0 }, { text: 'legacy2', ts: 0 }]);
});

test('writeHistory/readHistory 保留 sessionId 与 tabName', () => {
  const f = tmpFile();
  writeHistory(f, [
    { text: 'hi', ts: 1, sessionId: 's1', tabName: 'foo' },
    { text: 'yo', ts: 2 },
  ]);
  assert.deepEqual(readHistory(f), [
    { text: 'hi', ts: 1, sessionId: 's1', tabName: 'foo' },
    { text: 'yo', ts: 2 },
  ]);
});

test('appendHistory 支持对象条目并保留 sessionId/tabName', () => {
  const f = tmpFile();
  appendHistory(f, { text: ' hi ', ts: 9, sessionId: 's1', tabName: 'foo' });
  assert.deepEqual(readHistory(f), [{ text: 'hi', ts: 9, sessionId: 's1', tabName: 'foo' }]);
});

test('applyHistoryOps：append 合并去重不丢其他会话，remove/rename/clear 生效', () => {
  const base = [
    { text: 'old', ts: 1, sessionId: 's1', tabName: 'A' },
    { text: 'other', ts: 2, sessionId: 's2', tabName: 'B' },
  ];
  const added = applyHistoryOps(base, [
    { op: 'append', message: { text: 'new1', ts: 10, sessionId: 's1', tabName: 'A' } },
    { op: 'append', message: { text: 'new2', ts: 11, sessionId: 's2', tabName: 'B' } },
  ]);
  assert.deepEqual(added.map((m) => m.text), ['new2', 'new1', 'other', 'old']);

  const renamed = applyHistoryOps(added, [{ op: 'rename', sessionId: 's1', tabName: 'A2' }]);
  assert.equal(renamed.find((m) => m.sessionId === 's1' && m.text === 'new1').tabName, 'A2');
  assert.equal(renamed.find((m) => m.sessionId === 's2').tabName, 'B');

  const removed = applyHistoryOps(renamed, [{ op: 'remove', message: { text: 'new2', ts: 11, sessionId: 's2', tabName: 'B' } }]);
  assert.equal(removed.some((m) => m.text === 'new2'), false);
  assert.equal(removed.length, 3);

  const reopened = applyHistoryOps(removed, [{ op: 'append', message: { text: 'old', ts: 20, sessionId: 's1', tabName: 'A2' } }]);
  assert.equal(reopened.filter((m) => m.text === 'old').length, 1);
  assert.equal(reopened[0].text, 'old');

  assert.deepEqual(applyHistoryOps(reopened, [{ op: 'clear' }]), []);
});
