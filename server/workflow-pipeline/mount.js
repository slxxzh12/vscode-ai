import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { createPipelineRegistry } from '../pipeline/pipeline-store.js';
import { detectDocDefaults } from '../pipeline/doc-defaults.js';
import { fetchCodeRepo, validateRemoteUrl, normalizeRemote, normalizeBranch } from '../pipeline/code-repo-fetch.js';
import { ensureDocsAgents, docsRepoRootOf } from '../docs-agents.js';
import { writeOffset, commitOffset, selectScanTargets } from './detect.js';
import { resetBaseline, markInterrupted } from './state.js';
import { createSubtaskWorkflow, pruneSubtasks, findCodegenWorkflow, mrSubtaskPrompt, safeUs } from './subtask.js';
import { hashPartition } from '../scheduler/queue/partition.js';
import { parseTitleMarkers } from '../scheduler/trace-id.js';
import { DEFAULT_US_CONFIG } from '../pipeline/us-config.js';
import { getSolutionLatest } from '../pipeline/solution-meta.js';
import { applySelfVerifySetup, listVerifyDocs, prepareSelfVerifyWorkflow, resolveVerifyDir, verifyShotsDir } from '../pipeline/self-verify.js';
import { taskTempWorkflowRoot } from '../workflow-local.js';
import { createTaskFromInput } from '../scheduler/task-create.js';
import { docAuthorOf } from './detect.js';
import { putPlanZip, putPlanFiles, normalizeUsDirName } from '../pipeline/plan-upload.js';
import { commitPlanBranch, parseScheduleAt } from '../pipeline/plan-submit.js';
import { sanitizeBranchUser, getGitUserName } from '../pipeline/us-git.js';
import { fetchMrDocs, classifyMergeRepo, fetchMrChanges, writeMrDiffFiles } from '../pipeline/mr-docs.js';
import { scanMergeMonitors } from '../pipeline/merge-monitor.js';
import { t } from '../i18n.js';
import { SCHED_SCAN_TASK_WEIGHT } from '@devflow/shared/scheduler';

const LOG_FILES = new Set(['ai.log', 'test.log', 'build.log', 'package.log']);

function sendJson(res, status, body) {
  res.writeHead(status, { 'Content-Type': 'application/json; charset=utf-8' });
  res.end(JSON.stringify(body));
}

function readBody(req, limit = 1024 * 1024) {
  return new Promise((resolve, reject) => {
    const chunks = [];
    let total = 0;
    req.on('data', (c) => {
      total += c.length;
      if (total > limit) { reject(new Error('body too large')); req.destroy(); return; }
      chunks.push(c);
    });
    req.on('end', () => {
      try { resolve(chunks.length ? JSON.parse(Buffer.concat(chunks).toString('utf8')) : {}); } catch (e) { reject(e); }
    });
    req.on('error', reject);
  });
}

function readBufferBody(req, limit = 64 * 1024 * 1024) {
  return new Promise((resolve, reject) => {
    const chunks = [];
    let total = 0;
    req.on('data', (c) => {
      const buf = Buffer.isBuffer(c) ? c : Buffer.from(c);
      total += buf.length;
      if (total > limit) { reject(Object.assign(new Error('too-large'), { code: 'too-large' })); req.destroy(); return; }
      chunks.push(buf);
    });
    req.on('end', () => resolve(Buffer.concat(chunks)));
    req.on('error', reject);
  });
}

function checkTaskId(id) { return 'wpc_' + String(id || '').replace(/[^A-Za-z0-9_]/g, '_').slice(0, 40); }

function normBasePath(base) {
  const resolved = path.resolve(String(base || '').trim());
  return process.platform === 'win32' ? resolved.replace(/\\/g, '/').toLowerCase() : resolved;
}

function initTaskId(base) {
  return 'wpi_' + crypto.createHash('sha1').update(normBasePath(base)).digest('hex').slice(0, 16);
}

function sanitizeInitRepos(reposInput, urlsInput) {
  const list = [];
  if (Array.isArray(reposInput)) {
    for (const item of reposInput) {
      if (!item) continue;
      if (typeof item === 'string') list.push({ url: item, branch: '' });
      else if (typeof item === 'object') list.push({ url: item.url, branch: item.branch || '' });
    }
  } else if (typeof reposInput === 'string') {
    const cur = [];
    let last = null;
    for (const tk of reposInput.split(/[\s,;]+/).map((s) => s.trim()).filter(Boolean)) {
      if (validateRemoteUrl(tk)) { last = { url: tk, branch: '' }; cur.push(last); }
      else if (last && !last.branch) last.branch = tk;
    }
    list.push(...cur);
  }
  if (urlsInput != null) {
    const text = Array.isArray(urlsInput)
      ? urlsInput.map((x) => String(x == null ? '' : x)).join('\n')
      : String(urlsInput);
    let last = null;
    for (const tk of text.split(/[\s,;]+/).map((s) => s.trim()).filter(Boolean)) {
      if (validateRemoteUrl(tk)) { last = { url: tk, branch: '' }; list.push(last); }
      else if (last && !last.branch) last.branch = tk;
    }
  }
  const out = [];
  const seen = new Set();
  for (const item of list) {
    if (out.length >= 50) break;
    const url = validateRemoteUrl(String(item.url == null ? '' : item.url).trim());
    if (!url) return { error: 'bad-url' };
    const rawBranch = String(item.branch == null ? '' : item.branch).trim();
    if (rawBranch && !normalizeBranch(rawBranch)) return { error: 'bad-branch' };
    const key = normalizeRemote(url);
    if (!key || seen.has(key)) continue;
    seen.add(key);
    out.push({ url, ...(rawBranch ? { branch: rawBranch } : {}) });
  }
  return { repos: out };
}

function docScanTaskId(base, mode) {
  return 'ds_' + crypto.createHash('sha1').update(`${mode}:${normBasePath(base)}`).digest('hex').slice(0, 16);
}

function sanitizeApplyRepos(repos) {
  if (!Array.isArray(repos)) return null;
  const out = [];
  for (const item of repos) {
    if (!item || typeof item !== 'object') continue;
    if (out.length >= 50) break;
    out.push({
      url: String(item.url == null ? '' : item.url),
      branch: item.branch == null ? null : String(item.branch),
      name: item.name == null ? null : String(item.name),
      targetDir: item.targetDir == null ? null : String(item.targetDir),
      enabled: item.enabled !== false,
    });
  }
  return out;
}

function sanitizeApplySlots(slots) {
  if (!slots || typeof slots !== 'object' || Array.isArray(slots)) return {};
  const out = {};
  for (const key of ['code', 'knowledge', 'solution', 'verify', 'workflow', 'experience', 'skills', 'rules']) {
    const v = slots[key];
    if (typeof v === 'string' && v.trim()) out[key] = v.trim();
  }
  return out;
}

function parseJobResult(job) {
  try {
    const r = job && job.result ? JSON.parse(job.result) : {};
    return r && typeof r === 'object' ? r : {};
  } catch { return {}; }
}

// 任务名带上流水线名字与方案名（US 目录名最后一级，含编号与名称），便于在任务队列里区分。
function codegenTaskName(pipelineName, us) {
  const seg = String(us || '').replace(/\\/g, '/').replace(/\/+$/, '').split('/').filter(Boolean).pop() || '';
  return seg
    ? t('pipeline.codegen_task_name_us', { name: pipelineName, us: seg })
    : t('pipeline.codegen_task_name', { name: pipelineName });
}

