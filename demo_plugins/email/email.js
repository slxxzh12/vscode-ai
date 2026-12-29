// 邮件接入通道实现：SMTP（HTML 正文 + cid 内嵌本地图片 + 附件）与 IMAP 轮询收信。
// 服务商预设（QQ / 163 / 126）在 qq.js、163.js、126.js；WeLink 发送在 welink_email.js；公共逻辑在 common.js。
// 配置优先级：环境变量 > 界面保存配置 > 用户目录 env/gitee-release.ini 的 [email] 块。
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const crypto = require('node:crypto');
const { BaseChannel, clean } = require('../msg/_base.js');
const {
  DEFAULT_POLL_MS, MAX_INCOMING_FILES, MAX_INCOMING_FILE_BYTES, MAX_INCOMING_TOTAL_BYTES,
  MAX_POLL_BATCH, EMAIL_RE, PROVIDERS, PROVIDER_ORDER, inferProvider, providerOfConfig,
  resolveMailConfig, mailConfigured, normalizeSendVia, errText, normalizeRefs, replaceLocalImages,
  pickRecipient, safeFileName, collectOutgoingAttachments, buildEmailHtml, buildRichEmailHtml, htmlToText,
  stripQuotedReply, getHeader, defaultCreateTransport,
} = require('./common.js');
const { resolveWelinkCliPath, buildWelinkMailArgs, runWelinkCli, sendWelinkMail } = require('./welink_email.js');

const AUTHORIZATION_HINT = {
  'zh-CN': 'QQ 邮箱：设置 → 账号 → POP3/IMAP/SMTP 服务 → 生成授权码；163/126 邮箱：设置 → POP3/SMTP/IMAP → 开启服务 → 新增客户端授权密码。填到「授权码」一栏，不要填登录密码。',
  en: 'QQ Mail: Settings → Account → POP3/IMAP/SMTP service → generate an auth code; 163/126 Mail: Settings → POP3/SMTP/IMAP → enable the service → add a client auth password. Put it in the Auth code field; never use the login password.',
};

class EmailChannel extends BaseChannel {
  constructor(opts = {}) {
    const o = opts && typeof opts === 'object' ? opts : {};
    const id = clean(o.id, 64) || 'email';
    const envBase = `DEVFLOW_${id.toUpperCase().replace(/[^A-Z0-9]+/g, '_')}`;
    super({
      name: id,
      section: clean(o.section, 64) || id,
      envKey: o.envKey || `${envBase}_USER`,
      envSecret: o.envSecret || `${envBase}_AUTH_CODE`,
      configFileEnv: o.configFileEnv || `${envBase}_CONFIG_FILE`,
      watchMsEnv: o.watchMsEnv || `${envBase}_WATCH_MS`,
      keyField: 'mailbox',
      secretField: 'authCode',
      label: clean(o.label, 64) || id,
      reconnect: true,
    });
    this.id = id;
    // 邮件通道能力标记：不按 3500 字切段、不发进度刷屏邮件、不发启动通知，支持回复附件
    this.capabilities = {
      noSplit: true,
      noProgress: true,
      noStartupNotice: true,
      attachments: true,
      silentUnbound: true,
      ignoreIncoming: true,
      sendGapMs: 3000,
    };
    this.meta = {
      title: (o.title && typeof o.title === 'object') ? o.title : { 'zh-CN': '邮件接入', en: 'Email' },
      hint: {
        'zh-CN': `通过邮箱发送富文本/截图等邮件。${AUTHORIZATION_HINT['zh-CN']}`,
        en: `Send rich content/screenshots via email. ${AUTHORIZATION_HINT.en}`,
      },
      fields: [
        {
          key: 'provider',
          label: { 'zh-CN': '默认服务商', en: 'Default provider' },
          dataField: 'email-provider',
          options: PROVIDER_ORDER.map((value) => ({ value, label: PROVIDERS[value].label })),
        },
        { key: 'legacyProvider', label: { 'zh-CN': '旧版服务商', en: 'Legacy provider' }, dataField: 'email-legacy-provider' },
        ...PROVIDER_ORDER.flatMap((p) => [
          {
            key: `${p}Mailbox`,
            label: { 'zh-CN': `${PROVIDERS[p].label['zh-CN']} 邮箱地址`, en: `${PROVIDERS[p].label.en} mailbox` },
            dataField: `email-${p}-mailbox`,
          },
          {
            key: `${p}AuthCode`,
            label: { 'zh-CN': `${PROVIDERS[p].label['zh-CN']} 授权码`, en: `${PROVIDERS[p].label.en} auth code` },
            dataField: `email-${p}-auth-code`,
            secret: true,
          },
        ]),
        {
          key: 'mailbox',
          label: { 'zh-CN': '邮箱地址（旧）', en: 'Mailbox (legacy)' },
          dataField: 'email-mailbox',
        },
        {
          key: 'authCode',
          label: { 'zh-CN': '授权码（旧）', en: 'Auth code (legacy)' },
          dataField: 'email-auth-code',
          secret: true,
        },
      ],
    };
    this.imap = null;
    this.pollTimer = null;
    this.pollBusy = false;
    this.lastUid = 0;
    this.config = null;
    this._transport = null;
    this._transportKey = '';
    this._failKey = '';
    this._failUntil = 0;
    this._lastConnectError = '';
  }

