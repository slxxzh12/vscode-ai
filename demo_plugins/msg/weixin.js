// 微信（企业微信智能机器人）接入通道实现（单文件：通道收发 + 配置解析 + 界面字段元数据都在这里）。
// 使用企业微信智能机器人 WebSocket 长连接：Bot ID + Secret 认证，无需公网回调地址。
// 依赖 server 的 ws 依赖；Bot ID/Secret 来源优先级：环境变量 > 界面保存配置 > 用户目录 env/gitee-release.ini 的 [weixin] 块。
// 协议：wss://openws.work.weixin.qq.com
//   认证：{ cmd:'aibot_subscribe', headers:{ req_id }, body:{ bot_id, secret } }
//   心跳：{ cmd:'ping', headers:{ req_id } }
//   收消息：{ cmd:'aibot_msg_callback', headers:{ req_id }, body:{ msgid, chattype, chatid, from:{ userid }, msgtype, text/voice/mixed } }
//   发消息：{ cmd:'aibot_send_msg', headers:{ req_id }, body:{ chatid, msgtype:'markdown', markdown:{ content } } }
const fs = require('fs');
const os = require('os');
const path = require('path');
const { MessageChannel } = require('./interface.js');

const DEFAULT_WS_URL = 'wss://openws.work.weixin.qq.com';
const clean = (v, max = 500) => String(v == null ? '' : v).trim().slice(0, max);

const state = {
  ws: null,
  config: null,
  connectedKey: '',
  authenticated: false,
  watchTimer: null,
  reconnectTimer: null,
  watchCtx: null,
  watchStopped: true,
  ticking: false,
  lastReported: '',
  heartbeatTimer: null,
  missedPong: 0,
  reconnectAttempts: 0,
  pending: new Map(),
  tickFn: null,
  connectReject: null,
};

function genReqId(prefix) {
  const rand = Math.random().toString(36).slice(2, 10);
  return `${prefix}_${Date.now().toString(36)}_${rand}`;
}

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
  const fromEnv = clean(process.env.DEVFLOW_WEIXIN_CONFIG_FILE || '', 2000);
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
    const sec = readIniSection(file, 'weixin');
    const botId = clean(sec.bot_id || sec.botid || sec.bot || '');
    const secret = clean(sec.secret || sec.bot_secret || sec.botsecret || '', 500);
    if (botId && secret) {
      return {
        botId,
        secret,
        file,
        wsUrl: clean(sec.ws_url || sec.wsurl || '', 500),
        enabledFlag: parseEnabled(sec.enabled),
      };
    }
  }
  return { botId: '', secret: '', file: '', wsUrl: '', enabledFlag: null };
}

function resolveConfig({ storedConfig = {}, storedEnabled = false, enabledByUser = false, root = '', envFile = '' } = {}) {
  const cfg = storedConfig && typeof storedConfig === 'object' && !Array.isArray(storedConfig) ? storedConfig : {};
  const envBotId = clean(process.env.DEVFLOW_WEIXIN_BOT_ID || '');
  const envSecret = clean(process.env.DEVFLOW_WEIXIN_SECRET || '', 500);
  const file = readFileCreds({ root, envFile });
  const storedBotId = clean(cfg.botId || '');
  const storedSecret = clean(cfg.secret || '', 500);
  let botId = '';
  let secret = '';
  let source = '';
  if (envBotId && envSecret) { botId = envBotId; secret = envSecret; source = 'env'; }
  else if (storedBotId && storedSecret) { botId = storedBotId; secret = storedSecret; source = 'config'; }
  else if (file.botId && file.secret) { botId = file.botId; secret = file.secret; source = 'file'; }
  const hasCreds = !!(botId && secret);
  let enabled = hasCreds;
  if (enabledByUser) enabled = hasCreds && !!storedEnabled;
  else if (source === 'file' && file.enabledFlag !== null) enabled = hasCreds && file.enabledFlag;
  const wsUrl = clean(cfg.wsUrl || file.wsUrl || process.env.DEVFLOW_WEIXIN_WS_URL || '', 500);
  return {
    config: { ...cfg, botId, secret, ...(wsUrl ? { wsUrl } : {}) },
    enabled,
    meta: {
      envOverride: !!(envBotId || envSecret),
      fromFile: source === 'file',
      filePath: source === 'file' ? file.file : '',
      source,
    },
  };
}

