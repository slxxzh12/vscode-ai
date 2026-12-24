// 自定义消息通道模板（可覆盖本文件实现自己的消息获取与发送能力）。
// 接口约定：
//   module.exports = {
//     name: 'custom-channel',
//     implemented: true,
//     async start({ onMessage, config, logger }) { ... },
//     async stop() { ... },
//     async send({ conversationId, userId, text, extra }) { ... },
//   }
// 框架会把收到的消息交给 handleIncoming，并在每轮完整回答/任务结果完成后调用 send 发送回复。
module.exports = {
  name: 'custom-channel',
  implemented: false,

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
};
