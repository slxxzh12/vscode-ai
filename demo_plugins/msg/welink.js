// WeLink 消息通道示例模板（与 dingtalk.js 平级，单文件：收发实现 + 配置解析 + 界面字段元数据都在这里）。
// 当前为未实现模板（implemented: false），不会自动连接；按 WeLink 开放平台机器人 / 群机器人 Webhook 文档
// 实现 start/stop/send 后，把 implemented 改为 true 即可（核心通道代码无需改动）。
// 配置字段可按实际需要修改 meta.fields 与 resolveConfig；环境变量示例：
//   DEVFLOW_WELINK_CLIENT_ID / DEVFLOW_WELINK_CLIENT_SECRET / DEVFLOW_WELINK_WEBHOOK_URL
const { MessageChannel } = require('./interface.js');

const clean = (v, max = 500) => String(v == null ? '' : v).trim().slice(0, max);

function resolveConfig({ storedConfig = {}, storedEnabled = false, enabledByUser = false } = {}) {
  const cfg = storedConfig && typeof storedConfig === 'object' && !Array.isArray(storedConfig) ? storedConfig : {};
  const envId = clean(process.env.DEVFLOW_WELINK_CLIENT_ID || '');
  const envSecret = clean(process.env.DEVFLOW_WELINK_CLIENT_SECRET || '', 500);
  const envWebhook = clean(process.env.DEVFLOW_WELINK_WEBHOOK_URL || '', 2000);
  const clientId = envId || clean(cfg.clientId || '');
  const clientSecret = envSecret || clean(cfg.clientSecret || '', 500);
  const webhookUrl = envWebhook || clean(cfg.webhookUrl || '', 2000);
  const hasCreds = !!(clientId && clientSecret) || !!webhookUrl;
  const enabled = hasCreds && (enabledByUser ? !!storedEnabled : true);
  return {
    config: { ...cfg, clientId, clientSecret, webhookUrl },
    enabled,
    meta: { envOverride: !!(envId || envSecret || envWebhook) },
  };
}

module.exports = Object.assign(new MessageChannel({ name: 'welink', implemented: false }), {
  id: 'welink',
  meta: {
    title: { 'zh-CN': 'WeLink 接入', en: 'WeLink' },
    hint: {
      'zh-CN': '示例通道模板（与钉钉同级）：可按 WeLink 开放平台应用机器人（Client ID/Secret）或群机器人 Webhook 接入；当前未实现，启用后不会连接，复制/修改本文件实现 start/send 并设 implemented=true 即可。',
      en: 'Example channel template (same level as DingTalk): integrate through WeLink Open Platform app bot (Client ID/Secret) or group bot Webhook; currently not implemented, so it will not connect when enabled. Edit start/send in this file and set implemented=true to enable.',
    },
    fields: [
      {
        key: 'clientId',
        label: { 'zh-CN': 'Client ID / AppKey', en: 'Client ID / AppKey' },
        placeholder: { 'zh-CN': 'WeLink 应用 Client ID', en: 'WeLink app Client ID' },
        dataField: 'wl-client-id',
      },
      {
        key: 'clientSecret',
        label: { 'zh-CN': 'Client Secret / AppSecret', en: 'Client Secret / AppSecret' },
        placeholder: { 'zh-CN': 'WeLink 应用 Client Secret', en: 'WeLink app Client Secret' },
        dataField: 'wl-client-secret',
        secret: true,
      },
      {
        key: 'webhookUrl',
        label: { 'zh-CN': '群机器人 Webhook（可选）', en: 'Group bot Webhook (optional)' },
        placeholder: { 'zh-CN': 'https://...', en: 'https://...' },
        dataField: 'wl-webhook-url',
      },
    ],
  },
  resolveConfig,

  async start({ onMessage, config, logger }) {
    // TODO: 按 WeLink 文档实现消息接收（轮询/回调/长连接），收到消息后调用：
    // await onMessage({ userId, conversationId, text, extra });
    void onMessage; void config; void logger;
    throw new Error('welink channel not implemented');
  },

  async stop() {
    // TODO: 停止连接/轮询并释放资源。
  },

  async send({ conversationId, userId, text, extra }) {
    // TODO: 按 WeLink 文档实现消息发送（调用开放平台 API / 群机器人 Webhook）。
    void conversationId; void userId; void text; void extra;
    throw new Error('welink channel not implemented');
  },
});
