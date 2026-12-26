// 简易 HTTP 轮询消息通道（通用桥接模板）：用户侧只需在本地提供两个接口——
//   GET  getUrl?since=<上次消息时间戳(ms)>  返回 { messages:[{ requestId, timestamp, userId, conversationId, responseBody, extra }] }
//   POST sendUrl                            body { requestId, responseBody, conversationId, userId, text, extra }
// 插件按 pollIntervalMs（界面可改，毫秒）轮询获取消息并交给通用通道核心，回复经 sendUrl 发回。
// 也可在用户目录 env/gitee-release.ini 的 [welink] 块配置：get_url / send_url / token / poll_interval_ms / enabled。
const fs = require('fs');
const os = require('os');
const path = require('path');
const { MessageChannel } = require('./interface.js');
const { readIniSection, parseEnabled } = require('./_base.js');

const DEFAULT_POLL_MS = 5000;
const MIN_POLL_MS = 100;
const MAX_POLL_MS = 3600000;
const REQUEST_TIMEOUT_MS = 15000;
const MAX_BACKOFF_MS = 60000;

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
  if (typeof v === 'number' && Number.isFinite(v)) return v > 0 ? Math.round(v) : 0;
  const s = String(v).trim();
  if (!s) return 0;
  if (/^\d+$/.test(s)) {
    const n = Number(s);
    return n > 0 ? n : 0;
  }
  const t = Date.parse(s);
  return Number.isFinite(t) && t > 0 ? t : 0;
}

function normalizeMessage(raw) {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return null;
  const text = String(raw.responseBody ?? raw.response_body ?? raw.text ?? raw.content ?? '').trim();
  const userId = String(raw.userId ?? raw.user_id ?? raw.from ?? raw.sender ?? '').trim();
  const conversationId = String(raw.conversationId ?? raw.conversation_id ?? raw.chatid ?? raw.chatId ?? userId).trim();
  if (!text || !userId || !conversationId) return null;
  const extra = raw.extra && typeof raw.extra === 'object' && !Array.isArray(raw.extra) ? { ...raw.extra } : {};
  const requestId = String(raw.requestId ?? raw.request_id ?? raw.msgId ?? raw.msg_id ?? raw.id ?? extra.requestId ?? extra.msgId ?? '').trim();
  if (requestId) {
    extra.requestId = requestId;
    extra.msgId = requestId;
  }
  const timestamp = parseTimestamp(raw.timestamp ?? raw.ts ?? raw.time ?? extra.timestamp);
  if (timestamp) extra.timestamp = timestamp;
  return { userId, conversationId, text, extra };
}

