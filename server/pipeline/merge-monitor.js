import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { spawn } from 'node:child_process';
import { createTaskFromInput as defaultCreateTaskFromInput } from '../scheduler/task-create.js';
import { parseMergeUrl, resolveProviderToken } from './mr-docs.js';
import { listSolutionDirs } from '../workflow-pipeline/detect.js';
import { findInnerWorkflowDir, prepareInnerWorkflow, readInnerWorkflowTemplate } from '../workflow-pipeline/inner-workflow.js';
import { taskTempWorkflowRoot } from '../workflow-local.js';
import { t } from '../i18n.js';

export const DOING_FILE = 'void.doing';
export const DONE_FILE = 'void.done';
export const MERGE_SCAN_COOLDOWN_MS = 60 * 1000;
const ACTIVE_JOB_STATUSES = new Set([0, 3, 4]);
const MAX_CONFLICT_FIX_ATTEMPTS = 3;
const CONFLICT_FIX_RETRY_MS = 5 * 60 * 1000;
const scanning = new Set();

const DOING_HEADER = '# void.doing - plan in-progress / merge monitor marker (auto-generated, do not edit)';

export function parseMarker(text) {
  const out = {};
  for (const line of String(text || '').split(/\r?\n/)) {
    const s = line.trim();
    if (!s || s.startsWith('#')) continue;
    const i = s.indexOf('=');
    if (i <= 0) continue;
    out[s.slice(0, i).trim()] = s.slice(i + 1).trim();
  }
  return out;
}

export function readDoingMarker(usDir) {
  try {
    return parseMarker(fs.readFileSync(path.join(usDir, DOING_FILE), 'utf8'));
  } catch { return null; }
}

function serializeDoing(data) {
  const lines = [
    DOING_HEADER,
    `us=${data.us || ''}`,
    `status=${data.status || 'monitoring'}`,
    `prUrl=${data.prUrl || ''}`,
    `provider=${data.provider || ''}`,
    `branch=${data.branch || ''}`,
    `base=${data.base || ''}`,
    `commit=${data.commit || ''}`,
    `conflict=${data.conflict === true || data.conflict === 'true' ? 'true' : (data.conflict === false || data.conflict === 'false' ? 'false' : '')}`,
    `fixJobId=${data.fixJobId || ''}`,
    `fixSha=${data.fixSha || ''}`,
    `fixAt=${data.fixAt || ''}`,
    `fixAttempts=${data.fixAttempts || ''}`,
    `checkedAt=${data.checkedAt || ''}`,
    `error=${data.error || ''}`,
    `updatedAt=${data.updatedAt || new Date().toISOString()}`,
  ];
  return lines.join('\n') + '\n';
}

export function writeDoingMarker(usDir, data = {}) {
  try {
    fs.mkdirSync(usDir, { recursive: true });
    const file = path.join(usDir, DOING_FILE);
    const tmp = file + '.tmp';
    fs.writeFileSync(tmp, serializeDoing(data), 'utf8');
    fs.renameSync(tmp, file);
    try { fs.rmSync(path.join(usDir, DONE_FILE), { force: true }); } catch { /* best-effort */ }
    return true;
  } catch { return false; }
}

export function removeDoingMarker(usDir) {
  try { fs.rmSync(path.join(usDir, DOING_FILE), { force: true }); } catch { /* best-effort */ }
}

export function writeDoneFromDoing(usDir, doing, { updatedAt = new Date().toISOString() } = {}) {
  const lines = [
    '# void.done - plan progress marker (auto-generated, do not edit)',
    `us=${doing.us || ''}`,
    'status=success',
    `commit=${doing.commit || ''}`,
    `branch=${doing.branch || ''}`,
    'mergeStatus=merged',
    `prUrl=${doing.prUrl || ''}`,
    'error=',
    `updatedAt=${updatedAt}`,
  ];
  try {
    fs.mkdirSync(usDir, { recursive: true });
    fs.writeFileSync(path.join(usDir, DONE_FILE), lines.join('\n') + '\n', 'utf8');
    removeDoingMarker(usDir);
    return true;
  } catch { return false; }
}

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

