// 微信（企业微信智能机器人）接入通道实现（单文件：通道收发 + 配置解析 + 界面字段元数据都在这里）。
// 使用企业微信智能机器人 WebSocket 长连接：Bot ID + Secret 认证，无需公网回调地址。
// 依赖 server 的 ws 依赖；Bot ID/Secret 来源优先级：环境变量 > 界面保存配置 > 用户目录 env/gitee-release.ini 的 [weixin] 块。
// 协议：wss://openws.work.weixin.qq.com
//   认证：{ cmd:'aibot_subscribe', headers:{ req_id }, body:{ bot_id, secret } }
//   心跳：{ cmd:'ping', headers:{ req_id } }
//   收消息：{ cmd:'aibot_msg_callback', headers:{ req_id }, body:{ msgid, chattype, chatid, from:{ userid }, msgtype, text/voice/mixed } }
//   发消息：{ cmd:'aibot_send_msg', headers:{ req_id }, body:{ chatid, msgtype:'markdown', markdown:{ content } } }
const { BaseChannel, clean } = require('./_base.js');

const DEFAULT_WS_URL = 'wss://openws.work.weixin.qq.com';

function genReqId(prefix) {
  const rand = Math.random().toString(36).slice(2, 10);
  return `${prefix}_${Date.now().toString(36)}_${rand}`;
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

class WeixinChannel extends BaseChannel {
  constructor() {
    super({
      name: 'weixin',
      section: 'weixin',
      envKey: 'DEVFLOW_WEIXIN_BOT_ID',
      envSecret: 'DEVFLOW_WEIXIN_SECRET',
      configFileEnv: 'DEVFLOW_WEIXIN_CONFIG_FILE',
      watchMsEnv: 'DEVFLOW_WEIXIN_WATCH_MS',
      keyField: 'botId',
      secretField: 'secret',
      label: 'weixin',
      reconnect: true,
    });
    this.id = 'weixin';
    this.meta = {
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
    };
    this.ws = null;
    this.config = null;
    this.authenticated = false;
    this.heartbeatTimer = null;
    this.missedPong = 0;
    this.pending = new Map();
    this.connectReject = null;
  }

  mapIni(sec) {
    return {
      botId: clean(sec.bot_id || sec.botid || sec.bot || ''),
      secret: clean(sec.secret || sec.bot_secret || sec.botsecret || '', 500),
      wsUrl: clean(sec.ws_url || sec.wsurl || '', 500),
    };
  }

  resolveExtras(cfg, file) {
    const wsUrl = clean(cfg.wsUrl || file.wsUrl || process.env.DEVFLOW_WEIXIN_WS_URL || '', 500);
    return wsUrl ? { wsUrl } : {};
  }

  isConnected() { return !!this.ws; }

  stopHeartbeat() {
    if (this.heartbeatTimer) { clearInterval(this.heartbeatTimer); this.heartbeatTimer = null; }
  }

  rejectPending(reason) {
    for (const [reqId, p] of this.pending) {
      if (p.timer) clearTimeout(p.timer);
      try { p.reject(new Error(reason)); } catch { /* ignore */ }
      this.pending.delete(reqId);
    }
  }

  startHeartbeat() {
    this.stopHeartbeat();
    this.missedPong = 0;
    this.heartbeatTimer = setInterval(() => {
      const ws = this.ws;
      if (!ws || !this.authenticated) return;
      if (this.missedPong >= 2) {
        this.logWarn('weixin heartbeat timeout, reconnecting');
        this.stopHeartbeat();
        try { ws.terminate?.(); } catch { try { ws.close?.(); } catch { /* ignore */ } }
        return;
      }
      this.missedPong++;
      try {
        ws.send(JSON.stringify({ cmd: 'ping', headers: { req_id: genReqId('ping') } }));
      } catch { /* ignore */ }
    }, 30000);
    this.heartbeatTimer.unref?.();
  }

  sendFrame(frame) {
    const ws = this.ws;
    if (!ws || ws.readyState !== 1) throw new Error('weixin websocket not connected');
    ws.send(JSON.stringify(frame));
  }

  request(reqId, frame, timeoutMs = 10000) {
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        this.pending.delete(reqId);
        reject(new Error(`weixin ack timeout for ${reqId}`));
      }, timeoutMs);
      timer.unref?.();
      this.pending.set(reqId, {
        timer,
        resolve: (frameAck) => { clearTimeout(timer); this.pending.delete(reqId); resolve(frameAck); },
        reject: (err) => { clearTimeout(timer); this.pending.delete(reqId); reject(err); },
      });
      try {
        this.sendFrame(frame);
      } catch (e) {
        clearTimeout(timer);
        this.pending.delete(reqId);
        reject(e);
      }
    });
  }

  handleIncoming(frame) {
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
        botId: String(body.aibotid || (this.config && this.config.botId) || ''),
        responseUrl: String(body.response_url || ''),
        raw: body,
      };
      const logger = this.watchCtx && this.watchCtx.logger;
      const onMessage = this.watchCtx && this.watchCtx.onMessage;
      Promise.resolve(onMessage && onMessage({ userId, conversationId, text, extra })).catch((e) => {
        logger?.warn?.(`weixin onMessage failed: ${(e && e.message) || e}`);
      });
    } catch (e) {
      const logger = this.watchCtx && this.watchCtx.logger;
      logger?.warn?.(`weixin message parse failed: ${(e && e.message) || e}`);
    }
  }

  handleFrame(ws, frame) {
    const cmd = String((frame && frame.cmd) || '');
    const reqId = String((frame && frame.headers && frame.headers.req_id) || '');
    if (cmd === 'aibot_msg_callback') {
      this.handleIncoming(frame);
      return;
    }
    if (cmd === 'aibot_event_callback') return;
    if (reqId.startsWith('aibot_subscribe')) {
      if (Number(frame.errcode) !== 0) {
        const msg = `weixin auth failed: ${frame.errmsg || frame.errcode}`;
        this.logWarn(msg);
        this.rejectPending(msg);
        try { ws.terminate?.(); } catch { /* ignore */ }
        return;
      }
      this.authenticated = true;
      this.reconnectAttempts = 0;
      this.startHeartbeat();
      this.report(true, null);
      return;
    }
    if (reqId.startsWith('ping')) {
      if (Number(frame.errcode) === 0) this.missedPong = 0;
      return;
    }
    const pending = this.pending.get(reqId);
    if (pending) {
      if (Number(frame.errcode) !== 0) pending.reject(new Error(`weixin request failed: ${frame.errmsg || frame.errcode}`));
      else pending.resolve(frame);
    }
  }

  handleClose(ws) {
    if (this.ws !== ws) return;
    this.stopHeartbeat();
    this.rejectPending('weixin connection closed');
    this.ws = null;
    this.config = null;
    this.authenticated = false;
    this.connectedKey = '';
    if (!this.watchStopped) {
      this.report(false, null);
      this.scheduleReconnect();
    }
  }

  connectClient(config, ctx = {}) {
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
      this.ws = ws;
      this.connectReject = (err) => {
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
        {
          const cc = String((frame && frame.cmd) || '');
          if (cc && cc !== 'ping') logger?.info?.(`weixin frame: cmd=${cc}`);
        }
        if (!settled) {
          const cmd = String((frame && frame.cmd) || '');
          const reqId = String((frame && frame.headers && frame.headers.req_id) || '');
          if (!cmd && reqId.startsWith('aibot_subscribe')) {
            if (Number(frame.errcode) !== 0) {
              settled = true;
              reject(new Error(`weixin auth failed: ${frame.errmsg || frame.errcode}`));
            } else {
              settled = true;
              this.config = config;
              resolve(ws);
            }
          }
        }
        this.handleFrame(ws, frame);
      });
      ws.on('error', (e) => {
        logger?.warn?.(`weixin websocket error: ${(e && e.message) || e}`);
        if (!settled) { settled = true; reject(e); }
      });
      ws.on('close', () => {
        if (!settled) { settled = true; reject(new Error('weixin websocket closed before auth')); }
        this.handleClose(ws);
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

  disconnectClient() {
    const ws = this.ws;
    this.stopHeartbeat();
    this.clearReconnectTimer();
    this.rejectPending('weixin disconnected');
    try { this.connectReject?.(new Error('weixin disconnected')); } catch { /* ignore */ }
    this.connectReject = null;
    this.ws = null;
    this.config = null;
    this.authenticated = false;
    this.connectedKey = '';
    if (ws) {
      try { ws.removeAllListeners?.(); } catch { /* ignore */ }
      try { ws.terminate?.(); } catch { try { ws.close?.(); } catch { /* ignore */ } }
    }
  }

  async send({ conversationId, userId, text, extra }) {
    const ex = extra && typeof extra === 'object' ? extra : {};
    const chatid = String(ex.chatid || conversationId || userId || '').trim();
    if (!chatid) throw new Error('weixin chatid missing');
    const content = String(text || '');
    if (!content) return;
    if (!this.ws || !this.authenticated) throw new Error('weixin channel not connected');
    const reqId = genReqId('aibot_send_msg');
    await this.request(reqId, {
      cmd: 'aibot_send_msg',
      headers: { req_id: reqId },
      body: { chatid, msgtype: 'markdown', markdown: { content } },
    });
  }
}

module.exports = new WeixinChannel();
