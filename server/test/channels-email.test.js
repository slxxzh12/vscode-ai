import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { EventEmitter } from 'node:events';
import { Readable } from 'node:stream';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';
import { simpleParser } from 'mailparser';
import { createChannelStore } from '../channels/store.js';
import { createChannels } from '../channels/core.js';
import { createChannelsMount } from '../channels/mount.js';
import { setLocale } from '../i18n.js';

setLocale('zh-CN');
process.env.DEVFLOW_DINGTALK_CONFIG_FILE = path.join(os.tmpdir(), `df-no-dingtalk-${process.pid}.ini`);
process.env.DEVFLOW_WEIXIN_CONFIG_FILE = path.join(os.tmpdir(), `df-no-weixin-${process.pid}.ini`);
process.env.DEVFLOW_EMAIL_CONFIG_FILE = path.join(os.tmpdir(), `df-no-email-${process.pid}.ini`);
delete process.env.DEVFLOW_EMAIL_USER;
delete process.env.DEVFLOW_EMAIL_AUTH_CODE;

const requireCjs = createRequire(import.meta.url);
const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');
const emailPlugin = requireCjs(path.join(ROOT, 'demo_plugins', 'msg', 'email.js'));
const tmp = (prefix = 'ch-email-') => fs.mkdtempSync(path.join(os.tmpdir(), prefix));
const wait = (ms) => new Promise((r) => setTimeout(r, ms));

test('email 插件：服务商预设与自动识别（QQ / 163 / 126）', () => {
  const missing = path.join(tmp(), 'missing.ini');
  const resolve = (storedConfig, enabled = true) => emailPlugin.resolveConfig({
    storedConfig, storedEnabled: enabled, enabledByUser: enabled, root: tmp(), envFile: missing,
  });
  const { resolveMailConfig } = emailPlugin.internals;
  const qq = resolve({ provider: 'qq', mailbox: 'a@qq.com', authCode: 'code' });
  assert.equal(qq.enabled, true);
  assert.equal(qq.config.provider, 'qq');
  const qqCfg = resolveMailConfig(qq.config);
  assert.equal(qqCfg.smtpHost, 'smtp.qq.com');
  assert.equal(qqCfg.smtpPort, 465);
  assert.equal(qqCfg.smtpSecure, true);
  assert.equal(qqCfg.imapHost, 'imap.qq.com');
  assert.equal(qqCfg.imapPort, 993);
  assert.equal(qqCfg.imapSecure, true);

  const netease = resolve({ provider: '163', mailbox: 'a@163.com', authCode: 'code' });
  assert.equal(netease.enabled, true);
  assert.equal(netease.config.provider, '163');
  const neteaseCfg = resolveMailConfig(netease.config);
  assert.equal(neteaseCfg.provider, '163');
  assert.equal(neteaseCfg.smtpHost, 'smtp.163.com');
  assert.equal(neteaseCfg.smtpPort, 465);
  assert.equal(neteaseCfg.smtpSecure, true);
  assert.equal(neteaseCfg.imapHost, 'imap.163.com');
  assert.equal(neteaseCfg.imapPort, 993);
  assert.equal(neteaseCfg.imapSecure, true);

  const mail126 = resolve({ provider: '126', mailbox: 'a@126.com', authCode: 'code' });
  const mail126Cfg = resolveMailConfig(mail126.config);
  assert.equal(mail126Cfg.provider, '126');
  assert.equal(mail126Cfg.smtpHost, 'smtp.126.com');
  assert.equal(mail126Cfg.smtpPort, 465);
  assert.equal(mail126Cfg.imapHost, 'imap.126.com');
  assert.equal(mail126Cfg.imapPort, 993);

  // 未显式选择服务商时按邮箱域名自动识别
  const inferred163 = resolve({ mailbox: 'b@163.com', authCode: 'code' });
  assert.equal(inferred163.config.provider, '163');
  assert.equal(resolveMailConfig(inferred163.config).smtpHost, 'smtp.163.com');
  const inferred126 = resolve({ mailbox: 'b@126.com', authCode: 'code' });
  assert.equal(inferred126.config.provider, '126');
  assert.equal(resolveMailConfig(inferred126.config).imapHost, 'imap.126.com');
  const inferredAny = resolve({ mailbox: 'b@example.com', authCode: 'code' });
  assert.equal(inferredAny.config.provider, 'qq');

  // 自定义主机/端口可覆盖服务商默认值
  const custom = resolve({ provider: 'qq', mailbox: 'a@qq.com', authCode: 'code', smtpHost: 'smtp.example.com', smtpPort: '2525', imapHost: 'imap.example.com', imapPort: '1993' });
  const customCfg = resolveMailConfig(custom.config);
  assert.equal(customCfg.smtpHost, 'smtp.example.com');
  assert.equal(customCfg.smtpPort, 2525);
  assert.equal(customCfg.imapHost, 'imap.example.com');
  assert.equal(customCfg.imapPort, 1993);

  const noCreds = resolve({ provider: 'qq' }, false);
  assert.equal(noCreds.enabled, false);
  assert.equal(emailPlugin.isConfigured(noCreds.config), false);
});

