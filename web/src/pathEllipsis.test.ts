import { describe, it, expect } from 'vitest';
import { splitPathForEllipsis } from './pathEllipsis';

describe('splitPathForEllipsis', () => {
  it('拆分为前缀与最后一个路径段，拼接后等于原路径', () => {
    const p = 'D:\\work\\repo\\alpha';
    const { head, tail } = splitPathForEllipsis(p);
    expect(head).toBe('D:\\work\\repo');
    expect(tail).toBe('\\alpha');
    expect(head + tail).toBe(p);
  });

  it('支持正斜杠路径', () => {
    const p = '/work/repo/alpha';
    expect(splitPathForEllipsis(p)).toEqual({ head: '/work/repo', tail: '/alpha' });
  });

  it('无分隔符或结尾分隔符时原样作为 head', () => {
    expect(splitPathForEllipsis('alpha')).toEqual({ head: 'alpha', tail: '' });
    expect(splitPathForEllipsis('D:\\work\\')).toEqual({ head: 'D:\\work\\', tail: '' });
    expect(splitPathForEllipsis('')).toEqual({ head: '', tail: '' });
  });
});
