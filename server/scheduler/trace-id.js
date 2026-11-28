// 解析任务标题里的标记：
//   【TraceId:US】        → traceId = "US"
//   【Timer:202611281800】 → timerAt = 该本地时间的时间戳（YYYYMMDDHHmm[ss]）
// 兼容旧行为：没有 TraceId 标记时，traceId 取第一个 【...】 的内容。
function parseTimer(s) {
  const str = String(s || '');
  const y = Number(str.slice(0, 4));
  const mo = Number(str.slice(4, 6)) - 1;
  const d = Number(str.slice(6, 8));
  const h = Number(str.slice(8, 10));
  const mi = Number(str.slice(10, 12));
  const se = str.length >= 14 ? Number(str.slice(12, 14)) : 0;
  if (![y, mo, d, h, mi, se].every(Number.isFinite)) return null;
  const ts = new Date(y, mo, d, h, mi, se, 0).getTime();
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
      const tm = /^Timer\s*[:：]\s*(\d{12,14})$/i.exec(m);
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