function localYmd(d = new Date()) {
  const p = (n) => String(n).padStart(2, '0');
  return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())}`;
}

export function createWorkflowPipelineMount({
  dir, registry = createPipelineRegistry({ dir }), scheduler, stateFor, workflowsDir,
  resolveBranchUser = () => '', operatorOf = () => ({}), logger = console, today = () => localYmd(),
  runCodegen = null, aiBin = 'opencode', resolveAgent = null, opencodeDataDir = null,
  verifyDirFor = null,
}) {
  const resolveVerify = (id, entry = null) => {
    try {
      const ent = entry || registry.get(id) || {};
      const given = typeof verifyDirFor === 'function' ? verifyDirFor(id, ent) : '';
      if (given) return String(given);
      return resolveVerifyDir({
        solutionDir: String(ent.solutionDir || '').trim(),
        verifyPath: String(ent.verifyDir || '').trim(),
      });
    } catch { return ''; }
  };
  const activeId = () => registry.read().activeId;
  function pipelineNameOf(id) {
    try {
      const entry = registry.get ? registry.get(id) : null;
      if (entry && entry.name) return entry.name;
      const data = registry.read();
      const found = (data && data.pipelines || []).find((p) => p.id === id);
      return (found && found.name) || String(id || '');
    } catch { return String(id || ''); }
  }
  const config = {
    read: () => registry.configStore(activeId()).read(),
    write: (c) => registry.configStore(activeId()).write(c),
  };
  // 入队后立即唤醒本机消费者领取该分区，减少等待轮询的时间。
  const wakeConsumer = (partitionId) => {
    try { scheduler?.consumer?.wake?.(partitionId); } catch { /* ignore */ }
  };

  // 复制出来的开发工作流放到任务工作目录（代码仓）下，避免 Agent 读取工作目录外文件时触发权限问题；
  // 同时写入 .git/info/exclude，避免工作流副本被提交进代码仓。
  const subtaskRootFor = (codeDir) => {
    const dir = String(codeDir || '').trim();
    return dir ? path.join(dir, '.devflow', 'workflows') : '';
  };
  // 每个用户一个独立 worktree（对应上传分支 feature/<工号>）：不同用户可并行，同用户串行。
  const worktreePathFor = (id, user) => path.join(dir, 'worktrees', safeUs(id || 'default'), safeUs(user || 'unknown'));
  const branchUserFor = async (docsDir, us) => {
    try {
      const author = await docAuthorOf(docsDir, us);
      const u = String(resolveBranchUser(author.name, author.email) || author.name || '').trim();
      if (u) return sanitizeBranchUser(u);
    } catch { /* fall through */ }
    try { return sanitizeBranchUser((await getGitUserName(docsDir)) || ''); } catch { return ''; }
  };
  const ensureWorkflowExclude = (codeDir) => {
    try {
      const gitDir = path.join(String(codeDir || '').trim(), '.git');
      if (!fs.existsSync(gitDir)) return;
      const file = path.join(gitDir, 'info', 'exclude');
      fs.mkdirSync(path.dirname(file), { recursive: true });
      let text = '';
      try { text = fs.readFileSync(file, 'utf8'); } catch { text = ''; }
      const markers = ['.devflow/workflows/', '.devflow-offset', '**/void.done', '**/void.doing', '**/doc-gate-failed.json', '**/doc-gate-failed.md'];
      const missing = markers.filter((m) => !new RegExp(`^\\s*${m.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}\\s*$`, 'm').test(text));
      if (missing.length) {
        const add = missing.join('\n');
        fs.writeFileSync(file, `${text.replace(/\s+$/, '')}\n${add}\n`.replace(/^\n/, ''), 'utf8');
      }
    } catch { /* ignore */ }
  };
  const readJsonSafe = (file, fallback = null) => {
    try { return JSON.parse(fs.readFileSync(file, 'utf8')); } catch { return fallback; }
  };
  const sessionIdOfJob = (taskId, jobId, job) => {
    const store = scheduler.store;
    let r = {};
    try { r = job && job.result ? JSON.parse(job.result) : {}; } catch { r = {}; }
    const fromResult = String(r.agentSessionId || r.ngaSessionId || r.sessionId || '').trim();
    if (fromResult) return fromResult;
    try {
      const file = path.join(path.dirname(store.logPath(store.logFileFor(taskId, jobId))), `${jobId}.session`);
      return String(fs.readFileSync(file, 'utf8')).trim();
    } catch { return ''; }
  };
  async function findPrevRun(id, us, item) {
    const store = scheduler.store;
    const taskId = checkTaskId(id);
    const probe = async (jobId, job) => {
      if (!jobId) return null;
      const sid = sessionIdOfJob(taskId, jobId, job);
      return sid ? { jobId, sessionId: sid, job: job || null } : null;
    };
    const lastId = item && item.lastJobId ? String(item.lastJobId) : '';
    if (lastId) {
      let job = null;
      try { job = scheduler.queue && scheduler.queue.getJob ? await scheduler.queue.getJob(lastId) : null; } catch { job = null; }
      const hit = await probe(lastId, job);
      if (hit) return hit;
    }
    try {
      if (!scheduler.queue || typeof scheduler.queue.listJobs !== 'function') return null;
      const rows = await scheduler.queue.listJobs({ taskIds: [taskId], status: [1, 2], limit: 200 });
      for (const job of rows || []) {
        let snap = {};
        try { snap = JSON.parse(job.paramStr || '{}'); } catch { snap = {}; }
        const cg = snap && snap.task && snap.task.codegen;
        if (!cg || String(cg.us || '') !== String(us) || (cg.id && String(cg.id) !== String(id))) continue;
        const hit = await probe(job.jobId, job);
        if (hit) return hit;
      }
    } catch { /* fallback scan failed */ }
    return null;
  }
  function resolveResumeStart(taskId, prevJobId) {
    const store = scheduler.store;
    const prevState = path.join(store.runDirFor(taskId, prevJobId), 'workflow-state.json');
    const st = readJsonSafe(prevState, null);
    if (st && typeof st === 'object') {
      const total = Number(st.total) || 0;
      if (Number.isInteger(st.failedIndex) && st.failedIndex >= 0) return { start: st.failedIndex, from: 'state' };
      if (st.status === 'done' && total > 0) return { start: total, from: 'state' };
      const through = Number.isInteger(st.completedThrough) ? st.completedThrough : -1;
      if (through >= 0) return { start: Math.min(total || through + 1, through + 1), from: 'state' };
    }
    try {
      const log = fs.readFileSync(store.logPath(store.logFileFor(taskId, prevJobId)), 'utf8');
      const fails = [...log.matchAll(/\u7b2c\s*(\d+)\s*\u6b65\u5931\u8d25/g)];
      if (log.includes('\u5168\u90e8\u6b65\u9aa4\u5b8c\u6210')) {
        const marks = [...log.matchAll(/\[run-workflow\]\s*\((\d+)\/(\d+)\)/g)];
        const total = marks.length ? Number(marks[marks.length - 1][2]) : 0;
        return { start: total, from: 'log' };
      }
      if (fails.length) return { start: Math.max(0, Number(fails[fails.length - 1][1]) - 1), from: 'log' };
      const marks = [...log.matchAll(/\[run-workflow\]\s*\((\d+)\/(\d+)\)/g)];
      if (marks.length) return { start: Math.max(0, Number(marks[marks.length - 1][1]) - 1), from: 'log' };
    } catch { /* no log */ }
    return { start: 0, from: 'none' };
  }
  async function startContinue({ id, us }) {
    const entry = registry.get(id) || {};
    const docsDir = String(entry.solutionDir || '').trim();
    const codeDir = String(entry.codeDir || '').trim();
    const cfg = registry.configStore(id).read();
    if (!us || !docsDir || !codeDir) return null;
    const taskId = checkTaskId(id);
    const s = stateFor(id).read();
    const item = (s.items || {})[us] || null;
    const prev = await findPrevRun(id, us, item);
    if (!prev) return null;
    let prevJob = prev.job;
    if (!prevJob && scheduler.queue && scheduler.queue.getJob) {
      try { prevJob = await scheduler.queue.getJob(prev.jobId); } catch { prevJob = null; }
    }
    let prevSnap = {};
    try { prevSnap = prevJob && prevJob.paramStr ? JSON.parse(prevJob.paramStr) : {}; } catch { prevSnap = {}; }
    const prevCg = prevSnap && prevSnap.task && prevSnap.task.codegen ? prevSnap.task.codegen : {};
    let subtaskDir = String(prevCg.subtaskDir || '').trim();
    const verifyDir = String(prevCg.verifyDir || '').trim() || resolveVerify(id, entry);
    const verifyDocs = verifyDir ? listVerifyDocs(verifyDir) : [];
    const branchUser = await branchUserFor(docsDir, us);
    if (!branchUser) return null;
    const workDir = worktreePathFor(id, branchUser);
    const workCodeDir = workDir || codeDir;
    if (!subtaskDir || !fs.existsSync(subtaskDir)) {
      const sourceWorkflowDir = findCodegenWorkflow(workflowsDir)?.dir || '';
      ensureWorkflowExclude(codeDir);
      const sub = createSubtaskWorkflow({
        subtaskRoot: subtaskRootFor(codeDir), sourceWorkflowDir, repoId: id, us, docsDir, codeDir: workCodeDir, base: cfg.baseBranch || 'master',
        verifyDir, verifyDocs,
      });
      if (sub.error) return null;
      subtaskDir = sub.dir;
    }
    const normPath = (p) => path.resolve(String(p || '')).replace(/\\/g, '/').replace(/\/+$/, '').toLowerCase();
    const partitionCount = await scheduler.queue.partitionCount();
    const partitionKey = `repo:${normPath(codeDir)}#user:${branchUser}`;
    const partitionId = hashPartition(scheduler.queue.topic, partitionKey, partitionCount);
    const uniqueKey = `${normPath(docsDir)}#${String(us).trim()}`;
    const { start } = resolveResumeStart(taskId, prev.jobId);
    const task = ensureCodegenTask(id, {
      us, docsDir, codeDir, workDir, branchUser,
      base: cfg.baseBranch, autoMerge: cfg.autoMerge, gateCheck: cfg.gateCheck, agent: cfg.agent,
      provider: cfg.gitProvider || 'auto', deliveryFrom: cfg.deliveryFrom || DEFAULT_US_CONFIG.deliveryFrom,
      uniqueKey, partitionId, subtaskDir, verifyDir,
      ...(start > 0 ? { workflowStart: start } : {}),
    });
    // 续接也是普通队列任务：入队后由系统调度领取，带真实 jobId/taskId，按临时工作流目录里的工作流执行。
    const enq = await scheduler.queue.enqueueTask({ ...task, partitionId }, { trigger: 'continue' });
    const deduped = !!(enq && enq.error === 'unique-conflict');
    if (enq && enq.error && !deduped) return { ok: false, error: enq.error };
    const jobId = (enq && enq.job && enq.job.jobId) || '';
    if (jobId) {
      try {
        const st = stateFor(id);
        const cur = st.read();
        cur.items[us] = { ...(cur.items[us] || {}), status: 'pending', error: null, queuedAt: Date.now(), lastJobId: jobId };
        st.write(cur);
      } catch { /* best-effort */ }
      if (!deduped) wakeConsumer(partitionId);
    }
    return { ok: true, continued: true, deduped, jobId, sessionId: prev.sessionId, start };
  }

  function ensureInitTask(base, repos = []) {
    const store = scheduler.store;
    const resolved = path.resolve(String(base || '').trim());
    const tid = initTaskId(resolved);
    const input = {
      name: t('pipeline.init_task_name'),
      enabled: true, once: true, type: 'init',
      init: { base: resolved, repos: Array.isArray(repos) ? repos : [] },
      schedule: { mode: 'interval', interval: { every: 365, unit: 'day' } },
      uniqueKey: 'init:' + normBasePath(resolved),
      weight: SCHED_SCAN_TASK_WEIGHT,
      maxRunMilliSecond: 60 * 60 * 1000,
    };
    if (store.getTask(tid)) store.updateTask(tid, input);
    else store.ensureTask(tid, input);
    return store.getTask(tid) || { ...input, id: tid };
  }

  async function findActiveInitJob(taskId) {
    try {
      if (!scheduler.queue || typeof scheduler.queue.listJobs !== 'function') return null;
      const rows = await scheduler.queue.listJobs({ taskIds: [taskId], status: [0, 3, 4], limit: 20 });
      return (rows || [])[0] || null;
    } catch { return null; }
  }

  async function enqueueInit(baseInput, reposInput, urlsInput) {
    const raw = String(baseInput || '').trim();
    if (!raw) return { error: 'bad-base' };
    const resolved = path.resolve(raw);
    let isDirBase = false;
    try { isDirBase = fs.statSync(resolved).isDirectory(); } catch { isDirBase = false; }
    if (!isDirBase) return { error: 'bad-base' };
    const clean = sanitizeInitRepos(reposInput, urlsInput);
    if (clean.error) return { error: clean.error };
    const task = ensureInitTask(resolved, clean.repos);
    // 同一 base（同一 taskId / uniqueKey）已有排队、待审或运行中的初始化作业时直接复用，不再新建。
    const existing = await findActiveInitJob(task.id);
    if (existing) return { ok: true, deduped: true, jobId: existing.jobId, taskId: task.id };
    const partitionCount = await scheduler.queue.partitionCount();
    const partitionId = hashPartition(scheduler.queue.topic, `init:${normBasePath(resolved)}`, partitionCount);
    const enq = await scheduler.queue.enqueueTask({ ...task, partitionId }, { trigger: 'manual' });
    if (enq && enq.error === 'unique-conflict') {
      const active = await findActiveInitJob(task.id);
      wakeConsumer(partitionId);
      return { ok: true, deduped: true, jobId: active ? active.jobId : null, taskId: task.id };
    }
    if (enq && enq.error) return { error: enq.error };
    wakeConsumer(partitionId);
    return { ok: true, deduped: false, jobId: enq?.job?.jobId || null, taskId: task.id };
  }

  function ensureDocScanTask(base, mode, extra = {}) {
    const store = scheduler.store;
    const resolved = path.resolve(String(base || '').trim());
    const tid = docScanTaskId(resolved, mode);
    const nameKey = mode === 'apply' ? 'pipeline.docscan_apply_task_name'
      : mode === 'audit' ? 'pipeline.docscan_audit_task_name'
        : mode === 'audit-write' ? 'pipeline.docscan_audit_write_task_name'
          : 'pipeline.docscan_task_name';
    const input = {
      name: t(nameKey),
      enabled: true, once: true, type: 'docscan',
      docscan: { base: resolved, mode, ...extra },
      schedule: { mode: 'interval', interval: { every: 365, unit: 'day' } },
      uniqueKey: `docscan:${mode}:${normBasePath(resolved)}`,
      weight: SCHED_SCAN_TASK_WEIGHT,
      maxRunMilliSecond: 60 * 60 * 1000,
    };
    if (store.getTask(tid)) store.updateTask(tid, input);
    else store.ensureTask(tid, input);
    return store.getTask(tid) || { ...input, id: tid };
  }

  async function findActiveDocScanJob(taskId) {
    try {
      if (!scheduler.queue || typeof scheduler.queue.listJobs !== 'function') return null;
      const rows = await scheduler.queue.listJobs({ taskIds: [taskId], status: [0, 3, 4], limit: 20 });
      return (rows || [])[0] || null;
    } catch { return null; }
  }

  async function enqueueDocScan(baseInput, mode, extra = {}) {
    const raw = String(baseInput || '').trim();
    if (!raw) return { error: 'bad-base' };
    const resolved = path.resolve(raw);
    let isDirBase = false;
    try { isDirBase = fs.statSync(resolved).isDirectory(); } catch { isDirBase = false; }
    if (!isDirBase) return { error: 'bad-base' };
    // 同一 base/mode 已有排队、待审或运行中的扫描作业时直接复用展示，不再新增；上一个结束后才允许新建。
    const active = await findActiveDocScanJob(docScanTaskId(resolved, mode));
    if (active) return { ok: true, deduped: true, jobId: active.jobId, taskId: active.taskId || docScanTaskId(resolved, mode) };
    const task = ensureDocScanTask(resolved, mode, extra);
    const partitionCount = await scheduler.queue.partitionCount();
    const partitionId = hashPartition(scheduler.queue.topic, `docscan:${mode}:${normBasePath(resolved)}`, partitionCount);
    const enq = await scheduler.queue.enqueueTask({ ...task, partitionId }, { trigger: 'manual' });
    if (enq && enq.error === 'unique-conflict') {
      const existing = await findActiveDocScanJob(task.id);
      return { ok: true, deduped: true, jobId: existing ? existing.jobId : null, taskId: task.id };
    }
    if (enq && enq.error) return { error: enq.error };
    wakeConsumer(partitionId);
    return { ok: true, deduped: false, jobId: enq?.job?.jobId || null, taskId: task.id };
  }

  async function enqueueDocAnalyze(baseInput) {
    return enqueueDocScan(baseInput, 'detect', {});
  }

  async function enqueueDocAnalyzeApply(baseInput, repos, slots) {
    const list = sanitizeApplyRepos(repos);
    if (!list) return { error: 'bad-repos' };
    return enqueueDocScan(baseInput, 'apply', { repos: list, slots: sanitizeApplySlots(slots) });
  }

  function sanitizeAuditCodePath(base, codePath) {
    const raw = String(codePath || '').trim();
    if (raw) return path.resolve(raw);
    return path.join(path.resolve(String(base || '').trim()), 'code');
  }

  async function enqueueDocAudit(baseInput, codePath) {
    return enqueueDocScan(baseInput, 'audit', { codePath: sanitizeAuditCodePath(baseInput, codePath) });
  }

  async function enqueueDocAuditApply(baseInput, report, codePath) {
    const rep = report && typeof report === 'object' && !Array.isArray(report) ? report : {};
    return enqueueDocScan(baseInput, 'audit-write', { codePath: sanitizeAuditCodePath(baseInput, codePath), report: rep });
  }

  function ensureCodegenTask(id, c) {
    const store = scheduler.store;
    const tid = checkTaskId(id);
    const pipelineName = pipelineNameOf(id);
    const input = {
      name: codegenTaskName(pipelineName, c.us),
      enabled: true, once: true, type: 'codegen', groupName: 'pipeline',
      codegen: {
        id, pipelineName, us: c.us, docsDir: c.docsDir, codeDir: c.codeDir,
        workDir: c.workDir || '', branchUser: c.branchUser || '',
        base: c.base || 'master', autoMerge: c.autoMerge !== false, gateCheck: c.gateCheck !== false, agent: c.agent || '',
        provider: c.provider || 'auto', deliveryFrom: c.deliveryFrom || DEFAULT_US_CONFIG.deliveryFrom,
        subtaskDir: c.subtaskDir || '',
        verifyDir: c.verifyDir || '',
        ...(Number.isInteger(c.workflowStart) && c.workflowStart >= 0 ? { workflowStart: c.workflowStart } : {}),
      },
      schedule: { mode: 'interval', interval: { every: 365, unit: 'day' } },
      uniqueKey: c.uniqueKey,
      partitionId: Number.isInteger(c.partitionId) ? c.partitionId : undefined,
      maxRunMilliSecond: 60 * 60 * 1000,
    };
    if (store.getTask(tid)) store.updateTask(tid, input);
    else store.ensureTask(tid, input);
    return store.getTask(tid) || { ...input, id: tid };
  }

  async function recoverInterrupted({ maxAttempts = 5 } = {}) {
    const out = { retried: [], skipped: [] };
    const data = registry.read();
    for (const p of data.pipelines || []) {
      const cfg = registry.configStore(p.id).read();
      if (!(cfg.watch && cfg.autoDev)) continue;
      const st = stateFor(p.id);
      const s = st.read();
      let changed = false;
      const targets = [];
      for (const [us, it] of Object.entries(s.items || {})) {
        if (!it) continue;
        if (it.status === 'running') {
          let job = null;
          try { job = it.lastJobId && scheduler.queue.getJob ? await scheduler.queue.getJob(it.lastJobId) : null; } catch { job = null; }
          if (job && (job.status === 0 || job.status === 3 || job.status === 4)) continue;
          it.status = 'failed';
          it.error = 'interrupted';
          changed = true;
        }
        if (it.error === 'interrupted' && (it.status === 'failed' || it.status === 'pending')) {
          if (it.status === 'pending') {
            let job = null;
            try { job = it.lastJobId && scheduler.queue.getJob ? await scheduler.queue.getJob(it.lastJobId) : null; } catch { job = null; }
            if (job && (job.status === 0 || job.status === 3 || job.status === 4)) continue;
          }
          if ((Number(it.attempts) || 0) >= maxAttempts) {
            out.skipped.push({ id: p.id, us, reason: 'max-attempts' });
            continue;
          }
          it.status = 'pending';
          it.error = 'interrupted';
          changed = true;
          targets.push(us);
        }
      }
      if (changed) st.write(s);
      let enqueuedAny = false;
      for (const us of targets) {
        const r = await enqueueRun({ id: p.id, us, head: '' });
        if (r && (r.ok || r.deduped)) {
          const jid = r.jobId || r.job?.jobId || (typeof r.job === 'string' ? r.job : '');
          if (jid) { s.items[us].lastJobId = jid; enqueuedAny = true; }
          out.retried.push({ id: p.id, us, job: r.job || null, deduped: !!r.deduped });
        } else out.skipped.push({ id: p.id, us, reason: (r && r.error) || 'enqueue-failed' });
      }
      if (enqueuedAny) st.write(s);
    }
    return out;
  }

  async function enqueueRun({ id, us, head, baseline }) {
    const entry = registry.get(id) || {};
    const docsDir = String(entry.solutionDir || '').trim();
    const codeDir = String(entry.codeDir || '').trim();
    const cfg = registry.configStore(id).read();
    if (baseline) {
      if (docsDir && head) {
        writeOffset(docsDir, head);
        await commitOffset(docsDir, { message: `chore(monitor): baseline ${String(head).slice(0, 7)}` }).catch(() => {});
      }
      return { ok: true, baseline: true };
    }
    if (!us || !codeDir) return { error: 'bad-args' };
    const timerAtEarly = Number(parseTitleMarkers(us).timerAt) > 0 ? Number(parseTitleMarkers(us).timerAt) : 0;
    const delayedEarly = timerAtEarly > Date.now();
    // 该方案已有活跃队列作业 / 正在续接会话时直接去重，避免重复入队。
    let curState = null;
    try { curState = stateFor(id).read(); } catch { curState = null; }
    const curItem = curState && curState.items ? curState.items[us] : null;
    if (curItem && curItem.lastJobId) {
      let job = null;
      try { job = scheduler.queue && scheduler.queue.getJob ? await scheduler.queue.getJob(curItem.lastJobId) : null; } catch { job = null; }
      const st = job ? Number(job.status) : -1;
      if (st === 0 || st === 3 || st === 4) return { ok: true, deduped: true, job: curItem.lastJobId };
    }
    // 未完成方案若有上次 agent 会话：新建队列作业续接原会话，从上次失败步骤继续执行。
    if (!delayedEarly && docsDir) {
      const cont = await startContinue({ id, us });
      if (cont) return cont;
    }
    if (!docsDir) return { error: 'bad-args' };
    const sourceWorkflowDir = findCodegenWorkflow(workflowsDir)?.dir || '';
    const verifyDir = resolveVerify(id, entry);
    const verifyDocs = verifyDir ? listVerifyDocs(verifyDir) : [];
    const branchUser = await branchUserFor(docsDir, us);
    if (!branchUser) return { error: 'missing-user-name' };
    const workDir = worktreePathFor(id, branchUser);
    const workCodeDir = workDir || codeDir;
    ensureWorkflowExclude(codeDir);
    const sub = createSubtaskWorkflow({
      subtaskRoot: subtaskRootFor(codeDir), sourceWorkflowDir, repoId: id, us, docsDir, codeDir: workCodeDir, base: cfg.baseBranch || 'master',
      verifyDir, verifyDocs,
    });
    if (sub.error) return { error: sub.error, message: sub.message };
    // 分区按「代码仓 + 工号」：同用户多方案串行，不同用户（不同 feature/<工号> 分支）可并行。
    const normPath = (p) => path.resolve(String(p || '')).replace(/\\/g, '/').replace(/\/+$/, '').toLowerCase();
    const partitionCount = await scheduler.queue.partitionCount();
    const partitionKey = `repo:${normPath(codeDir)}#user:${branchUser}`;
    const partitionId = hashPartition(scheduler.queue.topic, partitionKey, partitionCount);
    const uniqueKey = `${normPath(docsDir)}#${String(us).trim()}`;
    const task = ensureCodegenTask(id, {
      us, docsDir, codeDir, workDir, branchUser,
      base: cfg.baseBranch, autoMerge: cfg.autoMerge, gateCheck: cfg.gateCheck, agent: cfg.agent,
      provider: cfg.gitProvider || 'auto', deliveryFrom: cfg.deliveryFrom || DEFAULT_US_CONFIG.deliveryFrom,
      uniqueKey, partitionId, subtaskDir: sub.dir, verifyDir,
    });
    // 方案标题里的【Timer：YYYYMMDDHHmm[ss]】作为延迟入队时间：到点前作业不被领取。
    const timerAt = timerAtEarly;
    const delayed = delayedEarly;
    const enq = await scheduler.queue.enqueueTask({ ...task, partitionId }, {
      trigger: 'pipeline',
      ...(delayed ? { scheduledAt: timerAt, notBefore: timerAt } : {}),
    });
    const deduped = !!(enq && enq.error === 'unique-conflict');
    if (enq && enq.error && !deduped) return { error: enq.error };
    if (!delayed) wakeConsumer(partitionId);
    // 入队成功（含 uniqueKey 去重命中已有排队作业）后把状态置为 pending，避免 15s 扫描反复重复入队。
    try {
      const st = stateFor(id);
      const s = st.read();
      const prev = s.items[us] || {};
      s.items[us] = {
        ...prev,
        status: 'pending',
        error: prev.error || null,
        queuedAt: prev.status === 'pending' && prev.queuedAt ? prev.queuedAt : Date.now(),
        lastJobId: (enq && enq.job && enq.job.jobId) || prev.lastJobId || null,
      };
      st.write(s);
    } catch { /* best-effort */ }
    // 任务标题里的 Timer 也会被任务定义解析出 timerAt；这里已由 pipeline 直接入队，清掉避免调度引擎重复入队。
    if (timerAt) {
      try { scheduler.store?.updateTask?.(checkTaskId(id), { timerAt: null }); } catch { /* ignore */ }
    }
    if (head && docsDir) {
      writeOffset(docsDir, head);
      await commitOffset(docsDir, { message: `chore(monitor): offset ${String(head).slice(0, 7)}` }).catch(() => {});
    }
    try { pruneSubtasks({ subtaskRoot: subtaskRootFor(codeDir) }); } catch (e) { logger?.warn?.('subtask prune failed', (e && e.message) || e); }
    return {
      ok: true, deduped, job: enq && enq.job ? enq.job.jobId : null, jobId: enq && enq.job ? enq.job.jobId : null, subtask: sub.workflowId,
      ...(delayed ? { delayed: true, timerAt } : {}),
    };
  }

  async function mount(req, res) {
    const url = new URL(req.url, 'http://localhost');
    const p = url.pathname;
    try {
      if (p === '/api/pipeline/defaults' && req.method === 'GET') {
        const root = String(url.searchParams.get('root') || '').trim();
        if (!root) return sendJson(res, 400, { error: 'bad-root' });
        const create = url.searchParams.get('create') === '1';
        const r = detectDocDefaults(root, { create });
        if (create && !r.error) r.agents = ensureDocsAgents(docsRepoRootOf(root));
        return sendJson(res, r.error ? 400 : 200, r);
      }
      if (p === '/api/pipeline/code-repo/fetch' && req.method === 'POST') {
        const body = await readBody(req);
        const base = String(body?.base || '').trim();
        if (!base) return sendJson(res, 400, { error: 'bad-base' });
        const r = await fetchCodeRepo(base, { url: body?.url, layout: body?.layout, logger });
        return sendJson(res, r.ok ? 200 : 400, r);
      }
      if (p === '/api/pipeline/init' && req.method === 'POST') {
        const body = await readBody(req);
        const r = await enqueueInit(body?.base, body?.repos, body?.urls);
        if (r.error) return sendJson(res, r.error === 'bad-base' || r.error === 'bad-url' || r.error === 'bad-branch' ? 400 : 500, r);
        return sendJson(res, 200, r);
      }
      if (p === '/api/pipeline/init/done' && req.method === 'GET') {
        const base = String(url.searchParams.get('base') || '').trim();
        if (!base) return sendJson(res, 400, { error: 'bad-base' });
        const done = fs.existsSync(path.join(path.resolve(base), 'void.done'));
        return sendJson(res, 200, { done });
      }
      if (p === '/api/pipeline/init/status' && req.method === 'GET') {
        const jobId = String(url.searchParams.get('jobId') || '').trim();
        const base = String(url.searchParams.get('base') || '').trim();
        if (!jobId && !base) return sendJson(res, 400, { error: 'bad-args' });
        let job = null;
        if (jobId) {
          if (!/^j_[A-Za-z0-9]+$/.test(jobId)) return sendJson(res, 400, { error: 'bad-args' });
          try { job = scheduler.queue.getJob ? await scheduler.queue.getJob(jobId) : null; } catch { job = null; }
        } else {
          const taskId = initTaskId(base);
          try {
            const rows = scheduler.queue.listJobs
              ? await scheduler.queue.listJobs({ taskIds: [taskId], limit: 20 })
              : [];
            job = (rows || []).slice().sort((a, b) => (Number(b.createTime) || 0) - (Number(a.createTime) || 0))[0] || null;
          } catch { job = null; }
        }
        if (!job) return sendJson(res, 404, { error: 'not-found' });
        let result = parseJobResult(job);
        if (!Array.isArray(result.phases) || !result.phases.length) {
          try {
            const pf = path.join(scheduler.store.runDirFor(job.taskId, job.jobId), 'init-progress.json');
            const p = JSON.parse(fs.readFileSync(pf, 'utf8'));
            if (p && typeof p === 'object' && Array.isArray(p.phases)) {
              result = { ...p, ...result, phases: result.phases?.length ? result.phases : p.phases };
            }
          } catch { /* no progress file */ }
        }
        return sendJson(res, 200, {
          jobId: job.jobId,
          taskId: job.taskId || null,
          status: Number(job.status),
          lastUpdateTime: Number(job.lastUpdateTime) || Number(job.createTime) || 0,
          result,
        });
      }
      if (p === '/api/pipeline/doc-analyze' && req.method === 'POST') {
        const body = await readBody(req);
        const r = await enqueueDocAnalyze(body?.base);
        if (r.error) return sendJson(res, r.error === 'bad-base' ? 400 : 500, r);
        return sendJson(res, 200, r);
      }
      if (p === '/api/pipeline/doc-analyze/apply' && req.method === 'POST') {
        const body = await readBody(req);
        const r = await enqueueDocAnalyzeApply(body?.base, body?.repos, body?.slots);
        if (r.error) return sendJson(res, r.error === 'bad-base' || r.error === 'bad-repos' ? 400 : 500, r);
        return sendJson(res, 200, r);
      }
      if (p === '/api/pipeline/doc-analyze/audit' && req.method === 'POST') {
        const body = await readBody(req);
        const r = await enqueueDocAudit(body?.base, body?.codePath);
        if (r.error) return sendJson(res, r.error === 'bad-base' ? 400 : 500, r);
        return sendJson(res, 200, r);
      }
      if (p === '/api/pipeline/doc-analyze/audit/apply' && req.method === 'POST') {
        const body = await readBody(req);
        const r = await enqueueDocAuditApply(body?.base, body?.report, body?.codePath);
        if (r.error) return sendJson(res, r.error === 'bad-base' ? 400 : 500, r);
        return sendJson(res, 200, r);
      }
      if (p === '/api/pipeline/doc-analyze/status' && req.method === 'GET') {
        const jobId = String(url.searchParams.get('jobId') || '').trim();
        const base = String(url.searchParams.get('base') || '').trim();
        if (!jobId && !base) return sendJson(res, 400, { error: 'bad-args' });
        let job = null;
        if (jobId) {
          if (!/^j_[A-Za-z0-9]+$/.test(jobId)) return sendJson(res, 400, { error: 'bad-args' });
          try { job = scheduler.queue.getJob ? await scheduler.queue.getJob(jobId) : null; } catch { job = null; }
        } else {
          const resolved = path.resolve(base);
          const modeRaw = String(url.searchParams.get('mode') || '').trim();
          const modes = ['detect', 'apply', 'audit', 'audit-write'];
          const ids = (modes.includes(modeRaw) ? [modeRaw] : modes).map((m) => docScanTaskId(resolved, m));
          try {
            const rows = scheduler.queue.listJobs ? await scheduler.queue.listJobs({ taskIds: ids, limit: 20 }) : [];
            job = (rows || []).slice().sort((a, b) => (Number(b.createTime) || 0) - (Number(a.createTime) || 0))[0] || null;
          } catch { job = null; }
        }
        if (!job) return sendJson(res, 404, { error: 'not-found' });
        let result = parseJobResult(job);
        if (!String(result.workflowPath || '').trim()) {
          try {
            const task = job.taskId && scheduler.store.getTask ? scheduler.store.getTask(job.taskId) : null;
            const mode = String(task?.docscan?.mode || 'detect');
            const wfName = mode === 'audit' ? 'code_pipeline_audit'
              : mode === 'audit-write' ? 'code_pipeline_audit_write'
                : mode === 'apply' ? '' : 'code_pipeline_scan';
            const runDir = scheduler.store.runDirFor ? scheduler.store.runDirFor(job.taskId, job.jobId) : '';
            const wfDir = wfName && runDir ? path.join(runDir, 'workflows', wfName) : '';
            if (wfDir && fs.existsSync(wfDir)) result = { ...result, workflowPath: wfDir };
          } catch { /* ignore */ }
        }
        if (!String(result.agentSessionId || result.ngaSessionId || result.sessionId || '').trim()) {
          const sid = sessionIdOfJob(job.taskId, job.jobId, job);
          if (sid) result = { ...result, agentSessionId: sid };
        }
        return sendJson(res, 200, {
          jobId: job.jobId,
          taskId: job.taskId || null,
          status: Number(job.status),
          lastUpdateTime: Number(job.lastUpdateTime) || Number(job.createTime) || 0,
          result,
        });
      }
      if (p === '/api/pipeline/config' && req.method === 'GET') return sendJson(res, 200, config.read());
      if (p === '/api/pipeline/config' && req.method === 'POST') {
        const body = await readBody(req);
        if (body && (body.name !== undefined || body.solutionDir !== undefined || body.codeDir !== undefined || body.verifyDir !== undefined)) {
          registry.update(activeId(), { name: body.name, solutionDir: body.solutionDir, codeDir: body.codeDir, verifyDir: body.verifyDir });
        }
        const before = config.read();
        let next = config.write({ ...before, ...body });
        if (body && Object.prototype.hasOwnProperty.call(body, 'detectStartDate')
          && String(body.detectStartDate ?? '').trim() === '' && next.watch && next.autoDev) {
          next = config.write({ ...next, detectStartDate: today() });
        }
        if (!before.autoDev && next.autoDev) {
          const entry = registry.get(activeId()) || {};
          if (entry.solutionDir) stateFor(activeId()).write(resetBaseline(entry.solutionDir, []));
        }
        return sendJson(res, 200, next);
      }
      if (p === '/api/pipeline/upload-plan' && req.method === 'POST') {
        let buf;
        try {
          buf = await readBufferBody(req);
        } catch (e) {
          return sendJson(res, e && e.code === 'too-large' ? 413 : 400, { error: String((e && e.message) || e || 'bad-body') });
        }
        const id = String(url.searchParams.get('id') || '').trim();
        const entry = id ? registry.get(id) : registry.active();
        if (!entry) return sendJson(res, 404, { error: 'not-found' });
        const solutionDir = String(entry.solutionDir || '').trim();
        const codeDir = String(entry.codeDir || '').trim();
        const verifyDir = String(entry.verifyDir || '').trim();
        if (!solutionDir) return sendJson(res, 400, { error: 'bad-solution-dir' });
        if (!codeDir) return sendJson(res, 400, { error: 'bad-code-dir' });
        try {
          const rawUs = String(url.searchParams.get('us') || '').trim();
          const filename = String(url.searchParams.get('filename') || '').trim();
          const r = await putPlanZip({ solutionDir, us: rawUs, zipBuffer: buf, filename });
          // 重新上传同一方案时清理旧状态与标记，让扫描重新触发该方案的代码生成。
          try {
            for (const name of ['void.done', 'void.doing', 'doc-gate-failed.json']) {
              fs.rmSync(path.join(r.dir, name), { force: true });
            }
            const st = stateFor(entry.id);
            const cur = st.read();
            if (cur.items && cur.items[r.us]) {
              delete cur.items[r.us];
              st.write(cur);
            }
          } catch { /* best-effort */ }
          // 上传成功后返回归档位置与识别到的方案目录（含特性目录时形如 F0002-xxx/US...）。
          return sendJson(res, 200, {
            ok: true, id: entry.id, solutionDir: r.solutionDir, codeDir, verifyDir,
            us: r.us, dir: r.dir, dts: String(url.searchParams.get('dts') || '').trim(),
          });
        } catch (e) {
          return sendJson(res, 400, { error: (e && e.code) || 'upload-failed', message: String((e && e.message) || e) });
        }
      }
      if (p === '/api/pipeline/upload-plan-url' && req.method === 'POST') {
        const body = await readBody(req, 8 * 1024 * 1024);
        const id = String(body?.id || '').trim() || activeId();
        const entry = registry.get(id) || registry.active();
        if (!entry) return sendJson(res, 404, { error: 'not-found' });
        const solutionDir = String(entry.solutionDir || '').trim();
        const codeDir = String(entry.codeDir || '').trim();
        const verifyDir = String(entry.verifyDir || '').trim();
        const mergeUrl = String(body?.url || body?.mergeUrl || '').trim();
        if (!mergeUrl) return sendJson(res, 400, { error: 'bad-merge-url' });
        if (!codeDir) return sendJson(res, 400, { error: 'bad-code-dir' });
        const dts = String(body?.dts || '').trim();
        let cls = null;
        try {
          cls = await classifyMergeRepo({ url: mergeUrl, solutionDir, codeDir });
        } catch (e) {
          return sendJson(res, 400, { error: (e && e.code) || 'bad-merge-url', message: String((e && e.message) || e) });
        }
        if (cls.kind === 'code') {
          try {
            const changes = await fetchMrChanges({ url: mergeUrl, metaOnly: true });
            const changedFiles = changes.files.map((f) => ({
              path: f.path, status: f.status, additions: f.additions, deletions: f.deletions,
            }));
            return sendJson(res, 200, {
              ok: true, id: entry.id, kind: 'code', codeDir, verifyDir,
              provider: changes.provider, mr: changes.number, changedFiles, dts,
            });
          } catch (e) {
            return sendJson(res, 400, { error: (e && e.code) || 'merge-fetch-failed', message: String((e && e.message) || e) });
          }
        }
        if (!solutionDir) return sendJson(res, 400, { error: 'bad-solution-dir' });
        let us = '';
        try { us = normalizeUsDirName(body?.us || ''); } catch { return sendJson(res, 400, { error: 'bad-us' }); }
        try {
          const fetched = await fetchMrDocs({ url: mergeUrl, us });
          const r = putPlanFiles({ solutionDir, us, files: fetched.files });
          return sendJson(res, 200, {
            ok: true, id: entry.id, kind: 'docs', solutionDir: r.solutionDir, codeDir, verifyDir,
            us: r.us, dir: r.dir, files: r.files, dts,
            provider: fetched.provider, mr: fetched.number,
          });
        } catch (e) {
          return sendJson(res, 400, { error: (e && e.code) || 'merge-fetch-failed', message: String((e && e.message) || e) });
        }
      }
      if (p === '/api/pipeline/commit-plan' && req.method === 'POST') {
        const body = await readBody(req);
        const id = String(body?.id || '').trim() || activeId();
        const entry = registry.get(id) || registry.active();
        if (!entry) return sendJson(res, 404, { error: 'not-found' });
        const docsDir = String(entry.solutionDir || '').trim();
        if (!docsDir) return sendJson(res, 400, { error: 'bad-solution-dir' });
        let branchUser = sanitizeBranchUser(body?.branchUser || body?.employeeId || '');
        if (!branchUser) branchUser = sanitizeBranchUser(String(operatorOf(req)?.employeeId || ''));
        if (!branchUser) {
          const gitName = await getGitUserName(docsDir).catch(() => '');
          branchUser = sanitizeBranchUser(resolveBranchUser(gitName, '') || gitName);
        }
        if (!branchUser) return sendJson(res, 400, { error: 'bad-branch-user' });
        let us = '';
        try { us = normalizeUsDirName(body?.us || ''); } catch { return sendJson(res, 400, { error: 'bad-us' }); }
        const cfg = registry.configStore(id).read();
        const base = String(body?.base || cfg.baseBranch || 'master').trim() || 'master';
        try {
          const r = await commitPlanBranch({
            solutionDir: docsDir, us, branchUser, base,
            provider: cfg.gitProvider || 'auto',
            logger,
          });
          return sendJson(res, r.ok ? 200 : 400, { ...r, id, us, solutionDir: docsDir, codeDir: String(entry.codeDir || '').trim() });
        } catch (e) {
          return sendJson(res, 400, { ok: false, error: (e && e.code) || 'commit-failed', message: String((e && e.message) || e) });
        }
      }
      if (p === '/api/pipeline/start-plan-task' && req.method === 'POST') {
        const body = await readBody(req);
        const id = String(body?.id || '').trim() || activeId();
        const entry = registry.get(id) || registry.active();
        if (!entry) return sendJson(res, 404, { error: 'not-found' });
        const docsDir = String(entry.solutionDir || '').trim();
        const codeDir = String(entry.codeDir || '').trim();
        const dts = String(body?.dts || '').trim().slice(0, 120);
        const mergeUrl = String(body?.mergeUrl || '').trim();
        let mode = 'plan';
        let mr = null;
        if (body?.kind === 'code') {
          if (!mergeUrl) return sendJson(res, 400, { error: 'bad-merge-url' });
          try {
            mr = await classifyMergeRepo({ url: mergeUrl, solutionDir: docsDir, codeDir });
          } catch (e) {
            return sendJson(res, 400, { error: (e && e.code) || 'bad-merge-url', message: String((e && e.message) || e) });
          }
          mode = 'code';
        } else if (mergeUrl) {
          try {
            const cls = await classifyMergeRepo({ url: mergeUrl, solutionDir: docsDir, codeDir });
            if (cls.kind === 'code') { mode = 'code'; mr = cls; }
          } catch { /* 非法链接交给 plan 模式按原逻辑报错 */ }
        }
        let us = '';
        if (mode === 'code') {
          us = String(body?.us || '').trim();
          if (!us) us = `MR-${mr.provider}-${mr.number || ''}`.replace(/^-+|-+$/g, '');
          if (!codeDir) return sendJson(res, 400, { error: 'bad-code-dir' });
        } else {
          try { us = normalizeUsDirName(body?.us || ''); } catch { return sendJson(res, 400, { error: 'bad-us' }); }
          if (!docsDir || !codeDir) return sendJson(res, 400, { error: 'bad-pipeline-dirs' });
          const usDir = path.join(docsDir, us);
          let usStat = null;
          try { usStat = fs.statSync(usDir); } catch { usStat = null; }
          if (!usStat || !usStat.isDirectory()) return sendJson(res, 400, { error: 'us-dir-missing' });
        }
        const sourceWorkflowDir = findCodegenWorkflow(workflowsDir)?.dir || '';
        if (!sourceWorkflowDir) return sendJson(res, 500, { error: 'no-workflow' });
        const cfg = registry.configStore(id).read();
        const base = String(cfg.baseBranch || 'master').trim() || 'master';
        const verifyDir = resolveVerify(id, entry);
        const verifyDocs = verifyDir ? listVerifyDocs(verifyDir) : [];
        ensureWorkflowExclude(codeDir);
        let mrChanges = null;
        if (mode === 'code') {
          try {
            mrChanges = await fetchMrChanges({ url: mergeUrl });
          } catch (e) {
            return sendJson(res, 400, { error: (e && e.code) || 'merge-fetch-failed', message: String((e && e.message) || e) });
          }
        }
        const prompt = mode === 'code'
          ? mrSubtaskPrompt({
            mergeUrl, provider: mr.provider, mrNumber: mr.number, us,
            diffRel: 'mr-diff', codeDir, base, verifyDir, verifyDocs, dts,
          })
          : '';
        const sub = createSubtaskWorkflow({
          subtaskRoot: subtaskRootFor(codeDir), sourceWorkflowDir, repoId: id, us, docsDir, codeDir, base, verifyDir, verifyDocs, dts,
          prompt,
        });
        if (sub.error) return sendJson(res, 500, { error: sub.error, message: sub.message || '' });
        if (mode === 'code') {
          try {
            writeMrDiffFiles({ workflowDir: sub.dir, files: mrChanges.files });
          } catch (e) {
            try { fs.rmSync(sub.dir, { recursive: true, force: true }); } catch { /* ignore */ }
            return sendJson(res, 400, { error: (e && e.code) || 'write-diff-failed', message: String((e && e.message) || e) });
          }
        }
        let branchUser = sanitizeBranchUser(body?.branchUser || body?.employeeId || '');
        if (!branchUser && mode !== 'code') {
          try {
            const author = await docAuthorOf(docsDir, us);
            branchUser = String(resolveBranchUser(author.name, author.email) || author.name || '').trim();
          } catch { branchUser = ''; }
        }
        if (!branchUser) branchUser = sanitizeBranchUser(await getGitUserName(docsDir).catch(() => ''));
        const scheduleAt = parseScheduleAt(body?.scheduledAt ?? body?.timerAt);
        const scheduled = !!(scheduleAt && scheduleAt > Date.now());
        const env = {
          DEVFLOW_PIPELINE_US: us,
          DEVFLOW_PIPELINE_DOCS_DIR: docsDir,
          DEVFLOW_PIPELINE_CODE_DIR: codeDir,
          DEVFLOW_PIPELINE_BASE: base,
          DEVFLOW_PIPELINE_AUTO_MERGE: cfg.autoMerge === false ? '0' : '1',
          DEVFLOW_PIPELINE_BRANCH_USER: branchUser,
          DEVFLOW_GIT_PROVIDER: cfg.gitProvider || 'auto',
          DEVFLOW_VERIFY_SHOTS_DIR: verifyShotsDir(codeDir, us),
          ...(dts ? { DEVFLOW_DTS: dts } : {}),
        };
        const seg = us.split('/').pop() || us;
        const taskName = mode === 'code'
          ? t('pipeline.mr_diff_task_name', { mr: `${mr.provider}-${mr.number || ''}` })
          : t('pipeline.plan_task_name', { us: seg, dts: dts || '-' });
        const uniqueKey = mode === 'code'
          ? `mrdiff:${id}:${mr.provider}-${mr.number || ''}`
          : `planflow:${id}:${us}`;
        const taskInput = {
          name: taskName,
          type: 'ai',
          once: true,
          enabled: true,
          cwd: codeDir,
          workflowDir: sub.dir,
          uniqueKey,
          ...(scheduled ? { timerAt: scheduleAt } : {}),
          ai: {
            source: 'prompt',
            prompt: '',
            workflowDir: sub.dir,
            workflowProjectCwd: codeDir,
            env,
          },
          schedule: { mode: 'interval', interval: { every: 365, unit: 'day' } },
        };
        const created = await createTaskFromInput({
          store: scheduler.store, engine: scheduler.engine, queue: scheduler.queue, input: taskInput, meta: {},
        });
        if (created.error) return sendJson(res, 400, { error: created.error });
        const kindField = mode === 'code' ? { kind: 'code' } : {};
        if (scheduled) {
          return sendJson(res, 200, {
            ok: true, ...kindField, id, us, dts, solutionDir: docsDir, codeDir, verifyDir, workflowDir: sub.dir,
            taskId: created.task.id,
            jobId: '',
            job: null,
            scheduled: true,
            timerAt: scheduleAt,
          });
        }
        let run = null;
        try { run = await scheduler.engine.manualRun(created.task.id); } catch (e) { run = { error: String((e && e.message) || e) }; }
        if (run && run.error) return sendJson(res, 409, { error: run.error, taskId: created.task.id });
        return sendJson(res, 200, {
          ok: true, ...kindField, id, us, dts, solutionDir: docsDir, codeDir, verifyDir, workflowDir: sub.dir,
          taskId: created.task.id,
          jobId: run?.job?.jobId || '',
          job: run?.job || null,
        });
      }
      if (p === '/api/pipeline/run' && req.method === 'POST') {
        const body = await readBody(req);
        const id = String(body?.id || activeId());
        const r = await enqueueRun({ id, us: String(body?.us || ''), head: String(body?.head || ''), baseline: body?.baseline === true });
        return sendJson(res, r.error ? 400 : 200, r);
      }
      if (p === '/api/pipeline/scan' && req.method === 'POST') {
        const body = await readBody(req);
        const rawId = String(body?.id || '').trim();
        const id = rawId && registry.get(rawId) ? rawId : activeId();
        const entry = registry.get(id) || {};
        const cfg = registry.configStore(id).read();
        const solutionDir = String(entry.solutionDir || '').trim();
        if (!solutionDir) return sendJson(res, 400, { error: 'bad-solution-dir' });
        const startRaw = String(cfg.detectStartDate || '').trim() || today();
        const st = stateFor(id);
        const s = st.read();
        const targets = selectScanTargets({ solutionDir, startDate: startRaw, stateItems: s.items || {}, markSkipped: true });
        const enqueued = [];
        for (const us of targets) {
          const r = await enqueueRun({ id, us, head: s.lastScanHead || '' });
          if (r && (r.ok || r.deduped)) {
            enqueued.push({ us, jobId: r.jobId || (typeof r.job === 'string' ? r.job : '') || (r.job && r.job.jobId) || '', deduped: !!r.deduped });
          } else {
            enqueued.push({ us, error: (r && r.error) || 'enqueue-failed' });
          }
        }
        try {
          const cur = st.read();
          cur.lastScanAt = Date.now();
          st.write(cur);
        } catch { /* ignore */ }
        return sendJson(res, 200, { ok: true, id, solutionDir, targets, enqueued });
      }
      if (p === '/api/pipeline/state' && req.method === 'GET') {
        const qid = String(url.searchParams.get('id') || '').trim();
        if (qid && !registry.get(qid)) return sendJson(res, 404, { error: 'not-found' });
        const store = stateFor(qid || activeId());
        const s = store.read();
        // 仅把「对应作业已不在活跃状态」的 running 项标记 interrupted；
        // 作业仍在排队/运行/待审时不能被状态轮询误判为中断
        const sid = qid || activeId();
        for (const [us, it] of Object.entries(s.items || {})) {
          if (!it || it.status !== 'running') continue;
          let job = null;
          try { job = it.lastJobId && scheduler.queue?.getJob ? await scheduler.queue.getJob(it.lastJobId) : null; } catch { job = null; }
          const st = job ? Number(job.status) : -1;
          if (st === 0 || st === 3 || st === 4) continue;
          it.status = 'failed';
          it.error = 'interrupted';
        }
        store.write(s);
        return sendJson(res, 200, { solutionDir: s.solutionDir, items: s.items, baseline: s.baseline, revs: s.revs, lastScanAt: s.lastScanAt || 0 });
      }
      if (p === '/api/pipeline/solution-latest' && req.method === 'GET') {
        const dir = String(url.searchParams.get('dir') || '').trim();
        const r = await getSolutionLatest(dir);
        return sendJson(res, r.ok ? 200 : 400, r);
      }
      if (p === '/api/pipeline/self-verify/run' && req.method === 'POST') {
        const body = await readBody(req);
        const verifyDir = String(body?.verifyDir || '').trim();
        const codeDir = String(body?.codeDir || '').trim();
        let setup;
        try {
          setup = await applySelfVerifySetup({ verifyDir, codeDir });
        } catch (e) {
          return sendJson(res, 500, { ok: false, error: String((e && e.message) || e) });
        }
        if (!setup.ok) {
          const status = String(setup.error || '').startsWith('bad-') ? 400 : 500;
          return sendJson(res, status, { ok: false, error: setup.error || 'setup-failed', setup });
        }
        const docs = listVerifyDocs(verifyDir);
        if (!docs.length) return sendJson(res, 400, { ok: false, error: 'no-verify-docs', setup });
        const wf = prepareSelfVerifyWorkflow({
          destRoot: taskTempWorkflowRoot(codeDir, `self-verify-${Date.now()}`),
          verifyDir, codeDir, docs, setup,
        });
        if (!wf) return sendJson(res, 500, { ok: false, error: 'no-workflow', setup });
        const taskInput = {
          name: t('pipeline.self_verify_task_name'),
          type: 'ai',
          ai: { source: 'prompt', prompt: '', workflowDir: wf.dir, workflowProjectCwd: codeDir },
          enabled: false,
          once: true,
          cwd: codeDir,
          schedule: { mode: 'interval', interval: { every: 1, unit: 'day' } },
        };
        let created = await createTaskFromInput({
          store: scheduler.store, engine: scheduler.engine, queue: scheduler.queue, input: taskInput, meta: {},
        });
        if (created.error === 'dir-taken') {
          created = await createTaskFromInput({
            store: scheduler.store, engine: scheduler.engine, queue: scheduler.queue,
            input: { ...taskInput, cwd: null }, meta: {},
          });
        }
        if (created.error) return sendJson(res, 500, { ok: false, error: created.error, setup });
        const taskId = created.task.id;
        let run = null;
        try { run = await scheduler.engine.manualRun(taskId); } catch (e) { run = { error: String((e && e.message) || e) }; }
        return sendJson(res, 200, {
          ok: true,
          setup,
          docs,
          taskId,
          jobId: run?.job?.jobId || '',
          ...(run?.error ? { runError: run.error } : {}),
        });
      }
      if (p === '/api/pipeline/merge-monitor/scan' && req.method === 'POST') {
        const body = await readBody(req);
        try {
          const r = await scanMergeMonitors({
            id: String(body?.id || '').trim(),
            registry, stateFor, scheduler, createTaskFromInput,
            logger, force: body?.force === true,
          });
          return sendJson(res, r.ok ? 200 : 400, r);
        } catch (e) {
          logger?.warn?.('merge monitor scan failed', (e && e.message) || e);
          return sendJson(res, 500, { ok: false, error: String((e && e.message) || e) });
        }
      }
      if (p === '/api/pipeline/watch' && req.method === 'GET') {
        const cfg = config.read();
        const s = stateFor(activeId()).read();
        const pending = Object.values(s.items || {}).filter((x) => x.status === 'pending').length;
        return sendJson(res, 200, { running: !!(cfg.watch && cfg.autoDev), pending, lastScanAt: s.lastScanAt || 0, solutionDir: s.solutionDir || '', error: null });
      }
      if (p === '/api/pipeline/watch' && req.method === 'POST') {
        const body = await readBody(req);
        const cfg = config.read();
        const on = body?.enabled !== false;
        const patch = { ...cfg, watch: on, ...(on ? { autoDev: true, autoMerge: true } : {}) };
        if (on && !cfg.detectStartDate) patch.detectStartDate = today();
        const next = config.write(patch);
        const saved = config.read();
        return sendJson(res, 200, { running: !!(next.watch && next.autoDev), config: saved, ...saved });
      }
      if (p === '/api/pipeline/retry' && req.method === 'POST') {
        const body = await readBody(req);
        const us = String(body?.us || '');
        const store = stateFor(activeId());
        const s = store.read();
        if (!s.items[us]) return sendJson(res, 404, { error: 'not-found' });
        const prev = s.items[us];
        const resumed = prev.error === 'interrupted' || prev.status === 'running';
        s.items[us].status = 'pending';
        s.items[us].error = resumed ? 'interrupted' : null;
        store.write(s);
        const r = await enqueueRun({ id: activeId(), us, head: s.lastScanHead || '' });
        return sendJson(res, r.error ? 400 : 200, r);
      }
      if (p === '/api/pipeline/logs' && req.method === 'GET') {
        const jobId = String(url.searchParams.get('jobId') || '');
        const file = String(url.searchParams.get('file') || '');
        if (!/^j_[A-Za-z0-9]+$/.test(jobId) || !LOG_FILES.has(file)) return sendJson(res, 400, { error: 'bad-args' });
        const store = scheduler.store;
        const src = store.logPath(store.logFileFor(checkTaskId(activeId()), jobId));
        if (!fs.existsSync(src)) return sendJson(res, 404, { error: 'not-found' });
        res.writeHead(200, { 'Content-Type': 'text/plain; charset=utf-8', 'Cache-Control': 'no-store' });
        return res.end(fs.readFileSync(src, 'utf8'));
      }
      if (p === '/api/pipeline/pipelines' && req.method === 'GET') {
        const data = registry.read();
        const pipelines = data.pipelines.map((x) => ({ ...x, config: registry.configStore(x.id).read() }));
        return sendJson(res, 200, { activeId: data.activeId, pipelines });
      }
      if (p === '/api/pipeline/pipelines' && req.method === 'POST') {
        const body = await readBody(req);
        if (body?.solutionDir !== undefined && registry.findByDir(body.solutionDir, null)) return sendJson(res, 409, { error: 'duplicate-dir' });
        const entry = registry.add({ name: body?.name, solutionDir: body?.solutionDir, codeDir: body?.codeDir, verifyDir: body?.verifyDir });
        return sendJson(res, 200, { ok: true, pipeline: entry, ...registry.read() });
      }
      if (p === '/api/pipeline/pipelines/update' && req.method === 'POST') {
        const body = await readBody(req);
        const id = String(body?.id || '');
        if (body?.solutionDir !== undefined && registry.findByDir(body.solutionDir, id)) return sendJson(res, 409, { error: 'duplicate-dir' });
        const entry = registry.update(id, {
          name: body?.name, nameCustom: body?.nameCustom, solutionDir: body?.solutionDir, codeDir: body?.codeDir, verifyDir: body?.verifyDir,
        });
        if (!entry) return sendJson(res, 404, { error: 'not-found' });
        return sendJson(res, 200, { ok: true, pipeline: entry, ...registry.read() });
      }
      if (p === '/api/pipeline/pipelines/remove' && req.method === 'POST') {
        const body = await readBody(req);
        const r = registry.remove(String(body?.id || ''));
        if (!r.ok) return sendJson(res, r.error === 'last-one' ? 400 : 404, r);
        return sendJson(res, 200, { ok: true, ...registry.read() });
      }
      if (p === '/api/pipeline/active' && req.method === 'POST') {
        const body = await readBody(req);
        const id = registry.setActive(String(body?.id || ''));
        if (!id) return sendJson(res, 404, { error: 'not-found' });
        if (body?.enabled === true) registry.configStore(id).write({ ...registry.configStore(id).read(), autoDev: true, autoMerge: true, watch: true });
        return sendJson(res, 200, { activeId: id, ...registry.read() });
      }
      return sendJson(res, 404, { error: 'not-found' });
    } catch (e) {
      logger?.error?.('workflow-pipeline http', e);
      return sendJson(res, 500, { error: 'internal', message: String((e && e.message) || e) });
    }
  }

  mount.enqueueRun = enqueueRun;
  mount.ensureCodegenTask = ensureCodegenTask;
  mount.recoverInterrupted = recoverInterrupted;
  return mount;
}
