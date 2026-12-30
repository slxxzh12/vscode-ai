import fs from 'node:fs';
import path from 'node:path';
import { AI_SITE_DEFAULT_PORT } from '@devflow/shared';

const RESERVED_PREFIXES = ['/api', '/ws'];
export const DEFAULT_AI_SITE_PORT = AI_SITE_DEFAULT_PORT;

function err(code, message) { const e = new Error(message || code); e.code = code; return e; }

function normalizePrefix(raw) {
  const s = String(raw == null ? '/ai' : raw).trim();
  if (!/^\/[^/]/.test(s)) throw err('bad-request', 'bad prefix');
  if (s.endsWith('/')) throw err('bad-request', 'bad prefix');
  return s;
}

export function normalizeConfig(input, prev = {}, { isPrefixTaken = () => false, checkRoot = true, defaultPluginRoot = '', defaultPort = DEFAULT_AI_SITE_PORT } = {}) {
  const mode = 'path';

  let listenHost = String(input?.listenHost ?? prev.listenHost ?? '0.0.0.0').trim();
  if (!listenHost || /[\s/]/.test(listenHost)) throw err('bad-request', 'bad listen host');
  // 不保存当前局域网 IP：显示地址按请求动态获取，落盘只保留通用监听地址。
  if (!['0.0.0.0', '::', '127.0.0.1', '::1', 'localhost'].includes(listenHost)) listenHost = '0.0.0.0';

  const listenPort = Number(input?.listenPort ?? prev.listenPort ?? defaultPort);
  if (!Number.isInteger(listenPort) || listenPort < 1 || listenPort > 65535) throw err('bad-request', 'bad listen port');

  const requireAuth = input?.requireAuth === undefined ? (prev.requireAuth !== false) : !!input.requireAuth;
  const enabled = input?.enabled === undefined ? !!prev.enabled : !!input.enabled;

  const defRoot = defaultPluginRoot ? path.resolve(defaultPluginRoot) : '';
  let pluginRoot = String(input?.pluginRoot ?? prev.pluginRoot ?? '').trim();
  let pluginRootDefault = true;
  if (pluginRoot) {
    pluginRoot = path.resolve(pluginRoot);
    const isDefaultPath = !!defRoot && pluginRoot === defRoot;
    // 旧配置把默认 demo_plugins 的绝对路径写进了文件；升级/换应用后按默认目录处理，跟随新应用。
    let pathExists = true;
    try { pathExists = fs.existsSync(pluginRoot); } catch { pathExists = false; }
    const legacyDefault = !!defRoot && path.basename(pluginRoot) === path.basename(defRoot)
      && (input?.pluginRootDefault === undefined || input?.pluginRootDefault === true || !pathExists);
    pluginRootDefault = isDefaultPath || legacyDefault;
    if (pluginRootDefault) {
      pluginRoot = '';   // 默认目录不落盘，运行时再拼当前应用目录
    } else if (checkRoot) {
      let st = null;
      try { st = fs.statSync(pluginRoot); } catch { /* missing */ }
      if (!st || !st.isDirectory()) throw err('bad-static-dir', 'plugin root missing');
    }
  }

  const pathPrefix = normalizePrefix(input?.pathPrefix ?? prev.pathPrefix);
  if (RESERVED_PREFIXES.some((p) => pathPrefix === p || pathPrefix.startsWith(p + '/'))) throw err('bad-request', 'reserved prefix');
  if (isPrefixTaken(pathPrefix)) throw err('bad-request', 'prefix conflict');

  return { pluginRoot, pluginRootDefault, mode, listenHost, listenPort, pathPrefix, requireAuth, enabled };
}

const LEGACY_DEFAULT_AI_SITE_PORT = 22300;

export function createAiSiteConfigStore({ file, isPrefixTaken = () => false, defaultPluginRoot = '', dataPluginRoot = '', defaultPort = DEFAULT_AI_SITE_PORT } = {}) {
  let cfg = null;

  function load() {
    if (cfg) return cfg;
    let raw = {};
    try { raw = JSON.parse(fs.readFileSync(file, 'utf8')); } catch { raw = {}; }
    // 旧版本默认端口写死 22300：未改过端口的旧配置迁到新的主端口+3 默认端口
    if (raw && Number(raw.listenPort) === LEGACY_DEFAULT_AI_SITE_PORT && defaultPort !== LEGACY_DEFAULT_AI_SITE_PORT) {
      raw = { ...raw, listenPort: defaultPort };
    }
    cfg = normalizeConfig(raw, {}, { isPrefixTaken, checkRoot: false, defaultPluginRoot, defaultPort });
    if (!fs.existsSync(file)) persist();
    return cfg;
  }

  function persist() {
    fs.mkdirSync(path.dirname(file), { recursive: true });
    const tmp = `${file}.tmp`;
    fs.writeFileSync(tmp, JSON.stringify(cfg, null, 2), 'utf8');
    fs.renameSync(tmp, file);
  }

  function effective() {
    const c = load();
    const roots = [];
    const push = (p) => {
      const s = String(p || '').trim();
      if (!s) return;
      const abs = path.resolve(s);
      if (!roots.includes(abs)) roots.push(abs);
    };
    if (c.pluginRoot) push(c.pluginRoot);
    else {
      push(dataPluginRoot);
      push(defaultPluginRoot);
    }
    return {
      ...c,
      pluginRoot: c.pluginRoot || defaultPluginRoot,
      pluginRootDefault: !c.pluginRoot,
      pluginRootDefaultPath: defaultPluginRoot,
      dataPluginRoot: dataPluginRoot ? path.resolve(dataPluginRoot) : '',
      pluginRoots: roots,
    };
  }

  return {
    get() { return effective(); },
    save(patch) {
      cfg = normalizeConfig({ ...load(), ...patch }, load(), { isPrefixTaken, defaultPluginRoot, defaultPort });
      persist();
      return effective();
    },
  };
}
