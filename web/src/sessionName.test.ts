import { describe, it, expect } from 'vitest';
import { compactDate, withDatePrefix } from './sessionName';

describe('sessionName', () => {
  it('compactDate 输出本地 YYYYMMDD', () => {
    expect(compactDate(new Date(2026, 10, 27, 9, 5, 3))).toBe('20261127');
    expect(compactDate(new Date(2026, 0, 3))).toBe('20260103');
  });

  it('withDatePrefix 用下划线在最前面拼日期', () => {
    expect(withDatePrefix('我的对话', new Date(2026, 10, 27))).toBe('20261127_我的对话');
  });

  it('withDatePrefix 会去掉名字首尾空白；空名字返回空串', () => {
    expect(withDatePrefix('  修bug  ', new Date(2026, 10, 27))).toBe('20261127_修bug');
    expect(withDatePrefix('   ', new Date(2026, 10, 27))).toBe('');
  });
});
