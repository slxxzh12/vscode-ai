import { describe, it, expect } from 'vitest';
import { middleEllipsis } from './middleEllipsis';

describe('middleEllipsis', () => {
  it('短路径原样返回', () => {
    expect(middleEllipsis('D:\\root\\devflow', 46)).toBe('D:\\root\\devflow');
  });

  it('超长路径保留头尾并在中间用 ... 省略', () => {
    const path = 'D:\\root\\very\\long\\workspace\\folder\\name\\deep\\devflow';
    const out = middleEllipsis(path, 24);
    expect(out).toContain('...');
    expect(out.startsWith('D:\\')).toBe(true);
    expect(out.endsWith('devflow')).toBe(true);
    expect(out.length).toBeLessThan(path.length);
  });

  it('中文按双宽计算', () => {
    const path = 'D:\\项目\\一个非常非常长的目录名称\\子目录\\devflow';
    const out = middleEllipsis(path, 24);
    expect(out).toContain('...');
    expect(out.endsWith('devflow')).toBe(true);
  });

  it('空字符串返回空', () => {
    expect(middleEllipsis('')).toBe('');
  });
});
