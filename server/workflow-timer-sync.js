import { readTimerWorkflows, timerWorkflowToTask, timerWorkflowTaskId } from './workflow-timer.js';

// 把 workflows_timer 里带【Every：…】的周期工作流同步成调度器的周期 AI 任务：
// - 用稳定 task id（按工作流 id 哈希）；不存在则建、存在则刷新提示词/周期（保留用户启停）。
// 只处理周期；一次性 Timer 暂不在此接线。失败不应影响启动（调用方需 try/catch）。
export function syncTimerWorkflowTasks({ dir, store, logger = console, port = '' } = {}) {
  if (!dir || !store) return { created: 0, updated: 0, skipped: 0 };
  let created = 0;
  let updated = 0;
  let skipped = 0;
  let list = [];
  try { list = readTimerWorkflows(dir, logger); } catch (e) { logger?.warn?.('timer workflow read failed', (e && e.message) || e); return { created, updated, skipped }; }
  for (const wf of list) {
    // 带随附脚本的周期检查工作流：直接跑脚本（不喂 AI）。
    const script = Array.isArray(wf.bundledScripts) && wf.bundledScripts[0];
    if (script && (wf.interval || wf.daily || wf.weekly || wf.monthly)) {
      const id = timerWorkflowTaskId(wf);
      const schedule = wf.interval
        ? { mode: 'interval', interval: { every: wf.interval.every, unit: wf.interval.unit } }
        : { mode: 'daily', daily: { at: (wf.daily || wf.weekly || wf.monthly).at, weekdays: (wf.weekly && wf.weekly.weekdays) || [] } };
      const input = {
        name: wf.label || wf.id || 'timer check',
        enabled: true, type: 'shell', noAi: true,
        command: `"${process.execPath}" "${script}"${port ? ` --port=${port}` : ''}`,
        schedule, uniqueKey: 'wftimer:' + wf.id,
      };
      const existing = store.getTask(id);
      if (!existing) {
        const r = store.ensureTask(id, input);
        if (r && !r.error) created += 1;
        else logger?.warn?.('timer check task create failed', (r && r.error) || 'unknown');
      } else {
        store.updateTask(id, { name: input.name, type: 'shell', noAi: true, command: input.command, schedule: input.schedule, uniqueKey: input.uniqueKey });
        updated += 1;
      }
      continue;
    }
    const m = timerWorkflowToTask(wf);
    if (!m) { skipped += 1; continue; }
    const existing = store.getTask(m.id);
    if (!existing) {
      const r = store.ensureTask(m.id, m.input);
      if (r && !r.error) created += 1;
      else logger?.warn?.('timer workflow task create failed', (r && r.error) || 'unknown');
    } else {
      store.updateTask(m.id, {
        name: m.input.name,
        ai: m.input.ai,
        schedule: m.input.schedule,
        uniqueKey: m.input.uniqueKey,
      });
      updated += 1;
    }
  }
  return { created, updated, skipped };
}
