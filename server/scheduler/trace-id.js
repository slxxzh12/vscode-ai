// 默认 traceId：取任务标题里 【...】 的编号；取不到返回空串。
export function traceIdFromTitle(name) {
  const m = String(name || '').match(/【([^】]+)】/);
  return m ? m[1].trim().slice(0, 64) : '';
}
