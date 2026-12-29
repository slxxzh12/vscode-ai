// 126 邮箱服务商预设
module.exports = {
  id: '126',
  label: { 'zh-CN': '126 邮箱', en: '126 Mail' },
  smtp: { host: 'smtp.126.com', port: 465, secure: true },
  imap: { host: 'imap.126.com', port: 993, secure: true },
  domains: [/^126\.com$/],
};
