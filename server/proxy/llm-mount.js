import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { listProviders, getProvider, loadOpencodeProviders, buildOpencodeConfigMulti, opencodeConfigDir } from '../llm-config.js';
import { readActiveConfig, mergeAndWrite, mergeClientProviders } from '../llm-opencode-config.js';
import { validateSelections, mergeConfiguredProviders } from '../llm-provider-presets.js';
import { createProxyHandler } from './llm-proxy.js';
import { createCache } from './llm-cache.js';
import {
  loadPlugins, EXAMPLE_PLUGIN, writeExamplePlugin,
  UPLOADED_PLUGIN_FILE, PLUGIN_ZIP_MAX_BYTES,
  installPluginZipBuffer, extractUploadedPlugin,
} from './relay-plugins.js';
import { resolveJsProxyEndpoints, resolveJsProxyModels, resolveJsProxyProviderName, modelsList, attachEndpointModels, endpointsModels, chatBasePath } from './js-proxy.js';
import { revealInOs } from '../reveal.js';
import { buildZip } from '../collaboration/zip.js';
import { pickDefaultModel } from '@devflow/shared/llm-presets';

function readJson(req) {
  return new Promise((resolve) => {
    const chunks = [];
    req.on('data', (c) => chunks.push(c));
    req.on('end', () => { try { resolve(JSON.parse(Buffer.concat(chunks).toString('utf8') || '{}')); } catch { resolve({}); } });
    req.on('error', () => resolve({}));
  });
}
function sendJson(res, status, obj) {
  res.writeHead(status, { 'Content-Type': 'application/json; charset=utf-8' });
  res.end(JSON.stringify(obj));
}
function readBuffer(req, limit = PLUGIN_ZIP_MAX_BYTES) {
  return new Promise((resolve, reject) => {
    const chunks = [];
    let total = 0;
    req.on('data', (c) => {
      total += c.length;
      if (total > limit) {
        reject(Object.assign(new Error('body-too-large'), { code: 'body-too-large' }));
        try { req.destroy(); } catch { /* ignore */ }
        return;
      }
      chunks.push(c);
    });
    req.on('end', () => resolve(Buffer.concat(chunks)));
    req.on('error', reject);
  });
}

const INSTALL_BAT = [
  '@echo off',
  'setlocal',
  'set "DEST=%USERPROFILE%\\.config\\opencode"',
  'if not exist "%DEST%" mkdir "%DEST%"',
  'if exist "%DEST%\\opencode.json" copy /Y "%DEST%\\opencode.json" "%DEST%\\opencode.json.bak" >nul',
  'if exist "%DEST%\\opencode.jsonc" copy /Y "%DEST%\\opencode.jsonc" "%DEST%\\opencode.jsonc.bak" >nul',
  'if exist "%DEST%\\opencode.jsonc" del /Q "%DEST%\\opencode.jsonc"',
  'copy /Y "%~dp0opencode.json" "%DEST%\\opencode.json" >nul',
  'echo DevFlow opencode.json installed:',
  'echo   %DEST%\\opencode.json',
  'pause',
  '',
].join('\r\n');

function opencodeBundleZip(config) {
  return buildZip([
    { name: 'opencode.json', data: Buffer.from(config, 'utf8') },
    { name: 'Install.bat', data: Buffer.from(INSTALL_BAT, 'utf8') },
  ]);
}

function sendOpencodeZip(res, config) {
  const zip = opencodeBundleZip(config);
  res.writeHead(200, {
    'Content-Type': 'application/zip',
    'Content-Disposition': 'attachment; filename="devflow-opencode.zip"',
    'Content-Length': zip.length,
  });
  return res.end(zip);
}

function isDetailLog(url) {
  const v = String(url.searchParams.get('log') || url.searchParams.get('logLevel') || '').toLowerCase();
  return v === 'debug' || v === '1' || v === 'true' || url.searchParams.get('detailLog') === '1';
}

function pickModels(available, asked) {
  if (!asked.length) return available;
  const filtered = available.filter((m) => asked.includes(m));
  return filtered.length ? filtered : asked;
}

function parseSelections(url) {
  const pids = url.searchParams.getAll('pid');
  const models = url.searchParams.getAll('model');
  const byPid = new Map();
  for (let i = 0; i < pids.length; i += 1) {
    const pid = pids[i];
    if (!pid) continue;
    if (!byPid.has(pid)) byPid.set(pid, []);
    const m = models[i];
    if (m) byPid.get(pid).push(m);
  }
  return byPid;
}