test('邮件配置在消息接入（channel store）中可见：服务商下拉、授权码为密码项且脱敏保存', () => {
  const dir = tmp();
  const missing = path.join(tmp(), 'missing.ini');
  const store = createChannelStore({ dir, root: ROOT, envFile: missing, logger: { info() {}, warn() {} } });
  const pub = store.publicConfig();
  assert.ok(pub.channels.some((c) => c.id === 'email'), '应自动发现 demo_plugins/msg/email.js');
  const email = pub.channels.find((c) => c.id === 'email');
  assert.equal(email.enabled, false);
  const authField = (email.fields || []).find((f) => f.key === 'authCode');
  assert.ok(authField && authField.secret === true, '授权码字段应为密码项');
  const providerField = (email.fields || []).find((f) => f.key === 'provider');
  assert.ok(providerField && providerField.secret !== true, '服务商字段应为下拉项');
  assert.deepEqual((providerField.options || []).map((o) => o.value), ['qq', '163', '126']);
  assert.deepEqual((email.fields || []).map((f) => f.key), ['provider', 'legacyProvider', 'qqMailbox', 'qqAuthCode', '163Mailbox', '163AuthCode', '126Mailbox', '126AuthCode', 'mailbox', 'authCode']);
  assert.equal(email.hasTest, true);

  store.update({ email: { enabled: true, config: { mailbox: 'me@qq.com', authCode: 'app-secret' } } });
  const after = store.publicConfig().channels.find((c) => c.id === 'email');
  assert.equal(after.enabled, true);
  assert.equal(after.config.authCode, undefined, '授权码不应回传前端');
  assert.equal(after.secretsSet.authCode, true);
  assert.equal(after.config.provider, 'qq');
  assert.equal(after.config.smtpHost, undefined, '默认主机不写回界面配置');
  const mailCfg = emailPlugin.internals.resolveMailConfig(store.effectiveChannel('email').config);
  assert.equal(mailCfg.smtpHost, 'smtp.qq.com');
  assert.equal(mailCfg.imapHost, 'imap.qq.com');
  assert.equal(store.effectiveChannel('email').config.authCode, 'app-secret');
  // 再次保存空授权码不覆盖已保存值
  store.update({ email: { enabled: true, config: { provider: '163', mailbox: 'me@163.com', authCode: '' } } });
  assert.equal(store.effectiveChannel('email').config.authCode, 'app-secret');
  const mailCfg163 = emailPlugin.internals.resolveMailConfig(store.effectiveChannel('email').config);
  assert.equal(mailCfg163.provider, '163');
  assert.equal(mailCfg163.smtpHost, 'smtp.163.com');
  assert.equal(mailCfg163.imapHost, 'imap.163.com');

  // 多服务商页签：各服务商独立保存邮箱/授权码，默认服务商决定实际发信账号
  store.update({
    email: {
      enabled: true,
      config: {
        provider: '163',
        qqMailbox: 'q@qq.com', qqAuthCode: 'qq-secret',
        '163Mailbox': 'n@163.com', '163AuthCode': '163-secret',
      },
    },
  });
  const multi = store.publicConfig().channels.find((c) => c.id === 'email');
  assert.equal(multi.config.qqAuthCode, undefined, 'QQ 授权码不应回传前端');
  assert.equal(multi.config['163AuthCode'], undefined, '163 授权码不应回传前端');
  assert.equal(multi.secretsSet.qqAuthCode, true);
  assert.equal(multi.secretsSet['163AuthCode'], true);
  let eff = store.effectiveChannel('email').config;
  assert.equal(eff.provider, '163');
  assert.equal(eff.mailbox, 'n@163.com');
  assert.equal(eff.authCode, '163-secret');
  store.update({ email: { enabled: true, config: { provider: 'qq' } } });
  eff = store.effectiveChannel('email').config;
  assert.equal(eff.provider, 'qq');
  assert.equal(eff.mailbox, 'q@qq.com');
  assert.equal(eff.authCode, 'qq-secret');
});

test('email 插件：send 生成 HTML、cid 内嵌本地图片、附件、线程头', async () => {
  const dir = tmp();
  const img = path.join(dir, 'chart.png');
  const pdf = path.join(dir, 'report.pdf');
  fs.writeFileSync(img, Buffer.from('fake-png-bytes'));
  fs.writeFileSync(pdf, Buffer.from('fake-pdf-bytes'));
  const oldConfig = emailPlugin.config;
  const oldWatch = emailPlugin.watchCtx;
  const oldCreate = emailPlugin.createTransport;
  const sent = [];
  try {
    emailPlugin.watchCtx = null;
    emailPlugin.config = { provider: 'qq', mailbox: 'bot@qq.com', authCode: 'auth-code' };
    emailPlugin.createTransport = () => ({ sendMail: async (mail) => { sent.push(mail); return { ok: true }; } });
    await emailPlugin.send({
      conversationId: 'user@example.com',
      userId: 'user@example.com',
      text: `# 报告标题\n\n正文内容\n\n![图表](<${img}>)`,
      extra: { subject: '本周报告', messageId: '<m2@example.com>', references: ['<m1@example.com>'] },
      attachments: [pdf],
    });
    assert.equal(sent.length, 1);
    const mail = sent[0];
    assert.equal(mail.to, 'user@example.com');
    assert.equal(mail.from.address, 'bot@qq.com');
    assert.equal(mail.subject, 'Re: 本周报告');
    assert.equal(mail.inReplyTo, '<m2@example.com>');
    assert.ok(String(mail.references).includes('<m1@example.com>'));
    assert.ok(String(mail.references).includes('<m2@example.com>'));
    assert.equal(mail.headers['X-DevFlow-Bot'], '1');
    assert.match(mail.html, /cid:df-img-/);
    assert.match(mail.html, /<h1>报告标题<\/h1>/);
    const inline = (mail.attachments || []).find((a) => a.cid);
    assert.ok(inline && inline.path === img, '本地图片应作为 cid 内嵌附件');
    const file = (mail.attachments || []).find((a) => !a.cid);
    assert.ok(file && file.path === pdf && file.filename === 'report.pdf');
    assert.ok(mail.text.includes('# 报告标题'));

    await assert.rejects(
      () => emailPlugin.send({ conversationId: 'not-an-email', userId: '', text: 'hi' }),
      /recipient/,
    );
  } finally {
    emailPlugin.config = oldConfig;
    emailPlugin.watchCtx = oldWatch;
    emailPlugin.createTransport = oldCreate;
  }
});

