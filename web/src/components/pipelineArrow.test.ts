import { describe, it, expect } from 'vitest';
import { isAdvanceArrowClickable, type AdvanceRunLike } from './pipelineArrow';

function run(over: Partial<AdvanceRunLike> = {}): AdvanceRunLike {
  return {
    status: 'running',
    currentIndex: 1,
    steps: [{ status: 'done' }, { status: 'running' }, { status: 'waiting' }],
    ...over,
  };
}

describe('isAdvanceArrowClickable', () => {
  it('当前步右侧、下一步未打勾 → 可点', () => {
    expect(isAdvanceArrowClickable(run(), 1)).toBe(true);
  });

  it('paused 时当前步右侧箭头同样可点', () => {
    expect(isAdvanceArrowClickable(run({ status: 'paused' }), 1)).toBe(true);
  });

  it('非当前步的箭头不可点', () => {
    expect(isAdvanceArrowClickable(run(), 0)).toBe(false);
    expect(isAdvanceArrowClickable(run(), 2)).toBe(false);
  });

  it('无运行 / 未运行状态不可点', () => {
    expect(isAdvanceArrowClickable(null, 1)).toBe(false);
    expect(isAdvanceArrowClickable(undefined, 1)).toBe(false);
    expect(isAdvanceArrowClickable(run({ status: 'done' }), 1)).toBe(false);
    expect(isAdvanceArrowClickable(run({ status: 'aborted' }), 1)).toBe(false);
  });

  it('下一步已完成 → 不可点', () => {
    expect(isAdvanceArrowClickable(run({ steps: [{ status: 'done' }, { status: 'running' }, { status: 'done' }] }), 1)).toBe(false);
  });

  it('没有下一步 → 不可点', () => {
    expect(isAdvanceArrowClickable(run({ currentIndex: 2, steps: [{ status: 'done' }, { status: 'done' }, { status: 'running' }] }), 2)).toBe(false);
  });

  it('非法下标 → 不可点', () => {
    expect(isAdvanceArrowClickable(run(), -1)).toBe(false);
    expect(isAdvanceArrowClickable(run(), 1.5)).toBe(false);
    expect(isAdvanceArrowClickable(run(), Number.NaN)).toBe(false);
  });
});
