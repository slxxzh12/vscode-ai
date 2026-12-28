import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { createUsConfigStore } from './us-config.js';
import { t } from '../i18n.js';

// 多流水线（多代码仓）注册表：列表 + 活动流水线，配置文件 <dir>/pipelines.json。
// 每个流水线各自一份 config/state，按目录分开存：
//   - 默认流水线（id=default）沿用旧路径 <dir>/config.json + <dir>/us-state.json（迁移兼容）；
//   - 其余流水线在 <dir>/repos/<id>/config.json + <dir>/us-state.json。
// 同一时刻只有一个“活动流水线”在跑监控（切页签 = 切活动仓），作业仍走统一任务队列。
export function createPipelineRegistry({ dir, logger = console } = {}) {
  const registryFile = dir ? path.join(dir, 'pipelines.json') : null;

  const newId = () => 'repo_' + crypto.randomBytes(4).toString('hex');
  const clean = (v) => String(v ?? '').trim();

  function storePaths(id) {
    if (!dir) return { config: null, state: null };
    if (id === 'default') {
      return { config: path.join(dir, 'config.json'), state: path.join(dir, 'us-state.json') };
    }
    const base = path.join(dir, 'repos', id);
    return { config: path.join(base, 'config.json'), state: path.join(base, 'us-state.json') };
  }

  const configStores = new Map();
  function configStore(id) {
    const p = storePaths(id).config;
    const key = p || id;
    if (!configStores.has(key)) configStores.set(key, createUsConfigStore({ file: p, logger }));
    return configStores.get(key);
  }

  function normalizeEntry(v) {
    const it = v && typeof v === 'object' ? v : {};
    const id = clean(it.id) || newId();
    return {
      id,
      name: clean(it.name) || t('pipeline.default_name'),
      nameCustom: it.nameCustom === true,
      solutionDir: clean(it.solutionDir),
      codeDir: clean(it.codeDir),
      verifyDir: clean(it.verifyDir),
    };
  }

  function normalize(input) {
    const src = input && typeof input === 'object' ? input : {};
    const list = Array.isArray(src.pipelines) ? src.pipelines.map(normalizeEntry) : [];
    if (!list.length) list.push(normalizeEntry({ id: 'default', name: t('pipeline.default_name') }));
    const ids = new Set(list.map((p) => p.id));
    const activeId = ids.has(clean(src.activeId)) ? clean(src.activeId) : list[0].id;
    return { activeId, pipelines: list };
  }

  function read() {
    try {
      if (!registryFile || !fs.existsSync(registryFile)) return normalize({});
      return normalize(JSON.parse(fs.readFileSync(registryFile, 'utf8')));
    } catch (e) {
      logger?.warn?.('pipelines load failed', (e && e.message) || e);
      return normalize({});
    }
  }

  function write(data) {
    const next = normalize(data);
    if (registryFile) {
      fs.mkdirSync(path.dirname(registryFile), { recursive: true });
      const tmp = registryFile + '.tmp';
      fs.writeFileSync(tmp, JSON.stringify(next, null, 2), 'utf8');
      fs.renameSync(tmp, registryFile);
    }
    return next;
  }

  function list() { return read(); }

  function get(id) {
    return read().pipelines.find((p) => p.id === id) || null;
  }
  // 按文档仓目录查重（不区分大小写/尾分隔符）；exceptId 用于排除自身。
  function findByDir(dir, exceptId = null) {
    const d = String(dir || '').trim().replace(/[\\/]+$/, '').toLowerCase();
    if (!d) return null;
    return read().pipelines.find((p) => p.id !== exceptId
      && String(p.solutionDir || '').trim().replace(/[\\/]+$/, '').toLowerCase() === d) || null;
  }
  function active() {
    const data = read();
    return data.pipelines.find((p) => p.id === data.activeId) || data.pipelines[0] || null;
  }

  function add({ name, solutionDir, codeDir, verifyDir } = {}) {
    const data = read();
    const explicit = clean(name);
    const entry = normalizeEntry({ id: newId(), name: explicit || t('pipeline.untitled'), nameCustom: !!explicit, solutionDir, codeDir, verifyDir });
    data.pipelines.push(entry);
    write(data);
    return entry;
  }

  function update(id, patch = {}) {
    const data = read();
    const it = data.pipelines.find((p) => p.id === id);
    if (!it) return null;
    if (patch.nameCustom === true) {
      it.nameCustom = true;
      if (patch.name !== undefined) it.name = clean(patch.name) || it.name;
    } else if (patch.nameCustom === false) {
      if (!it.nameCustom && patch.name !== undefined) it.name = clean(patch.name) || it.name;
    } else if (patch.name !== undefined) {
      it.name = clean(patch.name) || it.name;
    }
    if (patch.solutionDir !== undefined) it.solutionDir = clean(patch.solutionDir);
    if (patch.codeDir !== undefined) it.codeDir = clean(patch.codeDir);
    if (patch.verifyDir !== undefined) it.verifyDir = clean(patch.verifyDir);
    write(data);
    return it;
  }

  function remove(id) {
    const data = read();
    // 任意流水线都可删（含默认仓），但至少要保留一条，不能删空。
    if (data.pipelines.length <= 1) return { ok: false, error: 'last-one' };
    const idx = data.pipelines.findIndex((p) => p.id === id);
    if (idx < 0) return { ok: false, error: 'not-found' };
    data.pipelines.splice(idx, 1);
    if (data.activeId === id) data.activeId = data.pipelines[0].id;
    write(data);
    // 清掉该仓的独立配置目录（default 的 <dir>/config.json 属旧数据，保留不动）
    if (id !== 'default' && dir) {
      try { fs.rmSync(path.join(dir, 'repos', id), { recursive: true, force: true }); } catch { /* ignore */ }
    }
    return { ok: true, activeId: data.activeId };
  }

  function setActive(id) {
    const data = read();
    if (!data.pipelines.some((p) => p.id === id)) return null;
    data.activeId = id;
    write(data);
    return data.activeId;
  }

  return { read, write, list, get, findByDir, active, add, update, remove, setActive, configStore };
}
