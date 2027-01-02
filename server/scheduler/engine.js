import { computeNextRun } from './schedule.js';
import { jobTaskIdsOf } from './task-job-ids.js';
import { normalizeTaskWeight, SCHED_URGENT_MIN_WEIGHT } from '@devflow/shared/scheduler';

const TICK_MS = 1000;

// 频率 → 默认保留实例数（任务未单独设 cleanupKeep 时生效）；未列出的单位=0（按保留期清理，不主动删）。
export const DEFAULT_KEEP_BY_UNIT = { second: 1, minute: 1 };

export function createEngine({ store, queue, logger = console, now = () => Date.now(), tickMs = TICK_MS, onStop = null, onStopJob = null, createMachineId = null, isMasterEnabled = null, isLeader = null } = {}) {
  const nextAt = new Map();
  const listeners = new Set();
  let timer = null;
  let ticking = false;

  function emit(evt, payload) { for (const cb of listeners) { try { cb(evt, payload); } catch (e) { logger.error('sched listener', e); } } }
  function onEvent(cb) { listeners.add(cb); return () => listeners.delete(cb); }
  function scheduleTask(task, from = now()) {
    const n = computeNextRun(task.schedule, from);
    if (n == null) nextAt.delete(task.id); else nextAt.set(task.id, n);
    return n;
  }
  function nextRunAtOf(id) { return nextAt.has(id) ? nextAt.get(id) : null; }
  function refreshAll() { for (const t of store.listTasks()) scheduleTask(t); }
  function reschedule(task) { scheduleTask(task); }
  function notifyTasksChanged() { emit('tasks-changed', {}); }

  // 同一任务已有排队/调度中/待审作业时视为活跃，避免重复入队。
  async function hasActiveJob(taskId) {
    try {
      if (typeof queue.listJobs !== 'function') return false;
      const rows = await queue.listJobs({ taskIds: [taskId], status: [0, 3, 4], limit: 1 });
      return Array.isArray(rows) && rows.length > 0;
    } catch { return false; }
  }

  // 频率 → 默认保留实例数（任务未单独设 cleanupKeep 时生效）；0/缺省 = 按保留期清理，不主动删。
  async function spawnOneOff(task, at) {
    const ids = Array.isArray(task.oneOffTaskIds)
      ? task.oneOffTaskIds.map(String)
      : (task.lastOneOffTaskId ? [String(task.lastOneOffTaskId)] : []);
    const lastId = ids[0] || '';
    if (lastId && await hasActiveJob(lastId)) return null;
    if (typeof store.createTask !== 'function') {
      // 兼容无 createTask 的轻量 store：直接入队（旧行为）。
      return queue.enqueueTask(task, { trigger: 'schedule', scheduledAt: at, createMachineId });
    }
    const ai = task.ai && typeof task.ai === 'object' ? { ...task.ai } : task.ai;
    if (ai && task.lastSessionId) ai.sessionId = String(task.lastSessionId);
    const input = {
      name: task.name, projectId: task.projectId || null, cwd: task.cwd || null, runCwd: task.runCwd || null,
      filePath: task.filePath || null, type: task.type, language: task.language || null, command: task.command, noAi: task.noAi,
      ai, codegen: task.codegen,
      workflowDir: task.workflowDir || null, entryFile: task.entryFile || null, entryArgs: task.entryArgs || null,
      schedule: task.schedule, once: true, enabled: false,
      retentionMs: task.retentionMs || null,
      uniqueKey: `timer:${task.id}`, partitionId: task.partitionId,
      weight: task.weight,
      maxRunMilliSecond: task.maxRunMilliSecond, maxRunPerServer: task.maxRunPerServer, groupName: task.groupName,
      timerTaskId: task.id,
    };
    const r = store.createTask(input, {});
    if (r.error) {
      if (r.error !== 'dir-taken') logger.warn?.('spawn one-off failed', r.error);
      return null;
    }
    // 保留条数：任务 cleanupKeep > 频率映射 > 0（按保留期）。
    const unit = task.schedule && task.schedule.interval && task.schedule.interval.unit;
    const keep = Number.isInteger(task.cleanupKeep) ? task.cleanupKeep : (DEFAULT_KEEP_BY_UNIT[unit] || 0);
    const nextIds = [r.task.id, ...ids];
    const removed = [];
    if (keep > 0 && nextIds.length > keep) removed.push(...nextIds.splice(keep));
    if (nextIds.length > 200) nextIds.length = 200;
    try { store.updateTask?.(task.id, { lastOneOffTaskId: r.task.id, oneOffTaskIds: nextIds }); } catch { /* ignore */ }
    for (const id of removed) {
      try { store.deleteTask?.(id); } catch { /* ignore */ }
      try { await queue.purgeTaskJobs?.(id); } catch { /* ignore */ }
    }
    try {
      const enq = await queue.enqueueTask(r.task, { trigger: 'schedule', scheduledAt: at, createMachineId });
      if (enq && enq.error && enq.error !== 'unique-conflict') logger.warn?.('enqueue one-off failed', enq.error);
      if (enq && enq.error === 'unique-conflict') { try { store.deleteTask?.(r.task.id); } catch { /* ignore */ } }
      return enq;
    } catch (e) { logger.error('enqueue one-off failed', e); return null; }
  }

  async function tick() {
    if (ticking) return;
    if (typeof isLeader === 'function' && !isLeader()) return;
    if (typeof isMasterEnabled === 'function' && !isMasterEnabled()) return;
    ticking = true;
    try {
      const t = now();
      for (const task of store.listTasks()) {
        if (!task.enabled) continue;
        const timerAt = Number(task.timerAt);
        if (timerAt > 0) {
          if (timerAt > t) {
            // 未来时间：以 createTime=timerAt 延迟入队一次（队列到点才领取），随后清除标记
            if (!(await hasActiveJob(task.id))) {
              try {
                const r = await queue.enqueueTask(task, { trigger: 'schedule', scheduledAt: timerAt, notBefore: timerAt, createMachineId });
                if (r && !r.error) { try { store.updateTask(task.id, { timerAt: null }); } catch { /* ignore */ } }
                else if (r && r.error && r.error !== 'unique-conflict') logger.warn?.('scheduler timer enqueue failed', r.error);
              } catch (e) { logger.error('scheduler timer enqueue failed', e); }
            }
          } else {
            // 到点：正常入队一次并清除标记
            if (await hasActiveJob(task.id)) { try { store.updateTask(task.id, { timerAt: null }); } catch { /* ignore */ } }
            else {
              try {
                const r = await queue.enqueueTask(task, { trigger: 'schedule', createMachineId });
                if (r && !r.error) { try { store.updateTask(task.id, { timerAt: null }); } catch { /* ignore */ } }
                else if (r && r.error && r.error !== 'unique-conflict') logger.warn?.('scheduler timer enqueue failed', r.error);
              } catch (e) { logger.error('scheduler timer enqueue failed', e); }
            }
          }
          continue;
        }
        if (task.once) continue;
        if (!nextAt.has(task.id)) { scheduleTask(task, t); continue; }
        if (nextAt.get(task.id) > t) continue;
        scheduleTask(task, t);
        if (await hasActiveJob(task.id)) continue;
        await spawnOneOff(task, t);
      }
    } finally { ticking = false; }
  }
  async function stopActiveJobs(task) {
    let rows = [];
    try {
      const ids = jobTaskIdsOf(task);
      if (typeof queue.listJobs === 'function') {
        rows = (await queue.listJobs({ taskIds: ids, status: [0, 3, 4], limit: 50 })) || [];
      }
    } catch { rows = []; }
    const stopped = new Set();
    for (const row of rows) {
      const jobId = row && row.jobId;
      if (!jobId || stopped.has(jobId)) continue;
      try {
        if (Number(row.status) === 3 && typeof onStopJob === 'function') { stopped.add(jobId); await onStopJob(jobId); }
        else if (typeof queue.cancel === 'function') await queue.cancel(jobId);
      } catch { /* ignore */ }
      try {
        if (typeof queue.getJob === 'function') {
          const cur = await queue.getJob(jobId);
          if (cur && Number(cur.status) === 3 && typeof onStopJob === 'function' && !stopped.has(jobId)) {
            stopped.add(jobId); await onStopJob(jobId);
          }
        }
      } catch { /* ignore */ }
    }
  }
  async function manualRun(taskId, { force = false, fresh = false } = {}) {
    const task = store.getTask(taskId);
    if (!task) return { error: 'not-found' };
    if (await hasActiveJob(taskId) && !force) return { error: 'active-job' };
    if (force) await stopActiveJobs(task);
    let nextTask = task;
    if (force || fresh) {
      nextTask = { ...task };
      if (nextTask.ai && typeof nextTask.ai === 'object') {
        const ai = { ...nextTask.ai };
        delete ai.sessionId;
        delete ai.workflowStart;
        nextTask.ai = ai;
      }
      if (nextTask.codegen && typeof nextTask.codegen === 'object') {
        const cg = { ...nextTask.codegen };
        delete cg.workflowStart;
        nextTask.codegen = cg;
      }
      nextTask.freshSession = true;
    }
    if (force) nextTask.weight = Math.max(Number(normalizeTaskWeight(nextTask.weight, nextTask.type)) || 0, SCHED_URGENT_MIN_WEIGHT);
    return queue.enqueueTask(nextTask, { trigger: 'manual', createMachineId });
  }
  function stop(taskId) { return onStop ? onStop(taskId) : Promise.resolve(false); }
  function start() { refreshAll(); if (!timer) { timer = setInterval(() => { void tick(); }, tickMs); timer.unref?.(); } }
  function stopAll() { if (timer) { clearInterval(timer); timer = null; } }

  return { start, stopAll, tick, onEvent, manualRun, stop, scheduleTask, reschedule, nextRunAtOf, refreshAll, notifyTasksChanged };
}
