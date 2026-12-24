import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';

const ACCESS_MODES = new Set(['whitelist', 'all']);
const clean = (v, max = 200) => String(v ?? '').trim().slice(0, max);

function normStrList(raw, max = 200) {
  if (!Array.isArray(raw)) return [];
  return raw.map((x) => clean(x, max)).filter(Boolean).slice(0, 500);
}

function normalizeConfig(raw) {
  const r = raw && typeof raw === 'object' ? raw : {};
  const wr = Array.isArray(r.whitelist) ? r.whitelist : [];
  const br = Array.isArray(r.bindings) ? r.bindings : [];
  const ding = r.dingtalk && typeof r.dingtalk === 'object' ? r.dingtalk : {};
  const custom = r.custom && typeof r.custom === 'object' ? r.custom : {};
  return {
    accessMode: ACCESS_MODES.has(r.accessMode) ? r.accessMode : 'whitelist',
    whitelist: wr.map((x) => ({
      channel: clean(x?.channel, 64) || 'dingtalk',
      userId: clean(x?.userId),
      conversationId: clean(x?.conversationId),
    })).filter((x) => x.userId || x.conversationId).slice(0, 500),
    bindings: br.map((x) => ({
      channel: clean(x?.channel, 64) || 'dingtalk',
      userId: clean(x?.userId),
      projectId: clean(x?.projectId, 200),
    })).filter((x) => x.userId && x.projectId).slice(0, 1000),
    dingtalk: {
      enabled: !!ding.enabled,
      appKey: clean(ding.appKey),
      appSecret: clean(ding.appSecret, 500),
      pluginPath: clean(ding.pluginPath, 500) || 'demo_plugins/dingtalk.js',
    },
    custom: {
      enabled: !!custom.enabled,
      pluginPath: clean(custom.pluginPath, 500) || 'demo_plugins/channel.js',
      config: custom.config && typeof custom.config === 'object' && !Array.isArray(custom.config) ? custom.config : {},
    },
  };
}

function atomicWrite(file, data) {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  const tmp = `${file}.tmp`;
  fs.writeFileSync(tmp, JSON.stringify(data, null, 2), 'utf8');
  fs.renameSync(tmp, file);
}

