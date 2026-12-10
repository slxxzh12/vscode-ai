import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { buildSpawnSpec } from '../scheduler/runner.js';
import { hashPartition } from '../scheduler/queue/partition.js';
import { traceIdFromTitle } from '../scheduler/trace-id.js';
import { clampMaxRun } from '../scheduler/limits.js';
import { SchedulerJobStatus as S } from '@devflow/shared/scheduler';
import { t } from '../i18n.js';
import { createUsConfigStore } from './us-config.js';
import { listUsDirs } from './us-detect.js';
import { readEffectiveTemplate } from './us-prompt.js';
import { DEFAULT_REQUIRED_SKILLS, validatePregate as defaultValidatePregate } from './doc-gate.js';
import {
  createUsStateStore, resetBaseline, selectPending, markInterrupted,
} from './us-state.js';
import { runOneUs } from './us-runner.js';
import { mergeUsBranch } from './us-merge.js';
import * as defaultGit from './us-git.js';
import { docRevOf as defaultDocRevOf, docAuthorOf as defaultDocAuthorOf } from './us-doc-git.js';
import {
  docHeadOf as defaultDocHeadOf, readMonitorState as defaultReadMonitor,
  writeMonitorState as defaultWriteMonitor, changedUsSince as defaultChangedUsSince,
  readOffset as defaultReadOffset, writeOffset as defaultWriteOffset, commitOffset as defaultCommitOffset,
  commitGateReport as defaultCommitGateReport,
} from './us-monitor-state.js';

// 代码生成改为「在定时任务列表里新增一条 AI 任务并运行」：
// - auto_docs_update 仍负责定时 git pull 与新增 US 探测；
// - 每个 US 对应一条固定 id 的 AI 任务（幂等复用），执行完保留一段时间供查看；
// - 这里同步等待该 AI 作业结束，再回到原有 test/build/commit/push/merge 流程。
const AI_TASK_SCHEDULE = { mode: 'interval', interval: { every: 365, unit: 'day' } };
const AI_TASK_KEEP_MS = 7 * 24 * 60 * 60 * 1000;
const AI_TASK_POLL_MS = 1500;

function stripNumPrefix(name) {
  return String(name || '').replace(/^\d+[_-]?/, '');
}

// 读取工作流里「交付步骤之前」的 AI 步骤（按数字前缀顺序），用于逐步驱动、且每步单独一次 AI 调用，
// 从而避免模型在同一次输出里漏步骤。交付步骤（提交/Push/合并等）交给 shell 兜底。
function loadWorkflowAiSteps(seedDir, workflowLabel, deliveryFrom) {
  if (!seedDir || !workflowLabel) return [];
  let dirs = [];
  try {
    dirs = fs.readdirSync(seedDir, { withFileTypes: true }).filter((e) => e.isDirectory()).map((e) => e.name);
  } catch { return []; }
  const folder = dirs.find((n) => stripNumPrefix(n) === workflowLabel);
  if (!folder) return [];
  const wfDir = path.join(seedDir, folder);
  let names = [];
  try { names = fs.readdirSync(wfDir).filter((n) => /\.md$/i.test(n)); } catch { return []; }
  names.sort((a, b) => (parseInt(a, 10) || 0) - (parseInt(b, 10) || 0) || a.localeCompare(b));
  const steps = [];
  for (const n of names) {
    const label = stripNumPrefix(n.replace(/\.md$/i, ''));
    if (deliveryFrom && label === deliveryFrom) break;
    let content = '';
    try { content = fs.readFileSync(path.join(wfDir, n), 'utf8'); } catch { continue; }
    steps.push({ label, content });
  }
  return steps;
}

function sleep(ms) {
  return new Promise((resolve) => { const timer = setTimeout(resolve, ms); timer.unref?.(); });
}

function isDir(p) {
  try { return fs.statSync(p).isDirectory(); } catch { return false; }
}

function samePath(a, b) {
  const norm = (p) => path.resolve(String(p || '')).replace(/\\/g, '/').toLowerCase();
  return norm(a) === norm(b);
}

function aiTaskBaseId(us) {
  return 'pipeline_' + crypto.createHash('sha1').update(String(us)).digest('hex').slice(0, 12);
}