function extractText(body) {
  if (!body || typeof body !== 'object') return '';
  if (body.msgtype === 'text') return String((body.text && body.text.content) || '').trim();
  if (body.msgtype === 'voice') return String((body.voice && body.voice.content) || '').trim();
  if (body.msgtype === 'mixed' && body.mixed && Array.isArray(body.mixed.msg_item)) {
    return body.mixed.msg_item
      .filter((x) => x && x.msgtype === 'text')
      .map((x) => String((x.text && x.text.content) || ''))
      .join('')
      .trim();
  }
  return '';
}

function stopHeartbeat() {
  if (state.heartbeatTimer) { clearInterval(state.heartbeatTimer); state.heartbeatTimer = null; }
}

function clearReconnectTimer() {
  if (state.reconnectTimer) { clearTimeout(state.reconnectTimer); state.reconnectTimer = null; }
}

function rejectPending(reason) {
  for (const [reqId, p] of state.pending) {
    if (p.timer) clearTimeout(p.timer);
    try { p.reject(new Error(reason)); } catch { /* ignore */ }
    state.pending.delete(reqId);
  }
}

function report(running, error) {
  const key = `${running ? 1 : 0}|${error || ''}`;
  if (key === state.lastReported) return;
  state.lastReported = key;
  try { state.watchCtx?.onState?.({ running, error: error || null }); } catch { /* ignore */ }
}

function scheduleReconnect() {
  if (state.watchStopped) return;
  clearReconnectTimer();
  const delay = Math.min(1000 * Math.pow(2, state.reconnectAttempts), 30000);
  state.reconnectAttempts++;
  state.reconnectTimer = setTimeout(() => {
    state.reconnectTimer = null;
    if (state.watchStopped) return;
    try { state.tickFn?.(); } catch { /* ignore */ }
  }, delay);
  state.reconnectTimer.unref?.();
}

function startHeartbeat() {
  stopHeartbeat();
  state.missedPong = 0;
  state.heartbeatTimer = setInterval(() => {
    const ws = state.ws;
    if (!ws || !state.authenticated) return;
    if (state.missedPong >= 2) {
      try { state.watchCtx?.logger?.warn?.('weixin heartbeat timeout, reconnecting'); } catch { /* ignore */ }
      stopHeartbeat();
      try { ws.terminate?.(); } catch { try { ws.close?.(); } catch { /* ignore */ } }
      return;
    }
    state.missedPong++;
    try {
      ws.send(JSON.stringify({ cmd: 'ping', headers: { req_id: genReqId('ping') } }));
    } catch { /* ignore */ }
  }, 30000);
  state.heartbeatTimer.unref?.();
}

function sendFrame(frame) {
  const ws = state.ws;
  if (!ws || ws.readyState !== 1) throw new Error('weixin websocket not connected');
  ws.send(JSON.stringify(frame));
}

function request(reqId, frame, timeoutMs = 10000) {
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => {
      state.pending.delete(reqId);
      reject(new Error(`weixin ack timeout for ${reqId}`));
    }, timeoutMs);
    timer.unref?.();
    state.pending.set(reqId, {
      timer,
      resolve: (frameAck) => { clearTimeout(timer); state.pending.delete(reqId); resolve(frameAck); },
      reject: (err) => { clearTimeout(timer); state.pending.delete(reqId); reject(err); },
    });
    try {
      sendFrame(frame);
    } catch (e) {
      clearTimeout(timer);
      state.pending.delete(reqId);
      reject(e);
    }
  });
}

function handleIncoming(frame) {
  try {
    const body = frame && frame.body;
    if (!body || typeof body !== 'object') return;
    const text = extractText(body);
    if (!text) return;
    const userId = String((body.from && body.from.userid) || '');
    const chatid = String(body.chatid || '');
    const conversationId = chatid || userId;
    if (!userId || !conversationId) return;
    const chatObj = body.chat && typeof body.chat === 'object' ? body.chat : {};
    const chatName = String(
      body.chatname || body.chat_name || body.chatName || body.groupname || body.group_name
      || chatObj.name || chatObj.chatname || chatObj.chatName || '',
    ).trim();
    const extra = {
      msgId: String(body.msgid || ''),
      chatid,
      chattype: String(body.chattype || ''),
      chatName,
      reqId: String((frame.headers && frame.headers.req_id) || ''),
      botId: String(body.aibotid || (state.config && state.config.botId) || ''),
      responseUrl: String(body.response_url || ''),
      raw: body,
    };
    const logger = state.watchCtx && state.watchCtx.logger;
    const onMessage = state.watchCtx && state.watchCtx.onMessage;
    Promise.resolve(onMessage && onMessage({ userId, conversationId, text, extra })).catch((e) => {
      logger?.warn?.(`weixin onMessage failed: ${(e && e.message) || e}`);
    });
  } catch (e) {
    const logger = state.watchCtx && state.watchCtx.logger;
    logger?.warn?.(`weixin message parse failed: ${(e && e.message) || e}`);
  }
}

