import http from 'node:http';
import https from 'node:https';
import { runRequestPlugins, runUpstreamPlugins, runResponsePlugins, runStreamResponsePlugins, runStreamChunkPlugins, pluginCacheKeyOverride, hasPluginHook } from './relay-plugins.js';
import { createKeyPool } from './llm-keypool.js';
import { watchAccess } from './access-log.js';
import { findJsProxyPlugin, resolveJsProxyEndpoints, matchEndpoint, forwardedRequestHeaders, forwardUpstream } from './js-proxy.js';

const REQUEST_LIMIT = 32 * 1024 * 1024;
const RESPONSE_LIMIT = 64 * 1024 * 1024;

export function resolveTarget(baseURL, rest, query = '') {
  const u = new URL(baseURL);
  const basePath = u.pathname.replace(/\/+$/, '');
  let p = rest.startsWith('/') ? rest : '/' + rest;
  if (basePath && p !== basePath && !p.startsWith(basePath + '/')) p = basePath + p;
  const out = new URL(u.origin + p);
  out.search = query || '';
  return out;
}

export function extractToken(headers) {
  const auth = headers['authorization'] || '';
  const m = String(auth).match(/^Bearer\s+(.+)$/i);
  if (m) return m[1].trim();
  const k = headers['x-api-key'];
  return typeof k === 'string' ? k : '';
}

export function injectUpstreamAuth(headers, apiKey) {
  const out = { ...headers };
  delete out.host;
  delete out['content-length'];
  if (apiKey) { out.authorization = `Bearer ${apiKey}`; out['x-api-key'] = apiKey; }
  else { delete out.authorization; delete out['x-api-key']; }
  return out;
}

function deny(res, code, error) {
  if (res.headersSent) { try { res.destroy(); } catch { /* ignore */ } return; }
  res.writeHead(code, { 'Content-Type': 'application/json; charset=utf-8' });
  res.end(JSON.stringify({ error }));
}

function readBody(req, limit) {
  return new Promise((resolve, reject) => {
    const chunks = [];
    let size = 0;
    req.on('data', (c) => {
      size += c.length;
      if (size > limit) {
        const e = new Error('body-too-large');
        e.code = 'body-too-large';
        reject(e);
        req.destroy();
        return;
      }
      chunks.push(c);
    });
    req.on('end', () => resolve(Buffer.concat(chunks)));
    req.on('error', reject);
  });
}

function toJson(ctx) {
  if (ctx.json !== undefined) return ctx.json;
  if (!Buffer.isBuffer(ctx.body)) return undefined;
  try { return JSON.parse(ctx.body.toString('utf8')); } catch { return undefined; }
}

function isStreaming(ctx) {
  const json = toJson(ctx);
  if (json && json.stream === true) return true;
  return String(ctx.headers.accept || '').toLowerCase().includes('text/event-stream');
}

function upstreamRequest(target, method, headers, onResponse) {
  const mod = target.protocol === 'https:' ? https : http;
  return mod.request({
    protocol: target.protocol,
    hostname: target.hostname,
    port: target.port,
    method,
    path: target.pathname + target.search,
    headers,
  }, onResponse);
}

