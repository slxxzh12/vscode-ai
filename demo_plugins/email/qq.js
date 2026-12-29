// QQ 邮箱服务商预设
module.exports = {
  id: 'qq',
  label: { 'zh-CN': 'QQ 邮箱', en: 'QQ Mail' },
  smtp: { host: 'smtp.qq.com', port: 465, secure: true },
  imap: { host: 'imap.qq.com', port: 993, secure: true },
  domains: [/^(qq|foxmail|vip\.qq)\.com$/],
};
