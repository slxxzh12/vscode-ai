import http from 'node:http';
import https from 'node:https';

export function normalizePath(value) {
  let s = String(value || '/').split('?')[0].trim();
  if (!s.startsWith('/')) s = `/${s}`;
  if (s.length > 1) s = s.replace(/\/+$/, '');
  return s || '/';
}

export function normalizeEndpoints(raw) {
  const list = Array.isArray(raw) ? raw : [];
  const out = [];
  for (const item of list) {
    if (!item || typeof item !== 'object') continue;
    const p = normalizePath(item.path);
    if (!p) continue;
    const models = Array.isArray(item.models)
      ? item.models.map((m) => (typeof m === 'string' ? m.trim() : (m && typeof m.id === 'string' ? m.id.trim() : ''))).filter(Boolean)
      : [];
    out.push({
      type: String(item.type || 'chat').trim() || 'chat',
      method: String(item.method || '').trim().toUpperCase(),
      path: p,
      models: [...new Set(models)],
    });
  }
  return out;
}

function normalizeModelNames(value) {
  const list = Array.isArray(value) ? value : [];
  const out = [];
  for (const m of list) {
    const name = typeof m === 'string' ? m.trim() : (m && typeof m.id === 'string' ? m.id.trim() : '');
    if (name && !out.includes(name)) out.push(name);
  }
  return out;
}

export function normalizeModels(raw) {
  const out = {};
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return out;
  for (const [type, value] of Object.entries(raw)) {
    const key = String(type || '').trim() || 'chat';
    const names = normalizeModelNames(value);
    if (names.length) out[key] = out[key] ? [...new Set([...out[key], ...names])] : names;
  }
  return out;
}

function orderedJsProxyPlugins(plugins, hasKind) {
  const list = Array.isArray(plugins) ? plugins : [];
  const proxy = list.filter((p) => p && typeof p.proxy === 'function');
  if (!hasKind) return proxy;
  const withKind = (p) => hasKind(p);
  return [...proxy.filter(withKind), ...proxy.filter((p) => !withKind(p))];
}

export function findJsProxyPlugin(plugins) {
  const list = Array.isArray(plugins) ? plugins : [];
  return list.find((p) => p && typeof p.proxy === 'function' && (Array.isArray(p.endpoints) || typeof p.endpoints === 'function'))
    || list.find((p) => p && typeof p.proxy === 'function')
    || null;
}

export function resolveJsProxyEndpoints(plugins, providerId = '') {
  const hasEndpoints = (p) => Array.isArray(p.endpoints) || typeof p.endpoints === 'function';
  for (const p of orderedJsProxyPlugins(plugins, hasEndpoints)) {
    let raw = p.endpoints;
    if (typeof raw === 'function') {
      try { raw = raw(providerId); } catch { raw = []; }
    }
    const endpoints = normalizeEndpoints(raw);
    if (endpoints.length) return endpoints;
  }
  return [];
}

export function resolveJsProxyProviderName(plugins, providerId = '') {
  const hasName = (p) => typeof p.providerName === 'string' || typeof p.providerName === 'function';
  for (const p of orderedJsProxyPlugins(plugins, hasName)) {
    let raw = p.providerName;
    if (typeof raw === 'function') {
      try { raw = raw(providerId); } catch { raw = ''; }
    }
    const name = typeof raw === 'string' ? raw.trim() : '';
    if (name) return name;
  }
  return '';
}

export function resolveJsProxyModels(plugins, providerId = '') {
  const hasModels = (p) => (p.models && typeof p.models === 'object') || typeof p.models === 'function';
  for (const p of orderedJsProxyPlugins(plugins, hasModels)) {
    let raw = p.models;
    if (typeof raw === 'function') {
      try { raw = raw(providerId); } catch { raw = null; }
    }
    const models = normalizeModels(raw);
    if (Object.keys(models).length) return models;
  }
  const grouped = {};
  for (const e of resolveJsProxyEndpoints(plugins, providerId)) {
    const names = Array.isArray(e.models) ? e.models : [];
    if (!names.length) continue;
    grouped[e.type] = [...new Set([...(grouped[e.type] || []), ...names])];
  }
  return grouped;
}