class WelinkChannel extends MessageChannel {
  constructor() {
    super({ name: 'welink', implemented: true });
    this.id = 'welink';
    this.meta = {
      title: { 'zh-CN': 'WeLink / HTTP 接口接入', en: 'WeLink / HTTP bridge' },
      hint: {
        'zh-CN': '本地服务提供「获取消息（GET）」「发送消息（POST）」两个接口即可接入；下方直接展示 curl 命令和返回示例，也可在用户目录 env/gitee-release.ini 的 [welink] 块配置。',
        en: 'Provide two local endpoints — GET messages and POST send — to connect; curl commands and response examples are shown directly below. Can also be configured in [welink] of ~/env/gitee-release.ini.',
      },
      fields: [
        {
          key: 'getUrl',
          label: { 'zh-CN': '获取消息接口（GET）', en: 'Get messages URL (GET)' },
          placeholder: { 'zh-CN': 'http://127.0.0.1:8080/messages', en: 'http://127.0.0.1:8080/messages' },
          dataField: 'wl-get-url',
          example: {
            'zh-CN': 'curl "http://127.0.0.1:8080/messages?since=1700000000000"\n\n返回示例（私聊 + 群消息）：\n{\n  "messages": [\n    { "requestId": "m1", "timestamp": 1700000000000, "userId": "zhangsan", "conversationId": "zhangsan", "responseBody": "你好" },\n    { "requestId": "m2", "timestamp": 1700000000001, "userId": "zhangsan", "conversationId": "group-1001", "responseBody": "群里问个问题", "extra": { "chatName": "研发群" } }\n  ]\n}\n说明：私聊 conversationId 填用户 ID；群消息 conversationId 填群 ID，extra.chatName 填群名（可选）；timestamp 为毫秒时间戳，requestId 必填。',
            en: 'curl "http://127.0.0.1:8080/messages?since=1700000000000"\n\nResponse example (private + group messages):\n{\n  "messages": [\n    { "requestId": "m1", "timestamp": 1700000000000, "userId": "zhangsan", "conversationId": "zhangsan", "responseBody": "Hello" },\n    { "requestId": "m2", "timestamp": 1700000000001, "userId": "zhangsan", "conversationId": "group-1001", "responseBody": "A group question", "extra": { "chatName": "R&D Group" } }\n  ]\n}\nNotes: private chat uses conversationId = user ID; group message uses conversationId = group ID and optional extra.chatName; timestamp is in ms; requestId is required.',
          },
        },
        {
          key: 'sendUrl',
          label: { 'zh-CN': '发送消息接口（POST）', en: 'Send message URL (POST)' },
          placeholder: { 'zh-CN': 'http://127.0.0.1:8080/send', en: 'http://127.0.0.1:8080/send' },
          dataField: 'wl-send-url',
          example: {
            'zh-CN': 'curl -X POST "http://127.0.0.1:8080/send" -H "Content-Type: application/json" -d "{\\"requestId\\":\\"m2\\",\\"responseBody\\":\\"这是回复内容\\",\\"conversationId\\":\\"group-1001\\",\\"userId\\":\\"zhangsan\\",\\"text\\":\\"这是回复内容\\",\\"extra\\":{\\"chatName\\":\\"研发群\\"}}"\n\n返回示例：HTTP 200（任意 2xx 即可）\n请求体说明：收到的 requestId 原样回传；回复群消息时 conversationId 用收到的群 ID；responseBody 与 text 均为回复文本。',
            en: 'curl -X POST "http://127.0.0.1:8080/send" -H "Content-Type: application/json" -d "{\\"requestId\\":\\"m2\\",\\"responseBody\\":\\"This is the reply\\",\\"conversationId\\":\\"group-1001\\",\\"userId\\":\\"zhangsan\\",\\"text\\":\\"This is the reply\\",\\"extra\\":{\\"chatName\\":\\"R&D Group\\"}}"\n\nResponse example: HTTP 200 (any 2xx is OK)\nBody notes: echo the received requestId; for a group reply use the received group ID as conversationId; responseBody and text both contain the reply text.',
          },
        },
        {
          key: 'token',
          label: { 'zh-CN': 'Token（可选）', en: 'Token (optional)' },
          placeholder: { 'zh-CN': '请求头 Authorization: Bearer <token>', en: 'Header Authorization: Bearer <token>' },
          dataField: 'wl-token',
          secret: true,
        },
        {
          key: 'pollIntervalMs',
          label: { 'zh-CN': '扫描频率（毫秒）', en: 'Scan interval (ms)' },
          placeholder: { 'zh-CN': '5000', en: '5000' },
          dataField: 'wl-poll-ms',
        },
      ],
    };
    this.config = {};
    this.since = 0;
    this.running = false;
    this.stopped = true;
    this.ctx = null;
    this.timer = null;
    this.wake = null;
  }

