// 通道插件公共基类：配置解析（环境变量 > 界面配置 > ini）、后台定时重连、状态上报。
// 具体通道（dingtalk / weixin 等）继承本类，只实现收发协议与少量差异钩子。
const fs = require('fs');
const os = require('os');
const path = require('path');
const { MessageChannel } = require('./interface.js');

const clean = (v, max = 500) => String(v == null ? '' : v).trim().slice(0, max);

function readIniSection(file, section) {
  try {
    if (!file || !fs.existsSync(file)) return {};
    const raw = fs.readFileSync(file, 'utf8');
    let sec = '';
    const out = {};
    for (const line of raw.split(/\r?\n/)) {
      const ms = line.match(/^\s*\[([^\]]+)\]\s*$/);
      if (ms) { sec = ms[1].trim().toLowerCase(); continue; }
      if (sec !== section) continue;
      const kv = line.match(/^\s*([^#;=\s]+)\s*=\s*(.*)$/);
      if (kv) out[kv[1].trim().toLowerCase()] = kv[2].trim();
    }
    return out;
  } catch { return {}; }
}

function parseEnabled(raw) {
  const s = clean(raw).toLowerCase();
  if (!s) return null;
  if (['1', 'true', 'yes', 'on'].includes(s)) return true;
  if (['0', 'false', 'no', 'off'].includes(s)) return false;
  return null;
}

class BaseChannel extends MessageChannel {
  constructor({
    name,
    implemented = true,
    section,
    envKey,
    envSecret,
    configFileEnv,
    watchMsEnv,
    keyField,
    secretField,
    label = name,
    reconnect = false,
  } = {}) {
    super({ name, implemented });
    this.section = section;
    this.envKey = envKey;
    this.envSecret = envSecret;
    this.configFileEnv = configFileEnv;
    this.watchMsEnv = watchMsEnv;
    this.keyField = keyField;
    this.secretField = secretField;
    this.logLabel = label;
    this.reconnect = reconnect;
    this.watchTimer = null;
    this.watchCtx = null;
    this.watchStopped = true;
    this.ticking = false;
    this.connectedKey = '';
    this.lastReported = '';
    this.reconnectTimer = null;
    this.reconnectAttempts = 0;
    this.tickFn = null;
  }

  candidateConfigFiles({ root = '', envFile = '' } = {}) {
    const explicit = clean(envFile, 2000);
    if (explicit) return [explicit];
    const fromEnv = clean(process.env[this.configFileEnv] || '', 2000);
    if (fromEnv) return [fromEnv];
    const out = [];
    try { out.push(path.join(os.homedir(), 'env', 'gitee-release.ini')); } catch { /* ignore */ }
    if (root) out.push(path.join(String(root), 'env', 'gitee-release.ini'));
    out.push(path.join(process.cwd(), 'env', 'gitee-release.ini'));
    return [...new Set(out)];
  }

  mapIni(_sec) { return {}; }

  resolveExtras(_cfg, _file) { return {}; }

  readFileCreds(opts = {}) {
    for (const file of this.candidateConfigFiles(opts)) {
      const sec = readIniSection(file, this.section);
      const mapped = this.mapIni(sec);
      const key = clean(mapped[this.keyField] || '');
      const secret = clean(mapped[this.secretField] || '', 500);
      if (key && secret) {
        return { ...mapped, [this.keyField]: key, [this.secretField]: secret, file, enabledFlag: parseEnabled(sec.enabled) };
      }
    }
    return { file: '', enabledFlag: null };
  }

  resolveConfig({ storedConfig = {}, storedEnabled = false, enabledByUser = false, root = '', envFile = '' } = {}) {
    const cfg = storedConfig && typeof storedConfig === 'object' && !Array.isArray(storedConfig) ? storedConfig : {};
    const envKey = clean(process.env[this.envKey] || '');
    const envSecret = clean(process.env[this.envSecret] || '', 500);
    const file = this.readFileCreds({ root, envFile });
    const storedKey = clean(cfg[this.keyField] || cfg.clientId || '');
    const storedSecret = clean(cfg[this.secretField] || cfg.clientSecret || '', 500);
    const fileKey = clean(file[this.keyField] || '');
    const fileSecret = clean(file[this.secretField] || '', 500);
    let key = '';
    let secret = '';
    let source = '';
    if (envKey && envSecret) { key = envKey; secret = envSecret; source = 'env'; }
    else if (storedKey && storedSecret) { key = storedKey; secret = storedSecret; source = 'config'; }
    else if (fileKey && fileSecret) { key = fileKey; secret = fileSecret; source = 'file'; }
    const hasCreds = !!(key && secret);
    let enabled = hasCreds;
    if (enabledByUser) enabled = hasCreds && !!storedEnabled;
    else if (source === 'file' && file.enabledFlag !== null) enabled = hasCreds && file.enabledFlag;
    const extras = this.resolveExtras(cfg, file) || {};
    return {
      config: { ...cfg, [this.keyField]: key, [this.secretField]: secret, ...extras },
      enabled,
      meta: {
        envOverride: !!(envKey || envSecret),
        fromFile: source === 'file',
        filePath: source === 'file' ? file.file : '',
        source,
      },
    };
  }

  isConfigured(cfg) {
    const c = cfg || {};
    return !!(c[this.keyField] || c.clientId) && !!(c[this.secretField] || c.clientSecret);
  }

  credentialKey(cfg) {
    const c = cfg || {};
    return `${c[this.keyField] || c.clientId || ''}|${c[this.secretField] || c.clientSecret || ''}`;
  }

  isConnected() { return false; }

  disconnectClient() {}

  async connectClient(_cfg, _ctx) {}

  report(running, error) {
    const key = `${running ? 1 : 0}|${error || ''}`;
    if (key === this.lastReported) return;
    this.lastReported = key;
    try { this.watchCtx?.onState?.({ running, error: error || null }); } catch { /* ignore */ }
  }

  logInfo(text) {
    try { this.watchCtx?.logger?.info?.(text); } catch { /* ignore */ }
  }

  logWarn(text) {
    try { this.watchCtx?.logger?.warn?.(text); } catch { /* ignore */ }
  }

  clearReconnectTimer() {
    if (this.reconnectTimer) { clearTimeout(this.reconnectTimer); this.reconnectTimer = null; }
  }

  scheduleReconnect() {
    if (this.watchStopped) return;
    this.clearReconnectTimer();
    const delay = Math.min(1000 * Math.pow(2, this.reconnectAttempts), 30000);
    this.reconnectAttempts++;
    this.reconnectTimer = setTimeout(() => {
      this.reconnectTimer = null;
      if (this.watchStopped) return;
      try { this.tickFn?.(); } catch { /* ignore */ }
    }, delay);
    this.reconnectTimer.unref?.();
  }

  startWatch(ctx = {}) {
    this.stopWatchInternal(true);
    this.watchCtx = ctx || {};
    this.watchStopped = false;
    this.lastReported = '';
    this.reconnectAttempts = 0;
    const getConfig = typeof ctx.getConfig === 'function'
      ? ctx.getConfig
      : () => {
        const cfg = ctx.config || {};
        return this.resolveConfig({ storedConfig: cfg, root: ctx.root, envFile: ctx.envFile });
      };
    const envMs = Number(process.env[this.watchMsEnv]);
    const interval = Number(ctx.watchIntervalMs) > 0 ? Number(ctx.watchIntervalMs) : (envMs > 0 ? envMs : 30000);
    const tick = async () => {
      if (this.watchStopped || this.ticking) return;
      this.ticking = true;
      try {
        const eff = getConfig() || {};
        const cfg = eff.config && typeof eff.config === 'object' ? eff.config : {};
        const usable = !!eff.enabled && this.isConfigured(cfg);
        if (!usable) {
          if (this.isConnected() || this.connectedKey) {
            this.disconnectClient();
            this.connectedKey = '';
            this.logInfo(`${this.logLabel} disconnected: not configured`);
          }
          this.report(false, null);
          return;
        }
        const key = this.credentialKey(cfg);
        if (this.isConnected() && this.connectedKey === key) {
          this.report(true, null);
          return;
        }
        this.disconnectClient();
        await this.connectClient(cfg, this.watchCtx || {});
        this.connectedKey = key;
        this.logInfo(`${this.logLabel} connected`);
        this.report(true, null);
      } catch (e) {
        const msg = String((e && e.message) || e);
        this.disconnectClient();
        this.connectedKey = '';
        this.logWarn(`${this.logLabel} connect failed: ${msg}`);
        this.report(false, msg);
        if (this.reconnect) this.scheduleReconnect();
      } finally {
        this.ticking = false;
      }
    };
    this.tickFn = () => { void tick(); };
    void tick();
    this.watchTimer = setInterval(() => { void tick(); }, interval);
    this.watchTimer.unref?.();
  }

  stopWatchInternal(clearConnection) {
    this.watchStopped = true;
    if (this.watchTimer) { clearInterval(this.watchTimer); this.watchTimer = null; }
    this.clearReconnectTimer();
    this.tickFn = null;
    this.lastReported = '';
    this.connectedKey = '';
    if (clearConnection) {
      this.disconnectClient();
      this.watchCtx = null;
    }
  }

  stopWatch() {
    this.stopWatchInternal(true);
  }

  async start(ctx = {}) {
    this.startWatch(ctx);
  }

  async stop() {
    this.stopWatchInternal(true);
  }
}

module.exports = { BaseChannel, clean, readIniSection, parseEnabled };
