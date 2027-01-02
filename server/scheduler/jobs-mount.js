import fs from 'node:fs';
import path from 'node:path';
import { readLogTail } from './report.js';
import { buildSteps } from '../run-workflow-steps.mjs';
import { cleanupRecords } from './cleanup.js';
import { locateVerifyReport } from '../pipeline/us-verify.js';
import { jobTaskIdsOf } from './task-job-ids.js';
import { pickTaskConfigPatch, applySnapshotTaskConfig, buildTaskDefinitionPatch } from './job-task-config.js';

const JOB_ID_RE = /^j_[A-Za-z0-9]+$/;
const sendJson = (res, status, obj) => {
  res.writeHead(status, { 'Content-Type': 'application/json; charset=utf-8' });
  res.end(JSON.stringify(obj));
};
const readBody = (req, limit = 1024 * 1024) => new Promise((resolve, reject) => {
  const chunks = []; let total = 0;
  req.on('data', (c) => { total += c.length; if (total > limit) { reject(new Error('body too large')); req.destroy(); return; } chunks.push(c); });
  req.on('end', () => { try { resolve(chunks.length ? JSON.parse(Buffer.concat(chunks).toString('utf8')) : {}); } catch (e) { reject(e); } });
  req.on('error', reject);
});

function readPromptDetail({ job, store }) {
  const snap = (() => { try { return JSON.parse(job.paramStr || '{}'); } catch { return {}; } })();
  const task = snap.task || {};
  const type = String(task.type || job.methodName || '');
  const out = {
    jobId: job.jobId,
    taskId: job.taskId || task.id || '',
    taskName: String(task.name || ''),
    type,
    source: String(task.ai?.source || ''),
    prompt: '',
    context: '',
    steps: [],
    details: {
      taskId: task.id || job.taskId || '',
      type,
      cwd: task.cwd || '',
      runCwd: task.runCwd || '',
      filePath: task.filePath || '',
      command: task.command || '',
      language: task.language || '',
      agent: task.ai?.agent || task.codegen?.agent || '',
      workflowDir: task.ai?.workflowDir || task.workflowDir || '',
      workflowPath: task.workflowPath || task.ai?.workflowDir || task.workflowDir || task.codegen?.subtaskDir || '',
      subtaskDir: task.codegen?.subtaskDir || '',
      us: task.codegen?.us || '',
      docsDir: task.codegen?.docsDir || '',
      codeDir: task.codegen?.codeDir || '',
      base: task.codegen?.base || '',
      provider: task.codegen?.provider || '',
      deliveryFrom: task.codegen?.deliveryFrom || '',
      autoMerge: task.codegen?.autoMerge !== false,
      gateCheck: task.codegen?.gateCheck !== false,
    },
  };
  if (task.ai && typeof task.ai.prompt === 'string' && task.ai.prompt.trim()) out.prompt = task.ai.prompt;
  else if (task.type === 'shell' && task.command) out.prompt = String(task.command);
  else if (task.ai?.source === 'command' && task.ai.commandName) out.prompt = String(task.ai.commandName);
  // 优先读取执行时落盘的提示词快照（与真实执行一致，含上下文/结果约定）
  try {
    if (store && typeof store.runDirFor === 'function') {
      const f = path.join(store.runDirFor(task.id || job.taskId, job.jobId), 'prompts.json');
      if (fs.existsSync(f)) {
        const snapPrompts = JSON.parse(fs.readFileSync(f, 'utf8'));
        if (snapPrompts && typeof snapPrompts === 'object') {
          out.context = String(snapPrompts.context || '');
          if (Array.isArray(snapPrompts.steps)) {
            out.steps = snapPrompts.steps.map((s, i) => ({
              index: Number.isInteger(s?.index) ? s.index : i,
              stage: String(s?.stage || ''),
              prompt: String(s?.prompt || ''),
            }));
          }
          if (snapPrompts.workflow) out.details.workflow = String(snapPrompts.workflow);
          if (snapPrompts.agent) out.details.agent = String(snapPrompts.agent);
          if (snapPrompts.cwd) out.details.executedCwd = String(snapPrompts.cwd);
        }
      }
    }
  } catch { /* fallback below */ }
  if (!out.steps.length) {
    const wfDir = out.details.subtaskDir || out.details.workflowDir || out.details.workflowPath;
    if (wfDir && fs.existsSync(wfDir)) {
      try {
        const until = type === 'codegen' && out.details.provider !== 'workflow' ? String(out.details.deliveryFrom || '') : '';
        const steps = buildSteps(path.dirname(wfDir), path.basename(wfDir), { until, language: out.details.language || '' });
        out.steps = (steps || []).map((s, i) => ({ index: i, stage: String(s.stage || ''), prompt: String(s.prompt || '') }));
      } catch { /* best-effort */ }
    }
  }
  return out;
}