export async function detectBranchConflict({ codeDir, base = 'master', branch, run = runGit } = {}) {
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
  return { conflict, baseSha, branchSha, mergeBase, ...(conflict ? { output: out.slice(0, 2000) } : {}) };
}

async function fetchWithTimeout(fetchFn, url, opts = {}, timeoutMs = 20000) {
  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), timeoutMs);
  try { return await fetchFn(url, { ...opts, signal: ctrl.signal }); } finally { clearTimeout(timer); }
}

async function readJson(res, code) {
  if (!res || !res.ok) {
    const status = res && res.status;
    const e = new Error(code);
    e.code = status === 401 || status === 403 ? 'api-auth-failed' : code;
    throw e;
  }
  try { return await res.json(); } catch { const e = new Error('bad-json'); e.code = 'bad-json'; throw e; }
}

function mergeStateOf(raw, provider) {
  const stateRaw = String(raw?.state || '').toLowerCase();
  const merged = stateRaw === 'merged' || !!raw?.merged_at || raw?.merged === true;
  const state = merged ? 'merged' : ((stateRaw === 'open' || stateRaw === 'opened') ? 'open' : 'closed');
  let conflict = null;
  if (provider === 'gitlab') conflict = raw?.has_conflicts === true ? true : (raw?.has_conflicts === false ? false : null);
  else if (typeof raw?.mergeable === 'boolean') conflict = !raw.mergeable;
  const sourceBranch = String(raw?.head?.ref ?? raw?.source_branch ?? raw?.head_branch ?? '').trim();
  const targetBranch = String(raw?.base?.ref ?? raw?.target_branch ?? raw?.base_branch ?? '').trim();
  return { state, conflict, sourceBranch, targetBranch };
}

