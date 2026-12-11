import fs from 'node:fs';
import path from 'node:path';
import { createPipelineRegistry } from './pipeline-store.js';
import { readEffectiveTemplate, writeCustomTemplate, resetCustomTemplate } from './us-prompt.js';
import { resetBaseline } from './us-state.js';
import { US_RE, listUsDirs } from './us-detect.js';
import { detectDocDefaults } from './doc-defaults.js';
import { fetchCodeRepo } from './code-repo-fetch.js';
import { createSolutionWatch } from './solution-watch.js';
import { docHeadOf, writeMonitorState } from './us-monitor-state.js';
import { ensureDocsAgents, docsRepoRootOf } from '../docs-agents.js';
import { t } from '../i18n.js';

const LOG_FILES = new Set(['ai.log', 'test.log', 'build.log', 'package.log']);
const JOB_RE = /^j_[A-Za-z0-9]+$/;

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
      if (total > limit) {
        reject(new Error('body too large'));
        req.destroy();
        return;
      }
      chunks.push(c);
    });
    req.on('end', () => {
      try { resolve(chunks.length ? JSON.parse(Buffer.concat(chunks).toString('utf8')) : {}); } catch (e) { reject(e); }
    });
    req.on('error', reject);
  });
}

function inside(base, target) {
  const rel = path.relative(base, target);
  return rel === '' || (!rel.startsWith('..') && !path.isAbsolute(rel));
}

// 合法的方案引用：US000001-... 或 F0001-特性/US000001-...（最多两级）。
function isUsRef(v) {
  const parts = String(v || '').split('/');
  if (!parts.length || parts.length > 2) return false;
  const base = parts[parts.length - 1];
  if (!US_RE.test(base)) return false;
  if (parts.length === 2 && !/^F\d{4}-/i.test(parts[0])) return false;
  return true;
}

