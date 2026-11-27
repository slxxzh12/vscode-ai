// 单个任务最长执行时间：默认且最大 1 小时。
export const MAX_RUN_MS = 60 * 60 * 1000;

// <=0 / 非法 => 默认 1 小时；超过上限则截断到 1 小时。
export function clampMaxRun(ms) {
  const n = Number(ms);
  if (!Number.isFinite(n) || n <= 0) return MAX_RUN_MS;
  return Math.min(MAX_RUN_MS, Math.floor(n));
}