function pipeUpstream(res, target, method, headers, body, onStatus, streamOpt = null) {
  const plugins = Array.isArray(streamOpt?.plugins) ? streamOpt.plugins : [];
  const baseCtx = streamOpt?.baseCtx || null;
  const logger = streamOpt?.logger || console;
  const preq = upstreamRequest(target, method, headers, (pres) => {
    const origStatus = pres.statusCode || 502;
    let status = origStatus;
    let outHeaders = pres.headers;
    const ctx = baseCtx ? { ...baseCtx, status, headers: { ...(pres.headers || {}) }, stream: true } : null;
    const hasStreamResponse = !!ctx && hasPluginHook(plugins, 'onStreamResponse');
    const hasStreamChunk = !!ctx && hasPluginHook(plugins, 'onStreamChunk');
    const start = hasStreamResponse
      ? runStreamResponsePlugins(plugins, ctx, logger).then(() => {
        if (Number.isFinite(Number(ctx.status)) && Number(ctx.status) > 0) status = Number(ctx.status);
        if (ctx.headers && typeof ctx.headers === 'object') outHeaders = ctx.headers;
      })
      : Promise.resolve();
    start.then(() => {
      onStatus?.(origStatus);
      res.writeHead(status, outHeaders);
      if (!hasStreamChunk) { pres.pipe(res); return; }
      let chain = Promise.resolve();
      let closed = false;
      const fail = () => { closed = true; try { pres.destroy(); } catch { /* ignore */ } try { res.destroy(); } catch { /* ignore */ } };
      pres.on('data', (chunk) => {
        chain = chain.then(async () => {
          if (closed) return;
          const cctx = { ...ctx, chunk: Buffer.from(chunk), done: false };
          await runStreamChunkPlugins(plugins, cctx, logger);
          if (closed) return;
          const out = cctx.chunk;
          if (out !== undefined && out !== null && out !== '') res.write(Buffer.isBuffer(out) ? out : Buffer.from(String(out)));
        }).catch(fail);
      });
      pres.on('end', () => { chain.then(() => { if (!closed) res.end(); }).catch(fail); });
      pres.on('error', fail);
      res.on('close', () => { closed = true; try { pres.destroy(); } catch { /* ignore */ } });
    }).catch(() => { try { pres.destroy(); } catch { /* ignore */ } deny(res, 502, 'plugin error'); });
  });
  preq.on('error', () => { if (!res.headersSent) deny(res, 502, 'upstream error'); else { try { res.destroy(); } catch { /* ignore */ } } });
  if (body && body.length) preq.end(body); else preq.end();
}

function bufferUpstream(res, target, method, headers, body, limit, onStatus) {
  return new Promise((resolve, reject) => {
    let settled = false;
    const preq = upstreamRequest(target, method, headers, (pres) => {
      const status = pres.statusCode || 502;
      const chunks = [];
      let size = 0;
      let overflow = false;
      pres.on('data', (c) => {
        if (overflow) return;
        size += c.length;
        if (size > limit) {
          overflow = true;
          onStatus?.(status);
          res.writeHead(status, pres.headers);
          for (const chunk of chunks) res.write(chunk);
          res.write(c);
          pres.pipe(res);
          return;
        }
        chunks.push(c);
      });
      pres.on('end', () => {
        if (settled) return;
        settled = true;
        if (overflow) resolve({ streamed: true });
        else { onStatus?.(status); resolve({ status, headers: pres.headers, body: Buffer.concat(chunks) }); }
      });
      pres.on('error', (e) => {
        if (settled) return;
        settled = true;
        try { res.destroy(); } catch { /* ignore */ }
        reject(e);
      });
    });
    preq.on('error', () => {
      if (settled) return;
      settled = true;
      deny(res, 502, 'upstream error');
      reject(new Error('upstream-error'));
    });
    if (body && body.length) preq.end(body); else preq.end();
  });
}

