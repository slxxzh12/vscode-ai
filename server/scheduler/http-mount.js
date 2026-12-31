import fs from 'node:fs';
import path from 'node:path';
import { listAiCommands } from './ai-commands.js';
import { createTaskFromInput } from './task-create.js';
import { pickFile, pickFolder as defaultPickFolder } from '../native-dialog.js';
import { removeTaskTempInRoot, tempRootForSchedulerDir } from './temp-dir.js';
import { scanProjectSkills, scanProjectWorkflows, inferProjectRoot, scanTaskDirs, dirTaskIdentity, createDirTask, addTaskDir, readTaskDirs } from './dir-tasks.js';
import { getLocale } from '../i18n.js';
import { jobTaskIdsOf } from './task-job-ids.js';

const isDirPath = (p) => { try { return fs.statSync(p).isDirectory(); } catch { return false; } };

export function createSchedulerMount({ engine, store, queue, logger = console, pickFolder = defaultPickFolder, operatorOf = () => ({}), projectResolver = null, getMasterEnabled = () => true, setMasterEnabled = null }) {
  const sendJson = (res, status, obj) => {
    res.writeHead(status, { 'Content-Type': 'application/json; charset=utf-8' });
    res.end(JSON.stringify(obj));
  };
  const readBody = (req, limit = 1024 * 1024) => new Promise((resolve, reject) => {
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
  const withNext = async (task) => ({
    ...task,
    promptHash: store.promptHashOf ? store.promptHashOf(task) : '',
    nextRunAt: engine.nextRunAtOf(task.id),
    recentJobs: await queue.listJobs({ taskIds: jobTaskIdsOf(task), limit: 10 }),
  });
  const PAGE_SIZES = [50, 100, 200, 1000];
  const normPage = (v) => { const n = Math.trunc(Number(v)); return Number.isFinite(n) && n > 0 ? n : 1; };
  const normPageSize = (v) => { const n = Math.trunc(Number(v)); return PAGE_SIZES.includes(n) ? n : 50; };
  const savePrompt = async (task, meta) => {
    if (!task || task.type !== 'ai' || task.ai?.source !== 'prompt') return;
    const prompt = store.promptTextOf ? store.promptTextOf(task) : String(task.ai.prompt || '');
    try { await queue.recordPrompt(task.id, prompt, meta); } catch { /* 提示词历史写入失败不阻断任务保存 */ }
  };

  return async (req, res) => {
    const url = new URL(req.url, 'http://localhost');
    const p = url.pathname;
    try {
      if (p === '/api/scheduler/master-switch' && req.method === 'GET') {
        return sendJson(res, 200, { enabled: !!getMasterEnabled() });
      }
      if (p === '/api/scheduler/master-switch' && req.method === 'POST') {
        const body = await readBody(req);
        if (typeof body?.enabled !== 'boolean') return sendJson(res, 400, { error: 'enabled-required' });
        const out = typeof setMasterEnabled === 'function' ? await setMasterEnabled(body.enabled) : { enabled: body.enabled };
        return sendJson(res, 200, { ok: true, enabled: !!(out && out.enabled) });
      }
      if (p === '/api/scheduler/tasks' && req.method === 'GET') {
        const filter = String(url.searchParams.get('filter') || 'all');
        const pageSize = normPageSize(url.searchParams.get('pageSize'));
        // 定时任务列表只展示受管理的任务：workflows_timer 周期任务 + 目录定时任务（含 Timer 延时任务）；
        // 其他一次性任务（含周期任务派生的执行副本、一次性 AI 等）不进这里，去「任务队列」看执行。
        const source = url.searchParams.get('source');
        let all = store.listTasks();
        if (source === 'timer') {
          all = all.filter((t) => typeof t.uniqueKey === 'string' && (t.uniqueKey.startsWith('wftimer:') || t.uniqueKey.startsWith('dirtimer:')));
        } else {
          all = all.filter((t) => !t.once);
        }
        if (filter === 'once') all = all.filter((t) => !!t.once);
        else if (filter === 'recurring') all = all.filter((t) => !t.once);
        const total = all.length;
        const maxPage = Math.max(1, Math.ceil(total / pageSize));
        const page = Math.min(normPage(url.searchParams.get('page')), maxPage);
        const start = (page - 1) * pageSize;
        const pageTasks = all.slice(start, start + pageSize);
        return sendJson(res, 200, {
          tasks: await Promise.all(pageTasks.map(withNext)),
          total, page, pageSize, serverTime: Date.now(),
        });
      }
      if (p === '/api/scheduler/tasks' && req.method === 'POST') {
        const meta = operatorOf(req);
        const input = await readBody(req);
        const r = await createTaskFromInput({ store, engine, queue, input, meta });
        if (r.error) return sendJson(res, 400, { error: r.error });
        return sendJson(res, 200, { task: await withNext(r.task) });
      }
      if (p === '/api/scheduler/tasks/export' && req.method === 'GET') {
        return sendJson(res, 200, {
          format: 'devflow_scheduler_tasks',
          version: 1,
          exportedAt: Date.now(),
          tasks: store.listTasks(),
        });
      }
      if (p === '/api/scheduler/tasks/import-all' && req.method === 'POST') {
        const body = await readBody(req, 8 * 1024 * 1024);
        const tasks = Array.isArray(body?.tasks) ? body.tasks : (Array.isArray(body) ? body : []);
        const result = { imported: 0, updated: 0, failed: [] };
        const meta = operatorOf(req);
        for (const raw of tasks) {
          const input = { ...(raw || {}) };
          const id = typeof input.id === 'string' ? input.id : '';
          delete input.id;
          delete input.createdAt;
          delete input.updatedAt;
          try {
            if (id && store.getTask(id)) {
              let r = store.replaceTask(id, input, meta);
              if (r.error === 'dir-taken') r = store.replaceTask(id, { ...input, cwd: null }, meta);
              if (r.error) result.failed.push({ name: input.name || id, error: r.error });
              else result.updated += 1;
            } else {
              let r = store.createTask(input, meta);
              if (r.error === 'dir-taken') r = store.createTask({ ...input, cwd: null }, meta);
              if (r.error) result.failed.push({ name: input.name || id, error: r.error });
              else result.imported += 1;
            }
          } catch (e) {
            result.failed.push({ name: input.name || id, error: String(e && e.message || e) });
          }
        }
        engine.refreshAll();
        engine.notifyTasksChanged();
        return sendJson(res, 200, result);
      }
      if (p === '/api/scheduler/tasks/cleanup-once' && req.method === 'POST') {
        const preview = url.searchParams.get('preview') === '1';
        const body = await readBody(req).catch(() => ({}));
        const hasDays = body && body.days !== undefined && body.days !== null && body.days !== '';
        const days = hasDays ? Number(body.days) : null;
        if (days !== null && (!Number.isInteger(days) || days < 0 || days > 3650)) return sendJson(res, 400, { error: 'invalid-days' });
        if (days === 0) return sendJson(res, 200, preview ? { count: 0, days } : { deleted: 0, days, skipped: 'retention-off' });
        const cutoff = days === null ? null : Date.now() - days * 86400000;
        const targets = store.listTasks().filter((t) => {
          if (!t || !t.once) return false;
          const done = Number(t.completedAt) || Number(t.deleteAfter) || 0;
          if (done <= 0) return false;
          return cutoff === null || done <= cutoff;
        });
        if (preview) {
          return sendJson(res, 200, { count: targets.length, tasks: targets.map((t) => ({ id: t.id, name: t.name })) });
        }
        let deleted = 0;
        for (const t of targets) {
          try {
            try { await engine.stop(t.id); } catch { /* ignore */ }
            await queue.deleteTaskJobs(t.id);
            const r = store.deleteTask(t.id);
            if (!r || !r.error) {
              try { removeTaskTempInRoot({ tempRoot: tempRootForSchedulerDir(store.dir), taskId: t.id }); } catch { /* ignore */ }
              deleted += 1;
            }
          } catch {
            /* ignore single failure */
          }
        }
        engine.refreshAll();
        engine.notifyTasksChanged();
        return sendJson(res, 200, { deleted });
      }
      const m = p.match(/^\/api\/scheduler\/tasks\/([^/]+)(?:\/(run|stop|prompts))?$/);
      if (m) {
        const id = decodeURIComponent(m[1]);
        const action = m[2];
        if (action === 'prompts' && req.method === 'GET') {
          if (!store.getTask(id)) return sendJson(res, 404, { error: 'not-found' });
          const hash = String(url.searchParams.get('hash') || '');
          const prompts = await queue.listPrompts(id, 100);
          const matched = hash ? (prompts.find((x) => x.hash === hash) || await queue.getPromptByHash(id, hash)) : null;
          return sendJson(res, 200, {
            prompts, hash, activeId: matched?.id ?? prompts[0]?.id ?? null,
          });
        }
        if (action === 'run' && req.method === 'POST') {
          const body = await readBody(req).catch(() => ({}));
          const r = await engine.manualRun(id, {
            force: body?.force === true,
            fresh: body?.fresh === true,
          });
          if (r.error === 'not-found') return sendJson(res, 404, { error: 'not-found' });
          if (r.error) return sendJson(res, 409, { error: r.error });
          return sendJson(res, 200, { job: r.job });
        }
        if (action === 'stop' && req.method === 'POST') {
          return sendJson(res, 200, { ok: await engine.stop(id) });
        }
        if (!action && req.method === 'PUT') {
          const meta = operatorOf(req);
          const r = store.updateTask(id, await readBody(req), meta);
          if (r.error === 'not-found') return sendJson(res, 404, { error: 'not-found' });
          if (r.error) return sendJson(res, 400, { error: r.error });
          await savePrompt(r.task, meta);
          engine.reschedule(r.task);
          store.syncManifest(r.task.id);
          engine.notifyTasksChanged();
          return sendJson(res, 200, { task: await withNext(r.task) });
        }
        if (!action && req.method === 'DELETE') {
          const task = store.getTask(id);
          if (!task) return sendJson(res, 404, { error: 'not-found' });
          await engine.stop(id);
          await queue.deleteTaskJobs(id);
          const r = store.deleteTask(id);
          if (r.error) return sendJson(res, 404, { error: 'not-found' });
          try { removeTaskTempInRoot({ tempRoot: tempRootForSchedulerDir(store.dir), taskId: task.id }); } catch { /* ignore */ }
          engine.notifyTasksChanged();
          return sendJson(res, 200, { ok: true });
        }
      }
      if (p === '/api/scheduler/summary' && req.method === 'GET') {
        return sendJson(res, 200, await queue.summary());
      }
      if (p === '/api/scheduler/ai-commands' && req.method === 'GET') {
        return sendJson(res, 200, { commands: listAiCommands() });
      }
      if (p === '/api/scheduler/pick-file' && req.method === 'POST') {
        logger?.info?.('pick-file: dialog opened');
        const r = await pickFile();
        logger?.info?.('pick-file:', r.error || (r.path ? 'ok' : 'cancelled'));
        if (r.error) return sendJson(res, 200, { error: r.error, message: r.message || null });
        if (r.cancelled || !r.path) return sendJson(res, 200, { cancelled: true });
        let content = null;
        try { if (/\.md$/i.test(r.path)) content = fs.readFileSync(r.path, 'utf8').slice(0, 65536); } catch { /* ignore */ }
        return sendJson(res, 200, { path: r.path, content });
      }
      if (p === '/api/scheduler/pick-folder' && req.method === 'POST') {
        const r = await pickFolder();
        if (r.error) return sendJson(res, 200, { error: r.error, message: r.message || null });
        if (r.cancelled || !r.path) return sendJson(res, 200, { cancelled: true });
        return sendJson(res, 200, { path: r.path });
      }
      if (p === '/api/scheduler/scan-skills' && req.method === 'POST') {
        const body = await readBody(req);
        const dir = body && typeof body.dir === 'string' ? body.dir.trim() : '';
        if (!dir || !isDirPath(dir)) return sendJson(res, 400, { error: 'bad-dir' });
        const ctx = inferProjectRoot(dir);
        return sendJson(res, 200, {
          skills: scanProjectSkills(dir),
          workflows: scanProjectWorkflows(dir, { language: getLocale() }),
          projectRoot: ctx.root,
          inferred: ctx.inferred,
          focusSkill: ctx.focusSkill || '',
        });
      }
      if (p === '/api/scheduler/scan-workflows' && req.method === 'POST') {
        const body = await readBody(req);
        const dir = body && typeof body.dir === 'string' ? body.dir.trim() : '';
        if (!dir || !isDirPath(dir)) return sendJson(res, 400, { error: 'bad-dir' });
        return sendJson(res, 200, { workflows: scanProjectWorkflows(dir, { language: getLocale() }) });
      }
      if (p === '/api/scheduler/scan-task-dirs' && req.method === 'POST') {
        const body = await readBody(req);
        const dir = body && typeof body.dir === 'string' ? body.dir.trim() : '';
        if (!dir || !isDirPath(dir)) return sendJson(res, 400, { error: 'bad-dir' });
        const existingByKey = new Map();
        for (const t of store.listTasks()) {
          if (t && t.uniqueKey) existingByKey.set(t.uniqueKey, t);
        }
        const tasks = scanTaskDirs(dir, { now: Date.now() }).map((item) => {
          const existing = existingByKey.get(dirTaskIdentity(item.folder).uniqueKey) || null;
          return {
            ...item,
            existing: !!existing,
            existingTaskId: existing ? existing.id : null,
            completed: !!(existing && existing.once && Number(existing.completedAt) > 0),
          };
        });
        return sendJson(res, 200, { dir: path.resolve(dir), found: tasks.length, tasks });
      }
      if (p === '/api/scheduler/dir-task' && req.method === 'POST') {
        const body = await readBody(req);
        const meta = operatorOf(req);
        const r = createDirTask({
          dir: body && typeof body.dir === 'string' ? body.dir.trim() : '',
          name: body && typeof body.name === 'string' ? body.name : '',
          skills: Array.isArray(body && body.skills) ? body.skills : [],
          workflow: body && body.workflow && typeof body.workflow === 'object' ? body.workflow : null,
          workflowDir: body && typeof body.workflowDir === 'string' ? body.workflowDir : '',
          schedule: body && body.schedule,
          retentionMs: body && body.retentionMs,
          language: getLocale(),
          store,
          meta,
        });
        if (r.error) {
          const status = r.error === 'bad-dir' || r.error === 'bad-schedule' || r.error === 'name-required' ? 400 : 409;
          return sendJson(res, status, { error: r.error, message: r.message || null });
        }
        engine.reschedule(r.task);
        engine.notifyTasksChanged();
        return sendJson(res, 200, { task: await withNext(r.task), folder: r.folder, parentDir: r.parentDir, descriptionFile: r.descriptionFile, retentionMs: r.retentionMs || null, workflowDir: r.workflowDir || null });
      }
      if (p === '/api/scheduler/task-dirs' && req.method === 'GET') {
        return sendJson(res, 200, { dirs: readTaskDirs(store) });
      }
      if (p === '/api/scheduler/task-dirs' && req.method === 'POST') {
        const body = await readBody(req);
        const dir = body && typeof body.dir === 'string' ? body.dir.trim() : '';
        if (!dir || !isDirPath(dir)) return sendJson(res, 400, { error: 'bad-dir' });
        const meta = operatorOf(req);
        const folders = Array.isArray(body && body.folders) ? body.folders : undefined;
        const r = addTaskDir({ dir, folders, store, language: getLocale(), meta });
        if (r.error) return sendJson(res, 400, { error: r.error });
        if (r.changed) {
          engine.refreshAll();
          engine.notifyTasksChanged();
        }
        const { changed, ...out } = r;
        return sendJson(res, 200, out);
      }
      if (p === '/api/scheduler/import' && req.method === 'POST') {
        const body = await readBody(req);
        const dir = body && typeof body.dir === 'string' ? body.dir.trim() : '';
        if (!dir || !fs.existsSync(dir) || !fs.statSync(dir).isDirectory()) {
          return sendJson(res, 400, { error: 'bad-dir' });
        }
        const summary = store.importManifestDir(dir, operatorOf(req));
        engine.refreshAll();
        for (const t of store.listTasks()) store.syncManifest(t.id);
        engine.notifyTasksChanged();
        return sendJson(res, 200, summary);
      }
      return sendJson(res, 404, { error: 'not found' });
    } catch (err) {
      logger.error('scheduler http', err);
      return sendJson(res, 500, { error: 'internal', message: String(err && err.message || err) });
    }
  };
}