  mapIni(sec) {
    return {
      provider: clean(sec.provider, 40),
      mailbox: clean(sec.mailbox || sec.email || sec.user || sec.username, 200),
      authCode: clean(sec.auth_code || sec.authcode || sec.password || sec.pass || sec.app_password || sec.apppassword, 500),
      smtpHost: clean(sec.smtp_host || sec.smtphost, 200),
      smtpPort: clean(sec.smtp_port || sec.smtpport, 20),
      imapHost: clean(sec.imap_host || sec.imaphost, 200),
      imapPort: clean(sec.imap_port || sec.imapport, 20),
      pollIntervalMs: clean(sec.poll_interval_ms || sec.pollintervalms || sec.poll_ms, 20),
      fromName: clean(sec.from_name || sec.fromname, 100),
    };
  }

  resolveExtras(cfg, file) {
    const merged = { ...(file || {}) };
    for (const [k, v] of Object.entries(cfg || {})) {
      if (v === undefined || v === null) continue;
      if (typeof v === 'string' && !v.trim()) continue;
      merged[k] = v;
    }
    const c = resolveMailConfig(merged);
    // 只回填识别出的服务商；主机/端口等默认值由 resolveMailConfig 在运行时推导，
    // 避免把默认值写回界面配置导致切换服务商后仍沿用旧主机。
    return { provider: c.provider };
  }

  resolveConfig(opts = {}) {
    const stored = opts.storedConfig && typeof opts.storedConfig === 'object' && !Array.isArray(opts.storedConfig) ? opts.storedConfig : {};
    const active = providerOfConfig(stored);
    const legacyProvider = clean(stored.legacyProvider, 40).toLowerCase();
    const legacyForActive = !legacyProvider || legacyProvider === active;
    const mailbox = clean(stored[`${active}Mailbox`], 200) || (legacyForActive ? clean(stored.mailbox, 200) : '');
    const authCode = clean(stored[`${active}AuthCode`], 500) || (legacyForActive ? clean(stored.authCode, 500) : '');
    const mergedStored = { ...stored, provider: active, mailbox, authCode };
    const base = super.resolveConfig({ ...opts, storedConfig: mergedStored });
    const sendVia = normalizeSendVia(mergedStored.sendVia || mergedStored.mailSendChannel || mergedStored.sendChannel);
    const config = { ...base.config, provider: active, sendVia };
    let enabled = base.enabled;
    if (sendVia === 'welink') {
      enabled = opts.enabledByUser ? !!opts.storedEnabled : true;
    }
    return { ...base, config, enabled };
  }

  isConfigured(cfg) { return mailConfigured(cfg); }

  isConnected() {
    const c = this.imap;
    return !!(c && c.usable !== false);
  }

  stopPoll() {
    if (this.pollTimer) {
      clearInterval(this.pollTimer);
      this.pollTimer = null;
    }
  }

