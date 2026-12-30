import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { spawn } from 'node:child_process';
import { t } from '../i18n.js';
import { parseMergeUrl, resolveProviderToken } from './mr-docs.js';
import { listReviewComments } from './reviewer-plugins.js';

export const REVIEW_SCAN_COOLDOWN_MS = 60 * 1000;
const ACTIVE_JOB_STATUSES = new Set([0, 3, 4]);
const scanning = new Set();

function runGit(cwd, args, { timeoutMs = 60000 } = {}) {
  return new Promise((resolve) => {
    let child;
    try {
      child = spawn('git', args, { cwd, stdio: ['ignore', 'pipe', 'pipe'], windowsHide: true });
    } catch (e) {
      return resolve({ code: -1, stdout: '', stderr: String((e && e.message) || e) });
    }
    let stdout = '';
    let stderr = '';
    const timer = timeoutMs > 0 ? setTimeout(() => child.kill('SIGKILL'), timeoutMs) : null;
    child.stdout.on('data', (c) => { stdout += String(c); });
    child.stderr.on('data', (c) => { stderr += String(c); });
    child.on('error', (e) => {
      if (timer) clearTimeout(timer);
      resolve({ code: -1, stdout, stderr: String((e && e.message) || e) });
    });
    child.on('close', (code) => {
      if (timer) clearTimeout(timer);
      resolve({ code: code ?? -1, stdout, stderr });
    });
  });
}

async function resolveRef(cwd, refs, run) {
  for (const ref of refs) {
    if (!ref) continue;
    const r = await run(cwd, ['rev-parse', '--verify', '--quiet', `${ref}^{commit}`]);
    if (r && r.code === 0 && String(r.stdout || '').trim()) return String(r.stdout).trim();
  }
  return '';
}

// 检测源分支与目标分支是否冲突（基于本地 git fetch + 老版本 git 也支持的 merge-tree 语法）。
export async function detectBranchConflict({
  codeDir, base = 'master', branch, run = runGit,
} = {}) {
  const dir = String(codeDir || '').trim();
  const b = String(base || '').trim() || 'master';
  const src = String(branch || '').trim();
  if (!dir || !src) return { error: 'bad-args' };
  const fetched = await run(dir, ['fetch', 'origin']);
  if (!fetched || fetched.code !== 0) {
    return { error: 'fetch-failed', message: String((fetched && fetched.stderr) || '').trim().slice(0, 300) };
  }
  const baseSha = await resolveRef(dir, [`origin/${b}`, b], run);
  const branchSha = await resolveRef(dir, [`origin/${src}`, src], run);
  if (!baseSha || !branchSha) return { error: 'ref-missing', baseSha, branchSha };
  const mbRun = await run(dir, ['merge-base', baseSha, branchSha]);
  const mergeBase = mbRun && mbRun.code === 0 ? String(mbRun.stdout || '').trim() : '';
  if (!mergeBase) return { conflict: false, error: 'no-merge-base', baseSha, branchSha };
  if (mergeBase === baseSha) return { conflict: false, baseSha, branchSha, mergeBase, behind: false };
  if (mergeBase === branchSha) return { conflict: false, baseSha, branchSha, mergeBase, behind: true };
  const mt = await run(dir, ['merge-tree', mergeBase, baseSha, branchSha]);
  if (!mt || mt.code !== 0) {
    return { error: 'merge-tree-failed', message: String((mt && mt.stderr) || '').trim().slice(0, 300), baseSha, branchSha };
  }
  const out = String(mt.stdout || '');
  const conflict = /^<{7}(?:\s|$)/m.test(out) && /^>{7}(?:\s|$)/m.test(out);
  return {
    conflict,
    baseSha,
    branchSha,
    mergeBase,
    ...(conflict ? { output: out.slice(0, 2000) } : {}),
  };
}

export function mergeContextOf(mergeUrl) {
  const mr = parseMergeUrl(mergeUrl);
  return {
    mergeUrl: String(mergeUrl || '').trim(),
    provider: mr.provider,
    host: mr.host,
    protocol: mr.protocol,
    owner: mr.owner || '',
    repo: mr.repo || '',
    repoPath: mr.repoPath || '',
    number: String(mr.number || ''),
    token: resolveProviderToken(mr.provider),
  };
}

function fillTemplate(text, vars) {
  let out = String(text || '');
  for (const [k, v] of Object.entries(vars || {})) {
    out = out.split(`{{${k}}}`).join(String(v == null ? '' : v));
  }
  return out;
}

