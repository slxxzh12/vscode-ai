import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { manifestDirOf, writeManifest, removeManifest, scanManifests, fromManifest, isDir, MANIFEST_NAME } from './manifest.js';
import { traceIdFromTitle, parseTitleMarkers } from './trace-id.js';
import { MAX_RUN_MS } from './limits.js';
import { parseRetention, normalizeRetentionMs } from './retention.js';
import { normalizeTaskWeight, normalizeMaxRunPerServer, isScanTaskType, SCHED_DEFAULT_WEIGHT, SCHED_SCAN_TASK_WEIGHT, SCHED_MAX_RUN_PER_SERVER } from '@devflow/shared/scheduler';

const TYPES = new Set(['shell', 'ai', 'docs', 'codegen', 'init', 'docscan']);
const UNITS = new Set(['second', 'minute', 'hour', 'day']);
const WEEKDAYS = new Set([1, 2, 3, 4, 5, 6, 7]);

function atomicWriteJson(file, data) {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  const tmp = file + '.tmp';
  fs.writeFileSync(tmp, JSON.stringify(data, null, 2), 'utf8');
  fs.renameSync(tmp, file);
}
function readJson(file, fallback) {
  try { if (fs.existsSync(file)) return JSON.parse(fs.readFileSync(file, 'utf8')); } catch { /* ignore */ }
  return fallback;
}
// 记录绝对路径（相对路径按 cwd / 进程 cwd 解析）
function toAbs(p, cwd) {
  if (!p || typeof p !== 'string') return null;
  return path.isAbsolute(p) ? p : path.resolve(cwd || process.cwd(), p);
}
function normPartitionId(v) {
  if (v === null || v === undefined || v === '') return null;
  const n = Number(v);
  return Number.isInteger(n) && n >= 0 ? n : null;
}
function normTaskLanguage(v) {
  if (v === null || v === undefined || v === '') return null;
  const s = String(v).trim().toLowerCase();
  if (s === 'zh' || s.startsWith('zh-') || s.startsWith('zh_')) return 'zh-CN';
  if (s === 'en' || s.startsWith('en-') || s.startsWith('en_')) return 'en';
  return undefined;
}

export function validateTask(input) {
  const t = input || {};
  if (!t.name || typeof t.name !== 'string') return { error: 'name required' };
  if (!TYPES.has(t.type)) return { error: 'type must be shell|ai|docs|codegen' };
  if (t.language !== undefined && t.language !== null && t.language !== '' && normTaskLanguage(t.language) === undefined) {
    return { error: 'language invalid' };
  }
  if (t.type === 'shell' && typeof t.command !== 'string') return { error: 'command required' };
  if (t.type === 'ai') {
    const ai = t.ai || {};
    if (ai.source !== 'command' && ai.source !== 'prompt' && ai.source !== 'file') return { error: 'ai.source must be command|prompt|file' };
    if (ai.source === 'command' && !ai.commandName) return { error: 'ai.commandName required' };
    if (ai.source === 'prompt' && typeof ai.prompt !== 'string') return { error: 'ai.prompt required' };
    if (ai.source === 'file' && !t.filePath) return { error: 'ai.filePath required' };
  }
  if (t.type === 'codegen') {
    const c = t.codegen || {};
    if (!c.us || !c.docsDir || !c.codeDir) return { error: 'codegen args required' };
  }
  if (t.type === 'init') {
    const it = t.init || {};
    if (!String(it.base || '').trim()) return { error: 'init.base required' };
  }
  if (t.type === 'docscan') {
    const ds = t.docscan || {};
    if (!String(ds.base || '').trim()) return { error: 'docscan.base required' };
    if (!['detect', 'apply', 'audit', 'audit-write'].includes(ds.mode)) return { error: 'docscan.mode must be detect|apply|audit|audit-write' };
    if (ds.repos !== undefined && !Array.isArray(ds.repos)) return { error: 'docscan.repos must be array' };
    if (ds.report !== undefined && (typeof ds.report !== 'object' || ds.report === null || Array.isArray(ds.report))) return { error: 'docscan.report must be object' };
  }
  const sc = t.schedule || {};
  if (sc.mode !== 'interval' && sc.mode !== 'daily') return { error: 'schedule.mode must be interval|daily' };
  if (t.partitionId !== undefined && t.partitionId !== null && t.partitionId !== '') {
    const p = Number(t.partitionId);
    if (!Number.isInteger(p) || p < 0) return { error: 'partitionId invalid' };
  }
  if (t.maxRunPerServer !== undefined && t.maxRunPerServer !== null && t.maxRunPerServer !== '') {
    const n = Number(t.maxRunPerServer);
    if (!Number.isInteger(n) || n < 0 || n > SCHED_MAX_RUN_PER_SERVER) return { error: 'maxRunPerServer invalid' };
  }
  if (sc.mode === 'interval') {
    const iv = sc.interval || {};
    if (!(Number(iv.every) > 0)) return { error: 'interval.every must be > 0' };
    if (!UNITS.has(iv.unit)) return { error: 'interval.unit invalid' };
  } else {
    const d = sc.daily || {};
    if (!/^\d{2}:\d{2}$/.test(d.at || '')) return { error: 'daily.at must be HH:MM' };
    const wd = d.weekdays || [];
    if (!Array.isArray(wd) || wd.some((w) => !WEEKDAYS.has(w))) return { error: 'daily.weekdays invalid' };
  }
  return { ok: true };
}

