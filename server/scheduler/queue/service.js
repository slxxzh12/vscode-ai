import crypto from 'node:crypto';
import { hashPartition } from './partition.js';
import { traceIdFromTitle } from '../trace-id.js';
import { clampMaxRun } from '../limits.js';
import { resolveRetentionMs } from '../retention.js';
import { classifyPeriod } from '@devflow/shared/peak-window';
import { removeTaskTempFromJob } from '../temp-dir.js';
import {
  SCHED_QUEUE_TOPIC, SCHED_PARTITION_COUNT_DEFAULT, SCHED_URGENT_MIN_WEIGHT, normalizeTaskWeight, normalizeMaxRunPerServer, SchedulerJobStatus as S,
} from '@devflow/shared/scheduler';

function maxRunFor(task) {
  return clampMaxRun(task.maxRunMilliSecond);
}

function maxRunPerServerFor(task) {
  return normalizeMaxRunPerServer(task && task.maxRunPerServer, task && task.type);
}

// 任务的工作流目录：AI/工作流任务取自 ai.workflowDir / workflowDir，代码生成取自 codegen.subtaskDir。
function workflowPathOf(task) {
  const raw = task && (task.ai?.workflowDir || task.workflowDir || task.codegen?.subtaskDir);
  const s = String(raw || '').trim();
  return s || null;
}

// 任务清理窗口（最长保存时间）：任务显式配置 retentionMs 时优先；否则按调度粒度给默认值
// （秒级 30 分钟、分钟级 1 天、小时级 30 天、天级及以上 90 天）。
const CLEAN_DAY_MS = 24 * 60 * 60 * 1000;
export function cleanWindowMs(task) {
  return resolveRetentionMs(task);
}

export function buildSnapshot(task, trigger, scheduledAt, createMachineId) {
  return {
    task: {
      id: task.id, name: task.name, type: task.type, enabled: task.enabled !== false,
      once: task.once === true,
      language: task.language || null,
      projectId: task.projectId || null, cwd: task.cwd || null, runCwd: task.runCwd || null, filePath: task.filePath || null,
      command: task.command, ai: task.ai,
      workflowDir: task.workflowDir || null,
      workflowPath: workflowPathOf(task),
      entryFile: task.entryFile || null,
      entryArgs: Array.isArray(task.entryArgs) ? task.entryArgs : null,
      timerTaskId: task.timerTaskId || null,
      // 消费端按快照执行：shell 的 noAi 决定是否把 stdout 再喂给 AI，
      // codegen 携带单 US 执行所需的 us/docsDir/codeDir 等，二者都必须进快照，否则会丢。
      noAi: task.type === 'shell' ? task.noAi === true : undefined,
      codegen: task.type === 'codegen' ? { ...(task.codegen || {}) } : undefined,
      init: task.type === 'init' ? { ...(task.init || {}) } : undefined,
      docscan: task.type === 'docscan' ? { ...(task.docscan || {}) } : undefined,
      approvalRequired: !!task.approvalRequired, onlyLocal: !!task.onlyLocal,
      uniqueKey: task.uniqueKey || null, weight: normalizeTaskWeight(task.weight, task.type),
      partitionId: Number.isInteger(task.partitionId) && task.partitionId >= 0 ? task.partitionId : null,
      maxRunMilliSecond: maxRunFor(task), maxRunPerServer: maxRunPerServerFor(task), groupName: task.groupName || 'default',
      traceId: task.traceId || null,
      timerAt: Number(task.timerAt) > 0 ? Number(task.timerAt) : null,
      retentionMs: Number(task.retentionMs) > 0 ? Number(task.retentionMs) : null,
      schedule: task.schedule || null,
      agentId: task.agentId ? String(task.agentId) : null,
      ...(task.freshSession === true ? { freshSession: true } : {}),
    },
    trigger,
    scheduledAt: scheduledAt || null,
    createMachineId: createMachineId || null,
    executor: 'system',
    sessionId: '',
  };
}

function failedResult(reason, error = null) {
  return JSON.stringify({ exitCode: null, error: error || reason, durationMs: null, reportFile: null, reportMarkdown: null, logPath: null, sessionId: null, reason });
}

