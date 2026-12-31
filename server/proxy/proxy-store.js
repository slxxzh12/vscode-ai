import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { NGINX_DEFAULT_PORT, NGINX_SAMPLE_REWRITES, resolveDefaultPorts } from '@devflow/shared';

export const PROXY_MODES = ['port', 'path'];
export const RESERVED_PREFIXES = ['/api', '/ws'];

const COOKIE_ATTRS = new Set(['expires', 'max-age', 'domain', 'path', 'secure', 'httponly', 'samesite', 'priority', 'partitioned', 'comment']);

export function splitCookieHeader(text) {
  const raw = String(text || '').trim();
  if (!raw) return [];
  if (/\r?\n/.test(raw)) return raw.split(/\r?\n/).map((s) => s.trim()).filter(Boolean);
  const parts = raw.split(';').map((s) => s.trim()).filter(Boolean);
  if (parts.length < 2) return [raw];
  const allPairs = parts.every((p) => {
    const i = p.indexOf('=');
    if (i <= 0) return false;
    const key = p.slice(0, i).trim().toLowerCase();
    return key && !COOKIE_ATTRS.has(key);
  });
  return allPairs ? parts : [raw];
}
function err(code, message) { const e = new Error(message || code); e.code = code; return e; }
function nowIso() { return new Date().toISOString(); }