function loadFixTemplate(appDir) {
  const file = path.join(String(appDir || process.cwd()), 'config', 'pipeline', 'review-fix-prompt-template.md');
  try { return fs.readFileSync(file, 'utf8'); } catch { return ''; }
}

export function buildFixPrompt({
  appDir, us, codeDir, base, branch, mergeUrl, kind, comments = [], conflict = null,
}) {
  const kindLabel = kind === 'conflict' ? '冲突' : 'Review 意见';
  let details = '';
  if (kind === 'conflict') {
    const lines = [
      `- 与目标分支 ${base} 存在合并冲突（目标分支最新提交 ${String(conflict?.baseSha || '').slice(0, 12)}，源分支最新提交 ${String(conflict?.branchSha || '').slice(0, 12)}）。`,
      `- 请合入目标分支 ${base} 的最新代码并解决冲突。`,
    ];
    const snippet = String(conflict?.output || '').trim();
    if (snippet) lines.push('', 'merge-tree 输出片段：', '```', snippet.slice(0, 1200), '```');
    details = lines.join('\n');
  } else {
    const lines = [];
    for (const c of comments) {
      if (!c) continue;
      const where = `${c.file || '（未指定文件）'}${c.line != null ? ` 第 ${c.line} 行` : ''}`;
      lines.push(`- [${c.id}] ${where}`);
      lines.push(`  意见：${c.comment}`);
      if (c.author) lines.push(`  提出人：${c.author}`);
    }
    details = lines.join('\n');
  }
  const template = loadFixTemplate(appDir);
  const vars = {
    us: String(us || ''),
    codeDir: String(codeDir || '').replace(/\\/g, '/'),
    baseBranch: base,
    sourceBranch: branch,
    mergeUrl: mergeUrl || '',
    kindLabel,
    details,
  };
  if (template.trim()) return fillTemplate(template, vars);
  return [
    '# 代码修复任务',
    '',
    `- 代码仓：${vars.codeDir}`,
    `- 源分支：${branch}`,
    `- 目标分支：${base}`,
    `- 合并请求：${mergeUrl || '（无）'}`,
    `- 修复类型：${kindLabel}`,
    '',
    details,
    '',
    '完成后提交并 push 到原源分支，不要合并合并请求。',
  ].join('\n');
}

async function isActiveJob(scheduler, jobId) {
  if (!jobId) return false;
  try {
    const job = scheduler && scheduler.queue && typeof scheduler.queue.getJob === 'function'
      ? await scheduler.queue.getJob(jobId)
      : null;
    return !!job && ACTIVE_JOB_STATUSES.has(Number(job.status));
  } catch { return false; }
}

function fixHash(text) {
  return crypto.createHash('sha1').update(String(text || '')).digest('hex').slice(0, 10);
}

async function enqueueFix({
  id, us, kind, codeDir, base, branch, mergeUrl, conflict, comments,
  appDir, scheduler, createTaskFromInput, logger = console,
}) {
  const prompt = buildFixPrompt({ appDir, us, codeDir, base, branch, mergeUrl, kind, comments, conflict });
  const seg = String(us || '').split('/').pop() || us;
  const signature = kind === 'conflict'
    ? `conflict:${conflict?.branchSha || ''}:${conflict?.baseSha || ''}`
    : `review:${(comments || []).map((c) => c.id).join(',')}`;
  const taskInput = {
    name: t('pipeline.reviewfix_task_name', { us: seg }),
    type: 'ai',
    once: true,
    enabled: true,
    runCwd: codeDir,
    uniqueKey: `reviewfix:${id}:${us}:${kind}:${fixHash(signature)}`,
    ai: { source: 'prompt', prompt },
    schedule: { mode: 'interval', interval: { every: 365, unit: 'day' } },
    maxRunMilliSecond: 60 * 60 * 1000,
  };
  let created;
  try {
    created = await createTaskFromInput({
      store: scheduler.store, engine: scheduler.engine, queue: scheduler.queue, input: taskInput, meta: {},
    });
  } catch (e) {
    created = { error: String((e && e.message) || e) };
  }
  if (!created || created.error) return { ok: false, error: (created && created.error) || 'create-failed' };
  let run = null;
  try {
    run = await scheduler.engine.manualRun(created.task.id);
  } catch (e) {
    run = { error: String((e && e.message) || e) };
  }
  if (run && run.error) {
    try { scheduler.store.deleteTask?.(created.task.id); } catch { /* ignore */ }
    return { ok: false, error: run.error, taskId: created.task.id };
  }
  const jobId = (run && run.job && run.job.jobId) || (run && run.jobId) || '';
  logger?.info?.(`[review-monitor] ${us} ${kind} fix scheduled job=${jobId || '-'}`);
  return { ok: true, taskId: created.task.id, jobId };
}

