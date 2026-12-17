// 记录各本地工作流目录中出现过的工作流名；某个工作流从本地目录消失后记为已删除，
// 从合并结果里隐藏同名默认工作流，直到同名工作流重新出现在本地目录。
import fs from 'node:fs';
import path from 'node:path';

const cache = new Map();

function labelKey(w) {
  return String((w && (w.label || w.id)) || '').trim();
}

function load(file) {
  try {
    const raw = JSON.parse(fs.readFileSync(file, 'utf8'));
    if (raw && typeof raw === 'object' && raw.roots && typeof raw.roots === 'object') return raw;
  } catch { /* first run */ }
  return { roots: {} };
}

function sameList(a, b) {
  if (!Array.isArray(a) || !Array.isArray(b) || a.length !== b.length) return false;
  for (let i = 0; i < a.length; i += 1) if (a[i] !== b[i]) return false;
  return true;
}

// roots: [{ key, labels }]（key 为本地根目录，labels 为当前该目录读到的工作流显示名）
// 返回当前应隐藏的工作流名集合（本地曾存在、现已消失且当前所有本地目录都不再有的名字）。
export function syncLocalWorkflowState({ file, roots = [], logger = null } = {}) {
  if (!file) return new Set();
  let state = cache.get(file);
  if (!state) {
    state = load(file);
    cache.set(file, state);
  }
  if (!state.roots) state.roots = {};
  let changed = false;
  const present = new Set();
  for (const r of roots) {
    for (const raw of r.labels || []) {
      const key = String(raw || '').trim();
      if (key) present.add(key);
    }
  }
  const deleted = new Set();
  for (const r of roots) {
    const key = String(r.key || '');
    if (!key) continue;
    const cur = new Set((r.labels || []).map((x) => String(x || '').trim()).filter(Boolean));
    const prev = state.roots[key] || { known: [], deleted: [] };
    const nextDeleted = new Set(Array.isArray(prev.deleted) ? prev.deleted : []);
    for (const old of Array.isArray(prev.known) ? prev.known : []) {
      if (!cur.has(old)) nextDeleted.add(old);
    }
    for (const name of cur) nextDeleted.delete(name);
    const known = [...cur].sort();
    const gone = [...nextDeleted].sort();
    if (!sameList(prev.known, known) || !sameList(prev.deleted, gone)) changed = true;
    state.roots[key] = { known, deleted: gone };
    for (const name of nextDeleted) {
      if (!present.has(name)) deleted.add(name);
    }
  }
  if (changed) {
    try {
      fs.mkdirSync(path.dirname(file), { recursive: true });
      const tmp = `${file}.tmp`;
      fs.writeFileSync(tmp, JSON.stringify(state, null, 2) + '\n', 'utf8');
      fs.renameSync(tmp, file);
    } catch (e) {
      logger?.warn?.('workflow local state save failed', (e && e.message) || e);
    }
  }
  return deleted;
}

export function __resetLocalWorkflowState() {
  cache.clear();
}

export { labelKey as workflowLabelKey };
