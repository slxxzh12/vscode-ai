import { readTimerWorkflows, timerWorkflowToTask } from './workflow-timer.js';

// 把 workflows_timer 里带【Every：…】的周期工作流同步成调度器的周期 AI 任务：
// - 用稳定 task id（按工作流 id 哈希）；不存在则建、存在则刷新提示词/周期（保留用户启停）。
// 只处理周期；一次性 Timer 暂不在此接线。失败不应影响启动（调用方需 try/catch）。
export function syncTimerWorkflowTasks({ dir, store, logger = console } = {}) {
  if (!dir || !store) return { created: 0, updated: 0, skipped: 0 };
  let created = 0;
  let updated = 0;
  let skipped = 0;
  let list = [];
  try { list = readTimerWorkflows(dir, logger); } catch (e) { logger?.warn?.('timer workflow read failed', (e && e.message) || e); return { created, updated, skipped }; }
  for (const wf of list) {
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