export function createQueueService({ repo, topic = SCHED_QUEUE_TOPIC, now = () => Date.now(), logger = console, classify = (ts) => classifyPeriod(ts), tempRoot = '' } = {}) {
  async function partitionCount() {
    const n = Number(await repo.getConfig('partitionCount'));
    return n > 0 ? n : SCHED_PARTITION_COUNT_DEFAULT;
  }

  async function previousSessionForTrace(traceId) {
    if (!traceId) return '';
    try {
      const rows = await repo.listJobs({ topic, traceId, status: [S.SUCCESS, S.FAILED], limit: 20 });
      for (const row of rows) {
        let r = {};
        try { r = JSON.parse(row.result || '{}'); } catch { r = {}; }
        const sid = String(r.sessionId || r.ngaSessionId || '');
        if (sid) return sid;
      }
    } catch { /* 查询失败按新会话执行 */ }
    return '';
  }

  async function enqueueTask(task, { trigger = 'schedule', scheduledAt = null, createIP = null, createMachineId = null, parentJobId = null, traceId = null, useUniqueKey = true, notBefore = null } = {}) {
    const count = await partitionCount();
    const hasNotBefore = notBefore !== null && notBefore !== undefined && notBefore !== '' && Number.isFinite(Number(notBefore));
    const at = hasNotBefore ? Number(notBefore) : now();
    const uniqueKey = useUniqueKey ? (task.uniqueKey || null) : null;
    const status = task.approvalRequired ? S.PENDING : S.QUEUED;
    const rawPartition = task.partitionId;
    const wanted = Number(rawPartition);
    const hasPartition = rawPartition !== null && rawPartition !== undefined && rawPartition !== '';
    const partitionId = hasPartition && Number.isInteger(wanted) && wanted >= 0 && wanted < count
      ? wanted
      : hashPartition(topic, task.id, count);
    const resolvedTraceId = traceId || task.traceId || traceIdFromTitle(task.name) || crypto.randomUUID();
    let effectiveTask = task;
    if (task.type === 'ai' && !(task.ai && task.ai.sessionId) && task.freshSession !== true) {
      const sid = await previousSessionForTrace(resolvedTraceId);
      if (sid) effectiveTask = { ...task, ai: { ...(task.ai || {}), sessionId: sid } };
    }
    const retentionMs = cleanWindowMs(effectiveTask);
    const job = {
      jobId: 'j_' + crypto.randomBytes(8).toString('hex'),
      parentJobId: parentJobId || null,
      topic,
      groupName: task.groupName || 'default',
      taskId: task.id,
      partitionId,
      uniqueKey,
      // uniqueKey 覆盖排队、待审、运行中：只要作业仍活跃就阻止同 key 再入队。
      activeKey: uniqueKey,
      classname: 'scheduler.task',
      methodName: task.type,
      paramStr: JSON.stringify(buildSnapshot(effectiveTask, trigger, scheduledAt, createMachineId)),
      result: null,
      status,
      weight: normalizeTaskWeight(effectiveTask.weight, effectiveTask.type),
      runtime: null,
      maxRunMilliSecond: maxRunFor(effectiveTask),
      maxRunPerServer: maxRunPerServerFor(effectiveTask),
      createIP: createIP || null,
      workIP: null,
      traceId: resolvedTraceId,
      createTime: at,
      lastUpdateTime: at,
      createMachineId: createMachineId || null,
      onlyLocal: task.onlyLocal ? 1 : 0,
      // 最长保存时间（毫秒）与到期清理时间（点）：到点且已结束的作业会被清理，避免大量历史作业拖累调度。
      retentionMs,
      cleanTime: at + retentionMs,
    };
    const r = await repo.insertJob(job);
    if (r.error) return { error: r.error };
    return { job };
  }

  async function approve(jobId) {
    const job = await repo.getJob(jobId);
    if (!job || job.status !== S.PENDING) return { error: 'not-pending' };
    const r = await repo.updateJob(jobId, { status: S.QUEUED, activeKey: job.uniqueKey || null, lastUpdateTime: now() });
    if (r.error) return r;
    return { job: { ...job, status: S.QUEUED, activeKey: job.uniqueKey || null } };
  }

  async function reject(jobId) {
    const job = await repo.getJob(jobId);
    if (!job || job.status !== S.PENDING) return { error: 'not-pending' };
    await repo.updateJob(jobId, { status: S.FAILED, activeKey: null, result: failedResult('rejected'), lastUpdateTime: now() });
    return { ok: true };
  }

  async function cancel(jobId) {
    const job = await repo.getJob(jobId);
    if (!job) return { error: 'not-found' };
    if (job.status === S.RUNNING) return { needsStop: job };
    if (job.status === S.PENDING) return reject(jobId);
    if (job.status !== S.QUEUED) return { error: 'not-cancellable' };
    await repo.updateJob(jobId, { status: S.FAILED, activeKey: null, result: failedResult('cancelled'), lastUpdateTime: now() });
    return { ok: true };
  }

  async function claim({ partitionId, worker }) {
    return repo.claim({ topic, partitionId, machineId: worker.machineId, hostport: worker.hostport, now: now() });
  }

  async function claimUrgent({ worker, minWeight = SCHED_URGENT_MIN_WEIGHT }) {
    return repo.claimUrgent({ topic, machineId: worker.machineId, hostport: worker.hostport, now: now(), minWeight });
  }

  async function complete(jobId, { status, runtime = null, workIP = null, result = {} }) {
    await repo.updateJob(jobId, {
      status, runtime, workIP, result: JSON.stringify(result || {}), activeKey: null, lastUpdateTime: now(),
    });
  }

  async function applyCallback(jobId, patch = {}) {
    const job = await repo.getJob(jobId);
    if (!job || job.status !== S.RUNNING) return { error: 'not-running' };
    const next = { ...patch };
    if (Number(next.status) === S.SUCCESS || Number(next.status) === S.FAILED) next.activeKey = null;
    const r = await repo.updateJob(jobId, { ...next, lastUpdateTime: now() });
    return r.error ? r : { ok: true };
  }

  // 外部触发（如 AI 命令执行站点）直接写入作业表：初始 status=RUNNING，worker 不会领取
  async function enqueueExternalJob(job = {}) {
    const at = Number(job.createTime) || now();
    const count = await partitionCount();
    let externalName = '';
    try {
      const p = typeof job.paramStr === 'string' ? JSON.parse(job.paramStr) : job.paramStr;
      externalName = p && p.task ? p.task.name : '';
    } catch { externalName = ''; }
    const row = {
      jobId: job.jobId,
      parentJobId: job.parentJobId || null,
      topic,
      groupName: job.groupName || 'external',
      taskId: job.taskId || null,
      partitionId: Number.isInteger(job.partitionId) ? job.partitionId : hashPartition(topic, job.taskId || job.jobId, count),
      uniqueKey: null,
      activeKey: null,
      classname: job.classname || 'external',
      methodName: job.methodName || 'run',
      paramStr: typeof job.paramStr === 'string' ? job.paramStr : JSON.stringify(job.paramStr || {}),
      result: job.result == null ? null : (typeof job.result === 'string' ? job.result : JSON.stringify(job.result)),
      status: Number.isInteger(job.status) ? job.status : S.RUNNING,
      weight: normalizeTaskWeight(job.weight, null),
      runtime: job.runtime ?? null,
      maxRunMilliSecond: clampMaxRun(job.maxRunMilliSecond),
      createIP: job.createIP || null,
      workIP: job.workIP || null,
      traceId: job.traceId || traceIdFromTitle(externalName) || crypto.randomUUID(),
      createTime: at,
      lastUpdateTime: at,
      startTime: at,
      category: classify(at),
      retentionMs: 30 * CLEAN_DAY_MS,
      cleanTime: at + 30 * CLEAN_DAY_MS,
      createMachineId: job.createMachineId || null,
      onlyLocal: 0,
    };
    const r = await repo.insertJob(row);
    return r.error ? r : { job: row };
  }

  async function updateExternalJob(jobId, patch = {}) {
    const row = { ...patch, lastUpdateTime: patch.lastUpdateTime ?? now() };
    if (row.result != null && typeof row.result !== 'string') row.result = JSON.stringify(row.result);
    const r = await repo.updateJob(jobId, row);
    return r.error ? r : { ok: true };
  }

  async function retry(jobId, { createIP = null, createMachineId = null, agent, agentId, fresh = false } = {}) {
    const job = await repo.getJob(jobId);
    if (!job || job.status !== S.FAILED) return { error: 'not-failed' };
    let snap;
    try { snap = JSON.parse(job.paramStr); } catch { return { error: 'bad-snapshot' }; }
    let task = snap.task;
    if (agent !== undefined && agent !== null) {
      const nextAgent = String(agent).trim();
      task = { ...task };
      const ai = { ...(task.ai && typeof task.ai === 'object' ? task.ai : {}) };
      if (nextAgent) ai.agent = nextAgent; else delete ai.agent;
      if (Object.keys(ai).length) task.ai = ai; else delete task.ai;
      if (task.codegen && typeof task.codegen === 'object') {
        task.codegen = { ...task.codegen, agent: nextAgent };
      }
    }
    if (agentId !== undefined && agentId !== null) {
      const nextCliAgent = String(agentId).trim();
      task = { ...task };
      if (nextCliAgent) task.agentId = nextCliAgent; else delete task.agentId;
    }
    if (fresh) {
      task = { ...task };
      if (task.ai && typeof task.ai === 'object') {
        const ai = { ...task.ai };
        delete ai.sessionId;
        delete ai.workflowStart;
        task.ai = ai;
      }
      if (task.codegen && typeof task.codegen === 'object') {
        const cg = { ...task.codegen };
        delete cg.workflowStart;
        task.codegen = cg;
      }
      task.freshSession = true;
    }
    // 服务端下发的命令/工作流任务：工作目录固定为正在执行的任务目录（解压出的工作流目录），
    // 原项目目录保留到 workflowProjectCwd 供代码扫描等流程使用。
    if (task.ai && typeof task.ai === 'object' && task.ai.workflowPublishTaskId && task.ai.workflowDir) {
      const ai = { ...task.ai };
      if (!ai.workflowProjectCwd && task.runCwd) ai.workflowProjectCwd = task.runCwd;
      task = { ...task, ai, runCwd: String(ai.workflowDir) };
    }
    return enqueueTask(task, {
      trigger: 'retry', createIP, createMachineId,
      parentJobId: job.jobId, traceId: job.traceId, useUniqueKey: false,
    });
  }

  async function runNow(jobId, { createIP = null, createMachineId = null, stop = null } = {}) {
    const job = await repo.getJob(jobId);
    if (!job) return { error: 'not-found' };
    if (job.status !== S.RUNNING && job.status !== S.QUEUED) return { error: 'not-active' };
    let snap;
    try { snap = JSON.parse(job.paramStr || '{}'); } catch { return { error: 'bad-snapshot' }; }
    const task = snap && snap.task;
    if (!task) return { error: 'bad-snapshot' };
    if (job.status === S.RUNNING) {
      if (typeof stop === 'function') { try { await stop(jobId); } catch { /* ignore */ } }
      const cur = await repo.getJob(jobId);
      if (cur && cur.status === S.RUNNING) {
        await repo.updateJob(jobId, { status: S.FAILED, activeKey: null, result: failedResult('cancelled'), lastUpdateTime: now() });
      }
    } else {
      await cancel(jobId);
    }
    let next = { ...task };
    if (next.ai && typeof next.ai === 'object') {
      const ai = { ...next.ai };
      delete ai.sessionId;
      delete ai.workflowStart;
      next.ai = ai;
    }
    if (next.codegen && typeof next.codegen === 'object') {
      const cg = { ...next.codegen };
      delete cg.workflowStart;
      next.codegen = cg;
    }
    next.freshSession = true;
    next.weight = Math.max(Number(normalizeTaskWeight(next.weight, next.type)) || 0, SCHED_URGENT_MIN_WEIGHT);
    return enqueueTask(next, {
      trigger: 'run-now', createIP, createMachineId,
      parentJobId: job.jobId, traceId: job.traceId, useUniqueKey: false,
    });
  }

  async function cleanupFinished({ partitionId = null } = {}) {
    return repo.deleteFinished({ topic, partitionId });
  }

  async function getDaysConfig(key, dflt) {
    const raw = await repo.getConfig(key);
    if (raw === null || raw === undefined || raw === '') return dflt;
    const n = Number(raw);
    if (!Number.isFinite(n)) return dflt;
    if (n < 0) return 0;
    return Math.min(3650, Math.floor(n));
  }

  async function setDaysConfig(key, days) {
    const n = Number(days);
    if (!Number.isInteger(n) || n < 0 || n > 3650) return { error: 'invalid-days' };
    await repo.setConfig(key, String(n));
    return { ok: true, days: n };
  }

  async function getRetentionDays() {
    return getDaysConfig('jobRetentionDays', 365);
  }

  async function setRetentionDays(days) {
    return setDaysConfig('jobRetentionDays', days);
  }

  async function getRecordRetentionDays() {
    return getDaysConfig('recordRetentionDays', 30);
  }

  async function setRecordRetentionDays(days) {
    return setDaysConfig('recordRetentionDays', days);
  }

  async function getOnceRetentionDays() {
    return getDaysConfig('onceRetentionDays', 15);
  }

  async function setOnceRetentionDays(days) {
    return setDaysConfig('onceRetentionDays', days);
  }

  async function removeTempForRows(rows) {
    if (!tempRoot) return;
    for (const r of Array.isArray(rows) ? rows : []) {
      try { removeTaskTempFromJob({ job: r, tempRoot }); } catch { /* ignore */ }
    }
  }

  async function cleanupExpired({ before }) {
    try { await removeTempForRows(await repo.listExpiredRows({ topic, before })); } catch { /* ignore */ }
    return repo.deleteExpired({ topic, before });
  }

  // 按每条作业自带的 cleanTime 清理：到点且状态为已结束（成功/失败）的作业删除。
  async function cleanupByCleanTime({ at } = {}) {
    const atMs = at == null ? now() : at;
    try { await removeTempForRows(await repo.listExpiredByCleanTimeRows({ topic, now: atMs })); } catch { /* ignore */ }
    return repo.deleteExpiredByCleanTime({ topic, now: atMs });
  }

  async function setJobPriority(jobId, weight) {
    const w = Number(weight);
    if (!Number.isInteger(w) || w < -1000000 || w > 1000000) return { error: 'invalid-weight' };
    const job = await repo.getJob(jobId);
    if (!job) return { error: 'not-found' };
    if (job.status !== S.QUEUED && job.status !== S.PENDING) return { error: 'not-adjustable' };
    const r = await repo.updateJob(jobId, { weight: w, lastUpdateTime: now() });
    return r.error ? r : { ok: true, weight: w };
  }

  async function updateJobParam(jobId, param) {
    const job = await repo.getJob(jobId);
    if (!job) return { error: 'not-found' };
    const paramStr = typeof param === 'string' ? param : JSON.stringify(param || {});
    const at = now();
    const r = await repo.updateJob(jobId, { paramStr, lastUpdateTime: at });
    return r.error ? r : { ok: true, job: { ...job, paramStr, lastUpdateTime: at } };
  }

  async function purgeTaskJobs(taskId) {
    return repo.purgeTaskJobs(topic, taskId);
  }

  async function discardQueuedJob(jobId) {
    return repo.deleteJob(jobId);
  }

  async function recordPrompt(taskId, prompt, { createIP = '', employeeId = '' } = {}) {
    const text = String(prompt ?? '');
    if (!text.trim()) return { skipped: true };
    const hash = crypto.createHash('sha256').update(text).digest('hex');
    const latest = await repo.getLatestPrompt(taskId);
    if (latest && latest.hash === hash) return { skipped: true, prompt: latest };
    const createdAt = now();
    const r = await repo.insertPrompt({
      taskId, prompt: text, hash, createdAt,
      createIP: String(createIP || '').slice(0, 64),
      employeeId: String(employeeId || '').slice(0, 64),
    });
    if (r.duplicate) {
      const existing = await repo.getPromptByHash(taskId, hash);
      return existing ? { skipped: true, prompt: existing } : { skipped: true };
    }
    return { id: r.id, taskId, prompt: text, hash, createIP, employeeId, createdAt };
  }

  async function getLatestPrompt(taskId) {
    return repo.getLatestPrompt(taskId);
  }

  async function getPromptByHash(taskId, hash) {
    if (!taskId || !hash) return null;
    return repo.getPromptByHash(taskId, String(hash));
  }

  async function listPrompts(taskId, limit = 50) {
    return repo.listPrompts(taskId, limit);
  }

  async function deleteTaskPrompts(taskId) {
    return repo.deleteTaskPrompts(taskId);
  }

  async function deleteTaskJobs(taskId) {
    const jobs = await repo.listJobs({ topic, taskIds: [taskId], status: [S.QUEUED, S.RUNNING, S.PENDING], limit: 5000 });
    const running = [];
    for (const job of jobs) {
      if (job.status === S.RUNNING) running.push(job.jobId);
      await repo.updateJob(job.jobId, { status: S.FAILED, activeKey: null, result: failedResult('task-deleted'), lastUpdateTime: now() });
    }
    return { running };
  }

  async function failRunningByWorker(hostport, reason = 'worker-offline') {
    const rows = await repo.listJobs({ topic, status: S.RUNNING, limit: 5000 });
    const hit = rows.filter((j) => j.workIP === hostport);
    for (const job of hit) {
      await repo.updateJob(job.jobId, { status: S.FAILED, activeKey: null, result: failedResult(reason), lastUpdateTime: now() });
    }
    return hit.map((j) => j.jobId);
  }

  async function recoverRunning(hostport) { return failRunningByWorker(hostport, 'interrupted'); }

  async function requeueRunningByWorker(hostport) {
    return repo.requeueRunningByWorker(topic, hostport, now());
  }

  // 启动恢复：把遗留的运行中作业全部退回待运行（不是失败），由在线 worker 重新领取。
  async function requeueRunning() {
    return repo.requeueRunning({ topic, now: now() });
  }

  async function setPartitionCount(next) {
    const cur = await partitionCount();
    const n = Number(next);
    if (!Number.isInteger(n) || n < 1) return { error: 'bad-count' };
    if (n < cur) return { error: 'cannot-shrink' };
    if (n === cur) return { ok: true, count: n };
    await repo.setConfig('partitionCount', String(n));
    return { ok: true, count: n, restartRequired: true };
  }

  async function rehash() {
    const count = await partitionCount();
    return repo.rehash(topic, count, hashPartition);
  }

  return {
    getKv: (k) => repo.getKv(k),
    setKv: (k, v) => repo.setKv(k, v),
    listKv: (prefix) => repo.listKv(prefix),
    getChannelConfig: () => repo.getChannelConfig(),
    setChannelConfig: (v) => repo.setChannelConfig(v),
    topic, repo, partitionCount, enqueueTask, enqueueExternalJob, updateExternalJob, approve, reject, cancel, claim, claimUrgent, complete,
    retry, runNow, cleanupFinished, deleteTaskJobs, purgeTaskJobs, discardQueuedJob, updateJobParam, failRunningByWorker, recoverRunning, requeueRunning, requeueRunningByWorker,
    getRetentionDays, setRetentionDays, cleanupExpired, setJobPriority,
    cleanupByCleanTime,
    getRecordRetentionDays, setRecordRetentionDays, getOnceRetentionDays, setOnceRetentionDays,
    setPartitionCount, rehash, applyCallback, recordPrompt, getLatestPrompt, getPromptByHash, listPrompts, deleteTaskPrompts,
    getJob: (id) => repo.getJob(id),
    get: (id) => repo.getJob(id),
    listJobs: (opts) => repo.listJobs({ topic, ...opts }),
    countFinished: (opts) => repo.countFinished({ topic, ...opts }),
    summary: (filters) => repo.summary(topic, filters),
    periodStats: (opts = {}) => repo.periodStats({ topic, ...opts }),
    jobStats: (filters = {}) => repo.jobStats({ topic, ...filters }),
    reclassify: () => repo.reclassify({ topic }),
    backfillCategories: () => repo.backfillCategories({ topic }),
    partitionStats: async () => repo.partitionStats(topic, await partitionCount()),
    parseParam: (job) => JSON.parse(job.paramStr),
  };
}