test('email 插件：extra.html 富文本直接作为 HTML 正文发送', async () => {
  const oldConfig = emailPlugin.config;
  const oldWatch = emailPlugin.watchCtx;
  const oldCreate = emailPlugin.createTransport;
  const sent = [];
  try {
    emailPlugin.watchCtx = null;
    emailPlugin.config = { provider: 'qq', mailbox: 'bot@qq.com', authCode: 'auth-code' };
    emailPlugin.createTransport = () => ({ sendMail: async (mail) => { sent.push(mail); return { ok: true }; } });
    await emailPlugin.send({
      conversationId: 'user@example.com',
      userId: 'user@example.com',
      text: '',
      extra: { subject: '富文本报告', html: '<h2>报告</h2><p>Hello <b>world</b></p><script>bad()</script>' },
    });
    assert.equal(sent.length, 1);
    const mail = sent[0];
    assert.equal(mail.subject, 'Re: 富文本报告');
    assert.match(mail.html, /<h2>报告<\/h2>/);
    assert.match(mail.html, /<b>world<\/b>/);
    assert.doesNotMatch(mail.html, /<script/i);
    assert.ok(mail.text.includes('报告') && mail.text.includes('world'));
  } finally {
    emailPlugin.config = oldConfig;
    emailPlugin.watchCtx = oldWatch;
    emailPlugin.createTransport = oldCreate;
  }
});

test('email 插件：WeLink 发送渠道配置解析与 welink-cli mail send 命令', async () => {
  const dir = tmp();
  const missing = path.join(dir, 'missing.ini');
  const resolved = emailPlugin.resolveConfig({
    storedConfig: { sendVia: 'welink', welinkCliPath: 'my-welink-cli' },
    storedEnabled: true,
    enabledByUser: true,
    root: dir,
    envFile: missing,
  });
  assert.equal(resolved.enabled, true);
  assert.equal(resolved.config.sendVia, 'welink');
  assert.equal(resolved.config.welinkCliPath, 'my-welink-cli');
  assert.equal(emailPlugin.isConfigured(resolved.config), true);
  assert.equal(emailPlugin.isConfigured({ sendVia: 'smtp' }), false);

  const { buildWelinkMailArgs, resolveWelinkCliPath, resolveMailConfig } = emailPlugin.internals;
  assert.equal(resolveMailConfig({ sendVia: 'welink' }).sendVia, 'welink');
  assert.equal(resolveMailConfig({}).sendVia, 'smtp');
  assert.equal(resolveWelinkCliPath({ welinkCliPath: 'C:/bin/welink-cli' }, dir), 'C:/bin/welink-cli');
  assert.deepEqual(
    buildWelinkMailArgs({ to: 'test@a.com', subject: '标题', body: '内容', attachments: ['C:/tmp/1.pdf'] }),
    ['mail', 'send', '--to', 'test@a.com', '--subject', '标题', '--body', '内容', '--attachment', 'C:/tmp/1.pdf'],
  );

  const pdf = path.join(dir, '1.pdf');
  fs.writeFileSync(pdf, 'pdf-bytes');
  const oldConfig = emailPlugin.config;
  const oldWatch = emailPlugin.watchCtx;
  const oldRun = emailPlugin.runWelinkCli;
  const calls = [];
  try {
    emailPlugin.watchCtx = null;
    emailPlugin.config = { sendVia: 'welink', welinkCliPath: 'my-welink-cli' };
    emailPlugin.runWelinkCli = async (args, opts) => { calls.push({ args, opts }); return { stdout: 'ok', stderr: '' }; };
    await emailPlugin.send({
      conversationId: 'test@a.com',
      userId: '',
      text: '内容',
      extra: { subject: '标题' },
      attachments: [pdf],
    });
    assert.equal(calls.length, 1);
    assert.deepEqual(calls[0].args, ['mail', 'send', '--to', 'test@a.com', '--subject', '标题', '--body', '内容', '--attachment', pdf]);
    assert.equal(calls[0].opts.cliPath, 'my-welink-cli');

    await emailPlugin.send({
      conversationId: 'test@a.com',
      userId: '',
      text: '',
      extra: { subject: '富文本', html: '<p>你好 <b>世界</b></p>' },
    });
    assert.equal(calls.length, 2);
    assert.equal(calls[1].args[2], '--to');
    assert.equal(calls[1].args[3], 'test@a.com');
    assert.equal(calls[1].args[4], '--subject');
    assert.equal(calls[1].args[5], '富文本');
    assert.equal(calls[1].args[6], '--body');
    assert.ok(calls[1].args[7].includes('你好') && calls[1].args[7].includes('世界'));
  } finally {
    emailPlugin.config = oldConfig;
    emailPlugin.watchCtx = oldWatch;
    emailPlugin.runWelinkCli = oldRun;
  }
});

