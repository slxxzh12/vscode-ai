import http from 'node:http';
import path from 'node:path';
import { createAiSiteConfigStore } from './config-store.js';
import { createAiSiteRunner } from './runner.js';
import { createAiSiteServe } from './serve.js';
import { createAiSiteMount } from './mount.js';
import { createJsRunStore } from './js-runner.js';
import { listPlugins } from './plugins.js';
import { createAuth } from '../auth/index.js';

export { DEFAULT_AI_SITE_PORT } from './config-store.js';

function matchPrefix(prefix, pathname) {
  return pathname === prefix || pathname.startsWith(prefix + '/');
}

export function createAiSite({ dir, auth = null, logger = console, isPrefixTaken = () => false, defaultPluginRoot = '', dataPluginRoot = '', webDist = '', runnerOptions = {}, onRunState = () => {}, staticDispatch = () => false, hasStaticSites = () => false, hasBuiltinStatic = () => false, defaultPort = undefined, apiBase = '', lanHost = '', getPipelineInfo = () => null, localEmployeeId = '' } = {}) {
  const configStore = createAiSiteConfigStore({ file: path.join(dir, 'config.json'), isPrefixTaken, defaultPluginRoot, dataPluginRoot, ...(defaultPort ? { defaultPort } : {}) });
  const authStore = auth || createAuth({ dir: path.join(path.dirname(dir), 'auth'), logger });
  const runner = createAiSiteRunner({ runsDir: path.join(dir, 'runs'), onStateChange: onRunState, ...runnerOptions });
  const jsRuns = createJsRunStore({ dir: path.join(dir, 'js-runs') });
  const serve = createAiSiteServe({ getConfig: () => configStore.get(), auth: authStore, runner, logger, webDist, siteDir: dir, jsRuns, apiBase, getPipelineInfo });
  let server = null;
  let listenKey = '';
  let state = { status: 'stopped', error: null };

  function matchPath(pathname) {
    const cfg = configStore.get();
    return !!(cfg.enabled && matchPrefix(cfg.pathPrefix, pathname));
  }

  function handleHttp(req, res, url) {
    const cfg = configStore.get();
    const prefix = cfg.pathPrefix;
    let nextUrl = url;
    if (prefix && matchPrefix(prefix, url.pathname)) {
      const stripped = url.pathname.slice(prefix.length) || '/';
      nextUrl = new URL(stripped + url.search, 'http://localhost');
    }
    serve.handle(req, res, nextUrl, { base: prefix });
  }

  function shouldListen() {
    const cfg = configStore.get();
    return !!cfg.enabled || !!hasStaticSites() || !!hasBuiltinStatic();
  }

  async function start() {
    const cfg = configStore.get();
    if (!shouldListen()) { await stop(); return; }
    const key = `${cfg.listenHost}:${cfg.listenPort}`;
    if (server && listenKey === key) { state = { status: 'running', error: null }; return; }
    await stop();
    const srv = http.createServer((req, res) => {
      let url;
      try { url = new URL(req.url, 'http://localhost'); } catch { res.writeHead(400); res.end(); return; }
      let handled = false;
      try {
        handled = !!staticDispatch(req, res, url);
      } catch (e) {
        logger?.warn?.(`site static dispatch failed: ${(e && e.message) || e}`);
        if (!res.headersSent) { res.writeHead(500, { 'Content-Type': 'text/plain; charset=utf-8' }); res.end('Internal Server Error'); }
        return;
      }
      if (handled) return;
      if (matchPath(url.pathname)) { handleHttp(req, res, url); return; }
      res.writeHead(404, { 'Content-Type': 'text/plain; charset=utf-8' });
      res.end('Not Found');
    });
    await new Promise((resolve) => {
      srv.once('error', (e) => {
        if (server === srv) { server = null; listenKey = ''; }
        state = { status: 'error', error: e && e.code === 'EADDRINUSE' ? 'port-in-use' : String((e && e.message) || e) };
        logger?.warn?.(`ai-site listen failed: ${state.error}`);
        resolve();
      });
      srv.listen(cfg.listenPort, cfg.listenHost, () => {
        server = srv;
        listenKey = key;
        state = { status: 'running', error: null };
        logger?.info?.(`site listening on http://${cfg.listenHost}:${cfg.listenPort}`);
        resolve();
      });
    });
  }

  async function stop() {
    const s = server;
    server = null;
    listenKey = '';
    state = { status: 'stopped', error: null };
    if (!s) return;
    await new Promise((resolve) => { try { s.close(() => resolve()); } catch { resolve(); } });
  }

  async function apply() { await start(); }

  function status() {
    const cfg = configStore.get();
    if (state.status === 'error') return { ...state };
    if (!cfg.enabled) return { status: 'stopped', error: null };
    return { ...state };
  }

  const mount = createAiSiteMount({
    configStore, apply, runner, siteDir: dir, jsRuns, apiBase, lanHost, localEmployeeId,
    status: () => ({ ...status(), mode: configStore.get().mode, enabled: configStore.get().enabled }),
    pluginsRoot: () => configStore.get().pluginRoots,
    dataPluginRoot: () => configStore.get().dataPluginRoot,
  });

  return {
    configStore, auth: authStore, runner, serve, mount,
    matchPath, handleHttp, start, stop, apply,
    status: () => ({ ...status() }),
    listPlugins: () => listPlugins(configStore.get().pluginRoots),
  };
}
