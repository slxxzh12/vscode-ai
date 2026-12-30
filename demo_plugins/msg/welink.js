// WeLink 群消息通道（基于本机 welink-cli）：
//   登录：<cli_path> auth login
//   收消息：<cli_path> im query-history-message --group-id "<group_id>"
//   发消息：<cli_path> im send-to-group --group-id "<group_id>" --text "<text>"
// 配置项（界面 / 用户目录 env/gitee-release.ini 的 [welink] 块 / 环境变量）：
//   group_id（必填，群 ID）、cli_path（默认 welink-cli）、poll_interval_ms（默认 10000）、enabled（默认 true）。
const fs = require('fs');
const os = require('os');
const path = require('path');
const crypto = require('crypto');
const { execFile, spawn } = require('child_process');
const { MessageChannel } = require('./interface.js');
const { readIniSection, parseEnabled } = require('./_base.js');

const DEFAULT_CLI_PATH = 'welink-cli';
const DEFAULT_POLL_MS = 10000;
const MIN_POLL_MS = 100;
const MAX_POLL_MS = 3600000;
const REQUEST_TIMEOUT_MS = 30000;
const MAX_BACKOFF_MS = 60000;
const AUTH_KEEPALIVE_MS = 20 * 60 * 1000;
const QUERY_COUNT = 5;
const QUERY_DIRECTION = 0;

function queryHistoryArgs(groupId) {
  return [
    'im', 'query-history-message',
    '--group-id', String(groupId),
    '--query-count', String(QUERY_COUNT),
    '--query-direction', String(QUERY_DIRECTION),
  ];
}

const clean = (v, max = 2000) => String(v == null ? '' : v).trim().slice(0, max);

function pick(...vals) {
  for (const v of vals) {
    const s = clean(v);
    if (s) return s;
  }
  return '';
}

function parsePollMs(raw, fallback = DEFAULT_POLL_MS) {
  const s = clean(raw, 40);
  if (!s) return fallback;
  const n = Number(s);
  if (!Number.isFinite(n) || n <= 0) return fallback;
  return Math.min(MAX_POLL_MS, Math.max(MIN_POLL_MS, Math.round(n)));
}

function candidateConfigFiles({ root = '', envFile = '' } = {}) {
  const explicit = clean(envFile, 2000);
  if (explicit) return [explicit];
  const fromEnv = clean(process.env.DEVFLOW_WELINK_CONFIG_FILE || '', 2000);
  if (fromEnv) return [fromEnv];
  const out = [];
  try { out.push(path.join(os.homedir(), 'env', 'gitee-release.ini')); } catch { /* ignore */ }
  if (root) out.push(path.join(String(root), 'env', 'gitee-release.ini'));
  out.push(path.join(process.cwd(), 'env', 'gitee-release.ini'));
  return [...new Set(out)];
}

function readIni(opts = {}) {
  for (const file of candidateConfigFiles(opts)) {
    try {
      if (!file || !fs.existsSync(file)) continue;
      const sec = readIniSection(file, 'welink');
      if (Object.keys(sec).length) return { sec, file };
    } catch { /* ignore */ }
  }
  return { sec: {}, file: '' };
}

function parseTimestamp(v) {
  if (v == null || v === '') return 0;
  if (typeof v === 'number' && Number.isFinite(v)) {
    const n = Math.round(v);
    if (n <= 0) return 0;
    // 秒级时间戳（约 1e9~1e11）转毫秒；毫秒时间戳保持原样
    if (n >= 1e9 && n < 1e11) return n * 1000;
    return n;
  }
  const s = String(v).trim();
  if (!s) return 0;
  if (/^\d+$/.test(s)) return parseTimestamp(Number(s));
  const t = Date.parse(s);
  return Number.isFinite(t) && t > 0 ? t : 0;
}

function fieldOf(obj, names) {
  if (!obj || typeof obj !== 'object' || Array.isArray(obj)) return '';
  for (const n of names) {
    const v = obj[n];
    if (v != null && v !== '') return v;
  }
  const lower = {};
  for (const [k, v] of Object.entries(obj)) lower[k.toLowerCase()] = v;
  for (const n of names) {
    const v = lower[n.toLowerCase()];
    if (v != null && v !== '') return v;
  }
  return '';
}

function scalar(v) {
  if (v == null) return '';
  if (typeof v === 'object') {
    return String(fieldOf(v, ['id', 'userId', 'user_id', 'account', 'name', 'userName', 'user_name', 'text', 'content']) || '').trim();
  }
  return String(v).trim();
}

function hasMessageShape(v) {
  if (!v || typeof v !== 'object' || Array.isArray(v)) return false;
  return !!(fieldOf(v, ['content', 'text', 'message', 'msg', 'msgContent', 'msg_content', 'messageContent', 'message_content', 'responseBody', 'response_body', 'msgBody', 'msg_body'])
    || fieldOf(v, ['msgId', 'msg_id', 'messageId', 'message_id', 'requestId', 'request_id']));
}

function extractList(value, depth = 0) {
  if (Array.isArray(value)) return value;
  if (!value || typeof value !== 'object' || depth > 5) return null;
  for (const key of ['respData', 'chatInfo', 'messages', 'messageList', 'records', 'recordList', 'items', 'rows', 'list', 'history', 'data', 'result', 'results', 'body']) {
    if (!Object.prototype.hasOwnProperty.call(value, key)) continue;
    const sub = value[key];
    if (Array.isArray(sub)) return sub;
    if (sub && typeof sub === 'object') {
      const nested = extractList(sub, depth + 1);
      if (nested) return nested;
    }
  }
  if (hasMessageShape(value)) return [value];
  return null;
}

function tryJson(text) {
  try { return { ok: true, value: JSON.parse(text) }; } catch { return { ok: false }; }
}

