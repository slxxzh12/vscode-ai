import { test } from 'node:test';
import assert from 'node:assert/strict';
import { parseEvery, timerWorkflowToTask, timerWorkflowTaskId } from '../workflow-timer.js';

test('parseEvery：解析【Every：1h】等周期标记', () => {
  assert.deepEqual(parseEvery('开发工作流【Every：1h】'), { every: 1, unit: 'hour' });
  assert.deepEqual(parseEvery('x【Every:30m】'), { every: 30, unit: 'minute' });
  assert.deepEqual(parseEvery('x【Every：2d】'), { every: 2, unit: 'day' });
  assert.deepEqual(parseEvery('x【Every：60s】'), { every: 60, unit: 'second' });
  assert.equal(parseEvery('无标记'), null);
  assert.equal(parseEvery('【Timer：202612120900】'), null);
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
