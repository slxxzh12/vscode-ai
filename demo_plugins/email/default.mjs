// JS邮件插件（发送邮件）：在「消息接入 → 邮件接入」里打开「JS邮件」开关后，
// 所有发信都会先进入这里，按插件 priority 依次执行 send(ctx)。
// ctx 字段：to / subject / content（文本或 Markdown）/ html（富文本 HTML）/ attachments / extra /
//           config（邮件通道配置）/ provider / conversationId / userId
// ctx.sendDefault(opts)：调用默认邮件发送能力（现有 SMTP 配置与 Markdown/富文本渲染），
//   可传 { to, subject, content, html, attachments } 覆盖对应字段；不传则沿用原邮件内容。
// 修改本文件后下一次发信自动生效，无需重启。
const CONFIG = {
  // 可按需修改的示例配置
  prefix: '', // 给邮件标题加前缀
};

export default {
  name: 'email-default',
  priority: 500,

  // 可选：只匹配部分邮件；返回 false 则跳过本插件
  // match(ctx) { return true; },

  async send(ctx) {
    return ctx.sendDefault({
      to: ctx.to,
      subject: CONFIG.prefix ? `${CONFIG.prefix}${ctx.subject || ''}` : ctx.subject,
      content: ctx.content,
      html: ctx.html,
      attachments: ctx.attachments,
    });
  },
};
