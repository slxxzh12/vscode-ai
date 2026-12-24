// 钉钉 Stream 通道实现（单文件：通道收发 + 配置解析 + 界面字段元数据都在这里）。
// 将来要换成企业微信/Telegram 等其他对接时，直接复制本文件改名（如 weixin.js）并修改即可，核心通道代码无需改动。
// 依赖 server 的 dingtalk-stream 依赖；AppKey/AppSecret 来源优先级：环境变量 > 界面保存配置 > 用户目录 env/gitee-release.ini 的 [dingtalk] 块。
const fs = require('fs');
const os = require('os');
const path = require('path');
const { MessageChannel } = require('./interface.js');

const clean = (v, max = 500) => String(v == null ? '' : v).trim().slice(0, max);
const state = {
  client: null,
  config: null,
  token: '',
  tokenExpiry: 0,
  watchTimer: null,
  watchCtx: null,
  watchStopped: true,
  ticking: false,
  connectedKey: '',
  lastReported: '',
};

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

function candidateConfigFiles({ root = '', envFile = '' } = {}) {
  const explicit = clean(envFile, 2000);
  if (explicit) return [explicit];
  const fromEnv = clean(process.env.DEVFLOW_DINGTALK_CONFIG_FILE || '', 2000);
  if (fromEnv) return [fromEnv];
  const out = [];
  try { out.push(path.join(os.homedir(), 'env', 'gitee-release.ini')); } catch { /* ignore */ }
  if (root) out.push(path.join(String(root), 'env', 'gitee-release.ini'));
  out.push(path.join(process.cwd(), 'env', 'gitee-release.ini'));
  return [...new Set(out)];
}

function parseEnabled(raw) {
  const s = clean(raw).toLowerCase();
  if (!s) return null;
  if (['1', 'true', 'yes', 'on'].includes(s)) return true;
  if (['0', 'false', 'no', 'off'].includes(s)) return false;
  return null;
}

function readFileCreds(opts = {}) {
  for (const file of candidateConfigFiles(opts)) {
    const sec = readIniSection(file, 'dingtalk');
    const appKey = clean(sec.app_key || sec.appkey || sec.client_id || sec.clientid || '');
    const appSecret = clean(sec.app_secret || sec.appsecret || sec.client_secret || sec.clientsecret || '', 500);
    if (appKey && appSecret) {
      return {
        appKey,
        appSecret,
        file,
        appId: clean(sec.app_id || sec.appid || '', 120),
        agentId: clean(sec.agent_id || sec.agentid || '', 120),
        robotCode: clean(sec.robot_code || sec.robotcode || '', 120),
        enabledFlag: parseEnabled(sec.enabled),
      };
    }
  }
  return { appKey: '', appSecret: '', file: '', appId: '', agentId: '', robotCode: '', enabledFlag: null };
}

function resolveConfig({ storedConfig = {}, storedEnabled = false, enabledByUser = false, root = '', envFile = '' } = {}) {
  const cfg = storedConfig && typeof storedConfig === 'object' && !Array.isArray(storedConfig) ? storedConfig : {};
  const envKey = clean(process.env.DEVFLOW_DINGTALK_APP_KEY || '');
  const envSecret = clean(process.env.DEVFLOW_DINGTALK_APP_SECRET || '', 500);
  const file = readFileCreds({ root, envFile });
  const storedKey = clean(cfg.appKey || '');
  const storedSecret = clean(cfg.appSecret || '', 500);
  let appKey = '';
  let appSecret = '';
  let source = '';
  if (envKey && envSecret) { appKey = envKey; appSecret = envSecret; source = 'env'; }
  else if (storedKey && storedSecret) { appKey = storedKey; appSecret = storedSecret; source = 'config'; }
  else if (file.appKey && file.appSecret) { appKey = file.appKey; appSecret = file.appSecret; source = 'file'; }
  const hasCreds = !!(appKey && appSecret);
  let enabled = hasCreds;
  if (enabledByUser) enabled = hasCreds && !!storedEnabled;
  else if (source === 'file' && file.enabledFlag !== null) enabled = hasCreds && file.enabledFlag;
  const robotCode = clean(cfg.robotCode || file.robotCode || '', 120);
  return {
    config: { ...cfg, appKey, appSecret, ...(robotCode ? { robotCode } : {}) },
    enabled,
    meta: {
      envOverride: !!(envKey || envSecret),
      fromFile: source === 'file',
      filePath: source === 'file' ? file.file : '',
      source,
    },
  };
}

function extractText(data) {
  if (!data || typeof data !== 'object') return '';
  if (data.msgtype === 'text') return String((data.text && data.text.content) || '').trim();
  if (data.content && data.content.richText) {
    return data.content.richText.map((x) => String((x && x.text) || '')).join('').trim();
  }
  return String(data.text && data.text.content || '').trim();
}

