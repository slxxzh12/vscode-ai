import crypto from 'node:crypto';
import { Worker } from 'node:worker_threads';
import { isExcluded } from './validate.js';

const WORKER_URL = new URL('./scan-worker.js', import.meta.url);

function filteredTargets(targets, exclusions) {
  return targets.filter((t) => {
    if (isExcluded(t.path, exclusions)) return false;
    if (t.mode === 'entry' && t.patterns) {
      const keep = t.patterns.filter((p) => !(exclusions.patterns || []).some((x) => x.toLowerCase() === String(p).toLowerCase()));
      return keep.length > 0;
    }
    return true;
  }).map((t) => {
    if (t.mode !== 'entry' || !t.patterns) return t;
    const keep = t.patterns.filter((p) => !(exclusions.patterns || []).some((x) => x.toLowerCase() === String(p).toLowerCase()));
    return { ...t, patterns: keep };
  });
}

// 只保留 Worker 可克隆的普通字段；重活（递归遍历）在 Worker 内做。
function cloneableTargets(targets) {
  return targets.map((t) => ({
    mode: t.mode,
    path: t.path,
    patterns: Array.isArray(t.patterns) ? t.patterns : undefined,
    minAgeDays: t.minAgeDays || 0,
  }));
}

export function createDiskCleanScanner({
  listCategories,
  resolveTargets,
  readSettings,
  ttlMs = 10 * 60 * 1000,
  now = () => Date.now(),
  createWorker = (workerData) => {
    const w = new Worker(WORKER_URL, { workerData });
    w.unref?.();
    return w;
  },
} = {}) {
  const tasks = new Map();
  const workers = new Map();

  function stopWorker(scanId) {
    const w = workers.get(scanId);
    if (!w) return;
    workers.delete(scanId);
    try { void w.terminate(); } catch { /* ignore */ }
  }

  function purge() {
    const t = now();
    for (const [id, task] of tasks) {
      // 正在扫描（有 scanning 分类、未取消）的长任务不参与 TTL 回收，避免被中途清掉。
      const running = !task.cancelled && task.categories.some((c) => c.status === 'scanning');
      if (!running && t - task.startedAt > ttlMs) {
        tasks.delete(id);
        stopWorker(id);
      }
    }
  }

  function start({ customDirs } = {}) {
    purge();
    const settings = readSettings();
    const dirs = Array.isArray(customDirs) ? customDirs : settings.customDirs;
    const cats = listCategories({ customDirs: dirs }).map((c) => ({
      ...c, status: 'pending', bytes: 0, files: 0, truncated: false, error: null,
    }));
    const scanId = crypto.randomUUID();
    const task = {
      id: scanId, startedAt: now(), customDirs: dirs, exclusions: settings.exclusions, categories: cats,
      cancelled: false, currentPath: null, currentCategoryId: null,
      runningFiles: 0, runningBytes: 0, lastProgressAt: null, updatedAt: now(),
    };
    tasks.set(scanId, task);
    void begin(scanId, task);
    return { scanId };
  }

  async function begin(scanId, task) {
    const categories = [];
    for (const cat of task.categories) {
      let targets = [];
      try {
        targets = filteredTargets(resolveTargets(cat.id, { customDirs: task.customDirs }), task.exclusions);
      } catch {
        targets = [];
      }
      categories.push({ id: cat.id, targets: cloneableTargets(targets) });
    }
    let worker;
    try {
      worker = createWorker({ categories, exclusions: task.exclusions });
    } catch (e) {
      const msg = String((e && e.message) || e);
      for (const cat of task.categories) { cat.status = 'error'; cat.error = msg; }
      return;
    }
    workers.set(scanId, worker);

    worker.on?.('message', (msg) => {
      const cur = tasks.get(scanId);
      if (!cur || !msg || typeof msg !== 'object' || cur.cancelled) return;
      if (msg.type === 'done') { stopWorker(scanId); return; }
      if (msg.type === 'progress') {
        let doneFiles = 0;
        let doneBytes = 0;
        for (const c of cur.categories) {
          if (c.status === 'done') { doneFiles += Number(c.files) || 0; doneBytes += Number(c.bytes) || 0; }
        }
        cur.currentPath = String(msg.path || '');
        cur.currentCategoryId = String(msg.id || '');
        cur.runningFiles = doneFiles + (Number(msg.files) || 0);
        cur.runningBytes = doneBytes + (Number(msg.bytes) || 0);
        cur.lastProgressAt = now();
        cur.updatedAt = now();
        return;
      }
      const cat = cur.categories.find((c) => c.id === msg.id);
      if (!cat) return;
      if (msg.type === 'category-start') {
        cat.status = 'scanning';
        cur.currentCategoryId = String(msg.id || '');
      } else if (msg.type === 'category-done') {
        cat.bytes = Number(msg.bytes) || 0;
        cat.files = Number(msg.files) || 0;
        cat.truncated = Boolean(msg.truncated);
        if (msg.error) { cat.status = 'error'; cat.error = String(msg.error); }
        else cat.status = 'done';
      }
    });
    worker.on?.('error', (e) => {
      const cur = tasks.get(scanId);
      const msg = String((e && e.message) || e);
      if (cur && !cur.cancelled) {
        for (const cat of cur.categories) {
          if (cat.status === 'pending' || cat.status === 'scanning') { cat.status = 'error'; cat.error = msg; }
        }
      }
      stopWorker(scanId);
    });
    worker.on?.('exit', () => {
      const cur = tasks.get(scanId);
      if (!cur || cur.cancelled) return;
      for (const cat of cur.categories) {
        if (cat.status === 'pending' || cat.status === 'scanning') { cat.status = 'error'; cat.error = cat.error || 'worker_exit'; }
      }
    });
  }

  // 取消：先置 cancelled（供 exit/消息处理器识别，避免被覆盖成 worker_exit），未完成分类标 cancelled，再终止 Worker。
  function stop(scanId) {
    const task = tasks.get(scanId);
    if (!task) return false;
    task.cancelled = true;
    task.updatedAt = now();
    for (const cat of task.categories) {
      if (cat.status === 'pending' || cat.status === 'scanning') { cat.status = 'error'; cat.error = 'cancelled'; }
    }
    stopWorker(scanId);
    return true;
  }

  function get(scanId) {
    purge();
    return tasks.get(scanId) || null;
  }

  return { start, get, stop };
}
