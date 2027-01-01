import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { createRequire } from 'node:module';

const ACCESS_MODES = new Set(['whitelist', 'all']);
const BASE_KEYS = new Set(['accessMode', 'whitelist', 'bindings', 'conversations', 'workDir', 'defaultAgent', 'channels']);
const clean = (v, max = 200) => String(v ?? '').trim().slice(0, max);
const requireCjs = createRequire(import.meta.url);

function normStrList(raw, max = 200) {
  if (!Array.isArray(raw)) return [];
  return raw.map((x) => clean(x, max)).filter(Boolean).slice(0, 500);
}

// 自动发现 demo_plugins/msg 下的单文件通道插件：每个 .js 同时导出收发实现、配置解析与界面字段元数据。
function loadChannelDefs(root, logger = console) {
  const base = String(root || process.cwd());
  const dir = path.join(base, 'demo_plugins', 'msg');
  let files = [];
  try {
    files = fs.readdirSync(dir).filter((f) => /\.(js|cjs)$/i.test(f) && !f.startsWith('_')).sort();
  } catch { return []; }
  const defs = [];
  for (const file of files) {
    const full = path.join(dir, file);
    try {
      const mod = requireCjs(full);
      const raw = mod && mod.default ? mod.default : mod;
      if (!raw || typeof raw !== 'object') continue;
      const id = clean(raw.id || raw.channelId || raw.name, 64);
      if (!id || typeof raw.start !== 'function' || typeof raw.send !== 'function') continue;
      const meta = raw.meta && typeof raw.meta === 'object' && !Array.isArray(raw.meta) ? raw.meta : {};
      const rel = path.relative(base, full).replace(/\\/g, '/');
      const fieldList = Array.isArray(meta.fields || raw.fields) ? (meta.fields || raw.fields) : [];
      defs.push({
        id,
        pluginPath: clean(raw.pluginPath, 500) || rel,
        titleKey: clean(raw.titleKey || meta.titleKey, 120),
        hintKey: clean(raw.hintKey || meta.hintKey, 120),
        title: meta.title || raw.title || '',
        hint: meta.hint || raw.hint || '',
        configJson: meta.configJson === true || raw.configJson === true,
        configJsonLabelKey: clean(meta.configJsonLabelKey || raw.configJsonLabelKey, 120),
        configJsonLabel: meta.configJsonLabel || raw.configJsonLabel || '',
        fields: fieldList.map((f) => ({
          key: clean(f && f.key, 120),
          labelKey: clean(f && f.labelKey, 120),
          label: (f && f.label) || '',
          placeholderKey: clean(f && f.placeholderKey, 120),
          placeholder: (f && f.placeholder) || '',
          example: (f && f.example) || '',
          dataField: clean(f && f.dataField, 120),
          secret: !!(f && f.secret === true),
          type: clean(f && f.type, 20),
          options: Array.isArray(f && f.options)
            ? f.options.map((o) => ({ value: clean(o && o.value, 120), label: (o && o.label) || '' })).filter((o) => o.value)
            : [],
        })).filter((f) => f.key),
        module: raw,
      });
    } catch (e) {
      logger?.warn?.('channel plugin load failed', file, (e && e.message) || e);
    }
  }
  const order = ['welink', 'dingtalk', 'weixin', 'email', 'js'];
  const rank = (id) => {
    const i = order.indexOf(String(id || '').toLowerCase());
    return i === -1 ? order.length : i;
  };
  defs.sort((a, b) => rank(a.id) - rank(b.id) || a.id.localeCompare(b.id));
  return defs;
}

function clearTargetKey(key) {
  if (key.startsWith('clear_')) return key.slice(6);
  const m = key.match(/^clear([A-Z].*)$/);
  if (!m) return '';
  const rest = m[1];
  return rest[0].toLowerCase() + rest.slice(1);
}

