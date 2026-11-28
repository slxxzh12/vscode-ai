import test from 'node:test';
import assert from 'node:assert/strict';
import { beijingDate, classifyPeriod, isPeak } from '@devflow/shared/peak-window';

// 构造北京时间 -> epoch ms（UTC = BJ - 8h；Date.UTC 自动处理跨日/负小时）
function bj(y, m, d, h, min = 0) {
  return Date.UTC(y, m - 1, d, h - 8, min);
}

test('工作日高峰边界（09:00/12:00/14:00/18:00）', () => {
  const day = (h, min) => bj(2026, 11, 27, h, min); // 2026-11-27 周五
  assert.equal(classifyPeriod(day(8, 59)), 'offPeak');
  assert.equal(classifyPeriod(day(9, 0)), 'peak');
  assert.equal(classifyPeriod(day(11, 59)), 'peak');
  assert.equal(classifyPeriod(day(12, 0)), 'offPeak');
  assert.equal(classifyPeriod(day(13, 59)), 'offPeak');
  assert.equal(classifyPeriod(day(14, 0)), 'peak');
  assert.equal(classifyPeriod(day(17, 59)), 'peak');
  assert.equal(classifyPeriod(day(18, 0)), 'offPeak');
  assert.equal(classifyPeriod(day(23, 30)), 'offPeak');
});

test('周末整天低峰', () => {
  assert.equal(classifyPeriod(bj(2026, 11, 28, 10, 0)), 'offPeak'); // 周六
  assert.equal(classifyPeriod(bj(2026, 11, 29, 15, 0)), 'offPeak'); // 周日
});

test('法定节假日整天低峰（含工作日）', () => {
  const holidays = new Set(['2026-11-27']);
  assert.equal(isPeak(bj(2026, 11, 27, 10, 0), holidays), false);
  assert.equal(classifyPeriod(bj(2026, 11, 27, 10, 0), holidays), 'offPeak');
  // 未传节假日时按高峰
  assert.equal(classifyPeriod(bj(2026, 11, 27, 10, 0)), 'peak');
});

test('北京时间换算与日期串', () => {
  const ts = bj(2026, 11, 27, 10, 0);
  assert.equal(beijingDate(ts), '2026-11-27');
  assert.equal(isPeak(ts), true);
});

test('非法时间戳按低峰', () => {
  assert.equal(classifyPeriod(NaN), 'offPeak');
});