function providerModels(p, contextFor) {
  const jsModels = p && p.jsProxy ? contextFor(p.id).modelNames : [];
  return jsModels.length ? jsModels : (Array.isArray(p && p.models) ? p.models : []);
}

function providerBasePath(p, contextFor) {
  return p && p.jsProxy ? chatBasePath(contextFor(p.id).endpoints) : '';
}

function isClientProviderId(id) {
  return typeof id === 'string' && id.startsWith('devflow-');
}

// 生成的客户端条目（devflow-*）不能再次作为上游写入，否则会嵌套成 devflow-devflow-*；
// 选择到这类条目时回到对应的上游 provider，找不到上游则跳过。
function resolveUpstreamProviderId(id) {
  const raw = String(id || '').trim();
  if (!raw) return '';
  if (!isClientProviderId(raw)) return raw;
  let base = raw;
  while (base.startsWith('devflow-')) base = base.slice('devflow-'.length);
  return base && getProvider(base) ? base : '';
}

// 同一个 provider 只保留一次，重复选择时合并模型清单。
function mergeProviderEntry(out, entry) {
  const hit = out.find((x) => x.id === entry.id);
  if (!hit) { out.push(entry); return; }
  for (const m of entry.models || []) if (!hit.models.includes(m)) hit.models.push(m);
}

function selectionsToProviders(url, contextFor) {
  const providers = [];
  for (const [rawPid, asked] of parseSelections(url)) {
    const pid = resolveUpstreamProviderId(rawPid);
    if (!pid) continue;
    const p = getProvider(pid);
    if (!p || (!p.baseURL && !p.jsProxy)) continue;
    mergeProviderEntry(providers, {
      id: pid,
      baseURL: p.baseURL,
      basePath: providerBasePath(p, contextFor),
      jsProxy: !!p.jsProxy,
      models: pickModels(providerModels(p, contextFor), asked),
    });
  }
  return providers;
}

// 前端选中的 [{ id, models }] → 中转 provider 列表（baseURL 来自本机 opencode.json）
// 未指定模型时使用本机 opencode.json 已配置的 provider 与模型
function configuredProviders(contextFor) {
  const all = loadOpencodeProviders();
  const defModel = all.model && all.model.includes('/') ? all.model.slice(all.model.indexOf('/') + 1) : '';
  const defaultId = isClientProviderId(all.defaultProvider) ? resolveUpstreamProviderId(all.defaultProvider) : all.defaultProvider;
  const out = [];
  for (const p of all.providers || []) {
    if (!p || !p.id || isClientProviderId(p.id) || (!p.baseURL && !p.jsProxy)) continue;
    let models = providerModels(p, contextFor).slice();
    if (!models.length && p.id === defaultId && defModel) models = [defModel];
    if (!models.length) continue;
    mergeProviderEntry(out, {
      id: p.id,
      baseURL: p.baseURL,
      basePath: providerBasePath(p, contextFor),
      jsProxy: !!p.jsProxy,
      models,
    });
  }
  return out;
}

function providersFromSelections(list, contextFor) {
  const out = [];
  if (!Array.isArray(list)) return out;
  for (const sel of list) {
    if (!sel || typeof sel.id !== 'string' || !sel.id) continue;
    const pid = resolveUpstreamProviderId(sel.id);
    if (!pid) continue;
    const p = getProvider(pid);
    if (!p || (!p.baseURL && !p.jsProxy)) continue;
    const asked = Array.isArray(sel.models) ? sel.models.map((m) => String(m).trim()).filter(Boolean) : [];
    mergeProviderEntry(out, {
      id: pid,
      baseURL: p.baseURL,
      basePath: providerBasePath(p, contextFor),
      jsProxy: !!p.jsProxy,
      models: pickModels(providerModels(p, contextFor), asked),
    });
  }
  return out;
}

function relayUrl(host, port, pid, baseURL, suffix = '/chat/completions', basePathOverride = '') {
  let basePath = '';
  if (typeof basePathOverride === 'string' && basePathOverride) basePath = basePathOverride;
  else {
    try { basePath = new URL(baseURL).pathname.replace(/\/+$/, ''); } catch { basePath = ''; }
  }
  return `http://${host}:${port}/api/llm/${encodeURIComponent(pid)}${basePath}${suffix}`;
}

