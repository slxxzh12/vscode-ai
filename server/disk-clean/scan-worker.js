import fs from 'node:fs';
import { parentPort, workerData } from 'node:worker_threads';
import { measureDir, listEntries } from './fs-walk.js';
import { isExcluded } from './validate.js';

// 单个 target 的测量（同步 FS 遍历，只应在 Worker 线程执行）。
export function measureTarget(target, exclusions = {}) {
  if (!target || typeof target !== 'object') return { bytes: 0, files: 0, truncated: false };
  const skip = (full) => isExcluded(full, exclusions);
  if (target.mode === 'contents') {
    return measureDir(target.path, { minAgeDays: target.minAgeDays || 0, skip });
  }
  if (target.mode === 'entry') {
    const r = listEntries(target.path, {
      patterns: target.patterns || [], minAgeDays: target.minAgeDays || 0, skip,
    });
    return { bytes: r.entries.reduce((s, e) => s + e.size, 0), files: r.entries.length, truncated: r.truncated };
  }
  if (target.mode === 'file') {
    try {
      const st = fs.statSync(target.path);
      if (st.isFile()) return { bytes: st.size, files: 1, truncated: false };
    } catch { /* ignore */ }
    return { bytes: 0, files: 0, truncated: false };
  }
  if (target.mode === 'recycle-bin') {
    return measureDir(`${target.path}\\$Recycle.Bin`, {});
  }
  return { bytes: 0, files: 0, truncated: false };
}

// 按分类串行测量，逐分类回传进度（只阻塞本 Worker 线程，不影响主线程）。
export function scan({ categories = [], exclusions = {} } = {}) {
  for (const cat of categories) {
    const id = cat && cat.id;
    parentPort?.postMessage({ type: 'category-start', id });
    let bytes = 0;
    let files = 0;
    let truncated = false;
    let error = null;
    try {
      for (const t of (cat && cat.targets) || []) {
        const r = measureTarget(t, exclusions);
        bytes += r.bytes;
        files += r.files;
        truncated = truncated || r.truncated;
      }
    } catch (e) {
      error = String((e && e.message) || e);
    }
    parentPort?.postMessage({ type: 'category-done', id, bytes, files, truncated, error });
  }
  parentPort?.postMessage({ type: 'done' });
}

if (workerData) scan(workerData);
