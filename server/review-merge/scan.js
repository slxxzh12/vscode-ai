import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { createTaskFromInput as defaultCreateTaskFromInput } from '../scheduler/task-create.js';
import { listReviewComments as defaultListReviewComments } from '../pipeline/reviewer-plugins.js';
import { resolveProviderToken } from '../pipeline/mr-docs.js';
import { getLocale, t } from '../i18n.js';
import { resolveRepoRemote, listMergeRequests as defaultListMergeRequests, __test as remoteTest } from './remote.js';
import { markSeen, pushRecord } from './store.js';

const REVIEW_WF_PREFIX = /^350_/;

function two(n) { return String(n).padStart(2, '0'); }
function stampOf(ms) {
  const d = new Date(ms);
  return `${d.getFullYear()}${two(d.getMonth() + 1)}${two(d.getDate())}_${two(d.getHours())}${two(d.getMinutes())}${two(d.getSeconds())}`;
}

function copyTree(from, to) {
  fs.mkdirSync(to, { recursive: true });
  for (const entry of fs.readdirSync(from, { withFileTypes: true })) {
    const src = path.join(from, entry.name);
    const dest = path.join(to, entry.name);
    if (entry.isDirectory()) copyTree(src, dest);
    else if (entry.isFile()) fs.copyFileSync(src, dest);
  }
}

function listMdSorted(dir) {
  try {
    return fs.readdirSync(dir, { withFileTypes: true })
      .filter((e) => e.isFile() && /\.md$/i.test(e.name))
      .map((e) => e.name)
      .sort((a, b) => {
        const pa = Number((a.match(/^(\d+)_/) || [])[1] || 0);
        const pb = Number((b.match(/^(\d+)_/) || [])[1] || 0);
        return pa - pb || a.localeCompare(b);
      });
  } catch { return []; }
}

export function findReviewWorkflowDir({ workflowsDir = '', appDir = '', language = '' } = {}) {
  const lang = /^en/i.test(String(language || '')) ? 'en' : 'zh-CN';
  const alt = lang === 'en' ? 'zh-CN' : 'en';
  const baseDirs = [];
  if (workflowsDir) baseDirs.push(String(workflowsDir));
  if (appDir) baseDirs.push(path.join(String(appDir), '.opencode', 'workflows'));
  for (const base of baseDirs) {
    for (const l of [lang, alt]) {
      const root = path.join(base, l);
      try {
        for (const e of fs.readdirSync(root, { withFileTypes: true })) {
          if (!e.isDirectory()) continue;
          if (!REVIEW_WF_PREFIX.test(e.name)) continue;
          return path.join(root, e.name);
        }
      } catch { /* try next */ }
    }
  }
  return '';
}

export function buildMergedIssueContext({ rule, repoName, item }) {
  const lines = [
    '## 本次审查上下文',
    '',
    `- 代码仓目录：${rule.repoDir}`,
    `- 目标分支：${rule.branch}`,
    `- 合并请求：#${item.number} ${item.title || ''}`.trim(),
    `- 合并请求链接：${item.url || '（无）'}`,
    `- 源分支：${item.sourceBranch || '（未知）'}${item.sourceSha ? `（最新提交 ${item.sourceSha}）` : ''}`,
    '- 该合并请求已合并进目标分支；请先 `git fetch origin` 并查看本次合并的改动（如 `git diff origin/' + rule.branch + '~1..origin/' + rule.branch + '`、`git log` 或按合并请求链接查看 diff），再按本工作流步骤完成审查。',
    '',
  ];
  if (repoName) lines.splice(2, 0, `- 仓库名称：${repoName}`);
  return lines.join('\n');
}

