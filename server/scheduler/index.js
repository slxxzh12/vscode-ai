import fs from 'node:fs';
import path from 'node:path';
import { SchedulerStore } from './store.js';
import { createEngine } from './engine.js';
import { createRunner } from './runner.js';
import { createSchedulerMount } from './http-mount.js';
import { createJobsMount } from './jobs-mount.js';
import { createAgentTasksMount } from './agent-tasks.js';
import { readAiCommand } from './ai-commands.js';
import { createQueue } from './queue/index.js';
import { createLeaderElector } from './queue/leader.js';
import { createConsumer } from './queue/consumer.js';
import { createHolidayProvider } from './holidays.js';
import { cleanupRecords } from './cleanup.js';
import { removeTaskTempInRoot, tempRootForSchedulerDir } from './temp-dir.js';
import { loadSavedTaskDirs } from './dir-tasks.js';
import { getLocale } from '../i18n.js';

export function createScheduler({
  dir, projectResolver = () => null, logger = console, runner = null, agentCmd = 'opencode',
  agentId = '', resolveAgent = null, agentRegistry = null,
  opencodeDataDir = null, manifestRoot = null,
  machineId = 'local', hostport = '127.0.0.1:22222', publicBaseUrl = null, role = 'master', version = '',
  dbFile = null, pullQueueConfig = null, onJobEvent = () => {},
  operatorOf = () => ({}), defaultOperator = null, docDirs = () => [], runUsDev = null, runCodegen = null, runInit = null, runDocAnalyze = null,
  isLocal = () => true, verifyChannelToken = null, onChannelTaskCreated = null, agentProfiles = () => [], onLeaderChange = null,
}) {
  const holidays = createHolidayProvider({ overrideFile: path.join(dir, '..', 'cn-holidays.json'), logger });
  const queue = createQueue({ dir, dbFile, logger, classify: (ts) => holidays.classify(ts) });
  const store = new SchedulerStore({
    dir, logger, ...(manifestRoot ? { manifestRoot } : {}),
    onPromptChange: (task, prompt, meta) => {
      void queue.recordPrompt(task.id, prompt, meta).catch((e) => logger?.warn?.('scheduler prompt save failed', (e && e.message) || e));
    },
    onPromptDelete: (taskId) => {
      void queue.deleteTaskPrompts(taskId).catch((e) => logger?.warn?.('scheduler prompt delete failed', (e && e.message) || e));
    },
  });
  let registry = null;
  let consumer = null;
  let started = false;
  let cleanupTimer = null;
  const ONCE_TTL_MS = 15 * 24 * 60 * 60 * 1000;

  // 定时任务总开关：关闭后调度引擎不再自动入队（手动运行不受影响），状态落盘。
  const masterSwitchFile = path.join(dir, 'scheduler-switch.json');
  let masterEnabled = false;
  try {
    const raw = JSON.parse(fs.readFileSync(masterSwitchFile, 'utf8'));
    if (raw && typeof raw.enabled === 'boolean') masterEnabled = raw.enabled;
  } catch { /* default disabled */ }
  function getMasterEnabled() { return masterEnabled === true; }
  async function setMasterEnabled(value) {
    const next = value === true;
    const was = masterEnabled;
    masterEnabled = next;
    try {
      fs.mkdirSync(dir, { recursive: true });
      fs.writeFileSync(masterSwitchFile, JSON.stringify({ enabled: masterEnabled, updatedAt: Date.now() }, null, 2) + '\n', 'utf8');
    } catch (e) { logger?.warn?.('scheduler switch save failed', (e && e.message) || e); }
    // 关闭总开关：撤掉队列中尚未执行的定时作业（延迟任务同样以 createTime 入队），
    // 已到点的 Timer 任务把 timerAt 还给任务定义，重新开启后由调度引擎再次布防。
    if (!masterEnabled && was) {
      try {
        const jobs = await queue.listJobs({ status: 0, limit: 5000 });
        let discarded = 0;
        for (const job of jobs) {
          let snap = {};
          try { snap = JSON.parse(job.paramStr || '{}'); } catch { continue; }
          if (snap.trigger !== 'schedule') continue;
          const snapTask = snap.task || {};
          const timerAt = Number(snapTask.timerAt) || 0;
          if (timerAt > 0 && snapTask.id) {
            try { store.updateTask(snapTask.id, { timerAt }); } catch { /* ignore */ }
          }
          try {
            const r = await queue.discardQueuedJob?.(job.jobId);
            if (r && !r.error) discarded += 1;
          } catch { /* ignore */ }
        }
        if (discarded) logger?.info?.(`scheduler switch off: discarded ${discarded} queued scheduled job(s)`);
      } catch (e) { logger?.warn?.('scheduler switch cancel queued failed', (e && e.message) || e); }
    }
    try {
      if (masterEnabled) engine.refreshAll();
      engine.notifyTasksChanged();
    } catch { /* ignore */ }
    return { enabled: masterEnabled };
  }

  const engine = createEngine({
    store, queue, logger, onStop: (id) => consumer?.stopTask(id),
    onStopJob: (jobId) => consumer?.stopJob(jobId), createMachineId: machineId,
    isMasterEnabled: () => masterEnabled,
    isLeader: () => !!(registry && registry.isLeader()),
  });

  async function continueWorkflowJob(jobId) {
    const job = await queue.getJob(jobId);
    if (!job) return { error: 'not-found' };
    if (job.status === 3) return { error: 'job-running' };
    let snap = {};
    try { snap = JSON.parse(job.paramStr || '{}'); } catch { return { error: 'bad-snapshot' }; }
    const task = snap.task || {};
    const wfDir = (task.ai && task.ai.workflowDir) || task.workflowDir;
    if (!wfDir) return { error: 'not-workflow' };
    let result = {};
    try { result = JSON.parse(job.result || '{}'); } catch { result = {}; }
    let state = result.workflowState || null;
    if (!state && typeof store.runDirFor === 'function') {
      try { state = JSON.parse(fs.readFileSync(path.join(store.runDirFor(task.id, jobId), 'workflow-state.json'), 'utf8')); } catch { state = null; }
    }
    const total = Number(state && state.total) || 0;
    let start = 0;
    if (total > 0) {
      const completedThrough = Number.isInteger(state.completedThrough) ? state.completedThrough : -1;
      start = Number.isInteger(state.failedIndex) ? state.failedIndex : completedThrough + 1;
      if (start >= total) return { error: 'workflow-complete' };
    }
    const sessionId = String((state && state.sessionId) || result.ngaSessionId || (task.ai && task.ai.sessionId) || '');
    const nextTask = {
      ...task,
      ai: {
        ...(task.ai || {}),
        workflowStart: start,
        ...(sessionId ? { sessionId } : {}),
      },
    };
    return queue.enqueueTask(nextTask, {
      trigger: 'manual', createIP: hostport, createMachineId: machineId,
      parentJobId: jobId, useUniqueKey: false,
    });
  }

  async function cleanupExpiredOnce() {
    const at = Date.now();
    let changed = false;

    // 一次性任务：按 completedAt + 当前保留天数删到期（0 关闭）；兼容旧 deleteAfter。
    try {
      const onceDays = await queue.getOnceRetentionDays();
      if (onceDays > 0) {
        const cutoff = at - onceDays * 86400000;
        for (const task of store.listTasks()) {
          if (!task.once) continue;
          const done = Number(task.completedAt) || Number(task.deleteAfter) || 0;
          if (!done || done > cutoff) continue;
          try {
            await queue.deleteTaskJobs(task.id);
            store.deleteTask(task.id);
            try { removeTaskTempInRoot({ tempRoot: tempRootForSchedulerDir(store.dir), taskId: task.id }); } catch { /* ignore */ }
            changed = true;
          } catch (e) {
            logger?.warn?.('cleanup once task failed', (e && e.message) || e);
          }
        }
      }
    } catch (e) {
      logger?.warn?.('cleanup once tasks failed', (e && e.message) || e);
    }

    if (changed) {
      engine.refreshAll();
      engine.notifyTasksChanged();
    }

    // 记录/报告：所有角色按本机配置异步清理。
    try {
      const recordDays = await queue.getRecordRetentionDays();
      if (recordDays > 0) {
        const r = await cleanupRecords({ dir: store.dir, before: at - recordDays * 86400000 });
        if (r.tasks || r.logs || r.reports) {
          logger?.info?.(`scheduler records cleaned ${r.tasks}/${r.logs}/${r.reports} (retention ${recordDays}d)`);
        }
      }
    } catch (e) {
      logger?.warn?.('cleanup records failed', (e && e.message) || e);
    }

    if (!registry || !registry.isLeader()) return;
    // 按每条作业自带的 cleanTime 清理：自定义最长保存时间优先，默认秒级 30m、分钟级 1d、小时级 30d、天级 90d；
    // 到点且已结束（成功/失败）的作业删除，避免历史作业过多拖累调度。每 30 分钟扫描一次。
    try {
      const deleted = await queue.cleanupByCleanTime({ at });
      if (deleted) logger?.info?.(`scheduler expired jobs cleaned ${deleted} (cleanTime)`);
    } catch (e) {
      logger?.warn?.('cleanup expired jobs failed', (e && e.message) || e);
    }
    // 兼容历史作业（无 cleanTime）：仍按 jobRetentionDays 兜底清理。
    try {
      const days = await queue.getRetentionDays();
      if (days > 0) {
        const legacy = await queue.cleanupExpired({ before: at - days * 86400000 });
        if (legacy) logger?.info?.(`scheduler legacy jobs cleaned ${legacy} (retention ${days}d)`);
      }
    } catch (e) {
      logger?.warn?.('cleanup legacy jobs failed', (e && e.message) || e);
    }
  }

  function applyQueueConfig(c) {
    if (!c) return;
    const cur = queue.config.get();
    const same = cur.backend === 'mysql'
      && cur.mysql.host === c.host && cur.mysql.port === Number(c.port) && cur.mysql.user === c.user
      && cur.mysql.database === c.database && queue.config.openPassword() === c.password;
    if (!same) queue.config.save(c);
  }

  async function start({ startWorkers = true } = {}) {
    if (started) return;
    if (role !== 'master' && pullQueueConfig) {
      const c = await pullQueueConfig().catch(() => null);
      applyQueueConfig(c);
    }
    await queue.ready();
    try { await queue.backfillCategories(); } catch (e) { logger?.warn?.('scheduler category backfill failed', (e && e.message) || e); }
    try {
      const dr = loadSavedTaskDirs({ store, language: getLocale(), meta: defaultOperator || {} });
      if (dr.changed) engine.refreshAll();
    } catch (e) { logger?.warn?.('load saved task dirs failed', (e && e.message) || e); }
    await cleanupExpiredOnce();
    for (const task of store.listTasks()) {
      const prompt = store.promptTextOf(task);
      if (!prompt.trim()) continue;
      await queue.recordPrompt(task.id, prompt, defaultOperator || {}).catch(() => {});
    }
    if (!cleanupTimer) {
      cleanupTimer = setInterval(() => { void cleanupExpiredOnce(); }, 30 * 60 * 1000);
      cleanupTimer.unref?.();
    }
    for (const id of store.removedTaskIds) await queue.purgeTaskJobs(id);
    store.removedTaskIds = [];
    if (startWorkers) {
      await queue.rehash();
      try {
        const requeued = await queue.requeueRunningByWorker(hostport);
        if (requeued) logger?.info?.(`scheduler startup: requeued ${requeued} running job(s)`);
      } catch (e) { logger?.warn?.('scheduler requeue running failed', (e && e.message) || e); }
      registry = createLeaderElector({ repo: queue.repo, topic: queue.topic, count: await queue.partitionCount(), logger });
      consumer = createConsumer({
        queue, store, runner: runner || createRunner(),
        aiPromptLoader: (name) => readAiCommand(name), worker: { id: `${machineId}:${queue.topic}`, hostport, machineId },
        aiBin: agentCmd, agentId, resolveAgent, agentRegistry, opencodeDataDir, projectResolver, publicBaseUrl, logger, docDirs, runUsDev, runCodegen, runInit, runDocAnalyze,
        tempRoot: tempRootForSchedulerDir(dir),
        onEvent: (evt, payload) => onJobEvent(evt, payload),
      });
      const count = await queue.partitionCount();
      registry.start({
        self: { id: `${machineId}:${queue.topic}`, hostport, role, version },
        onPartitions: (ids) => consumer.setPartitions(ids),
        onLeader: (isLeader) => {
          logger?.info?.(`scheduler leader ${isLeader ? 'elected' : 'lost'} (${hostport})`);
          if (isLeader) void cleanupExpiredOnce();
          try { onLeaderChange?.(isLeader); } catch (e) { logger?.warn?.('scheduler onLeaderChange failed', (e && e.message) || e); }
        },
        onOffline: (w, requeued) => logger?.info?.(`scheduler worker offline ${w && w.hostport} requeued ${requeued || 0} job(s)`),
        count,
      });
    }
    engine.start();
    started = true;
  }
  async function stop() {
    if (cleanupTimer) { clearInterval(cleanupTimer); cleanupTimer = null; }
    consumer?.stop(); registry?.stop(); engine.stopAll(); await queue.close(); started = false;
  }
  async function syncQueueConfig() {
    if (!pullQueueConfig) return null;
    const c = await pullQueueConfig().catch(() => null);
    applyQueueConfig(c);
    return c;
  }

  const mount = createSchedulerMount({
    engine, store, queue, logger, operatorOf, projectResolver,
    getMasterEnabled, setMasterEnabled,
  });
  const agentMount = createAgentTasksMount({
    store, engine, queue, logger, operatorOf, isLocal, verifyChannelToken, onChannelTaskCreated,
    verifyJobToken: (jobId, token) => (consumer ? consumer.verifyJobToken(jobId, token) : false),
  });
  const jobsMount = createJobsMount({
    queue, store, registry: () => registry, role, hostport, machineId, logger,
    stopJob: (jobId) => consumer?.stopJob(jobId),
    onCallback: (jobId, token, body) => (consumer ? consumer.handleCallback(jobId, token, body) : Promise.resolve({ error: 'not-running' })),
    continueJob: (jobId) => continueWorkflowJob(jobId),
    agentProfiles,
    projectResolver,
    engine,
  });
  return {
    store, engine, queue, mount, agentMount, jobsMount, start, stop, syncQueueConfig,
    getMasterEnabled, setMasterEnabled,
    getRole: () => role,
    isLeader: () => !!(registry && registry.isLeader()),
    getLeader: async () => (registry && typeof registry.getLeader === 'function' ? registry.getLeader() : null),
    get registry() { return registry; }, get consumer() { return consumer; },
  };
}

export { SchedulerStore } from './store.js';
export { createEngine } from './engine.js';
export { createRunner } from './runner.js';
export { computeNextRun } from './schedule.js';