// 解析 welink-cli 输出：支持纯 JSON、NDJSON、以及前后带日志行时提取其中 JSON。
function parseCliOutput(stdout) {
  const raw = String(stdout || '').replace(/\u001b\[[0-9;?]*[A-Za-z]/g, '').replace(/^\uFEFF/, '').trim();
  if (!raw) return { parsed: true, list: [] };
  const tries = [];
  const direct = tryJson(raw);
  if (direct.ok) tries.push(direct.value);
  if (!tries.length) {
    const lines = raw.split(/\r?\n/).map((s) => s.trim()).filter(Boolean);
    const objs = [];
    for (const line of lines) {
      if (!line.startsWith('{') && !line.startsWith('[')) continue;
      const r = tryJson(line);
      if (!r.ok) continue;
      if (Array.isArray(r.value)) objs.push(...r.value);
      else objs.push(r.value);
    }
    if (objs.length) tries.push(objs);
  }
  if (!tries.length) {
    for (const [open, close] of [['[', ']'], ['{', '}']]) {
      const i = raw.indexOf(open);
      const j = raw.lastIndexOf(close);
      if (i < 0 || j <= i) continue;
      const r = tryJson(raw.slice(i, j + 1));
      if (r.ok) { tries.push(r.value); break; }
    }
  }
  if (!tries.length) return { parsed: false, list: null, raw };
  for (const v of tries) {
    const list = extractList(v);
    if (list) return { parsed: true, list, raw };
  }
  return { parsed: true, list: null, raw };
}

// WeLink 群消息会拉到全部消息，只处理 @小微助手 的消息（按文本里的 @小微助手 判断）。
const MENTION_RE = /@\s*小微助手/;
function isMentionedText(text) {
  return MENTION_RE.test(String(text || ''));
}
function stripMentionText(text) {
  return String(text || '').replace(/^@\s*小微助手\s*[:：]?\s*/, '').trim();
}

function normalizeMessage(raw, groupId) {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return null;
  let textRaw = fieldOf(raw, ['content', 'text', 'message', 'msg', 'msgContent', 'msg_content', 'messageContent', 'message_content', 'responseBody', 'response_body', 'msgBody', 'msg_body']);
  if (textRaw && typeof textRaw === 'object') textRaw = fieldOf(textRaw, ['text', 'content', 'body', 'value']);
  const text = String(textRaw == null ? '' : textRaw).trim();
  const userId = scalar(fieldOf(raw, ['userId', 'user_id', 'senderId', 'sender_id', 'sender', 'fromId', 'from_id', 'from', 'creatorId', 'creator_id', 'creator', 'senderAccount', 'sender_account', 'userName', 'user_name', 'account']));
  if (!text || !userId) return null;
  const conversationId = clean(groupId) || scalar(fieldOf(raw, ['conversationId', 'conversation_id', 'groupId', 'group_id', 'chatId', 'chat_id']));
  if (!conversationId) return null;
  const timestamp = parseTimestamp(fieldOf(raw, ['timestamp', 'ts', 'time', 'sendTime', 'send_time', 'serverSendTime', 'server_send_time', 'createTime', 'create_time', 'msgTime', 'msg_time', 'date', 'createdAt', 'created_at']));
  let requestId = scalar(fieldOf(raw, ['requestId', 'request_id', 'msgId', 'msg_id', 'messageId', 'message_id', 'id', 'serverId', 'server_id', 'seq', 'messageSeq']));
  if (!requestId) {
    requestId = 'wl_' + crypto.createHash('sha1').update(`${conversationId}\n${userId}\n${timestamp}\n${text}`).digest('hex').slice(0, 16);
  }
  const rawExtra = raw.extra && typeof raw.extra === 'object' && !Array.isArray(raw.extra) ? { ...raw.extra } : {};
  const extra = { ...rawExtra, groupId: conversationId, requestId, msgId: requestId };
  if (timestamp) extra.timestamp = timestamp;
  const chatName = scalar(fieldOf(raw, ['chatName', 'chat_name', 'groupName', 'group_name']));
  if (chatName) extra.chatName = chatName;
  const contentType = scalar(fieldOf(raw, ['contentType', 'content_type', 'msgType', 'msg_type']));
  if (contentType) extra.contentType = contentType;
  if (raw.at === true) extra.at = true;
  if (Array.isArray(raw.atAccountList)) extra.atAccountList = raw.atAccountList.map((x) => String(x || '')).filter(Boolean);
  return { userId, conversationId, text, extra };
}

// 命令输出可能是 UTF-8（welink-cli 自身）或 GBK（Windows cmd 的中文报错），优先按 UTF-8 严格解码，失败再按 GBK 解码，避免乱码。
function decodeOutput(buf) {
  if (typeof buf === 'string') return buf;
  if (!buf || !buf.length) return '';
  try {
    return new TextDecoder('utf-8', { fatal: true }).decode(buf);
  } catch {
    try { return new TextDecoder('gbk').decode(buf); } catch { return Buffer.from(buf).toString('utf8'); }
  }
}

function execOnce(bin, args, opts) {
  return new Promise((resolve, reject) => {
    execFile(bin, args, opts, (err, stdout, stderr) => {
      const out = decodeOutput(stdout);
      const errText = decodeOutput(stderr);
      if (err) {
        const detail = String(errText || out || err.message || err).trim();
        const e = new Error(detail || String(err.message || err));
        e.code = err.code;
        e.stdout = out;
        e.stderr = errText;
        reject(e);
        return;
      }
      resolve({ stdout: out, stderr: errText });
    });
  });
}

async function execCli(cliPath, args, timeoutMs = REQUEST_TIMEOUT_MS) {
  const opts = { timeout: timeoutMs, windowsHide: true, maxBuffer: 16 * 1024 * 1024, encoding: 'buffer' };
  try {
    return await execOnce(cliPath, args, opts);
  } catch (e) {
    if (process.platform === 'win32' && (e.code === 'ENOENT' || e.code === 'EINVAL')) {
      const comspec = process.env.ComSpec || 'cmd.exe';
      return execOnce(comspec, ['/d', '/s', '/c', cliPath, ...args], opts);
    }
    throw e;
  }
}

function isAuthFailure(text) {
  return /auth|login|token|unauthori[sz]ed|not\s*logged|expired|401|403|未登录|请登录|登录失效|鉴权/i.test(String(text || ''));
}

// 解析 `welink-cli auth status` 的输出：true=已登录，false=未登录，null=无法判断。
function parseAuthStatus(stdout) {
  const raw = String(stdout || '').replace(/\u001b\[[0-9;?]*[A-Za-z]/g, '').replace(/^\uFEFF/, '').trim();
  if (!raw) return null;
  const direct = tryJson(raw);
  if (direct.ok && direct.value && typeof direct.value === 'object') {
    const v = direct.value;
    const nested = v.data && typeof v.data === 'object' && !Array.isArray(v.data) ? v.data : v;
    const logged = fieldOf(nested, ['loggedIn', 'logged_in', 'isLoggedIn', 'is_logged_in', 'authenticated', 'isAuthenticated', 'is_authenticated']);
    if (typeof logged === 'boolean') return logged;
    if (typeof logged === 'string') {
      if (/^(true|1|yes|ok)$/i.test(logged.trim())) return true;
      if (/^(false|0|no)$/i.test(logged.trim())) return false;
    }
    const status = String(fieldOf(nested, ['status', 'state', 'loginStatus', 'login_status', 'result']) || '').trim();
    if (status) {
      if (/(not[_ -]?logged|logged[_ -]?out|unauth|expired|none|invalid|fail|false|未登录)/i.test(status)) return false;
      if (/^(logged[_ -]?in|loggedin|authenticated|active|ok|success|valid|true)$/i.test(status)) return true;
    }
    if (fieldOf(nested, ['token', 'accessToken', 'access_token', 'user', 'username', 'userId', 'employeeId', 'account'])) return true;
  }
  if (/(not\s*logged\s*in|not\s*authenticated|logged\s*out|unauth|login\s*required|please\s*login|no\s*token|token\s*(?:is\s*)?[:：]?\s*(?:missing|invalid|expired|none|false|not\s*valid)|未登录|未授权|请登录|登录失效|未认证|无权限)/i.test(raw)) return false;
  if (/(logged\s*in|authenticated|已登录|已认证|登录成功|token\s*(?:is\s*)?[:：]?\s*(?:valid|ok|active|expires?\s+in))/i.test(raw)) return true;
  const flat = raw.toLowerCase();
  if (/^(true|yes|ok|1)$/.test(flat)) return true;
  if (/^(false|no|none|null|0)$/.test(flat)) return false;
  return null;
}

function safeGroupFile(groupId) {
  return String(groupId || '').replace(/[^A-Za-z0-9._-]+/g, '_').slice(0, 80) || 'default';
}

// 把终端里的 ANSI 背景色块 / 光标控制转成纯文本二维码（保留 █ ▀ ▄ 等块字符）。
function terminalQrToText(raw) {
  const input = String(raw || '');
  let bg = 'default';
  let out = '';
  let i = 0;
  while (i < input.length) {
    if (input[i] === '\x1b') {
      const osc = /^\x1b\][^\x07]*(?:\x07|\x1b\\)/.exec(input.slice(i));
      if (osc) { i += osc[0].length; continue; }
      const csi = /^\x1b\[([0-9;?]*)([A-Za-z])/.exec(input.slice(i));
      if (csi) {
        if (csi[2] === 'm') {
          const codes = csi[1].split(';').map((x) => Number(x));
          for (let j = 0; j < codes.length; j += 1) {
            const c = codes[j];
            if (c === 0 || c === 27 || c === 49 || c === 39) bg = 'default';
            else if (c === 7) bg = 'inverse';
            else if (c === 40 || c === 30) bg = 'dark';
            else if (c === 47 || c === 37) bg = 'light';
            else if (c === 48 && codes[j + 1] === 5) { const n = codes[j + 2]; bg = (n <= 16 || n === 0) ? 'dark' : 'light'; j += 2; }
            else if (c === 48 && codes[j + 1] === 2) { const sum = (codes[j + 2] || 0) + (codes[j + 3] || 0) + (codes[j + 4] || 0); bg = sum > 384 ? 'light' : 'dark'; j += 4; }
          }
        }
        i += csi[0].length;
        continue;
      }
      i += 1;
      continue;
    }
    const ch = input[i];
    i += 1;
    if (ch === '\r') continue;
    if (ch === '\n') { out += '\n'; continue; }
    if (bg === 'dark' || bg === 'inverse') out += ch === ' ' ? '█' : ch;
    else if (bg === 'light') out += ch === ' ' ? ' ' : ch;
    else out += ch;
  }
  return out;
}

function extractQrText(text) {
  const lines = String(text || '').split('\n');
  const blocks = [];
  let cur = [];
  for (const line of lines) {
    const hasBlock = /[█▀▄░▒▓]/.test(line);
    const trimmed = line.replace(/\s+$/, '');
    const isAscii = /^[ #]{8,}$/.test(trimmed) && /#/.test(trimmed);
    if (hasBlock || isAscii) {
      cur.push(line.replace(/\x1b\[[0-9;?]*[A-Za-z]/g, ''));
    } else if (cur.length) {
      blocks.push(cur);
      cur = [];
    }
  }
  if (cur.length) blocks.push(cur);
  const good = blocks.filter((b) => b.length >= 3 && Math.max(...b.map((x) => x.length)) >= 6);
  if (!good.length) return '';
  good.sort((a, b) => (b.join('').length - a.join('').length));
  // 去掉首尾纯空白行
  const block = good[0].slice();
  while (block.length && !block[0].trim()) block.shift();
  while (block.length && !block[block.length - 1].trim()) block.pop();
  return block.join('\n');
}

function extractUrl(text) {
  const m = String(text || '').match(/https?:\/\/[^\s"'<>]+/i);
  return m ? m[0].replace(/[),.;]+$/, '') : '';
}

class WelinkChannel extends MessageChannel {
  constructor() {
    super({ name: 'welink', implemented: true });
    this.id = 'welink';
    this.meta = {
      title: { 'zh-CN': 'WeLink 群消息（welink-cli）', en: 'WeLink group (welink-cli)' },
      hint: {
        'zh-CN': '基于本机 welink-cli：启用后如未登录会自动执行 `welink-cli auth login` 让用户完成登录（二维码会显示在本页）；随后用 `im query-history-message --group-id "<群ID>" --query-count 5 --query-direction 0` 拉取群消息（只处理文本中包含 @小微助手 的消息），用 `im send-to-group --group-id "<群ID>" --text "<文本>"` 回复。只需填写群 ID，CLI 路径与扫描频率可保持默认。',
        en: 'Uses local welink-cli: when enabled it runs `welink-cli auth login` if login is needed (QR code appears on this page), then polls with `im query-history-message --group-id "<group_id>" --query-count 5 --query-direction 0` (only messages whose text mentions @小微助手 are handled) and replies with `im send-to-group --group-id "<group_id>" --text "<text>"`. Only the group ID is required; CLI path and poll interval can keep their defaults.',
      },
      fields: [
        {
          key: 'groupId',
          label: { 'zh-CN': '群 ID（group_id）', en: 'Group ID (group_id)' },
          placeholder: { 'zh-CN': '例如 11111111', en: 'e.g. 11111111' },
          dataField: 'wl-group-id',
          example: {
            'zh-CN': 'welink-cli im query-history-message --group-id "11111111" --query-count 5 --query-direction 0\nwelink-cli im send-to-group --group-id "11111111" --text "回复内容"',
            en: 'welink-cli im query-history-message --group-id "11111111" --query-count 5 --query-direction 0\nwelink-cli im send-to-group --group-id "11111111" --text "reply text"',
          },
        },
        {
          key: 'cliPath',
          label: { 'zh-CN': 'CLI 路径（cli_path）', en: 'CLI path (cli_path)' },
          placeholder: { 'zh-CN': '默认 welink-cli', en: 'Default welink-cli' },
          dataField: 'wl-cli-path',
        },
        {
          key: 'pollIntervalMs',
          label: { 'zh-CN': '扫描频率（poll_interval_ms，毫秒）', en: 'Poll interval (poll_interval_ms, ms)' },
          placeholder: { 'zh-CN': '默认 10000', en: 'Default 10000' },
          dataField: 'wl-poll-ms',
        },
      ],
    };
    this.config = {};
    this.since = 0;
    this.seen = new Set();
    this.seenOrder = [];
    this.cursorFile = '';
    this.loginLaunched = false;
    this.authOk = false;
    this.keepaliveTimer = null;
    this.loginProc = null;
    this.loginWatch = null;
    this.loginRaw = '';
    this.hasCursor = false;
    this.sentEchoes = new Map();
    this.state = {
      auth: 'unknown',
      loginPending: false,
      loginQr: '',
      loginText: '',
      loginUrl: '',
      loginError: '',
      loginCli: DEFAULT_CLI_PATH,
    };
    this.running = false;
    this.stopped = true;
    this.ctx = null;
    this.timer = null;
    this.wake = null;
  }

  resolveConfig({ storedConfig = {}, storedEnabled = false, enabledByUser = false, root = '', envFile = '' } = {}) {
    const cfg = storedConfig && typeof storedConfig === 'object' && !Array.isArray(storedConfig) ? storedConfig : {};
    const { sec, file } = readIni({ root, envFile });
    const fileGroup = clean(sec.group_id || sec.groupid || sec.group || '', 200);
    const fileCli = clean(sec.cli_path || sec.clipath || '', 500);
    const filePoll = clean(sec.poll_interval_ms || sec.pollintervalms || sec.poll_ms || '', 40);
    const fileEnabled = parseEnabled(sec.enabled);
    const envGroup = clean(process.env.DEVFLOW_WELINK_GROUP_ID || '', 200);
    const envCli = clean(process.env.DEVFLOW_WELINK_CLI_PATH || '', 500);
    const envPoll = clean(process.env.DEVFLOW_WELINK_POLL_MS || '', 40);
    const storedGroup = clean(cfg.groupId || cfg.group_id || '', 200);
    const storedCli = clean(cfg.cliPath || cfg.cli_path || '', 500);
    const storedPoll = clean(cfg.pollIntervalMs != null ? cfg.pollIntervalMs : (cfg.poll_interval_ms != null ? cfg.poll_interval_ms : ''), 40);

    const groupId = pick(envGroup, storedGroup, fileGroup);
    const cliPath = pick(envCli, storedCli, fileCli, DEFAULT_CLI_PATH);
    const pollIntervalMs = parsePollMs(pick(envPoll, storedPoll, filePoll), DEFAULT_POLL_MS);
    const hasCreds = !!groupId;
    let source = '';
    if (hasCreds) {
      if (envGroup) source = 'env';
      else if (storedGroup) source = 'config';
      else source = 'file';
    }
    let enabled = hasCreds;
    if (enabledByUser) enabled = hasCreds && !!storedEnabled;
    else if (source === 'file' && fileEnabled !== null) enabled = hasCreds && fileEnabled;
    return {
      config: { ...cfg, groupId, cliPath, pollIntervalMs },
      enabled,
      meta: {
        envOverride: !!(envGroup || envCli || envPoll),
        fromFile: source === 'file',
        filePath: source === 'file' ? file : '',
        source,
      },
    };
  }

  isConfigured(cfg) {
    const c = cfg || {};
    return !!(clean(c.groupId || c.group_id));
  }

  async runCli(args, { cliPath = '', timeoutMs = REQUEST_TIMEOUT_MS } = {}) {
    const bin = clean(cliPath || (this.config && (this.config.cliPath || this.config.cli_path)) || DEFAULT_CLI_PATH, 500) || DEFAULT_CLI_PATH;
    return execCli(bin, args, timeoutMs);
  }

  getState() {
    return { ...this.state };
  }

  clearLoginState(cliPath = '') {
    this.loginRaw = '';
    this.state = {
      ...this.state,
      auth: 'logged_in',
      loginPending: false,
      loginQr: '',
      loginText: '',
      loginUrl: '',
      loginError: '',
      loginCli: clean(cliPath || (this.config && this.config.cliPath)) || DEFAULT_CLI_PATH,
    };
  }

  ingestLoginOutput(chunk) {
    const raw = String(chunk || '');
    this.loginRaw = (this.loginRaw + raw).slice(-65536);
    const parse = (src) => {
      const cleaned = terminalQrToText(src).replace(/\x1b\[[0-9;?]*[A-Za-z]/g, '');
      return { cleaned, qr: extractQrText(cleaned), url: extractUrl(cleaned) };
    };
    // 优先用本次增量解析（终端重绘多帧时只保留最新一帧二维码）；增量不完整时回落到累计缓冲
    const fromChunk = parse(raw);
    const fromAll = parse(this.loginRaw);
    const pick = fromChunk.qr && fromChunk.qr.length >= 12 ? fromChunk : fromAll;
    this.state = {
      ...this.state,
      loginQr: pick.qr || this.state.loginQr || '',
      loginText: (pick.cleaned.trim() || '').slice(-2000),
      loginUrl: pick.url || this.state.loginUrl || '',
    };
  }

  async checkAuth(cliPath = '') {
    try {
      const res = await this.runCli(['auth', 'status'], { cliPath });
      const out = `${(res && res.stdout) || ''}${res && res.stderr ? `\n${res.stderr}` : ''}`;
      const v = parseAuthStatus(out);
      if (v === true) return { ok: true, status: 'logged_in', detail: out };
      if (v === false) return { ok: false, status: 'need_login', detail: out };
      return { ok: false, status: 'need_login', detail: out || 'auth status unknown' };
    } catch (e) {
      const detail = String((e && e.message) || e || '').trim() || String((e && (e.stdout || e.stderr)) || '').trim();
      if (e && (e.code === 'ENOENT' || e.code === 'EINVAL')) return { ok: false, status: 'error', detail };
      if (isAuthFailure(detail)) return { ok: false, status: 'need_login', detail };
      return { ok: false, status: isAuthFailure(detail) ? 'need_login' : 'error', detail };
    }
  }

  // 查询登录状态；未登录时可选拉起 `auth login` 并把状态（含二维码文本）写入 getState() 供网页展示。
  async probeLogin({ cliPath = '', launch = true } = {}) {
    const bin = clean(cliPath || (this.config && (this.config.cliPath || this.config.cli_path)) || DEFAULT_CLI_PATH, 500) || DEFAULT_CLI_PATH;
    const st = await this.checkAuth(bin);
    if (st.status === 'logged_in') {
      this.authOk = true;
      this.loginLaunched = false;
      this.clearLoginState(bin);
      return { ok: true, status: 'logged_in', state: this.getState(), cli: bin };
    }
    if (st.status === 'error') {
      this.state = { ...this.state, auth: 'error', loginPending: false, loginCli: bin, loginError: st.detail || '' };
      return { ok: false, status: 'error', error: st.detail || '', state: this.getState(), cli: bin };
    }
    this.state = { ...this.state, auth: 'need_login', loginCli: bin };
    if (launch) this.launchLogin(bin);
    return { ok: false, status: 'need_login', state: this.getState(), cli: bin };
  }

  killLoginProc() {
    const child = this.loginProc;
    this.loginProc = null;
    if (!child) return;
    try { child.kill(); } catch { /* ignore */ }
  }

  stopLoginWatch() {
    if (this.loginWatch) {
      clearInterval(this.loginWatch);
      this.loginWatch = null;
    }
  }

  // 未通过轮询循环启动（如页面手动查询/接口测试）时，拉起登录后自行轮询 auth status：
  // 扫码成功或用户在命令行手动登录完成后自动清掉登录提示。
  startLoginWatch(cliPath) {
    this.stopLoginWatch();
    const bin = clean(cliPath || (this.config && this.config.cliPath) || DEFAULT_CLI_PATH, 500) || DEFAULT_CLI_PATH;
    this.loginWatch = setInterval(() => { void (async () => {
      if (!this.loginProc && !this.state.loginPending) {
        this.stopLoginWatch();
        return;
      }
      const st = await this.checkAuth(bin);
      if (st.status === 'logged_in') {
        this.authOk = true;
        this.loginLaunched = false;
        this.clearLoginState(bin);
        this.killLoginProc();
        this.stopLoginWatch();
        if (this.running) this.startKeepalive();
      }
    })(); }, 2000);
    this.loginWatch.unref?.();
  }

  launchLogin(cliPath = '') {
    const bin = clean(cliPath || (this.config && (this.config.cliPath || this.config.cli_path)) || DEFAULT_CLI_PATH, 500) || DEFAULT_CLI_PATH;
    if (this.loginProc) return true;
    this.loginRaw = '';
    this.state = {
      ...this.state,
      auth: 'need_login',
      loginPending: true,
      loginQr: '',
      loginText: '',
      loginUrl: '',
      loginError: '',
      loginCli: bin,
    };
    try {
      let child;
      if (process.platform === 'win32') {
        const cmd = /\s/.test(bin) ? `"${bin}" auth login` : `${bin} auth login`;
        child = spawn(cmd, { shell: true, stdio: ['ignore', 'pipe', 'pipe'], windowsHide: true });
      } else {
        child = spawn(bin, ['auth', 'login'], { stdio: ['ignore', 'pipe', 'pipe'], windowsHide: true });
      }
      this.loginProc = child;
      const onData = (buf) => { try { this.ingestLoginOutput(decodeOutput(buf)); } catch { /* ignore */ } };
      child.stdout?.on('data', onData);
      child.stderr?.on('data', onData);
      child.on?.('error', (e) => {
        if (this.loginProc === child) this.loginProc = null;
        this.state = { ...this.state, loginPending: false, loginError: String((e && e.message) || e) };
        try { this.ctx?.logger?.warn?.(`welink auth login failed: ${(e && e.message) || e}`); } catch { /* ignore */ }
      });
      child.on?.('close', (code) => {
        if (this.loginProc === child) this.loginProc = null;
        if (code && code !== 0) {
          this.state = { ...this.state, loginPending: false, loginError: `auth login exit ${code}` };
          try { this.ctx?.logger?.warn?.(`welink auth login exited ${code}`); } catch { /* ignore */ }
        } else if (this.state.loginPending) {
          this.state = { ...this.state, loginPending: false };
        }
      });
      if (!this.running) this.startLoginWatch(bin);
      try { this.ctx?.logger?.info?.(`welink auth login launched (hidden, QR shown in web UI): ${bin} auth login`); } catch { /* ignore */ }
      return true;
    } catch (e) {
      this.loginProc = null;
      this.state = { ...this.state, loginPending: false, loginError: String((e && e.message) || e) };
      try { this.ctx?.logger?.warn?.(`welink auth login launch failed: ${(e && e.message) || e}`); } catch { /* ignore */ }
      return false;
    }
  }

  clearKeepalive() {
    if (this.keepaliveTimer) {
      clearInterval(this.keepaliveTimer);
      this.keepaliveTimer = null;
    }
  }

  // 登录完成后每 20 分钟静默执行一次 `auth login` 保持登录活跃（不弹控制台窗口）。
  startKeepalive() {
    this.clearKeepalive();
    const envMs = Number(process.env.DEVFLOW_WELINK_AUTH_KEEPALIVE_MS);
    const ms = Number.isFinite(envMs) && envMs > 0 ? Math.max(20, Math.round(envMs)) : AUTH_KEEPALIVE_MS;
    this.keepaliveTimer = setInterval(() => { void this.keepaliveAuth(); }, ms);
    this.keepaliveTimer.unref?.();
  }

  async keepaliveAuth() {
    if (this.stopped) return false;
    const cliPath = clean(this.config && (this.config.cliPath || this.config.cli_path)) || DEFAULT_CLI_PATH;
    try {
      await this.runCli(['auth', 'login'], { cliPath, timeoutMs: 60000 });
      try { this.ctx?.logger?.info?.('welink auth keepalive ok'); } catch { /* ignore */ }
      return true;
    } catch (e) {
      try { this.ctx?.logger?.warn?.(`welink auth keepalive failed: ${(e && e.message) || e}`); } catch { /* ignore */ }
      return false;
    }
  }

  loadCursor() {
    this.cursorFile = '';
    this.hasCursor = false;
    this.since = 0;
    this.seen = new Set();
    this.seenOrder = [];
    const dir = this.ctx && this.ctx.dir;
    const groupId = clean(this.config && this.config.groupId);
    if (!dir || !groupId) return;
    this.cursorFile = path.join(String(dir), `welink-cursor-${safeGroupFile(groupId)}.json`);
    try {
      if (!fs.existsSync(this.cursorFile)) return;
      const data = JSON.parse(fs.readFileSync(this.cursorFile, 'utf8'));
      if (!data || String(data.groupId || '') !== groupId) return;
      this.hasCursor = true;
      this.since = Number(data.since) || 0;
      for (const id of Array.isArray(data.seenIds) ? data.seenIds : []) {
        const s = clean(id, 200);
        if (!s || this.seen.has(s)) continue;
        this.seen.add(s);
        this.seenOrder.push(s);
      }
    } catch { /* ignore */ }
  }

  saveCursor() {
    if (!this.cursorFile) return;
    try {
      fs.mkdirSync(path.dirname(this.cursorFile), { recursive: true });
      const tmp = this.cursorFile + '.tmp';
      fs.writeFileSync(tmp, JSON.stringify({
        groupId: clean(this.config && this.config.groupId),
        since: this.since,
        seenIds: this.seenOrder.slice(-2000),
      }, null, 2), 'utf8');
      fs.renameSync(tmp, this.cursorFile);
    } catch { /* ignore */ }
  }

  rememberSeen(id) {
    const s = clean(id, 200);
    if (!s || this.seen.has(s)) return;
    this.seen.add(s);
    this.seenOrder.push(s);
    if (this.seenOrder.length > 2000) {
      const old = this.seenOrder.splice(0, this.seenOrder.length - 2000);
      for (const x of old) this.seen.delete(x);
    }
  }

  isOwnRawMessage(raw) {
    const v = fieldOf(raw, ['isSelf', 'is_self', 'self', 'isMine', 'is_mine', 'fromMe', 'from_me', 'direction', 'sendType', 'send_type', 'msgType', 'msg_type']);
    if (v === true || v === 1) return true;
    if (typeof v === 'string' && /^(true|1|self|me|mine|out|sent|send|outgoing)$/i.test(v.trim())) return true;
    return false;
  }

  async pollOnce() {
    const groupId = clean(this.config && (this.config.groupId || this.config.group_id));
    if (!groupId) throw new Error('welink groupId missing');
    const res = await this.runCli(queryHistoryArgs(groupId));
    const parsed = parseCliOutput(res && res.stdout);
    if (!parsed.parsed) throw new Error('welink cli returned invalid JSON');
    const list = Array.isArray(parsed.list) ? parsed.list : [];
    const onMessage = this.ctx && typeof this.ctx.onMessage === 'function' ? this.ctx.onMessage : null;
    const logger = this.ctx && this.ctx.logger;
    const out = [];
    let maxTs = 0;
    const now = Date.now();
    for (const raw of list) {
      const msg = normalizeMessage(raw, groupId);
      if (!msg) continue;
      const id = String(msg.extra.requestId || '');
      const ts = Number(msg.extra.timestamp) || 0;
      if (ts > maxTs) maxTs = ts;
      if (this.isOwnRawMessage(raw)) { if (id) this.rememberSeen(id); continue; }
      if (!isMentionedText(msg.text)) { if (id) this.rememberSeen(id); continue; }
      msg.text = stripMentionText(msg.text);
      if (!msg.text) { if (id) this.rememberSeen(id); continue; }
      if (id && this.seen.has(id)) continue;
      const echoKey = msg.text.trim();
      const echoExp = this.sentEchoes.get(echoKey);
      if (echoExp) {
        if (echoExp > now) { if (id) this.rememberSeen(id); continue; }
        this.sentEchoes.delete(echoKey);
      }
      if (ts > 0 && this.since > 0 && ts < this.since) { this.rememberSeen(id); continue; }
      if (id) this.rememberSeen(id);
      out.push(msg);
    }
    this.hasCursor = true;
    if (list.length > 1) {
      out.sort((a, b) => (Number(a.extra.timestamp) || 0) - (Number(b.extra.timestamp) || 0));
    }
    if (maxTs > this.since) this.since = maxTs;
    let delivered = 0;
    for (const msg of out) {
      delivered++;
      if (!onMessage) continue;
      try {
        Promise.resolve(onMessage(msg)).catch((e) => {
          try { logger?.warn?.(`welink onMessage failed: ${(e && e.message) || e}`); } catch { /* ignore */ }
        });
      } catch (e) {
        try { logger?.warn?.(`welink onMessage failed: ${(e && e.message) || e}`); } catch { /* ignore */ }
      }
    }
    if (out.length || maxTs) this.saveCursor();
    return delivered;
  }

  sleep(ms) {
    return new Promise((resolve) => {
      this.wake = resolve;
      this.timer = setTimeout(() => {
        this.timer = null;
        this.wake = null;
        resolve();
      }, ms);
      this.timer.unref?.();
    });
  }

  // 先用 `auth status` 判断是否已登录；未登录则拉起 `auth login` 并提示用户扫码或手动执行命令，
  // 然后轮询 auth status 等待登录完成，登录后才开始拉群消息。
  async ensureLoggedIn(interval) {
    const cliPath = clean(this.config && this.config.cliPath) || DEFAULT_CLI_PATH;
    if (this.authOk) return true;
    const st = await this.checkAuth(cliPath);
    if (st.status === 'logged_in') {
      this.authOk = true;
      this.loginLaunched = false;
      this.clearLoginState(cliPath);
      this.startKeepalive();
      return true;
    }
    if (st.status === 'error') throw new Error(`welink auth status failed: ${st.detail || 'unknown'}`);
    this.state = { ...this.state, auth: 'need_login', loginCli: cliPath };
    if (!this.loginLaunched) {
      this.loginLaunched = true;
      this.launchLogin(cliPath);
      try {
        this.ctx?.logger?.info?.(
          `welink 未登录：已运行 \`${cliPath} auth login\`，请用 WeLink 扫码登录（二维码已显示在网页「消息接入 → WeLink」页面），或手动运行 \`${cliPath} auth login\`；登录完成后将自动开始拉取消息`,
        );
      } catch { /* ignore */ }
    }
    const waitMs = Math.max(100, Math.min(parsePollMs(interval, DEFAULT_POLL_MS), 3000));
    for (;;) {
      if (this.stopped) return false;
      await this.sleep(waitMs);
      if (this.stopped) return false;
      const cur = await this.checkAuth(cliPath);
      if (cur.status === 'logged_in') {
        this.authOk = true;
        this.loginLaunched = false;
        this.clearLoginState(cliPath);
        if (this.loginProc) this.killLoginProc();
        this.startKeepalive();
        try { this.ctx?.logger?.info?.('welink login completed, polling started'); } catch { /* ignore */ }
        return true;
      }
    }
  }

  async loop() {
    let errors = 0;
    while (!this.stopped) {
      const interval = parsePollMs(this.config && this.config.pollIntervalMs, DEFAULT_POLL_MS);
      try {
        const ready = await this.ensureLoggedIn(interval);
        if (!ready) break;
        const n = await this.pollOnce();
        if (errors > 0) this.ctx?.logger?.info?.('welink poll recovered');
        errors = 0;
        if (n > 0) this.ctx?.logger?.info?.(`welink polled ${n} message(s)`);
      } catch (e) {
        if (this.stopped) break;
        errors++;
        const detail = String((e && e.message) || e);
        this.ctx?.logger?.warn?.(`welink poll failed: ${detail}`);
        if (isAuthFailure(detail)) {
          this.authOk = false;
          this.loginLaunched = false;
          this.clearKeepalive();
          this.state = { ...this.state, auth: 'need_login' };
        }
        const backoff = Math.min(interval * Math.pow(2, Math.min(errors - 1, 4)), MAX_BACKOFF_MS);
        await this.sleep(Math.max(interval, backoff));
        continue;
      }
      if (this.stopped) break;
      await this.sleep(interval);
    }
    this.running = false;
  }

  async start(ctx = {}) {
    await this.stop();
    this.ctx = ctx || {};
    const src = this.ctx.config && typeof this.ctx.config === 'object' && !Array.isArray(this.ctx.config) ? this.ctx.config : {};
    this.config = { ...src };
    this.config.groupId = clean(this.config.groupId || this.config.group_id);
    this.config.cliPath = clean(this.config.cliPath || this.config.cli_path) || DEFAULT_CLI_PATH;
    this.config.pollIntervalMs = parsePollMs(this.config.pollIntervalMs != null ? this.config.pollIntervalMs : this.config.poll_interval_ms, DEFAULT_POLL_MS);
    this.loginLaunched = false;
    this.authOk = false;
    this.clearKeepalive();
    this.stopLoginWatch();
    this.killLoginProc();
    this.state = {
      ...this.state,
      auth: 'unknown',
      loginPending: false,
      loginQr: '',
      loginText: '',
      loginUrl: '',
      loginError: '',
      loginCli: this.config.cliPath,
    };
    this.loadCursor();
    this.stopped = false;
    this.running = true;
    try {
      this.ctx.logger?.info?.(
        `welink polling started: ${this.config.cliPath} ${queryHistoryArgs(this.config.groupId).join(' ')}`,
      );
    } catch { /* ignore */ }
    void this.loop();
  }

  async stop() {
    this.stopped = true;
    this.running = false;
    this.clearKeepalive();
    this.stopLoginWatch();
    this.killLoginProc();
    this.state = { ...this.state, loginPending: false };
    if (this.timer) {
      clearTimeout(this.timer);
      this.timer = null;
    }
    const wake = this.wake;
    this.wake = null;
    if (wake) {
      try { wake(); } catch { /* ignore */ }
    }
  }

  // 接口连通性测试：用配置的 CLI 查询指定群消息，并调用发送命令发一条测试消息
  async testInterface(cfg = {}) {
    const c = cfg && typeof cfg === 'object' && !Array.isArray(cfg) ? cfg : {};
    const groupId = clean(c.groupId || c.group_id);
    const cliPath = clean(c.cliPath || c.cli_path) || DEFAULT_CLI_PATH;
    const checks = [];

    const getCheck = { name: 'get', ok: false, status: null, count: null, invalid: 0, error: null };
    const sendCheck = { name: 'send', ok: false, status: null, error: null };
    if (!groupId) {
      getCheck.error = 'missing_url';
      sendCheck.error = 'missing_url';
      checks.push(getCheck, sendCheck);
      return { ok: false, code: 'missing_config', checks };
    }
    const auth = await this.checkAuth(cliPath);
    if (auth.status !== 'logged_in') {
      this.launchLogin(cliPath);
      const err = auth.status === 'need_login' ? 'need_login' : String(auth.detail || 'auth_status_failed');
      getCheck.error = auth.status === 'need_login' ? 'need_login' : err;
      sendCheck.error = auth.status === 'need_login' ? 'need_login' : err;
      checks.push(getCheck, sendCheck);
      return { ok: false, code: '', checks };
    }
    try {
      const res = await this.runCli(queryHistoryArgs(groupId), { cliPath });
      const parsed = parseCliOutput(res && res.stdout);
      if (!parsed.parsed) {
        getCheck.error = 'invalid_json';
      } else if (!Array.isArray(parsed.list)) {
        getCheck.error = 'invalid_shape';
      } else {
        let invalid = 0;
        for (const raw of parsed.list) {
          if (!normalizeMessage(raw, groupId)) invalid++;
        }
        getCheck.count = parsed.list.length;
        getCheck.invalid = invalid;
        if (invalid > 0) getCheck.error = 'invalid_messages';
        else getCheck.ok = true;
      }
    } catch (e) {
      const detail = String((e && e.message) || e || 'error');
      if (isAuthFailure(detail)) {
        this.launchLogin(cliPath);
        getCheck.error = 'need_login';
      } else {
        getCheck.error = detail;
      }
    }
    checks.push(getCheck);

    try {
      await this.runCli(['im', 'send-to-group', '--group-id', groupId, '--text', 'DevFlow interface test'], { cliPath });
      sendCheck.ok = true;
    } catch (e) {
      const detail = String((e && e.message) || e || 'error');
      if (isAuthFailure(detail)) {
        this.launchLogin(cliPath);
        sendCheck.error = 'need_login';
      } else {
        sendCheck.error = detail;
      }
    }
    checks.push(sendCheck);

    return { ok: checks.every((x) => x.ok), code: groupId ? '' : 'missing_config', checks };
  }

  async send({ conversationId, userId, text, extra } = {}) {
    const groupId = clean((this.config && (this.config.groupId || this.config.group_id)) || conversationId);
    if (!groupId) throw new Error('welink groupId missing');
    const cliPath = clean(this.config && (this.config.cliPath || this.config.cli_path)) || DEFAULT_CLI_PATH;
    const bodyText = String(text || '');
    if (!bodyText.trim()) return;
    try {
      await this.runCli(['im', 'send-to-group', '--group-id', groupId, '--text', bodyText], { cliPath });
      const now = Date.now();
      for (const [k, exp] of this.sentEchoes) if (exp <= now) this.sentEchoes.delete(k);
      this.sentEchoes.set(bodyText.trim(), now + 5 * 60 * 1000);
    } catch (e) {
      throw new Error(`welink send failed: ${(e && e.message) || e}`);
    }
  }
}

module.exports = new WelinkChannel();
