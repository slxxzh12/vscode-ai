import test from 'node:test';
import assert from 'node:assert/strict';
import { parseTitleMarkers, traceIdFromTitle } from '../scheduler/trace-id.js';

test('parseTitleMarkers：TraceId 作为 traceId，Timer 解析为时间戳', () => {
  const r = parseTitleMarkers('【TraceId:US】发布【Timer:20261128180000】');
  assert.equal(r.traceId, 'US');
  assert.equal(r.timerAt, new Date(2026, 10, 28, 18, 0, 0, 0).getTime());
});

test('parseTitleMarkers：带秒的 Timer', () => {
  const r = parseTitleMarkers('【Timer:20261128180030】');
  assert.equal(r.timerAt, new Date(2026, 10, 28, 18, 0, 30, 0).getTime());
});

test('parseTitleMarkers：无 TraceId 标记回退第一个【】', () => {
  const r = parseTitleMarkers('【TR-001】任务');
  assert.equal(r.traceId, 'TR-001');
  assert.equal(r.timerAt, null);
});

test('traceIdFromTitle 兼容旧行为', () => {
  assert.equal(traceIdFromTitle('【TR-001】'), 'TR-001');
  assert.equal(traceIdFromTitle('无标记'), '');
});