export function prepareReviewWorkflow({ workflowDir, aiWorkflowRoot, contextText = '', now = Date.now } = {}) {
  const src = String(workflowDir || '');
  if (!src || !fs.existsSync(src)) return { error: 'no-workflow' };
  const hash = crypto.createHash('sha1').update(`${src}|${contextText}|${now}`).digest('hex').slice(0, 6);
  const id = `${stampOf(typeof now === 'function' ? now() : now)}_${hash}`;
  const destRoot = path.join(String(aiWorkflowRoot || ''), id);
  const wfDir = path.join(destRoot, path.basename(src));
  try {
    copyTree(src, wfDir);
    if (contextText) {
      const first = listMdSorted(wfDir)[0];
      if (first) {
        const fp = path.join(wfDir, first);
        const old = fs.readFileSync(fp, 'utf8');
        fs.writeFileSync(fp, `${contextText}\n\n${old}`, 'utf8');
      }
    }
  } catch (e) {
    return { error: 'prepare-failed', message: String((e && e.message) || e).slice(0, 200) };
  }
  return { parentDir: destRoot, dir: wfDir, name: path.basename(wfDir) };
}

function fillTemplate(text, vars) {
  let out = String(text || '');
  for (const [k, v] of Object.entries(vars || {})) out = out.split(`{{${k}}}`).join(String(v == null ? '' : v));
  return out;
}

function loadFixTemplate(appDir) {
  try { return fs.readFileSync(path.join(String(appDir || process.cwd()), 'config', 'pipeline', 'review-fix-prompt-template.md'), 'utf8'); } catch { return ''; }
}