export function createPipelineMount({
  dir, docsState = () => ({}), scheduler, logger = console, templateFile = '',
  runDirFor = (jobId) => scheduler.store.runDirFor('auto_docs_update', jobId),
}) {
  // 多流水线：注册表管理列表 + 活动流水线；config/state 按活动流水线取（各自独立目录存储）。
  const reg = createPipelineRegistry({ dir, logger });
  const activeId = () => reg.read().activeId;
  const config = {
    read: () => reg.configStore(activeId()).read(),
    write: (c) => reg.configStore(activeId()).write(c),
  };
  const state = {
    read: () => reg.stateStore(activeId()).read(),
    write: (s) => reg.stateStore(activeId()).write(s),
  };
  const activeSolutionDir = () => String((reg.active() || {}).solutionDir || '').trim();
  // 活动流水线配了自己的方案目录就优先用它；否则回落到全局选中的方案目录。
  const pipelineDocsState = () => {
    const sol = activeSolutionDir();
    if (sol) return { solution: { selected: true, path: sol } };
    return docsState() || {};
  };
  const watch = createSolutionWatch({ configStore: config, stateStore: state, docsState: pipelineDocsState, scheduler, logger });

  // 每个流水线一个「每 15 秒」检查任务：保存配置/开启监控时生成并持久化到定时任务；关闭时停用。
  function checkTaskIdOf(id) { return 'pcheck_' + String(id || '').replace(/[^A-Za-z0-9_]/g, '_').slice(0, 40); }
  function syncCheckTask(enabled) {
    const store = scheduler?.store;
    if (!store) return;
    const id = activeId();
    const entry = reg.get(id) || {};
    const tid = checkTaskIdOf(id);
    const input = {
      name: t('pipeline.check_task_name', { name: entry.name || id }),
      enabled: Boolean(enabled),
      type: 'ai',
      ai: { source: 'prompt', prompt: t('pipeline.check_task_prompt') },
      schedule: { mode: 'interval', interval: { every: 15, unit: 'second' } },
      uniqueKey: 'pcheck:' + id,
    };
    if (!store.getTask(tid)) store.ensureTask(tid, input);
    store.updateTask(tid, { enabled: input.enabled, name: input.name, ai: input.ai, schedule: input.schedule, uniqueKey: input.uniqueKey });
    scheduler.engine?.refreshAll?.();
  }

  async function resetWatchBaseline() {
    const ds = pipelineDocsState();
    const solutionDir = ds.solution?.selected ? String(ds.solution.path || '').trim() : '';
    if (!solutionDir || !fs.existsSync(solutionDir)) return;
    state.write(resetBaseline(solutionDir, listUsDirs(solutionDir)));
    // 同时把当前文档仓 HEAD 记为监控基线，后续只处理该提交之后的变化。
    try {
      const head = await docHeadOf(solutionDir);
      if (head) writeMonitorState(solutionDir, { commit: head });
    } catch { /* best-effort */ }
  }

  async function mount(req, res) {
    const url = new URL(req.url, 'http://localhost');
    try {
      if (url.pathname === '/api/pipeline/defaults' && req.method === 'GET') {
        const root = String(url.searchParams.get('root') || '').trim();
        if (!root) return sendJson(res, 400, { error: 'bad-root' });
        const create = url.searchParams.get('create') === '1';
        const r = detectDocDefaults(root, { create });
        if (create && !r.error) r.agents = ensureDocsAgents(docsRepoRootOf(root));
        return sendJson(res, r.error ? 400 : 200, r);
      }
      if (url.pathname === '/api/pipeline/code-repo/fetch' && req.method === 'POST') {
        const body = await readBody(req);
        const base = String(body?.base || '').trim();
        if (!base) return sendJson(res, 400, { error: 'bad-base', message: 'base is required' });
        if (!fs.existsSync(base) || !fs.statSync(base).isDirectory()) {
          return sendJson(res, 404, { error: 'not-found', message: 'base directory not found' });
        }
        const r = await fetchCodeRepo(base, {
          url: body?.url,
          layout: body?.layout,
          logger,
        });
        return sendJson(res, r.ok ? 200 : 400, r);
      }
      if (url.pathname === '/api/pipeline/config' && req.method === 'GET') {
        return sendJson(res, 200, config.read());
      }
      if (url.pathname === '/api/pipeline/config' && req.method === 'POST') {
        const body = await readBody(req);
        // 活动流水线可同时更新名称/方案目录（存到注册表），其余字段落到该仓的 config。
        if (body && body.solutionDir !== undefined && reg.findByDir(body.solutionDir, activeId())) {
          return sendJson(res, 409, { error: 'duplicate-dir' });
        }
        if (body && (body.name !== undefined || body.solutionDir !== undefined || body.codeDir !== undefined)) {
          reg.update(activeId(), { name: body.name, solutionDir: body.solutionDir, codeDir: body.codeDir });
        }
        const before = config.read();
        const next = config.write({ ...before, ...body });
        if (!before.autoDev && next.autoDev) await resetWatchBaseline();
        watch.sync();
        syncCheckTask(Boolean(next.watch && next.autoDev));
        return sendJson(res, 200, next);
      }
      if (url.pathname === '/api/pipeline/prompt' && req.method === 'GET') {
        const { template, isDefault } = readEffectiveTemplate({ dir, templateFile });
        return sendJson(res, 200, { template, isDefault });
      }
      if (url.pathname === '/api/pipeline/prompt' && req.method === 'POST') {
        const body = await readBody(req);
        writeCustomTemplate(dir, body?.template);
        const { template, isDefault } = readEffectiveTemplate({ dir, templateFile });
        return sendJson(res, 200, { template, isDefault });
      }
      if (url.pathname === '/api/pipeline/prompt/reset' && req.method === 'POST') {
        resetCustomTemplate(dir);
        const { template, isDefault } = readEffectiveTemplate({ dir, templateFile });
        return sendJson(res, 200, { template, isDefault });
      }
      if (url.pathname === '/api/pipeline/watch' && req.method === 'GET') {
        return sendJson(res, 200, watch.status());
      }
      if (url.pathname === '/api/pipeline/state' && req.method === 'GET') {
        const s = state.read();
        return sendJson(res, 200, { solutionDir: s.solutionDir, items: s.items, baseline: s.baseline, revs: s.revs });
      }
      if (url.pathname === '/api/pipeline/watch' && req.method === 'POST') {
        const body = await readBody(req);
        const cfg = config.read();
        if (body.enabled === false) {
          const next = config.write({ ...cfg, watch: false });
          watch.stop();
          syncCheckTask(false);
          return sendJson(res, 200, { ...watch.status(), config: next });
        }
        // 启动监控：同时开启自动编码，并把当前已有方案记为基线（只处理之后新增/变更的方案）。
        const next = config.write({ ...cfg, autoDev: true, watch: true });
        await resetWatchBaseline();
        watch.start();
        await watch.scan();
        syncCheckTask(true);
        return sendJson(res, 200, { ...watch.status(), config: next });
      }
      if (url.pathname === '/api/pipeline/retry' && req.method === 'POST') {
        const body = await readBody(req);
        const us = String(body.us || '');
        if (!isUsRef(us)) return sendJson(res, 400, { error: 'bad-us' });
        const current = state.read();
        if (!current.items[us]) return sendJson(res, 404, { error: 'not-found' });
        current.items[us].status = 'pending';
        current.items[us].error = null;
        state.write(current);
        if (config.read().autoDev && scheduler?.engine?.manualRun) await scheduler.engine.manualRun('auto_docs_update');
        return sendJson(res, 200, { ok: true });
      }
      if (url.pathname === '/api/pipeline/logs' && req.method === 'GET') {
        const jobId = String(url.searchParams.get('jobId') || '');
        const us = String(url.searchParams.get('us') || '');
        const file = String(url.searchParams.get('file') || '');
        if (!JOB_RE.test(jobId) || !isUsRef(us) || !LOG_FILES.has(file)) return sendJson(res, 400, { error: 'bad-args' });
        const runDir = path.resolve(runDirFor(jobId));
        const target = path.resolve(runDir, 'us', us, file);
        if (!inside(runDir, target) || !fs.existsSync(target)) return sendJson(res, 404, { error: 'not-found' });
        res.writeHead(200, { 'Content-Type': 'text/plain; charset=utf-8', 'Cache-Control': 'no-store' });
        return res.end(fs.readFileSync(target, 'utf8'));
      }
      // —— 多流水线（多代码仓）管理 ——
      if (url.pathname === '/api/pipeline/pipelines' && req.method === 'GET') {
        const data = reg.read();
        const pipelines = data.pipelines.map((p) => ({ ...p, config: reg.configStore(p.id).read() }));
        return sendJson(res, 200, { activeId: data.activeId, pipelines });
      }
      if (url.pathname === '/api/pipeline/pipelines' && req.method === 'POST') {
        const body = await readBody(req);
        if (body?.solutionDir !== undefined && reg.findByDir(body.solutionDir, null)) {
          return sendJson(res, 409, { error: 'duplicate-dir' });
        }
        const entry = reg.add({ name: body?.name, solutionDir: body?.solutionDir, codeDir: body?.codeDir });
        return sendJson(res, 200, { ok: true, pipeline: entry, ...reg.read() });
      }
      if (url.pathname === '/api/pipeline/pipelines/update' && req.method === 'POST') {
        const body = await readBody(req);
        const id = String(body?.id || '');
        if (body?.solutionDir !== undefined && reg.findByDir(body.solutionDir, id)) {
          return sendJson(res, 409, { error: 'duplicate-dir' });
        }
        const entry = reg.update(id, { name: body?.name, solutionDir: body?.solutionDir, codeDir: body?.codeDir });
        if (!entry) return sendJson(res, 404, { error: 'not-found' });
        return sendJson(res, 200, { ok: true, pipeline: entry, ...reg.read() });
      }
      if (url.pathname === '/api/pipeline/pipelines/remove' && req.method === 'POST') {
        const body = await readBody(req);
        const r = reg.remove(String(body?.id || ''));
        if (!r.ok) return sendJson(res, (r.error === 'last-one' || r.error === 'default-protected') ? 400 : 404, r);
        watch.stop();
        const cfg = config.read();
        if (cfg.watch && cfg.autoDev) { await resetWatchBaseline(); watch.start(); }
        return sendJson(res, 200, { ok: true, ...reg.read() });
      }
      if (url.pathname === '/api/pipeline/active' && req.method === 'POST') {
        const body = await readBody(req);
        const id = reg.setActive(String(body?.id || ''));
        if (!id) return sendJson(res, 404, { error: 'not-found' });
        // 切「活动仓」：先停旧监控；需要时按新仓配置重新开启并立即扫一次（作业照旧入任务队列）。
        watch.stop();
        if (body?.enabled === true) {
          const next = config.write({ ...config.read(), autoDev: true, watch: true });
          await resetWatchBaseline();
          watch.start();
          await watch.scan();
          return sendJson(res, 200, { activeId: id, config: next, ...watch.status(), ...reg.read() });
        }
        const cfg = config.read();
        if (cfg.watch && cfg.autoDev) { await resetWatchBaseline(); watch.start(); }
        return sendJson(res, 200, { activeId: id, config: cfg, ...watch.status(), ...reg.read() });
      }
      return sendJson(res, 404, { error: 'not-found' });
    } catch (e) {
      logger?.error?.('pipeline http', e);
      return sendJson(res, 500, { error: 'internal', message: String(e?.message || e) });
    }
  }

  mount.watch = watch;
  mount.syncWatch = () => watch.sync();
  return mount;
}
