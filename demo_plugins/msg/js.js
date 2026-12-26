// 本机 JS/HTTP 接口通道（默认已连通、无需任何配置）。
// 通过界面测试输入或 POST /api/channels/js/message 下发指令，交给默认 Agent
// （当前默认启动 Agent + 当前默认工作目录）处理，按 JSON 契约 {"status":"ok|failed","reply":"..."} 返回。
const { MessageChannel } = require('./interface.js');

class JsChannel extends MessageChannel {
  constructor() {
    super({ name: 'js', implemented: true });
    this.id = 'js';
    this.running = false;
    this.meta = {
      title: { 'zh-CN': 'JS 接口接入', en: 'JS interface' },
      hint: {
        'zh-CN': '本机 JS/HTTP 接口通道，默认已连通、无需配置。在下方测试输入或向本机 POST /api/channels/js/message 发送指令，会交给默认 Agent（当前默认启动 Agent + 当前默认工作目录）处理，并按 {"status":"ok|failed","reply":"..."} 返回 JSON。',
        en: 'Local JS/HTTP interface channel, enabled by default with no config. Send instructions from the test box below or POST to /api/channels/js/message on localhost; the default agent (current default agent + work directory) handles it and returns JSON {"status":"ok|failed","reply":"..."}.',
      },
      fields: [],
    };
  }

  // 默认启用；用户在界面显式关闭后按保存值生效
  resolveConfig({ storedEnabled = false, enabledByUser = false } = {}) {
    return {
      config: {},
      enabled: enabledByUser ? !!storedEnabled : true,
      meta: { builtin: true },
    };
  }

  async start() {
    this.running = true;
  }

  async stop() {
    this.running = false;
  }

  // JS 通道的回复由调用方按 JSON 契约同步返回，无需推送到外部平台
  async send() {}
}

module.exports = new JsChannel();
