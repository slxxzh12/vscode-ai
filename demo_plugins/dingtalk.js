// 钉钉 Stream 通道默认实现（可覆盖本文件替换为自定义实现）。
// 依赖 server 的 dingtalk-stream 依赖；AppKey/AppSecret 来自「代理 → 消息接入」配置或环境变量。
const state = {
  client: null,
  config: null,
  token: '',
  tokenExpiry: 0,
};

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
  const s = String(text || '').slice(0, 20000);
  return s;
}

async function sendProactive({ conversationId, userId, text, extra }) {
  const config = state.config || {};
  const appKey = config.appKey || config.clientId || '';
  const robotCode = (extra && extra.robotCode) || appKey;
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

module.exports = {
  name: 'dingtalk',
  implemented: true,

  async start({ config, onMessage, logger }) {
    const { DWClient, TOPIC_ROBOT } = require('dingtalk-stream');
    const clientId = config.appKey || config.clientId;
    const clientSecret = config.appSecret || config.clientSecret;
    if (!clientId || !clientSecret) throw new Error('missing appKey/appSecret');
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
          robotCode: String(data.robotCode || clientId),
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
    state.client = client;
    logger?.info?.('dingtalk stream connected');
  },

  async stop() {
    try { state.client?.disconnect?.(); } catch { /* ignore */ }
    state.client = null;
    state.config = null;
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
};
