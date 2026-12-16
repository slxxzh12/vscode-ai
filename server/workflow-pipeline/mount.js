import fs from 'node:fs';
import path from 'node:path';
import { createPipelineRegistry } from '../pipeline/pipeline-store.js';
import { detectDocDefaults } from '../pipeline/doc-defaults.js';
import { fetchCodeRepo } from '../pipeline/code-repo-fetch.js';
import { ensureDocsAgents, docsRepoRootOf } from '../docs-agents.js';
import { writeOffset, commitOffset } from './detect.js';
import { resetBaseline, markInterrupted } from './state.js';
import { createSubtaskWorkflow, pruneSubtasks, findCodegenWorkflow } from './subtask.js';
import { hashPartition } from '../scheduler/queue/partition.js';
import { parseTitleMarkers } from '../scheduler/trace-id.js';
import { DEFAULT_US_CONFIG } from '../pipeline/us-config.js';
import { t } from '../i18n.js';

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

function checkTaskId(id) { return 'wpc_' + String(id || '').replace(/[^A-Za-z0-9_]/g, '_').slice(0, 40); }

// 任务名带上方案名（US 目录名最后一级，含编号与名称），便于在任务队列里区分不同方案。
function codegenTaskName(id, us) {
  const seg = String(us || '').replace(/\\/g, '/').replace(/\/+$/, '').split('/').filter(Boolean).pop() || '';
  return seg ? t('pipeline.codegen_task_name_us', { id, us: seg }) : t('pipeline.codegen_task_name', { id });
}