export function createJobsMount({ queue, registry = () => null, role = 'master', logger = console, hostport = '', machineId = '', stopJob = null, onCallback = null, continueJob = null, store = null, agentProfiles = () => [], projectResolver = null, engine = null }) {
  const isMaster = () => role === 'master';
  const PAGE_SIZES = [50, 100, 200, 1000];
  const normPage = (v) => { const n = Math.trunc(Number(v)); return Number.isFinite(n) && n > 0 ? n : 1; };
  const normPageSize = (v) => { const n = Math.trunc(Number(v)); return PAGE_SIZES.includes(n) ? n : 50; };
  // 运行中作业的会话 ID 由执行器发现后写入 <jobId>.session；暴露到 result，任务列表运行期间即可显示并打开。
  const decorateRunningJob = (job) => {
    if (!job || Number(job.status) !== 3) return job;
    let base = {};
    try { base = job.result ? JSON.parse(job.result) : {}; } catch { base = {}; }
    if (base.sessionId || base.agentSessionId || base.ngaSessionId) return job;
    if (!store || typeof store.logPath !== 'function' || typeof store.logFileFor !== 'function') return job;
    try {
      const logFile = store.logPath(store.logFileFor(job.taskId, job.jobId));
      const sessionFile = path.join(path.dirname(logFile), `${job.jobId}.session`);
      const sid = fs.readFileSync(sessionFile, 'utf8').trim();
      if (!sid) return job;
      return { ...job, result: JSON.stringify({ ...base, agentSessionId: sid }) };
    } catch { return job; }
  };
  const taskIdsOf = (taskId) => {
    if (!taskId) return null;
    const task = store && typeof store.getTask === 'function' ? store.getTask(taskId) : null;
    return jobTaskIdsOf(task || taskId);
  };
  return async (req, res) => {
    const url = new URL(req.url, 'http://localhost');
    const p = url.pathname;
    try {
      if (p === '/api/scheduler/jobs' && req.method === 'GET') {
        const status = url.searchParams.get('status');
        const partition = url.searchParams.get('partition');
        const jobId = url.searchParams.get('jobId');
        const taskId = url.searchParams.get('taskId');
        const groupName = url.searchParams.get('groupName');
        const typeRaw = String(url.searchParams.get('type') || '').trim();
        const pipeline = typeRaw === 'pipeline';
        const methodName = typeRaw && !pipeline ? typeRaw : null;
        const categoryRaw = url.searchParams.get('category');
        const category = categoryRaw === 'peak' || categoryRaw === 'offPeak' ? categoryRaw : null;
        const fromRaw = Number(url.searchParams.get('from'));
        const toRaw = Number(url.searchParams.get('to'));
        const from = Number.isFinite(fromRaw) && fromRaw > 0 ? fromRaw : null;
        const to = Number.isFinite(toRaw) && toRaw > 0 ? toRaw : null;
        // 兼容旧调用（如按任务取最近若干条）：显式传 limit 即按 limit 取第一页；否则用 page/pageSize 标准分页
        const limitRaw = url.searchParams.get('limit');
        const pageSize = limitRaw !== null
          ? Math.max(1, Math.min(5000, Number(limitRaw) || 50))
          : normPageSize(url.searchParams.get('pageSize'));
        const filters = {
          status: status === null || status === '' ? null : Number(status),
          partitionId: partition === null || partition === '' ? null : Number(partition),
          jobId: jobId ? String(jobId).trim() : null,
          taskIds: taskIdsOf(taskId),
          groupName: groupName || null,
          methodName,
          ...(pipeline ? { pipeline: true } : {}),
          category,
          from,
          to,
        };
        const summary = await queue.summary(filters);
        const maxPage = Math.max(1, Math.ceil((summary.total || 0) / pageSize));
        const page = Math.min(normPage(url.searchParams.get('page')), maxPage);
        const offset = (page - 1) * pageSize;
        const jobs = (await queue.listJobs({ ...filters, limit: pageSize, offset })).map(decorateRunningJob);
        return sendJson(res, 200, {
          jobs, summary, partitions: await queue.partitionStats(),
          topic: queue.topic, partitionCount: await queue.partitionCount(),
          total: summary.total || 0, page, pageSize,
        });
      }
      if (p === '/api/scheduler/jobs/stats' && req.method === 'GET') {
        const status = url.searchParams.get('status');
        const partition = url.searchParams.get('partition');
        const jobId = url.searchParams.get('jobId');
        const taskId = url.searchParams.get('taskId');
        const methodName = String(url.searchParams.get('type') || '').trim() || null;
        const categoryRaw = url.searchParams.get('category');
        const category = categoryRaw === 'peak' || categoryRaw === 'offPeak' ? categoryRaw : null;
        const fromRaw = Number(url.searchParams.get('from'));
        const toRaw = Number(url.searchParams.get('to'));
        const from = Number.isFinite(fromRaw) && fromRaw > 0 ? fromRaw : null;
        const to = Number.isFinite(toRaw) && toRaw > 0 ? toRaw : null;
        const filters = {
          status: status === null || status === '' ? null : Number(status),
          partitionId: partition === null || partition === '' ? null : Number(partition),
          jobId: jobId ? String(jobId).trim() : null,
          taskIds: taskIdsOf(taskId),
          methodName,
          category,
          from,
          to,
        };
        return sendJson(res, 200, await queue.jobStats(filters));
      }
      if (p === '/api/scheduler/jobs/off-peak-stats' && req.method === 'GET') {
        const now = Date.now();
        const toRaw = Number(url.searchParams.get('to'));
        const to = Number.isFinite(toRaw) && toRaw > 0 ? toRaw : now;
        const fromRaw = Number(url.searchParams.get('from'));
        const from = Number.isFinite(fromRaw) && fromRaw > 0 ? fromRaw : to - 90 * 86400000;
        const type = url.searchParams.get('type') || null;
        return sendJson(res, 200, await queue.periodStats({ from, to, type }));
      }
      if (p === '/api/scheduler/jobs/reclassify' && req.method === 'POST') {
        if (!isMaster()) return sendJson(res, 403, { error: 'master-only' });
        const updated = await queue.reclassify();
        return sendJson(res, 200, { ok: true, updated });
      }
      // 代码生成后的自验证报告：只读 auto_docs_update 运行目录下的 verify-report.*，拒绝穿越。
      const vr = p.match(/^\/api\/scheduler\/jobs\/([^/]+)\/verify-report(\.md)?$/);
      if (vr && req.method === 'GET') {
        const id = decodeURIComponent(vr[1]);
        const wantMd = !!vr[2];
        if (!JOB_ID_RE.test(id)) return sendJson(res, 400, { error: 'bad-job-id' });
        if (!store || typeof store.runDirFor !== 'function') return sendJson(res, 404, { error: 'not-found' });
        let jobTaskId = 'auto_docs_update';
        try {
          const job = await queue.getJob(id);
          if (job && job.taskId) jobTaskId = String(job.taskId);
        } catch { /* fallback legacy task id */ }
        const us = String(url.searchParams.get('us') || '').trim();
        let found = null;
        let runDir = '';
        for (const taskId of [...new Set([jobTaskId, 'auto_docs_update'])]) {
          const dir = path.resolve(store.runDirFor(taskId, id));
          const hit = locateVerifyReport(dir, us);
          if (hit) { found = hit; runDir = dir; break; }
        }
        if (!found) return sendJson(res, 404, { error: 'not-found' });
        const target = wantMd ? found.mdPath : found.jsonPath;
        if (!target) return sendJson(res, 404, { error: 'not-found' });
        const file = path.resolve(target);
        const rel = path.relative(runDir, file);
        if (!file || rel.startsWith('..') || path.isAbsolute(rel) || !fs.existsSync(file)) {
          return sendJson(res, 404, { error: 'not-found' });
        }
        const type = wantMd ? 'text/markdown; charset=utf-8' : 'application/json; charset=utf-8';
        res.writeHead(200, { 'Content-Type': type, 'Cache-Control': 'no-store' });
        return res.end(fs.readFileSync(file, 'utf8'));
      }
      const m = p.match(/^\/api\/scheduler\/jobs\/([^/]+)(?:\/(approve|reject|cancel|retry|run-now|callback|log|report|priority|continue|prompt|task-config))?$/);
      if (m) {
        const id = decodeURIComponent(m[1]);
        const action = m[2];
        if (!action && req.method === 'GET') {
          const job = await queue.getJob(id);
          if (!job) return sendJson(res, 404, { error: 'not-found' });
          return sendJson(res, 200, { job: decorateRunningJob(job), local: job.workIP === hostport });
        }
        if (action === 'report' && req.method === 'GET') {
          const job = await queue.getJob(id);
          if (!job) return sendJson(res, 404, { error: 'not-found' });
          let result = {};
          try { result = job.result ? JSON.parse(job.result) : {}; } catch { result = {}; }
          let text = String(result.reportMarkdown || '');
          if (!text && result.reportFile && store) {
            try { text = fs.readFileSync(store.reportPath(result.reportFile), 'utf8'); } catch { text = ''; }
          }
          if (!text) return sendJson(res, 404, { error: 'no-report' });
          res.writeHead(200, { 'Content-Type': 'text/markdown; charset=utf-8', 'Cache-Control': 'no-store' });
          return res.end(text);
        }
        if (action === 'prompt' && req.method === 'GET') {
          const job = await queue.getJob(id);
          if (!job) return sendJson(res, 404, { error: 'not-found' });
          return sendJson(res, 200, readPromptDetail({ job, store }));
        }
        if (action === 'log' && req.method === 'GET') {
          const job = await queue.getJob(id);
          if (!job) return sendJson(res, 404, { error: 'not-found' });
          let result = {};
          try { result = job.result ? JSON.parse(job.result) : {}; } catch { result = {}; }
          const logPath = String(result.logPath || (store && job.taskId ? store.logPath(store.logFileFor(job.taskId, job.jobId)) : ''));
          if (!logPath) return sendJson(res, 404, { error: 'no-log' });
          const text = readLogTail(logPath, 300);
          res.writeHead(200, { 'Content-Type': 'text/plain; charset=utf-8', 'Cache-Control': 'no-store' });
          return res.end(text);
        }
        if (action === 'callback' && req.method === 'POST') {
          if (!onCallback) return sendJson(res, 501, { error: 'callback-unavailable' });
          const body = await readBody(req, 4 * 1024 * 1024);
          const token = String(req.headers?.['x-df-job-token'] || body.token || '');
          const r = await onCallback(id, token, body);
          if (!r || r.error) return sendJson(res, r && r.error === 'bad-token' ? 403 : 409, { error: (r && r.error) || 'callback-failed' });
          return sendJson(res, 200, r);
        }
        if (action === 'approve' || action === 'reject') {
          if (!isMaster()) return sendJson(res, 403, { error: 'master-only' });
          const r = await queue[action](id);
          if (r.error) return sendJson(res, 409, { error: r.error });
          return sendJson(res, 200, r);
        }
        if (action === 'cancel') {
          const r = await queue.cancel(id);
          if (r.error) return sendJson(res, 409, { error: r.error });
          if (r.needsStop && stopJob) await stopJob(id);
          return sendJson(res, 200, { ok: true });
        }
        if (action === 'run-now' && req.method === 'POST') {
          const r = await queue.runNow(id, {
            createMachineId: machineId, createIP: hostport,
            stop: stopJob,
          });
          if (r.error) return sendJson(res, r.error === 'not-found' ? 404 : 409, { error: r.error });
          return sendJson(res, 200, r);
        }
        if (action === 'retry') {
          const body = await readBody(req).catch(() => ({}));
          const has = (k) => !!(body && typeof body === 'object' && Object.prototype.hasOwnProperty.call(body, k));
          const r = await queue.retry(id, {
            createMachineId: machineId, createIP: hostport,
            ...(has('agent') ? { agent: body.agent } : {}),
            ...(has('agentId') ? { agentId: body.agentId } : {}),
            ...(body && body.fresh === true ? { fresh: true } : {}),
          });
          if (r.error) return sendJson(res, 409, { error: r.error });
          return sendJson(res, 200, r);
        }
        if (action === 'continue') {
          if (!continueJob) return sendJson(res, 501, { error: 'continue-unavailable' });
          const r = await continueJob(id);
          if (r && r.error) return sendJson(res, r.error === 'not-found' ? 404 : 409, { error: r.error });
          return sendJson(res, 200, r);
        }
        if (action === 'priority' && req.method === 'PUT') {
          if (!isMaster()) return sendJson(res, 403, { error: 'master-only' });
          const body = await readBody(req);
          const r = await queue.setJobPriority(id, body.weight);
          if (r.error) return sendJson(res, r.error === 'not-found' ? 404 : 409, { error: r.error });
          return sendJson(res, 200, r);
        }
        if (action === 'task-config' && req.method === 'PUT') {
          const body = await readBody(req);
          const job = await queue.getJob(id);
          if (!job) return sendJson(res, 404, { error: 'not-found' });
          const patch = pickTaskConfigPatch(body);
          if (!Object.keys(patch).length) return sendJson(res, 400, { error: 'empty-patch' });
          let snap = {};
          try { snap = JSON.parse(job.paramStr || '{}'); } catch { return sendJson(res, 409, { error: 'bad-snapshot' }); }
          const taskId = String(job.taskId || snap?.task?.id || '').trim();
          let taskUpdated = false;
          if (store && taskId && typeof store.getTask === 'function' && typeof store.updateTask === 'function') {
            const existing = store.getTask(taskId);
            if (existing) {
              const r = store.updateTask(taskId, buildTaskDefinitionPatch(existing, patch), {});
              if (r && r.error) return sendJson(res, r.error === 'not-found' ? 404 : 400, { error: r.error });
              taskUpdated = true;
              try { engine?.reschedule?.(r.task); engine?.notifyTasksChanged?.(); } catch { /* ignore */ }
            }
          }
          const nextSnap = applySnapshotTaskConfig(snap, patch);
          if (typeof queue.updateJobParam !== 'function') return sendJson(res, 501, { error: 'unavailable' });
          const r = await queue.updateJobParam(id, nextSnap);
          if (!r || r.error) return sendJson(res, r && r.error === 'not-found' ? 404 : 409, { error: (r && r.error) || 'update-failed' });
          return sendJson(res, 200, { ok: true, job: decorateRunningJob(r.job), taskUpdated });
        }
      }
      if (p === '/api/scheduler/jobs/cleanup/preview' && req.method === 'GET') {
        if (!isMaster()) return sendJson(res, 403, { error: 'master-only' });
        const raw = url.searchParams.get('days');
        const days = raw === null || raw === '' ? await queue.getRetentionDays() : Number(raw);
        if (!Number.isInteger(days) || days < 0 || days > 3650) return sendJson(res, 400, { error: 'invalid-days' });
        const count = days === 0 ? 0 : await queue.countFinished({ before: Date.now() - days * 86400000 });
        return sendJson(res, 200, { count, days });
      }
      if (p === '/api/scheduler/jobs/cleanup' && req.method === 'POST') {
        if (!isMaster()) return sendJson(res, 403, { error: 'master-only' });
        const body = await readBody(req);
        if (body && body.all) {
          const deleted = await queue.cleanupFinished({ partitionId: body.partitionId ?? null });
          return sendJson(res, 200, { deleted, all: true });
        }
        const days = body && body.days !== undefined && body.days !== null && body.days !== ''
          ? Number(body.days)
          : await queue.getRetentionDays();
        if (!Number.isInteger(days) || days < 0 || days > 3650) return sendJson(res, 400, { error: 'invalid-days' });
        const at = Date.now();
        let byClean = 0;
        try {
          if (typeof queue.cleanupByCleanTime === 'function') byClean = Number(await queue.cleanupByCleanTime({ at })) || 0;
        } catch { byClean = 0; }
        if (days === 0) return sendJson(res, 200, { deleted: byClean, days, skipped: 'retention-off' });
        const deleted = Number(await queue.cleanupExpired({ before: at - days * 86400000 })) || 0;
        return sendJson(res, 200, { deleted: byClean + deleted, days });
      }
      if (p === '/api/scheduler/records/cleanup' && req.method === 'POST') {
        if (!store) return sendJson(res, 501, { error: 'unavailable' });
        const body = await readBody(req);
        const days = body && body.days !== undefined && body.days !== null && body.days !== ''
          ? Number(body.days)
          : await queue.getRecordRetentionDays();
        if (!Number.isInteger(days) || days < 0 || days > 3650) return sendJson(res, 400, { error: 'invalid-days' });
        const deleted = days === 0
          ? { tasks: 0, logs: 0, reports: 0, failed: 0 }
          : await cleanupRecords({ dir: store.dir, before: Date.now() - days * 86400000 });
        return sendJson(res, 200, { days, deleted });
      }
    if (p === '/api/scheduler/leader' && req.method === 'GET') {
      const reg = registry();
      const leader = reg && typeof reg.getLeader === 'function' ? await reg.getLeader() : null;
      return sendJson(res, 200, {
        isLeader: !!(reg && typeof reg.isLeader === 'function' && reg.isLeader()),
        hostport,
        leader,
      });
    }
    if (p === '/api/scheduler/workers' && req.method === 'GET') {
      const reg = registry();
      const workers = reg ? await reg.list() : [];
      const leader = reg && typeof reg.getLeader === 'function' ? await reg.getLeader() : null;
      return sendJson(res, 200, { workers, leader });
    }
      if (p === '/api/scheduler/agents' && req.method === 'GET') {
        let agents = [];
        try { agents = typeof agentProfiles === 'function' ? (agentProfiles() || []) : []; } catch { agents = []; }
        return sendJson(res, 200, { agents: Array.isArray(agents) ? agents.map(String) : [] });
      }
      if (p === '/api/scheduler/queue/config' && req.method === 'GET') {
        return sendJson(res, 200, {
          ...queue.config.publicConfig(), partitionCount: await queue.partitionCount(),
          retentionDays: await queue.getRetentionDays(),
          recordRetentionDays: await queue.getRecordRetentionDays(),
          onceRetentionDays: await queue.getOnceRetentionDays(), role,
        });
      }
      if (p === '/api/scheduler/queue/config' && req.method === 'PUT') {
        if (!isMaster()) return sendJson(res, 403, { error: 'master-only' });
        const r = queue.config.save(await readBody(req));
        if (r.error) return sendJson(res, 400, r);
        return sendJson(res, 200, r);
      }
      if (p === '/api/scheduler/queue/config/init' && req.method === 'POST') {
        if (!isMaster()) return sendJson(res, 403, { error: 'master-only' });
        const body = await readBody(req);
        try {
          const r = await queue.initialize(body);
          if (r.error) return sendJson(res, 400, r);
          return sendJson(res, 200, r);
        } catch (e) {
          return sendJson(res, 400, { error: (e && e.code) || 'init-failed', message: (e && e.message) || String(e) });
        }
      }
      if (p === '/api/scheduler/queue/retention' && req.method === 'PUT') {
        if (!isMaster()) return sendJson(res, 403, { error: 'master-only' });
        const body = await readBody(req);
        const r = await queue.setRetentionDays(body.days);
        if (r.error) return sendJson(res, 400, r);
        return sendJson(res, 200, r);
      }
      if (p === '/api/scheduler/queue/cleanup-config' && req.method === 'PUT') {
        const body = await readBody(req);
        const has = (k) => Object.prototype.hasOwnProperty.call(body || {}, k);
        const out = {};
        if (has('jobRetentionDays')) {
          if (!isMaster()) return sendJson(res, 403, { error: 'master-only' });
          const r = await queue.setRetentionDays(body.jobRetentionDays);
          if (r.error) return sendJson(res, 400, r);
          out.jobRetentionDays = r.days;
        }
        if (has('recordRetentionDays')) {
          const r = await queue.setRecordRetentionDays(body.recordRetentionDays);
          if (r.error) return sendJson(res, 400, r);
          out.recordRetentionDays = r.days;
        }
        if (has('onceRetentionDays')) {
          const r = await queue.setOnceRetentionDays(body.onceRetentionDays);
          if (r.error) return sendJson(res, 400, r);
          out.onceRetentionDays = r.days;
        }
        return sendJson(res, 200, { ok: true, ...out });
      }
      if (p === '/api/scheduler/queue/partitions' && req.method === 'PUT') {
        if (!isMaster()) return sendJson(res, 403, { error: 'master-only' });
        const body = await readBody(req);
        const r = await queue.setPartitionCount(body.count);
        if (r.error) return sendJson(res, 400, r);
        return sendJson(res, 200, r);
      }
      return sendJson(res, 404, { error: 'not found' });
    } catch (e) {
      logger.error('scheduler jobs http', e);
      return sendJson(res, 500, { error: 'internal', message: String(e?.message || e) });
    }
  };
}
