// 邮件通道公共逻辑：服务商注册、配置解析、Markdown/HTML 构建、附件收集与入站解析辅助。
const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');
const { clean } = require('../msg/_base.js');
const qqProvider = require('./qq.js');
const p163Provider = require('./163.js');
const p126Provider = require('./126.js');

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

const PROVIDERS = {
  [qqProvider.id]: qqProvider,
  [p163Provider.id]: p163Provider,
  [p126Provider.id]: p126Provider,
};
const PROVIDER_ORDER = [qqProvider.id, p163Provider.id, p126Provider.id];

function inferProvider(mailbox) {
  const domain = String(mailbox || '').toLowerCase().split('@')[1] || '';
  for (const id of PROVIDER_ORDER) {
    const def = PROVIDERS[id];
    for (const re of def.domains || []) if (re.test(domain)) return id;
  }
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
  const smtpHost = clean(c.smtpHost, 200) || preset.smtp.host;
  const smtpPort = intOr(c.smtpPort, preset.smtp.port || 465);
  const smtpSecure = boolOr(c.smtpSecure, preset.smtp.secure !== undefined ? preset.smtp.secure : smtpPort === 465);
  const imapHost = clean(c.imapHost, 200) || preset.imap.host;
  const imapPort = intOr(c.imapPort, preset.imap.port || 993);
  const imapSecure = boolOr(c.imapSecure, preset.imap.secure !== undefined ? preset.imap.secure : imapPort === 993);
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

module.exports = {
  DEFAULT_POLL_MS,
  MAX_INCOMING_FILES,
  MAX_INCOMING_FILE_BYTES,
  MAX_INCOMING_TOTAL_BYTES,
  MAX_POLL_BATCH,
  EMAIL_RE,
  PROVIDERS,
  PROVIDER_ORDER,
  clean,
  inferProvider,
  providerOfConfig,
  errText,
  intOr,
  boolOr,
  normalizeSendVia,
  resolveMailConfig,
  mailConfigured,
  normalizeRefs,
  pickRecipient,
  safeFileName,
  localPathOf,
  readLocalFile,
  replaceLocalImages,
  collectOutgoingAttachments,
  buildEmailHtml,
  buildRichEmailHtml,
  htmlToText,
  stripQuotedReply,
  getHeader,
  defaultCreateTransport,
};
