// @vitest-environment happy-dom
import { describe, it, expect } from 'vitest';
import { statsQueryString } from './jobStats';

describe('jobStats', () => {
  it('构造统计查询参数，忽略全部/空值', () => {
    expect(statsQueryString({ status: 'all', category: 'all', from: null, to: null, taskId: '' })).toBe('');
    expect(statsQueryString({ status: '2', category: 'peak', from: 1000, to: 2000, taskId: ' t1 ' }))
      .toBe('status=2&category=peak&from=1000&to=2000&taskId=t1');
  });
});