  resolveConfig({ storedConfig = {}, storedEnabled = false, enabledByUser = false, root = '', envFile = '' } = {}) {
    const cfg = storedConfig && typeof storedConfig === 'object' && !Array.isArray(storedConfig) ? storedConfig : {};
    const { sec, file } = readIni({ root, envFile });
    const fileGet = clean(sec.get_url || sec.geturl || '');
    const fileSend = clean(sec.send_url || sec.sendurl || '');
    const fileToken = clean(sec.token || sec.secret || '', 500);
    const filePoll = clean(sec.poll_interval_ms || sec.pollintervalms || sec.poll_ms || '', 40);
    const fileEnabled = parseEnabled(sec.enabled);
    const envGet = clean(process.env.DEVFLOW_WELINK_GET_URL || '');
    const envSend = clean(process.env.DEVFLOW_WELINK_SEND_URL || '');
    const envToken = clean(process.env.DEVFLOW_WELINK_TOKEN || '', 500);
    const envPoll = clean(process.env.DEVFLOW_WELINK_POLL_MS || '', 40);
    const storedGet = clean(cfg.getUrl || '');
    const storedSend = clean(cfg.sendUrl || '');
    const storedToken = clean(cfg.token || '', 500);

    const getUrl = pick(envGet, storedGet, fileGet);
    const sendUrl = pick(envSend, storedSend, fileSend);
    const token = pick(envToken, storedToken, fileToken);
    const pollIntervalMs = parsePollMs(pick(envPoll, cfg.pollIntervalMs, filePoll), DEFAULT_POLL_MS);
    const hasCreds = !!(getUrl && sendUrl);
    let source = '';
    if (hasCreds) {
      if (envGet && envSend) source = 'env';
      else if (storedGet && storedSend) source = 'config';
      else source = 'file';
    }
    let enabled = hasCreds;
    if (enabledByUser) enabled = hasCreds && !!storedEnabled;
    else if (source === 'file' && fileEnabled !== null) enabled = hasCreds && fileEnabled;
    return {
      config: { ...cfg, getUrl, sendUrl, token, pollIntervalMs },
      enabled,
      meta: {
        envOverride: !!(envGet || envSend || envToken),
        fromFile: source === 'file',
        filePath: source === 'file' ? file : '',
        source,
      },
    };
  }

  isConfigured(cfg) {
    const c = cfg || {};
    return !!(clean(c.getUrl) && clean(c.sendUrl));
  }

  authHeaders() {
    const headers = { Accept: 'application/json' };
    const token = clean(this.config && this.config.token, 500);
    if (token) headers.Authorization = `Bearer ${token}`;
    return headers;
  }