  disconnectClient() {
    this.stopPoll();
    const client = this.imap;
    this.imap = null;
    this.config = null;
    if (client) {
      try { client.removeAllListeners?.(); } catch { /* ignore */ }
      try {
        Promise.resolve(client.logout?.()).catch(() => {});
      } catch { /* ignore */ }
    }
  }

  stateFile(config, ctx = {}) {
    const base = String((ctx && ctx.dir) || path.join(os.tmpdir(), 'devflow-email'));
    const key = crypto.createHash('sha1').update(`${config.mailbox}|${config.imapHost}|${config.imapPort}`).digest('hex').slice(0, 16);
    return path.join(base, `${this.id}-state`, `${key}.json`);
  }

  readState(file) {
    try {
      if (!fs.existsSync(file)) return {};
      const o = JSON.parse(fs.readFileSync(file, 'utf8'));
      return o && typeof o === 'object' ? o : {};
    } catch { return {}; }
  }

  writeState(file, data) {
    try {
      fs.mkdirSync(path.dirname(file), { recursive: true });
      fs.writeFileSync(file, JSON.stringify(data, null, 2), 'utf8');
    } catch { /* ignore */ }
  }

  async connectClient(rawConfig, ctx = {}) {
    const c = resolveMailConfig(rawConfig);
    if (c.sendVia === 'welink' && (!EMAIL_RE.test(c.mailbox) || !c.authCode)) {
      // WeLink 发送渠道只需要 CLI，不需要 IMAP 收信配置；跳过收信连接
      this.imap = null;
      this.config = c;
      this.report(true, null);
      return;
    }
    if (!EMAIL_RE.test(c.mailbox) || !c.authCode) throw new Error('email mailbox/authCode missing');
    const imapAuth = { user: c.mailbox, pass: c.authCode };
    if (!c.imapHost) throw new Error('email imap host missing');
    const failKey = `${c.mailbox}|${c.imapHost}|${c.imapPort}|${c.authCode}`;
    if (this._failKey === failKey && Date.now() < this._failUntil) {
      throw new Error(this._lastConnectError || 'email imap connect failed');
    }
    const { ImapFlow } = require('imapflow');
    const client = new ImapFlow({
      host: c.imapHost,
      port: c.imapPort,
      secure: !!c.imapSecure,
      auth: imapAuth,
      logger: false,
      connectionTimeout: 20000,
      greetingTimeout: 20000,
      socketTimeout: 60000,
    });
    client.on('error', (e) => {
      try { ctx.logger?.warn?.(`email imap error: ${errText(e)}`); } catch { /* ignore */ }
    });
    try {
      await client.connect();
    } catch (e) {
      this._failKey = failKey;
      this._failUntil = Date.now() + 60000;
      this._lastConnectError = errText(e);
      try { client.close?.(); } catch { /* ignore */ }
      throw e;
    }
    this._failKey = '';
    this._failUntil = 0;
    this._lastConnectError = '';
    this.imap = client;
    this.config = c;
    client.on('close', () => {
      if (this.imap === client) {
        this.imap = null;
        this.stopPoll();
        this.report(false, null);
      }
    });
    const stateFile = this.stateFile(c, ctx);
    const state = this.readState(stateFile);
    let lastUid = Number(state.lastUid) || 0;
    if (!lastUid) {
      // 首次启动：跳过存量邮件，从当前 uidNext 之后开始处理，避免把历史邮件全部灌给 Agent
      try {
        const st = await client.status('INBOX', { uidNext: true });
        lastUid = Math.max(0, (Number(st && st.uidNext) || 1) - 1);
      } catch {
        lastUid = 0;
      }
      this.writeState(stateFile, { lastUid, mailbox: c.mailbox, updatedAt: Date.now() });
    }
    this.lastUid = lastUid;
    this.stopPoll();
    this.pollTimer = setInterval(() => { void this.pollOnce(ctx); }, c.pollIntervalMs || DEFAULT_POLL_MS);
    this.pollTimer.unref?.();
    void this.pollOnce(ctx);
  }

