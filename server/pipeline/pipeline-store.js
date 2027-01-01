import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { createUsConfigStore, normalizeUsConfig } from './us-config.js';
import { t } from '../i18n.js';

// 多流水线（多代码仓）注册表：列表 + 活动流水线。
// 本地文件仍作为兜底/镜像；接入任务队列数据库（kv）后，注册表与各流水线配置以数据库为准并同步到本机文件。
export function createPipelineRegistry({ dir, logger = console, kv = null } = {}) {
  const registryFile = dir ? path.join(dir, 'pipelines.json') : null;
  let kvApi = kv;
  let regCache = null;
  const cfgCache = new Map();
  const cfgStores = new Map();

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

  function readRegistryFile() {
    try {
      if (!registryFile || !fs.existsSync(registryFile)) return normalize({});
      return normalize(JSON.parse(fs.readFileSync(registryFile, 'utf8')));
    } catch (e) {
      logger?.warn?.('pipelines load failed', (e && e.message) || e);
      return normalize({});
    }
  }

  function writeRegistryFile(next) {
    if (!registryFile) return;
    try {
      fs.mkdirSync(path.dirname(registryFile), { recursive: true });
      const tmp = registryFile + '.tmp';
      fs.writeFileSync(tmp, JSON.stringify(next, null, 2), 'utf8');
      fs.renameSync(tmp, registryFile);
    } catch (e) { logger?.warn?.('pipelines save failed', (e && e.message) || e); }
  }

  function writeConfigFile(id, cfg) {
    try { createUsConfigStore({ file: storePaths(id).config, logger }).write(cfg); } catch { /* ignore */ }
  }

  function persistRegistry(next) {
    if (!kvApi) return;
    try {
      const p = kvApi.set('pipeline:registry', JSON.stringify(next));
      if (p && typeof p.catch === 'function') p.catch((e) => logger?.warn?.('pipeline registry db save failed', (e && e.message) || e));
    } catch { /* ignore */ }
  }

  function persistConfig(id, cfg) {
    if (!kvApi) return;
    try {
      const p = kvApi.set(`pipeline:config:${id}`, JSON.stringify(cfg));
      if (p && typeof p.catch === 'function') p.catch((e) => logger?.warn?.('pipeline config db save failed', (e && e.message) || e));
    } catch { /* ignore */ }
  }

  function configStore(id) {
    const key = id;
    if (!cfgStores.has(key)) {
      const p = storePaths(id).config;
      const fileStore = createUsConfigStore({ file: p, logger });
      cfgStores.set(key, {
        read() {
          if (cfgCache.has(key)) return { ...cfgCache.get(key) };
          const cfg = fileStore.read();
          cfgCache.set(key, cfg);
          return { ...cfg };
        },
        write(input) {
          const cfg = normalizeUsConfig(input);
          cfgCache.set(key, cfg);
          try { fileStore.write(cfg); } catch { /* ignore */ }
          persistConfig(key, cfg);
          return { ...cfg };
        },
      });
    }
    return cfgStores.get(key);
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
    if (!regCache) regCache = readRegistryFile();
    return normalize(regCache);
  }

  function write(data) {
    const next = normalize(data);
    regCache = next;
    writeRegistryFile(next);
    persistRegistry(next);
    return normalize(next);
  }

  function list() { return read(); }

  function get(id) {
    return read().pipelines.find((p) => p.id === id) || null;
  }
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
    if (data.pipelines.length <= 1) return { ok: false, error: 'last-one' };
    const idx = data.pipelines.findIndex((p) => p.id === id);
    if (idx < 0) return { ok: false, error: 'not-found' };
    data.pipelines.splice(idx, 1);
    if (data.activeId === id) data.activeId = data.pipelines[0].id;
    write(data);
    cfgCache.delete(id);
    cfgStores.delete(id);
    if (kvApi) {
      try { const p = kvApi.set(`pipeline:config:${id}`, ''); if (p && p.catch) p.catch(() => {}); } catch { /* ignore */ }
    }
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

  function attachKv(nextKv) {
    kvApi = nextKv || null;
  }

  async function syncFromDb() {
    if (!kvApi) return false;
    try {
      const rawReg = await kvApi.get('pipeline:registry');
      if (rawReg) {
        try {
          const norm = normalize(JSON.parse(rawReg));
          regCache = norm;
          writeRegistryFile(norm);
        } catch { /* keep local */ }
      } else {
        const local = read();
        writeRegistryFile(local);
        await kvApi.set('pipeline:registry', JSON.stringify(local));
      }
      const rows = await kvApi.list('pipeline:config:') || [];
      const seen = new Set();
      for (const r of rows) {
        const id = String(r.k || '').slice('pipeline:config:'.length);
        const raw = String(r.v || '').trim();
        if (!id || !raw) continue;
        try {
          const cfg = normalizeUsConfig(JSON.parse(raw));
          cfgCache.set(id, cfg);
          writeConfigFile(id, cfg);
          seen.add(id);
        } catch { /* skip bad row */ }
      }
      for (const p of read().pipelines) {
        if (seen.has(p.id)) continue;
        const existing = await kvApi.get(`pipeline:config:${p.id}`);
        if (existing) continue;
        const cfg = configStore(p.id).read();
        await kvApi.set(`pipeline:config:${p.id}`, JSON.stringify(cfg));
      }
      return true;
    } catch (e) {
      logger?.warn?.('pipeline registry db sync failed', (e && e.message) || e);
      return false;
    }
  }

  return { read, write, list, get, findByDir, active, add, update, remove, setActive, configStore, attachKv, syncFromDb };
}