// 方案目录绝对地址作为 uniqueKey：同一方案无论以相对/绝对/不同分隔符引用，都归一到同一键，避免重复入队。
function normalizePlanKey(dir) {
  const s = String(dir || '').trim();
  if (!s) return '';
  try { return path.resolve(s).replace(/\\/g, '/'); } catch { return s.replace(/\\/g, '/'); }
}

// 方案执行结束后在方案目录写 void.done（Properties 格式），记录进展：状态、提交、最后完成时间、merge 地址等。
function writeDoneMarker(solutionDir, us, item) {
  const iso = (ms) => (Number(ms) > 0 ? new Date(Number(ms)).toISOString() : '');
  const done = item?.finishedAt ? iso(item.finishedAt) : iso(item?.lastRunAt);
  const lines = [
    '# void.done - plan progress marker (Properties format, auto-generated, do not edit)',
    `us=${us}`,
    `status=${item?.status || ''}`,
    `commit=${item?.commit || ''}`,
    `branch=${item?.branch || ''}`,
    `mergeStatus=${item?.mergeStatus || ''}`,
    `prUrl=${item?.prUrl || ''}`,
    `lastFinishedAt=${done}`,
    `lastRunAt=${iso(item?.lastRunAt)}`,
    `attempts=${item?.attempts ?? ''}`,
    `error=${item?.error || ''}`,
    `docAuthor=${item?.docAuthor || ''}`,
    `updatedAt=${new Date().toISOString()}`,
  ];
  try {
    const dir = path.join(solutionDir, us);
    fs.mkdirSync(dir, { recursive: true });
    fs.writeFileSync(path.join(dir, 'void.done'), lines.join('\n') + '\n', 'utf8');
  } catch { /* best-effort */ }
}

// 门禁失败报告：记录原因与 skill 应用情况，便于监控与人工定位。
function buildGateFailureReport(us, gate, ts) {
  const marker = gate?.marker || {};
  const details = gate?.details || {};
  const required = Array.isArray(details.requiredSkills) && details.requiredSkills.length
    ? details.requiredSkills
    : (Array.isArray(marker.requiredSkills) && marker.requiredSkills.length
      ? marker.requiredSkills
      : [...DEFAULT_REQUIRED_SKILLS]);
  return {
    us,
    status: 'failed',
    reason: String(gate?.reason || 'gate_failed'),
    checkedAt: new Date(Number(ts) || Date.now()).toISOString(),
    requiredSkills: required,
    appliedSkills: Array.isArray(marker.appliedSkills) ? marker.appliedSkills : [],
    planHashExpected: details.planHashExpected ?? marker.planHash ?? null,
    planHashComputed: details.planHashComputed ?? null,
    message: 'required skill not applied; plan not executed',
  };
}

// 写失败报告；内容（除 checkedAt）不变时不重写，避免重复提交。
function writeGateFailureReport(usDir, report) {
  const file = path.join(usDir, 'doc-gate-failed.json');
  try {
    if (fs.existsSync(file)) {
      const prev = JSON.parse(fs.readFileSync(file, 'utf8'));
      const same = prev && prev.reason === report.reason
        && prev.planHashExpected === report.planHashExpected
        && prev.planHashComputed === report.planHashComputed
        && JSON.stringify(prev.appliedSkills || []) === JSON.stringify(report.appliedSkills || []);
      if (same) return { written: false, path: file };
    }
  } catch { /* 读取失败按需重写 */ }
  fs.mkdirSync(usDir, { recursive: true });
  fs.writeFileSync(file, JSON.stringify(report, null, 2) + '\n', 'utf8');
  return { written: true, path: file };
}

// 选一个不会和 auto_docs_update 落在同一分区的任务 id，避免同分区循环被阻塞导致相互等待。
async function resolveAiTaskId(scheduler, us) {
  const store = scheduler.store;
  const queue = scheduler.queue;
  const count = await queue.partitionCount();
  const topic = queue.topic;
  const avoid = hashPartition(topic, 'auto_docs_update', count);
  const ids = Array.from({ length: count }, (_, i) => {
    const base = aiTaskBaseId(us);
    return i === 0 ? base : `${base}_${i}`;
  });
  const reusable = ids.find((id) => store.getTask(id) && hashPartition(topic, id, count) !== avoid);
  if (reusable) return reusable;
  return ids.find((id) => !store.getTask(id) && hashPartition(topic, id, count) !== avoid) || ids[0];
}