// 手动发起修复：有 Review 意见文本按 review 修复，留空则检测与目标分支冲突并按冲突修复。
export async function startManualReviewFix({
  id, registry, stateFor, scheduler, createTaskFromInput, appDir = process.cwd(),
  us, comments = '', now = () => Date.now(), runGit = runGit, logger = console,
} = {}) {
  const pid = String(id || '').trim();
  const key = String(us || '').trim();
  if (!pid || !key) return { ok: false, error: 'bad-args' };
  let entry = {};
  let cfg = {};
  try {
    entry = (registry && registry.get ? registry.get(pid) : null) || {};
    cfg = registry && registry.configStore ? registry.configStore(pid).read() : {};
  } catch { return { ok: false, error: 'bad-pipeline' }; }
  const state = stateFor(pid);
  const st = state.read();
  const item = st.items && st.items[key];
  if (!item) return { ok: false, error: 'not-found' };
  const codeDir = String(entry.codeDir || '').trim();
  const base = String(cfg.baseBranch || 'master').trim() || 'master';
  const branch = String(item.branch || '').trim();
  if (!codeDir) return { ok: false, error: 'bad-code-dir' };
  if (!branch) return { ok: false, error: 'bad-branch' };

  const at = now();
  const text = String(comments == null ? '' : comments).trim();
  let kind = 'conflict';
  let commentList = [];
  let conflictInfo = null;
  if (text) {
    kind = 'review';
    commentList = [{ id: `manual-${fixHash(text)}`, comment: text, file: '', line: null, author: '' }];
  } else {
    try {
      conflictInfo = await detectBranchConflict({ codeDir, base, branch, run: runGit });
    } catch (e) {
      conflictInfo = { error: 'conflict-check-failed', message: String((e && e.message) || e) };
    }
    if (!conflictInfo || conflictInfo.error) {
      return { ok: false, error: (conflictInfo && conflictInfo.error) || 'conflict-check-failed', message: conflictInfo && conflictInfo.message };
    }
    if (!conflictInfo.conflict) return { ok: false, error: 'no-conflict' };
  }

  const r = await enqueueFix({
    id: pid, us: key, kind, codeDir, base, branch,
    mergeUrl: item.prUrl || '', conflict: conflictInfo, comments: commentList,
    appDir, scheduler, createTaskFromInput, logger,
  });
  if (!r.ok) {
    item.reviewError = r.error || 'fix-failed';
    state.write(st);
    return { ok: false, error: item.reviewError };
  }
  item.reviewFixJobId = r.jobId || null;
  item.reviewFixKind = kind;
  item.reviewFixAt = at;
  item.reviewError = null;
  if (kind === 'conflict') {
    item.reviewConflict = true;
    item.conflictHandledSha = String(conflictInfo.branchSha || '') || null;
  } else {
    const handled = new Set(Array.isArray(item.reviewHandledIds) ? item.reviewHandledIds : []);
    for (const c of commentList) handled.add(c.id);
    item.reviewHandledIds = Array.from(handled);
  }
  state.write(st);
  return { ok: true, kind, taskId: r.taskId, jobId: r.jobId || '' };
}