test('email 插件：HTML 转换、引用裁剪等纯函数', () => {
  const { htmlToText, stripQuotedReply, normalizeRefs } = emailPlugin.internals;
  const text = htmlToText('<style>x{}</style><p>Hello <b>world</b></p><div>第二行</div>');
  assert.ok(text.includes('Hello') && text.includes('world') && text.includes('第二行'));
  assert.ok(!text.includes('<'));
  assert.equal(stripQuotedReply('我的回答\n\n在 2026年1月1日 某人 写道：\n> 旧内容'), '我的回答');
  assert.equal(stripQuotedReply('我的回答\n\nOn Mon, Jan 1, X wrote:\n> old'), '我的回答');
  assert.deepEqual(normalizeRefs('<a@x> <b@x>'), ['<a@x>', '<b@x>']);
});

test('email 插件：解析入站邮件（发件人、线程、正文、附件落盘），忽略自身/机器人/自动回复', async () => {
  const config = { provider: 'qq', mailbox: 'bot@qq.com', authCode: 'code' };
  const dir = tmp();
  const raw = [
    'From: Alice <alice@example.com>',
    'To: bot@qq.com',
    'Subject: 图片请查收',
    'Message-ID: <m2@example.com>',
    'In-Reply-To: <m1@example.com>',
    'References: <m0@example.com> <m1@example.com>',
    'MIME-Version: 1.0',
    'Content-Type: multipart/mixed; boundary="B1"',
    '',
    '--B1',
    'Content-Type: text/plain; charset=utf-8',
    '',
    '请看附件',
    '',
    '--B1',
    'Content-Type: image/png; name="a.png"',
    'Content-Disposition: attachment; filename="a.png"',
    'Content-Transfer-Encoding: base64',
    '',
    'aGVsbG8=',
    '',
    '--B1--',
    '',
  ].join('\r\n');
  const parsed = await simpleParser(raw);
  const built = await emailPlugin.buildIncomingMessage(parsed, config, { dir });
  assert.ok(built && built.msg);
  const msg = built.msg;
  assert.equal(msg.userId, 'alice@example.com');
  assert.equal(msg.conversationId, 'alice@example.com');
  assert.equal(msg.text, '请看附件');
  assert.equal(msg.extra.subject, '图片请查收');
  assert.equal(msg.extra.messageId, '<m2@example.com>');
  assert.equal(msg.extra.inReplyTo, '<m1@example.com>');
  assert.deepEqual(msg.extra.references, ['<m0@example.com>', '<m1@example.com>']);
  assert.equal(msg.extra.chatName, 'Alice');
  assert.equal(msg.extra.attachments.length, 1);
  assert.equal(msg.extra.attachments[0].kind, 'image');
  assert.equal(msg.extra.attachments[0].mime, 'image/png');
  assert.ok(fs.existsSync(msg.extra.attachments[0].path));
  assert.equal(fs.readFileSync(msg.extra.attachments[0].path, 'utf8'), 'hello');
  assert.ok(msg.extra.attachments[0].path.startsWith(path.join(dir, 'inbox', 'email')));

  // 自己发给自己的回环
  const selfRaw = 'From: bot@qq.com\r\nTo: bot@qq.com\r\nSubject: hi\r\n\r\nhello';
  assert.equal((await emailPlugin.buildIncomingMessage(await simpleParser(selfRaw), config, { dir })).skip, 'self');
  // 带机器人标记头的邮件
  const botRaw = 'From: other@example.com\r\nTo: bot@qq.com\r\nX-DevFlow-Bot: 1\r\nSubject: hi\r\n\r\nhello';
  assert.equal((await emailPlugin.buildIncomingMessage(await simpleParser(botRaw), config, { dir })).skip, 'bot-header');
  // 自动回复
  const autoRaw = 'From: other@example.com\r\nTo: bot@qq.com\r\nAuto-Submitted: auto-replied\r\nSubject: hi\r\n\r\naway';
  assert.equal((await emailPlugin.buildIncomingMessage(await simpleParser(autoRaw), config, { dir })).skip, 'auto-submitted');
  // 仅 HTML 正文转为纯文本
  const htmlRaw = 'From: other@example.com\r\nTo: bot@qq.com\r\nSubject: html\r\nMIME-Version: 1.0\r\nContent-Type: text/html; charset=utf-8\r\n\r\n<p>Hello <b>world</b></p>';
  const htmlBuilt = await emailPlugin.buildIncomingMessage(await simpleParser(htmlRaw), config, { dir });
  assert.ok(htmlBuilt.msg && htmlBuilt.msg.text.includes('Hello') && htmlBuilt.msg.text.includes('world'));
});

