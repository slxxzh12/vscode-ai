import { describe, it, expect } from 'vitest';
import { compactDate, withDateSuffix, splitLeadingDate, moveDateToEnd, normalizeSessionLabel, sessionDisplayLabel } from './sessionName';

describe('sessionName', () => {
  it('compactDate 输出本地 YYYYMMDD', () => {
    expect(compactDate(new Date(2026, 10, 27, 9, 5, 3))).toBe('20261127');
    expect(compactDate(new Date(2026, 0, 3))).toBe('20260103');
  });

  it('withDateSuffix 用下划线在末尾拼日期', () => {
    expect(withDateSuffix('我的对话', new Date(2026, 10, 27))).toBe('我的对话_20261127');
  });

  it('withDateSuffix 会去掉名字首尾空白；空名字返回空串', () => {
    expect(withDateSuffix('  修bug  ', new Date(2026, 10, 27))).toBe('修bug_20261127');
    expect(withDateSuffix('   ', new Date(2026, 10, 27))).toBe('');
  });

  it('splitLeadingDate 拆出开头日期，moveDateToEnd 把日期挪到末尾', () => {
    expect(splitLeadingDate('20261127_修bug')).toEqual({ name: '修bug', date: '20261127' });
    expect(splitLeadingDate('修bug')).toEqual({ name: '修bug', date: null });
    expect(moveDateToEnd('20261127_修bug')).toBe('修bug_20261127');
    expect(moveDateToEnd('修bug_20261127')).toBe('修bug_20261127');
    expect(moveDateToEnd('修bug')).toBe('修bug');
    expect(moveDateToEnd('  ')).toBe('');
  });

  it('兼容历史数据：把误写成 ? 的 Agent 前缀恢复为 ◈', () => {
    expect(normalizeSessionLabel('? OpenCode')).toBe('◈ OpenCode');
    expect(normalizeSessionLabel('◈ OpenCode')).toBe('◈ OpenCode');
    expect(normalizeSessionLabel('20261127_? OpenCode')).toBe('20261127_◈ OpenCode');
    expect(sessionDisplayLabel('? OpenCode_20261127')).toBe('◈ OpenCode 2026-11-27');
    expect(sessionDisplayLabel('20261127_? OpenCode')).toBe('◈ OpenCode 2026-11-27');
  });
});
