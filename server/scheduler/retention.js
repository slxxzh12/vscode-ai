// 定时任务/作业的「最长保存时间 / 清理时间」（毫秒）。
// 目录名标记统一为 【Clean：30m】/【Clean：1h】/【Clean：90d】，兼容 Keep/Retain/Save 别名。
// 未设置时按调度周期给默认值：秒级 30 分钟、分钟级 1 天、小时级 30 天、天级及以上 90 天。
const SECOND_MS = 1000;
const MINUTE_MS = 60 * SECOND_MS;
const HOUR_MS = 60 * MINUTE_MS;
const DAY_MS = 24 * HOUR_MS;

export const MIN_RETENTION_MS = SECOND_MS;
export const MAX_RETENTION_MS = 3650 * DAY_MS;

const UNIT_MS = {
  s: SECOND_MS, sec: SECOND_MS, secs: SECOND_MS, second: SECOND_MS, seconds: SECOND_MS,
  m: MINUTE_MS, min: MINUTE_MS, mins: MINUTE_MS, minute: MINUTE_MS, minutes: MINUTE_MS,
  h: HOUR_MS, hr: HOUR_MS, hrs: HOUR_MS, hour: HOUR_MS, hours: HOUR_MS,
  d: DAY_MS, day: DAY_MS, days: DAY_MS,
};

export function parseDurationMs(text) {
  const m = /^(\d+(?:\.\d+)?)\s*([a-z]+)$/i.exec(String(text ?? '').trim());
  if (!m) return null;
  const unit = UNIT_MS[m[2].toLowerCase()];
  if (!unit) return null;
  const ms = Math.round(Number(m[1]) * unit);
  if (!Number.isFinite(ms) || ms <= 0) return null;
  return Math.max(MIN_RETENTION_MS, Math.min(MAX_RETENTION_MS, ms));
}

export function formatDuration(ms) {
  const n = Number(ms);
  if (!Number.isFinite(n) || n <= 0) return '';
  if (n % DAY_MS === 0) return `${n / DAY_MS}d`;
  if (n % HOUR_MS === 0) return `${n / HOUR_MS}h`;
  if (n % MINUTE_MS === 0) return `${n / MINUTE_MS}m`;
  return `${Math.max(1, Math.round(n / SECOND_MS))}s`;
}

export function normalizeRetentionMs(value) {
  if (value === null || value === undefined || value === '') return null;
  const n = Number(value);
  if (!Number.isFinite(n) || n <= 0) return null;
  return Math.max(MIN_RETENTION_MS, Math.min(MAX_RETENTION_MS, Math.round(n)));
}

// 从标题/目录名解析清理时长标记：【Clean：30m】（冒号全角/半角均可）。
export function parseRetention(label) {
  const markers = [...String(label || '').matchAll(/【([^】]+)】/g)].map((m) => m[1].trim());
  for (const m of markers) {
    const r = /^(?:Clean|Cleanup|Keep|Retain|Retention|Save)\s*[:：]\s*(.+)$/i.exec(m);
    if (!r) continue;
    const ms = parseDurationMs(r[1]);
    if (ms != null) return ms;
  }
  return null;
}

export function retentionMarker(ms) {
  const text = formatDuration(ms);
  return text ? `【Clean：${text}】` : '';
}

export function defaultRetentionMs(schedule) {
  const sch = schedule;
  if (!sch) return 30 * DAY_MS;
  if (sch.mode === 'interval' && sch.interval) {
    const unit = String(sch.interval.unit || '');
    if (unit === 'second') return 30 * MINUTE_MS;
    if (unit === 'minute') return DAY_MS;
    if (unit === 'day') return 90 * DAY_MS;
    return 30 * DAY_MS; // hour 及其他
  }
  // daily/weekly/monthly 等按天/周/月的调度
  return 90 * DAY_MS;
}

export function resolveRetentionMs(task) {
  const explicit = normalizeRetentionMs(task && task.retentionMs);
  if (explicit) return explicit;
  return defaultRetentionMs(task && task.schedule);
}
