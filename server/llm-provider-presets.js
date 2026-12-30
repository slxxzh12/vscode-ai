import { LLM_PROVIDER_PRESETS, presetById, isVisionModel } from '@devflow/shared/llm-presets';

function fail(code, message) {
  const e = new Error(message);
  e.code = code;
  throw e;
}

const CUSTOM_ID_RE = /^[A-Za-z0-9._-]+$/;

function isHttpUrl(v) {
  if (typeof v !== 'string' || !v) return false;
  try {
    const u = new URL(v);
    return u.protocol === 'http:' || u.protocol === 'https:';
  } catch { return false; }
}

export function validateSelections(value) {
  if (!Array.isArray(value)) fail('bad-config', 'providers must be an array');
  const ids = new Set();
  let jsProxyCount = 0;
  for (const sel of value) {
    if (!sel || typeof sel !== 'object' || Array.isArray(sel)) fail('bad-config', 'selection must be an object');
    if (typeof sel.id !== 'string' || !sel.id) fail('bad-config', 'selection.id required');
    if (ids.has(sel.id)) fail('bad-config', `duplicate provider id: ${sel.id}`);
    ids.add(sel.id);
    if (sel.jsProxy !== undefined && typeof sel.jsProxy !== 'boolean') fail('bad-config', 'jsProxy must be a boolean');
    if (sel.jsProxy === true) {
      jsProxyCount += 1;
      if (jsProxyCount > 1) fail('bad-config', 'only one jsProxy provider is allowed');
    }
    if (!presetById(sel.id)) {
      if (!CUSTOM_ID_RE.test(sel.id)) fail('bad-config', `invalid provider id: ${sel.id}`);
      if (sel.jsProxy !== true && !isHttpUrl(sel.baseURL)) fail('bad-config', `provider ${sel.id} requires baseURL`);
    }
    if (sel.name !== undefined && typeof sel.name !== 'string') fail('bad-config', 'name must be a string');
    if (sel.baseURL !== undefined && typeof sel.baseURL !== 'string') fail('bad-config', 'baseURL must be a string');
    if (sel.apiKey !== undefined && typeof sel.apiKey !== 'string') fail('bad-config', 'apiKey must be a string');
    if (!Array.isArray(sel.models) || sel.models.some((m) => typeof m !== 'string')) {
      fail('bad-config', 'models must be a string array');
    }
    if (sel.modelVision !== undefined) {
      if (!sel.modelVision || typeof sel.modelVision !== 'object' || Array.isArray(sel.modelVision)) {
        fail('bad-config', 'modelVision must be an object');
      }
      for (const v of Object.values(sel.modelVision)) {
        if (typeof v !== 'boolean') fail('bad-config', 'modelVision values must be boolean');
      }
    }
  }
}

function existingKeys(options) {
  const o = options || {};
  const raw = Array.isArray(o.apiKeys) ? o.apiKeys : (typeof o.apiKey === 'string' && o.apiKey ? [o.apiKey] : []);
  const out = [];
  for (const k of raw) if (typeof k === 'string' && k && !out.includes(k)) out.push(k);
  return out;
}

function applyVisionConfig(entry, vision, inferred) {
  if (vision) {
    entry.attachment = true;
    const mod = entry.modalities && typeof entry.modalities === 'object' && !Array.isArray(entry.modalities) ? { ...entry.modalities } : {};
    const input = Array.isArray(mod.input) ? mod.input.map(String) : [];
    if (!input.includes('text')) input.unshift('text');
    if (!input.includes('image')) input.push('image');
    mod.input = input;
    if (!Array.isArray(mod.output) || !mod.output.length) mod.output = ['text'];
    entry.modalities = mod;
    return;
  }
  if (vision !== inferred) entry.attachment = false;
  else delete entry.attachment;
  if (entry.modalities && typeof entry.modalities === 'object' && !Array.isArray(entry.modalities)) {
    const mod = { ...entry.modalities };
    if (Array.isArray(mod.input)) {
      const input = mod.input.map(String).filter((x) => x !== 'image');
      if (input.length) mod.input = input; else delete mod.input;
    }
    if (Object.keys(mod).length) entry.modalities = mod; else delete entry.modalities;
  }
}

export function mergeConfiguredProviders({ current = {}, selections = [], remove = [], presets = LLM_PROVIDER_PRESETS } = {}) {
  const out = { ...current };
  for (const id of remove) if (typeof id === 'string' && id) delete out[id];
  const skipped = [];
  const presetMap = new Map(presets.map((p) => [p.id, p]));
  for (const sel of selections) {
    const preset = presetMap.get(sel.id);
    const existing = current[sel.id] && typeof current[sel.id] === 'object' && !Array.isArray(current[sel.id])
      ? current[sel.id]
      : {};
    const incoming = typeof sel.apiKey === 'string' ? sel.apiKey.trim() : '';
    const keys = incoming ? [incoming] : existingKeys(existing.options);
    if (!keys.length && sel.jsProxy !== true) { skipped.push(sel.id); continue; }

    const jsProxy = sel.jsProxy === true;
    const baseURL = preset ? preset.baseURL : (jsProxy ? '' : sel.baseURL);
    const name = preset ? preset.name : (sel.name || sel.id);
    const opts = { ...(existing.options || {}) };
    if (jsProxy) {
      delete opts.baseURL;
      opts.jsProxy = true;
    } else {
      delete opts.jsProxy;
      opts.baseURL = baseURL;
    }
    delete opts.apiKey;
    delete opts.apiKeys;
    if (keys.length === 1) opts.apiKey = keys[0];
    else if (keys.length > 1) opts.apiKeys = keys;

    const models = {};
    const seen = new Set();
    for (const raw of sel.models) {
      const id = String(raw).trim();
      if (!id || seen.has(id)) continue;
      seen.add(id);
      const base = existing.models && existing.models[id] && typeof existing.models[id] === 'object'
        ? existing.models[id]
        : {};
      const entry = { ...base };
      const inferred = isVisionModel(sel.id, id);
      const vision = sel.modelVision && typeof sel.modelVision[id] === 'boolean' ? sel.modelVision[id] : inferred;
      applyVisionConfig(entry, vision, inferred);
      models[id] = entry;
    }

    out[sel.id] = { ...existing, name, options: opts, models };
  }
  const entries = Object.entries(out);
  const jsProxyIds = entries
    .filter(([, p]) => p && p.options && p.options.jsProxy === true)
    .map(([id]) => id);
  if (jsProxyIds.length > 1) fail('bad-config', `only one jsProxy provider is allowed: ${jsProxyIds.join(', ')}`);
  const owners = new Map();
  for (const [id, p] of entries) {
    if (id.startsWith('devflow-')) continue;
    if (p && p.options && p.options.jsProxy === true) continue;
    for (const modelId of Object.keys((p && p.models) || {})) {
      if (!owners.has(modelId)) owners.set(modelId, []);
      owners.get(modelId).push(id);
    }
  }
  const dups = [...owners.entries()].filter(([, ids]) => ids.length > 1);
  if (dups.length) {
    const detail = dups.map(([m, ids]) => `${m} (${ids.join(', ')})`).join('; ');
    fail('bad-config', `duplicate model names across providers: ${detail}`);
  }
  return { provider: out, skipped };
}
