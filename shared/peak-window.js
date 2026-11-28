// 错峰（低峰/高峰）判定：DeepSeek 官方口径，北京时间（UTC+8，固定偏移，不依赖宿主时区）。
// 高峰 = 周一至周五 09:00-12:00 与 14:00-18:00，且当天不是中国法定节假日；其余全部为低峰。
// 说明：严格按官方「Monday through Friday, excluding Chinese public holidays」判定，
// 不把中国调休补班的周六当高峰（周六整天低峰）。

export const BEIJING_OFFSET_MS = 8 * 60 * 60 * 1000;

// 高峰时段（当天分钟数区间，左闭右开）
export const PEAK_RANGES_MIN = [
  [9 * 60, 12 * 60],
  [14 * 60, 18 * 60],
];

export const PEAK = 'peak';
export const OFF_PEAK = 'offPeak';

function pad2(n) {
  return String(n).padStart(2, '0');
}

// 把 epoch ms 换算到北京时间后，用 UTC 取值，避免宿主时区影响
export function beijingParts(ts) {
  const d = new Date(Number(ts) + BEIJING_OFFSET_MS);
  return {
    year: d.getUTCFullYear(),
    month: d.getUTCMonth() + 1,
    day: d.getUTCDate(),
    weekday: d.getUTCDay(), // 0=周日 ... 6=周六
    hour: d.getUTCHours(),
    minute: d.getUTCMinutes(),
  };
}

export function beijingDate(ts) {
  const p = beijingParts(ts);
  return `${p.year}-${pad2(p.month)}-${pad2(p.day)}`;
}

function toHolidaySet(holidays) {
  if (holidays instanceof Set) return holidays;
  if (Array.isArray(holidays)) return new Set(holidays);
  return new Set();
}

export function isPeak(ts, holidays = null) {
  const t = Number(ts);
  if (!Number.isFinite(t)) return false;
  const s = toHolidaySet(holidays);
  if (s.has(beijingDate(t))) return false; // 法定节假日整天低峰
  const p = beijingParts(t);
  if (p.weekday < 1 || p.weekday > 5) return false; // 周六/周日整天低峰
  const minutes = p.hour * 60 + p.minute;
  return PEAK_RANGES_MIN.some(([a, b]) => minutes >= a && minutes < b);
}

export function classifyPeriod(ts, holidays = null) {
  return isPeak(ts, holidays) ? PEAK : OFF_PEAK;
}