async function getAccessToken(config) {
  if (state.token && Date.now() < state.tokenExpiry) return state.token;
  const appKey = config.appKey || config.clientId;
  const appSecret = config.appSecret || config.clientSecret;
  const res = await fetch('https://api.dingtalk.com/v1.0/oauth2/accessToken', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ appKey, appSecret }),
  });
  const j = await res.json().catch(() => ({}));
  if (!res.ok || !j.accessToken) throw new Error('dingtalk accessToken failed');
  const expireIn = Number(j.expireIn) > 0 ? Number(j.expireIn) : 7200;
  state.token = String(j.accessToken);
  state.tokenExpiry = Date.now() + Math.max(60, expireIn - 300) * 1000;
  return state.token;
}

function proactiveText(text) {
  return String(text || '').slice(0, 20000);
}

async function sendProactive({ conversationId, userId, text, extra }) {
  const config = state.config || {};
  const appKey = config.appKey || config.clientId || '';
  const robotCode = (extra && extra.robotCode) || config.robotCode || appKey;
  if (!robotCode) throw new Error('dingtalk robotCode missing');
  const token = await getAccessToken(config);
  const msgParam = JSON.stringify({ title: '黑洞软件', text: proactiveText(text) });
  const isGroup = String((extra && extra.conversationType) || '') === '2';
  const url = isGroup
    ? 'https://api.dingtalk.com/v1.0/robot/groupMessages/send'
    : 'https://api.dingtalk.com/v1.0/robot/oToMessages/batchSend';
  const body = isGroup
    ? { robotCode, openConversationId: conversationId, msgKey: 'sampleMarkdown', msgParam }
    : { robotCode, userIds: [userId], msgKey: 'sampleMarkdown', msgParam };
  const res = await fetch(url, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', 'x-acs-dingtalk-access-token': token },
    body: JSON.stringify(body),
  });
  const j = await res.json().catch(() => ({}));
  if (!res.ok || (j && j.code)) throw new Error(`dingtalk proactive send failed: ${j.code || res.status}`);
}

function disconnectClient() {
  const client = state.client;
  state.client = null;
  state.config = null;
  try { client?.disconnect?.(); } catch { /* ignore */ }
}

function stopWatchInternal(clearConnection) {
  state.watchStopped = true;
  if (state.watchTimer) { clearInterval(state.watchTimer); state.watchTimer = null; }
  state.connectedKey = '';
  if (clearConnection) {
    disconnectClient();
    state.watchCtx = null;
  }
}

async function connectClient(config, ctx = {}) {
  const { DWClient, TOPIC_ROBOT } = require('dingtalk-stream');
  const clientId = config.appKey || config.clientId;
  const clientSecret = config.appSecret || config.clientSecret;
  if (!clientId || !clientSecret) throw new Error('missing appKey/appSecret');
  const logger = ctx.logger;
  const onMessage = ctx.onMessage;
  state.config = config;
  const client = new DWClient({ clientId, clientSecret, keepAlive: true });
  client.registerCallbackListener(TOPIC_ROBOT, (msg) => {
    try {
      const headers = (msg && msg.headers) || {};
      let data = msg && msg.data;
      if (typeof data === 'string') {
        try { data = JSON.parse(data); } catch { data = {}; }
      }
      try { client.socketCallBackResponse(headers.messageId, { status: 'SUCCESS' }); } catch { /* ignore */ }
      const text = extractText(data);
      if (!text) return;
      const userId = String(data.senderStaffId || data.senderId || '');
      const conversationId = String(data.conversationId || '');
      if (!userId || !conversationId) return;
      const extra = {
        msgId: String(data.msgId || headers.messageId || ''),
        sessionWebhook: String(data.sessionWebhook || ''),
        sessionWebhookExpiredTime: Number(data.sessionWebhookExpiredTime) || 0,
        conversationType: String(data.conversationType || ''),
        senderNick: String(data.senderNick || ''),
          robotCode: String(data.robotCode || config.robotCode || clientId),
        raw: data,
      };
      Promise.resolve(onMessage({ userId, conversationId, text, extra })).catch((e) => {
        logger?.warn?.(`dingtalk onMessage failed: ${(e && e.message) || e}`);
      });
    } catch (e) {
      logger?.warn?.(`dingtalk message parse failed: ${(e && e.message) || e}`);
    }
  });
  await client.connect();
  if (!client.connected) {
    try { client.disconnect?.(); } catch { /* ignore */ }
    throw new Error('dingtalk stream connect failed');
  }
  state.client = client;
}