function copyTaskLog(scheduler, taskId, jobId, logPath) {
  try {
    const src = scheduler.store.logPath(scheduler.store.logFileFor(taskId, jobId));
    if (src && fs.existsSync(src) && logPath) fs.copyFileSync(src, logPath);
  } catch { /* best-effort */ }
}

export async function runAiViaTask({ scheduler, machineId, us, planDir = '', cwd, prompt, timeoutMs, logPath, resumeSessionId, agent = '' }) {
  if (!scheduler?.store || !scheduler?.queue) return { ok: false, error: 'missing-scheduler' };
  const id = await resolveAiTaskId(scheduler, us);
  const label = String(us).split(/[\\/]/).pop() || String(us);
  const name = t('sched.pipeline.codegen_name', { us: label });
  const traceId = traceIdFromTitle(name);
  let sid = resumeSessionId ? String(resumeSessionId) : '';
  // 没有 traceId 时回退按 US 任务 id 取上次已结束作业的会话；有 traceId 由入队层按 traceId 续接。
  if (!sid && !traceId) {
    try {
      const rows = await scheduler.queue.listJobs({ taskIds: [id], status: [S.SUCCESS, S.FAILED], limit: 20 });
      for (const row of rows) {
        let r = {};
        try { r = JSON.parse(row.result || '{}'); } catch { r = {}; }
        const found = String(r.sessionId || r.ngaSessionId || '');
        if (found) { sid = found; break; }
      }
    } catch { /* 取不到历史会话按新会话执行 */ }
  }
  const input = {
    name,
    enabled: true,
    once: true,
    deleteAfter: Date.now() + AI_TASK_KEEP_MS,
    type: 'ai',
    // 只把代码仓作为「运行目录」，cwd 保持空：避免把 void_manifest.json 写进代码仓、也避免同目录任务冲突。
    runCwd: cwd,
    ai: { source: 'prompt', prompt, ...(agent ? { agent } : {}), ...(sid ? { sessionId: sid } : {}) },
    schedule: AI_TASK_SCHEDULE,
    onlyLocal: true,
    maxRunMilliSecond: clampMaxRun(timeoutMs),
    traceId: traceId || undefined,
    // 去重：以「方案目录绝对地址」作为唯一键。同一方案已入队/执行中时，队列不会再添加重复作业。
    uniqueKey: normalizePlanKey(planDir) || String(us),
  };
  const saved = scheduler.store.getTask(id)
    ? scheduler.store.updateTask(id, input)
    : scheduler.store.ensureTask(id, input);
  if (!saved || saved.error) return { ok: false, error: `ai-task-${saved?.error || 'failed'}` };
  // 已有排队/运行中的同名作业时复用，避免重复入队。
  let jobId = '';
  try {
    if (typeof scheduler.queue.listJobs === 'function') {
      const active = await scheduler.queue.listJobs({ taskIds: [saved.task.id], status: [0, 3, 4], limit: 1 });
      if (Array.isArray(active) && active.length) jobId = active[0].jobId;
    }
  } catch { jobId = ''; }
  if (!jobId) {
    // Timer：未来时间用 notBefore 延迟入队；成功入队后清掉任务上的 timerAt，
    // 避免调度引擎再按 timerAt 排一次（重复执行）。
    const timerAt = Number(saved.task.timerAt) > 0 ? Number(saved.task.timerAt) : 0;
    const notBefore = timerAt > Date.now() ? timerAt : null;
    const enq = await scheduler.queue.enqueueTask(saved.task, {
      trigger: 'pipeline',
      createMachineId: machineId || null,
      ...(notBefore ? { notBefore } : {}),
    });
    if (enq && enq.error === 'unique-conflict') {
      // 同 uniqueKey（方案目录绝对地址）的作业已在队列/执行中：复用它，不重复添加。
      try {
        const active = await scheduler.queue.listJobs({ taskIds: [saved.task.id], status: [0, 3, 4], limit: 1 });
        if (Array.isArray(active) && active.length) jobId = active[0].jobId;
      } catch { /* ignore */ }
    } else if (!enq || enq.error || !enq.job) {
      return { ok: false, error: `ai-enqueue-${enq?.error || 'failed'}` };
    } else {
      jobId = enq.job.jobId;
      if (timerAt) { try { scheduler.store.updateTask(saved.task.id, { timerAt: null }); } catch { /* ignore */ } }
    }
  }
  if (!jobId) return { ok: false, error: 'ai-enqueue-no-job' };
  const deadline = Date.now() + Math.max(1000, Number(timeoutMs) || 0);
  while (Date.now() < deadline) {
    await sleep(AI_TASK_POLL_MS);
    const job = await scheduler.queue.getJob(jobId).catch(() => null);
    if (!job) continue;
    if (job.status === S.SUCCESS) {
      copyTaskLog(scheduler, saved.task.id, jobId, logPath);
      let sessionId = '';
      try {
        const r = typeof job.result === 'string' ? JSON.parse(job.result || '{}') : (job.result || {});
        sessionId = String(r.sessionId || r.ngaSessionId || '');
      } catch { /* ignore */ }
      return { ok: true, jobId, taskId: saved.task.id, sessionId };
    }
    if (job.status === S.FAILED) { copyTaskLog(scheduler, saved.task.id, jobId, logPath); return { ok: false, jobId, taskId: saved.task.id, error: 'ai-failed' }; }
  }
  copyTaskLog(scheduler, saved.task.id, jobId, logPath);
  return { ok: false, jobId, taskId: saved.task.id, error: 'timeout' };
}