  async pollOnce(ctx = {}) {
    if (this.pollBusy) return;
    const client = this.imap;
    if (!client || client.usable === false) return;
    this.pollBusy = true;
    try {
      const config = this.config || resolveMailConfig({});
      const lock = await client.getMailboxLock('INBOX', { readOnly: false });
      try {
        if (!client.usable) return;
        const curUid = Number(this.lastUid) || 0;
        const startUid = curUid + 1;
        const uidNext = Number(client.mailbox && client.mailbox.uidNext) || 0;
        if (uidNext && uidNext <= startUid) return;
        const fetched = [];
        for await (const message of client.fetch(`${startUid}:*`, { uid: true, source: true, flags: true }, { uid: true })) {
          if (Number(message.uid) > curUid) fetched.push(message);
          if (fetched.length >= MAX_POLL_BATCH) break;
        }
        fetched.sort((a, b) => Number(a.uid) - Number(b.uid));
        const { simpleParser } = require('mailparser');
        const stateFile = this.stateFile(config, ctx);
        const advance = (uid) => {
          this.lastUid = uid;
          this.writeState(stateFile, { lastUid: uid, mailbox: config.mailbox, updatedAt: Date.now() });
        };
        for (const message of fetched) {
          const uid = Number(message.uid);
          if (!(uid > (Number(this.lastUid) || 0))) continue;
          let parsed;
          try {
            parsed = await simpleParser(message.source);
          } catch (e) {
            try { ctx.logger?.warn?.(`email parse failed uid=${uid}: ${errText(e)}`); } catch { /* ignore */ }
            advance(uid);
            continue;
          }
          let built = null;
          try {
            built = await this.buildIncomingMessage(parsed, config, ctx);
          } catch (e) {
            try { ctx.logger?.warn?.(`email build message failed uid=${uid}: ${errText(e)}`); } catch { /* ignore */ }
            continue;
          }
          if (built && built.msg && typeof ctx.onMessage === 'function') {
            try {
              Promise.resolve(ctx.onMessage(built.msg)).catch((e) => {
                try { ctx.logger?.warn?.(`email onMessage failed: ${errText(e)}`); } catch { /* ignore */ }
              });
            } catch (e) {
              try { ctx.logger?.warn?.(`email onMessage failed: ${errText(e)}`); } catch { /* ignore */ }
              continue;
            }
          }
          advance(uid);
          try { await client.messageFlagsAdd(uid, ['\\Seen'], { uid: true }); } catch { /* ignore */ }
        }
      } finally {
        try { lock.release(); } catch { /* ignore */ }
      }
    } catch (e) {
      try { ctx.logger?.warn?.(`email imap poll failed: ${errText(e)}`); } catch { /* ignore */ }
    } finally {
      this.pollBusy = false;
    }
  }

  async saveIncomingAttachments(parsed, ctx = {}) {
    const list = Array.isArray(parsed && parsed.attachments) ? parsed.attachments : [];
    if (!list.length) return [];
    const base = String((ctx && ctx.dir) || path.join(os.tmpdir(), 'devflow-email'));
    const msgKey = crypto.createHash('sha1').update(String((parsed && parsed.messageId) || `${Date.now()}-${Math.random()}`)).digest('hex').slice(0, 16);
    const dir = path.join(base, 'inbox', this.id, msgKey);
    const out = [];
    let total = 0;
    for (const att of list) {
      if (out.length >= MAX_INCOMING_FILES) break;
      const buf = att && (Buffer.isBuffer(att.content) ? att.content : null);
      if (!buf || !buf.length) continue;
      if (buf.length > MAX_INCOMING_FILE_BYTES || total + buf.length > MAX_INCOMING_TOTAL_BYTES) continue;
      const mime = clean(att.contentType, 120).toLowerCase();
      const name = safeFileName(att.filename || `attachment-${out.length + 1}`);
      try { fs.mkdirSync(dir, { recursive: true }); } catch { /* ignore */ }
      let file = path.join(dir, name);
      if (fs.existsSync(file)) file = path.join(dir, `${out.length + 1}-${name}`);
      try { fs.writeFileSync(file, buf); } catch { continue; }
      total += buf.length;
      out.push({
        kind: mime.startsWith('image/') ? 'image' : 'file',
        name,
        path: file,
        mime,
        size: buf.length,
      });
    }
    return out;
  }