function handleFrame(ws, frame) {
  const cmd = String((frame && frame.cmd) || '');
  const reqId = String((frame && frame.headers && frame.headers.req_id) || '');
  if (cmd === 'aibot_msg_callback') {
    handleIncoming(frame);
    return;
  }
  if (cmd === 'aibot_event_callback') return;
  if (reqId.startsWith('aibot_subscribe')) {
    if (Number(frame.errcode) !== 0) {
      const msg = `weixin auth failed: ${frame.errmsg || frame.errcode}`;
      try { state.watchCtx?.logger?.warn?.(msg); } catch { /* ignore */ }
      rejectPending(msg);
      try { ws.terminate?.(); } catch { /* ignore */ }
      return;
    }
    state.authenticated = true;
    state.reconnectAttempts = 0;
    startHeartbeat();
    report(true, null);
    try { state.watchCtx?.logger?.info?.('weixin connected'); } catch { /* ignore */ }
    return;
  }
  if (reqId.startsWith('ping')) {
    if (Number(frame.errcode) === 0) state.missedPong = 0;
    return;
  }
  const pending = state.pending.get(reqId);
  if (pending) {
    if (Number(frame.errcode) !== 0) pending.reject(new Error(`weixin request failed: ${frame.errmsg || frame.errcode}`));
    else pending.resolve(frame);
  }
}

function handleClose(ws) {
  if (state.ws !== ws) return;
  stopHeartbeat();
  rejectPending('weixin connection closed');
  state.ws = null;
  state.config = null;
  state.authenticated = false;
  state.connectedKey = '';
  if (!state.watchStopped) {
    report(false, null);
    scheduleReconnect();
  }
}

function connectClient(config, ctx = {}) {
  const WebSocket = require('ws');
  const botId = config.botId;
  const secret = config.secret;
  if (!botId || !secret) return Promise.reject(new Error('weixin botId/secret missing'));
  const wsUrl = config.wsUrl || DEFAULT_WS_URL;
  return new Promise((resolve, reject) => {
    let settled = false;
    let ws;
    try {
      ws = new WebSocket(wsUrl);
    } catch (e) {
      reject(e);
      return;
    }
    state.ws = ws;
    state.connectReject = (err) => {
      if (settled) return;
      settled = true;
      reject(err);
    };
    const logger = ctx.logger;
    ws.on('open', () => {
      try {
        ws.send(JSON.stringify({
          cmd: 'aibot_subscribe',
          headers: { req_id: genReqId('aibot_subscribe') },
          body: { bot_id: botId, secret },
        }));
      } catch (e) {
        if (!settled) { settled = true; reject(e); }
      }
    });
    ws.on('message', (data) => {
      let frame;
      try { frame = JSON.parse(String(data)); } catch { return; }
      if (!settled) {
        const cmd = String((frame && frame.cmd) || '');
        const reqId = String((frame && frame.headers && frame.headers.req_id) || '');
        if (!cmd && reqId.startsWith('aibot_subscribe')) {
          if (Number(frame.errcode) !== 0) {
            settled = true;
            reject(new Error(`weixin auth failed: ${frame.errmsg || frame.errcode}`));
          } else {
            settled = true;
            state.config = config;
            resolve(ws);
          }
        }
      }
      handleFrame(ws, frame);
    });
    ws.on('error', (e) => {
      logger?.warn?.(`weixin websocket error: ${(e && e.message) || e}`);
      if (!settled) { settled = true; reject(e); }
    });
    ws.on('close', () => {
      if (!settled) { settled = true; reject(new Error('weixin websocket closed before auth')); }
      handleClose(ws);
    });
    const authTimer = setTimeout(() => {
      if (settled) return;
      settled = true;
      try { ws.terminate?.(); } catch { /* ignore */ }
      reject(new Error('weixin auth timeout'));
    }, 15000);
    authTimer.unref?.();
    ws.once('close', () => clearTimeout(authTimer));
  });
}

function disconnectClient() {
  const ws = state.ws;
  stopHeartbeat();
  clearReconnectTimer();
  rejectPending('weixin disconnected');
  try { state.connectReject?.(new Error('weixin disconnected')); } catch { /* ignore */ }
  state.connectReject = null;
  state.ws = null;
  state.config = null;
  state.authenticated = false;
  state.connectedKey = '';
  if (ws) {
    try { ws.removeAllListeners?.(); } catch { /* ignore */ }
    try { ws.terminate?.(); } catch { try { ws.close?.(); } catch { /* ignore */ } }
  }
}