function testPayload(model, stream) {
  const base = { model, messages: [{ role: 'user', content: 'Hello!' }] };
  return JSON.stringify(stream ? { ...base, stream: true } : base);
}

function curlCommand({ host, port, pid, baseURL, basePath = '', jwt, model, stream }) {
  const url = relayUrl(host, port, pid, baseURL, '/chat/completions', basePath);
  const body = JSON.stringify(stream
    ? { model, messages: [{ role: 'user', content: 'Hello!' }], stream: true }
    : { model, messages: [{ role: 'user', content: 'Hello!' }] }).replace(/"/g, '\\"');
  return `curl ${stream ? '-N ' : ''}"${url}" -H "Content-Type: application/json" -H "Authorization: Bearer ${jwt}" -d "${body}"`;
}

function buildTestBat({ host, port, pid, baseURL, basePath = '', jwt, model, stream }) {
  const url = relayUrl(host, port, pid, baseURL, '/chat/completions', basePath);
  return [
    '@echo off',
    'setlocal',
    `set "URL=${url}"`,
    `set "TOKEN=${jwt}"`,
    `>"%TEMP%\\devflow-payload.json" echo ${testPayload(model, stream)}`,
    `curl ${stream ? '-N ' : ''}-s "%URL%" -H "Authorization: Bearer %TOKEN%" -H "Content-Type: application/json" -d @"%TEMP%\\devflow-payload.json"`,
    'echo.',
    'pause',
    '',
  ].join('\r\n');
}

export function createLlmMount({ vault, auth, host, port, logger = console, pluginsDir = null, defaultPluginsDir = null, dataPluginsDir = null, pluginStateFile = null, version = '', relayTestsDir = null, opencodeDir = opencodeConfigDir(), cache = createCache(), reveal = revealInOs, accessLog = null } = {}) {
  let plugins = [];
  let entries = [];
  // 页面不再要求密钥库解锁：未解锁/未初始化时按默认启用处理，已解锁时沿用保存的开关。
  const relayEnabled = () => { try { return vault.getData().enabled !== false; } catch { return true; } };
  const currentContext = (providerId = '') => {
    const models = resolveJsProxyModels(plugins, providerId);
    const endpoints = attachEndpointModels(resolveJsProxyEndpoints(plugins, providerId), models);
    const modelNames = modelsList(models);
    return { endpoints, models, modelNames: modelNames.length ? modelNames : endpointsModels(endpoints) };
  };
  const currentEndpoints = (providerId = '') => currentContext(providerId).endpoints;
  const currentModels = (providerId = '') => currentContext(providerId).models;
  const currentModelNames = (providerId = '') => currentContext(providerId).modelNames;
  const currentProviderName = (providerId = '') => resolveJsProxyProviderName(plugins, providerId);
  const proxy = createProxyHandler({
    auth,
    getProvider: (id) => getProvider(id),
    isEnabled: () => relayEnabled(),
    cache,
    plugins,
    logger,
    accessLog,
  });

  // 统一 token：参数可传 auth token id，也兼容传用户 id（取最近有效 token）
  function resolveAuthToken(ref) {
    const key = String(ref || '').trim();
    if (!key || !auth) return null;
    const direct = typeof auth.getToken === 'function' ? auth.getToken(key) : null;
    if (direct) return direct;
    const user = (typeof auth.getUser === 'function' ? auth.getUser(key) : null)
      || (typeof auth.getUserByEmployeeId === 'function' ? auth.getUserByEmployeeId(key) : null);
    if (user) return auth.latestActiveTokenForUser?.(user.employeeId) || null;
    return null;
  }

  // 启动次数/版本记录：升级后首次启动（启动次数为 1）才把上传的 zip 解压一次，之后启动不再解压。
  function recordStartupAndCheckFirst() {
    if (!dataPluginsDir) return false;
    const stateFile = pluginStateFile || path.join(path.dirname(path.dirname(dataPluginsDir)), 'llm-proxy-plugin-state.json');
    let state = null;
    try { state = JSON.parse(fs.readFileSync(stateFile, 'utf8')); } catch { state = null; }
    const now = Date.now();
    const sameVersion = !!state && String(state.version || '') === String(version || '');
    const next = sameVersion
      ? { ...state, count: (Number(state.count) || 0) + 1, lastStartedAt: now }
      : { version: String(version || ''), count: 1, firstStartedAt: now, lastStartedAt: now };
    try {
      fs.mkdirSync(path.dirname(stateFile), { recursive: true });
      fs.writeFileSync(stateFile, JSON.stringify(next, null, 2) + '\n', 'utf8');
    } catch (e) { logger?.warn?.('llm plugin boot state write failed', (e && e.message) || e); }
    return next.count === 1 && !sameVersion;
  }
  async function extractUploadedOnFirstStartup() {
    if (!recordStartupAndCheckFirst()) return;
    try { await extractUploadedPlugin(dataPluginsDir); } catch (e) {
      logger?.warn?.('uploaded plugin extract failed', (e && e.message) || e);
    }
  }

  function currentSourceConfig() {
    try {
      const r = readActiveConfig({ dir: opencodeDir });
      return r && r.config && typeof r.config === 'object' && !Array.isArray(r.config) ? r.config : {};
    } catch { return {}; }
  }

  async function reloadPlugins() {
    const dataDefault = dataPluginsDir ? path.join(dataPluginsDir, UPLOADED_PLUGIN_FILE) : '';
    const dirs = [pluginsDir];
    if (dataDefault && fs.existsSync(dataDefault)) dirs.push(dataPluginsDir);
    else dirs.push(defaultPluginsDir);
    const activeDirs = dirs.filter(Boolean);
    if (!activeDirs.length) { plugins = []; entries = []; proxy.setPlugins(plugins); return entries; }
    const loaded = await loadPlugins(activeDirs);
    plugins = loaded.plugins;
    entries = loaded.entries;
    proxy.setPlugins(plugins);
    return entries;
  }

  async function mount(req, res, url) {
    const pathname = url.pathname;
    if (!pathname.startsWith('/api/llm-admin')) {
      const m = pathname.match(/^\/api\/llm\/([^/]+)(\/.*)?$/);
      if (m) return proxy(req, res, { providerId: decodeURIComponent(m[1]), rest: m[2] || '/', query: url.search.replace(/^\?/, '') });
      return sendJson(res, 404, { error: 'not found' });
    }
    const seg = pathname.replace(/^\/api\/llm-admin\/?/, '').split('/').filter(Boolean);
    const method = req.method;
    try {
      // 旧令牌/密钥管理端点已下线，统一由 /api/auth/* 承担
      if (seg[0] === 'tokens' || seg[0] === 'secret') {
        return sendJson(res, 410, { error: 'gone' });
      }
      if (seg[0] === 'status' && method === 'GET') {
        const s = vault.status();
        const lp = listProviders();
        const hasSecret = !!(auth && auth.hasSecret && auth.hasSecret());
        const jsProxyEndpoints = currentEndpoints();
        const jsProxyModels = currentModels();
        const visible = lp.providers.filter((p) => !isClientProviderId(p.id));
        const providers = visible.map((p) => {
          if (!p.jsProxy) return p;
          const eps = currentEndpoints(p.id);
          const models = currentModelNames(p.id);
          const name = currentProviderName(p.id) || p.name || p.id;
          return { ...p, name, models: models.length ? models : p.models, basePath: chatBasePath(eps) };
        });
        const wantDefault = isClientProviderId(lp.defaultProvider) ? resolveUpstreamProviderId(lp.defaultProvider) : lp.defaultProvider;
        const defaultProvider = providers.some((p) => p.id === wantDefault) ? wantDefault : (providers[0]?.id || null);
        return sendJson(res, 200, {
          vault: s,
          enabled: relayEnabled(),
          hasSecret,
          host,
          port,
          defaultProvider,
          providers,
          jsProxyEndpoints,
          jsProxyModels,
        });
      }
      if (seg[0] === 'js-proxy' && !seg[1] && method === 'GET') {
        const providerId = url.searchParams.get('provider') || '';
        return sendJson(res, 200, { endpoints: currentEndpoints(providerId), models: currentModels(providerId) });
      }
      if (seg[0] === 'plugins' && !seg[1] && method === 'GET') {
        const dataDefaultFile = dataPluginsDir ? path.join(dataPluginsDir, UPLOADED_PLUGIN_FILE) : '';
        const uploaded = !!dataDefaultFile && fs.existsSync(dataDefaultFile);
        const defaultDir = uploaded ? dataPluginsDir : (defaultPluginsDir || '');
        const defaultFile = defaultDir ? path.join(defaultDir, 'default.mjs') : '';
        let defaultTemplate = '';
        if (defaultFile) { try { defaultTemplate = fs.readFileSync(defaultFile, 'utf8'); } catch { defaultTemplate = ''; } }
        return sendJson(res, 200, {
          entries,
          dir: pluginsDir,
          defaultDir,
          defaultFile,
          dataDir: dataPluginsDir || null,
          uploaded,
          template: EXAMPLE_PLUGIN,
          defaultTemplate,
        });
      }
      if (seg[0] === 'plugins' && seg[1] === 'reveal' && method === 'POST') {
        if (!pluginsDir) return sendJson(res, 400, { error: 'no-plugins-dir' });
        fs.mkdirSync(pluginsDir, { recursive: true });
        return reveal(pluginsDir, true) ? sendJson(res, 200, { ok: true }) : sendJson(res, 501, { error: 'unsupported' });
      }
      if (seg[0] === 'vault' && seg[1] === 'init' && method === 'POST') {
        const b = await readJson(req);
        vault.init(String(b.passphrase || ''));
        try { auth?.migrateLegacy?.(); } catch (e) { logger?.warn?.('auth migrate after vault init failed', (e && e.message) || e); }
        return sendJson(res, 200, { ok: true, vault: vault.status() });
      }
      if (seg[0] === 'vault' && seg[1] === 'unlock' && method === 'POST') {
        const b = await readJson(req);
        vault.unlock(String(b.passphrase || ''));
        try { auth?.migrateLegacy?.(); } catch (e) { logger?.warn?.('auth migrate after vault unlock failed', (e && e.message) || e); }
        return sendJson(res, 200, { ok: true, vault: vault.status() });
      }
      if (seg[0] === 'vault' && seg[1] === 'lock' && method === 'POST') { vault.lock(); return sendJson(res, 200, { ok: true, vault: vault.status() }); }
      if (seg[0] === 'vault' && seg[1] === 'passphrase' && method === 'POST') { const b = await readJson(req); vault.changePassphrase(String(b.old || ''), String(b.new || '')); return sendJson(res, 200, { ok: true }); }
      if (seg[0] === 'vault' && seg[1] === 'reset' && method === 'POST') { return sendJson(res, 200, { ok: true, vault: vault.reset() }); }
      if (seg[0] === 'opencode' && !seg[1] && method === 'GET') {
        const cfg = readActiveConfig({ dir: opencodeDir });
        const provs = (cfg.config && cfg.config.provider) || {};
        const jsId = Object.entries(provs)
          .find(([, p]) => p && p.options && p.options.jsProxy === true)?.[0] || '';
        return sendJson(res, 200, {
          ...cfg,
          jsProxyEndpoints: currentEndpoints(),
          jsProxyModels: currentModels(),
          jsProxyName: currentProviderName(jsId) || currentProviderName(''),
        });
      }
      if (seg[0] === 'opencode' && !seg[1] && method === 'POST') {
        const b = await readJson(req);
        const rawSelections = Array.isArray(b.providers) ? b.providers : [];
        const selections = rawSelections.map((sel) => {
          if (!sel || typeof sel !== 'object' || sel.jsProxy !== true) return sel;
          const id = String(sel.id || '');
          const auto = currentModelNames(id);
          const jsName = currentProviderName(id);
          return {
            ...sel,
            ...(jsName ? { name: jsName } : {}),
            baseURL: '',
            apiKey: '',
            models: auto.length ? auto : (Array.isArray(sel.models) ? sel.models : []),
          };
        });
        validateSelections(selections);
        const remove = Array.isArray(b.remove) ? b.remove : [];
        const current = readActiveConfig({ dir: opencodeDir }).config?.provider || {};
        const { provider, skipped } = mergeConfiguredProviders({ current, selections, remove });
        const saved = mergeAndWrite({
          dir: opencodeDir,
          provider,
          model: typeof b.model === 'string' ? b.model : '',
        });
        return sendJson(res, 200, { ok: true, path: saved.path, backups: saved.backups, config: saved.config, skipped });
      }
      // 明文读取上游 key（默认前端打星号，用户点「查看明文」才取）；仅本机管理界面使用
      if (seg[0] === 'provider-keys' && method === 'GET') {
        const p = getProvider(url.searchParams.get('provider') || '');
        if (!p) return sendJson(res, 404, { error: 'not-found' });
        return sendJson(res, 200, { id: p.id, baseURL: p.baseURL, apiKey: p.apiKey, apiKeys: p.apiKeys, jsProxy: !!p.jsProxy });
      }
      if (seg[0] === 'plugins' && seg[1] === 'reload' && method === 'POST') return sendJson(res, 200, { entries: await reloadPlugins() });
      if (seg[0] === 'plugins' && seg[1] === 'upload' && method === 'POST') {
        if (!dataPluginsDir) return sendJson(res, 400, { error: 'no-data-plugins-dir' });
        let buf;
        try { buf = await readBuffer(req, PLUGIN_ZIP_MAX_BYTES); } catch (e) {
          return sendJson(res, e && e.code === 'body-too-large' ? 413 : 400, { error: String((e && e.message) || e || 'bad-body') });
        }
        try {
          const r = await installPluginZipBuffer(buf, dataPluginsDir);
          const list = await reloadPlugins();
          return sendJson(res, 200, { ok: true, file: UPLOADED_PLUGIN_FILE, dir: dataPluginsDir, entries: list, files: r.entries });
        } catch (e) {
          return sendJson(res, 400, { error: String((e && e.message) || e || 'upload-failed') });
        }
      }
      if (seg[0] === 'plugins' && seg[1] === 'example' && method === 'POST') {
        if (!pluginsDir) return sendJson(res, 400, { error: 'no-plugins-dir' });
        const file = writeExamplePlugin(pluginsDir);
        return sendJson(res, 200, { entries: await reloadPlugins(), file });
      }
      if (seg[0] === 'enabled' && method === 'POST') {
        const b = await readJson(req);
        try { vault.update((d) => { d.enabled = !!b.enabled; }); } catch { /* 未解锁/未初始化：保持默认启用 */ }
        return sendJson(res, 200, { ok: true, enabled: relayEnabled() });
      }
      // 把当前统一 token + 选中模型生成的 devflow-* 客户端条目直接写入本机 opencode.json（保留其它 provider）
      if (seg[0] === 'opencode-apply' && method === 'POST') {
        const b = await readJson(req);
        const rec = resolveAuthToken(b.token);
        if (!rec) return sendJson(res, 404, { error: 'token not found' });
        if (rec.revoked) return sendJson(res, 400, { error: 'token revoked' });
        const providers = providersFromSelections(b.providers, currentContext);
        const built = buildOpencodeConfigMulti({ host, port, token: rec.jwt, providers, sourceConfig: currentSourceConfig() });
        const saved = mergeClientProviders({ dir: opencodeDir, providers: built.provider, model: built.model || '' });
        return sendJson(res, 200, { ok: true, path: saved.path, backups: saved.backups, providers: Object.keys(built.provider) });
      }
      if (seg[0] === 'opencode-config' && method === 'GET') {
        const tokenId = url.searchParams.get('token') || '';
        const rec = resolveAuthToken(tokenId);
        if (!rec) return sendJson(res, 404, { error: 'token not found' });
        const providers = url.searchParams.has('pid') ? selectionsToProviders(url, currentContext) : configuredProviders(currentContext);
        if (!providers.length) return sendJson(res, 404, { error: 'provider not found' });
        const detailLog = isDetailLog(url);
        const config = JSON.stringify(buildOpencodeConfigMulti({ host, port, token: rec.jwt, providers, sourceConfig: currentSourceConfig(), detailLog }), null, 2);
        if (url.searchParams.get('download') === '1') return sendOpencodeZip(res, config);
        return sendJson(res, 200, { config });
      }
      if (seg[0] === 'opencode-bundle' && method === 'GET') {
        const tokenId = url.searchParams.get('token') || '';
        const rec = resolveAuthToken(tokenId);
        if (!rec) return sendJson(res, 404, { error: 'token not found' });
        const providers = url.searchParams.has('pid') ? selectionsToProviders(url, currentContext) : configuredProviders(currentContext);
        if (!providers.length) return sendJson(res, 404, { error: 'provider not found' });
        const config = JSON.stringify(buildOpencodeConfigMulti({ host, port, token: rec.jwt, providers, sourceConfig: currentSourceConfig(), detailLog: isDetailLog(url) }), null, 2);
        return sendOpencodeZip(res, config);
      }
      if (seg[0] === 'test-example' && method === 'GET') {
        const tokenId = url.searchParams.get('token') || '';
        const pid = url.searchParams.get('pid') || '';
        const model = url.searchParams.get('model') || '';
        const rec = resolveAuthToken(tokenId);
        if (!rec) return sendJson(res, 404, { error: 'token not found' });
        const p = getProvider(pid);
        if (!p || (!p.baseURL && !p.jsProxy)) return sendJson(res, 404, { error: 'provider not found' });
        const eps = p.jsProxy ? currentEndpoints(pid) : [];
        const m = model || pickDefaultModel(p.jsProxy ? currentModelNames(pid) : (p.models || [])) || '';
        const basePath = p.jsProxy ? chatBasePath(eps) : '';
        return sendJson(res, 200, {
          nonStream: curlCommand({ host, port, pid, baseURL: p.baseURL, basePath, jwt: rec.jwt, model: m, stream: false }),
          stream: curlCommand({ host, port, pid, baseURL: p.baseURL, basePath, jwt: rec.jwt, model: m, stream: true }),
        });
      }
      if (seg[0] === 'test-script' && method === 'POST') {
        const b = await readJson(req);
        const rec = resolveAuthToken(b.token);
        if (!rec) return sendJson(res, 404, { error: 'token not found' });
        const pid = String(b.pid || '');
        const p = getProvider(pid);
        if (!p || (!p.baseURL && !p.jsProxy)) return sendJson(res, 404, { error: 'provider not found' });
        const eps = p.jsProxy ? currentEndpoints(pid) : [];
        const stream = !!b.stream;
        const model = String(b.model || '') || pickDefaultModel(p.jsProxy ? currentModelNames(pid) : (p.models || [])) || '';
        const basePath = p.jsProxy ? chatBasePath(eps) : '';
        const bat = buildTestBat({ host, port, pid, baseURL: p.baseURL, basePath, jwt: rec.jwt, model, stream });
        const dir = relayTestsDir || (pluginsDir ? path.join(path.dirname(pluginsDir), 'relay-tests') : path.join(os.tmpdir(), 'devflow-relay-tests'));
        fs.mkdirSync(dir, { recursive: true });
        const file = path.join(dir, `test-${pid}-${stream ? 'stream' : 'plain'}.bat`);
        fs.writeFileSync(file, bat, 'utf8');
        return sendJson(res, 200, { path: file });
      }
      return sendJson(res, 404, { error: 'not found' });
    } catch (e) {
      if (e.code === 'bad-passphrase') return sendJson(res, 400, { error: 'bad-passphrase' });
      if (e.code === 'exists') return sendJson(res, 409, { error: 'exists' });
      if (e.code === 'not-init') return sendJson(res, 400, { error: 'not-init' });
      if (e.code === 'bad-config') return sendJson(res, 400, { error: 'bad-config', message: String((e && e.message) || 'bad-config') });
      if (e.code === 'bad-existing') return sendJson(res, 400, { error: 'bad-existing', message: String((e && e.message) || 'bad-existing') });
      logger?.warn?.('llm mount error', e && e.message);
      return sendJson(res, 500, { error: 'internal', message: String((e && e.message) || e) });
    }
  }

  // 独立监听只走中转：/api/llm/<provider>/...；管理接口不在这里暴露
  async function relay(req, res, url) {
    const m = url.pathname.match(/^\/api\/llm\/([^/]+)(\/.*)?$/);
    if (!m) return sendJson(res, 404, { error: 'not found' });
    return proxy(req, res, { providerId: decodeURIComponent(m[1]), rest: m[2] || '/', query: url.search.replace(/^\?/, '') });
  }

  mount.relay = relay;
  mount.reloadPlugins = reloadPlugins;
  mount.ready = (async () => {
    try { await extractUploadedOnFirstStartup(); } catch (e) { logger?.warn?.('uploaded plugin startup extract failed', (e && e.message) || e); }
    try { return await reloadPlugins(); } catch (e) { logger?.warn?.('relay plugins load failed', e && e.message); return []; }
  })();
  return mount;
}