export async function fetchMergeState({ mergeUrl, fetchFn = globalThis.fetch, token = null } = {}) {
  let mr;
  try { mr = parseMergeUrl(mergeUrl); } catch (e) { return { error: 'bad-merge-url', message: String((e && e.message) || e) }; }
  if (typeof fetchFn !== 'function') return { error: 'no-fetch' };
  const tk = token != null ? String(token).trim() : resolveProviderToken(mr.provider);
  try {
    if (mr.provider === 'github') {
      const apiBase = mr.host === 'github.com' ? 'https://api.github.com' : `${mr.protocol}//${mr.host}/api/v3`;
      const headers = { Accept: 'application/vnd.github+json', 'User-Agent': 'devflow' };
      if (tk) headers.Authorization = `Bearer ${tk}`;
      const data = await readJson(await fetchWithTimeout(fetchFn, `${apiBase}/repos/${mr.owner}/${mr.repo}/pulls/${mr.number}`, { headers }), 'pr-state-failed');
      return { provider: 'github', number: mr.number, ...mergeStateOf(data, 'github') };
    }
    if (mr.provider === 'gitlab') {
      const apiBase = `${mr.protocol}//${mr.host}/api/v4`;
      const project = encodeURIComponent(mr.repoPath || `${mr.owner}/${mr.repo}`);
      const headers = { Accept: 'application/json' };
      if (tk) headers['PRIVATE-TOKEN'] = tk;
      const data = await readJson(await fetchWithTimeout(fetchFn, `${apiBase}/projects/${project}/merge_requests/${mr.number}`, { headers }), 'mr-state-failed');
      return { provider: 'gitlab', number: mr.number, ...mergeStateOf(data, 'gitlab') };
    }
    if (mr.provider === 'gitee') {
      const repo = `${mr.owner}/${mr.repo}`;
      const qs = tk ? `?access_token=${encodeURIComponent(tk)}` : '';
      const url = `${mr.protocol}//${mr.host}/api/v5/repos/${repo}/pulls/${mr.number}${qs}`;
      const data = await readJson(await fetchWithTimeout(fetchFn, url, {}), 'pr-state-failed');
      return { provider: 'gitee', number: mr.number, ...mergeStateOf(data, 'gitee') };
    }
    return { error: 'unsupported-provider' };
  } catch (e) {
    return { error: (e && e.code) || 'merge-state-failed', message: String((e && e.message) || e).slice(0, 300) };
  }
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

const MERGE_FIX_WF_NAME = 'code_pipeline_merge_fix';

function conflictPromptVars({ us, codeDir, base, branch, mergeUrl, conflict }) {
  const snippet = String(conflict?.output || '').trim();
  return {
    us: String(us || ''),
    codeDir: String(codeDir || '').replace(/\\/g, '/'),
    base: String(base || ''),
    branch: String(branch || ''),
    mergeUrl: String(mergeUrl || '') || '（无）',
    baseSha: String(conflict?.baseSha || '').slice(0, 12),
    branchSha: String(conflict?.branchSha || '').slice(0, 12),
    conflictSnippet: snippet ? snippet.slice(0, 1200) : '（无）',
  };
}

function buildConflictPrompt(args) {
  return readInnerWorkflowTemplate({ name: MERGE_FIX_WF_NAME, vars: conflictPromptVars(args) });
}

async function enqueueConflictFix({
  id, us, codeDir, base, branch, mergeUrl, conflict,
  scheduler, createTaskFromInput, now = Date.now, logger = console,
} = {}) {
  const seg = String(us || '').split('/').pop() || us;
  const signature = `${conflict?.branchSha || ''}:${conflict?.baseSha || ''}:${now()}`;
  const sourceDir = findInnerWorkflowDir({ name: MERGE_FIX_WF_NAME });
  if (!sourceDir) return { ok: false, error: 'no-workflow' };
  const wf = prepareInnerWorkflow({
    sourceDir,
    destRoot: taskTempWorkflowRoot(codeDir, `mergefix-${fixHash(signature)}`),
    name: MERGE_FIX_WF_NAME,
    vars: conflictPromptVars({ us, codeDir, base, branch, mergeUrl, conflict }),
  });
  const taskInput = {
    name: t('pipeline.mergefix_task_name', { us: seg }),
    type: 'ai',
    once: true,
    enabled: true,
    runCwd: codeDir,
    uniqueKey: `mergefix:${id}:${us}:${fixHash(signature)}`,
    ai: { source: 'prompt', prompt: '', workflowDir: wf.dir, workflowProjectCwd: codeDir },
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
  logger?.info?.(`[merge-monitor] ${us} conflict fix scheduled job=${jobId || '-'}`);
  return { ok: true, taskId: created.task.id, jobId };
}

export async function scanMergeMonitors({
  id = '', registry, stateFor, scheduler, createTaskFromInput = defaultCreateTaskFromInput,
  fetchFn = globalThis.fetch, runGit: runGitFn = runGit, logger = console,
  now = () => Date.now(), force = false, cooldownMs = MERGE_SCAN_COOLDOWN_MS,
} = {}) {
  const data = registry && typeof registry.read === 'function' ? registry.read() : { pipelines: [] };
  const wanted = String(id || '').trim();
  const pipelines = (data.pipelines || []).filter((p) => !wanted || p.id === wanted);
  if (wanted && !pipelines.length) return { ok: false, error: 'bad-pipeline' };
  const at = now();
  const iso = new Date(at).toISOString();
  const errors = [];
  let scanned = 0;
  let merged = 0;
  let scheduled = 0;
  let pending = 0;

  for (const entry of pipelines) {
    const pid = String(entry && entry.id || '').trim();
    const solutionDir = String(entry && entry.solutionDir || '').trim();
    const codeDir = String(entry && entry.codeDir || '').trim();
    if (!pid || !solutionDir) continue;
    try { if (!fs.statSync(solutionDir).isDirectory()) continue; } catch { continue; }
    if (scanning.has(pid)) { pending += 1; continue; }
    let cfg = {};
    try { cfg = registry.configStore(pid).read(); } catch { /* ignore */ }
    const defaultBase = String(cfg.baseBranch || 'master').trim() || 'master';
    scanning.add(pid);
    try {
      for (const us of listSolutionDirs(solutionDir)) {
        const usDir = path.join(solutionDir, us);
        const doing = readDoingMarker(usDir);
        if (!doing || !doing.prUrl) continue;
        const checkedAt = Number(doing.checkedAt) || 0;
        if (!force && checkedAt && at - checkedAt < cooldownMs) { pending += 1; continue; }
        scanned += 1;
        const stateInfo = await fetchMergeState({ mergeUrl: doing.prUrl, fetchFn });
        if (stateInfo.error) {
          writeDoingMarker(usDir, { ...doing, checkedAt: String(at), error: stateInfo.error, updatedAt: iso });
          errors.push(`${us}:${stateInfo.error}`);
          pending += 1;
          continue;
        }
        if (stateInfo.state === 'merged') {
          writeDoneFromDoing(usDir, { ...doing, us: doing.us || us }, { updatedAt: iso });
          try {
            const state = stateFor(pid);
            const st = state.read();
            if (st.items && st.items[us]) {
              st.items[us].mergeStatus = 'merged';
              if (doing.prUrl) st.items[us].prUrl = doing.prUrl;
              state.write(st);
            }
          } catch { /* best-effort */ }
          merged += 1;
          continue;
        }
        if (stateInfo.state === 'closed') {
          writeDoingMarker(usDir, { ...doing, checkedAt: String(at), error: 'closed-unmerged', updatedAt: iso });
          errors.push(`${us}:closed-unmerged`);
          pending += 1;
          continue;
        }

        const base = String(doing.base || stateInfo.targetBranch || defaultBase).trim() || defaultBase;
        const branch = String(doing.branch || stateInfo.sourceBranch || '').trim();
        let conflictInfo = null;
        if (codeDir && branch) {
          try {
            conflictInfo = await detectBranchConflict({ codeDir, base, branch, run: runGitFn });
          } catch (e) {
            conflictInfo = { error: 'conflict-check-failed', message: String((e && e.message) || e) };
          }
        } else {
          conflictInfo = { error: 'missing-branch-or-code-dir' };
        }

        if (conflictInfo && conflictInfo.conflict) {
          if (doing.fixJobId && await isActiveJob(scheduler, doing.fixJobId)) {
            writeDoingMarker(usDir, { ...doing, conflict: 'true', checkedAt: String(at), updatedAt: iso });
            pending += 1;
            continue;
          }
          const branchSha = String(conflictInfo.branchSha || '');
          const sameSha = !!branchSha && doing.fixSha === branchSha;
          const attempts = sameSha ? (Number(doing.fixAttempts) || 0) : 0;
          const fixAt = Number(doing.fixAt) || 0;
          const canRetry = !sameSha || (attempts < MAX_CONFLICT_FIX_ATTEMPTS && (!fixAt || at - fixAt >= CONFLICT_FIX_RETRY_MS));
          if (canRetry) {
            const r = await enqueueConflictFix({
              id: pid, us, codeDir, base, branch, mergeUrl: doing.prUrl, conflict: conflictInfo,
              scheduler, createTaskFromInput, now: () => at, logger,
            });
            if (r.ok) {
              writeDoingMarker(usDir, {
                ...doing, conflict: 'true', fixJobId: r.jobId || '', fixSha: branchSha,
                fixAt: String(at), fixAttempts: String(attempts + 1), checkedAt: String(at), error: '', updatedAt: iso,
              });
              scheduled += 1;
              pending += 1;
            } else {
              writeDoingMarker(usDir, { ...doing, conflict: 'true', checkedAt: String(at), error: r.error || 'fix-failed', updatedAt: iso });
              errors.push(`${us}:conflict-fix:${r.error || 'failed'}`);
              pending += 1;
            }
          } else {
            writeDoingMarker(usDir, { ...doing, conflict: 'true', checkedAt: String(at), updatedAt: iso });
            pending += 1;
          }
        } else if (conflictInfo && conflictInfo.error) {
          writeDoingMarker(usDir, { ...doing, checkedAt: String(at), error: conflictInfo.error, updatedAt: iso });
          if (conflictInfo.error !== 'no-merge-base') errors.push(`${us}:conflict:${conflictInfo.error}`);
          pending += 1;
        } else {
          writeDoingMarker(usDir, {
            ...doing, conflict: 'false', fixJobId: '', fixSha: '', fixAt: '', fixAttempts: '', checkedAt: String(at), error: '', updatedAt: iso,
          });
          pending += 1;
        }
      }
    } finally {
      scanning.delete(pid);
    }
  }
  return { ok: true, scanned, merged, scheduled, pending, errors, lastScanAt: at };
}

export const __test = { mergeStateOf, buildConflictPrompt };
