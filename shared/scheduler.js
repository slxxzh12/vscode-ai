// 定时任务子系统独立常量（勿并入 shared/index.js，避免与 master 冲突）
export const SchedulerS2C = Object.freeze({
  SCHED_TASKS_CHANGED: 'sched-tasks-changed',
  SCHED_RUN_START: 'sched-run-start',
  SCHED_RUN_END: 'sched-run-end',
});

export const SchedulerQueueS2C = Object.freeze({
  SCHED_JOBS_CHANGED: 'sched-jobs-changed',
});

export const SchedulerJobStatus = Object.freeze({
  QUEUED: 0,
  SUCCESS: 1,
  FAILED: 2,
  RUNNING: 3,
  PENDING: 4,
});

export const SCHED_QUEUE_TOPIC = 'scheduler.jobs';
export const SCHED_PARTITION_COUNT_DEFAULT = 16;
export const SCHED_HEARTBEAT_MS = 10000;
export const SCHED_WORKER_OFFLINE_MS = 30000;
export const SCHED_REPORT_MAX_BYTES = 2 * 1024 * 1024;

export const SCHED_DEFAULT_WEIGHT = 300;
export const SCHED_SCAN_TASK_WEIGHT = 800;
export const SCHED_URGENT_MIN_WEIGHT = 800;
export const SCHED_URGENT_CONCURRENCY_DEFAULT = 4;

export function isScanTaskType(type) {
  return type === 'docscan' || type === 'init';
}

export function normalizeTaskWeight(value, type) {
  if (value !== null && value !== undefined && value !== '' && Number.isFinite(Number(value))) return Number(value);
  return isScanTaskType(type) ? SCHED_SCAN_TASK_WEIGHT : SCHED_DEFAULT_WEIGHT;
}

export const SCHED_CODEGEN_MAX_RUN_PER_SERVER = 1;
export const SCHED_MAX_RUN_PER_SERVER = 100;

// 单台服务器允许同时运行的同类任务上限：显式配置优先（0 表示不限制，最大 100）；
// 未配置时生成代码类任务默认 1。
export function normalizeMaxRunPerServer(value, type) {
  if (value !== null && value !== undefined && value !== '') {
    const n = Number(value);
    if (Number.isFinite(n) && n >= 0) {
      if (n <= 0) return null;
      return Math.min(SCHED_MAX_RUN_PER_SERVER, Math.floor(n));
    }
  }
  return type === 'codegen' ? SCHED_CODEGEN_MAX_RUN_PER_SERVER : null;
}