class FakeSessionManager extends EventEmitter {
  constructor() {
    super();
    this.sessions = new Map();
    this.writes = [];
    this.n = 0;
    this.reply = { status: 'ok', reply: 'ok' };
  }
  async create(opts = {}) {
    const s = { id: `s${++this.n}`, alive: true, ...opts };
    this.sessions.set(s.id, s);
    return s;
  }
  get(id) { return this.sessions.get(id) || null; }
  write(id, data) {
    this.writes.push({ id, data: String(data) });
    const s = this.sessions.get(id);
    if (!s) return false;
    const m = String(data).match(/DF_DONE[:：]\\?"[、,，]\\?"([0-9a-f]+)/);
    if (m) {
      const idPart = m[1];
      const startTok = `DFREPLYSTART${idPart}`;
      const endTok = `DFREPLYEND${idPart}`;
      const marker = `DF_DONE:${idPart}:0`;
      setTimeout(() => this.emit('data', s, `${startTok}\r\n`), 5);
      setTimeout(() => this.emit('data', s, `${JSON.stringify(this.reply)}\r\n${endTok}\r\n${marker}\r\n`), 20);
    }
    return true;
  }
  kill(id) {
    const s = this.sessions.get(id);
    if (s) s.alive = false;
    this.sessions.delete(id);
    return true;
  }
}

function writeFakeEmailPlugin(root) {
  const pluginDir = path.join(root, 'demo_plugins', 'msg');
  fs.mkdirSync(pluginDir, { recursive: true });
  fs.writeFileSync(path.join(pluginDir, 'email.js'), `module.exports = {
  id: 'email', name: 'email', implemented: true,
  capabilities: { noSplit: true, noProgress: true, noStartupNotice: true, attachments: true },
  meta: { title: { 'zh-CN': '邮件接入', en: 'Email' }, hint: '', fields: [] },
  async start(ctx) { globalThis.__emailCtx = ctx; },
  async stop() {},
  async send(msg) { if (!globalThis.__emailSent) globalThis.__emailSent = []; globalThis.__emailSent.push(msg); },
};`, 'utf8');
}

test('channels core + email 能力：不切段、入站附件注入 prompt、回复附件透传、agentSend 使用标题与正文', async () => {
  const root = tmp();
  const dir = tmp();
  const projectRoot = tmp();
  writeFakeEmailPlugin(root);
  globalThis.__emailSent = [];
  delete globalThis.__emailCtx;
  const img = path.join(tmp(), 'in.png');
  const att = path.join(tmp(), 'out.pdf');
  fs.writeFileSync(img, Buffer.from('img'));
  fs.writeFileSync(att, Buffer.from('pdf'));
  const longReply = 'L'.repeat(4200);
  const sm = new FakeSessionManager();
  sm.reply = { status: 'ok', reply: longReply, attachments: [att] };
  const projects = { listProjects: () => [{ id: 'p1', name: 'P1', root: projectRoot, exists: true }] };
  const core = createChannels({
    dir, root, sessionManager: sm, projects,
    logger: { info() {}, warn() {} }, launchDelayMs: 0, turnIdleMs: 500, enableChannelGateway: false,
  });
  try {
    await core.updateConfig({
      accessMode: 'all',
      bindings: [{ channel: 'email', userId: 'alice@example.com', projectId: 'p1' }],
      email: { enabled: true, config: {} },
    });
    await core.start();
    assert.equal(core.status().channels.email.running, true);
    // 启动上下文应带上数据目录 dir
    assert.ok(globalThis.__emailCtx && globalThis.__emailCtx.dir === dir);

    // 仅带附件、无正文的入站消息也应处理，并把附件本地路径写进 prompt
    const r = await core.simulateIncoming('email', {
      userId: 'alice@example.com',
      conversationId: 'alice@example.com',
      text: '',
      extra: { msgId: 'm-in-1', subject: '请分析', attachments: [{ kind: 'image', name: 'in.png', path: img, mime: 'image/png', size: 3 }] },
    }, { forward: true });
    assert.ok(sm.writes.some((w) => String(w.data).includes(img)), 'prompt 应包含附件本地路径');
    assert.ok(sm.writes.some((w) => String(w.data).includes('附件')), 'prompt 应说明随消息发送的附件');
    // 长回复不按 3500 字切段，且回复 JSON 里的 attachments 透传给通道
    assert.equal(r.replies.length, 1);
    assert.equal(r.replies[0].text, longReply);
    assert.equal(globalThis.__emailSent.length, 1);
    const sent = globalThis.__emailSent[0];
    assert.equal(sent.text, longReply);
    assert.equal(sent.conversationId, 'alice@example.com');
    assert.equal(sent.extra.msgId, 'm-in-1');
    assert.deepEqual(sent.attachments, [{ path: att }]);

    // agentSend：用当前会话 token 发送文件，标题作为邮件主题、正文作为邮件正文、附件为本地路径
    const sess = [...sm.sessions.values()][0];
    const token = sess && sess.env && sess.env.DEVFLOW_CHANNEL_TOKEN;
    assert.ok(token, '会话环境应注入通道 token');
    const out = await core.agentSend({ token, title: '文件标题', body: '文件正文', attachments: [att] });
    assert.deepEqual(out, { ok: true, channel: 'email', conversationId: 'alice@example.com', attachments: 1 });
    const last = globalThis.__emailSent.at(-1);
    assert.equal(last.text, '文件正文');
    assert.equal(last.extra.subject, '文件标题');
    assert.equal(last.conversationId, 'alice@example.com');
    assert.deepEqual(last.attachments, [{ path: att }]);
    assert.equal((await core.agentSend({ token: 'bad', title: 'x' })).error, 'bad-token');
    assert.equal((await core.agentSend({ token, title: '', body: '', attachments: [] })).error, 'empty-message');
  } finally {
    await core.stop();
    delete globalThis.__emailSent;
    delete globalThis.__emailCtx;
  }
});

