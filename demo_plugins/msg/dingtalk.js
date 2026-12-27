// 钉钉 Stream 通道实现（单文件：通道收发 + 配置解析 + 界面字段元数据都在这里）。
// 将来要换成企业微信/Telegram 等其他对接时，直接复制本文件改名（如 weixin.js）并修改即可，核心通道代码无需改动。
// 依赖 server 的 dingtalk-stream 依赖；AppKey/AppSecret 来源优先级：环境变量 > 界面保存配置 > 用户目录 env/gitee-release.ini 的 [dingtalk] 块。
const { BaseChannel, clean } = require('./_base.js');

function extractText(data) {
  if (!data || typeof data !== 'object') return '';
  if (data.msgtype === 'text') return String((data.text && data.text.content) || '').trim();
  if (data.content && data.content.richText) {
    return data.content.richText.map((x) => String((x && x.text) || '')).join('').trim();
  }
  return String(data.text && data.text.content || '').trim();
}

function proactiveText(text) {
  return String(text || '').slice(0, 20000);
}

class DingtalkChannel extends BaseChannel {
  constructor() {
    super({
      name: 'dingtalk',
      section: 'dingtalk',
      envKey: 'DEVFLOW_DINGTALK_APP_KEY',
      envSecret: 'DEVFLOW_DINGTALK_APP_SECRET',
      configFileEnv: 'DEVFLOW_DINGTALK_CONFIG_FILE',
      watchMsEnv: 'DEVFLOW_DINGTALK_WATCH_MS',
      keyField: 'appKey',
      secretField: 'appSecret',
      label: 'dingtalk stream',
    });
    this.id = 'dingtalk';
    this.meta = {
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
    };
    this.client = null;
    this.config = null;
    this.token = '';
    this.tokenExpiry = 0;
  }

  mapIni(sec) {
    return {
      appKey: clean(sec.app_key || sec.appkey || sec.client_id || sec.clientid || ''),
      appSecret: clean(sec.app_secret || sec.appsecret || sec.client_secret || sec.clientsecret || '', 500),
      appId: clean(sec.app_id || sec.appid || '', 120),
      agentId: clean(sec.agent_id || sec.agentid || '', 120),
      robotCode: clean(sec.robot_code || sec.robotcode || '', 120),
    };
  }

  resolveExtras(cfg, file) {
    const robotCode = clean(cfg.robotCode || file.robotCode || '', 120);
    return robotCode ? { robotCode } : {};
  }

  isConnected() {
    const c = this.client;
    if (!c) return false;
    // SDK socket 断开后 client 仍在但 connected=false；返回 false 让 BaseChannel 定时器自动重连
    if (typeof c.connected === 'boolean' && !c.connected) return false;
    return true;
  }

  disconnectClient() {
    const client = this.client;
    this.client = null;
    this.config = null;
    try { client?.disconnect?.(); } catch { /* ignore */ }
  }

  async getAccessToken(config) {
    if (this.token && Date.now() < this.tokenExpiry) return this.token;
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
    this.token = String(j.accessToken);
    this.tokenExpiry = Date.now() + Math.max(60, expireIn - 300) * 1000;
    return this.token;
  }

  async sendProactive({ conversationId, userId, text, extra }) {
    const config = this.config || {};
    const appKey = config.appKey || config.clientId || '';
    const robotCode = (extra && extra.robotCode) || config.robotCode || appKey;
    if (!robotCode) throw new Error('dingtalk robotCode missing');
    const token = await this.getAccessToken(config);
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

  async connectClient(config, ctx = {}) {
    const { DWClient, TOPIC_ROBOT } = require('dingtalk-stream');
    const clientId = config.appKey || config.clientId;
    const clientSecret = config.appSecret || config.clientSecret;
    if (!clientId || !clientSecret) throw new Error('missing appKey/appSecret');
    const logger = ctx.logger;
    const onMessage = ctx.onMessage;
    this.config = config;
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
        const userId = String(data.senderStaffId || data.senderId || '');
        const conversationId = String(data.conversationId || '');
        try {
          logger?.info?.(`dingtalk callback received msgtype=${String(data.msgtype || '')} sender=${userId || '-'} conv=${conversationId || '-'} textLen=${text.length}`);
        } catch { /* ignore */ }
        if (!text) { try { logger?.warn?.('dingtalk callback empty text, skipped'); } catch { /* ignore */ } return; }
        if (!userId || !conversationId) { try { logger?.warn?.('dingtalk callback missing sender/conversation, skipped'); } catch { /* ignore */ } return; }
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
    this.client = client;
  }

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
    await this.sendProactive({ conversationId, userId, text, extra: ex });
  }
}

module.exports = new DingtalkChannel();