// 定期扫描已生成代码且尚未合并的方案：检测与目标分支冲突、拉取已接受的 review 意见，自动改代码。
export async function scanReviewMonitor({
  id, registry, stateFor, scheduler, createTaskFromInput,
  appDir = process.cwd(), reviewerRoot = '', logger = console, now = () => Date.now(),
  runGit = runGit, fetch = globalThis.fetch, force = false, cooldownMs = REVIEW_SCAN_COOLDOWN_MS,
} = {}) {
  const pid = String(id || '').trim();
  if (!pid) return { ok: false, error: 'bad-id' };
  let entry = {};
  let cfg = {};
  try {
    entry = (registry && registry.get ? registry.get(pid) : null) || {};
    cfg = registry && registry.configStore ? registry.configStore(pid).read() : {};
  } catch { return { ok: false, error: 'bad-pipeline' }; }
  if (cfg.reviewMonitor !== true) return { ok: true, skipped: true, reason: 'disabled' };

  const state = stateFor(pid);
  const st = state.read();
  const prev = st.reviewMonitor || {};
  const at = now();
  if (!force && prev.lastScanAt && at - prev.lastScanAt < cooldownMs) {
    return { ok: true, skipped: true, reason: 'cooldown', lastScanAt: prev.lastScanAt };
  }
  if (scanning.has(pid)) return { ok: true, skipped: true, reason: 'running' };

  scanning.add(pid);
  try {
    const codeDir = String(entry.codeDir || '').trim();
    const base = String(cfg.baseBranch || 'master').trim() || 'master';
    const root = String(reviewerRoot || appDir || process.cwd());
    const items = st.items || {};
    const errors = [];
    let pending = 0;
    let scheduled = 0;
    if (!codeDir) errors.push('bad-code-dir');

    for (const [us, item] of Object.entries(items)) {
      if (!item || item.status !== 'success') continue;
      if (item.mergeStatus === 'merged') continue;
      const branch = String(item.branch || '').trim();
      if (!codeDir || !branch) continue;
      item.reviewCheckedAt = at;
      if (item.reviewFixJobId && await isActiveJob(scheduler, item.reviewFixJobId)) {
        pending += 1;
        continue;
      }

      let conflictInfo = null;
      try {
        conflictInfo = await detectBranchConflict({ codeDir, base, branch, run: runGit });
      } catch (e) {
        conflictInfo = { error: 'conflict-check-failed', message: String((e && e.message) || e) };
      }
      if (conflictInfo && conflictInfo.conflict) {
        const sha = String(conflictInfo.branchSha || '');
        item.reviewConflict = true;
        if (!sha || item.conflictHandledSha !== sha) {
          const r = await enqueueFix({
            id: pid, us, kind: 'conflict', codeDir, base, branch,
            mergeUrl: item.prUrl || '', conflict: conflictInfo, comments: [],
            appDir, scheduler, createTaskFromInput, logger,
          });
          if (r.ok) {
            item.conflictHandledSha = sha || null;
            item.reviewFixJobId = r.jobId || null;
            item.reviewFixKind = 'conflict';
            item.reviewFixAt = at;
            item.reviewError = null;
            scheduled += 1;
            pending += 1;
          } else {
            item.reviewError = r.error || 'fix-failed';
            errors.push(`${us}:conflict:${item.reviewError}`);
            pending += 1;
          }
        } else {
          pending += 1;
        }
        continue;
      }
      if (conflictInfo && !conflictInfo.error) {
        if (item.reviewConflict) item.reviewConflict = false;
        if (item.conflictHandledSha) item.conflictHandledSha = null;
      } else if (conflictInfo && conflictInfo.error && conflictInfo.error !== 'no-merge-base') {
        errors.push(`${us}:conflict:${conflictInfo.error}${conflictInfo.message ? `:${conflictInfo.message}` : ''}`);
      }

      if (item.prUrl) {
        let list = [];
        try {
          const ctx = mergeContextOf(item.prUrl);
          const r = await listReviewComments({ root, mergeUrl: item.prUrl, ctx: { ...ctx, fetch }, logger });
          list = Array.isArray(r.items) ? r.items : [];
        } catch (e) {
          errors.push(`${us}:review:${(e && (e.code || e.message)) || e}`);
        }
        if (list.length) {
          const handled = new Set(Array.isArray(item.reviewHandledIds) ? item.reviewHandledIds : []);
          const fresh = list.filter((c) => c && c.id && !handled.has(c.id));
          if (fresh.length) {
            const r = await enqueueFix({
              id: pid, us, kind: 'review', codeDir, base, branch,
              mergeUrl: item.prUrl, conflict: null, comments: fresh,
              appDir, scheduler, createTaskFromInput, logger,
            });
            if (r.ok) {
              item.reviewFixJobId = r.jobId || null;
              item.reviewFixKind = 'review';
              item.reviewFixAt = at;
              item.reviewError = null;
              item.reviewHandledIds = Array.from(handled).concat(fresh.map((c) => c.id));
              scheduled += 1;
              pending += 1;
            } else {
              item.reviewError = r.error || 'fix-failed';
              errors.push(`${us}:review:${item.reviewError}`);
              pending += 1;
            }
          }
        }
      }
    }

    st.reviewMonitor = {
      lastScanAt: at,
      pending,
      lastError: errors.length ? errors.join('; ').slice(0, 800) : '',
    };
    state.write(st);
    return { ok: true, scheduled, pending, errors, lastScanAt: at };
  } finally {
    scanning.delete(pid);
  }
}
