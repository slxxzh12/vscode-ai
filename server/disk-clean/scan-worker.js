import fs from 'node:fs';
import { parentPort, workerData } from 'node:worker_threads';
import { measureDir, listEntries } from './fs-walk.js';
import { isExcluded } from './validate.js';

const PROGRESS_INTERVAL_MS = 500;

// 单个 target 的测量（同步 FS 遍历，只应在 Worker 线程执行）。
// onProgress(full, files, bytes)：本 target 内累计；由 scan() 负责跨 target 累加与节流上报。
export function measureTarget(target, exclusions = {}, onProgress = null) {
  if (!target || typeof target !== 'object') return { bytes: 0, files: 0, truncated: false };
  const skip = (full) => isExcluded(full, exclusions);
  if (target.mode === 'contents') {
    return measureDir(target.path, { minAgeDays: target.minAgeDays || 0, skip, onProgress });
  }
  if (target.mode === 'entry') {
    const r = listEntries(target.path, {
      patterns: target.patterns || [], minAgeDays: target.minAgeDays || 0, skip, onProgress,
    });
    return { bytes: r.entries.reduce((s, e) => s + e.size, 0), files: r.entries.length, truncated: r.truncated };
  }
  if (target.mode === 'file') {
    try {
      const st = fs.statSync(target.path);
      if (st.isFile()) {
        if (typeof onProgress === 'function') onProgress(target.path, 1, st.size);
        return { bytes: st.size, files: 1, truncated: false };
      }
    } catch { /* ignore */ }
    return { bytes: 0, files: 0, truncated: false };
  }
  if (target.mode === 'recycle-bin') {
    return measureDir(`${target.path}\\$Recycle.Bin`, { onProgress });
  }
  return { bytes: 0, files: 0, truncated: false };
}

// 按分类串行测量，逐分类回传进度（只阻塞本 Worker 线程，不影响主线程）。
// progress 消息按 ~500ms 节流：{ type:'progress', id, path, files, bytes }，files/bytes 为本分类跨 target 累计。
export function scan({ categories = [], exclusions = {} } = {}) {
  for (const cat of categories) {
    const id = cat && cat.id;
    parentPort?.postMessage({ type: 'category-start', id });
    let bytes = 0;
    let files = 0;
    let truncated = false;
    let error = null;
    let lastPost = 0;
    try {
      for (const t of (cat && cat.targets) || []) {
        const baseFiles = files;
        const baseBytes = bytes;
        const onProgress = (full, f, b) => {
          const now = Date.now();
          if (now - lastPost < PROGRESS_INTERVAL_MS) return;
          lastPost = now;
          parentPort?.postMessage({
            type: 'progress', id, path: String(full || ''),
            files: baseFiles + (Number(f) || 0), bytes: baseBytes + (Number(b) || 0),
          });
        };
        const r = measureTarget(t, exclusions, onProgress);
        files += r.files;
        bytes += r.bytes;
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
