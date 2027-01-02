import path from 'node:path';
import { readTimerWorkflows, timerWorkflowToTask, timerWorkflowTaskId } from './workflow-timer.js';
import { parseRetention } from './scheduler/retention.js';
import { RENAMED_WORKFLOW_DIRS } from './workflow-aliases.js';
import { normLang, resolveLangRoot } from './workflow-store.js';
import { tLang, getLocale } from './i18n.js';

const sameJson = (a, b) => JSON.stringify(a) === JSON.stringify(b);

// 把 workflows_timer 里带【Every：…】的周期工作流同步成调度器的周期 AI 任务：
// - 用稳定 task id（按工作流 id 哈希）；不存在则建、存在则刷新提示词/周期（保留用户启停）。
// 只处理周期；一次性 Timer 暂不在此接线。失败不应影响启动（调用方需 try/catch）。
// removeMissing=true 时，把「当前 workflows_timer 里已不存在」的定时任务定义从调度器里删掉
// （按 uniqueKey 前缀 wftimer: 识别，只删本模块管理的任务，不碰用户自建任务）。
// 这里只同步「任务定义」，作业仍由调度引擎按周期入队；本函数不直接执行任何任务。
export function syncTimerWorkflowTasks({ dir, store, logger = console, port = '', removeMissing = false, language = '' } = {}) {
  if (!dir || !store) return { created: 0, updated: 0, skipped: 0, removed: 0 };
  let created = 0;
  let updated = 0;
  let skipped = 0;
  let removed = 0;
  let list = [];
  const defaultLanguage = normLang(language) || normLang(getLocale()) || 'zh-CN';
  try {
    list = readTimerWorkflows(dir, logger, { language: defaultLanguage });
  } catch (e) {
    // 读取失败时绝不做删除（避免一时读不到就清空所有定时任务）。
    logger?.warn?.('timer workflow read failed', (e && e.message) || e);
    return { created, updated, skipped, removed };
  }
  const renamedOldId = (id) => {
    for (const [oldId, newId] of Object.entries(RENAMED_WORKFLOW_DIRS)) {
      if (newId === id) return oldId;
    }
    return '';
  };
  const inheritedEnabledOf = (wfId, isTimer) => {
    if (isTimer) return true;
    const oldId = renamedOldId(wfId);
    if (!oldId) return false;
    try {
      const oldTask = store.getTask(timerWorkflowTaskId({ id: oldId }));
      if (oldTask && typeof oldTask.enabled === 'boolean') return oldTask.enabled;
    } catch { /* ignore */ }
    return false;
  };
  const seen = new Set();
  for (const wf of list) {
    const key = 'wftimer:' + wf.id;
    const taskLanguage = normLang(wf.resolvedLanguage) || normLang(wf.language) || defaultLanguage;
    // 带随附脚本的周期检查工作流：直接跑脚本（不喂 AI）。
    const script = Array.isArray(wf.bundledScripts) && wf.bundledScripts[0];
    const isTimer = Number(wf.timerAt) > 0;
    const retentionMs = wf.retentionMs || parseRetention(wf.label || wf.id || '') || null;
    if (script && (isTimer || wf.interval || wf.daily || wf.weekly || wf.monthly)) {
      const id = timerWorkflowTaskId(wf);
      const schedule = isTimer
        ? { mode: 'interval', interval: { every: 365, unit: 'day' } }
        : (wf.interval
          ? { mode: 'interval', interval: { every: wf.interval.every, unit: wf.interval.unit } }
          : { mode: 'daily', daily: { at: (wf.daily || wf.weekly || wf.monthly).at, weekdays: (wf.weekly && wf.weekly.weekdays) || [] } });
      // Windows 下 shell 任务经 `powershell -Command` 执行：命令若以带引号的可执行路径开头，
      // 缺少调用运算符 `&` 会被解析成裸字符串表达式（ParserError UnexpectedToken）。
      // 路径含中文/全角字符（如工作流目录名）时更必现，故统一加 `&`；POSIX 的 sh 不能用。
      const quoted = `"${process.execPath}" "${script}"${port ? ` --port=${port}` : ''}`;
      const input = {
        name: wf.label || wf.id || 'timer check',
        enabled: inheritedEnabledOf(wf.id, isTimer), type: 'shell', noAi: true, language: taskLanguage,
        command: process.platform === 'win32' ? `& ${quoted}` : quoted,
        workflowDir: path.join(resolveLangRoot(dir, taskLanguage), wf.id),
        entryFile: script,
        entryArgs: port ? [`--port=${port}`] : [],
        schedule, uniqueKey: key,
        groupName: wf.groupName || 'default',
        ...(retentionMs ? { retentionMs } : {}),
        ...(isTimer ? { once: true, timerAt: Number(wf.timerAt) } : {}),
      };
      seen.add(key);
      const existing = store.getTask(id);
      if (!existing) {
        const r = store.ensureTask(id, input);
        if (r && !r.error) created += 1;
        else logger?.warn?.('timer check task create failed', (r && r.error) || 'unknown');
      } else if (!(isTimer && existing.once && Number(existing.completedAt) > 0)) {
        const desiredTimerAt = isTimer ? (existing.once && existing.timerAt == null ? null : Number(wf.timerAt)) : null;
        // 仅在有实际变化时写库：避免「定期重扫」每次都改任务导致引擎反复重排期、打乱周期节奏。
        const changed = existing.name !== input.name || existing.type !== 'shell' || existing.noAi !== true
          || existing.language !== input.language
          || (existing.groupName || 'default') !== (input.groupName || 'default')
          || existing.command !== input.command || !sameJson(existing.schedule, input.schedule) || existing.uniqueKey !== input.uniqueKey
          || existing.workflowDir !== input.workflowDir || existing.entryFile !== input.entryFile || !sameJson(existing.entryArgs, input.entryArgs)
          || (Number(existing.retentionMs) || 0) !== (Number(retentionMs) || 0)
          || !!existing.once !== isTimer || (Number(existing.timerAt) || 0) !== (Number(desiredTimerAt) || 0);
        if (changed) {
          store.updateTask(id, { name: input.name, type: 'shell', noAi: true, groupName: input.groupName || 'default', language: input.language, command: input.command, schedule: input.schedule, uniqueKey: input.uniqueKey, workflowDir: input.workflowDir, entryFile: input.entryFile, entryArgs: input.entryArgs, retentionMs: retentionMs || null, ...(isTimer ? { once: true, timerAt: desiredTimerAt } : {}) });
          updated += 1;
        }
      }
      continue;
    }
    const m = timerWorkflowToTask(wf);
    if (!m) { skipped += 1; continue; }
    const wfDir = path.join(resolveLangRoot(dir, taskLanguage), wf.id);
    m.input.workflowDir = wfDir;
    // 一次性定时工作流默认启用（到点执行）；周期工作流沿用默认停用、由用户手动开启；
    // 默认工作流改名时继承旧任务的启停状态，避免升级后已开启的默认任务被停掉。
    m.input.enabled = inheritedEnabledOf(wf.id, isTimer);
    m.input.language = taskLanguage;
    // 只生成一个引导词，指向共享提示词目录；不拷贝重复提示词。
    const guide = [
      tLang(taskLanguage, 'sched.timer_guide.title'),
      '',
      tLang(taskLanguage, 'sched.timer_guide.task', { name: wf.label || wf.id }),
      tLang(taskLanguage, 'sched.timer_guide.dir', { dir: wfDir.replace(/\\/g, '/') }),
      '',
      tLang(taskLanguage, 'sched.timer_guide.body'),
      '',
    ].join('\n');
    m.input.ai = { source: 'prompt', prompt: guide, workflowDir: wfDir, guide: true, ...(wf.agent ? { agent: wf.agent } : {}) };
    seen.add(key);
    const existing = store.getTask(m.id);
    if (!existing) {
      const r = store.ensureTask(m.id, m.input);
      if (r && !r.error) created += 1;
      else logger?.warn?.('timer workflow task create failed', (r && r.error) || 'unknown');
    } else if (!(isTimer && existing.once && Number(existing.completedAt) > 0)) {
      const desiredTimerAt = isTimer ? (existing.once && existing.timerAt == null ? null : Number(wf.timerAt)) : null;
      const changed = existing.name !== m.input.name || !sameJson(existing.ai, m.input.ai)
        || existing.language !== m.input.language
        || !sameJson(existing.schedule, m.input.schedule) || existing.uniqueKey !== m.input.uniqueKey
        || existing.workflowDir !== m.input.workflowDir
        || (m.input.traceId || '') !== (existing.traceId || '')
        || (Number(existing.retentionMs) || 0) !== (Number(retentionMs) || 0)
        || !!existing.once !== isTimer || (Number(existing.timerAt) || 0) !== (Number(desiredTimerAt) || 0);
      if (changed) {
        store.updateTask(m.id, {
          name: m.input.name,
          language: m.input.language,
          ai: m.input.ai,
          schedule: m.input.schedule,
          uniqueKey: m.input.uniqueKey,
          workflowDir: m.input.workflowDir,
          retentionMs: retentionMs || null,
          ...(m.input.traceId ? { traceId: m.input.traceId } : {}),
          ...(isTimer ? { once: true, timerAt: desiredTimerAt } : { once: false }),
        });
        updated += 1;
      }
    }
  }
  if (removeMissing) {
    const tasks = typeof store.listTasks === 'function' ? store.listTasks() : [];
    for (const tk of tasks) {
      const uk = String(tk.uniqueKey || '');
      if (!uk.startsWith('wftimer:') || seen.has(uk)) continue;
      const r = store.deleteTask(tk.id);
      if (r && !r.error) removed += 1;
    }
  }
  return { created, updated, skipped, removed };
}
