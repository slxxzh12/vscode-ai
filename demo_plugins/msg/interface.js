// 消息通道接口：所有通道实现（钉钉、自定义等）都继承 MessageChannel。
// 核心通道代码（server/channels）只通过 interface 使用通道，不感知具体厂商；
// 新增通道时继承本类并实现 start/stop/send 即可。
//
// 入站消息（onMessage 参数）: { userId, conversationId, text, extra }
// 出站消息（send 参数）:       { conversationId, userId, text, extra }
// start 上下文:                 { config, logger, onMessage }
class MessageChannel {
  constructor({ name = '', implemented = true } = {}) {
    this.name = name;
    this.implemented = implemented;
  }

  // 启动通道并持续把收到的消息交给 ctx.onMessage(msg)；失败直接 throw，由核心记录并展示错误
  async start(_ctx) {
    throw new Error(`${this.name || 'channel'} start() not implemented`);
  }

  // 停止通道并释放资源（重复调用应安全）
  async stop() {}

  // 发送一条消息；失败直接 throw
  async send(_msg) {
    throw new Error(`${this.name || 'channel'} send() not implemented`);
  }
}

module.exports = { MessageChannel };