test('channels core：Agent 返回 type=email 的 JSON 时由服务端解析并调用邮件发送（图片/标题/内容）', async () => {
  const root = tmp();
  const dir = tmp();
  const projectRoot = tmp();
  const pluginDir = path.join(root, 'demo_plugins', 'msg');
  fs.mkdirSync(pluginDir, { recursive: true });
  for (const f of ['js.js', 'interface.js', '_base.js']) {
    fs.copyFileSync(path.join(ROOT, 'demo_plugins', 'msg', f), path.join(pluginDir, f));
  }
  writeFakeEmailPlugin(root);
  globalThis.__emailSent = [];
  const img = path.join(tmp(), 'report.png');
  const att = path.join(tmp(), 'extra.pdf');
  fs.writeFileSync(img, 'png-bytes');
  fs.writeFileSync(att, 'pdf-bytes');
  const sm = new FakeSessionManager();
  sm.reply = {
    status: 'ok', reply: '邮件已发送', type: 'email',
    image: img, title: '周报', content: '## 周报\n正文', attachments: [att],
  };
  const agents = [{ id: 'a1', name: 'Alpha', cmd: 'agent-one' }];
  const core = createChannels({
    dir, root, sessionManager: sm,
    projects: { listProjects: () => [{ id: 'p1', name: 'P1', root: projectRoot, exists: true }] },
    resolveAgent: () => agents[0], listAgents: () => agents,
    logger: { info() {}, warn() {} }, launchDelayMs: 0, turnIdleMs: 500, enableChannelGateway: false,
  });
  try {
    await core.updateConfig({
      accessMode: 'all', workDir: projectRoot, defaultAgent: 'a1',
      bindings: [{ channel: 'email', userId: 'alice@example.com', projectId: 'p1' }],
      email: { enabled: true, config: { recipient: 'boss@example.com' } },
    });
    await core.start();
    const r = await core.jsRequest({ text: '把周报发我邮箱' });
    assert.equal(r.status, 'ok');
    assert.equal(r.reply, '邮件已发送');
    assert.equal(globalThis.__emailSent.length, 1);
    const sent = globalThis.__emailSent[0];
    assert.equal(sent.conversationId, 'boss@example.com');
    assert.equal(sent.extra.subject, '周报');
    assert.ok(sent.text.includes('## 周报'));
    assert.ok(sent.text.includes(`![周报](<${img}>)`), '图片文件地址应内嵌到邮件正文');
    assert.deepEqual(sent.attachments, [{ path: att }]);

    // 邮件通道自身：直接用 type=email 的标题/正文/图片作为回信，不重复发送
    globalThis.__emailSent = [];
    sm.reply = { status: 'ok', type: 'email', image: img, title: '回信标题', content: '回信正文' };
    const r2 = await core.simulateIncoming('email', {
      userId: 'alice@example.com', conversationId: 'alice@example.com', text: '回复一下', extra: { msgId: 'm-em-1' },
    }, { forward: true });
    assert.equal(r2.replies.length, 1);
    assert.equal(globalThis.__emailSent.length, 1);
    const mail = globalThis.__emailSent[0];
    assert.equal(mail.conversationId, 'alice@example.com');
    assert.equal(mail.extra.subject, '回信标题');
    assert.equal(mail.extra.msgId, 'm-em-1');
    assert.ok(mail.text.includes('回信正文'));
    assert.ok(mail.text.includes(img));
  } finally {
    await core.stop();
    delete globalThis.__emailSent;
  }
});

test('channels core：通道 token 持久化，服务重启后 skill 仍可用旧 token 调用 agentSend', async () => {
  const root = tmp();
  const dir = tmp();
  const projectRoot = tmp();
  writeFakeEmailPlugin(root);
  globalThis.__emailSent = [];
  const att = path.join(tmp(), 'out.pdf');
  fs.writeFileSync(att, 'pdf');
  const sm = new FakeSessionManager();
  const projects = { listProjects: () => [{ id: 'p1', name: 'P1', root: projectRoot, exists: true }] };
  const core1 = createChannels({
    dir, root, sessionManager: sm, projects,
    logger: { info() {}, warn() {} }, launchDelayMs: 0, turnIdleMs: 500, enableChannelGateway: false,
  });
  await core1.updateConfig({
    accessMode: 'all',
    bindings: [{ channel: 'email', userId: 'alice@example.com', projectId: 'p1' }],
    email: { enabled: true, config: {} },
  });
  await core1.start();
  await core1.simulateIncoming('email', { userId: 'alice@example.com', conversationId: 'alice@example.com', text: '你好', extra: { msgId: 'm1' } }, { forward: false });
  const token = [...sm.sessions.values()][0].env.DEVFLOW_CHANNEL_TOKEN;
  assert.ok(token);
  await core1.stop();
  globalThis.__emailSent = [];
  const core2 = createChannels({
    dir, root, logger: { info() {}, warn() {} }, enableChannelGateway: false,
  });
  await core2.start();
  try {
    const out = await core2.agentSend({ token, title: '重启后发送', body: '正文', attachments: [att] });
    assert.equal(out.ok, true);
    assert.equal(globalThis.__emailSent.length, 1);
    assert.equal(globalThis.__emailSent[0].extra.subject, '重启后发送');
    assert.deepEqual(globalThis.__emailSent[0].attachments, [{ path: att }]);
  } finally {
    await core2.stop();
    delete globalThis.__emailSent;
  }
});

