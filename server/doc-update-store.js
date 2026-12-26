import fs from 'node:fs';
import path from 'node:path';

export const DOC_SLOTS = ['code', 'knowledge', 'solution', 'verify', 'workflow', 'experience', 'skills', 'rules'];

export function emptyDocState() {
  return {
    base: { path: '', selected: false },
    code: { path: '', selected: false },
    knowledge: { path: '', selected: false },
    solution: { path: '', selected: false },
    verify: { path: '', selected: false },
    workflow: { path: '', selected: false },
    experience: { path: '', selected: false },
    skills: { path: '', selected: false },
    rules: { path: '', selected: false },
  };
}

export function normalizeDocState(raw) {
  const out = emptyDocState();
  const src = raw && typeof raw === 'object' ? raw : null;
  if (!src) return out;
  for (const slot of DOC_SLOTS) {
    const v = src[slot];
    if (v && typeof v === 'object') {
      if (typeof v.path === 'string') out[slot].path = v.path;
      if (typeof v.selected === 'boolean') out[slot].selected = v.selected;
    }
  }
  // 文档仓根目录 base：新数据直接读取；旧数据无 base 时以旧 code 路径回填，code 保持旧值。
  if (src.base && typeof src.base === 'object') {
    if (typeof src.base.path === 'string') out.base.path = src.base.path;
    if (typeof src.base.selected === 'boolean') out.base.selected = src.base.selected;
  } else if (out.code.path) {
    out.base.path = out.code.path;
    out.base.selected = out.code.selected;
  }
  return out;
}

export function selectedDocDirs(state) {
  const out = [];
  for (const slot of DOC_SLOTS) {
    const p = String(state?.[slot]?.path || '').trim();
    if (state?.[slot]?.selected && p && !out.includes(p)) out.push(p);
  }
  return out;
}

export function createDocUpdateStore({ file, logger = console } = {}) {
  function read() {
    try {
      if (!file || !fs.existsSync(file)) return emptyDocState();
      return normalizeDocState(JSON.parse(fs.readFileSync(file, 'utf8')));
    } catch (e) {
      logger?.warn?.('doc-update load failed', (e && e.message) || e);
      return emptyDocState();
    }
  }
  function write(input) {
    const state = normalizeDocState(input);
    if (file) {
      fs.mkdirSync(path.dirname(file), { recursive: true });
      const tmp = file + '.tmp';
      fs.writeFileSync(tmp, JSON.stringify(state, null, 2), 'utf8');
      fs.renameSync(tmp, file);
    }
    return state;
  }
  return { read, write };
}
