import fs from 'node:fs';
import path from 'node:path';

// 用户手动添加的工作流根目录（每个根目录下按 <工作流>/<提示词>.md 组织），持久化在端口数据目录。
export function createWorkflowExtraDirs({ file, logger = console } = {}) {
  let dirs = [];
  function load() {
    try {
      const raw = JSON.parse(fs.readFileSync(file, 'utf8'));
      dirs = Array.isArray(raw?.dirs)
        ? raw.dirs.map((d) => String(d || '').trim()).filter(Boolean)
        : [];
    } catch { dirs = []; }
    return dirs;
  }
  load();
  function save() {
    try {
      fs.mkdirSync(path.dirname(file), { recursive: true });
      const tmp = `${file}.tmp`;
      fs.writeFileSync(tmp, JSON.stringify({ dirs }, null, 2), 'utf8');
      fs.renameSync(tmp, file);
    } catch (e) { logger?.warn?.('workflow extra dirs save failed', (e && e.message) || e); }
  }
  const norm = (p) => path.resolve(String(p || '').trim());
  function isDir(p) { try { return fs.statSync(p).isDirectory(); } catch { return false; } }
  function list() {
    return dirs.filter((d) => isDir(d));
  }
  function add(dir) {
    const abs = norm(dir);
    if (!abs) return { error: 'bad-dir' };
    if (!isDir(abs)) return { error: 'not-found' };
    if (!dirs.some((d) => norm(d).toLowerCase() === abs.toLowerCase())) {
      dirs.push(abs);
      save();
    }
    return { ok: true, dir: abs, dirs: list() };
  }
  function remove(dir) {
    const abs = norm(dir).toLowerCase();
    const before = dirs.length;
    dirs = dirs.filter((d) => norm(d).toLowerCase() !== abs);
    if (dirs.length !== before) save();
    return { ok: true, dirs: list() };
  }
  return { list, add, remove, reload: load };
}