test('channels core：开发工作流自验证完成后按邮件配置直接发送结果邮件（含附件）', async () => {
  const root = tmp();
  const dir = tmp();
  const projectRoot = tmp();
  writeFakeEmailPlugin(root);
  globalThis.__emailSent = [];
  const shot = path.join(tmp(), 'verify.png');
  fs.writeFileSync(shot, 'png');
  const core = createChannels({
    dir, root, logger: { info() {}, warn() {} }, launchDelayMs: 0, enableChannelGateway: false,
  });
  try {
    const skipped = await core.sendEmailReport({ title: 't', body: 'b', to: 'a@example.com' });
    assert.equal(skipped.ok, false);
    assert.equal(skipped.skipped, true);
    assert.equal(skipped.reason, 'email-not-configured');

    await core.updateConfig({ email: { enabled: true, config: {} } });
    await core.start();
    const r = await core.sendEmailReport({
      title: '[DevFlow] 自验证完成：US000001', body: '退出条件：全部满足', to: 'a@example.com', attachments: [shot],
    });
    assert.equal(r.ok, true);
    assert.equal(r.to, 'a@example.com');
    assert.equal(globalThis.__emailSent.length, 1);
    const sent = globalThis.__emailSent[0];
    assert.equal(sent.conversationId, 'a@example.com');
    assert.equal(sent.text, '退出条件：全部满足');
    assert.equal(sent.extra.subject, '[DevFlow] 自验证完成：US000001');
    assert.deepEqual(sent.attachments, [{ path: shot }]);
  } finally {
    await core.stop();
    delete globalThis.__emailSent;
  }
});

test('email 能力：未绑定发件人静默跳过，发送按 sendGapMs 节流', async () => {
  const root = tmp();
  const dir = tmp();
  const projectRoot = tmp();
  const pluginDir = path.join(root, 'demo_plugins', 'msg');
  fs.mkdirSync(pluginDir, { recursive: true });
  fs.writeFileSync(path.join(pluginDir, 'email.js'), `module.exports = {
  id: 'email', name: 'email', implemented: true,
  capabilities: { noSplit: true, noProgress: true, noStartupNotice: true, attachments: true, silentUnbound: true, sendGapMs: 60 },
  meta: { title: { 'zh-CN': '邮件接入', en: 'Email' }, hint: '', fields: [] },
  async start(ctx) { globalThis.__emailCtx2 = ctx; },
  async stop() {},
  async send(msg) { if (!globalThis.__emailSent2) globalThis.__emailSent2 = []; globalThis.__emailSent2.push({ msg, ts: Date.now() }); },
};`, 'utf8');
  globalThis.__emailSent2 = [];
  const sm = new FakeSessionManager();
  const projects = { listProjects: () => [{ id: 'p1', name: 'P1', root: projectRoot, exists: true }] };
  const core = createChannels({
    dir, root, sessionManager: sm, projects,
    logger: { info() {}, warn() {} }, launchDelayMs: 0, turnIdleMs: 500, enableChannelGateway: false,
  });
  try {
    await core.updateConfig({
      accessMode: 'all',
      bindings: [{ channel: 'email', userId: 'bound@example.com', projectId: 'p1' }],
      email: { enabled: true, config: {} },
    });
    await core.start();
    const unbound = await core.simulateIncoming('email', {
      userId: 'spam@example.com', conversationId: 'spam@example.com', text: '广告', extra: { msgId: 'm-u1' },
    }, { forward: true });
    assert.equal(unbound.replies.length, 0, '未绑定发件人不应收到回信');
    assert.equal(globalThis.__emailSent2.length, 0);
    await core.simulateIncoming('email', { userId: 'bound@example.com', conversationId: 'bound@example.com', text: 'hi', extra: { msgId: 'm-b1' } }, { forward: true });
    await core.simulateIncoming('email', { userId: 'bound@example.com', conversationId: 'bound@example.com', text: 'hi2', extra: { msgId: 'm-b2' } }, { forward: true });
    assert.equal(globalThis.__emailSent2.length, 2);
    const gap = globalThis.__emailSent2[1].ts - globalThis.__emailSent2[0].ts;
    assert.ok(gap >= 40, `两次发送间隔应被节流（实际 ${gap}ms）`);
  } finally {
    await core.stop();
    delete globalThis.__emailSent2;
    delete globalThis.__emailCtx2;
  }
});

test('email 能力：ignoreIncoming 时不处理任何入站邮件（不建会话、不回信）', async () => {
  const root = tmp();
  const dir = tmp();
  const projectRoot = tmp();
  const pluginDir = path.join(root, 'demo_plugins', 'msg');
  fs.mkdirSync(pluginDir, { recursive: true });
  fs.writeFileSync(path.join(pluginDir, 'email.js'), `module.exports = {
  id: 'email', name: 'email', implemented: true,
  capabilities: { noSplit: true, noProgress: true, noStartupNotice: true, attachments: true, ignoreIncoming: true, silentUnbound: true, sendGapMs: 0 },
  meta: { title: { 'zh-CN': '邮件接入', en: 'Email' }, hint: '', fields: [] },
  async start() {},
  async stop() {},
  async send(msg) { if (!globalThis.__emailSent3) globalThis.__emailSent3 = []; globalThis.__emailSent3.push(msg); },
};`, 'utf8');
  globalThis.__emailSent3 = [];
  const sm = new FakeSessionManager();
  const projects = { listProjects: () => [{ id: 'p1', name: 'P1', root: projectRoot, exists: true }] };
  const core = createChannels({
    dir, root, sessionManager: sm, projects,
    logger: { info() {}, warn() {} }, launchDelayMs: 0, turnIdleMs: 500, enableChannelGateway: false,
  });
  try {
    await core.updateConfig({
      accessMode: 'all',
      bindings: [{ channel: 'email', userId: 'bound@example.com', projectId: 'p1' }],
      email: { enabled: true, config: {} },
    });
    await core.start();
    const r = await core.simulateIncoming('email', {
      userId: 'bound@example.com', conversationId: 'bound@example.com', text: '随便什么内容', extra: { msgId: 'm-ig1' },
    }, { forward: true });
    assert.equal(r.replies.length, 0, '不应回复任何入站邮件');
    assert.equal(globalThis.__emailSent3.length, 0);
    assert.equal(sm.writes.length, 0, '不应把入站邮件交给 Agent 处理');
  } finally {
    await core.stop();
    delete globalThis.__emailSent3;
  }
});