  async buildIncomingMessage(parsed, rawConfig, ctx = {}) {
    const config = resolveMailConfig(rawConfig);
    const fromVal = (parsed && parsed.from && Array.isArray(parsed.from.value) && parsed.from.value[0]) || {};
    const fromEmail = clean(fromVal.address, 200);
    if (!EMAIL_RE.test(fromEmail)) return { skip: 'no-sender' };
    if (fromEmail.toLowerCase() === String(config.mailbox || '').toLowerCase()) return { skip: 'self' };
    if (getHeader(parsed, 'x-devflow-bot')) return { skip: 'bot-header' };
    const autoSub = String(getHeader(parsed, 'auto-submitted') || '').toLowerCase();
    if (autoSub && !autoSub.startsWith('no')) return { skip: 'auto-submitted' };
    const prec = String(getHeader(parsed, 'precedence') || '').toLowerCase();
    if (['bulk', 'list', 'junk'].includes(prec)) return { skip: 'precedence' };

    let text = stripQuotedReply(String((parsed && parsed.text) || '').trim());
    if (!text && parsed && parsed.html) text = stripQuotedReply(htmlToText(parsed.html));
    const attachments = await this.saveIncomingAttachments(parsed, ctx);
    if (!text && !attachments.length) return { skip: 'empty' };

    const messageId = clean(parsed && parsed.messageId, 500) || `email-${Date.now()}-${crypto.randomBytes(4).toString('hex')}`;
    const subject = clean(parsed && parsed.subject, 300).replace(/[\r\n]+/g, ' ');
    const fromName = clean(fromVal.name, 120);
    return {
      msg: {
        userId: fromEmail,
        conversationId: fromEmail,
        text,
        extra: {
          msgId: messageId,
          email: true,
          subject,
          messageId,
          inReplyTo: clean(parsed && parsed.inReplyTo, 500),
          references: normalizeRefs(parsed && parsed.references),
          fromName,
          chatName: fromName || fromEmail,
          attachments,
        },
      },
    };
  }

  currentConfig() {
    const ctx = this.watchCtx || {};
    if (ctx && typeof ctx.getConfig === 'function') {
      try {
        const eff = ctx.getConfig() || {};
        if (eff && eff.config) return resolveMailConfig(eff.config);
      } catch { /* ignore */ }
    }
    return resolveMailConfig(this.config || {});
  }

  createTransport(config) {
    const key = `${config.smtpHost}|${config.smtpPort}|${config.smtpSecure ? 1 : 0}|${config.mailbox}|${config.authCode}`;
    if (this._transport && this._transportKey === key) return this._transport;
    this._transport = defaultCreateTransport(config);
    this._transportKey = key;
    return this._transport;
  }

  async runWelinkCli(args, { cliPath = '', timeoutMs = 30000 } = {}) {
    const w = this.watchCtx || {};
    const root = w.root || '';
    const bin = clean(cliPath || resolveWelinkCliPath(this.config || {}, root), 500) || 'welink-cli';
    return runWelinkCli(bin, args, timeoutMs);
  }