function applyChannelPatch(nextChannels, id, value, def) {
  const key = clean(id, 64);
  if (!key) return;
  const v = value && typeof value === 'object' && !Array.isArray(value) ? value : {};
  const cur = nextChannels[key] || { enabled: false, enabledByUser: false, pluginPath: def ? def.pluginPath : '', config: {} };
  const next = { ...cur, config: { ...(cur.config || {}) } };
  if (v.enabled !== undefined) { next.enabled = !!v.enabled; next.enabledByUser = true; }
  if (v.enabledByUser !== undefined) next.enabledByUser = v.enabledByUser === true;
  if (v.pluginPath !== undefined) next.pluginPath = clean(v.pluginPath, 500) || (def ? def.pluginPath : '') || next.pluginPath || '';
  const incoming = {};
  if (v.config && typeof v.config === 'object' && !Array.isArray(v.config)) Object.assign(incoming, v.config);
  for (const [k, val] of Object.entries(v)) {
    if (['id', 'enabled', 'enabledByUser', 'pluginPath', 'config'].includes(k)) continue;
    incoming[k] = val;
  }
  const fields = new Map(((def && def.fields) || []).map((f) => [f.key, f]));
  for (const [k, val] of Object.entries(incoming)) {
    const clearKey = clearTargetKey(k);
    if (clearKey) { delete next.config[clearKey]; delete next.config[k]; continue; }
    const field = fields.get(k);
    if (field && field.secret) {
      if (typeof val === 'string' && val === '') continue;
      next.config[k] = clean(val, 500);
    } else if (typeof val === 'string') {
      next.config[k] = val.trim();
    } else {
      next.config[k] = val;
    }
  }
  nextChannels[key] = next;
}

function normalizeConfig(raw, defs, defaultChannelId) {
  const r = raw && typeof raw === 'object' && !Array.isArray(raw) ? raw : {};
  const defMap = new Map((defs || []).map((d) => [d.id, d]));
  const channels = {};
  const addLegacy = (id, value) => {
    const key = clean(id, 64);
    if (!key) return;
    const v = value && typeof value === 'object' && !Array.isArray(value) ? value : {};
    const def = defMap.get(key);
    const cur = channels[key] || { enabled: false, enabledByUser: false, pluginPath: def ? def.pluginPath : '', config: {} };
    const next = { ...cur, config: { ...(cur.config || {}) } };
    if (v.enabled !== undefined) next.enabled = !!v.enabled;
    if (v.enabledByUser !== undefined) next.enabledByUser = v.enabledByUser === true;
    if (v.pluginPath !== undefined) next.pluginPath = clean(v.pluginPath, 500) || (def ? def.pluginPath : '') || next.pluginPath || '';
    if (v.config && typeof v.config === 'object' && !Array.isArray(v.config)) Object.assign(next.config, v.config);
    for (const [k, val] of Object.entries(v)) {
      if (['id', 'enabled', 'enabledByUser', 'pluginPath', 'config'].includes(k)) continue;
      next.config[k] = val;
    }
    channels[key] = next;
  };
  if (r.channels && typeof r.channels === 'object' && !Array.isArray(r.channels)) {
    for (const [id, v] of Object.entries(r.channels)) addLegacy(id, v);
  } else if (Array.isArray(r.channels)) {
    for (const v of r.channels) if (v && v.id) addLegacy(v.id, v);
  }
  for (const [k, v] of Object.entries(r)) {
    if (BASE_KEYS.has(k)) continue;
    if (!v || typeof v !== 'object' || Array.isArray(v)) continue;
    addLegacy(k, v);
  }
  for (const def of defs || []) {
    if (!channels[def.id]) channels[def.id] = { enabled: false, enabledByUser: false, pluginPath: def.pluginPath || '', config: {} };
    channels[def.id].pluginPath = channels[def.id].pluginPath || def.pluginPath || '';
  }
  for (const entry of Object.values(channels)) {
    entry.enabled = !!entry.enabled;
    entry.enabledByUser = entry.enabledByUser === true;
    const cleaned = {};
    for (const [k, val] of Object.entries(entry.config && typeof entry.config === 'object' && !Array.isArray(entry.config) ? entry.config : {})) {
      cleaned[k] = typeof val === 'string' ? val.trim() : val;
    }
    entry.config = cleaned;
  }
  const defaultCh = clean(defaultChannelId, 64) || 'default';
  const whitelist = (Array.isArray(r.whitelist) ? r.whitelist : []).map((x) => ({
    channel: clean(x && x.channel, 64) || defaultCh,
    userId: clean(x && x.userId),
    conversationId: clean(x && x.conversationId),
  })).filter((x) => x.userId || x.conversationId).slice(0, 500);
  const bindings = (Array.isArray(r.bindings) ? r.bindings : []).map((x) => ({
    channel: clean(x && x.channel, 64) || defaultCh,
    userId: clean(x && x.userId),
    projectId: clean(x && x.projectId, 200),
  })).filter((x) => x.userId && x.projectId).slice(0, 1000);
  const conversations = (Array.isArray(r.conversations) ? r.conversations : []).map((x) => ({
    channel: clean(x && x.channel, 64) || defaultCh,
    conversationId: clean(x && x.conversationId, 300),
    workDir: clean(x && x.workDir, 2000),
    agentId: clean(x && x.agentId, 120),
  })).filter((x) => x.conversationId && (x.workDir || x.agentId)).slice(0, 1000);
  return {
    accessMode: ACCESS_MODES.has(r.accessMode) ? r.accessMode : 'all',
    whitelist,
    bindings,
    conversations,
    workDir: clean(r.workDir, 2000),
    defaultAgent: clean(r.defaultAgent, 120),
    channels,
  };
}