export function createChannelStore({ dir, logger = console } = {}) {
  const configFile = path.join(dir, 'config.json');
  const originsFile = path.join(dir, 'task-origins.json');
  let cfg = normalizeConfig({});
  let origins = {};

  try {
    if (fs.existsSync(configFile)) cfg = normalizeConfig(JSON.parse(fs.readFileSync(configFile, 'utf8')));
  } catch (e) { logger?.warn?.('channels config load failed', (e && e.message) || e); }
  try {
    if (fs.existsSync(originsFile)) {
      const o = JSON.parse(fs.readFileSync(originsFile, 'utf8'));
      if (o && typeof o === 'object' && !Array.isArray(o)) origins = o;
    }
  } catch { origins = {}; }

  function persistConfig() { try { atomicWrite(configFile, cfg); } catch (e) { logger?.warn?.('channels config save failed', (e && e.message) || e); } }
  function persistOrigins() { try { atomicWrite(originsFile, origins); } catch (e) { logger?.warn?.('channels origins save failed', (e && e.message) || e); } }

  function envDingtalk() {
    return {
      appKey: clean(process.env.DEVFLOW_DINGTALK_APP_KEY || ''),
      appSecret: clean(process.env.DEVFLOW_DINGTALK_APP_SECRET || '', 500),
    };
  }

  function effectiveDingtalk() {
    const env = envDingtalk();
    return {
      ...cfg.dingtalk,
      appKey: env.appKey || cfg.dingtalk.appKey,
      appSecret: env.appSecret || cfg.dingtalk.appSecret,
      envAppKey: !!env.appKey,
      envAppSecret: !!env.appSecret,
    };
  }

  function publicConfig() {
    const eff = effectiveDingtalk();
    return {
      accessMode: cfg.accessMode,
      whitelist: cfg.whitelist,
      bindings: cfg.bindings,
      dingtalk: {
        enabled: cfg.dingtalk.enabled,
        appKey: cfg.dingtalk.appKey,
        appSecret: '',
        appSecretSet: !!cfg.dingtalk.appSecret || eff.envAppSecret,
        envAppKey: eff.envAppKey,
        envAppSecret: eff.envAppSecret,
        pluginPath: cfg.dingtalk.pluginPath,
      },
      custom: {
        enabled: cfg.custom.enabled,
        pluginPath: cfg.custom.pluginPath,
        config: cfg.custom.config,
      },
      updatedAt: Date.now(),
    };
  }

  function update(patch = {}) {
    const p = patch && typeof patch === 'object' ? patch : {};
    const next = JSON.parse(JSON.stringify(cfg));
    if (p.accessMode !== undefined) next.accessMode = ACCESS_MODES.has(p.accessMode) ? p.accessMode : next.accessMode;
    if (p.whitelist !== undefined) next.whitelist = p.whitelist;
    if (p.bindings !== undefined) next.bindings = p.bindings;
    if (p.dingtalk && typeof p.dingtalk === 'object') {
      const d = p.dingtalk;
      if (d.enabled !== undefined) next.dingtalk.enabled = !!d.enabled;
      if (d.appKey !== undefined) next.dingtalk.appKey = clean(d.appKey);
      if (d.pluginPath !== undefined) next.dingtalk.pluginPath = clean(d.pluginPath, 500) || 'demo_plugins/dingtalk.js';
      if (d.clearAppSecret === true) next.dingtalk.appSecret = '';
      else if (typeof d.appSecret === 'string' && d.appSecret !== '') next.dingtalk.appSecret = clean(d.appSecret, 500);
    }
    if (p.custom && typeof p.custom === 'object') {
      const c = p.custom;
      if (c.enabled !== undefined) next.custom.enabled = !!c.enabled;
      if (c.pluginPath !== undefined) next.custom.pluginPath = clean(c.pluginPath, 500) || 'demo_plugins/channel.js';
      if (c.config && typeof c.config === 'object' && !Array.isArray(c.config)) next.custom.config = c.config;
    }
    cfg = normalizeConfig(next);
    persistConfig();
    return publicConfig();
  }

  function isAllowed(channel, msg = {}) {
    if (cfg.accessMode === 'all') return true;
    const userId = clean(msg.userId);
    const convId = clean(msg.conversationId);
    return cfg.whitelist.some((w) => {
      if (w.channel && w.channel !== '*' && w.channel !== channel) return false;
      if (w.userId && w.userId !== userId) return false;
      if (w.conversationId && w.conversationId !== convId) return false;
      return !!(w.userId || w.conversationId);
    });
  }

  function findBinding(channel, userId) {
    const uid = clean(userId);
    const hit = cfg.bindings.find((b) => b.channel === channel && b.userId === uid && b.projectId);
    return hit ? hit.projectId : '';
  }

  function setBinding({ channel, userId, projectId }) {
    const ch = clean(channel, 64) || 'dingtalk';
    const uid = clean(userId);
    if (!uid) return null;
    const list = cfg.bindings.filter((b) => !(b.channel === ch && b.userId === uid));
    if (projectId) list.push({ channel: ch, userId: uid, projectId: clean(projectId) });
    cfg = normalizeConfig({ ...cfg, bindings: list });
    persistConfig();
    return cfg.bindings;
  }

  function recordTaskOrigin(taskId, origin) {
    const id = clean(taskId, 200);
    if (!id || !origin || !origin.channel) return;
    origins[id] = {
      channel: clean(origin.channel, 64),
      userId: clean(origin.userId),
      conversationId: clean(origin.conversationId),
      extra: origin.extra && typeof origin.extra === 'object' ? origin.extra : {},
      createdAt: Date.now(),
    };
    persistOrigins();
  }

  function getTaskOrigin(taskId) {
    const o = origins[clean(taskId, 200)];
    return o ? { ...o, extra: o.extra && typeof o.extra === 'object' ? o.extra : {} } : null;
  }

  function deleteTaskOrigin(taskId) { delete origins[clean(taskId, 200)]; persistOrigins(); }

  function channelTokenFor(channel) {
    return crypto.createHash('sha256').update(`${channel}:${Date.now()}:${Math.random()}`).digest('hex').slice(0, 32);
  }

  return {
    raw: () => cfg,
    effectiveDingtalk,
    publicConfig,
    update,
    isAllowed,
    findBinding,
    setBinding,
    recordTaskOrigin,
    getTaskOrigin,
    deleteTaskOrigin,
    channelTokenFor,
  };
}