  async send({ conversationId, userId, text, extra, attachments } = {}) {
    const config = this.currentConfig();
    const sendViaWeLink = config.sendVia === 'welink';
    if (!sendViaWeLink) {
      if (!EMAIL_RE.test(config.mailbox) || !config.authCode) {
        throw new Error('email mailbox/authCode missing');
      }
      if (!config.smtpHost) throw new Error('email smtp host missing');
    }
    const ex = extra && typeof extra === 'object' ? extra : {};
    const to = pickRecipient([ex.to, conversationId, userId]);
    if (!to) throw new Error('email recipient invalid');
    const subjectBase = clean(ex.subject, 240).replace(/[\r\n]+/g, ' ');
    const subject = subjectBase ? (/^re:/i.test(subjectBase) ? subjectBase : `Re: ${subjectBase}`) : 'DevFlow';
    const inlineImages = [];
    const bodyText = String(text == null ? '' : text);
    const richHtml = typeof ex.html === 'string' && ex.html.trim() ? ex.html : '';
    const html = richHtml ? buildRichEmailHtml(richHtml) : buildEmailHtml(bodyText, inlineImages);
    const extraAttachments = collectOutgoingAttachments(attachments, inlineImages);
    const allAttachments = [...inlineImages, ...extraAttachments];
    if (sendViaWeLink) {
      const w = this.watchCtx || {};
      const body = bodyText || (richHtml ? htmlToText(richHtml) : '');
      await sendWelinkMail({
        config,
        root: w.root || '',
        to,
        subject: subjectBase || 'DevFlow',
        body,
        attachments: allAttachments.map((a) => a && a.path).filter(Boolean),
        runCli: (args, opts) => this.runWelinkCli(args, opts),
      });
      return;
    }
    const messageId = clean(ex.messageId, 500).replace(/[\r\n]+/g, '');
    const references = normalizeRefs(ex.references);
    if (messageId) references.push(messageId);
    const refsUniq = [...new Set(references)].slice(-20);
    const plainText = richHtml ? (bodyText || htmlToText(richHtml)) : bodyText;
    const mail = {
      from: { name: config.fromName || 'DevFlow', address: config.mailbox },
      to,
      subject,
      text: plainText || (allAttachments.length ? 'See HTML mail / attachments.' : ''),
      html,
      headers: { 'X-DevFlow-Bot': '1' },
      ...(allAttachments.length ? { attachments: allAttachments } : {}),
      ...(messageId ? { inReplyTo: messageId } : {}),
      ...(refsUniq.length ? { references: refsUniq.join(' ') } : {}),
    };
    const transporter = typeof this.createTransport === 'function' ? this.createTransport(config) : defaultCreateTransport(config);
    await transporter.sendMail(mail);
  }

  // 接口测试：验证 SMTP 连接/授权与 IMAP 登录；check.name 用 send/get 以复用现有界面展示
  async testInterface(raw = {}) {
    const c = resolveMailConfig(raw);
    if (!EMAIL_RE.test(c.mailbox) || !c.authCode) {
      return { ok: false, code: 'missing_config', checks: [] };
    }
    const checks = [];
    try {
      const transporter = defaultCreateTransport(c);
      await transporter.verify();
      checks.push({ name: 'send', ok: true, status: null, error: null });
    } catch (e) {
      checks.push({ name: 'send', ok: false, status: null, error: errText(e) });
    }
    if (!c.imapHost) {
      checks.push({ name: 'get', ok: false, status: null, error: 'imap host missing' });
    } else {
      let client = null;
      try {
        const { ImapFlow } = require('imapflow');
        client = new ImapFlow({
          host: c.imapHost,
          port: c.imapPort,
          secure: !!c.imapSecure,
          auth: { user: c.mailbox, pass: c.authCode },
          logger: false,
          connectionTimeout: 20000,
          greetingTimeout: 15000,
          socketTimeout: 30000,
        });
        client.on('error', () => {});
        await client.connect();
        try { await client.logout(); } catch { /* ignore */ }
        checks.push({ name: 'get', ok: true, status: null, count: 0, error: null });
      } catch (e) {
        try { client?.close?.(); } catch { /* ignore */ }
        checks.push({ name: 'get', ok: false, status: null, error: errText(e) });
      }
    }
    const ok = checks.every((x) => x.ok);
    return { ok, code: ok ? '' : 'verify_failed', checks };
  }
}

const instance = new EmailChannel();
// 供单测直接验证纯逻辑（不需要真实 SMTP/IMAP）
instance.internals = {
  resolveMailConfig,
  inferProvider,
  buildEmailHtml,
  buildRichEmailHtml,
  replaceLocalImages,
  collectOutgoingAttachments,
  htmlToText,
  stripQuotedReply,
  normalizeRefs,
  getHeader,
  mailConfigured,
  normalizeSendVia,
  resolveWelinkCliPath,
  buildWelinkMailArgs,
};

module.exports = instance;