export function createProxyHandler({ auth, getProvider, isEnabled, cache = null, plugins = [], keyPool = createKeyPool(), logger = console, accessLog = null }) {
  let activePlugins = plugins;
  let activeCache = cache;
  let activeAccessLog = accessLog;

  async function handleJsProxy(ctx, req, res) {
    const plugin = findJsProxyPlugin(activePlugins);
    if (!plugin) return deny(res, 502, 'js-proxy-unavailable');
    const provider = getProvider(ctx.providerId);
    if (!provider) return deny(res, 404, 'provider not found');
    const endpoints = resolveJsProxyEndpoints(activePlugins, ctx.providerId);
    const endpoint = matchEndpoint(endpoints, ctx.method, ctx.path);
    const json = ctx.json;
    ctx.provider = { id: provider.id, name: provider.name, baseURL: '', hasKey: false, jsProxy: true };
    ctx.endpoints = endpoints;
    ctx.endpoint = endpoint;
    ctx.model = json && typeof json === 'object' && typeof json.model === 'string' ? json.model : '';
    ctx.modelType = (endpoint && endpoint.type) || '';
    ctx.rawUrl = req.url || '';
    ctx.ip = (req.socket && req.socket.remoteAddress) || '';
    ctx.forward = (url, opts = {}) => forwardUpstream({
      res,
      url,
      method: opts.method || ctx.method,
      headers: opts.headers || forwardedRequestHeaders(ctx.headers),
      body: opts.body !== undefined ? opts.body : ctx.body,
      logger,
    });
    ctx.send = (status = 200, headers = {}, body = '') => {
      const h = { ...(headers || {}) };
      let payload = body;
      if (payload !== undefined && payload !== null && typeof payload === 'object' && !Buffer.isBuffer(payload)) {
        payload = JSON.stringify(payload);
        if (!h['content-type'] && !h['Content-Type']) h['content-type'] = 'application/json; charset=utf-8';
      }
      const buf = payload === undefined || payload === null ? Buffer.alloc(0)
        : (Buffer.isBuffer(payload) ? payload : Buffer.from(String(payload), 'utf8'));
      if (!h['content-length'] && !h['Content-Length']) h['content-length'] = String(buf.length);
      if (!res.headersSent) res.writeHead(Number(status) || 200, h);
      if (!res.writableEnded) res.end(buf);
      return { status: Number(status) || 200, headers: h };
    };
    try {
      const out = await plugin.proxy(ctx);
      if (out && typeof out === 'object' && !res.headersSent && !res.writableEnded) {
        ctx.send(out.status || 200, out.headers || {}, out.body ?? '');
      } else if (!res.writableEnded) {
        ctx.send(502, { 'content-type': 'application/json; charset=utf-8' }, { error: 'js-proxy-no-response' });
      }
    } catch (e) {
      logger?.warn?.('js proxy plugin failed', (e && e.message) || e);
      if (!res.headersSent) deny(res, 502, 'js-proxy-error');
      else { try { res.destroy(); } catch { /* ignore */ } }
    }
  }

  async function handle(req, res, { providerId, rest, query }) {
    let user = null;
    let reqBytes = 0;
    let loggedProviderId = providerId;
    const started = Date.now();
    watchAccess({
      res,
      accessLog: activeAccessLog,
      start: started,
      build: ({ status, respBytes, durationMs }) => ({
        proxy: 'llm',
        method: req.method,
        url: req.url || '',
        userId: user ? String(user.employeeId || user.username || user.id || '') : '',
        status,
        reqBytes,
        respBytes,
        durationMs,
        providerId: loggedProviderId,
      }),
    });
    if (!isEnabled()) return deny(res, 404, 'proxy disabled');
    const token = extractToken(req.headers);
    if (!token) return deny(res, 401, 'no token');
    try { user = auth && typeof auth.verify === 'function' ? auth.verify(token) : null; } catch { user = null; }
    if (!user) return deny(res, 401, 'invalid token');

    let body;
    try {
      body = await readBody(req, REQUEST_LIMIT);
    } catch (e) {
      return deny(res, e.code === 'body-too-large' ? 413 : 400, 'bad body');
    }
    reqBytes = body.length;

    const ctx = {
      providerId,
      method: req.method,
      path: rest,
      query,
      headers: { ...req.headers },
      body,
      json: undefined,
      provider: null,
      user,
    };
    try { ctx.json = JSON.parse(body.toString('utf8')); } catch { ctx.json = undefined; }
    ctx.setJson = (value) => { ctx.json = value; ctx.body = Buffer.from(JSON.stringify(value), 'utf8'); };
    const initial = getProvider(providerId);
    if (initial && initial.jsProxy) {
      ctx.provider = { id: providerId, name: initial.name, baseURL: '', hasKey: false, jsProxy: true };
      return handleJsProxy(ctx, req, res);
    }
    if (initial) ctx.provider = { id: providerId, name: initial.name, baseURL: initial.baseURL, hasKey: !!initial.apiKey };

    try {
      await runRequestPlugins(activePlugins, ctx, logger);
    } catch {
      return deny(res, 502, 'plugin error');
    }
    loggedProviderId = ctx.providerId;

    const provider = getProvider(ctx.providerId);
    if (!provider || !provider.baseURL) return deny(res, 404, 'provider not found');

    let target;
    try { target = resolveTarget(provider.baseURL, ctx.path, ctx.query); } catch { return deny(res, 502, 'bad upstream'); }

    const keyList = (provider.apiKeys && provider.apiKeys.length) ? provider.apiKeys : (provider.apiKey ? [provider.apiKey] : []);
    const upstreamKey = keyPool.next(ctx.providerId, keyList);
    const coolIfError = (status) => {
      if (upstreamKey && (status === 401 || status === 403 || status === 429 || status >= 500)) keyPool.cool(ctx.providerId, upstreamKey);
    };
    ctx.upstreamKey = upstreamKey || '';
    ctx.target = target.href;
    const preUpstreamTarget = target.href;
    const preUpstreamPath = ctx.path;
    const preUpstreamQuery = ctx.query;
    const hasUpstreamHook = hasPluginHook(activePlugins, 'onUpstream');
    if (hasUpstreamHook) {
      try {
        await runUpstreamPlugins(activePlugins, ctx, logger);
      } catch {
        return deny(res, 502, 'plugin error');
      }
    } else {
      ctx.headers = injectUpstreamAuth(ctx.headers, upstreamKey);
    }
    if (typeof ctx.body === 'string') ctx.body = Buffer.from(ctx.body, 'utf8');
    if (typeof ctx.target === 'string' && ctx.target && ctx.target !== preUpstreamTarget) {
      try { target = new URL(ctx.target); } catch { return deny(res, 502, 'bad upstream'); }
    } else if (ctx.path !== preUpstreamPath || ctx.query !== preUpstreamQuery) {
      try { target = resolveTarget(provider.baseURL, ctx.path, ctx.query); } catch { return deny(res, 502, 'bad upstream'); }
    }
    const headers = ctx.headers || {};
    if (Buffer.isBuffer(ctx.body) && ctx.body.length) headers['content-length'] = String(ctx.body.length);

    if (isStreaming(ctx) || !activeCache) {
      return pipeUpstream(res, target, ctx.method, headers, ctx.body, coolIfError, { plugins: activePlugins, baseCtx: ctx, logger });
    }

    let key = activeCache.keyFor(ctx.providerId, ctx.method, ctx.body);
    let ttl;
    try {
      const override = pluginCacheKeyOverride(activePlugins, ctx, logger);
      if (override === null) key = null;
      else if (override) {
        if (override.key) key = override.key;
        if (override.ttlMs) ttl = override.ttlMs;
      }
    } catch {
      return deny(res, 502, 'plugin error');
    }

    if (key) {
      const hit = activeCache.get(key);
      if (hit) {
        res.writeHead(hit.status, { ...hit.headers, 'x-devflow-cache': 'HIT' });
        return res.end(hit.body);
      }
    }

    let out;
    try {
      out = await bufferUpstream(res, target, ctx.method, headers, ctx.body, RESPONSE_LIMIT, coolIfError);
    } catch {
      return;
    }
    if (out.streamed) return;

    const rctx = { ...ctx, status: out.status, headers: { ...out.headers }, body: out.body };
    try {
      await runResponsePlugins(activePlugins, rctx, logger);
    } catch {
      return deny(res, 502, 'plugin error');
    }

    if (key && rctx.status === 200) {
      activeCache.set(key, { status: rctx.status, headers: rctx.headers, body: rctx.body }, ttl);
    }
    res.writeHead(rctx.status, rctx.headers);
    res.end(rctx.body);
  }

  handle.setPlugins = (next) => { activePlugins = next || []; };
  handle.setCache = (next) => { activeCache = next || null; };
  handle.setAccessLog = (next) => { activeAccessLog = next || null; };
  return handle;
}