function makeRunAi(ctx) {
  return async ({ us, solutionDir, cwd, prompt, logPath, timeoutMs, sessionId = '' }) => {
    const budget = Math.min(timeoutMs, ctx.remaining ? ctx.remaining() : timeoutMs);
    if (ctx.scheduler?.store && ctx.scheduler?.queue) {
      return runAiViaTask({
        scheduler: ctx.scheduler, machineId: ctx.machineId,
        us, planDir: solutionDir ? path.resolve(solutionDir, us) : '',
        cwd, prompt, timeoutMs: budget, logPath,
        resumeSessionId: sessionId || (ctx.findSessionByUs ? ctx.findSessionByUs(us, cwd) : ''),
        agent: ctx.codegenAgent || '',
      });
    }
    // 没有调度器（单测/独立调用）时回退为直接运行，避免功能不可用。
    const promptFile = path.join(path.dirname(logPath), 'prompt.md');
    fs.mkdirSync(path.dirname(promptFile), { recursive: true });
    fs.writeFileSync(promptFile, prompt, 'utf8');
    const r = await ctx.runner.run({
      runId: ctx.runId,
      spec: buildSpawnSpec({ type: 'ai', ai: { source: 'prompt', ...(ctx.codegenAgent ? { agent: ctx.codegenAgent } : {}), ...(sessionId ? { sessionId } : {}) } }, {
        cwd, aiPrompt: prompt, aiBin: ctx.aiBin, opencodeDataDir: ctx.opencodeDataDir,
        promptFilePath: promptFile, jsonFormat: true,
      }),
      logPath,
      timeoutMs: budget,
    });
    return {
      ok: !r.spawnError && !r.timedOut && r.exitCode === 0,
      exitCode: r.exitCode ?? null,
      timedOut: !!r.timedOut,
      error: r.error || (r.timedOut ? 'timeout' : null),
    };
  };
}