export function modelsList(modelsByType) {
  const out = [];
  if (!modelsByType || typeof modelsByType !== 'object') return out;
  for (const names of Object.values(modelsByType)) {
    for (const m of Array.isArray(names) ? names : []) if (m && !out.includes(m)) out.push(m);
  }
  return out;
}

export function attachEndpointModels(endpoints, modelsByType) {
  const groups = modelsByType || {};
  return (endpoints || []).map((e) => ({
    ...e,
    models: Array.isArray(groups[e.type]) ? [...groups[e.type]] : [],
  }));
}

export function endpointsModels(endpoints) {
  const out = [];
  for (const e of endpoints || []) {
    for (const m of e.models || []) if (!out.includes(m)) out.push(m);
  }
  return out;
}

export function matchEndpoint(endpoints, method, pathname) {
  const m = String(method || 'GET').toUpperCase();
  const p = normalizePath(pathname);
  for (const e of endpoints || []) {
    if (e.method && e.method !== m) continue;
    if (normalizePath(e.path) === p) return e;
  }
  return null;
}

export function chatBasePath(endpoints) {
  const list = endpoints || [];
  const chat = list.find((e) => e.type === 'chat') || list.find((e) => /\/chat\/completions$/.test(e.path));
  if (!chat) return '';
  const p = normalizePath(chat.path);
  return p.endsWith('/chat/completions') ? p.slice(0, -'/chat/completions'.length) : '';
}

export function forwardedRequestHeaders(headers) {
  const out = { ...(headers || {}) };
  delete out.host;
  delete out['content-length'];
  delete out['accept-encoding'];
  return out;
}

export function forwardUpstream({ res, url, method = 'GET', headers = {}, body = null, logger = null }) {
  return new Promise((resolve, reject) => {
    let target;
    try { target = new URL(url); } catch (e) { reject(e); return; }
    const mod = target.protocol === 'https:' ? https : http;
    const outHeaders = { ...(headers || {}) };
    delete outHeaders.host;
    const payload = body === undefined || body === null
      ? null
      : (Buffer.isBuffer(body) ? body : (typeof body === 'string' ? Buffer.from(body, 'utf8') : Buffer.from(JSON.stringify(body), 'utf8')));
    if (payload && payload.length) outHeaders['content-length'] = String(payload.length);
    else delete outHeaders['content-length'];
    const preq = mod.request({
      protocol: target.protocol,
      hostname: target.hostname,
      port: target.port,
      method: String(method || 'GET').toUpperCase(),
      path: target.pathname + target.search,
      headers: outHeaders,
      ...(target.protocol === 'https:' ? { rejectUnauthorized: false } : {}),
    }, (pres) => {
      const status = pres.statusCode || 502;
      const headersOut = { ...pres.headers };
      delete headersOut['transfer-encoding'];
      delete headersOut.connection;
      delete headersOut['keep-alive'];
      try { res.writeHead(status, headersOut); } catch { /* headers already sent */ }
      pres.on('data', (chunk) => { if (!res.writableEnded) res.write(chunk); });
      pres.on('end', () => {
        if (!res.writableEnded) res.end();
        resolve({ status, headers: headersOut });
      });
      pres.on('error', (e) => {
        if (!res.writableEnded) { try { res.destroy(); } catch { /* ignore */ } }
        reject(e);
      });
    });
    preq.on('error', (e) => {
      logger?.warn?.('js proxy forward failed', (e && e.message) || e);
      reject(e);
    });
    res.once('close', () => { if (!preq.destroyed) preq.destroy(); });
    if (payload && payload.length) preq.end(payload);
    else preq.end();
  });
}
