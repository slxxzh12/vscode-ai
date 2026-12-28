import { test } from 'node:test';
import assert from 'node:assert/strict';
import { parseEvery, timerWorkflowToTask, timerWorkflowTaskId } from '../workflow-timer.js';
import { parseTitleMarkers } from '../scheduler/trace-id.js';
import { parseRetention, retentionMarker, defaultRetentionMs, formatDuration } from '../scheduler/retention.js';

test('parseEvery：只解析【Every：<秒数>s】', () => {
  assert.deepEqual(parseEvery('开发工作流【Every：15s】'), { every: 15, unit: 'second' });
  assert.deepEqual(parseEvery('x【every:30S】'), { every: 30, unit: 'second' });
  assert.equal(parseEvery('x【Every：15m】'), null);
  assert.equal(parseEvery('x【Every：1h】'), null);
  assert.equal(parseEvery('x【Every：1d】'), null);
  assert.equal(parseEvery('x【Every：15】'), null);
  assert.equal(parseEvery('【Timer：20261212090000】'), null);
});

test('timerWorkflowToTask：周期工作流 → interval AI 任务', () => {
  const wf = { id: '200_开发工作流', label: '开发工作流', interval: { every: 1, unit: 'hour' }, stages: [{ prompts: ['a'] }, { prompts: ['b'] }] };
  const m = timerWorkflowToTask(wf);
  assert.equal(m.input.type, 'ai');
  assert.equal(m.input.ai.source, 'prompt');
  assert.equal(m.input.ai.prompt, 'a\n\nb');
  assert.deepEqual(m.input.schedule, { mode: 'interval', interval: { every: 1, unit: 'hour' } });
  assert.equal(m.input.uniqueKey, 'wftimer:200_开发工作流');
  assert.equal(m.id, timerWorkflowTaskId(wf));
});

test('timerWorkflowToTask：无周期标记/无提示词 → null（不建任务）', () => {
  assert.equal(timerWorkflowToTask({ id: 'x', stages: [{ prompts: ['a'] }] }), null);
  assert.equal(timerWorkflowToTask({ id: 'x', interval: { every: 1, unit: 'hour' }, stages: [{ prompts: ['   '] }] }), null);
});

test('parseTitleMarkers：Timer 标记严格使用 14 位全数字（精确到秒）', () => {
  const a = parseTitleMarkers('定时提醒【Timer：20261227090000】');
  const b = parseTitleMarkers('定时提醒【Timer:20261227090001】');
  assert.equal(a.timerAt, new Date(2026, 11, 27, 9, 0, 0, 0).getTime());
  assert.equal(b.timerAt, new Date(2026, 11, 27, 9, 0, 1, 0).getTime());
  assert.equal(parseTitleMarkers('定时提醒【Timer:202612270900】').timerAt, null);
  assert.equal(parseTitleMarkers('x【Timer：20260231090000】').timerAt, null);
});

test('保留时间标记：【Clean：30m】解析/生成与默认值', () => {
  assert.equal(parseRetention('200_开发工作流【Every：15s】【Clean：30m】'), 30 * 60 * 1000);
  assert.equal(parseRetention('任务【Clean:2h】'), 2 * 60 * 60 * 1000);
  assert.equal(parseRetention('任务【Retain：7d】'), 7 * 86400000);
  assert.equal(parseRetention('任务【Every：15s】'), null);
  assert.equal(retentionMarker(30 * 60 * 1000), '【Clean：30m】');
  assert.equal(formatDuration(2 * 86400000), '2d');
  assert.equal(defaultRetentionMs({ mode: 'interval', interval: { every: 15, unit: 'second' } }), 30 * 60 * 1000);
  assert.equal(defaultRetentionMs({ mode: 'interval', interval: { every: 1, unit: 'minute' } }), 86400000);
  assert.equal(defaultRetentionMs({ mode: 'interval', interval: { every: 1, unit: 'hour' } }), 30 * 86400000);
  assert.equal(defaultRetentionMs({ mode: 'daily', daily: { at: '09:00', weekdays: [] } }), 90 * 86400000);
  const wf = {
    id: '200_开发工作流【Every：15s】【Clean：30m】',
    label: '开发工作流【Every：15s】【Clean：30m】',
    interval: { every: 15, unit: 'second' },
    retentionMs: parseRetention('任务【Clean：30m】'),
    stages: [{ prompts: ['a'] }],
  };
  const m = timerWorkflowToTask(wf);
  assert.equal(m.input.retentionMs, 30 * 60 * 1000);
});

test('timerWorkflowToTask：Timer 工作流 → 一次性任务（once + timerAt）', () => {
  const at = new Date(2026, 11, 27, 9, 0, 0, 0).getTime();
  const wf = { id: '900_提醒【TraceId：tm1】【Timer：20261227090000】', label: '提醒【TraceId：tm1】【Timer：20261227090000】', traceId: 'tm1', timerAt: at, stages: [{ prompts: ['提醒'] }] };
  const m = timerWorkflowToTask(wf);
  assert.ok(m);
  assert.equal(m.input.once, true);
  assert.equal(m.input.timerAt, at);
  assert.equal(m.input.enabled, true);
  assert.equal(m.input.traceId, 'tm1');
  assert.equal(m.input.schedule.mode, 'interval');
});