function atomicWrite(file, data) {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  const tmp = `${file}.tmp`;
  fs.writeFileSync(tmp, JSON.stringify(data, null, 2), 'utf8');
  fs.renameSync(tmp, file);
}

export function createChannelStore({ dir, root = process.cwd(), logger = console, envFile = '', kv = null, sec = null } = {}) {
  const configFile = path.join(dir, 'config.json');
  const originsFile = path.join(dir, 'task-origins.json');
  const sessionsFile = path.join(dir, 'sessions.json');
  const messagesFile = path.join(dir, 'messages.json');
  const channelDefs = loadChannelDefs(root, logger);
  const defaultChannelId = channelDefs[0] ? channelDefs[0].id : 'default';
  let cfg = normalizeConfig({}, channelDefs, defaultChannelId);
  let origins = {};
  let projectSessions = {};
  let conversationSessions = {};
  let agentSessions = {};
  let messages = [];

  function decodeConfigText(text) {
    const raw = JSON.parse(text);
    if (raw && typeof raw === 'object' && raw.encrypted && sec) {
      return JSON.parse(sec.open(JSON.parse(raw.encrypted)));
    }
    return raw;
  }
  try {
    if (fs.existsSync(configFile)) cfg = normalizeConfig(decodeConfigText(fs.readFileSync(configFile, 'utf8')), channelDefs, defaultChannelId);
  } catch (e) { logger?.warn?.('channels config load failed', (e && e.message) || e); }
  try {
    if (fs.existsSync(originsFile)) {
      const o = JSON.parse(fs.readFileSync(originsFile, 'utf8'));
      if (o && typeof o === 'object' && !Array.isArray(o)) origins = o;
    }
  } catch { origins = {}; }
  try {
    if (fs.existsSync(sessionsFile)) {
      const loaded = normalizeSessionsFile(JSON.parse(fs.readFileSync(sessionsFile, 'utf8')));
      projectSessions = loaded.sessions;
      conversationSessions = loaded.conversations;
      agentSessions = loaded.agentSessions || {};
    }
  } catch (e) { projectSessions = {}; conversationSessions = {}; agentSessions = {}; logger?.warn?.('channels sessions load failed', (e && e.message) || e); }
  try {
    if (fs.existsSync(messagesFile)) {
      const loaded = JSON.parse(fs.readFileSync(messagesFile, 'utf8'));
      const list = Array.isArray(loaded) ? loaded : (Array.isArray(loaded?.messages) ? loaded.messages : []);
      messages = list.map(normalizeMessage).filter(Boolean);
    }
  } catch (e) { messages = []; logger?.warn?.('channels messages load failed', (e && e.message) || e); }

  function persistConfig() {
    try {
      const full = JSON.stringify(cfg);
      if (kv && typeof kv.setChannelConfig === 'function') {
        const stored = sec ? JSON.stringify(sec.seal(full)) : full;
        const p = kv.setChannelConfig(stored);
        if (p && typeof p.catch === 'function') p.catch((e) => logger?.warn?.('channels config db save failed', (e && e.message) || e));
      }
      atomicWrite(configFile, sec ? { encrypted: JSON.stringify(sec.seal(full)) } : cfg);
    } catch (e) { logger?.warn?.('channels config save failed', (e && e.message) || e); }
  }

  async function syncFromDb() {
    if (!kv || typeof kv.getChannelConfig !== 'function') return false;
    try {
      const raw = await kv.getChannelConfig();
      if (raw && String(raw).trim()) {
        const loaded = sec ? JSON.parse(sec.open(JSON.parse(raw))) : JSON.parse(raw);
        cfg = normalizeConfig(loaded, channelDefs, defaultChannelId);
        try { atomicWrite(configFile, sec ? { encrypted: JSON.stringify(sec.seal(JSON.stringify(cfg))) } : cfg); } catch { /* ignore */ }
      } else {
        persistConfig();
      }
      return true;
    } catch (e) {
      logger?.warn?.('channels config db load failed', (e && e.message) || e);
      return false;
    }
  }
  function persistOrigins() { try { atomicWrite(originsFile, origins); } catch (e) { logger?.warn?.('channels origins save failed', (e && e.message) || e); } }
  function persistSessions() { try { atomicWrite(sessionsFile, { sessions: projectSessions, conversations: conversationSessions, agentSessions }); } catch (e) { logger?.warn?.('channels sessions save failed', (e && e.message) || e); } }
  function persistMessages() { try { atomicWrite(messagesFile, { messages }); } catch (e) { logger?.warn?.('channels messages save failed', (e && e.message) || e); } }

  function defById(id) {
    const cid = clean(id, 64);
    return channelDefs.find((d) => d.id === cid) || null;
  }

  function reloadConfig() {
    try {
      if (fs.existsSync(configFile)) cfg = normalizeConfig(decodeConfigText(fs.readFileSync(configFile, 'utf8')), channelDefs, defaultChannelId);
    } catch (e) { logger?.warn?.('channels config reload failed', (e && e.message) || e); }
    return cfg;
  }

  function effectiveChannel(id) {
    const cid = clean(id, 64);
    const def = defById(cid);
    const entry = cfg.channels[cid] || { enabled: false, enabledByUser: false, pluginPath: def ? def.pluginPath : '', config: {} };
    let config = { ...(entry.config || {}) };
    let enabled = !!entry.enabled;
    let meta = {};
    const resolver = def && def.module && typeof def.module.resolveConfig === 'function' ? def.module : null;
    if (resolver) {
      try {
        const r = resolver.resolveConfig({
          storedConfig: { ...(entry.config || {}) },
          storedEnabled: entry.enabled,
          enabledByUser: entry.enabledByUser === true,
          root,
          envFile,
        });
        if (r && typeof r === 'object') {
          if (r.config && typeof r.config === 'object' && !Array.isArray(r.config)) config = { ...config, ...r.config };
          if (r.enabled !== undefined) enabled = !!r.enabled;
          if (r.meta && typeof r.meta === 'object' && !Array.isArray(r.meta)) meta = r.meta;
        }
      } catch (e) { logger?.warn?.('channel config resolve failed', cid, (e && e.message) || e); }
    }
    return { id: cid, enabled, pluginPath: entry.pluginPath || (def ? def.pluginPath : '') || '', config, meta };
  }

  function publicConfig() {
    const list = channelDefs.length
      ? channelDefs
      : Object.keys(cfg.channels).map((id) => ({ id, pluginPath: cfg.channels[id].pluginPath || '', titleKey: '', hintKey: '', title: '', hint: '', configJson: false, configJsonLabelKey: '', configJsonLabel: '', fields: [] }));
    const channels = list.map((def) => {
      const eff = effectiveChannel(def.id);
      const secretKeys = new Set((def.fields || []).filter((f) => f.secret).map((f) => f.key));
      const pubCfg = {};
      for (const [k, v] of Object.entries(eff.config || {})) if (!secretKeys.has(k)) pubCfg[k] = v;
      const secretsSet = {};
      for (const f of (def.fields || [])) if (f.secret) secretsSet[f.key] = !!eff.config?.[f.key];
      return {
        id: def.id,
        titleKey: def.titleKey || '',
        hintKey: def.hintKey || '',
        title: def.title || '',
        hint: def.hint || '',
        fields: def.fields || [],
        configJson: !!def.configJson,
        configJsonLabelKey: def.configJsonLabelKey || '',
        configJsonLabel: def.configJsonLabel || '',
        enabled: eff.enabled,
        pluginPath: eff.pluginPath,
        config: pubCfg,
        secretsSet,
        hasTest: typeof (def.module && def.module.testInterface) === 'function',
        meta: eff.meta || {},
      };
    });
    return {
      accessMode: cfg.accessMode,
      whitelist: cfg.whitelist,
      bindings: cfg.bindings,
      conversations: cfg.conversations,
      workDir: cfg.workDir,
      defaultAgent: cfg.defaultAgent,
      channels,
      updatedAt: Date.now(),
    };
  }

  function update(patch = {}) {
    const p = patch && typeof patch === 'object' ? patch : {};
    const next = JSON.parse(JSON.stringify(cfg));
    const defMap = new Map(channelDefs.map((d) => [d.id, d]));
    if (p.accessMode !== undefined) next.accessMode = ACCESS_MODES.has(p.accessMode) ? p.accessMode : next.accessMode;
    if (p.whitelist !== undefined) next.whitelist = p.whitelist;
    if (p.bindings !== undefined) next.bindings = p.bindings;
    if (p.conversations !== undefined) next.conversations = p.conversations;
    if (p.workDir !== undefined) next.workDir = p.workDir;
    if (p.defaultAgent !== undefined) next.defaultAgent = p.defaultAgent;
    if (p.channels !== undefined) {
      const list = Array.isArray(p.channels)
        ? p.channels
        : (p.channels && typeof p.channels === 'object' ? Object.entries(p.channels).map(([id, v]) => ({ id, ...(v || {}) })) : []);
      for (const item of list) {
        if (!item || !item.id) continue;
        applyChannelPatch(next.channels, item.id, item, defMap.get(clean(item.id, 64)));
      }
    }
    for (const [k, v] of Object.entries(p)) {
      if (BASE_KEYS.has(k) || k === 'channels') continue;
      if (!v || typeof v !== 'object' || Array.isArray(v)) continue;
      applyChannelPatch(next.channels, k, v, defMap.get(clean(k, 64)));
    }
    cfg = normalizeConfig(next, channelDefs, defaultChannelId);
    persistConfig();
    return publicConfig();
  }

  function isAllowed(channel, msg = {}) {
    if (cfg.accessMode === 'all') return true;
    if (!cfg.whitelist.length) return true;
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

  function conversationWorkDir(channel, conversationId) {
    const ch = clean(channel, 64);
    const cid = clean(conversationId, 300);
    if (!ch || !cid) return '';
    const hit = cfg.conversations.find((c) => c.channel === ch && c.conversationId === cid && c.workDir);
    return hit ? hit.workDir : '';
  }

  function conversationAgent(channel, conversationId) {
    const ch = clean(channel, 64);
    const cid = clean(conversationId, 300);
    if (!ch || !cid) return '';
    const hit = cfg.conversations.find((c) => c.channel === ch && c.conversationId === cid && c.agentId);
    return hit ? hit.agentId : '';
  }

  function setBinding({ channel, userId, projectId }) {
    const ch = clean(channel, 64) || defaultChannelId;
    const uid = clean(userId);
    if (!uid) return null;
    const list = cfg.bindings.filter((b) => !(b.channel === ch && b.userId === uid));
    if (projectId) list.push({ channel: ch, userId: uid, projectId: clean(projectId) });
    cfg = normalizeConfig({ ...cfg, bindings: list }, channelDefs, defaultChannelId);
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

  function getProjectSession(projectId) {
    const id = clean(projectId, 200);
    if (!id) return null;
    const hit = projectSessions[id];
    return hit ? { ...hit } : null;
  }

  function setProjectSession(projectId, patch = {}) {
    const id = clean(projectId, 200);
    if (!id) return null;
    const prev = projectSessions[id] || {};
    const merged = normalizeProjectSession({ ...prev, ...(patch || {}), projectId: id });
    if (!merged) return null;
    merged.createdAt = Number(prev.createdAt) || merged.createdAt;
    merged.updatedAt = Date.now();
    projectSessions = { ...projectSessions, [id]: merged };
    persistSessions();
    return { ...merged };
  }

  function clearProjectSession(projectId) {
    const id = clean(projectId, 200);
    if (!id || !projectSessions[id]) return false;
    const next = { ...projectSessions };
    delete next[id];
    projectSessions = next;
    persistSessions();
    return true;
  }

  function listProjectSessions() {
    return Object.values(projectSessions).map((s) => ({ ...s }));
  }

  function getConversationSession(key) {
    const id = cleanConversationKey(key);
    if (!id) return null;
    const hit = conversationSessions[id];
    return hit ? { ...hit } : null;
  }

  function setConversationSession(key, patch = {}) {
    const id = cleanConversationKey(key);
    if (!id) return null;
    const prev = conversationSessions[id] || {};
    const merged = normalizeConversationSession({ ...prev, ...(patch || {}), key: id });
    if (!merged) return null;
    merged.createdAt = Number(prev.createdAt) || merged.createdAt;
    merged.updatedAt = Date.now();
    conversationSessions = { ...conversationSessions, [id]: merged };
    persistSessions();
    return { ...merged };
  }

  function clearConversationSession(key) {
    const id = cleanConversationKey(key);
    if (!id || !conversationSessions[id]) return false;
    const next = { ...conversationSessions };
    delete next[id];
    conversationSessions = next;
    persistSessions();
    return true;
  }

  function listConversationSessions() {
    return Object.values(conversationSessions).map((s) => ({ ...s }));
  }

  function agentSessionKey(channel, conversationId, agentId) {
    const ch = clean(channel, 64);
    const cid = clean(conversationId, 300);
    const aid = clean(agentId, 120);
    return ch && cid && aid ? `${ch}:${cid}::${aid}` : '';
  }

  function getAgentSession(channel, conversationId, agentId) {
    const id = agentSessionKey(channel, conversationId, agentId);
    if (!id) return null;
    const hit = agentSessions[id];
    return hit ? { ...hit } : null;
  }

  function setAgentSession(channel, conversationId, agentId, patch = {}) {
    const id = agentSessionKey(channel, conversationId, agentId);
    if (!id) return null;
    const prev = agentSessions[id] || {};
    const merged = normalizeConversationSession({
      ...prev,
      ...(patch || {}),
      key: id,
      channel: clean(channel, 64),
      conversationId: clean(conversationId, 300),
      agentId: clean(agentId, 120),
    });
    if (!merged) return null;
    merged.createdAt = Number(prev.createdAt) || merged.createdAt;
    merged.updatedAt = Date.now();
    agentSessions = { ...agentSessions, [id]: merged };
    persistSessions();
    return { ...merged };
  }

  function clearAgentSession(channel, conversationId, agentId) {
    const id = agentSessionKey(channel, conversationId, agentId);
    if (!id || !agentSessions[id]) return false;
    const next = { ...agentSessions };
    delete next[id];
    agentSessions = next;
    persistSessions();
    return true;
  }

  function listAgentSessions() {
    return Object.values(agentSessions).map((s) => ({ ...s }));
  }

  function addMessage(rec = {}) {
    const item = normalizeMessage({
      id: clean(rec.id, 120) || `m_${Date.now().toString(36)}_${crypto.randomBytes(4).toString('hex')}`,
      channel: rec.channel,
      userId: rec.userId,
      conversationId: rec.conversationId,
      conversationName: rec.conversationName,
      question: rec.question,
      answer: rec.answer,
      workflowPath: rec.workflowPath,
      sessionId: rec.sessionId,
      agentId: rec.agentId,
      marker: rec.marker,
      status: rec.status || 'pending',
      simulated: rec.simulated === true,
      receivedAt: rec.receivedAt || Date.now(),
      repliedAt: rec.repliedAt || 0,
    });
    if (!item) return null;
    messages.push(item);
    if (messages.length > 500) messages = messages.slice(-500);
    persistMessages();
    return { ...item };
  }

  function updateMessage(id, patch = {}) {
    const key = clean(id, 120);
    const idx = key ? messages.findIndex((m) => m.id === key) : -1;
    if (idx < 0) return null;
    const merged = normalizeMessage({ ...messages[idx], ...(patch && typeof patch === 'object' ? patch : {}), id: key });
    if (!merged) return null;
    messages[idx] = merged;
    persistMessages();
    return { ...merged };
  }

  function listMessages({ channel = '', limit = 200 } = {}) {
    const ch = clean(channel, 64);
    let list = ch ? messages.filter((m) => m.channel === ch) : messages.slice();
    list.sort((a, b) => (Number(b.receivedAt) || 0) - (Number(a.receivedAt) || 0));
    const n = Number(limit);
    if (Number.isFinite(n) && n > 0) list = list.slice(0, Math.min(2000, n));
    return list.map((m) => ({ ...m }));
  }

  return {
    raw: () => cfg,
    syncFromDb,
    channelIds: () => Object.keys(cfg.channels),
    channelDefs: () => channelDefs.map(({ module: _m, ...d }) => ({ ...d, fields: (d.fields || []).map((f) => ({ ...f })) })),
    channelModule: (id) => { const def = defById(id); return def ? def.module || null : null; },
    defaultChannelId: () => defaultChannelId,
    effectiveChannel,
    reloadConfig,
    publicConfig,
    update,
    isAllowed,
    findBinding,
    setBinding,
    workDir: () => cfg.workDir || '',
    defaultAgent: () => cfg.defaultAgent || '',
    conversationWorkDir,
    conversationAgent,
    recordTaskOrigin,
    getTaskOrigin,
    deleteTaskOrigin,
    channelTokenFor,
    getProjectSession,
    setProjectSession,
    clearProjectSession,
    listProjectSessions,
    getConversationSession,
    setConversationSession,
    clearConversationSession,
    listConversationSessions,
    getAgentSession,
    setAgentSession,
    clearAgentSession,
    listAgentSessions,
    addMessage,
    updateMessage,
    listMessages,
  };
}

function normalizeMessage(raw) {
  const r = raw && typeof raw === 'object' && !Array.isArray(raw) ? raw : {};
  const id = clean(r.id, 120);
  const channel = clean(r.channel, 64);
  if (!id || !channel) return null;
  return {
    id,
    channel,
    userId: clean(r.userId, 200),
    conversationId: clean(r.conversationId, 300),
    conversationName: clean(r.conversationName, 300),
    question: String(r.question == null ? '' : r.question).slice(0, 8000),
    answer: String(r.answer == null ? '' : r.answer).slice(0, 16000),
    workflowPath: clean(r.workflowPath, 2000),
    sessionId: clean(r.sessionId, 200),
    agentId: clean(r.agentId, 120),
    marker: clean(r.marker, 120),
    status: ['pending', 'running', 'done', 'failed'].includes(clean(r.status, 20)) ? clean(r.status, 20) : 'pending',
    simulated: r.simulated === true,
    receivedAt: Number(r.receivedAt) || 0,
    repliedAt: Number(r.repliedAt) || 0,
  };
}

const cleanConversationKey = (v) => clean(v, 400);

function normalizeProjectSession(raw) {
  const r = raw && typeof raw === 'object' && !Array.isArray(raw) ? raw : {};
  const projectId = clean(r.projectId, 200);
  const sessionId = clean(r.sessionId, 200);
  if (!projectId || !sessionId) return null;
  const out = {
    projectId,
    cwd: clean(r.cwd, 2000),
    sessionId,
    agentId: clean(r.agentId, 120),
    agentCmd: clean(r.agentCmd, 500),
    createdAt: Number(r.createdAt) || Date.now(),
    updatedAt: Number(r.updatedAt) || Date.now(),
  };
  if (clean(r.lastWorkflowJobId, 200)) out.lastWorkflowJobId = clean(r.lastWorkflowJobId, 200);
  return out;
}

function normalizeProjectSessions(raw) {
  const src = raw && typeof raw === 'object' && !Array.isArray(raw) ? raw : {};
  const list = src.sessions && typeof src.sessions === 'object' && !Array.isArray(src.sessions) ? src.sessions : {};
  const sessions = {};
  for (const [key, value] of Object.entries(list)) {
    const p = normalizeProjectSession({ ...(value || {}), projectId: (value && value.projectId) || key });
    if (p) sessions[p.projectId] = p;
  }
  return { sessions };
}

function normalizeConversationSession(raw) {
  const r = raw && typeof raw === 'object' && !Array.isArray(raw) ? raw : {};
  const channel = clean(r.channel, 64);
  const conversationId = clean(r.conversationId, 300);
  const key = cleanConversationKey(r.key) || (channel && conversationId ? `${channel}:${conversationId}` : '');
  const sessionId = clean(r.sessionId, 200);
  if (!key || !sessionId) return null;
  const out = {
    key,
    channel,
    conversationId,
    name: clean(r.name, 300),
    projectId: clean(r.projectId, 200),
    cwd: clean(r.cwd, 2000),
    sessionId,
    agentId: clean(r.agentId, 120),
    agentCmd: clean(r.agentCmd, 500),
    createdAt: Number(r.createdAt) || Date.now(),
    updatedAt: Number(r.updatedAt) || Date.now(),
  };
  if (clean(r.lastWorkflowJobId, 200)) out.lastWorkflowJobId = clean(r.lastWorkflowJobId, 200);
  if (clean(r.lastDoneToken, 200)) out.lastDoneToken = clean(r.lastDoneToken, 200);
  const workflowPaths = (Array.isArray(r.workflowPaths) ? r.workflowPaths : [])
    .map((x) => clean(x, 2000)).filter(Boolean).slice(0, 50);
  if (workflowPaths.length) out.workflowPaths = workflowPaths;
  if (r.agentPinned === true) out.agentPinned = true;
  if (r.simulated === true) out.simulated = true;
  return out;
}

function normalizeSessionsFile(raw) {
  const src = raw && typeof raw === 'object' && !Array.isArray(raw) ? raw : {};
  const projectSessions = normalizeProjectSessions(src).sessions;
  const list = src.conversations && typeof src.conversations === 'object' && !Array.isArray(src.conversations) ? src.conversations : {};
  const conversations = {};
  for (const [key, value] of Object.entries(list)) {
    const c = normalizeConversationSession({ ...(value || {}), key: (value && value.key) || key });
    if (c) conversations[c.key] = c;
  }
  const agentList = src.agentSessions && typeof src.agentSessions === 'object' && !Array.isArray(src.agentSessions) ? src.agentSessions : {};
  const agentSessions = {};
  for (const [key, value] of Object.entries(agentList)) {
    const c = normalizeConversationSession({ ...(value || {}), key: (value && value.key) || key });
    if (c) agentSessions[c.key] = c;
  }
  return { sessions: projectSessions, conversations, agentSessions };
}