module.exports = Object.assign(new MessageChannel({ name: 'dingtalk', implemented: true }), {
  id: 'dingtalk',
  meta: {
    title: { 'zh-CN': '钉钉 Stream 接入', en: 'DingTalk Stream' },
    hint: {
      'zh-CN': '在钉钉开放平台创建应用并启用机器人（Stream 模式），订阅机器人消息事件后填入 AppKey/AppSecret；也可在用户目录 env/gitee-release.ini 的 [dingtalk] 配置块中配置，无配置默认不启用。',
      en: 'Create a DingTalk app, enable the bot in Stream mode, subscribe to robot messages, then fill in AppKey/AppSecret. Can also be configured in [dingtalk] of ~/env/gitee-release.ini; disabled by default when not configured.',
    },
    fields: [
      {
        key: 'appKey',
        label: { 'zh-CN': 'AppKey / ClientID', en: 'AppKey / ClientID' },
        placeholder: { 'zh-CN': '钉钉开放平台应用 AppKey', en: 'DingTalk app AppKey' },
        dataField: 'dt-app-key',
      },
      {
        key: 'appSecret',
        label: { 'zh-CN': 'AppSecret / ClientSecret', en: 'AppSecret / ClientSecret' },
        placeholder: { 'zh-CN': '钉钉开放平台应用 AppSecret', en: 'DingTalk app AppSecret' },
        dataField: 'dt-app-secret',
        secret: true,
      },
      {
        key: 'robotCode',
        label: { 'zh-CN': 'RobotCode（可选）', en: 'RobotCode (optional)' },
        placeholder: { 'zh-CN': '默认同 AppKey / ClientID', en: 'Defaults to AppKey / ClientID' },
        dataField: 'dt-robot-code',
      },
    ],
  },
  resolveConfig,

  // 后台定时器：每 30 秒检查一次环境/配置；没配置就等待，配置好后自动建立钉钉 Stream 监听，配置失效自动断开。
  startWatch(ctx = {}) {
    stopWatchInternal(true);
    state.watchCtx = ctx || {};
    state.watchStopped = false;
    state.lastReported = '';
    const getConfig = typeof ctx.getConfig === 'function'
      ? ctx.getConfig
      : () => {
        const cfg = ctx.config || {};
        return resolveConfig({ storedConfig: cfg, root: ctx.root, envFile: ctx.envFile });
      };
    const envMs = Number(process.env.DEVFLOW_DINGTALK_WATCH_MS);
    const interval = Number(ctx.watchIntervalMs) > 0 ? Number(ctx.watchIntervalMs) : (envMs > 0 ? envMs : 30000);
    const report = (running, error) => {
      const key = `${running ? 1 : 0}|${error || ''}`;
      if (key === state.lastReported) return;
      state.lastReported = key;
      try { state.watchCtx?.onState?.({ running, error: error || null }); } catch { /* ignore */ }
    };
    const tick = async () => {
      if (state.watchStopped || state.ticking) return;
      state.ticking = true;
      try {
        const eff = getConfig() || {};
        const cfg = eff.config && typeof eff.config === 'object' ? eff.config : {};
        const usable = !!eff.enabled && !!(cfg.appKey || cfg.clientId) && !!(cfg.appSecret || cfg.clientSecret);
        if (!usable) {
          if (state.client || state.connectedKey) {
            disconnectClient();
            state.connectedKey = '';
            try { state.watchCtx?.logger?.info?.('dingtalk stream disconnected: not configured'); } catch { /* ignore */ }
          }
          report(false, null);
          return;
        }
        const key = `${cfg.appKey || cfg.clientId}|${cfg.appSecret || cfg.clientSecret}`;
        if (state.client && state.connectedKey === key) {
          report(true, null);
          return;
        }
        disconnectClient();
        await connectClient(cfg, state.watchCtx || {});
        state.connectedKey = key;
        try { state.watchCtx?.logger?.info?.('dingtalk stream connected'); } catch { /* ignore */ }
        report(true, null);
      } catch (e) {
        const msg = String((e && e.message) || e);
        disconnectClient();
        state.connectedKey = '';
        try { state.watchCtx?.logger?.warn?.(`dingtalk stream connect failed: ${msg}`); } catch { /* ignore */ }
        report(false, msg);
      } finally {
        state.ticking = false;
      }
    };
    void tick();
    state.watchTimer = setInterval(() => { void tick(); }, interval);
    state.watchTimer.unref?.();
  },

  stopWatch() {
    stopWatchInternal(true);
  },

  async start(ctx = {}) {
    this.startWatch(ctx);
  },

  async stop() {
    stopWatchInternal(true);
  },

  async send({ conversationId, userId, text, extra }) {
    const ex = extra && typeof extra === 'object' ? extra : {};
    const webhook = String(ex.sessionWebhook || '');
    const exp = Number(ex.sessionWebhookExpiredTime) || 0;
    const webhookUsable = webhook && (!exp || Date.now() + 30000 < exp);
    if (webhookUsable) {
      const payload = {
        msgtype: 'markdown',
        markdown: { title: '黑洞软件', text: String(text || '') },
      };
      if (userId && String(ex.conversationType || '') === '2') payload.at = { atUserIds: [userId], isAtAll: false };
      const res = await fetch(webhook, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(payload),
      });
      const j = await res.json().catch(() => ({}));
      if (!res.ok || (j && j.errcode && Number(j.errcode) !== 0)) throw new Error('dingtalk webhook send failed');
      return;
    }
    await sendProactive({ conversationId, userId, text, extra: ex });
  },
});