export function createUsDev({
  dir, docsState = () => ({}), templateFile, logger = console,
  git = defaultGit, runOne = runOneUs, merge = mergeUsBranch, now = Date.now,
  docRevOf = defaultDocRevOf, docAuthorOf = defaultDocAuthorOf,
  docHeadOf = defaultDocHeadOf, readMonitor = defaultReadMonitor,
  writeMonitor = defaultWriteMonitor, changedUsSince = defaultChangedUsSince,
  readOffset = defaultReadOffset, writeOffset = defaultWriteOffset, commitOffset = defaultCommitOffset,
  requireGate = false, validatePregate = defaultValidatePregate,
  commitGateReport = defaultCommitGateReport, writeGateReport = writeGateFailureReport,
  workflowSeedDir = null,
}) {
  const configStore = createUsConfigStore({ file: path.join(dir, 'config.json'), logger });
  const stateStore = createUsStateStore({ file: path.join(dir, 'us-state.json'), logger });

  function failAll(state, usList, error) {
    for (const us of usList) {
      state.items[us] = { ...(state.items[us] || {}), status: 'failed', error, lastRunAt: now() };
    }
    stateStore.write(state);
  }

  return async function run(ctx = {}) {
    const cfg = configStore.read();
    if (!cfg.autoDev) return { skipped: 'disabled', items: [], failed: 0 };
    const aiSteps = loadWorkflowAiSteps(workflowSeedDir, cfg.workflow, cfg.deliveryFrom);

    const ds = docsState() || {};
    const solutionDir = ds.solution?.selected ? String(ds.solution.path || '').trim() : '';
    const codeDir = ds.code?.selected ? String(ds.code.path || '').trim() : '';
    if (!solutionDir || !isDir(solutionDir)) return { skipped: 'no-solution', items: [], failed: 0 };

    // 本轮扫描到的稳定 HEAD（pull 之后的方案 tip）；offset 记录它，而不是处理过程中新增的提交
    const head = await docHeadOf(solutionDir);
    let offsetToPersist = '';
    const finish = async (result) => {
      try {
        if (head) {
          // 只有本轮确实处理了方案（或首次接管基线）才把 offset 入库，
          // 避免每轮都提交 `chore(monitor): offset <上一个 offset 提交>` 造成自我引用的提交膨胀。
          if (offsetToPersist) {
            writeOffset(solutionDir, offsetToPersist);
            await commitOffset(solutionDir, { message: `chore(monitor): offset ${offsetToPersist.slice(0, 7)}` });
          }
          // 本机旧监控文件继续写，作为迁移期/离线兜底（不入库，不产生提交）
          await writeMonitor(solutionDir, { commit: offsetToPersist || head });
        }
      } catch { /* best-effort */ }
      return result;
    };

    const solutionPull = (ctx.docResults || []).find((r) => samePath(r.dir, solutionDir));
    if (solutionPull && !solutionPull.ok) return finish({ skipped: 'solution-pull-failed', items: [], failed: 0 });

    const current = listUsDirs(solutionDir);
    let state = stateStore.read();
    if (!state.solutionDir || state.solutionDir !== solutionDir) {
      stateStore.write(resetBaseline(solutionDir, current));
      offsetToPersist = head;
      return finish({ skipped: 'baseline', items: [], failed: 0 });
    }

    // 以文档仓里 git 跟踪的 .devflow-offset 为基准（旧版本回落到本机 .devflow-monitor.json）：
    // 处理该提交之后变更的方案，按提交先后顺序（旧→新）执行；取不到 git 信息时回退到目录/修订扫描。
    let revs = {};
    let pending = null;
    if (head) {
      const base = String(readOffset(solutionDir) || readMonitor(solutionDir)?.lastCommit || '').trim();
      if (!base) {
        // 首次接管：当前 HEAD 作为基线，已有方案不补跑（finish 会把该 HEAD 写入 offset）
        stateStore.write(state);
        offsetToPersist = head;
        return finish({ skipped: 'baseline', items: [], failed: 0 });
      }
      let changed = null;
      try { changed = await changedUsSince(solutionDir, base); } catch { changed = null; }
      if (changed) {
        markInterrupted(state);
        const seen = new Set();
        const ordered = [];
        for (const us of changed) {
          if (seen.has(us)) continue;
          seen.add(us);
          ordered.push(us);
        }
        // 手动重试的 pending 排在变更方案之后
        for (const [us, it] of Object.entries(state.items || {})) {
          if (it.status === 'pending' && !seen.has(us)) { seen.add(us); ordered.push(us); }
        }
        for (const us of ordered) state.items[us] = { ...(state.items[us] || {}), status: 'pending', error: null };
        pending = ordered;
      }
    }
    if (!pending) {
      const revsMap = {};
      for (const us of current) revsMap[us] = await docRevOf(solutionDir, us);
      revs = revsMap;
      markInterrupted(state);
      pending = selectPending(state, current, revsMap);
    }
    if (!pending.length) {
      stateStore.write(state);
      return finish({ items: [], failed: 0 });
    }

    // 本轮有待处理方案：处理完把扫描到的 HEAD 记为 offset（无论成功/失败，避免自动重跑同一批）
    offsetToPersist = head;

    if (!codeDir || !isDir(codeDir)) {
      failAll(state, pending, 'code-dir-missing');
      return finish({ items: pending.map((us) => state.items[us]), failed: pending.length });
    }

    // 本地 git 用户名只作为「文档提交人信息缺失」时的兜底。
    const localUser = await git.getGitUserName(codeDir);

    const template = readEffectiveTemplate({ dir, templateFile }).template;
    const runAi = makeRunAi({ ...ctx, codegenAgent: cfg.agent });
    const items = [];
    for (const us of pending) {
      const rev = Object.prototype.hasOwnProperty.call(revs, us) ? (revs[us] || '') : '';
      if (rev) state.revs[us] = rev;
      // 方案执行前门禁：检查 pregate.json（标记有效 + 必需 skill 已应用）；不合格则不执行并提交失败报告。
      // 可在「代码生成流水线」用「校验方案 JSON」开关关闭（默认开启）。
      if (requireGate && cfg.gateCheck !== false) {
        const usDir = path.join(solutionDir, us);
        const gate = await validatePregate(usDir);
        if (!gate.ok) {
          const ts = now();
          const report = buildGateFailureReport(us, gate, ts);
          let wrote = false;
          try { wrote = writeGateReport(usDir, report).written === true; } catch { wrote = false; }
          if (wrote) {
            try {
              await commitGateReport(solutionDir, us, {
                message: `chore(doc-gate): ${us} generation failed (${gate.reason})`,
              });
            } catch { /* best-effort */ }
          }
          state.items[us] = {
            ...(state.items[us] || {}),
            status: 'failed', error: `doc-gate:${gate.reason}`,
            gateBlocked: true, lastRunAt: ts, finishedAt: ts,
          };
          stateStore.write(state);
          writeDoneMarker(solutionDir, us, state.items[us]);
          items.push(state.items[us]);
          continue;
        }
      }
      const author = await docAuthorOf(solutionDir, us);
      const branchUser = (ctx.resolveBranchUser ? ctx.resolveBranchUser(author.name, author.email) : '')
        || author.name || localUser;
      if (!branchUser) {
        failAll(state, [us], 'missing-user-name');
        items.push(state.items[us]);
        continue;
      }
      state.items[us] = {
        ...state.items[us], status: 'running', attempts: (state.items[us].attempts || 0) + 1,
        lastJobId: ctx.runId || null, docRev: rev || null, docAuthor: author.name || null,
      };
      stateStore.write(state);
      const item = await (async () => {
        try {
          return await runOne({
            us, solutionDir, codeDir, user: branchUser,
            logDir: path.join(ctx.logDir, 'us', us),
            runId: ctx.runId, template, baseBranch: cfg.baseBranch, git, runAi, now,
            runner: ctx.runner, aiBin: ctx.aiBin, opencodeDataDir: ctx.opencodeDataDir,
            workflowSteps: aiSteps,
          });
        } catch (e) {
          return { us, status: 'failed', error: String(e?.message || e), finishedAt: now() };
        }
      })();
      // 自测通过且有提交：分支已在 runOne 里推送；这里单独发起 PR/MR 到目标分支。
      // 默认只发起 PR（需人工审核后在远端合入）；仅当开启 autoMerge 才自动合并。
      if (item.status === 'success' && item.commit) {
        try {
          const m = await merge({ codeDir, branch: item.branch, us, base: cfg.baseBranch, logger, autoMerge: cfg.autoMerge });
          item.prUrl = m.url || null;
          item.mergeProvider = m.provider || null;
          if (cfg.autoMerge) {
            item.merge = m;
            if (!m.ok) {
              item.status = 'failed';
              item.error = m.error || 'merge-failed';
            } else {
              item.mergeStatus = 'merged';
              // 不在本地切换用户分支：合并后保持当前工作分支（base）不动。
            }
          } else if (!m.ok) {
            // 发起 PR 失败不改变“编码成功”，仅记录原因供人工处理
            item.error = m.error || 'pr-failed';
          } else {
            item.mergeStatus = 'opened';   // 已发起 PR，待人工审核合入
          }
        } catch (e) {
          if (cfg.autoMerge) {
            item.status = 'failed';
            item.error = 'merge-failed';
            item.merge = { ok: false, error: 'merge-failed', message: String(e?.message || e) };
          } else {
            item.error = 'pr-failed';
          }
        }
      }
      state.items[us] = {
        ...state.items[us], ...item,
        lastJobId: ctx.runId || null, lastRunAt: now(),
      };
      stateStore.write(state);
      // 方案目录写 void.done（Properties），记录进展（含最后完成时间、merge 地址）
      writeDoneMarker(solutionDir, us, state.items[us]);
      items.push(state.items[us]);
    }

    return finish({
      items,
      failed: items.filter((x) => x.status !== 'success').length,
    });
  };
}