export class SchedulerStore {
  constructor({ dir, logger = console, manifestRoot = path.join(dir, 'manifests'), onPromptChange = null, onPromptDelete = null }) {
    this.dir = dir;
    this.log = logger;
    this.manifestRoot = manifestRoot;
    this.onPromptChange = onPromptChange;
    this.onPromptDelete = onPromptDelete;
    this.runtimeProvider = null;
    this.tasksFile = path.join(dir, 'tasks.json');
    this.logsDir = path.join(dir, 'logs');
    this.tasksDir = path.join(dir, 'tasks');
    const tasks = readJson(this.tasksFile, []);
    this.tasks = Array.isArray(tasks) ? tasks : [];
    this.removedTaskIds = [];
    this._purgeUnsupportedTasks();
    const weightMarker = path.join(dir, 'weights-migrated.v1');
    if (!fs.existsSync(weightMarker)) {
      this._backfillWeights();
      try {
        fs.mkdirSync(dir, { recursive: true });
        fs.writeFileSync(weightMarker, '1', 'utf8');
      } catch (e) { this.log?.warn?.('scheduler weight migration marker write failed', e); }
    }
  }
  _purgeUnsupportedTasks() {
    const kept = [];
    for (const task of this.tasks) {
      if (TYPES.has(task && task.type)) { kept.push(task); continue; }
      if (task && task.id) this.removedTaskIds.push(task.id);
      try { this._removeManifest(task); } catch { /* ignore */ }
      if (task && task.id) {
        try { fs.rmSync(path.join(this.logsDir, task.id), { recursive: true, force: true }); } catch { /* ignore */ }
        try { fs.rmSync(path.join(this.tasksDir, task.id), { recursive: true, force: true }); } catch { /* ignore */ }
      }
    }
    if (kept.length !== this.tasks.length) {
      this.tasks = kept;
      this.saveTasks();
      if (this.removedTaskIds.length) this.log?.warn?.('scheduler removed unsupported tasks', this.removedTaskIds);
    }
  }
  _backfillWeights() {
    let changed = false;
    const touched = [];
    for (const task of this.tasks) {
      if (!task || typeof task !== 'object') continue;
      const w = Number(task.weight);
      const hasValue = task.weight !== null && task.weight !== undefined && task.weight !== '' && Number.isFinite(w);
      if (hasValue && w !== 0) continue;
      const next = isScanTaskType(task.type) ? SCHED_SCAN_TASK_WEIGHT : SCHED_DEFAULT_WEIGHT;
      if (task.weight !== next) {
        task.weight = next;
        changed = true;
        touched.push(task);
      }
    }
    if (!changed) return;
    this.saveTasks();
    for (const task of touched) {
      try {
        if (this._cwdMissing(task)) continue;
        const dir = this._dirOf(task);
        const file = path.join(dir, MANIFEST_NAME);
        if (!fs.existsSync(file)) continue;
        const existing = JSON.parse(fs.readFileSync(file, 'utf8'));
        writeManifest(dir, task, existing && existing.runtime ? existing.runtime : null);
      } catch (e) { this.log?.error?.('scheduler manifest write failed', e); }
    }
  }
  setRuntimeProvider(fn) { this.runtimeProvider = fn; }
  saveTasks() { atomicWriteJson(this.tasksFile, this.tasks); }
  _key(p) {
    const r = path.resolve(p);
    return process.platform === 'win32' ? r.toLowerCase() : r;
  }
  _dirOf(task) { return path.resolve(manifestDirOf(task, this.manifestRoot)); }
  _sameDir(a, b) { return this._key(this._dirOf(a)) === this._key(this._dirOf(b)); }
  _dirConflict(task) {
    return this.tasks.some((t) => t.id !== task.id && this._key(this._dirOf(t)) === this._key(this._dirOf(task)));
  }
  _cwdMissing(task) { return !!(task.cwd && !isDir(task.cwd)); }
  _buildTask(input, base = {}) {
    const now = Date.now();
    const markers = parseTitleMarkers(input.name);
    return {
      id: base.id || 't_' + crypto.randomBytes(4).toString('hex'),
      name: String(input.name).trim(),
      enabled: input.enabled !== false,
      once: !!input.once,
      deleteAfter: Number(input.deleteAfter) > 0 ? Number(input.deleteAfter) : null,
      retentionMs: normalizeRetentionMs(input.retentionMs) || parseRetention(input.name) || null,
      projectId: input.projectId || null,
      cwd: input.cwd || null,
      runCwd: input.runCwd || null,
      filePath: toAbs(input.filePath, input.cwd),
      type: input.type,
      language: normTaskLanguage(input.language) || null,
      command: input.type === 'shell' ? input.command : undefined,
      noAi: input.type === 'shell' ? input.noAi === true : undefined,
      ai: input.type === 'ai' ? { ...input.ai } : undefined,
      codegen: input.type === 'codegen' ? { ...(input.codegen || {}) } : undefined,
      init: input.type === 'init' ? { ...(input.init || {}) } : undefined,
      docscan: input.type === 'docscan' ? { ...(input.docscan || {}) } : undefined,
      workflowDir: input.workflowDir ? String(input.workflowDir) : null,
      entryFile: input.entryFile ? String(input.entryFile) : null,
      entryArgs: Array.isArray(input.entryArgs) ? input.entryArgs.map((x) => String(x)) : null,
      timerTaskId: input.timerTaskId ? String(input.timerTaskId) : null,
      lastSessionId: input.lastSessionId ? String(input.lastSessionId) : null,
      cleanupKeep: Number.isInteger(input.cleanupKeep) && input.cleanupKeep >= 0 ? input.cleanupKeep : null,
      schedule: { ...input.schedule },
      approvalRequired: !!input.approvalRequired,
      onlyLocal: !!input.onlyLocal,
      uniqueKey: input.uniqueKey ? String(input.uniqueKey).slice(0, 191) : null,
      weight: normalizeTaskWeight(input.weight, input.type),
      maxRunPerServer: normalizeMaxRunPerServer(input.maxRunPerServer, input.type),
      partitionId: normPartitionId(input.partitionId),
      traceId: input.traceId ? String(input.traceId).slice(0, 64) : (markers.traceId || null),
      timerAt: Number(input.timerAt) > 0 ? Number(input.timerAt) : (markers.timerAt || null),
      maxRunMilliSecond: Number(input.maxRunMilliSecond) > 0 ? Math.min(MAX_RUN_MS, Number(input.maxRunMilliSecond)) : null,
      groupName: input.groupName ? String(input.groupName).slice(0, 128) : 'default',
      agentId: input.agentId ? String(input.agentId) : null,
      createdAt: base.createdAt || now,
      updatedAt: now,
    };
  }
  _syncManifest(task) {
    try {
      const runtime = this.runtimeProvider ? this.runtimeProvider(task.id) : null;
      writeManifest(this._dirOf(task), task, runtime);
    } catch (e) { this.log?.error?.('scheduler manifest write failed', e); }
  }
  _removeManifest(task) {
    const dir = this._dirOf(task);
    removeManifest(dir);
    if (!task.cwd) { try { fs.rmSync(dir, { recursive: true, force: true }); } catch { /* ignore */ } }
  }
  promptTextOf(task) {
    if (!task || task.type !== 'ai' || task.ai?.source !== 'prompt') return '';
    return String(task.ai.prompt || '');
  }
  promptHashOf(task) {
    const text = this.promptTextOf(task);
    return text.trim() ? crypto.createHash('sha256').update(text).digest('hex') : '';
  }
  _notifyPromptChange(task, prev = null, meta = {}) {
    if (!this.onPromptChange) return;
    const next = this.promptTextOf(task);
    if (!next.trim() || next === this.promptTextOf(prev)) return;
    try { void this.onPromptChange(task, next, meta); } catch (e) { this.log?.warn?.('scheduler prompt change failed', (e && e.message) || e); }
  }
  _notifyPromptDelete(taskId) {
    if (!this.onPromptDelete) return;
    try { void this.onPromptDelete(taskId); } catch (e) { this.log?.warn?.('scheduler prompt delete failed', (e && e.message) || e); }
  }
  syncManifest(id) { const t = this.getTask(id); if (t) this._syncManifest(t); }
  importManifestDir(root, meta = {}) {
    const summary = { imported: 0, overwritten: 0, failed: [] };
    for (const file of scanManifests(root)) {
      const dir = path.dirname(file);
      let input;
      try {
        input = fromManifest(JSON.parse(fs.readFileSync(file, 'utf8')), dir);
      } catch (e) {
        summary.failed.push({ path: file, error: String(e && e.code || e && e.message || e) });
        continue;
      }
      const existing = this.tasks.find((t) => this._key(this._dirOf(t)) === this._key(dir));
      const r = existing ? this.replaceTask(existing.id, input, meta) : this.createTask(input, meta);
      if (r.error) { summary.failed.push({ path: file, error: r.error }); continue; }
      if (existing) summary.overwritten += 1; else summary.imported += 1;
    }
    return summary;
  }
  listTasks() { return this.tasks.map((t) => ({ ...t })); }
  getTask(id) { const t = this.tasks.find((x) => x.id === id); return t ? { ...t } : null; }
  createTask(input, meta = {}) {
    const v = validateTask(input);
    if (v.error) return { error: v.error };
    const task = this._buildTask(input);
    if (this._cwdMissing(task)) return { error: 'cwd-missing' };
    if (this._dirConflict(task)) return { error: 'dir-taken' };
    this.tasks.push(task);
    this.saveTasks();
    this._syncManifest(task);
    this._notifyPromptChange(task, null, meta);
    return { task: { ...task } };
  }
  // 系统内置任务：按固定 id 幂等创建；已存在则原样复用（保留用户的启用/周期修改）。
  ensureTask(id, input) {
    const existing = this.getTask(id);
    if (existing) return { task: existing, created: false };
    const v = validateTask(input);
    if (v.error) return { error: v.error };
    const task = this._buildTask(input, { id });
    if (this._cwdMissing(task)) return { error: 'cwd-missing' };
    if (this._dirConflict(task)) return { error: 'dir-taken' };
    this.tasks.push(task);
    this.saveTasks();
    this._syncManifest(task);
    this._notifyPromptChange(task, null, {});
    return { task: { ...task }, created: true };
  }
  updateTask(id, patch, meta = {}) {
    const i = this.tasks.findIndex((x) => x.id === id);
    if (i < 0) return { error: 'not-found' };
    const prev = this.tasks[i];
    const merged = { ...prev, ...patch, id, createdAt: prev.createdAt, updatedAt: Date.now() };
    if (patch.once === false) merged.completedAt = null;
    if (patch.ai && prev.ai && merged.ai && merged.ai.promptFile && merged.ai.prompt !== prev.ai.prompt) {
      merged.ai = { ...merged.ai, promptFile: null };
    }
    if (Object.prototype.hasOwnProperty.call(patch, 'partitionId')) {
      merged.partitionId = patch.partitionId === '' ? null : patch.partitionId;
    }
    merged.filePath = toAbs(merged.filePath, merged.cwd);
    const v = validateTask(merged);
    if (v.error) return { error: v.error };
    merged.partitionId = normPartitionId(merged.partitionId);
    merged.language = normTaskLanguage(merged.language) || null;
    if (Object.prototype.hasOwnProperty.call(patch, 'traceId')) {
      merged.traceId = patch.traceId ? String(patch.traceId).slice(0, 64) : (traceIdFromTitle(merged.name) || null);
    } else if (patch.name !== undefined) {
      merged.traceId = traceIdFromTitle(merged.name) || prev.traceId || null;
    }
    if (Object.prototype.hasOwnProperty.call(patch, 'timerAt')) {
      merged.timerAt = Number(patch.timerAt) > 0 ? Number(patch.timerAt) : null;
    } else if (patch.name !== undefined) {
      merged.timerAt = parseTitleMarkers(merged.name).timerAt || null;
    }
    if (merged.maxRunMilliSecond) merged.maxRunMilliSecond = Math.min(MAX_RUN_MS, Number(merged.maxRunMilliSecond));
    merged.maxRunPerServer = normalizeMaxRunPerServer(merged.maxRunPerServer, merged.type);
    if (Object.prototype.hasOwnProperty.call(patch, 'retentionMs')) {
      merged.retentionMs = normalizeRetentionMs(patch.retentionMs);
    } else if (patch.name !== undefined) {
      const fromName = parseRetention(merged.name);
      if (fromName) merged.retentionMs = fromName;
    } else if (merged.retentionMs === undefined) {
      merged.retentionMs = null;
    }
    if (this._cwdMissing(merged)) return { error: 'cwd-missing' };
    if (this._dirConflict(merged)) return { error: 'dir-taken' };
    const moved = !this._sameDir(prev, merged);
    this.tasks[i] = merged;
    this.saveTasks();
    if (moved) this._removeManifest(prev);
    this._syncManifest(merged);
    this._notifyPromptChange(merged, prev, meta);
    return { task: { ...merged } };
  }
  replaceTask(id, input, meta = {}) {
    const i = this.tasks.findIndex((x) => x.id === id);
    if (i < 0) return { error: 'not-found' };
    const v = validateTask(input);
    if (v.error) return { error: v.error };
    const prev = this.tasks[i];
    const task = this._buildTask(input, { id, createdAt: prev.createdAt });
    if (this._cwdMissing(task)) return { error: 'cwd-missing' };
    const moved = !this._sameDir(prev, task);
    this.tasks[i] = task;
    this.saveTasks();
    if (moved) this._removeManifest(prev);
    this._syncManifest(task);
    this._notifyPromptChange(task, prev, meta);
    return { task: { ...task } };
  }
  deleteTask(id) {
    const i = this.tasks.findIndex((x) => x.id === id);
    if (i < 0) return { error: 'not-found' };
    const [task] = this.tasks.splice(i, 1);
    this.saveTasks();
    this._removeManifest(task);
    try { fs.rmSync(path.join(this.logsDir, id), { recursive: true, force: true }); } catch { /* ignore */ }
    try { fs.rmSync(path.join(this.tasksDir, id), { recursive: true, force: true }); } catch { /* ignore */ }
    this._notifyPromptDelete(id);
    return { ok: true, task };
  }
  logFileFor(taskId, runId) { return path.join(taskId, runId + '.log'); }
  logPath(rel) { return path.join(this.logsDir, rel); }
  reportFileFor(taskId, runId) {
    return path.join(taskId, runId, 'report.md');
  }
  contextFileFor(taskId, runId) { return path.join(taskId, runId, 'run.json'); }
  runDirFor(taskId, runId) { return path.join(this.tasksDir, taskId, runId); }
  reportPath(rel) { return path.join(this.tasksDir, rel); }
}
