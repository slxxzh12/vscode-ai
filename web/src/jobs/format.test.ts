import { describe, it, expect } from 'vitest';
import { locale } from '../i18n';
import { jobStatusClass, jobStatusLabel, periodLabel, periodTagType } from './format';

describe('jobs format', () => {
  it('状态映射', () => {
    locale.value = 'zh-CN';
    expect(jobStatusLabel(0)).toBe('排队中');
    expect(jobStatusLabel(1)).toBe('成功');
    expect(jobStatusLabel(4)).toBe('待审');
    expect(jobStatusClass(3)).toBe('run');
    expect(jobStatusClass(2)).toBe('bad');
  });
  it('时段映射', () => {
    locale.value = 'zh-CN';
    expect(periodLabel('peak')).toBe('高峰');
    expect(periodLabel('offPeak')).toBe('低峰');
    expect(periodLabel(null)).toBe('');
    expect(periodTagType('peak')).toBe('warning');
    expect(periodTagType('offPeak')).toBe('success');
    expect(periodTagType(undefined)).toBe('info');
  });
});
