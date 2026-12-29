// 邮件接入通道实现（单文件：通道收发 + 配置解析 + 界面字段元数据都在这里）。
// 发信：SMTP（HTML 正文 + cid 内嵌本地图片 + 附件）；收信：IMAP 轮询（先落盘队列，交给 server 处理）。
// 支持 QQ 邮箱 / 163 邮箱 / 126 邮箱（授权码方式，不是登录密码）。
// 配置优先级：环境变量 > 界面保存配置 > 用户目录 env/gitee-release.ini 的 [email] 块。
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const crypto = require('node:crypto');
const { execFile } = require('node:child_process');
const { BaseChannel, clean, readIniSection } = require('./_base.js');

const DEFAULT_POLL_MS = 10000;
const MIN_POLL_MS = 5000;
const MAX_POLL_MS = 10 * 60 * 1000;
const MAX_INCOMING_FILES = 10;
const MAX_INCOMING_FILE_BYTES = 15 * 1024 * 1024;
const MAX_INCOMING_TOTAL_BYTES = 25 * 1024 * 1024;
const MAX_OUTGOING_FILES = 10;
const MAX_OUTGOING_FILE_BYTES = 15 * 1024 * 1024;
const MAX_OUTGOING_TOTAL_BYTES = 25 * 1024 * 1024;
const MAX_INLINE_IMAGE_BYTES = 8 * 1024 * 1024;
const EMAIL_RE = /^[^\s@<>()",;:]+@[^\s@<>()",;:]+\.[^\s@<>()",;:]+$/;
const MAX_POLL_BATCH = 50;
const SEND_RETRY_STATE_FILE = 'email-state';

const AUTHORIZATION_HINT = {
  'zh-CN': 'QQ 邮箱：设置 → 账号 → POP3/IMAP/SMTP 服务 → 生成授权码；163/126 邮箱：设置 → POP3/SMTP/IMAP → 开启服务 → 新增客户端授权密码。填到「授权码」一栏，不要填登录密码。',
  en: 'QQ Mail: Settings → Account → POP3/IMAP/SMTP service → generate an auth code; 163/126 Mail: Settings → POP3/SMTP/IMAP → enable the service → add a client auth password. Put it in the Auth code field; never use the login password.',
};

const PROVIDERS = {
  qq: {
    label: { 'zh-CN': 'QQ 邮箱', en: 'QQ Mail' },
    smtpHost: 'smtp.qq.com', smtpPort: 465, smtpSecure: true,
    imapHost: 'imap.qq.com', imapPort: 993, imapSecure: true,
  },
  '163': {
    label: { 'zh-CN': '163 邮箱', en: '163 Mail' },
    smtpHost: 'smtp.163.com', smtpPort: 465, smtpSecure: true,
    imapHost: 'imap.163.com', imapPort: 993, imapSecure: true,
  },
  '126': {
    label: { 'zh-CN': '126 邮箱', en: '126 Mail' },
    smtpHost: 'smtp.126.com', smtpPort: 465, smtpSecure: true,
    imapHost: 'imap.126.com', imapPort: 993, imapSecure: true,
  },
};

const PROVIDER_ORDER = ['qq', '163', '126'];

function inferProvider(mailbox) {
  const domain = String(mailbox || '').toLowerCase().split('@')[1] || '';
  if (/^(qq|foxmail|vip\.qq)\.com$/.test(domain)) return 'qq';
  if (/^(163|yeah)\.(com|net)$/.test(domain)) return '163';
  if (/^126\.com$/.test(domain)) return '126';
  return 'qq';
}

function providerOfConfig(stored) {
  const s = stored && typeof stored === 'object' && !Array.isArray(stored) ? stored : {};
  const explicit = clean(s.provider, 40).toLowerCase();
  if (PROVIDERS[explicit]) return explicit;
  for (const p of PROVIDER_ORDER) {
    if (clean(s[`${p}Mailbox`], 200)) return p;
  }
  return inferProvider(s.mailbox);
}

function errText(e) { return String((e && e.message) || e || 'error'); }

function intOr(v, fallback) {
  const n = Number(v);
  return Number.isFinite(n) && n > 0 ? Math.round(n) : fallback;
}

function boolOr(v, fallback) {
  if (v === undefined || v === null || v === '') return fallback;
  const s = String(v).trim().toLowerCase();
  if (['1', 'true', 'yes', 'on'].includes(s)) return true;
  if (['0', 'false', 'no', 'off'].includes(s)) return false;
  return fallback;
}

function normalizeSendVia(v) {
  const s = clean(v, 40).toLowerCase();
  return s === 'welink' ? 'welink' : 'smtp';
}

function resolveMailConfig(raw) {
  const c = raw && typeof raw === 'object' && !Array.isArray(raw) ? raw : {};
  const mailbox = clean(c.mailbox || c.email || c.user || c.username, 200);
  const explicit = clean(c.provider, 40).toLowerCase();
  const provider = PROVIDERS[explicit] ? explicit : inferProvider(mailbox);
  const preset = PROVIDERS[provider] || PROVIDERS.qq;
  const smtpHost = clean(c.smtpHost, 200) || preset.smtpHost;
  const smtpPort = intOr(c.smtpPort, preset.smtpPort || 465);
  const smtpSecure = boolOr(c.smtpSecure, preset.smtpSecure !== undefined ? preset.smtpSecure : smtpPort === 465);
  const imapHost = clean(c.imapHost, 200) || preset.imapHost;
  const imapPort = intOr(c.imapPort, preset.imapPort || 993);
  const imapSecure = boolOr(c.imapSecure, preset.imapSecure !== undefined ? preset.imapSecure : imapPort === 993);
  const authCode = clean(c.authCode || c.password || c.pass || c.appPassword, 500);
  const pollIntervalMs = Math.min(MAX_POLL_MS, Math.max(MIN_POLL_MS, intOr(c.pollIntervalMs, DEFAULT_POLL_MS)));
  return {
    provider, mailbox, authCode,
    smtpHost, smtpPort, smtpSecure,
    imapHost, imapPort, imapSecure,
    pollIntervalMs,
    sendVia: normalizeSendVia(c.sendVia || c.mailSendChannel || c.sendChannel),
    welinkCliPath: clean(c.welinkCliPath || c.welink_cli_path, 500),
    fromName: clean(c.fromName, 100) || 'DevFlow',
  };
}

function mailConfigured(raw) {
  const c = resolveMailConfig(raw);
  if (c.sendVia === 'welink') return true;
  return !!(EMAIL_RE.test(c.mailbox) && c.authCode && c.smtpHost && c.imapHost);
}

function candidateWelinkConfigFiles(root = '') {
  const out = [];
  const explicit = clean(process.env.DEVFLOW_WELINK_CONFIG_FILE, 2000);
  if (explicit) out.push(explicit);
  try { out.push(path.join(os.homedir(), 'env', 'gitee-release.ini')); } catch { /* ignore */ }
  if (root) out.push(path.join(String(root), 'env', 'gitee-release.ini'));
  out.push(path.join(process.cwd(), 'env', 'gitee-release.ini'));
  return [...new Set(out)];
}

function resolveWelinkCliPath(cfg = {}, root = '') {
  const stored = clean(cfg.welinkCliPath || cfg.welink_cli_path, 500);
  if (stored) return stored;
  const envCli = clean(process.env.DEVFLOW_WELINK_CLI_PATH, 500);
  if (envCli) return envCli;
  for (const file of candidateWelinkConfigFiles(root)) {
    try {
      if (!file || !fs.existsSync(file)) continue;
      const sec = readIniSection(file, 'welink');
      const fromFile = clean(sec.cli_path || sec.clipath, 500);
      if (fromFile) return fromFile;
    } catch { /* ignore */ }
  }
  return 'welink-cli';
}

function buildWelinkMailArgs({ to, subject, body, attachments = [] } = {}) {
  const args = ['mail', 'send', '--to', String(to || ''), '--subject', String(subject || ''), '--body', String(body || '')];
  for (const it of Array.isArray(attachments) ? attachments : []) {
    const p = typeof it === 'string' ? it : (it && typeof it === 'object' ? (it.path || it.file) : '');
    if (p) args.push('--attachment', String(p));
  }
  return args;
}

function execWelinkOnce(bin, args, opts) {
  return new Promise((resolve, reject) => {
    execFile(bin, args, opts, (err, stdout, stderr) => {
      if (err) {
        const e = new Error(String(stderr || stdout || err.message || err));
        e.code = err.code;
        e.stdout = stdout;
        e.stderr = stderr;
        reject(e);
        return;
      }
      resolve({ stdout, stderr });
    });
  });
}

async function runWelinkCli(cliPath, args, timeoutMs = 30000) {
  const opts = { timeout: timeoutMs, windowsHide: true, maxBuffer: 16 * 1024 * 1024, encoding: 'utf8' };
  try {
    return await execWelinkOnce(cliPath, args, opts);
  } catch (e) {
    if (process.platform === 'win32' && (e.code === 'ENOENT' || e.code === 'EINVAL')) {
      const comspec = process.env.ComSpec || 'cmd.exe';
      return execWelinkOnce(comspec, ['/d', '/s', '/c', cliPath, ...args], opts);
    }
    throw e;
  }
}

function normalizeRefs(refs) {
  const out = [];
  if (Array.isArray(refs)) {
    for (const it of refs) {
      const s = clean(it, 500).replace(/[\r\n]+/g, '');
      if (s) out.push(s);
    }
  } else if (typeof refs === 'string') {
    for (const part of refs.split(/\s+/)) {
      const s = clean(part, 500).replace(/[\r\n]+/g, '');
      if (s) out.push(s);
    }
  }
  return [...new Set(out)].slice(-20);
}

function pickRecipient(candidates) {
  for (const raw of candidates) {
    const s = String(raw || '').replace(/[\r\n]+/g, '').trim();
    if (EMAIL_RE.test(s)) return s;
  }
  return '';
}

function safeFileName(name, fallback = 'attachment') {
  let s = path.basename(String(name || '')).replace(/[\\/:*?"<>|\x00-\x1f]/g, '_').replace(/^\.+/, '').trim();
  if (!s) s = fallback;
  if (s.length > 120) {
    const ext = path.extname(s).slice(0, 20);
    s = s.slice(0, Math.max(1, 120 - ext.length)) + ext;
  }
  return s;
}

function localPathOf(raw) {
  let s = String(raw || '').trim();
  if (!s) return '';
  if (/^(https?:|cid:|data:|mailto:)/i.test(s)) return '';
  if (/^file:\/\//i.test(s)) {
    let p = s.replace(/^file:\/\//i, '');
    try { p = decodeURIComponent(p); } catch { /* ignore */ }
    if (/^\/[A-Za-z]:[\\/]/.test(p)) p = p.slice(1);
    s = p;
  }
  if (s.startsWith('<') && s.endsWith('>')) s = s.slice(1, -1);
  try { if (/%[0-9a-f]{2}/i.test(s)) s = decodeURIComponent(s); } catch { /* ignore */ }
  if (!s) return '';
  if (/^(https?:|cid:|data:)/i.test(s)) return '';
  if (path.isAbsolute(s)) return s;
  return '';
}

function readLocalFile(raw, maxBytes) {
  const file = localPathOf(raw);
  if (!file) return null;
  let stat;
  try { stat = fs.statSync(file); } catch { return null; }
  if (!stat.isFile() || stat.size <= 0 || stat.size > maxBytes) return null;
  return { file, size: stat.size, name: safeFileName(path.basename(file), 'file') };
}

// 把 Markdown 里指向本地图片的语法替换成 cid:xxx，同时收集内嵌附件
function replaceLocalImages(markdown, inlineImages) {
  const re = /!\[([^\]]*)\]\((?:<([^>]+)>|([^)\s]+))(?:\s+["'][^"']*["'])?\)/g;
  return String(markdown || '').replace(re, (full, alt, angleSrc, plainSrc) => {
    const src = angleSrc || plainSrc || '';
    const local = readLocalFile(src, MAX_INLINE_IMAGE_BYTES);
    if (!local) return full;
    if (inlineImages.length >= MAX_OUTGOING_FILES) return full;
    const cid = `df-img-${inlineImages.length + 1}-${crypto.randomBytes(4).toString('hex')}`;
    inlineImages.push({ filename: local.name, path: local.file, cid, size: local.size });
    return `![${alt}](cid:${cid})`;
  });
}

function collectOutgoingAttachments(list, inlineImages) {
  const out = [];
  const arr = Array.isArray(list) ? list : [];
  let total = inlineImages.reduce((n, it) => n + (Number((it && it.size) || 0) || 0), 0);
  for (const it of arr) {
    if (inlineImages.length + out.length >= MAX_OUTGOING_FILES) break;
    const rawPath = typeof it === 'string' ? it : (it && typeof it === 'object' ? (it.path || it.file) : '');
    const local = readLocalFile(rawPath, MAX_OUTGOING_FILE_BYTES);
    if (!local) continue;
    if (total + local.size > MAX_OUTGOING_TOTAL_BYTES) continue;
    const customName = it && typeof it === 'object' && it.name ? safeFileName(it.name) : local.name;
    out.push({ filename: customName, path: local.file });
    total += local.size;
  }
  return out;
}

function buildMarkdownIt() {
  const MarkdownIt = require('markdown-it');
  return new MarkdownIt({ html: false, linkify: true, breaks: true });
}

const MAIL_CSS = [
  'body{margin:0;padding:0;background:#f5f6f8;}',
  '.df-mail{max-width:760px;margin:0 auto;padding:20px;font-family:-apple-system,BlinkMacSystemFont,"Segoe UI","Microsoft YaHei",Arial,sans-serif;font-size:14px;line-height:1.65;color:#1f2328;background:#ffffff;word-break:break-word;}',
  '.df-mail h1{font-size:20px;margin:16px 0 10px;}',
  '.df-mail h2{font-size:18px;margin:16px 0 8px;}',
  '.df-mail h3,.df-mail h4,.df-mail h5,.df-mail h6{font-size:15px;margin:14px 0 8px;}',
  '.df-mail p{margin:8px 0;}',
  '.df-mail a{color:#0969da;}',
  '.df-mail ul,.df-mail ol{padding-left:22px;margin:8px 0;}',
  '.df-mail code{background:#f6f8fa;padding:1px 4px;border-radius:4px;font-family:Consolas,"Courier New",monospace;}',
  '.df-mail pre{background:#f6f8fa;padding:12px;border-radius:6px;overflow:auto;}',
  '.df-mail pre code{background:transparent;padding:0;}',
  '.df-mail table{border-collapse:collapse;margin:10px 0;}',
  '.df-mail th,.df-mail td{border:1px solid #d0d7de;padding:6px 10px;text-align:left;}',
  '.df-mail th{background:#f6f8fa;}',
  '.df-mail blockquote{margin:8px 0;padding-left:12px;border-left:3px solid #d0d7de;color:#57606a;}',
  '.df-mail img{max-width:100%;height:auto;}',
  '.df-mail hr{border:none;border-top:1px solid #d0d7de;margin:16px 0;}',
].join('');

function sanitizeEmailHtml(html) {
  const sanitizeHtml = require('sanitize-html');
  const defaults = sanitizeHtml.defaults || {};
  const allowedTags = [...new Set([...(defaults.allowedTags || []), 'img', 'h1', 'h2', 'h3', 'h4', 'h5', 'h6', 'pre', 'code', 'table', 'thead', 'tbody', 'tr', 'th', 'td', 'hr', 'br', 'span', 'div'])];
  return sanitizeHtml(String(html || ''), {
    allowedTags,
    allowedAttributes: {
      a: ['href', 'name', 'target', 'rel'],
      img: ['src', 'alt', 'title', 'width', 'height'],
      code: ['class'],
      th: ['align'],
      td: ['align'],
    },
    allowedSchemes: ['http', 'https', 'mailto', 'cid'],
    allowedSchemesByTag: { img: ['http', 'https', 'cid'] },
    transformTags: {
      a: sanitizeHtml.simpleTransform('a', { target: '_blank', rel: 'noopener noreferrer' }),
    },
  });
}

function buildEmailHtml(markdown, inlineImages) {
  const body = replaceLocalImages(markdown, inlineImages);
  const frag = sanitizeEmailHtml(buildMarkdownIt().render(body));
  return `<!doctype html><html><head><meta charset="utf-8"><style>${MAIL_CSS}</style></head><body><div class="df-mail">${frag}</div></body></html>`;
}

function buildRichEmailHtml(html) {
  const frag = sanitizeEmailHtml(String(html || ''));
  return `<!doctype html><html><head><meta charset="utf-8"><style>${MAIL_CSS}</style></head><body><div class="df-mail">${frag}</div></body></html>`;
}

function decodeEntity(entity) {
  const key = String(entity || '').toLowerCase();
  const named = { nbsp: ' ', amp: '&', lt: '<', gt: '>', quot: '"', '#39': "'", apos: "'" };
  if (key in named) return named[key];
  try {
    if (key.startsWith('#x')) return String.fromCodePoint(parseInt(key.slice(2), 16));
    if (key.startsWith('#')) return String.fromCodePoint(parseInt(key.slice(1), 10));
  } catch { /* ignore */ }
  return '';
}

function htmlToText(html) {
  let s = String(html || '');
  s = s.replace(/<(script|style|head)[\s\S]*?<\/\1>/gi, ' ');
  s = s.replace(/<br\s*\/?>/gi, '\n');
  s = s.replace(/<\/(p|div|tr|li|h[1-6])>/gi, '\n');
  s = s.replace(/<li[^>]*>/gi, '- ');
  s = s.replace(/<[^>]+>/g, ' ');
  s = s.replace(/&(#x?[0-9a-f]+|[a-z]+);/gi, (m, g) => {
    const v = decodeEntity(g);
    return v === '' ? m : v;
  });
  return s.replace(/[ \t]+\n/g, '\n').replace(/\n{3,}/g, '\n\n').trim();
}

function stripQuotedReply(text) {
  let s = String(text || '').replace(/\r\n?/g, '\n').trim();
  const markers = [
    /^On .+ wrote:\s*$/im,
    /^在 .+ 写道[:：]\s*$/im,
    /^On .+ wrote:\s*.+$/im,
    /^-{2,}\s*Original Message\s*-{2,}\s*$/im,
  ];
  let cut = -1;
  for (const re of markers) {
    const m = re.exec(s);
    if (m && m.index > 0 && (cut < 0 || m.index < cut)) cut = m.index;
  }
  if (cut > 0) s = s.slice(0, cut).trim();
  return s.replace(/\n{4,}/g, '\n\n\n').trim();
}

function getHeader(parsed, name) {
  const want = String(name || '').toLowerCase();
  const map = parsed && parsed.headers;
  if (map && typeof map.get === 'function') {
    try {
      if (typeof map.keys === 'function') {
        for (const k of map.keys()) {
          if (String(k).toLowerCase() === want) return map.get(k);
        }
      }
      const direct = map.get(want);
      if (direct != null) return direct;
    } catch { /* ignore */ }
  }
  const lines = parsed && Array.isArray(parsed.headerLines) ? parsed.headerLines : [];
  for (const it of lines) {
    if (String((it && it.key) || '').toLowerCase() === want) {
      return String((it && it.line) || '').split(':').slice(1).join(':').trim();
    }
  }
  return '';
}

function defaultCreateTransport(config) {
  const nodemailer = require('nodemailer');
  return nodemailer.createTransport({
    host: config.smtpHost,
    port: config.smtpPort,
    secure: !!config.smtpSecure,
    requireTLS: !config.smtpSecure && Number(config.smtpPort) === 587,
    auth: { user: config.mailbox, pass: config.authCode },
    connectionTimeout: 20000,
    greetingTimeout: 15000,
    socketTimeout: 45000,
  });
}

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
      const cliPath = resolveWelinkCliPath(config, w.root || '');
      const body = bodyText || (richHtml ? htmlToText(richHtml) : '');
      const args = buildWelinkMailArgs({
        to,
        subject: subjectBase || 'DevFlow',
        body,
        attachments: allAttachments.map((a) => a && a.path).filter(Boolean),
      });
      try {
        await this.runWelinkCli(args, { cliPath });
      } catch (e) {
        throw new Error(`welink mail send failed: ${(e && e.message) || e}`);
      }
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
