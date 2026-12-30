import fs from 'node:fs';
import path from 'node:path';

function parseJson(text) {
  try { const o = JSON.parse(String(text || '{}')); return o && typeof o === 'object' ? o : {}; } catch { return {}; }
}

// 公共任务监控：只盯「最近一段时间内仍在执行/尚未完成」的任务
// 1) 任务队列（scheduler AI/shell 等作业）：检查本地/远端 worker 存活与输出活跃度，暂停/孤儿作业自动失败并尽量重试一次
// 2) 手机编程（channels）里的 Agent 会话：单独登记到 state.channelAgents，并触发通道 turn-monitor 恢复（补发/收回结果）
// 状态写到 stateFile，供页面/Agent 查看；HTTP: GET /api/monitor/active, POST /api/monitor/scan
export function createAgentTaskMonitor({
  scheduler = null,
  channels = null,
  hostport = '',
  stateFile = '',
  logger = console,
  intervalMs = 15000,
  windowMs = 60 * 60 * 1000,
  queuedStuckMs = 5 * 60 * 1000,
  pauseMs = 5 * 60 * 1000,
  nudgeIdleMs = 2 * 60 * 1000,
  nudgeIntervalMs = 2 * 60 * 1000,
  nudgeMax = 5,
  nudgePrompt = '',
  autoRetry = true,
  onJobEnd = () => {},
} = {}) {
  let timer = null;
  let started = false;
  let scanning = false;
  const nudgeStates = new Map();
  const state = {
    updatedAt: 0,
    windowMs,
    channelAgents: [],
    schedulerJobs: [],
    lastActions: [],
  };

  const log = (level, text) => {
    try { logger?.[level]?.(`[agent-monitor] ${text}`); } catch { /* ignore */ }
  };

  function addAction(kind, id, action, detail = '') {
    const now = Date.now();
    const dup = state.lastActions.some((x) => x && x.kind === kind && x.id === String(id || '') && x.action === action && x.detail === String(detail || '').slice(0, 500) && now - Number(x.at || 0) < 5 * 60 * 1000);
    if (dup) return;
    const item = { at: now, kind, id: String(id || ''), action: String(action || ''), detail: String(detail || '').slice(0, 500) };
    state.lastActions.push(item);
    if (state.lastActions.length > 80) state.lastActions = state.lastActions.slice(-80);
    log('info', `${kind} ${item.id}: ${item.action}${detail ? ' ' + item.detail : ''}`);
  }

  function writeState() {
    state.updatedAt = Date.now();
    if (!stateFile) return;
    try {
      fs.mkdirSync(path.dirname(stateFile), { recursive: true });
      const tmp = `${stateFile}.tmp`;
      fs.writeFileSync(tmp, JSON.stringify(state, null, 2), 'utf8');
      fs.renameSync(tmp, stateFile);
    } catch { /* ignore */ }
  }

  function jobLogPath(job) {
    try {
      const st = scheduler?.store;
      if (!st || !job) return '';
      const logFile = st.logFileFor(job.taskId, job.jobId);
      return st.logPath(logFile) || '';
    } catch { return ''; }
  }

  function jobLogMtime(job) {
    const p = jobLogPath(job);
    if (!p) return 0;
    try { return fs.statSync(p).mtimeMs || 0; } catch { return 0; }
  }

  async function notifyEnd(payload) {
    try { onJobEnd(payload); } catch { /* ignore */ }
  }

  async function failJobAndMaybeRetry(job, task, reason) {
    const queue = scheduler?.queue;
    if (!queue || !queue.repo) return '';
    const prev = parseJson(job.result);
    const result = {
      ...prev,
      error: prev.error || reason,
      reason,
      exitCode: prev.exitCode ?? null,
      durationMs: prev.durationMs ?? (job.startTime ? Math.max(0, Date.now() - Number(job.startTime)) : null),
      interruptedReason: reason,
    };
    try {
      await queue.repo.updateJob(job.jobId, {
        status: 2,
        activeKey: null,
        result: JSON.stringify(result),
        lastUpdateTime: Date.now(),
      });
    } catch (e) {
      log('warn', `mark job ${job.jobId} failed error: ${String((e && e.message) || e)}`);
      return '';
    }
    addAction('scheduler', job.jobId, 'failed', `${reason}${job.taskId ? ` task=${job.taskId}` : ''}`);
    await notifyEnd({ jobId: job.jobId, taskId: job.taskId, status: 2 });
    const type = String(job.methodName || (task && task.type) || '');
    if (autoRetry && type === 'ai' && !job.parentJobId) {
      try {
        const r = await queue.retry(job.jobId);
        if (r && r.job && r.job.jobId) {
          addAction('scheduler', job.jobId, 'retry', `newJob=${r.job.jobId}`);
          return r.job.jobId;
        }
        if (r && r.error) log('warn', `retry job ${job.jobId} failed: ${r.error}`);
      } catch (e) {
        log('warn', `retry job ${job.jobId} error: ${String((e && e.message) || e)}`);
      }
    }
    return '';
  }

  async function scanScheduler(now) {
    const out = [];
    const queue = scheduler?.queue;
    if (!queue || typeof queue.listJobs !== 'function') return out;
    let jobs = [];
    try { jobs = await queue.listJobs({ status: [0, 3], limit: 2000 }); } catch { return out; }
    let workers = [];
    try {
      workers = scheduler.registry && typeof scheduler.registry.list === 'function'
        ? await scheduler.registry.list()
        : (queue.repo && typeof queue.repo.listWorkers === 'function' ? await queue.repo.listWorkers(queue.topic || 'scheduler.jobs') : []);
    } catch { workers = []; }
    const onlineWorkers = new Set(
      (Array.isArray(workers) ? workers : [])
        .filter((w) => w && (w.online === true || w.status === 1))
        .map((w) => String(w.hostport || '')),
    );
    const seenNudge = new Set();
    for (const job of jobs) {
      if (!job) continue;
      const status = Number(job.status);
      const createTime = Number(job.createTime) || 0;
      const startTime = Number(job.startTime) || 0;
      const isRunning = status === 3;
      const isQueued = status === 0;
      if (isQueued && createTime > now) continue; // 未来延迟任务，未到执行时间
      const recent = windowMs <= 0
        || (isRunning ? ((startTime || createTime) >= now - windowMs || (Number(job.maxRunMilliSecond) > 0 && now - startTime > Number(job.maxRunMilliSecond)))
          : (createTime <= now && createTime >= now - windowMs));
      if (!recent) continue;
      const snap = parseJson(job.paramStr);
      const task = snap.task && typeof snap.task === 'object' ? snap.task : {};
      const logPath = jobLogPath(job);
      const logAt = jobLogMtime(job);
      const lastUpdate = Number(job.lastUpdateTime) || 0;
      const lastActivityAt = Math.max(logAt, isRunning ? lastUpdate : createTime);
      const type = String(job.methodName || task.type || '');
      const localRunning = !!(isRunning && scheduler.consumer && typeof scheduler.consumer.isJobRunning === 'function' && scheduler.consumer.isJobRunning(job.jobId));
      const item = {
        kind: 'scheduler',
        jobId: job.jobId,
        taskId: job.taskId,
        taskName: String(task.name || ''),
        type,
        agentId: String(task.agentId || task.ai?.agent || ''),
        traceId: String(job.traceId || ''),
        status,
        state: isRunning ? 'running' : 'queued',
        workIP: String(job.workIP || ''),
        locallyRunning: localRunning,
        startedAt: isRunning ? (startTime || createTime) : null,
        elapsedMs: isRunning ? Math.max(0, now - (startTime || createTime)) : null,
        lastActivityAt,
        lastActivityAgeMs: lastActivityAt ? Math.max(0, now - lastActivityAt) : null,
        parentJobId: String(job.parentJobId || ''),
        logPath,
      };
      if (isRunning) {
        // 超过最长执行时间：停止当前运行并自动判失败（保留已采集的会话等结果字段）。
        const maxRun = Number(job.maxRunMilliSecond) || 0;
        const runStartedAt = startTime || createTime;
        if (maxRun > 0 && runStartedAt && now - runStartedAt > maxRun) {
          const prev = parseJson(job.result);
          if (localRunning) {
            try { await scheduler.consumer.stopJob(job.jobId); } catch { /* ignore */ }
          }
          try {
            await queue.repo.updateJob(job.jobId, {
              status: 2,
              activeKey: null,
              lastUpdateTime: Date.now(),
              result: JSON.stringify({
                ...prev,
                error: prev.error || 'timeout',
                reason: 'timeout',
                interruptedReason: 'timeout',
                exitCode: prev.exitCode ?? null,
                durationMs: prev.durationMs ?? Math.max(0, Date.now() - runStartedAt),
              }),
            });
          } catch (e) {
            log('warn', `mark job ${job.jobId} timeout error: ${String((e && e.message) || e)}`);
          }
          item.state = 'timeout';
          addAction('scheduler', job.jobId, 'timeout', `maxRun=${Math.round(maxRun / 1000)}s task=${job.taskId}`);
          await notifyEnd({ jobId: job.jobId, taskId: job.taskId, status: 2 });
          out.push(item);
          continue;
        }
        if (localRunning) {
          seenNudge.add(job.jobId);
          const quietMs = lastActivityAt ? now - lastActivityAt : now - (startTime || createTime);
          const isAgentJob = type === 'ai' || type === 'init' || type === 'codegen' || type === 'docscan'
            || (type === 'shell' && task.noAi !== true);
          let ns = nudgeStates.get(job.jobId);
          if (!ns) {
            ns = { lastActivityAt: lastActivityAt || startTime || createTime, lastNudgeAt: 0, count: 0, unavailable: false };
            nudgeStates.set(job.jobId, ns);
          }
          if (lastActivityAt && lastActivityAt > ns.lastActivityAt) {
            ns.lastActivityAt = lastActivityAt;
            ns.count = 0;
            ns.unavailable = false;
          }
          const canNudge = isAgentJob && scheduler.consumer
            && typeof scheduler.consumer.nudgeJob === 'function'
            && Number(nudgeIdleMs) > 0 && Number(nudgeMax) > 0;
          const nudgeGap = Math.max(0, Number(nudgeIntervalMs) || Number(nudgeIdleMs) || 0);
          const dueNudge = canNudge && !ns.unavailable
            && quietMs >= Number(nudgeIdleMs)
            && ns.count < Number(nudgeMax)
            && (!ns.lastNudgeAt || now - ns.lastNudgeAt >= nudgeGap);
          if (dueNudge) {
            let ok = false;
            try {
              ok = await scheduler.consumer.nudgeJob(job.jobId, { prompt: nudgePrompt, quietMs });
            } catch { ok = false; }
            if (ok) {
              ns.lastNudgeAt = now;
              ns.count += 1;
              item.state = 'nudging';
              item.nudgeCount = ns.count;
              addAction('scheduler', job.jobId, `nudge#${ns.count}`, `quiet=${Math.round(quietMs / 1000)}s task=${job.taskId}`);
            } else {
              ns.unavailable = true;
            }
          }
          const canStillNudge = canNudge && !ns.unavailable;
          const nudgeExhausted = !canStillNudge || ns.count >= Number(nudgeMax);
          if (ns.count > 0) item.nudgeCount = ns.count;
          if (quietMs >= pauseMs && nudgeExhausted) {
            item.state = 'paused';
            const stopped = await (async () => {
              try { await scheduler.consumer.stopJob(job.jobId); return true; } catch { return false; }
            })();
            if (stopped) {
              // 保留此前已采集的 sessionId 等信息，再按失败重试
              const prev = parseJson(job.result);
              try {
                await queue.repo.updateJob(job.jobId, {
                  status: 2,
                  activeKey: null,
                  lastUpdateTime: Date.now(),
                  result: JSON.stringify({ ...prev, error: `paused-no-output-${Math.round(quietMs / 1000)}s`, reason: 'paused' }),
                });
              } catch { /* ignore */ }
              const newJob = await failJobAndMaybeRetry(job, task, 'paused');
              if (newJob) item.retryJobId = newJob;
            }
          } else if (item.state === 'running' && ns.count > 0) {
            item.state = 'nudging';
            item.nudgeCount = ns.count;
          }
        } else {
          // 本机 worker 的作业刚被 claim、尚未进入 running 表时 localRunning 会短暂为 false，
          // 不能按 worker 离线判失败（否则启动/重启瞬间会把刚领取的作业误杀）。
          const ownerIsLocal = !!(job.workIP && String(job.workIP) === String(hostport));
          const ownerOnline = !!(job.workIP && !ownerIsLocal && onlineWorkers.has(String(job.workIP)));
          if (!ownerIsLocal && !ownerOnline) {
            item.state = 'orphaned';
            const newJob = await failJobAndMaybeRetry(job, task, 'worker-offline');
            if (newJob) item.retryJobId = newJob;
          }
        }
      } else if (isQueued) {
        const age = now - createTime;
        if (age >= queuedStuckMs) {
          item.state = 'queued-stuck';
          addAction('scheduler', job.jobId, 'queued-stuck', `age=${Math.round(age / 1000)}s task=${job.taskId}`);
        }
      }
      out.push(item);
    }
    for (const id of [...nudgeStates.keys()]) {
      if (!seenNudge.has(id)) nudgeStates.delete(id);
    }
    return out;
  }

  async function scanChannels(now) {
    const out = [];
    let msgs = [];
    try {
      msgs = channels && typeof channels.messages === 'function' ? channels.messages({ limit: 2000 }) : [];
    } catch { msgs = []; }
    for (const m of Array.isArray(msgs) ? msgs : []) {
      if (!m || (m.status !== 'pending' && m.status !== 'running')) continue;
      const startedAt = Number(m.receivedAt) || 0;
      if (windowMs > 0 && startedAt && startedAt < now - windowMs) continue;
      out.push({
        kind: 'channel-agent',
        messageId: m.id,
        channel: m.channel,
        conversationId: m.conversationId,
        sessionId: m.sessionId || '',
        agentId: m.agentId || '',
        userId: m.userId || '',
        status: m.status,
        startedAt,
        elapsedMs: startedAt ? Math.max(0, now - startedAt) : null,
        question: String(m.question || '').slice(0, 300),
        simulated: m.simulated === true,
      });
    }
    // 触发通道公共监控（turn-monitor）：检查输出/补发提示词/回写结果
    try {
      if (channels && typeof channels.recoverInterrupted === 'function') await channels.recoverInterrupted();
    } catch (e) {
      log('warn', `channels recover scan failed: ${String((e && e.message) || e)}`);
    }
    return out;
  }

  async function scan() {
    if (scanning) return state;
    scanning = true;
    try {
      const now = Date.now();
      const [channelAgents, schedulerJobs] = await Promise.all([scanChannels(now), scanScheduler(now)]);
      state.windowMs = windowMs;
      state.channelAgents = channelAgents;
      state.schedulerJobs = schedulerJobs;
      writeState();
    } catch (e) {
      log('warn', `scan failed: ${String((e && e.message) || e)}`);
    } finally {
      scanning = false;
    }
    return state;
  }

  function start() {
    if (started) return;
    started = true;
    void scan();
    timer = setInterval(() => { void scan(); }, Math.max(1000, Number(intervalMs) || 15000));
    timer.unref?.();
  }

  function stop() {
    started = false;
    if (timer) { clearInterval(timer); timer = null; }
  }

  function getState() {
    return JSON.parse(JSON.stringify(state));
  }

  async function mount(req, res) {
    const url = new URL(req.url, 'http://localhost');
    const send = (code, obj) => {
      res.writeHead(code, { 'Content-Type': 'application/json; charset=utf-8' });
      res.end(JSON.stringify(obj));
    };
    if (url.pathname === '/api/monitor/active' && req.method === 'GET') {
      return send(200, { ok: true, ...getState(), stateFile });
    }
    if (url.pathname === '/api/monitor/scan' && req.method === 'POST') {
      const out = await scan();
      return send(200, { ok: true, ...out, stateFile });
    }
    return send(404, { ok: false, error: 'not found' });
  }

  return { start, stop, scan, getState, mount, stateFile, hostport };
}
