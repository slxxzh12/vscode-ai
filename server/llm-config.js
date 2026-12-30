import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import { isVisionModel, pickDefaultModel } from '@devflow/shared/llm-presets';

export function opencodeConfigDir() {
  return process.env.DEVFLOW_OPENCODE_CONFIG || path.join(os.homedir(), '.config', 'opencode');
}

export function stripJsonc(text) {
  return String(text).replace(/^\uFEFF/, '').replace(/\/\*[\s\S]*?\*\//g, '').replace(/(^|[^:])\/\/.*$/gm, '$1');
}

// 常见 provider 的上游 baseURL 兜底：配置里未写 options.baseURL 时使用（显式配置优先）
export const DEFAULT_BASE_URLS = {
  deepseek: 'https://api.deepseek.com/v1',
};

function readConfigFile(dir) {
  for (const name of ['opencode.json', 'opencode.jsonc']) {
    const f = path.join(dir, name);
    try { return fs.readFileSync(f, 'utf8'); } catch { /* next */ }
  }
  return null;
}

export function loadOpencodeProviders({ dir = opencodeConfigDir() } = {}) {
  const raw = readConfigFile(dir);
  if (raw == null) return { providers: [], defaultProvider: null, model: '' };
  let json;
  try { json = JSON.parse(raw); } catch { try { json = JSON.parse(stripJsonc(raw)); } catch { return { providers: [], defaultProvider: null, model: '' }; } }
  const providers = [];
  for (const [id, p] of Object.entries(json.provider || {})) {
    const o = (p && p.options) || {};
    const jsProxy = o.jsProxy === true;
    const apiKeysRaw = Array.isArray(o.apiKeys) ? o.apiKeys : (o.apiKey ? [o.apiKey] : []);
    providers.push({
      id,
      name: (p && p.name) || id,
      baseURL: jsProxy ? '' : (o.baseURL || DEFAULT_BASE_URLS[id] || ''),
      apiKeysRaw,
      models: Object.keys((p && p.models) || {}),
      jsProxy,
    });
  }
  const model = typeof json.model === 'string' ? json.model : '';
  const modelPid = model.includes('/') ? model.split('/')[0] : '';
  const defaultProvider = modelPid && providers.some((p) => p.id === modelPid)
    ? modelPid
    : (providers[0] ? providers[0].id : null);
  return { providers, defaultProvider, model };
}

function jwtSubject(token) {
  if (typeof token !== 'string') return '';
  const parts = token.split('.');
  if (parts.length !== 3) return '';
  try {
    const payload = JSON.parse(Buffer.from(parts[1].replace(/-/g, '+').replace(/_/g, '/'), 'base64').toString('utf8'));
    return typeof payload.sub === 'string' ? payload.sub.trim() : '';
  } catch { return ''; }
}

// 本机当前工号：优先环境变量，其次 opencode 配置里 DevFlow 代理 JWT 的 sub 声明。
export function detectEmployeeId({ dir = opencodeConfigDir(), env = process.env } = {}) {
  const override = env.DEVFLOW_EMPLOYEE_ID;
  if (typeof override === 'string' && override.trim()) return override.trim();
  const raw = readConfigFile(dir);
  if (raw == null) return '';
  let json;
  try { json = JSON.parse(raw); } catch { try { json = JSON.parse(stripJsonc(raw)); } catch { return ''; } }
  for (const p of Object.values(json.provider || {})) {
    const o = (p && p.options) || {};
    const keys = Array.isArray(o.apiKeys) ? o.apiKeys : (o.apiKey ? [o.apiKey] : []);
    for (const k of keys) {
      const sub = jwtSubject(resolveApiKey(k, env));
      if (sub) return sub;
    }
  }
  return '';
}

export function resolveApiKey(raw, env = process.env) {
  if (typeof raw !== 'string') return '';
  const m = raw.match(/^\{env:([A-Za-z_][A-Za-z0-9_]*)\}$/);
  return m ? (env[m[1]] || '') : raw;
}

export function resolveApiKeys(rawList, env = process.env) {
  if (!Array.isArray(rawList)) return [];
  const out = [];
  for (const raw of rawList) {
    const key = resolveApiKey(raw, env);
    if (key && !out.includes(key)) out.push(key);
  }
  return out;
}

export function listProviders(opts) {
  const { providers, defaultProvider } = loadOpencodeProviders(opts);
  return {
    defaultProvider,
    providers: providers.map((p) => ({
      id: p.id,
      name: p.name,
      baseURL: p.baseURL,
      hasKey: resolveApiKeys(p.apiKeysRaw).length > 0,
      models: p.models,
      jsProxy: !!p.jsProxy,
    })),
  };
}

export function getProvider(id, opts) {
  const { providers } = loadOpencodeProviders(opts);
  const p = providers.find((x) => x.id === id);
  if (!p) return null;
  const apiKeys = resolveApiKeys(p.apiKeysRaw);
  return { id: p.id, name: p.name, baseURL: p.baseURL, apiKey: apiKeys[0] || '', apiKeys, models: p.models, jsProxy: !!p.jsProxy };
}

const IMAGE_MODEL_RE = /(?:^|[-_/.])(?:vl|4v|vision|image|imagen|dall-?e|flux|seedream|t2i|i2i|omni)(?:[-_/.]|$)/i;

function looksVisionModel(providerId, modelId, cfg = {}) {
  if (cfg && cfg.attachment === true) return true;
  const inp = cfg && cfg.modalities && Array.isArray(cfg.modalities.input) ? cfg.modalities.input.map(String) : [];
  if (inp.includes('image')) return true;
  if (isVisionModel(providerId, modelId)) return true;
  return typeof modelId === 'string' && IMAGE_MODEL_RE.test(modelId);
}

export function buildOpencodeConfig({ host, port, providerId, baseURL, basePath, token, models = [], modelConfigs = {} }) {
  let suffix = '';
  if (typeof basePath === 'string') suffix = basePath.replace(/\/+$/, '');
  else {
    try { suffix = new URL(baseURL).pathname.replace(/\/+$/, ''); } catch { suffix = ''; }
  }
  const clientBase = `http://${host}:${port}/api/llm/${encodeURIComponent(providerId)}${suffix}`;
  const modelMap = {};
  for (const m of models) {
    const src = modelConfigs && typeof modelConfigs === 'object' && modelConfigs[m] && typeof modelConfigs[m] === 'object' && !Array.isArray(modelConfigs[m])
      ? modelConfigs[m] : {};
    const entry = { ...src };
    if (looksVisionModel(providerId, m, entry)) {
      if (typeof entry.attachment !== 'boolean') entry.attachment = true;
      const mod = entry.modalities && typeof entry.modalities === 'object' && !Array.isArray(entry.modalities) ? { ...entry.modalities } : {};
      const input = Array.isArray(mod.input) ? mod.input.map(String) : [];
      if (!input.includes('text')) input.unshift('text');
      if (!input.includes('image')) input.push('image');
      mod.input = input;
      if (!Array.isArray(mod.output) || !mod.output.length) mod.output = ['text'];
      entry.modalities = mod;
    }
    modelMap[m] = entry;
  }
  return {
    $schema: 'https://opencode.ai/config.json',
    provider: {
      [`devflow-${providerId}`]: {
        api: clientBase,
        name: 'void-ai',
        options: { baseURL: clientBase, apiKey: token },
        models: modelMap,
      },
    },
  };
}

export function buildOpencodeConfigMulti({ host, port, token, providers = [], sourceConfig = null, detailLog = false }) {
  const provider = {};
  const exported = [];
  const srcProviders = sourceConfig && typeof sourceConfig === 'object' && sourceConfig.provider && typeof sourceConfig.provider === 'object' && !Array.isArray(sourceConfig.provider)
    ? sourceConfig.provider : {};
  // 同一个上游 provider 只生成一个 devflow-* 条目；重复选择或选到已生成的 devflow-* 时合并/还原，避免 devflow-devflow-*。
  const merged = new Map();
  const list = [];
  for (const raw of providers) {
    if (!raw || !raw.id) continue;
    if (!raw.baseURL && !raw.jsProxy) continue;
    let id = String(raw.id).trim();
    while (id.startsWith('devflow-')) id = id.slice('devflow-'.length);
    if (!id) continue;
    const models = Array.isArray(raw.models) ? raw.models.map((m) => String(m).trim()).filter(Boolean) : [];
    const hit = merged.get(id);
    if (hit) {
      for (const m of models) if (!hit.models.includes(m)) hit.models.push(m);
      continue;
    }
    const entry = { ...raw, id, models: [...new Set(models)] };
    merged.set(id, entry);
    list.push(entry);
  }
  for (const p of list) {
    const srcP = srcProviders[p.id] || srcProviders[`devflow-${p.id}`] || {};
    const modelConfigs = srcP && srcP.models && typeof srcP.models === 'object' && !Array.isArray(srcP.models) ? srcP.models : {};
    const one = buildOpencodeConfig({
      host,
      port,
      providerId: p.id,
      baseURL: p.baseURL || '',
      basePath: p.jsProxy ? (p.basePath || '') : undefined,
      token,
      models: p.models || [],
      modelConfigs,
    });
    Object.assign(provider, one.provider);
    exported.push({ id: p.id, models: p.models || [] });
  }
  const out = { $schema: 'https://opencode.ai/config.json' };
  const rawModel = sourceConfig && typeof sourceConfig.model === 'string' ? sourceConfig.model : '';
  let defaultModel = '';
  if (rawModel.includes('/')) {
    const i = rawModel.indexOf('/');
    const pid = rawModel.slice(0, i);
    const mid = rawModel.slice(i + 1);
    const bare = pid.startsWith('devflow-') ? pid.slice('devflow-'.length) : pid;
    const hit = exported.find((e) => e.id === bare && e.models.includes(mid));
    if (hit) defaultModel = `devflow-${hit.id}/${pickDefaultModel(hit.models, mid)}`;
  }
  if (!defaultModel) {
    const hit = exported.find((e) => e.models.length);
    if (hit) defaultModel = `devflow-${hit.id}/${pickDefaultModel(hit.models)}`;
  }
  if (defaultModel) out.model = defaultModel;
  out.provider = provider;
  if (detailLog) out.logLevel = 'DEBUG';
  return out;
}

// 把请求 model 解析到 LLM 中转站 provider：
//   '' / 'image' → 默认 provider（model 留空，由调用方挑多模态）
//   'pid/model'  → 该 provider + 裸 model
//   裸 model     → 命中某 provider 的模型清单即用；否则默认 provider + 该 model
// 返回 { provider, model }（provider 为 getProvider 结果：baseURL/apiKey/models）；解析不到返回 null
export function resolveRelayModel(model, { loadProviders = loadOpencodeProviders, resolveProvider = getProvider } = {}) {
  const all = loadProviders();
  const ids = all.providers.map((p) => p.id);
  const defaultId = all.defaultProvider || ids[0] || null;
  const raw = String(model || '').trim();
  if (!raw || raw === 'image') {
    const p = defaultId ? resolveProvider(defaultId) : null;
    return p ? { provider: p, model: '' } : null;
  }
  if (raw.includes('/')) {
    const i = raw.indexOf('/');
    const p = resolveProvider(raw.slice(0, i));
    return p ? { provider: p, model: raw.slice(i + 1) } : null;
  }
  const hitId = ids.find((id) => { const p = resolveProvider(id); return p && (p.models || []).includes(raw); });
  const p = resolveProvider(hitId || defaultId);
  return p ? { provider: p, model: raw } : null;
}
