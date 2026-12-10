import { describe, it, expect } from 'vitest';
import { pipelineScrollTarget } from './pipelineScroll';

describe('pipelineScrollTarget', () => {
  it('节点居中', () => {
    expect(pipelineScrollTarget(1000, 400, 100, 2000)).toBe(850);
  });

  it('左边界 clamp 到 0', () => {
    expect(pipelineScrollTarget(10, 400, 100, 2000)).toBe(0);
  });

  it('右边界 clamp 到最大值', () => {
    expect(pipelineScrollTarget(1990, 400, 100, 2000)).toBe(1600);
  });

  it('无溢出时返回 0', () => {
    expect(pipelineScrollTarget(100, 400, 100, 300)).toBe(0);
  });
});
