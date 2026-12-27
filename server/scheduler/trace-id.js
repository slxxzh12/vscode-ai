// 解析任务标题里的标记：
//   【TraceId:US】           → traceId = "US"
//   【Timer:20261128180000】 → timerAt = 该本地时间的时间戳（严格 14 位全数字 YYYYMMDDHHmmss）
// 兼容旧行为：没有 TraceId 标记时，traceId 取第一个 【...】 的内容。
function parseTimer(s) {
  const str = String(s || '').trim();
  const m = /^(\d{4})(\d{2})(\d{2})(\d{2})(\d{2})(\d{2})$/.exec(str);
  if (!m) return null;
  const y = Number(m[1]);
  const mo = Number(m[2]) - 1;
  const d = Number(m[3]);
  const h = Number(m[4]);
  const mi = Number(m[5]);
  const se = Number(m[6]);
  if (![y, mo, d, h, mi, se].every(Number.isFinite)) return null;
  if (mo < 0 || mo > 11 || d < 1 || d > 31 || h > 23 || mi > 59 || se > 59) return null;
  const dt = new Date(y, mo, d, h, mi, se, 0);
  if (dt.getFullYear() !== y || dt.getMonth() !== mo || dt.getDate() !== d) return null;
  const ts = dt.getTime();
  return Number.isFinite(ts) ? ts : null;
}

export function parseTitleMarkers(name) {
  const s = String(name || '');
  const markers = [...s.matchAll(/【([^】]+)】/g)].map((m) => m[1].trim());
  let traceId = '';
  let timerAt = null;
  for (const m of markers) {
    if (!traceId) {
      const t = /^TraceId\s*[:：]\s*(.+)$/i.exec(m);
      if (t) { traceId = t[1].trim().slice(0, 64); continue; }
    }
    if (timerAt == null) {
      const tm = /^Timer\s*[:：]\s*(.+)$/i.exec(m);
      if (tm) { const ts = parseTimer(tm[1]); if (ts != null) timerAt = ts; }
    }
  }
  if (!traceId && markers.length) traceId = markers[0].slice(0, 64);
  return { traceId, timerAt };
}

// 默认 traceId：取任务标题里 【...】 的编号；取不到返回空串。
export function traceIdFromTitle(name) {
  return parseTitleMarkers(name).traceId;
}
