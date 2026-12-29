// 163 邮箱服务商预设
module.exports = {
  id: '163',
  label: { 'zh-CN': '163 邮箱', en: '163 Mail' },
  smtp: { host: 'smtp.163.com', port: 465, secure: true },
  imap: { host: 'imap.163.com', port: 993, secure: true },
  domains: [/^(163|yeah)\.(com|net)$/],
};
