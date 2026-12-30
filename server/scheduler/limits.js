// 单个任务最长执行时间：默认且最大 30 分钟；超过由消费者超时与监控兜底自动判失败。
export const MAX_RUN_MS = 30 * 60 * 1000;

// <=0 / 非法 => 默认 30 分钟；超过上限则截断到 30 分钟。
export function clampMaxRun(ms) {
  const n = Number(ms);
  if (!Number.isFinite(n) || n <= 0) return MAX_RUN_MS;
  return Math.min(MAX_RUN_MS, Math.floor(n));
}
