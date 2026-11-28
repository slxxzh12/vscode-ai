import fs from 'node:fs';
import path from 'node:path';
import { APP_DIR } from '../port-file.js';
import { classifyPeriod } from '@devflow/shared/peak-window';

const DEFAULT_CONFIG = path.join(APP_DIR, 'config', 'cn-holidays.json');
const DATE_RE = /^\d{4}-\d{2}-\d{2}$/;

function readHolidayList(file) {
  try {
    const data = JSON.parse(fs.readFileSync(file, 'utf8'));
    const arr = Array.isArray(data) ? data : (data && Array.isArray(data.holidays) ? data.holidays : null);
    if (!arr) return null;
    return arr.filter((d) => typeof d === 'string' && DATE_RE.test(d));
  } catch {
    return null;
  }
}

function stampOf(files) {
  return files.map((f) => {
    try { return `${f}:${fs.statSync(f).mtimeMs}`; } catch { return `${f}:missing`; }
  }).join('|');
}

// 节假日来源：数据目录覆盖文件优先，其次 config/cn-holidays.json；
// 文件缺失/格式错误 → 空集合（视为无节假日）并告警。按 mtime 缓存。
export function createHolidayProvider({ configFile = DEFAULT_CONFIG, overrideFile = null, logger = console } = {}) {
  const candidates = () => (overrideFile ? [overrideFile, configFile] : [configFile]);
  let cache = { stamp: '', set: new Set() };

  function holidays() {
    const files = candidates();
    const stamp = stampOf(files);
    if (stamp === cache.stamp) return cache.set;
    let set = null;
    for (const f of files) {
      const list = readHolidayList(f);
      if (list) { set = new Set(list); break; }
    }
    if (!set) {
      set = new Set();
      logger?.warn?.('cn-holidays.json missing or invalid; treating no holidays');
    }
    cache = { stamp, set };
    return set;
  }

  function classify(ts) {
    return classifyPeriod(ts, holidays());
  }

  return { holidays, classify };
}