  async pollOnce() {
    const base = clean(this.config && this.config.getUrl);
    if (!base) throw new Error('welink getUrl missing');
    const url = new URL(base);
    if (this.since) url.searchParams.set('since', String(this.since));
    const res = await fetch(url, {
      method: 'GET',
      headers: this.authHeaders(),
      signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
    });
    if (!res.ok) throw new Error(`welink get failed: http ${res.status}`);
    const data = await res.json().catch(() => null);
    const list = Array.isArray(data) ? data : (data && Array.isArray(data.messages) ? data.messages : []);
    const onMessage = this.ctx && typeof this.ctx.onMessage === 'function' ? this.ctx.onMessage : null;
    const logger = this.ctx && this.ctx.logger;
    let delivered = 0;
    let maxTs = 0;
    for (const raw of list) {
      const msg = normalizeMessage(raw);
      if (!msg) continue;
      delivered++;
      const ts = Number(msg.extra && msg.extra.timestamp) || 0;
      if (ts > maxTs) maxTs = ts;
      if (!onMessage) continue;
      try {
        Promise.resolve(onMessage(msg)).catch((e) => {
          try { logger?.warn?.(`welink onMessage failed: ${(e && e.message) || e}`); } catch { /* ignore */ }
        });
      } catch (e) {
        try { logger?.warn?.(`welink onMessage failed: ${(e && e.message) || e}`); } catch { /* ignore */ }
      }
    }
    if (maxTs > this.since) this.since = maxTs;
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

  async loop() {
    let errors = 0;
    while (!this.stopped) {
      const interval = parsePollMs(this.config && this.config.pollIntervalMs, DEFAULT_POLL_MS);
      try {
        const n = await this.pollOnce();
        if (errors > 0) this.ctx?.logger?.info?.('welink poll recovered');
        errors = 0;
        if (n > 0) this.ctx?.logger?.info?.(`welink polled ${n} message(s)`);
      } catch (e) {
        if (this.stopped) break;
        errors++;
        const detail = String((e && e.message) || e);
        this.ctx?.logger?.warn?.(`welink poll failed: ${detail}`);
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
    if (!this.config.pollIntervalMs) this.config.pollIntervalMs = DEFAULT_POLL_MS;
    this.stopped = false;
    this.running = true;
    try { this.ctx.logger?.info?.('welink polling started'); } catch { /* ignore */ }
    void this.loop();
  }

  async stop() {
    this.stopped = true;
    this.running = false;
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

  // 接口连通性测试：GET 校验返回结构与消息字段，POST 递交一条标记为测试的消息
  async testInterface(cfg = {}) {
    const c = cfg && typeof cfg === 'object' && !Array.isArray(cfg) ? cfg : {};
    const getUrl = clean(c.getUrl);
    const sendUrl = clean(c.sendUrl);
    const token = clean(c.token, 500);
    const headers = { Accept: 'application/json' };
    if (token) headers.Authorization = `Bearer ${token}`;
    const checks = [];

    const getCheck = { name: 'get', ok: false, status: null, count: null, invalid: 0, error: null };
    if (!getUrl) {
      getCheck.error = 'missing_url';
    } else {
      try {
        const res = await fetch(getUrl, { method: 'GET', headers, signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS) });
        getCheck.status = res.status;
        if (!res.ok) {
          getCheck.error = `http_${res.status}`;
        } else {
          const data = await res.json().catch(() => null);
          const validShape = Array.isArray(data) || !!(data && typeof data === 'object' && Array.isArray(data.messages));
          if (data == null) {
            getCheck.error = 'invalid_json';
          } else if (!validShape) {
            getCheck.error = 'invalid_shape';
          } else {
            const list = Array.isArray(data) ? data : data.messages;
            let invalid = 0;
            for (const raw of list) {
              const msg = normalizeMessage(raw);
              if (!msg || !msg.extra.requestId || !msg.extra.timestamp) invalid++;
            }
            getCheck.count = list.length;
            getCheck.invalid = invalid;
            if (invalid > 0) getCheck.error = 'invalid_messages';
            else getCheck.ok = true;
          }
        }
      } catch (e) {
        getCheck.error = String((e && e.message) || e || 'network_error');
      }
    }
    checks.push(getCheck);

    const sendCheck = { name: 'send', ok: false, status: null, error: null };
    if (!sendUrl) {
      sendCheck.error = 'missing_url';
    } else {
      try {
        const res = await fetch(sendUrl, {
          method: 'POST',
          headers: { ...headers, 'Content-Type': 'application/json' },
          body: JSON.stringify({
            requestId: '',
            responseBody: 'DevFlow interface test',
            conversationId: 'df-interface-test',
            userId: 'df-interface-test',
            text: 'DevFlow interface test',
            extra: { test: true, ts: Date.now() },
          }),
          signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
        });
        sendCheck.status = res.status;
        if (!res.ok) sendCheck.error = `http_${res.status}`;
        else sendCheck.ok = true;
      } catch (e) {
        sendCheck.error = String((e && e.message) || e || 'network_error');
      }
    }
    checks.push(sendCheck);

    return { ok: checks.every((x) => x.ok), code: getUrl && sendUrl ? '' : 'missing_config', checks };
  }

  async send({ conversationId, userId, text, extra } = {}) {
    const base = clean(this.config && this.config.sendUrl);
    if (!base) throw new Error('welink sendUrl missing');
    const ex = extra && typeof extra === 'object' && !Array.isArray(extra) ? extra : {};
    const headers = { ...this.authHeaders(), 'Content-Type': 'application/json' };
    const bodyText = String(text || '');
    const requestId = String(ex.requestId || ex.msgId || '');
    const res = await fetch(base, {
      method: 'POST',
      headers,
      body: JSON.stringify({
        requestId,
        responseBody: bodyText,
        conversationId: String(conversationId || ''),
        userId: String(userId || ''),
        text: bodyText,
        extra: ex,
      }),
      signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
    });
    if (!res.ok) throw new Error(`welink send failed: http ${res.status}`);
  }
}

module.exports = new WelinkChannel();