function stopWatchInternal(clearConnection) {
  state.watchStopped = true;
  if (state.watchTimer) { clearInterval(state.watchTimer); state.watchTimer = null; }
  clearReconnectTimer();
  state.tickFn = null;
  state.lastReported = '';
  if (clearConnection) {
    disconnectClient();
    state.watchCtx = null;
  }
}

module.exports = Object.assign(new MessageChannel({ name: 'weixin', implemented: true }), {
  id: 'weixin',
  meta: {
    title: { 'zh-CN': '微信接入', en: 'WeChat' },
    hint: {
      'zh-CN': '在企业微信管理后台创建智能机器人（长连接模式），填入 Bot ID 与 Secret；也可在用户目录 env/gitee-release.ini 的 [weixin] 配置块中配置，无配置默认不启用。',
      en: 'Create an AI bot in WeCom admin (WebSocket long-connection mode), then fill in Bot ID and Secret. Can also be configured in [weixin] of ~/env/gitee-release.ini; disabled by default when not configured.',
    },
    fields: [
      {
        key: 'botId',
        label: { 'zh-CN': 'Bot ID', en: 'Bot ID' },
        placeholder: { 'zh-CN': '企业微信智能机器人 Bot ID', en: 'WeCom AI bot ID' },
        dataField: 'wx-bot-id',
      },
      {
        key: 'secret',
        label: { 'zh-CN': 'Secret', en: 'Secret' },
        placeholder: { 'zh-CN': '企业微信智能机器人 Secret', en: 'WeCom AI bot Secret' },
        dataField: 'wx-secret',
        secret: true,
      },
    ],
  },
  resolveConfig,

  // 后台定时器：每 30 秒检查一次配置；未配置就等待，配置后自动建立长连接，配置失效自动断开。
  startWatch(ctx = {}) {
    stopWatchInternal(true);
    state.watchCtx = ctx || {};
    state.watchStopped = false;
    state.lastReported = '';
    state.reconnectAttempts = 0;
    const getConfig = typeof ctx.getConfig === 'function'
      ? ctx.getConfig
      : () => {
        const cfg = ctx.config || {};
        return resolveConfig({ storedConfig: cfg, root: ctx.root, envFile: ctx.envFile });
      };
    const envMs = Number(process.env.DEVFLOW_WEIXIN_WATCH_MS);
    const interval = Number(ctx.watchIntervalMs) > 0 ? Number(ctx.watchIntervalMs) : (envMs > 0 ? envMs : 30000);
    const tick = async () => {
      if (state.watchStopped || state.ticking) return;
      state.ticking = true;
      try {
        const eff = getConfig() || {};
        const cfg = eff.config && typeof eff.config === 'object' ? eff.config : {};
        const usable = !!eff.enabled && !!cfg.botId && !!cfg.secret;
        if (!usable) {
          if (state.ws || state.connectedKey) {
            disconnectClient();
            try { state.watchCtx?.logger?.info?.('weixin disconnected: not configured'); } catch { /* ignore */ }
          }
          report(false, null);
          return;
        }
        const key = `${cfg.botId}|${cfg.secret}`;
        if (state.ws && state.connectedKey === key) {
          report(true, null);
          return;
        }
        disconnectClient();
        await connectClient(cfg, state.watchCtx || {});
        state.connectedKey = key;
        report(true, null);
      } catch (e) {
        const msg = String((e && e.message) || e);
        disconnectClient();
        state.connectedKey = '';
        try { state.watchCtx?.logger?.warn?.(`weixin connect failed: ${msg}`); } catch { /* ignore */ }
        report(false, msg);
        scheduleReconnect();
      } finally {
        state.ticking = false;
      }
    };
    state.tickFn = () => { void tick(); };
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
    const chatid = String(ex.chatid || conversationId || userId || '').trim();
    if (!chatid) throw new Error('weixin chatid missing');
    const content = String(text || '');
    if (!content) return;
    if (!state.ws || !state.authenticated) throw new Error('weixin channel not connected');
    const reqId = genReqId('aibot_send_msg');
    await request(reqId, {
      cmd: 'aibot_send_msg',
      headers: { req_id: reqId },
      body: { chatid, msgtype: 'markdown', markdown: { content } },
    });
  },
});