test('channels core：打开 JS邮件后发信走 demo_plugins/email 插件并调用默认发送能力', async () => {
  const root = tmp();
  const dir = tmp();
  writeFakeEmailPlugin(root);
  const jsDir = path.join(root, 'demo_plugins', 'email');
  fs.mkdirSync(jsDir, { recursive: true });
  fs.writeFileSync(path.join(jsDir, 'default.mjs'), `export default {
  name: 'js-mail',
  priority: 1,
  async send(ctx) {
    globalThis.__jsMailCtx = { to: ctx.to, subject: ctx.subject, content: ctx.content, html: ctx.html };
    return ctx.sendDefault({
      subject: 'JS:' + ctx.subject,
      content: ctx.content,
      html: '<b>rich-js</b>',
      attachments: ctx.attachments,
    });
  },
};`, 'utf8');
  globalThis.__emailSent = [];
  const core = createChannels({
    dir, root, logger: { info() {}, warn() {} }, launchDelayMs: 0, enableChannelGateway: false,
  });
  try {
    await core.updateConfig({ email: { enabled: true, config: { jsEmail: true } } });
    await core.start();
    const r = await core.sendEmailReport({
      title: '周报', body: '正文', html: '<p>富文本</p>', to: 'a@example.com',
    });
    assert.equal(r.ok, true);
    assert.equal(globalThis.__emailSent.length, 1);
    const sent = globalThis.__emailSent[0];
    assert.equal(sent.extra.subject, 'JS:周报');
    assert.equal(sent.extra.html, '<b>rich-js</b>');
    assert.equal(sent.text, '正文');
    assert.deepEqual(globalThis.__jsMailCtx, {
      to: 'a@example.com', subject: '周报', content: '正文', html: '<p>富文本</p>',
    });
  } finally {
    await core.stop();
    delete globalThis.__emailSent;
    delete globalThis.__jsMailCtx;
  }
});

function callMount(mount, { method = 'POST', path: p = '/', body = null, headers = {}, ip = '127.0.0.1' } = {}) {
  const payload = body == null ? '' : JSON.stringify(body);
  const req = body == null ? Readable.from([]) : Readable.from([Buffer.from(payload, 'utf8')]);
  req.method = method;
  req.url = p;
  req.headers = { 'content-type': 'application/json', ...headers };
  req.socket = { remoteAddress: ip };
  const res = {
    status: 0, headers: null, body: '',
    writeHead(s, h) { this.status = s; this.headers = h; },
    end(s) { if (s != null) this.body += String(s); },
  };
  return { req, res };
}

test('channels mount：/api/channels/agent/send 仅本机 + 通道 token，透传标题/正文/附件', async () => {
  const calls = [];
  const mount = createChannelsMount({
    channels: {
      agentSend: async (body) => {
        calls.push(body);
        if (body.token !== 'tk_ok') return { error: 'bad-token', status: 403 };
        return { ok: true, channel: 'email', conversationId: 'u@example.com', attachments: body.attachments.length };
      },
    },
    logger: { error() {} },
  });
  const noToken = callMount(mount, { path: '/api/channels/agent/send', body: { title: 't', body: 'b' } });
  await mount(noToken.req, noToken.res);
  assert.equal(noToken.res.status, 403);
  assert.equal(JSON.parse(noToken.res.body).error, 'channel-token-required');

  const remote = callMount(mount, { path: '/api/channels/agent/send', body: { title: 't' }, headers: { 'x-df-channel-token': 'tk_ok' }, ip: '10.0.0.8' });
  await mount(remote.req, remote.res);
  assert.equal(remote.res.status, 403);
  assert.equal(JSON.parse(remote.res.body).error, 'local-only');

  const ok = callMount(mount, {
    path: '/api/channels/agent/send',
    headers: { 'x-df-channel-token': 'tk_ok' },
    body: { title: '文件标题', body: '文件正文', attachments: ['/tmp/a.pdf'] },
  });
  await mount(ok.req, ok.res);
  assert.equal(ok.res.status, 200);
  assert.equal(JSON.parse(ok.res.body).ok, true);
  assert.deepEqual(calls.at(-1), { token: 'tk_ok', title: '文件标题', body: '文件正文', attachments: ['/tmp/a.pdf'] });

  const bad = callMount(mount, { path: '/api/channels/agent/send', headers: { 'x-df-channel-token': 'nope' }, body: { title: 'x' } });
  await mount(bad.req, bad.res);
  assert.equal(bad.res.status, 403);
  assert.equal(JSON.parse(bad.res.body).error, 'bad-token');
});
