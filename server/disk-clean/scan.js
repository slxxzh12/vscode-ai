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
      if (t - task.startedAt > ttlMs) {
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
    const task = { id: scanId, startedAt: now(), customDirs: dirs, exclusions: settings.exclusions, categories: cats };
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
      if (!cur || !msg || typeof msg !== 'object') return;
      if (msg.type === 'done') { stopWorker(scanId); return; }
      const cat = cur.categories.find((c) => c.id === msg.id);
      if (!cat) return;
      if (msg.type === 'category-start') {
        cat.status = 'scanning';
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
      if (cur) {
        for (const cat of cur.categories) {
          if (cat.status === 'pending' || cat.status === 'scanning') { cat.status = 'error'; cat.error = msg; }
        }
      }
      stopWorker(scanId);
    });
    worker.on?.('exit', () => {
      const cur = tasks.get(scanId);
      if (!cur) return;
      for (const cat of cur.categories) {
        if (cat.status === 'pending' || cat.status === 'scanning') { cat.status = 'error'; cat.error = cat.error || 'worker_exit'; }
      }
    });
  }

  function get(scanId) {
    purge();
    return tasks.get(scanId) || null;
  }

  return { start, get };
}