export function buildFixTaskPrompt({ appDir, rule, item, kind, comments = [], repoName = '' }) {
  const kindLabel = kind === 'conflict' ? '冲突' : 'Review 意见';
  let details = '';
  if (kind === 'conflict') {
    const lines = [
      `- 合并请求 #${item.number}（源分支 ${item.sourceBranch}）与目标分支 ${rule.branch} 存在合并冲突。`,
      `- 请合入目标分支 ${rule.branch} 的最新代码并解决冲突，保留双方合理改动。`,
    ];
    if (item.title) lines.unshift(`- 标题：${item.title}`);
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
  const us = `${repoName || path.basename(String(rule.repoDir || ''))}@${rule.branch}#${item.number}`;
  const vars = {
    us,
    codeDir: String(rule.repoDir || '').replace(/\\/g, '/'),
    baseBranch: rule.branch,
    sourceBranch: item.sourceBranch || '',
    mergeUrl: item.url || '',
    kindLabel,
    details,
  };
  const template = loadFixTemplate(appDir);
  if (template.trim()) return fillTemplate(template, vars);
  return [
    '# 代码修复任务',
    '',
    `- 代码仓：${vars.codeDir}`,
    `- 源分支：${vars.sourceBranch}`,
    `- 目标分支：${vars.baseBranch}`,
    `- 合并请求：${vars.mergeUrl || '（无）'}`,
    `- 修复类型：${kindLabel}`,
    '',
    details,
    '',
    '完成后提交并 push 到原源分支，不要合并合并请求。',
  ].join('\n');
}

function mrUrlOf(remote, number) {
  if (!remote || !number) return '';
  if (remote.provider === 'github') return `${remote.protocol}//${remote.host}/${remote.owner}/${remote.repo}/pull/${number}`;
  if (remote.provider === 'gitlab') return `${remote.protocol}//${remote.host}/${remote.repoPath}/-/merge_requests/${number}`;
  return `${remote.protocol}//${remote.host}/${remote.owner}/${remote.repo}/pulls/${number}`;
}

function commentCtxOf({ remote, item, url }) {
  return {
    provider: remote.provider,
    host: remote.host,
    protocol: remote.protocol,
    owner: remote.owner,
    repo: remote.repo,
    repoPath: remote.repoPath,
    number: String(item.number || ''),
    token: resolveProviderToken(remote.provider),
    base: item.targetBranch || '',
    branch: item.sourceBranch || '',
    mergeUrl: url,
  };
}

export function createReviewMergeScanner({
  store, scheduler, appDir = process.cwd(), workflowsDir = '', aiWorkflowRoot = '',
  reviewerRoot = '', fetchFn = globalThis.fetch, logger = console, now = Date.now,
  language = '', runGit = remoteTest.runGit, resolveRemote = resolveRepoRemote,
  listMergeRequests = defaultListMergeRequests, listComments = defaultListReviewComments,
  createTaskFromInput = defaultCreateTaskFromInput, forceToken = null,
} = {}) {
  const running = new Set();

  function langOf() { return language || getLocale() || 'zh-CN'; }

  async function createAndRun(input) {
    const created = await createTaskFromInput({
      store: scheduler.store, engine: scheduler.engine, queue: scheduler.queue, input, meta: {},
    });
    if (!created || created.error) return { ok: false, error: (created && created.error) || 'create-failed' };
    const taskId = created.task.id;
    let run = null;
    try { run = await scheduler.engine.manualRun(taskId); } catch (e) { run = { error: String((e && e.message) || e) }; }
    if (run && run.error) {
      try { scheduler.store.deleteTask?.(taskId); } catch { /* ignore */ }
      return { ok: false, error: run.error, taskId };
    }
    const jobId = (run && run.job && run.job.jobId) || (run && run.jobId) || '';
    return { ok: true, taskId, jobId };
  }

  async function enqueueReview({ rule, remote, item, repoName }) {
    const wfSrc = findReviewWorkflowDir({ workflowsDir, appDir, language: langOf() });
    if (!wfSrc) return { ok: false, error: 'no-review-workflow' };
    const contextText = buildMergedIssueContext({ rule, repoName, item });
    const wf = prepareReviewWorkflow({ workflowDir: wfSrc, aiWorkflowRoot, contextText, now });
    if (wf.error) return { ok: false, error: wf.error };
    const input = {
      name: t('reviewMerge.task_review', { repo: repoName || path.basename(rule.repoDir), branch: rule.branch, number: item.number }),
      type: 'ai',
      once: true,
      enabled: true,
      runCwd: rule.repoDir,
      ...(rule.reviewAgent ? { agentId: rule.reviewAgent } : {}),
      ai: { workflowDir: wf.dir },
      schedule: { mode: 'interval', interval: { every: 365, unit: 'day' } },
      uniqueKey: `reviewmerge:review:${rule.id}:${item.number}`,
      maxRunMilliSecond: 2 * 60 * 60 * 1000,
    };
    return createAndRun(input);
  }

  async function enqueueFix({ rule, item, kind, comments = [], repoName }) {
    const prompt = buildFixTaskPrompt({ appDir, rule, item, kind, comments, repoName });
    const signature = kind === 'conflict'
      ? `conflict:${item.sourceSha || ''}`
      : `review:${comments.map((c) => c.id).join(',')}`;
    const hash = crypto.createHash('sha1').update(signature).digest('hex').slice(0, 10);
    const input = {
      name: t(kind === 'conflict' ? 'reviewMerge.task_conflict' : 'reviewMerge.task_comment', {
        repo: repoName || path.basename(rule.repoDir), branch: rule.branch, number: item.number,
      }),
      type: 'ai',
      once: true,
      enabled: true,
      runCwd: rule.repoDir,
      ...(rule.fixAgent ? { agentId: rule.fixAgent } : {}),
      ai: { source: 'prompt', prompt },
      schedule: { mode: 'interval', interval: { every: 365, unit: 'day' } },
      uniqueKey: `reviewmerge:${kind}:${rule.id}:${item.number}:${hash}`,
      maxRunMilliSecond: 60 * 60 * 1000,
    };
    return createAndRun(input);
  }

  async function scanRule(rule) {
    if (!rule || !rule.id) return { ok: false, error: 'bad-rule' };
    if (running.has(rule.id)) return { ok: true, skipped: true, reason: 'running' };
    running.add(rule.id);
    const at = now();
    const state = store.readState(rule.id);
    try {
      const rr = await resolveRemote({ repoDir: rule.repoDir, run: runGit });
      if (!rr || rr.error || !rr.remote) {
        state.lastError = `remote:${(rr && rr.error) || 'failed'}`;
        state.lastScanAt = at;
        store.writeState(rule.id, state);
        return { ok: false, error: state.lastError };
      }
      const remote = rr.remote;
      const repoName = remote.repo || path.basename(String(rule.repoDir || ''));
      const listed = await listMergeRequests({
        remote, branch: rule.branch, fetchFn, token: forceToken, logger,
      });
      if (!listed || listed.error) {
        state.lastError = `list:${(listed && listed.error) || 'failed'}${listed && listed.message ? `:${listed.message}` : ''}`;
        state.lastScanAt = at;
        store.writeState(rule.id, state);
        return { ok: false, error: state.lastError };
      }
      const items = Array.isArray(listed.items) ? listed.items : [];
      let scheduled = 0;
      const errors = [];
      for (const item of items) {
        const url = item.url || mrUrlOf(remote, item.number);
        const mrKey = item.key || `${remote.provider}:${item.number}`;
        item.url = url;

        if (item.state === 'merged') {
          if (state.seenMerged.includes(mrKey)) continue;
          if (!rule.checks.review) { state.seenMerged = markSeen(state.seenMerged, mrKey); continue; }
          const r = await enqueueReview({ rule, remote, item, repoName });
          if (r.ok) {
            state.seenMerged = markSeen(state.seenMerged, mrKey);
            scheduled += 1;
          } else {
            errors.push(`review:${item.number}:${r.error}`);
          }
          pushRecord(state, {
            at, kind: 'review', mrKey, number: item.number, title: item.title, url, state: 'merged',
            taskId: r.taskId || '', jobId: r.jobId || '', error: r.ok ? '' : (r.error || 'failed'),
          });
          continue;
        }

        if (item.state !== 'open') continue;

        if (rule.checks.conflict && item.conflict === true && item.sourceBranch) {
          const handled = state.handledConflicts[mrKey];
          const sha = item.sourceSha || '1';
          if (handled !== sha) {
            const r = await enqueueFix({ rule, item, kind: 'conflict', comments: [], repoName });
            if (r.ok) {
              state.handledConflicts[mrKey] = sha;
              scheduled += 1;
            } else {
              errors.push(`conflict:${item.number}:${r.error}`);
            }
            pushRecord(state, {
              at, kind: 'conflict', mrKey, number: item.number, title: item.title, url, state: 'open',
              taskId: r.taskId || '', jobId: r.jobId || '', error: r.ok ? '' : (r.error || 'failed'),
            });
          }
        }

        if (rule.checks.comments && url) {
          try {
            const ctx = commentCtxOf({ remote, item, url });
            const res = await listComments({ root: reviewerRoot || appDir, mergeUrl: url, ctx: { ...ctx, fetch: fetchFn }, logger });
            const list = Array.isArray(res?.items) ? res.items : [];
            const handled = new Set(Array.isArray(state.handledComments[mrKey]) ? state.handledComments[mrKey] : []);
            const fresh = list.filter((c) => c && c.id && !handled.has(String(c.id)));
            if (fresh.length) {
              const r = await enqueueFix({ rule, item, kind: 'review', comments: fresh, repoName });
              if (r.ok) {
                state.handledComments[mrKey] = Array.from(handled).concat(fresh.map((c) => String(c.id))).slice(-200);
                scheduled += 1;
              } else {
                errors.push(`comments:${item.number}:${r.error}`);
              }
              pushRecord(state, {
                at, kind: 'comment', mrKey, number: item.number, title: item.title, url, state: 'open',
                taskId: r.taskId || '', jobId: r.jobId || '', error: r.ok ? '' : (r.error || 'failed'),
              });
            }
          } catch (e) {
            errors.push(`comments:${item.number}:${(e && (e.code || e.message)) || e}`);
          }
        }
      }
      state.lastScanAt = at;
      state.lastError = errors.length ? errors.join('; ').slice(0, 800) : '';
      store.writeState(rule.id, state);
      return { ok: true, scheduled, errors, lastScanAt: at };
    } finally {
      running.delete(rule.id);
    }
  }

  async function scanAll({ force = false, id = '' } = {}) {
    const at = now();
    const rules = store.listRules().filter((r) => r && r.enabled);
    const results = [];
    for (const rule of rules) {
      if (id && rule.id !== id) continue;
      if (!force) {
        const st = store.readState(rule.id);
        const due = !st.lastScanAt || at - st.lastScanAt >= Math.max(1, Number(rule.pollSec) || 60) * 1000;
        if (!due) { results.push({ id: rule.id, skipped: true, reason: 'interval' }); continue; }
      }
      const r = await scanRule(rule);
      results.push({ id: rule.id, ...r });
    }
    return { ok: true, results };
  }

  return { scanRule, scanAll };
}
