// 自定义消息通道模板（单文件：通道收发 + 界面字段元数据都在这里）。
// 接口约定：
//   module.exports = {
//     id: 'custom',
//     name: 'custom-channel',
//     implemented: true,
//     meta: { title: { 'zh-CN': '...', en: '...' }, hint: { 'zh-CN': '...', en: '...' }, fields: [...] },
//     async start({ onMessage, config, logger }) { ... },
//     async stop() { ... },
//     async send({ conversationId, userId, text, extra }) { ... },
//   }
// 框架会把收到的消息交给通用通道核心，并在每轮完整回答/任务结果完成后调用 send 发送回复。
// 想对接其他平台（企业微信/Telegram 等）：复制 demo_plugins/msg/dingtalk.js 改名并修改即可，无需改核心代码。
const { MessageChannel } = require('./interface.js');

module.exports = Object.assign(new MessageChannel({ name: 'custom-channel', implemented: false }), {
  id: 'custom',
  meta: {
    title: { 'zh-CN': '自定义 JS 消息通道', en: 'Custom JS channel' },
    hint: {
      'zh-CN': '覆盖 demo_plugins/msg/channel.js（或指定自己的 JS）实现 start({ onMessage, config, logger }) 与 send({ conversationId, userId, text, extra })；configJson 可放任意自定义配置。',
      en: 'Override demo_plugins/msg/channel.js (or point to your own JS) implementing start({ onMessage, config, logger }) and send({ conversationId, userId, text, extra }).',
    },
    configJson: true,
    configJsonLabel: { 'zh-CN': '自定义配置（JSON）', en: 'Custom config (JSON)' },
    fields: [],
  },

  async start({ onMessage, config, logger }) {
    // TODO: 在这里实现消息获取（轮询外部 API / 监听 Webhook / 读取队列等），
    // 收到消息后调用：await onMessage({ userId, conversationId, text, extra });
    void onMessage; void config; void logger;
    throw new Error('custom channel not implemented');
  },

  async stop() {
    // TODO: 停止轮询/断开连接，释放资源。
  },

  async send({ conversationId, userId, text, extra }) {
    // TODO: 在这里实现消息发送（调用外部 API / 写入文件 / 发 Webhook 等）。
    void conversationId; void userId; void text; void extra;
    throw new Error('custom channel not implemented');
  },
});