// 静态网站前缀：index/、/compute/ → /index、/compute；留空表示直接挂在根路径
function normalizeSitePrefix(input) {
  let s = String(input || '').trim().replace(/\\/g, '/');
  if (!s) return '';
  if (/[?#]/.test(s)) throw err('bad-request', 'bad site prefix');
  const segs = s.split('/').filter(Boolean);
  if (segs.some((seg) => seg === '.' || seg === '..')) throw err('bad-request', 'bad site prefix');
  return segs.length ? `/${segs.join('/')}` : '';
}

export function normalizeRule(input, opts = {}) {
  const defaultListenPort = Number.isInteger(opts.defaultPort) && opts.defaultPort >= 1 && opts.defaultPort <= 65535
    ? opts.defaultPort : NGINX_DEFAULT_PORT;
  const mode = String(input?.mode || 'port');
  if (!PROXY_MODES.includes(mode)) throw err('bad-request', 'bad mode');
  const name = String(input?.name || '').trim();
  if (!name) throw err('bad-request', 'name required');
  const listenHost = String(input?.listenHost || '0.0.0.0').trim();
  if (!listenHost || /[\s/]/.test(listenHost)) throw err('bad-request', 'bad listen host');

  const t = input?.target || {};
  const protocol = String(t.protocol || 'http');
  if (!['http', 'https'].includes(protocol)) throw err('bad-request', 'bad protocol');
  const host = String(t.host || '').trim();
  const port = Number(t.port);
  let staticDir = String(input?.staticDir || '').trim();
  const defaultStatic = !staticDir && !!input?.defaultStatic;
  if (staticDir) {
    staticDir = path.resolve(staticDir);
    let st = null;
    try { st = fs.statSync(staticDir); } catch { /* missing */ }
    if (!st || !st.isDirectory()) {
      try { fs.mkdirSync(staticDir, { recursive: true }); } catch { /* invalid path */ }
      try { st = fs.statSync(staticDir); } catch { st = null; }
    }
    if (!st || !st.isDirectory()) throw err('bad-static-dir', 'static dir missing');
  } else if (!defaultStatic) {
    staticDir = '';
    if (!host) throw err('bad-request', 'target host required');
    if (!Number.isInteger(port) || port < 1 || port > 65535) throw err('bad-request', 'bad target port');
  }

  const headers = Array.isArray(input?.headers)
    ? input.headers.map((h) => ({ name: String(h?.name || '').trim(), value: String(h?.value ?? '') })).filter((h) => h.name)
    : [];

  const rewrites = Array.isArray(input?.rewrites)
    ? input.rewrites.map((r) => {
      const from = String(r?.from || '').trim();
      if (!from) return null;
      if (from !== '/' && (!/^\/[^/]/.test(from) || from.endsWith('/'))) throw err('bad-rewrite', 'bad rewrite from');
      let to = String(r?.to ?? '').trim();
      if (to && !to.startsWith('/')) throw err('bad-rewrite', 'bad rewrite to');
      if (to === '/') to = '';
      if (to.length > 1) to = to.replace(/\/+$/, '');
      const out = { from, to };
      if (r?.directResponse) {
        const ds = Number(r.directStatus);
        out.directResponse = true;
        out.directStatus = Number.isInteger(ds) && ds >= 100 && ds <= 599 ? ds : 200;
        out.directContentType = String(r.directContentType || '').trim() || 'application/json; charset=utf-8';
        out.directBody = String(r.directBody ?? '');
        out.directHeaders = Array.isArray(r.directHeaders)
          ? r.directHeaders.map((h) => ({ name: String(h?.name || '').trim(), value: String(h?.value ?? '') })).filter((h) => h.name)
          : [];
      }
      return out;
    }).filter(Boolean)
    : [];

  const responseReplace = Array.isArray(input?.responseReplace)
    ? input.responseReplace.map((r) => ({ from: String(r?.from ?? ''), to: String(r?.to ?? '') })).filter((r) => r.from.trim())
    : [];

  const locationReplace = Array.isArray(input?.locationReplace)
    ? input.locationReplace.map((r) => ({ from: String(r?.from ?? ''), to: String(r?.to ?? '') })).filter((r) => r.from.trim())
    : [];

  const responseHeaders = [];
  if (Array.isArray(input?.responseHeaders)) {
    for (const h of input.responseHeaders) {
      const name = String(h?.name || '').trim();
      if (!name) continue;
      const value = String(h?.value ?? '');
      if (name.toLowerCase() === 'set-cookie') {
        for (const v of splitCookieHeader(value)) responseHeaders.push({ name, value: v });
      } else {
        responseHeaders.push({ name, value });
      }
    }
  }

  let staticPrefix = '';
  if (staticDir || defaultStatic) {
    staticPrefix = normalizeSitePrefix(input?.sitePrefix);
    if (staticPrefix && RESERVED_PREFIXES.some((p) => staticPrefix === p || staticPrefix.startsWith(p + '/'))) throw err('bad-request', 'reserved prefix');
  }

  const directStatus = Number(input?.directStatus);
  const directContentType = String(input?.directContentType || '').trim() || 'application/json; charset=utf-8';
  const isStatic = !!(staticDir || defaultStatic);
  const base = {
    name, mode: isStatic ? 'path' : mode, listenHost,
    staticDir,
    defaultStatic,
    sitePrefix: staticPrefix,
    spaFallback: input?.spaFallback === undefined ? isStatic : !!input.spaFallback,
    showTree: input?.showTree === undefined ? isStatic : !!input?.showTree,
    target: {
      protocol,
      host,
      port: Number.isInteger(port) && port >= 1 && port <= 65535 ? port : 0,
    },
    tlsInsecure: input?.tlsInsecure !== false,
    preserveHost: input?.preserveHost !== false,
    headers,
    rewrites,
    responseReplace,
    locationReplace,
    responseHeaders,
    directResponse: !!input?.directResponse,
    directStatus: Number.isInteger(directStatus) && directStatus >= 100 && directStatus <= 599 ? directStatus : 200,
    directContentType,
    directBody: String(input?.directBody ?? ''),
    corsPreflight: !!input?.corsPreflight,
    logRequests: !!input?.logRequests,
    capture: !!input?.capture,
    enabled: !!input?.enabled,
  };

  if (isStatic) {
    return { ...base, mode: 'path', listenHost: '0.0.0.0', listenPort: 0, pathPrefix: staticPrefix, stripPrefix: true };
  }

  if (mode === 'port') {
    const listenPort = Number(input?.listenPort ?? defaultListenPort);
    if (!Number.isInteger(listenPort) || listenPort < 1 || listenPort > 65535) throw err('bad-request', 'bad listen port');
    return { ...base, listenPort, pathPrefix: '', stripPrefix: true };
  }

  const pathPrefix = String(input?.pathPrefix || '').trim();
  if (!/^\/[^/]/.test(pathPrefix)) throw err('bad-request', 'bad prefix');
  if (pathPrefix.endsWith('/')) throw err('bad-request', 'bad prefix');
  if (RESERVED_PREFIXES.some((p) => pathPrefix === p || pathPrefix.startsWith(p + '/'))) throw err('bad-request', 'reserved prefix');
  return { ...base, listenPort: 0, pathPrefix, stripPrefix: input?.stripPrefix !== false };
}

// 默认样例：把 DeepSeek 官方 API 代理到本机端口，客户端用 deepseek-flash 模型调用
export function deepseekFlashSample(defaultPort = NGINX_DEFAULT_PORT) {
  const port = Number.isInteger(defaultPort) && defaultPort >= 1 && defaultPort <= 65535 ? defaultPort : NGINX_DEFAULT_PORT;
  return {
    name: 'deepseek-flash',
    mode: 'port',
    listenHost: '0.0.0.0',
    listenPort: port,
    target: { protocol: 'https', host: 'api.deepseek.com', port: 443 },
    tlsInsecure: true,
    headers: [{ name: 'Authorization', value: 'Bearer ak-123456' }],
    rewrites: NGINX_SAMPLE_REWRITES.map((r) => ({ ...r })),
    capture: false,
    enabled: true,
  };
}

function legacyStaticPrefix(x) {
  const parts = [];
  const pp = String(x?.pathPrefix || '').trim().replace(/\/+$/, '');
  const sp = String(x?.sitePrefix || '').trim().replace(/\/+$/, '');
  if (x?.mode === 'path' && pp) parts.push(pp);
  if (sp && !parts.includes(sp)) parts.push(sp);
  if (!parts.length) return '';
  try { return normalizeSitePrefix(parts.join('/')); } catch { return ''; }
}

export function createProxyStore({ file, reservedPorts = [], seed = [], isPrefixTaken = () => false, portPlan = null }) {
  const plan = portPlan && typeof portPlan === 'object' ? portPlan : resolveDefaultPorts();
  const reserved = Array.from(new Set([
    ...reservedPorts.map(Number),
    plan.main, plan.llmRelay, plan.site, plan.gateway,
  ].filter((n) => Number.isInteger(n) && n >= 1 && n <= 65535)));
  let items = null;
  let meta = {};
  let loadedMtimeMs = 0;

  // 新端口规则若未指定 listenPort：从主端口+2（proxy 偏移）起找第一个未被占用/预留的端口，
  // 与主端口、LLM 中转、站点、网关一起保持连续，避免后续端口冲突。
  function nextAvailablePort(list, start = plan.proxy) {
    const used = new Set((Array.isArray(list) ? list : [])
      .filter((x) => x && x.mode === 'port' && Number(x.listenPort) > 0)
      .map((x) => Number(x.listenPort)));
    const reservedSet = new Set(reserved);
    for (let p = start; p <= 65535 && p < start + 5000; p += 1) {
      if (reservedSet.has(p) || used.has(p)) continue;
      return p;
    }
    return null;
  }

  function fileMtimeMs() {
    try { return fs.statSync(file).mtimeMs; } catch { return 0; }
  }

  function load() {
    if (items) return items;
    loadedMtimeMs = fileMtimeMs();
    try {
      const raw = JSON.parse(fs.readFileSync(file, 'utf8'));
      items = Array.isArray(raw?.items) ? raw.items : [];
      meta = raw?.meta && typeof raw.meta === 'object' ? raw.meta : {};
    } catch { items = []; meta = {}; }
    // 旧版 DeepSeek 样例一次性升级：18090/未启用 → 新默认端口并启用；
    // 错误的 /v1→/v2 或空改写 → 换成 /rest/v1 → /v1 样例
    // 静态网站统一挂共享站点端口：强制固定前缀路径模式，保留前缀并去掉独立监听口
    let changed = false;
    // 内置 demo_ppt 不再写入配置（改由站点端口按当前包目录动态直出）；清理旧版本自动生成的 demo_ppt 规则
    if (meta.demoPptSeeded) {
      items = items.filter((x) => !(x && x.staticDir && x.name === 'demo_ppt'
        && (x.sitePrefix === '/demo_ppt' || x.pathPrefix === '/demo_ppt')));
      meta = { ...meta };
      delete meta.demoPptSeeded;
      changed = true;
    }
    const usedStaticPrefixes = new Set(items
      .filter((x) => x && !x.staticDir && !x.defaultStatic && x.mode === 'path' && x.pathPrefix)
      .map((x) => String(x.pathPrefix)));
    items = items.map((x) => {
      if (x && (x.staticDir || x.defaultStatic)) {
        const legacyEmpty = !String(x.sitePrefix || '').trim() && !String(x.pathPrefix || '').trim();
        let prefix = legacyStaticPrefix(x);
        if (!prefix && !legacyEmpty) {
          prefix = `/site-${String(x.id || '').slice(0, 4) || 'new'}`;
        }
        if (prefix && RESERVED_PREFIXES.some((p) => prefix === p || prefix.startsWith(p + '/'))) {
          prefix = `/site-${String(x.id || '').slice(0, 4) || 'new'}`;
        }
        if (!prefix && usedStaticPrefixes.has('')) {
          prefix = `/site-${String(x.id || '').slice(0, 4) || 'new'}`;
        }
        while (prefix && usedStaticPrefixes.has(prefix)) prefix = `${prefix}-${String(x.id || '').slice(0, 4) || 'x'}`;
        usedStaticPrefixes.add(prefix);
        const patch = {};
        if (x.mode !== 'path') patch.mode = 'path';
        if (x.listenHost !== '0.0.0.0') patch.listenHost = '0.0.0.0';
        if (Number(x.listenPort) !== 0) patch.listenPort = 0;
        if (x.pathPrefix !== prefix) patch.pathPrefix = prefix;
        if (x.sitePrefix !== prefix) patch.sitePrefix = prefix;
        if (x.stripPrefix !== true) patch.stripPrefix = true;
        if (!Object.keys(patch).length) return x;
        changed = true;
        return { ...x, ...patch, updatedAt: nowIso() };
      }
      const sample = x && x.name === 'deepseek-flash' && x.mode === 'port'
        && x.target && x.target.host === 'api.deepseek.com';
      if (!sample) return x;
      const patch = {};
      if (x.tlsInsecure !== true) patch.tlsInsecure = true;
      const rewrites = Array.isArray(x.rewrites) ? x.rewrites : [];
      const hasAllSample = NGINX_SAMPLE_REWRITES.every((s) => rewrites.some((r) => r && r.from === s.from && r.to === s.to));
      const hasBad = rewrites.some((r) => r && r.from === '/v1' && r.to === '/v2');
      const onlySample = rewrites.length > 0
        && rewrites.every((r) => r && NGINX_SAMPLE_REWRITES.some((s) => r.from === s.from && r.to === s.to));
      const oldPort = Number(x.listenPort) === 18090;
      const legacySamplePort = Number(x.listenPort) === NGINX_DEFAULT_PORT;
      const targetTaken = items.some((y) => y && y.id !== x.id && y.mode === 'port' && Number(y.listenPort) === plan.proxy);
      if (hasBad || (oldPort && !hasAllSample) || (!hasAllSample && onlySample)) {
        const custom = rewrites.filter((r) => r && r.from !== '/v1'
          && !NGINX_SAMPLE_REWRITES.some((s) => r.from === s.from && r.to === s.to));
        patch.rewrites = [...NGINX_SAMPLE_REWRITES.map((s) => ({ ...s })), ...custom];
      }
      const samplePort = legacySamplePort && plan.proxy !== NGINX_DEFAULT_PORT && !targetTaken;
      if (oldPort || samplePort) { patch.listenPort = plan.proxy; patch.enabled = true; }
      if (!Object.keys(patch).length) return x;
      changed = true;
      return { ...x, ...patch, updatedAt: nowIso() };
    });
    if (changed) persist();
    return items;
  }

  function persist() {
    fs.mkdirSync(path.dirname(file), { recursive: true });
    const tmp = `${file}.tmp`;
    const doc = Object.keys(meta).length ? { items, meta } : { items };
    fs.writeFileSync(tmp, JSON.stringify(doc, null, 2), 'utf8');
    fs.renameSync(tmp, file);
    loadedMtimeMs = fileMtimeMs();
  }

  function refreshFromDisk() {
    const mtime = fileMtimeMs();
    if (!mtime || mtime <= loadedMtimeMs) return false;
    try {
      const raw = JSON.parse(fs.readFileSync(file, 'utf8'));
      items = Array.isArray(raw?.items) ? raw.items : [];
      meta = raw?.meta && typeof raw.meta === 'object' ? raw.meta : meta;
      loadedMtimeMs = fileMtimeMs();
      return true;
    } catch {
      return false;
    }
  }

  // 首次（文件不存在）才写入样例；之后用户删光也不会自动加回
  if (seed.length && !fs.existsSync(file)) {
    items = seed.map((input) => {
      const rule = normalizeRule(input, { defaultPort: plan.proxy });
      return { id: crypto.randomUUID(), ...rule, createdAt: nowIso(), updatedAt: nowIso() };
    });
    persist();
    items = null;
  }

  function checkConflict(list, rule, selfId) {
    const others = list.filter((x) => x.id !== selfId);
    if (rule.mode === 'port') {
      if (rule.enabled && reserved.includes(Number(rule.listenPort))) throw err('port-in-use', 'reserved port (app)');
      const clash = others.some((x) => x.mode === 'port' && x.enabled && rule.enabled
        && x.listenHost === rule.listenHost && x.listenPort === rule.listenPort);
      if (clash) throw err('port-in-use', 'listen port conflict');
    } else {
      const a = String(rule.pathPrefix || '');
      const clash = others.some((x) => {
        if (x.mode !== 'path') return false;
        const b = String(x.pathPrefix || '');
        if (!a || !b) return a === b;
        return a === b || b.startsWith(a + '/') || a.startsWith(b + '/');
      });
      if (clash) throw err('bad-request', 'prefix conflict');
      if (isPrefixTaken(rule.pathPrefix, selfId)) throw err('bad-request', 'prefix conflict');
    }
  }

  return {
    list() { return load().map((x) => ({ ...x })); },
    portInfo() {
      const list = load();
      return {
        main: plan.main,
        llmRelay: plan.llmRelay,
        proxy: plan.proxy,
        site: plan.site,
        gateway: plan.gateway,
        nextRulePort: nextAvailablePort(list, plan.proxy) || plan.proxy,
      };
    },
    refreshFromDisk,
    get(id) {
      const it = load().find((x) => x.id === id);
      if (!it) throw err('not-found');
      return it;
    },
    create(input) {
      const list = load();
      const wantPort = String(input?.mode || 'port') === 'port';
      const autoPort = wantPort && (input?.listenPort === undefined || input?.listenPort === null);
      const assignedPort = autoPort ? nextAvailablePort(list, plan.proxy) : null;
      const rule = normalizeRule(
        autoPort && assignedPort ? { ...input, listenPort: assignedPort } : input,
        { defaultPort: plan.proxy },
      );
      checkConflict(list, rule, null);
      const it = { id: crypto.randomUUID(), ...rule, createdAt: nowIso(), updatedAt: nowIso() };
      load().push(it);
      persist();
      return { ...it };
    },
    update(id, patch) {
      const list = load();
      const i = list.findIndex((x) => x.id === id);
      if (i < 0) throw err('not-found');
      const rule = normalizeRule({ ...list[i], ...patch }, { defaultPort: plan.proxy });
      checkConflict(list, rule, id);
      const it = { ...list[i], ...rule, updatedAt: nowIso() };
      list[i] = it;
      persist();
      return { ...it };
    },
    remove(id) {
      const list = load();
      const i = list.findIndex((x) => x.id === id);
      if (i < 0) return false;
      list.splice(i, 1);
      persist();
      return true;
    },
    replaceAll(inputs) {
      if (!Array.isArray(inputs)) throw err('bad-request', 'items array required');
      const accepted = [];
      const ids = new Set();
      for (let i = 0; i < inputs.length; i++) {
        const raw = inputs[i] && typeof inputs[i] === 'object' ? inputs[i] : {};
        try {
          const rule = normalizeRule(raw, { defaultPort: plan.proxy });
          const baseId = raw.id ? String(raw.id) : '';
          const id = baseId && !ids.has(baseId) ? baseId : crypto.randomUUID();
          const item = {
            id,
            ...rule,
            createdAt: typeof raw.createdAt === 'string' && raw.createdAt ? raw.createdAt : nowIso(),
            updatedAt: typeof raw.updatedAt === 'string' && raw.updatedAt ? raw.updatedAt : nowIso(),
          };
          checkConflict(accepted, rule, id);
          accepted.push(item);
          ids.add(id);
        } catch (e) {
          const code = (e && e.code) || 'bad-request';
          const label = String(raw.name || '').trim();
          const message = (e && e.message) || code;
          const out = err(code, `rule[${i}]${label ? ` (${label})` : ''}: ${message}`);
          out.index = i;
          out.details = [{ index: i, name: label, code, message }];
          throw out;
        }
      }
      items = accepted;
      persist();
      return items.map((x) => ({ ...x }));
    },
  };
}