function localYmd(d = new Date()) {
  const p = (n) => String(n).padStart(2, '0');
  return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())}`;
}

export function createWorkflowPipelineMount({
  dir, registry = createPipelineRegistry({ dir }), scheduler, stateFor, workflowsDir,
  resolveBranchUser = () => '', logger = console, today = () => localYmd(),
}) {
  const activeId = () => registry.read().activeId;
  const config = {
    read: () => registry.configStore(activeId()).read(),
    write: (c) => registry.configStore(activeId()).write(c),
  };

  const subtaskRoot = workflowsDir ? path.join(path.dirname(workflowsDir), 'workflows_timer_subtask') : '';

  function ensureCodegenTask(id, c) {
    const store = scheduler.store;
    const tid = checkTaskId(id);
    const input = {
      name: codegenTaskName(id, c.us),
      enabled: true, once: true, type: 'codegen',
      codegen: {
        id, us: c.us, docsDir: c.docsDir, codeDir: c.codeDir,
        base: c.base || 'master', autoMerge: c.autoMerge !== false, gateCheck: !!c.gateCheck, agent: c.agent || '',
        provider: c.provider || 'auto', deliveryFrom: c.deliveryFrom || DEFAULT_US_CONFIG.deliveryFrom,
        subtaskDir: c.subtaskDir || '',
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
          if (r.job?.jobId) { s.items[us].lastJobId = r.job.jobId; enqueuedAny = true; }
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
    if (!us || !docsDir || !codeDir) return { error: 'bad-args' };
    const sourceWorkflowDir = findCodegenWorkflow(workflowsDir)?.dir || '';
    const sub = createSubtaskWorkflow({
      subtaskRoot, sourceWorkflowDir, repoId: id, us, docsDir, codeDir, base: cfg.baseBranch || 'master',
    });
    if (sub.error) return { error: sub.error, message: sub.message };
    // 同仓串行：分区按「代码仓路径」固定，跨仓不同分区可并行；同一方案稳定一个 uniqueKey 去重。
    const normPath = (p) => path.resolve(String(p || '')).replace(/\\/g, '/').replace(/\/+$/, '').toLowerCase();
    const partitionCount = await scheduler.queue.partitionCount();
    const partitionId = hashPartition(scheduler.queue.topic, `repo:${normPath(codeDir)}`, partitionCount);
    const uniqueKey = `${normPath(docsDir)}#${String(us).trim()}`;
    const task = ensureCodegenTask(id, {
      us, docsDir, codeDir,
      base: cfg.baseBranch, autoMerge: cfg.autoMerge, gateCheck: cfg.gateCheck, agent: cfg.agent,
      provider: cfg.gitProvider || 'auto', deliveryFrom: cfg.deliveryFrom || DEFAULT_US_CONFIG.deliveryFrom,
      uniqueKey, partitionId, subtaskDir: sub.dir,
    });
    // 方案标题里的【Timer：YYYYMMDDHHmm[ss]】作为延迟入队时间：到点前作业不被领取。
    const timerAt = Number(parseTitleMarkers(us).timerAt) > 0 ? Number(parseTitleMarkers(us).timerAt) : 0;
    const delayed = timerAt > Date.now();
    const enq = await scheduler.queue.enqueueTask({ ...task, partitionId }, {
      trigger: 'pipeline',
      ...(delayed ? { scheduledAt: timerAt, notBefore: timerAt } : {}),
    });
    const deduped = !!(enq && enq.error === 'unique-conflict');
    if (enq && enq.error && !deduped) return { error: enq.error };
    // 入队成功（含 uniqueKey 去重命中已有排队作业）后把状态置为 pending，避免 15s 扫描反复重复入队。
    try {
      const st = stateFor(id);
      const s = st.read();
      const prev = s.items[us] || {};
      s.items[us] = {
        ...prev,
        status: 'pending',
        error: prev.error || null,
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
    try { pruneSubtasks({ subtaskRoot }); } catch (e) { logger?.warn?.('subtask prune failed', (e && e.message) || e); }
    return {
      ok: true, deduped, job: enq && enq.job ? enq.job.jobId : null, subtask: sub.workflowId,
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
      if (p === '/api/pipeline/config' && req.method === 'GET') return sendJson(res, 200, config.read());
      if (p === '/api/pipeline/config' && req.method === 'POST') {
        const body = await readBody(req);
        if (body && (body.name !== undefined || body.solutionDir !== undefined || body.codeDir !== undefined)) {
          registry.update(activeId(), { name: body.name, solutionDir: body.solutionDir, codeDir: body.codeDir });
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
      if (p === '/api/pipeline/run' && req.method === 'POST') {
        const body = await readBody(req);
        const id = String(body?.id || activeId());
        const r = await enqueueRun({ id, us: String(body?.us || ''), head: String(body?.head || ''), baseline: body?.baseline === true });
        return sendJson(res, r.error ? 400 : 200, r);
      }
      if (p === '/api/pipeline/state' && req.method === 'GET') {
        const qid = String(url.searchParams.get('id') || '').trim();
        if (qid && !registry.get(qid)) return sendJson(res, 404, { error: 'not-found' });
        const store = stateFor(qid || activeId());
        const s = store.read();
        // 仅把「对应作业已不在活跃状态」的 running 项标记 interrupted；
        // 作业仍在排队/运行/待审时不能被状态轮询误判为中断
        for (const it of Object.values(s.items || {})) {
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
        const patch = { ...cfg, watch: on, ...(on ? { autoDev: true } : {}) };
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
        const entry = registry.add({ name: body?.name, solutionDir: body?.solutionDir, codeDir: body?.codeDir });
        return sendJson(res, 200, { ok: true, pipeline: entry, ...registry.read() });
      }
      if (p === '/api/pipeline/pipelines/update' && req.method === 'POST') {
        const body = await readBody(req);
        const id = String(body?.id || '');
        if (body?.solutionDir !== undefined && registry.findByDir(body.solutionDir, id)) return sendJson(res, 409, { error: 'duplicate-dir' });
        const entry = registry.update(id, { name: body?.name, solutionDir: body?.solutionDir, codeDir: body?.codeDir });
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
        if (body?.enabled === true) registry.configStore(id).write({ ...registry.configStore(id).read(), autoDev: true, watch: true });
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
