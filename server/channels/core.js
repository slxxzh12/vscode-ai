import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { createChannelStore } from './store.js';
import { loadChannelPlugin, channelPluginInfo } from './plugin.js';
import { runJsEmail } from './js-email.js';
import { createChannelGateway } from './gateway/client.js';
import { parseSlashCommand, parseCronSpec, parseWorkflowCommand, splitMessageText } from './commands.js';
import { createTaskFromInput } from '../scheduler/task-create.js';
import { stripAnsi } from '../workflow-marker.js';
import { workflowDirHint } from '../workflow-guard.js';
import { buildLaunchCommand, agentSupportsPromptArg, isClaudeAgent, isOpencodeAgent, probeOpencodeAutoSupport } from '../agent-resume.js';
import { pickUsableAgent } from '../agent-availability.js';
import { createTurnMonitor } from './turn-monitor.js';
import { createMessageWorkflow } from './message-workflow.js';
import { t } from '../i18n.js';
import { VERSION } from '../version.js';

const LOG_MAX = 200;
// TUI 进度条/边框/旋转指示器等装饰字符：它们会与模型流式输出交错出现在 PTY 原始流里，
// 做完成标记检测与回复提取前要先剔除，否则标记会被拆开（如 DF_DONE⬝⬝⬝:id:0）。
const TUI_NOISE_RE = /[\u2500-\u257F\u2580-\u259F\u25A0-\u25FF\u2800-\u28FF\u2B1D]/g;
const DONE_TAIL_CHARS = 16384;
const RESTORE_BOOT_MS = 20000;
// 重启/重载后先等系统稳定一段时间再发启动通知，避免快速重启期间反复往群里发消息
const STARTUP_NOTICE_DELAY_MS = 20000;
function stripTuiNoise(s) { return String(s || '').replace(TUI_NOISE_RE, ''); }
const TOKEN_TTL_MS = 24 * 60 * 60 * 1000;
const CHAT_MAX_LEN = 3500;
const JOB_RUNNING = 3;
const JOB_QUEUED = 0;
const JOB_PENDING = 4;

function errText(e) { return String((e && e.message) || e || 'error'); }

export function createChannels({
  dir,
  root = process.cwd(),
  port = 22222,
  version = VERSION,
  sessionManager = null,
  scheduler = null,
  projects = null,
  resolveAgent = () => ({ id: 'opencode', cmd: 'opencode' }),
  listAgents = null,
  getDefaultProjectId = null,
  resolveWorkflow = null,
  restoreSessionById = null,
  stopJob = null,
  prepareAgentCreate = null,
  logger = console,
  launchDelayMs = 1200,
  restoreDelayMs = 1600,
  restoreReadyTimeoutMs = RESTORE_BOOT_MS,
  startupNoticeDelayMs = STARTUP_NOTICE_DELAY_MS,
  turnIdleMs = 180000,
  turnReplyIdleMs = 5000,
  turnMaxMs = 30 * 60 * 1000,
  progressIntervalMs = 5000,
  progressMaxPerTurn = 10,
  progressMaxLen = 500,
  workflowPollMs = 5000,
  nudgeIdleMs = 15000,
  nudgeIntervalMs = 15000,
  nudgeMax = 10,
  agentReadyQuietMs = 600,
  agentReadyTimeoutMs = 15000,
  enableChannelGateway = true,
  channelGatewayFactory = createChannelGateway,
  kv = null,
  sec = null,
  isLeader = () => true,
} = {}) {
  const store = createChannelStore({ dir, root, logger, kv, sec });
  const logs = [];
  const adapters = new Map();
  const states = {};
  const startupPending = new Map();
  const startupLastTryAt = new Map();
  const startupBusy = new Set();
  const gatewayConsumers = new Map();
  let gatewayMonitor = null;
  let gatewayDirty = false;
  const gateway = enableChannelGateway
    ? channelGatewayFactory({
      dir, root, port,
      logger: { warn: (m) => { try { addLog('gateway', 'warn', String(m || '').replace(/^\[channel-gateway\]\s*/, '')); } catch { /* ignore */ } } },
    })
    : null;
  for (const id of store.channelIds()) states[id] = { running: false, error: null, implemented: null, pluginPath: '' };
  const tokens = new Map();
  const tokensFile = path.join(dir, 'channel-tokens.json');
  (function loadTokens() {
    try {
      if (!fs.existsSync(tokensFile)) return;
      const o = JSON.parse(fs.readFileSync(tokensFile, 'utf8'));
      const now = Date.now();
      for (const [k, v] of Object.entries(o && typeof o === 'object' && !Array.isArray(o) ? o : {})) {
        if (!v || typeof v !== 'object' || !Number(v.expiresAt) || Number(v.expiresAt) <= now) continue;
        tokens.set(k, v);
      }
    } catch { /* ignore */ }
  })();
  function persistTokens() {
    try {
      const now = Date.now();
      const out = {};
      for (const [k, v] of tokens) {
        if (v && Number(v.expiresAt) > now) out[k] = v;
        else tokens.delete(k);
      }
      fs.mkdirSync(dir, { recursive: true });
      fs.writeFileSync(tokensFile, JSON.stringify(out), 'utf8');
    } catch { /* ignore */ }
  }
  const seenMsgIds = new Map();
  const projectLocks = new Map();
  const activeTurns = new Map();
  const workflowWatches = new Map();
  const lastWorkflowByProject = new Map();
  const promptedProjects = new Set();
  const readyAtBySession = new Map();
  const readySessions = new Set();
  let started = false;
  let stopping = false;

  function addLog(channel, level, text) {
    const item = { ts: Date.now(), channel, level, text: String(text || '').slice(0, 2000) };
    logs.push(item);
    if (logs.length > LOG_MAX) logs.shift();
    try { logger?.[level === 'error' ? 'warn' : 'info']?.(`[channel:${channel}] ${item.text}`); } catch { /* ignore */ }
  }

  // 插件可在实例上声明 capabilities（如 email：noSplit/noProgress/noStartupNotice/attachments/silentUnbound/sendGapMs）
  function channelCapValue(channel, key) {
    try {
      const mod = store.channelModule ? store.channelModule(channel) : null;
      return mod && mod.capabilities ? mod.capabilities[key] : undefined;
    } catch { return undefined; }
  }

  function channelCap(channel, key) {
    return !!channelCapValue(channel, key);
  }

  // 按通道串行化发送并保证最小发送间隔（capabilities.sendGapMs），避免触发平台频率风控
  const sendChains = new Map();
  function throttleSend(channel, fn) {
    const gap = Number(channelCapValue(channel, 'sendGapMs')) || 0;
    if (gap <= 0) return fn();
    const st = sendChains.get(channel) || { tail: Promise.resolve(), lastAt: 0 };
    sendChains.set(channel, st);
    const run = st.tail.then(async () => {
      const wait = st.lastAt + gap - Date.now();
      if (wait > 0) await new Promise((r) => setTimeout(r, wait));
      try { await fn(); } finally { st.lastAt = Date.now(); }
    });
    st.tail = run.catch(() => {});
    return run;
  }

  function normalizeOutgoingAttachments(raw) {
    if (!Array.isArray(raw)) return [];
    const out = [];
    for (const it of raw) {
      if (typeof it === 'string') {
        const p = it.trim();
        if (p) out.push({ path: p });
      } else if (it && typeof it === 'object' && typeof it.path === 'string' && it.path.trim()) {
        out.push({ ...it, path: it.path.trim() });
      }
      if (out.length >= 20) break;
    }
    return out;
  }

  function incomingAttachments(msg) {
    const list = msg && msg.extra && Array.isArray(msg.extra.attachments) ? msg.extra.attachments : [];
    const out = [];
    for (const it of list) {
      if (typeof it === 'string' && it.trim()) out.push({ path: it.trim(), kind: '', name: '', mime: '', size: 0 });
      else if (it && typeof it === 'object' && typeof it.path === 'string' && it.path.trim()) {
        out.push({
          path: it.path.trim(),
          kind: String(it.kind || '').trim(),
          name: String(it.name || '').trim(),
          mime: String(it.mime || '').trim(),
          size: Number(it.size) || 0,
        });
      }
      if (out.length >= 20) break;
    }
    return out;
  }

  function oneLine(s) { return String(s == null ? '' : s).replace(/[\r\n\t]+/g, ' ').trim(); }

  function slotConfig(slot) {
    const eff = store.effectiveChannel(slot);
    return { pluginPath: eff.pluginPath, config: eff.config || {} };
  }

  function slotEnabled(slot) {
    return store.effectiveChannel(slot).enabled;
  }

  function stopGatewayMonitor() {
    if (!gatewayMonitor) return;
    try { gatewayMonitor.stop(); } catch { /* ignore */ }
    gatewayMonitor = null;
  }

  async function ensureGatewayMonitor() {
    if (!gateway || gatewayMonitor) return;
    gatewayMonitor = gateway.startMonitor({
      onLog: (it) => {
        const slot = String(it?.channel || 'gateway');
        const level = it?.level === 'error' ? 'error' : (it?.level === 'warn' ? 'warn' : 'info');
        addLog(slot, level, it?.text || '');
      },
      onStatus: (channels) => {
        for (const [slot, st] of Object.entries(channels || {})) {
          if (!gatewayConsumers.has(slot) || !states[slot]) continue;
          states[slot] = {
            ...states[slot],
            running: !!(st && st.running),
            error: (st && st.error) || null,
            implemented: true,
            gateway: true,
          };
          void flushStartupNotice(slot);
        }
      },
    });
  }

  async function startSlot(slot) {
    if (!states[slot]) states[slot] = { running: false, error: null, implemented: null, pluginPath: '' };
    if (!isLeader()) {
      states[slot] = { ...states[slot], running: false, error: null };
      return;
    }
    const info = slotConfig(slot);
    states[slot] = { ...states[slot], pluginPath: info.pluginPath, error: null };
    const eff = store.effectiveChannel(slot);
    if (!eff.enabled) {
      states[slot].running = false;
      states[slot].implemented = null;
      return;
    }
    queueStartupNotice(slot);
    const hasWatch = typeof store.channelModule?.(slot)?.startWatch === 'function';
    if (hasWatch && gateway) {
      let gwInfo = null;
      try {
        gwInfo = await gateway.ensure();
        adapters.set(slot, {
          name: slot,
          implemented: true,
          gateway: true,
          send: (msg) => gateway.send(slot, msg),
          stop: async () => {},
        });
        const consumer = gateway.startConsumer(slot, (msg) => handleIncomingQueued(slot, msg));
        gatewayConsumers.set(slot, consumer);
        ensureGatewayMonitor();
        states[slot] = { ...states[slot], running: true, error: null, implemented: true, gateway: true };
        addLog(slot, 'info', `channel gateway active (pid ${gwInfo?.pid || '?'})`);
        void flushStartupNotice(slot);
        return;
      } catch (e) {
        addLog(slot, 'warn', `channel gateway unavailable, fallback in-process: ${errText(e)}`);
        try { gatewayConsumers.get(slot)?.stop?.(); } catch { /* ignore */ }
        gatewayConsumers.delete(slot);
        adapters.delete(slot);
      }
    }
    let plugin = null;
    try {
      plugin = await loadChannelPlugin({ root, pluginPath: info.pluginPath });
      states[slot].implemented = plugin.implemented;
      if (!plugin.implemented) {
        states[slot].running = false;
        states[slot].error = 'not-implemented';
        addLog(slot, 'warn', 'plugin is a template (implemented=false), not started');
        return;
      }
      const chLog = {
        info: (m) => addLog(slot, 'info', m),
        warn: (m) => addLog(slot, 'warn', m),
        error: (m) => addLog(slot, 'error', m),
        debug: () => {},
      };
      const onMessage = (msg) => handleIncomingQueued(slot, msg);
      if (hasWatch && typeof plugin.raw?.startWatch === 'function') {
        await plugin.raw.startWatch({
          config: info.config,
          getConfig: () => store.effectiveChannel(slot),
          root,
          dir,
          logger: chLog,
          onMessage,
          onState: (st) => {
            if (!states[slot]) states[slot] = { running: false, error: null, implemented: null, pluginPath: '' };
            states[slot] = { ...states[slot], ...(st && typeof st === 'object' ? st : {}) };
            void flushStartupNotice(slot);
          },
        });
        adapters.set(slot, plugin);
        addLog(slot, 'info', `channel watcher started: ${plugin.name || slot}`);
        void flushStartupNotice(slot);
        return;
      }
      await plugin.start({
        config: info.config,
        getConfig: () => store.effectiveChannel(slot),
        root,
        dir,
        logger: chLog,
        onMessage,
      });
      adapters.set(slot, plugin);
      states[slot].running = true;
      addLog(slot, 'info', `channel started: ${plugin.name || slot}`);
      await flushStartupNotice(slot);
    } catch (e) {
      if (plugin) { try { await plugin.stop(); } catch { /* ignore */ } }
      adapters.delete(slot);
      states[slot].running = false;
      states[slot].error = errText(e);
      addLog(slot, 'error', `channel start failed: ${errText(e)}`);
    }
  }

  async function stopSlot(slot) {
    if (!states[slot]) states[slot] = { running: false, error: null, implemented: null, pluginPath: '' };
    dropStartupNotice(slot);
    startupLastTryAt.delete(slot);
    const consumer = gatewayConsumers.get(slot);
    if (consumer) {
      gatewayConsumers.delete(slot);
      try { consumer.stop?.(); } catch { /* ignore */ }
    }
    const adapter = adapters.get(slot);
    adapters.delete(slot);
    states[slot].running = false;
    if (!adapter) return;
    if (adapter.gateway) return;
    try {
      if (typeof adapter.raw?.stopWatch === 'function') await adapter.raw.stopWatch();
      else await adapter.stop();
    } catch (e) { addLog(slot, 'warn', `channel stop failed: ${errText(e)}`); }
  }

  async function reload() {
    stopping = false;
    try { store.reloadConfig(); } catch { /* ignore */ }
    if (!isLeader()) {
      await Promise.all(store.channelIds().map((s) => stopSlot(s)));
      started = false;
      if (gateway) { try { await gateway.shutdown(); } catch { /* ignore */ } }
      return;
    }
    const ids = store.channelIds();
    await Promise.all(ids.map((s) => stopSlot(s)));
    await Promise.all(ids.map((s) => startSlot(s)));
    started = true;
    if (gateway) {
      if (gatewayConsumers.size) {
        if (gatewayDirty) {
          try { await gateway.reload(); } catch (e) { addLog('gateway', 'warn', `gateway reload failed: ${errText(e)}`); }
        }
      } else {
        stopGatewayMonitor();
        try { await gateway.shutdown(); } catch { /* ignore */ }
      }
    }
    gatewayDirty = false;
  }

  // 公共任务监控（turn-monitor）：持续扫描 pending/running 消息，
  // 对失去轮监听（如服务重启）但会话仍在的任务继续跟踪并按 marker 回写最终结果；
  // 恢复后的会话空闲时自动补发本轮提示词让 Agent 继续，超时才标记失败。
  let turnMonitor = null;

  function markStaleFailed(m) {
    try { store.updateMessage(m.id, { status: 'failed', answer: t('channels.bot.interrupted'), repliedAt: Date.now() }); } catch { /* ignore */ }
  }

  function parseRecoveredReply(raw, marker) {
    const parsed = extractReplyJsonByMarker(raw, marker);
    if (!parsed) return null;
    const replyText = String(parsed.reply == null ? '' : parsed.reply).trim();
    const status = String(parsed.status || '').trim().toLowerCase();
    const replyStatus = status === 'failed' ? 'failed' : 'ok';
    let out = replyText;
    if (!out) out = replyStatus === 'failed' ? t('channels.bot.reply_failed') : t('channels.bot.reply_empty');
    return { out, replyStatus, attachments: Array.isArray(parsed.attachments) ? parsed.attachments : [] };
  }

  async function completeRecoveredMessage(m, parsed) {
    try { store.updateMessage(m.id, { answer: parsed.out, repliedAt: Date.now(), status: parsed.replyStatus === 'failed' ? 'failed' : 'done' }); } catch { /* ignore */ }
    if (!m.simulated && parsed.out) {
      try {
        const extra = m.channel === 'dingtalk'
          ? { conversationType: '2' }
          : (m.channel === 'weixin' ? { chatid: m.conversationId, chattype: 'group' } : {});
        await sendRaw(m.channel, { conversationId: m.conversationId, userId: m.userId, extra }, parsed.out, { final: true, status: parsed.replyStatus }, parsed.attachments);
      } catch { /* ignore */ }
    }
    addLog(m.channel, 'info', `recovered interrupted message ${m.id}`);
  }

  function buildRecoveryPrompt(m, markerOverride = '') {
    const marker = String(markerOverride || m.marker || '');
    if (!marker) return '';
    const synthetic = { userId: m.userId, conversationId: m.conversationId, extra: m.simulated ? { simulated: true } : {} };
    let project = null;
    try { project = resolveProject(m.channel, m.userId, synthetic); } catch { project = null; }
    if (project && project.error) project = null;
    try {
      return chatPromptWithTool(m.channel, synthetic, project || { id: '' }, String(m.question || ''), marker, false);
    } catch { return ''; }
  }

  function ensureTurnMonitor() {
    if (turnMonitor) return turnMonitor;
    turnMonitor = createTurnMonitor({
      store,
      sessionManager,
      isHandled: (m) => {
        for (const turn of activeTurns.values()) {
          if (!turn || turn.done) continue;
          if ((turn.sessionId && m.sessionId && turn.sessionId === m.sessionId)
            || (turn.marker && m.marker && turn.marker === m.marker)) return true;
        }
        return false;
      },
      parseReply: (raw, marker) => parseRecoveredReply(raw, marker),
      completeMessage: (m, parsed) => completeRecoveredMessage(m, parsed),
      buildPrompt: (m, marker) => buildRecoveryPrompt(m, marker),
      onResend: (m, prompt) => {
        const agent = agentFromRecord({ agentId: m.agentId, agentCmd: m.agentId }) || { id: m.agentId || 'opencode', cmd: m.agentId || 'opencode' };
        void submitPromptText(m.sessionId, agent, prompt).catch(() => {});
      },
      markFailed: (m) => markStaleFailed(m),
      log: (channel, level, text) => addLog(channel, level, text),
      intervalMs: 3000,
      resendAfterMs: 20000,
      idleFailMs: turnIdleMs,
      maxWatchMs: turnMaxMs,
    });
    return turnMonitor;
  }

  async function recoverInterrupted() {
    const mon = ensureTurnMonitor();
    mon.start();
    mon.scan();
  }

  async function start() {
    if (!isLeader()) {
      addLog('channels', 'info', 'not leader, skip message scanning/connection');
      return status();
    }
    if (started) return status();
    await reload();
    ensureTurnMonitor().start();
    return status();
  }

  async function stop() {
    stopping = true;
    for (const w of workflowWatches.values()) { if (w.timer) clearTimeout(w.timer); }
    workflowWatches.clear();
    await Promise.all(store.channelIds().map((s) => stopSlot(s)));
    started = false;
    try { turnMonitor?.stop(); } catch { /* ignore */ }
    stopGatewayMonitor();
    if (gateway) { try { await gateway.shutdown(); } catch { /* ignore */ } }
  }

  function status() {
    const cfg = store.raw();
    const channels = {};
    for (const id of store.channelIds()) {
      const eff = store.effectiveChannel(id);
      let extra = {};
      try {
        const mod = store.channelModule?.(id);
        if (mod && typeof mod.getState === 'function') extra = mod.getState() || {};
      } catch { extra = {}; }
      channels[id] = {
        ...extra,
        ...(states[id] || { running: false, error: null, implemented: null, pluginPath: '' }),
        enabled: eff.enabled,
        plugin: channelPluginInfo(root, eff.pluginPath),
      };
    }
    return { started, accessMode: cfg.accessMode, channels };
  }

  function publicConfig() {
    const cfg = store.publicConfig();
    return {
      ...cfg,
      conversationSessions: store.listConversationSessions().map((s) => ({
        key: s.key, channel: s.channel, conversationId: s.conversationId,
        name: s.name || '', cwd: s.cwd, agentId: s.agentId, updatedAt: s.updatedAt,
        simulated: s.simulated === true,
        workflowPaths: Array.isArray(s.workflowPaths) ? s.workflowPaths : [],
        lastWorkflowJobId: s.lastWorkflowJobId || '',
      })),
      agentSessions: (typeof store.listAgentSessions === 'function' ? store.listAgentSessions() : []).map((s) => ({
        key: s.key, channel: s.channel, conversationId: s.conversationId,
        name: s.name || '', cwd: s.cwd, agentId: s.agentId, updatedAt: s.updatedAt,
        simulated: s.simulated === true,
        workflowPaths: Array.isArray(s.workflowPaths) ? s.workflowPaths : [],
        lastWorkflowJobId: s.lastWorkflowJobId || '',
      })),
      port,
      version,
      status: status(),
      logs: logs.slice(-80),
    };
  }

  async function updateConfig(patch) {
    const p = patch && typeof patch === 'object' ? patch : {};
    gatewayDirty = !!(p.channels !== undefined || Object.keys(p).some((k) => !['accessMode', 'whitelist', 'bindings', 'conversations', 'workDir', 'defaultAgent', 'channels'].includes(k)));
    const saved = store.update(patch);
    if (started && isLeader()) await reload();
    return publicConfig();
  }

  function issueToken(ctx) {
    const token = 'ch_' + crypto.randomBytes(16).toString('hex');
    tokens.set(token, { ...ctx, expiresAt: Date.now() + TOKEN_TTL_MS });
    persistTokens();
    return token;
  }

  function verifyToken(token) {
    const t = String(token || '').trim();
    if (!t) return null;
    const hit = tokens.get(t);
    if (!hit) return null;
    if (hit.expiresAt <= Date.now()) { tokens.delete(t); persistTokens(); return null; }
    return { ...hit };
  }

  function recordTaskOrigin(task, origin) {
    if (!task || !task.id || !origin) return;
    store.recordTaskOrigin(task.id, origin);
  }

  function checkAccess(channel, msg) {
    return store.isAllowed(channel, msg);
  }

  function isJsEmailEnabled() {
    try {
      const eff = store.effectiveChannel('email');
      const v = eff && eff.config ? eff.config.jsEmail : false;
      return v === true || v === 1 || v === 'true' || v === '1';
    } catch { return false; }
  }

  async function sendEmailMessage(msg) {
    const adapter = adapters.get('email');
    if (!adapter) throw new Error('channel-not-running');
    if (!isJsEmailEnabled()) return adapter.send(msg);
    const eff = store.effectiveChannel('email');
    let r;
    try {
      r = await runJsEmail({
        root,
        message: msg,
        config: (eff && eff.config) || {},
        sendDefault: (payload) => adapter.send(payload),
        logger: { warn: (m) => addLog('email', 'warn', m) },
      });
    } catch (e) {
      addLog('email', 'warn', `js email failed: ${errText(e)}`);
      throw e;
    }
    if (!r || !r.handled) return adapter.send(msg);
    return r.result;
  }

  async function sendRaw(channel, msg, text, meta = null, attachments = null) {
    if (meta && meta.kind === 'progress' && channelCap(channel, 'noProgress')) return { ok: true, sent: 0, failed: 0, error: '' };
    const rawText = String(text == null ? '' : text);
    const noSplit = channelCap(channel, 'noSplit');
    const parts = noSplit ? (rawText ? [rawText] : []) : splitMessageText(rawText, CHAT_MAX_LEN);
    const atts = channelCap(channel, 'attachments') ? normalizeOutgoingAttachments(attachments) : [];
    if (!parts.length && !atts.length) return { ok: true, sent: 0, failed: 0, error: '' };
    const chunks = parts.length ? parts : [''];
    const sink = typeof msg?._replySink === 'function' ? msg._replySink : null;
    if (sink) {
      for (const part of chunks) {
        try { sink(part, meta); } catch { /* ignore */ }
      }
      if (msg._noForward) return { ok: true, sent: chunks.length, failed: 0, error: '' };
    }
    const adapter = adapters.get(channel);
    if (!adapter) {
      if (!sink) addLog(channel, 'warn', 'channel adapter not running, reply skipped');
      return { ok: false, sent: 0, failed: 0, error: 'channel-not-running' };
    }
    let sent = 0;
    let failed = 0;
    let lastError = '';
    for (const part of chunks) {
      try {
        const payload = {
          conversationId: String(msg.conversationId || ''),
          userId: String(msg.userId || ''),
          text: part,
          extra: msg.extra && typeof msg.extra === 'object' ? msg.extra : {},
          ...(atts.length ? { attachments: atts } : {}),
        };
        await throttleSend(channel, () => (channel === 'email' ? sendEmailMessage(payload) : adapter.send(payload)));
        sent += 1;
      } catch (e) {
        failed += 1;
        lastError = errText(e);
        addLog(channel, 'warn', `send failed: ${lastError}`);
      }
    }
    return { ok: failed === 0, sent, failed, error: lastError };
  }

  // 人工/网页侧直接往指定通道会话发送文本（不经过 Agent 对话）：仅由本机 HTTP 接口调用
  async function sendMessage({ channel, conversationId, userId = '', text } = {}) {
    const ch = String(channel || '').trim();
    const cid = String(conversationId || '').trim();
    const rawText = String(text == null ? '' : text);
    if (!ch) return { ok: false, status: 400, error: 'channel-required' };
    if (!cid) return { ok: false, status: 400, error: 'conversation-required' };
    if (!rawText.trim()) return { ok: false, status: 400, error: 'text-required' };
    const adapter = adapters.get(ch);
    if (!adapter) return { ok: false, status: 409, error: 'channel-not-running' };
    const extra = ch === 'dingtalk'
      ? { conversationType: '2' }
      : (ch === 'weixin' ? { chatid: cid, chattype: 'group' } : {});
    const r = await sendRaw(ch, { conversationId: cid, userId: String(userId || ''), extra }, rawText, { final: true });
    if (!r || !r.ok) return { ok: false, status: 502, error: (r && r.error) || 'send-failed' };
    addLog(ch, 'info', `manual message sent to ${cid}`);
    return { ok: true, channel: ch, conversationId: cid };
  }

  // 渠道启动后主动发群通知：对配置了工作目录的群逐个发，告知当前使用的 Agent、工作目录、端口与版本
  function startupNoticeTargets(slot) {
    const seen = new Set();
    const out = [];
    for (const c of store.raw().conversations || []) {
      if (!c || c.channel !== slot) continue;
      const cid = String(c.conversationId || '').trim();
      if (!cid || cid.startsWith('sim-') || seen.has(cid)) continue;
      seen.add(cid);
      out.push(cid);
    }
    return out;
  }

  function startupNoticeText(slot, conversationId) {
    const rec = store.getConversationSession(`${slot}:${conversationId}`);
    const agent = usableAgent((rec && rec.agentPinned && agentFromRecord(rec))
      || agentById(store.defaultAgent())
      || agentFromRecord(rec)
      || defaultAgentInfo(), slot);
    const workDir = store.conversationWorkDir(slot, conversationId) || store.workDir() || (rec && rec.cwd) || '-';
    return t('channels.bot.channel_started', {
      channel: channelLabel(slot) || slot,
      agent: (agent && agent.id) || store.defaultAgent() || '-',
      workDir: String(workDir || '-'),
      port: String(port),
      version: String(version || '-'),
    });
  }

  function dropStartupNotice(slot) {
    const cur = startupPending.get(slot);
    if (cur && cur.timer) clearTimeout(cur.timer);
    startupPending.delete(slot);
  }

  function queueStartupNotice(slot) {
    if (channelCap(slot, 'noStartupNotice')) return;
    dropStartupNotice(slot);
    startupLastTryAt.delete(slot);
    const delay = Math.max(0, Number(startupNoticeDelayMs) || 0);
    const pending = { sent: new Set(), warned: false, attempts: 0, readyAt: Date.now() + delay, timer: null };
    if (delay > 0) {
      pending.timer = setTimeout(() => {
        if (startupPending.get(slot) !== pending) return;
        pending.timer = null;
        void flushStartupNotice(slot);
      }, delay);
      pending.timer.unref?.();
    }
    startupPending.set(slot, pending);
  }

  async function flushStartupNotice(slot) {
    const pending = startupPending.get(slot);
    if (!pending || startupBusy.has(slot)) return;
    if (Number(pending.readyAt || 0) > Date.now()) return;
    const dropPending = () => { if (startupPending.get(slot) === pending) dropStartupNotice(slot); };
    const st = states[slot];
    if (!st || !st.running) return;
    const adapter = adapters.get(slot);
    if (!adapter || typeof adapter.send !== 'function') return;
    const targets = startupNoticeTargets(slot);
    if (!targets.length) { dropPending(); return; }
    const remain = targets.filter((cid) => !pending.sent.has(cid));
    if (!remain.length) { dropPending(); return; }
    if (pending.attempts >= 60) {
      dropPending();
      addLog(slot, 'warn', 'startup notice skipped after retries');
      return;
    }
    const now = Date.now();
    if (now - (startupLastTryAt.get(slot) || 0) < 2000) return;
    startupLastTryAt.set(slot, now);
    pending.attempts += 1;
    startupBusy.add(slot);
    try {
      for (const conversationId of remain) {
        if (startupPending.get(slot) !== pending) return;
        try {
          await adapter.send({
            conversationId,
            userId: '',
            text: startupNoticeText(slot, conversationId),
            extra: slot === 'dingtalk' ? { conversationType: '2' } : {},
          });
          pending.sent.add(conversationId);
        } catch (e) {
          if (!pending.warned) {
            pending.warned = true;
            addLog(slot, 'warn', `startup notice pending: ${errText(e)}`);
          }
        }
      }
      if (startupPending.get(slot) === pending && targets.every((cid) => pending.sent.has(cid))) {
        dropPending();
        addLog(slot, 'info', `startup notice sent (${targets.length})`);
      }
    } finally {
      startupBusy.delete(slot);
    }
  }

  function projectRootOf(projectId) {
    try {
      const list = projects && typeof projects.listProjects === 'function' ? projects.listProjects() : [];
      const hit = list.find((p) => p.id === projectId);
      return hit && hit.root && hit.exists !== false ? hit.root : '';
    } catch { return ''; }
  }

  function projectById(projectId) {
    try {
      const list = projects && typeof projects.listProjects === 'function' ? projects.listProjects() : [];
      const hit = list.find((p) => p.id === projectId);
      return hit && hit.root && hit.exists !== false ? { id: hit.id, name: hit.name || hit.id, root: hit.root } : null;
    } catch { return null; }
  }

  function dirExists(dir) {
    try {
      const d = String(dir || '').trim();
      return !!d && fs.existsSync(d) && fs.statSync(d).isDirectory();
    } catch { return false; }
  }

  function workDirProject(root) {
    const dir = String(root || '').trim();
    const name = path.basename(dir) || dir;
    return { id: name, name, root: dir, configured: true };
  }

  function resolveProject(channel, userId, msg = {}) {
    const cid = String((msg && (msg.conversationId || msg.userId)) || '').trim();
    const convDir = cid ? store.conversationWorkDir(channel, cid) : '';
    if (convDir) {
      if (!dirExists(convDir)) return { error: 'workdir-missing', root: convDir };
      return workDirProject(convDir);
    }
    const globalDir = store.workDir();
    if (globalDir) {
      if (!dirExists(globalDir)) return { error: 'workdir-missing', root: globalDir };
      return workDirProject(globalDir);
    }
    let pid = store.findBinding(channel, userId);
    if (!pid && typeof getDefaultProjectId === 'function') {
      try { pid = String(getDefaultProjectId() || '').trim(); } catch { pid = ''; }
    }
    if (!pid) return null;
    const rootDir = projectRootOf(pid);
    if (!rootDir) return null;
    return { id: pid, name: pid, root: rootDir };
  }

  async function reply(channel, msg, text) {
    await sendRaw(channel, msg, text);
  }

  function originOf(channel, msg) {
    return {
      channel,
      userId: String(msg.userId || ''),
      conversationId: String(msg.conversationId || ''),
      extra: msg.extra && typeof msg.extra === 'object' ? msg.extra : {},
    };
  }

  function taskMeta(origin) {
    return { createIP: '127.0.0.1', employeeId: `channel:${origin.channel}` };
  }

  async function createTaskForOrigin({ origin, prompt, name, schedule, once, run }) {
    if (!scheduler || !scheduler.store || !scheduler.engine || !scheduler.queue) {
      return { error: 'scheduler-unavailable' };
    }
    const project = resolveProject(origin.channel, origin.userId, origin);
    if (!project) return { error: 'no-project' };
    if (project.error) return { error: project.error };
    const taskName = String(name || '').trim() || String(prompt || '').trim().split(/\r?\n/)[0].slice(0, 40) || t('channels.bot.task_default_name');
    const input = {
      name: taskName,
      type: 'ai',
      ai: { source: 'prompt', prompt: String(prompt || '') },
      cwd: project.root,
      schedule: schedule || { mode: 'interval', interval: { every: 365, unit: 'day' } },
      once: !!once,
      enabled: once ? false : true,
    };
    const r = await createTaskFromInput({ store: scheduler.store, engine: scheduler.engine, queue: scheduler.queue, input, meta: taskMeta(origin) });
    if (r.error) return r;
    store.recordTaskOrigin(r.task.id, origin);
    if (run && once) {
      const rr = await scheduler.engine.manualRun(r.task.id);
      if (rr && rr.error) return { task: r.task, error: rr.error };
      return { task: r.task, job: rr && rr.job };
    }
    return { task: r.task };
  }

  async function createWorkflowTaskForOrigin({ origin, project, workflow }) {
    if (!scheduler || !scheduler.store || !scheduler.engine || !scheduler.queue) {
      return { error: 'scheduler-unavailable' };
    }
    if (!workflow || !workflow.dir) return { error: 'workflow-dir-missing' };
    const input = {
      name: t('channels.bot.workflow_task_name', { name: workflow.label || workflow.id }),
      type: 'ai',
      ai: { source: 'prompt', prompt: '', workflowDir: workflow.dir },
      cwd: project.root,
      runCwd: project.root,
      once: true,
      enabled: false,
      schedule: { mode: 'interval', interval: { every: 1, unit: 'day' } },
    };
    const r = await createTaskFromInput({ store: scheduler.store, engine: scheduler.engine, queue: scheduler.queue, input, meta: taskMeta(origin) });
    if (r.error) return r;
    store.recordTaskOrigin(r.task.id, origin);
    const rr = await scheduler.engine.manualRun(r.task.id);
    if (rr && rr.error) return { task: r.task, error: rr.error };
    return { task: r.task, job: rr && rr.job };
  }

  // —— Agent 列表与项目级会话 ——
  function agentShape(a) {
    const id = String(a.id);
    const out = {
      id,
      name: String(a.name || id),
      cmd: String(a.cmd || id),
    };
    for (const k of ['resume', 'resumeCmd', 'resumeDiscover']) {
      if (typeof a[k] === 'string' && a[k]) out[k] = a[k];
    }
    return out;
  }

  function agentList() {
    try {
      const list = typeof listAgents === 'function' ? listAgents() : null;
      if (Array.isArray(list) && list.length) {
        return list.filter((a) => a && a.id).map(agentShape);
      }
    } catch { /* ignore */ }
    const a = (typeof resolveAgent === 'function' ? resolveAgent() : null) || {};
    const id = String(a.id || 'opencode');
    return [agentShape({ ...a, id, name: a.name || id, cmd: a.cmd || 'opencode' })];
  }

  function agentById(id) {
    const key = String(id || '').trim();
    if (!key) return null;
    return agentList().find((a) => a.id === key) || null;
  }

  function defaultAgentInfo() {
    let def = null;
    try { def = typeof resolveAgent === 'function' ? resolveAgent() : null; } catch { def = null; }
    const id = String((def && def.id) || '').trim();
    if (id) {
      const hit = agentById(id);
      if (hit) return hit;
    }
    return agentShape({ ...(def || {}), id: id || 'opencode', name: (def && def.name) || id || 'opencode', cmd: (def && def.cmd) || 'opencode' });
  }

  const agentFallbackLogged = new Set();
  function usableAgent(agent, channel = '') {
    if (!agent) return null;
    const picked = pickUsableAgent(agent, agentList());
    if (picked && picked.id !== agent.id) {
      const key = `${channel}:${agent.id}->${picked.id}`;
      if (!agentFallbackLogged.has(key)) {
        agentFallbackLogged.add(key);
        addLog(channel || 'system', 'warn', `agent ${agent.id || agent.cmd} unavailable, fallback to ${picked.id}`);
      }
    }
    return picked;
  }

  function conversationKey(channel, msg) {
    const ch = String(channel || '').trim();
    const cid = String((msg && (msg.conversationId || msg.userId)) || '').trim();
    return ch && cid ? `${ch}:${cid}` : '';
  }

  function convSessionIdOf(msg) {
    return String((msg && (msg.conversationId || msg.userId)) || '').trim();
  }

  function agentSessionPatch(rec) {
    const out = {
      channel: rec.channel,
      conversationId: rec.conversationId,
      agentId: rec.agentId,
      agentCmd: rec.agentCmd || rec.agentId,
      name: rec.name || '',
      projectId: rec.projectId || '',
      cwd: rec.cwd || '',
      sessionId: rec.sessionId,
      createdAt: rec.createdAt || Date.now(),
    };
    if (rec.agentPinned === true) out.agentPinned = true;
    if (rec.lastDoneToken) out.lastDoneToken = rec.lastDoneToken;
    out.lastWorkflowJobId = rec.lastWorkflowJobId || '';
    out.workflowPaths = Array.isArray(rec.workflowPaths) ? rec.workflowPaths : [];
    if (rec.simulated === true) out.simulated = true;
    return out;
  }

  // 写入「当前会话」（兼容旧逻辑/工作流）+ 该 Agent 专属会话记录
  function saveSessionRecord(channel, msg, patch) {
    const key = conversationKey(channel, msg);
    const convId = convSessionIdOf(msg);
    if (!key) return null;
    const saved = store.setConversationSession(key, { ...patch, key, channel, conversationId: convId });
    const rec = saved || store.getConversationSession(key);
    if (rec && rec.sessionId && rec.agentId && convId && typeof store.setAgentSession === 'function') {
      try { store.setAgentSession(channel, convId, rec.agentId, agentSessionPatch(rec)); } catch { /* ignore */ }
    }
    return rec;
  }

  function rememberWorkflowOnSession(channel, msg, jobId, workflowPath) {
    const key = conversationKey(channel, msg);
    const convId = convSessionIdOf(msg);
    if (!key || !convId) return;
    const rec = store.getConversationSession(key);
    const paths = Array.from(new Set([...(rec && Array.isArray(rec.workflowPaths) ? rec.workflowPaths : []), String(workflowPath || '').trim()].filter(Boolean)));
    const patch = { lastWorkflowJobId: jobId, ...(paths.length ? { workflowPaths: paths } : {}) };
    try {
      store.setConversationSession(key, patch);
      const aid = rec && rec.agentId;
      if (aid && typeof store.setAgentSession === 'function') store.setAgentSession(channel, convId, aid, patch);
    } catch { /* ignore */ }
  }

  function channelLabel(channel) {
    const id = String(channel || '').trim().toLowerCase();
    if (!id) return '';
    const key = `channels.session_label.${id}`;
    const v = t(key);
    return v && v !== key ? v : id;
  }

  // 会话展示用的「群聊/对话名称」：优先取平台消息里的名称字段，取不到回退 conversationId。
  function conversationDisplayName(msg) {
    const m = msg && typeof msg === 'object' ? msg : {};
    const ex = m.extra && typeof m.extra === 'object' ? m.extra : {};
    const raw = ex.raw && typeof ex.raw === 'object' ? ex.raw : {};
    const chat = raw.chat && typeof raw.chat === 'object' ? raw.chat : {};
    const candidates = [
      m.conversationName, m.chatName, ex.chatName, ex.conversationName, ex.chatname,
      raw.chatname, raw.chat_name, raw.chatName, raw.groupname, raw.group_name, raw.conversationName,
      chat.name, chat.chatname, chat.chatName, raw.name, raw.title,
    ];
    for (const c of candidates) {
      const s = String(c == null ? '' : c).trim();
      if (s) return s;
    }
    return String(m.conversationId || m.userId || '').trim() || '-';
  }

  function conversationTitle(channel, msg) {
    return t('channels.bot.conversation_session_name', {
      channel: channelLabel(channel),
      conversationId: conversationDisplayName(msg),
    });
  }

  function sessionNameFor(sessionId) {
    const sid = String(sessionId || '').trim();
    if (!sid) return '';
    const rec = store.listConversationSessions().find((s) => s && s.sessionId === sid);
    if (!rec) return '';
    return t('channels.bot.conversation_session_name', {
      channel: channelLabel(rec.channel),
      conversationId: String(rec.name || rec.conversationId || '').trim() || '-',
    });
  }

  function agentFromRecord(rec) {
    if (rec && rec.agentId) {
      const hit = agentById(rec.agentId);
      if (hit) return hit;
      return { id: rec.agentId, name: rec.agentId, cmd: rec.agentCmd || rec.agentId };
    }
    return null;
  }

  function agentForProject(project) {
    if (project && !project.configured) {
      const hit = agentFromRecord(store.getProjectSession(project.id));
      if (hit) return usableAgent(hit);
    }
    return usableAgent(defaultAgentInfo());
  }

  function agentForConversation(project, channel, msg) {
    const convAgentId = store.conversationAgent ? store.conversationAgent(channel, msg && msg.conversationId) : '';
    if (convAgentId) {
      const convHit = agentById(convAgentId);
      if (convHit) return usableAgent(convHit, channel);
    }
    const rec = store.getConversationSession(conversationKey(channel, msg));
    if (rec && rec.agentPinned) {
      const hit = agentFromRecord(rec);
      if (hit) return usableAgent(hit, channel);
    }
    const configured = agentById(store.defaultAgent());
    if (configured) return usableAgent(configured, channel);
    return usableAgent(agentFromRecord(rec) || agentForProject(project), channel);
  }

  function findAgent(query) {
    const q = String(query || '').trim().toLowerCase();
    if (!q) return null;
    const list = agentList();
    return list.find((a) => String(a.id || '').toLowerCase() === q || String(a.name || '').toLowerCase() === q)
      || list.find((a) => String(a.id || '').toLowerCase().includes(q) || String(a.name || '').toLowerCase().includes(q))
      || null;
  }

  async function createAgentSession(project, channel, msg, agent, forcedId = '', sessionName = '', initialPrompt = '') {
    if (!sessionManager) throw new Error('session-manager-unavailable');
    const ctx = { channel, userId: msg.userId, projectId: project.id, conversationId: msg.conversationId };
    const token = issueToken(ctx);
    const env = {
      DEVFLOW_CHANNEL_TOKEN: token,
      DEVFLOW_CHANNELS_API: `http://127.0.0.1:${port}`,
      DEVFLOW_CHANNEL_ID: channel,
      DEVFLOW_CHANNEL_USER: msg.userId,
      DEVFLOW_CHANNEL_PROJECT: project.id,
    };
    try { if (typeof prepareAgentCreate === 'function') prepareAgentCreate({ kind: 'agent', projectId: project.id, cwd: project.root, agentId: agent.id }); } catch { /* ignore */ }
    const session = await sessionManager.create({
      ...(forcedId ? { id: forcedId } : {}),
      projectId: project.id, cwd: project.root,
      name: sessionName || conversationTitle(channel, msg),
      kind: 'agent', agentId: agent.id, agentCmd: agent.cmd, env, background: true,
      cols: 160, rows: 40,
    });
    const baseAgent = { ...agent, cmd: agent.cmd ? String(agent.cmd) : 'opencode' };
    // Claude 系：创建会话时服务端已生成 agentSessionId（与 claudecode/codeagentcli 同一套），
    // 启动命令必须带上 `--session-id <id>`，后续才能 `--resume <id>` 恢复。
    const agentSessionId = String(session?.agentSessionId || '').trim();
    const autoFlag = isOpencodeAgent(baseAgent) ? await probeOpencodeAutoSupport(baseAgent.cmd) : undefined;
    const launch = buildLaunchCommand({ agent: baseAgent, agentSessionId, prompt: initialPrompt || '', autoFlag }) || baseAgent.cmd;
    readyAtBySession.set(session.id, Date.now() + 100 + launchDelayMs);
    setTimeout(() => {
      try { sessionManager.write(session.id, `${launch}\r`); } catch { /* ignore */ }
    }, 100);
    return session;
  }

  function normPath(p) {
    const s = path.resolve(String(p || ''));
    return process.platform === 'win32' ? s.toLowerCase() : s;
  }

  // 会话与当前「工作目录 / Agent」不一致时必须新建 Agent 会话，不能沿用旧会话
  function conversationSessionMismatch(rec, live, project, desiredAgent) {
    if (!rec || !rec.sessionId) return '';
    const root = project && project.root ? String(project.root) : '';
    if (!root) return 'workdir-missing';
    if (!rec.cwd || normPath(rec.cwd) !== normPath(root)) return 'workdir-changed';
    if (desiredAgent) {
      if (!rec.agentId || String(rec.agentId) !== String(desiredAgent.id)) return 'agent-changed';
      if (rec.agentCmd && desiredAgent.cmd && String(rec.agentCmd) !== String(desiredAgent.cmd)) return 'agent-changed';
    }
    if (live && live.cwd && normPath(live.cwd) !== normPath(root)) return 'workdir-changed';
    return '';
  }

  async function ensureConversationSession(project, channel, msg, { agent: forcedAgent = null, initialPrompt = '' } = {}) {
    const key = conversationKey(channel, msg);
    const convId = convSessionIdOf(msg);
    const title = conversationTitle(channel, msg);
    const simulatedConv = !!(msg.extra && msg.extra.simulated) && String(msg.conversationId || '').startsWith('sim-');
    const desiredAgent = forcedAgent || agentForConversation(project, channel, msg);
    const desiredAgentId = desiredAgent ? String(desiredAgent.id) : '';
    const prevActive = key ? store.getConversationSession(key) : null;
    const hadSession = !!(prevActive && prevActive.sessionId);
    const prevPinned = !!(prevActive && prevActive.agentPinned === true && String(prevActive.agentId || '') === desiredAgentId);
    // 先把原先 active 会话镜像进它自己的 Agent 记录，切 Agent 时旧会话不丢
    if (prevActive && prevActive.sessionId && prevActive.agentId && convId && typeof store.setAgentSession === 'function') {
      try { store.setAgentSession(channel, convId, prevActive.agentId, agentSessionPatch(prevActive)); } catch { /* ignore */ }
    }
    let rec = convId && desiredAgentId && typeof store.getAgentSession === 'function'
      ? store.getAgentSession(channel, convId, desiredAgentId)
      : null;
    if (!rec && prevActive && prevActive.sessionId && String(prevActive.agentId || '') === desiredAgentId) rec = prevActive;
    const liveRec = rec && rec.sessionId && sessionManager && typeof sessionManager.get === 'function'
      ? sessionManager.get(rec.sessionId)
      : null;
    const mismatch = conversationSessionMismatch(rec, liveRec, project, desiredAgent);
    if (rec && rec.sessionId && mismatch) {
      addLog(channel, 'info', `conversation session rebuilt (${mismatch}): cwd ${rec.cwd || '-'} -> ${(project && project.root) || '-'}, agent ${rec.agentId || '-'} -> ${desiredAgentId || '-'}`);
      try { sessionManager?.kill?.(rec.sessionId); } catch { /* ignore */ }
      if (convId && rec.agentId && typeof store.clearAgentSession === 'function') {
        try { store.clearAgentSession(channel, convId, rec.agentId); } catch { /* ignore */ }
      }
      if (prevActive && prevActive.sessionId === rec.sessionId && key) {
        try { store.clearConversationSession(key); } catch { /* ignore */ }
      }
      rec = null;
    }
    // 同一通道、同一工作目录、同一 Agent 复用同一个对话（不同群/会话来消息都绑定到它）
    if ((!rec || !rec.sessionId) && key) {
      const pool = [
        ...(typeof store.listAgentSessions === 'function' ? store.listAgentSessions() : []),
        ...store.listConversationSessions(),
      ];
      const sib = pool.find((it) => it && it.sessionId
        && !(String(it.channel) === channel && String(it.conversationId || '') === convId && String(it.agentId || '') === desiredAgentId)
        && it.channel === channel
        && (!it.cwd || normPath(it.cwd) === normPath(project.root))
        && (!desiredAgent || !it.agentId || String(it.agentId) === String(desiredAgent.id)));
      if (sib) {
        rec = {
          ...sib,
          key: '',
          channel,
          conversationId: convId,
          name: conversationDisplayName(msg),
          projectId: project.id,
          cwd: project.root,
          agentId: sib.agentId || desiredAgentId,
          agentCmd: sib.agentCmd || (desiredAgent && desiredAgent.cmd) || desiredAgentId,
          ...(sib.lastDoneToken ? { lastDoneToken: sib.lastDoneToken } : {}),
          simulated: simulatedConv === true,
          workflowPaths: [],
          lastWorkflowJobId: '',
        };
      }
    }
    if (rec && rec.sessionId) {
      let live = sessionManager && typeof sessionManager.get === 'function' ? sessionManager.get(rec.sessionId) : null;
      let restoredNow = false;
      if (!live || live.alive === false) {
        if (typeof restoreSessionById === 'function') {
          try {
            const r = await restoreSessionById(rec.sessionId, { name: title });
            if (r && r.ok) {
              live = (sessionManager && typeof sessionManager.get === 'function' ? sessionManager.get(rec.sessionId) : null) || r.session || null;
              restoredNow = !!live;
              if (live) readyAtBySession.set(rec.sessionId, Date.now() + Math.max(0, restoreDelayMs));
            }
          } catch (e) { addLog(channel, 'warn', `restore session failed: ${errText(e)}`); }
        }
      }
      // 账本缺少记录时 restoreSessionById 会兜底创建 shell 会话；通道会话必须是 agent 会话，
      // 否则提示词会被写进裸 PowerShell、永远等不到回答
      if (live && live.kind === 'shell') {
        try { sessionManager?.kill?.(rec.sessionId); } catch { /* ignore */ }
        live = null;
        restoredNow = false;
      }
      if (live && live.alive !== false) {
        const useAgent = desiredAgent || agentFromRecord(rec) || agentForProject(project);
        const displayName = conversationDisplayName(msg);
        const saved = saveSessionRecord(channel, msg, {
          ...agentSessionPatch({ ...rec, channel, conversationId: convId, name: displayName || rec.name, agentId: rec.agentId || useAgent.id, agentCmd: rec.agentCmd || useAgent.cmd }),
          key,
          createdAt: rec.createdAt || Date.now(),
          ...(simulatedConv ? { simulated: true } : {}),
          lastDoneToken: rec.lastDoneToken || '',
          workflowPaths: rec.workflowPaths || [],
          lastWorkflowJobId: rec.lastWorkflowJobId || '',
        });
        if (live.name !== title) live.name = title;
        const restoredAt = Number(live.restoredAt) || 0;
        const age = restoredAt ? Date.now() - restoredAt : Infinity;
        const needsReady = !!(restoredNow || (live.restored && !readySessions.has(rec.sessionId) && age < restoreReadyTimeoutMs));
        const readyWaitMs = needsReady
          ? (restoredNow ? Math.max(0, restoreReadyTimeoutMs) : Math.max(0, restoreReadyTimeoutMs - age))
          : 0;
        return {
          sessionId: rec.sessionId, rec: saved || rec, agent: useAgent, key,
          readyAt: readyAtBySession.get(rec.sessionId) || 0,
          restored: needsReady,
          readyToken: needsReady ? String(rec.lastDoneToken || '') : '',
          readyWaitMs,
          promptInjected: false,
        };
      }
    }
    const agent = desiredAgent;
    const promptInjected = !!(initialPrompt && agentSupportsPromptArg(agent));
    let session = null;
    if (sessionManager) {
      try {
        session = await createAgentSession(project, channel, msg, agent, '', title, promptInjected ? initialPrompt : '');
      } catch (e) { addLog(channel, 'error', `create session failed: ${errText(e)}`); throw e; }
    }
    if (!session) throw new Error('session-manager-unavailable');
    const saved = saveSessionRecord(channel, msg, {
      channel, conversationId: convId,
      name: conversationDisplayName(msg),
      projectId: project.id, cwd: project.root, sessionId: session.id,
      agentId: agent.id, agentCmd: agent.cmd,
      createdAt: (prevActive && prevActive.createdAt) || Date.now(),
      ...(forcedAgent || prevPinned ? { agentPinned: true } : {}),
      ...(simulatedConv ? { simulated: true } : {}),
      lastDoneToken: '', workflowPaths: [], lastWorkflowJobId: '',
    });
    if (promptInjected) readySessions.add(session.id);
    return {
      sessionId: session.id, rec: saved || (key ? store.getConversationSession(key) : null),
      agent, key, created: true, rebuilt: hadSession,
      readyAt: readyAtBySession.get(session.id) || 0,
      promptInjected,
    };
  }

  async function switchConversationAgent(project, channel, msg, rawAgent) {
    const agent = usableAgent(rawAgent, channel) || rawAgent;
    const key = conversationKey(channel, msg);
    const convId = convSessionIdOf(msg);
    const title = conversationTitle(channel, msg);
    const activePrev = key ? store.getConversationSession(key) : null;
    if (activePrev && activePrev.sessionId && activePrev.agentId && convId && typeof store.setAgentSession === 'function') {
      try { store.setAgentSession(channel, convId, activePrev.agentId, agentSessionPatch(activePrev)); } catch { /* ignore */ }
    }
    const rec = convId && typeof store.getAgentSession === 'function' ? store.getAgentSession(channel, convId, agent.id) : null;
    if (rec && rec.sessionId) {
      let live = sessionManager && typeof sessionManager.get === 'function' ? sessionManager.get(rec.sessionId) : null;
      if (!live || live.alive === false) {
        if (typeof restoreSessionById === 'function') {
          try {
            const r = await restoreSessionById(rec.sessionId, { name: title });
            if (r && r.ok) {
              live = (sessionManager && typeof sessionManager.get === 'function' ? sessionManager.get(rec.sessionId) : null) || r.session || null;
              if (live) readyAtBySession.set(rec.sessionId, Date.now() + Math.max(0, restoreDelayMs));
            }
          } catch { /* ignore */ }
        }
      }
      if (live && live.alive !== false && live.kind !== 'shell') {
        if (live.name !== title) live.name = title;
        const saved = saveSessionRecord(channel, msg, {
          ...rec,
          key, channel, conversationId: convId,
          name: conversationDisplayName(msg) || rec.name,
          agentPinned: true,
          workflowPaths: rec.workflowPaths || [],
          lastWorkflowJobId: rec.lastWorkflowJobId || '',
        });
        const same = !!(activePrev && String(activePrev.sessionId || '') === String(rec.sessionId || ''));
        return { sessionId: rec.sessionId, rec: saved || rec, agent, switched: !same, unchanged: same };
      }
    }
    const session = await createAgentSession(project, channel, msg, agent, '', title);
    const saved = saveSessionRecord(channel, msg, {
      channel, conversationId: convId,
      name: conversationDisplayName(msg),
      projectId: project.id, cwd: project.root, sessionId: session.id,
      agentId: agent.id, agentCmd: agent.cmd,
      createdAt: (rec && rec.createdAt) || (activePrev && activePrev.createdAt) || Date.now(),
      agentPinned: true, lastDoneToken: '', workflowPaths: [], lastWorkflowJobId: '',
    });
    return { sessionId: session.id, rec: saved || (key ? store.getConversationSession(key) : null), agent, switched: true };
  }

  function helpText() {
    return t('channels.bot.help');
  }

  function normalizeIncoming(raw) {
    const m = raw && typeof raw === 'object' ? raw : {};
    const sink = typeof m._replySink === 'function' ? m._replySink : null;
    return {
      userId: String(m.userId || m.senderId || m.senderStaffId || '').trim(),
      conversationId: String(m.conversationId || m.chatId || m.userId || '').trim(),
      text: String(m.text ?? m.content ?? '').trim(),
      extra: m.extra && typeof m.extra === 'object' ? m.extra : {},
      ...(sink ? { _replySink: sink, _noForward: m._noForward === true } : {}),
    };
  }

  function isDuplicateMessage(channel, msg) {
    const msgId = String(msg?.extra?.msgId || '').trim();
    if (!msgId) return false;
    const now = Date.now();
    for (const [k, at] of seenMsgIds) if (now - at > 10 * 60 * 1000) seenMsgIds.delete(k);
    const key = `${channel}:${msgId}`;
    if (seenMsgIds.has(key)) return true;
    seenMsgIds.set(key, now);
    return false;
  }

  function workflowStatePath(taskId, jobId) {
    try {
      if (!scheduler?.store?.runDirFor) return '';
      return path.join(scheduler.store.runDirFor(taskId, jobId), 'workflow-state.json');
    } catch { return ''; }
  }

  function readWorkflowState(taskId, jobId, job = null) {
    try {
      const file = workflowStatePath(taskId, jobId);
      if (file && fs.existsSync(file)) return JSON.parse(fs.readFileSync(file, 'utf8'));
    } catch { /* fall back to job result */ }
    try {
      const r = job && job.result ? JSON.parse(job.result) : {};
      return r && r.workflowState && typeof r.workflowState === 'object' ? r.workflowState : null;
    } catch { return null; }
  }

  function jobStatusLabel(status) {
    const n = Number(status);
    if (n === 1) return t('channels.bot.job_status.success');
    if (n === 2) return t('channels.bot.job_status.failed');
    if (n === JOB_RUNNING) return t('channels.bot.job_status.running');
    if (n === JOB_PENDING) return t('channels.bot.job_status.pending');
    return t('channels.bot.job_status.queued');
  }

  function workflowStatusText(job, state) {
    const lines = [];
    if (job) lines.push(t('channels.bot.workflow_status_job', { jobId: job.jobId || '', status: jobStatusLabel(job.status) }));
    if (state && typeof state === 'object') {
      const total = Number(state.total) || 0;
      const completed = Number.isInteger(state.completedThrough) ? Number(state.completedThrough) + 1 : 0;
      const cur = Number.isInteger(state.failedIndex) ? Number(state.failedIndex) + 1 : (Number.isInteger(state.currentIndex) ? Number(state.currentIndex) + 1 : 0);
      lines.push(t('channels.bot.workflow_status_steps', {
        total: total || '-',
        completed: Math.max(0, completed),
        current: Math.max(0, cur),
        state: String(state.status || ''),
      }));
      if (state.error) lines.push(t('channels.bot.workflow_status_error', { msg: String(state.error) }));
    }
    return lines.join('\n');
  }

  async function getJobSafe(jobId) {
    try { return jobId && scheduler?.queue?.getJob ? await scheduler.queue.getJob(jobId) : null; } catch { return null; }
  }

  function startWorkflowWatch({ projectId, origin, taskId, jobId, name }) {
    if (!jobId || workflowWatches.has(jobId)) return;
    const w = { projectId, origin, taskId, jobId, name, lastKey: '', timer: null };
    workflowWatches.set(jobId, w);
    const stopWatch = () => {
      const cur = workflowWatches.get(jobId);
      if (cur?.timer) clearTimeout(cur.timer);
      workflowWatches.delete(jobId);
    };
    w.stop = stopWatch;
    const poll = async () => {
      if (!workflowWatches.has(jobId)) return;
      const job = await getJobSafe(jobId);
      if (!job) { stopWatch(); return; }
      const state = readWorkflowState(taskId, jobId, job);
      if (state) {
        const key = `${state.status || ''}|${state.currentIndex ?? ''}|${state.completedThrough ?? ''}|${state.failedIndex ?? ''}|${state.total ?? ''}`;
        if (key !== w.lastKey) {
          w.lastKey = key;
          const total = Number(state.total) || 0;
          const failed = Number.isInteger(state.failedIndex);
          const stepNo = failed ? Number(state.failedIndex) + 1 : (Number.isInteger(state.currentIndex) ? Number(state.currentIndex) + 1 : 0);
          const text = t('channels.bot.workflow_progress', {
            name: name || jobId,
            step: stepNo > 0 ? stepNo : 1,
            total: total || '?',
            state: String(state.status || ''),
          });
          await sendRaw(origin.channel, { userId: origin.userId, conversationId: origin.conversationId, extra: origin.extra }, text);
        }
      }
      const st = Number(job.status);
      if (st !== JOB_RUNNING && st !== JOB_QUEUED && st !== JOB_PENDING) { stopWatch(); return; }
      const cur = workflowWatches.get(jobId);
      if (!cur) return;
      cur.timer = setTimeout(() => { cur.timer = null; void poll(); }, workflowPollMs);
      cur.timer.unref?.();
    };
    void poll();
  }

  async function handleCommand(channel, msg, cmd, project) {
    const origin = originOf(channel, msg);
    const sKey = conversationKey(channel, msg);
    if (cmd.command === 'help') { await reply(channel, msg, helpText()); return; }
    if (cmd.command === 'project') {
      const list = projects && typeof projects.listProjects === 'function' ? projects.listProjects() : [];
      if (!cmd.rest) {
        const cur = project ? `${project.id} (${project.root})` : t('channels.bot.project_none');
        const items = list.map((p) => `- ${p.id} : ${p.name || ''}${p.exists === false ? ` ${t('channels.bot.project_missing')}` : ''}`).join('\n');
        await reply(channel, msg, t('channels.bot.project_list', { project: cur, list: items }));
        return;
      }
      const want = cmd.arg;
      const hit = list.find((p) => p.id === want || p.name === cmd.rest || p.id === cmd.rest);
      if (!hit) { await reply(channel, msg, t('channels.bot.project_not_found', { name: cmd.rest })); return; }
      if (hit.exists === false) { await reply(channel, msg, t('channels.bot.project_missing_root', { name: cmd.rest })); return; }
      store.setBinding({ channel, userId: msg.userId, projectId: hit.id });
      await reply(channel, msg, t('channels.bot.project_bound', { id: hit.id, root: hit.root }));
      return;
    }
    if (!project) {
      await reply(channel, msg, t('channels.bot.need_bind'));
      return;
    }
    if (cmd.command === 'agent') {
      const curAgent = agentForConversation(project, channel, msg);
      if (!cmd.rest) {
        const lines = agentList().map((a) => `- ${a.id}${a.name && a.name !== a.id ? ` (${a.name})` : ''}${a.id === curAgent.id ? ` ${t('channels.bot.current_mark')}` : ''}`).join('\n');
        await reply(channel, msg, t('channels.bot.agent_list', { agent: curAgent.id, list: lines }));
        return;
      }
      const hit = findAgent(cmd.rest);
      if (!hit) { await reply(channel, msg, t('channels.bot.agent_not_found', { name: cmd.rest })); return; }
      try {
        const r = await switchConversationAgent(project, channel, msg, hit);
        await reply(channel, msg, t('channels.bot.agent_switched', { agent: r.agent.id, project: project.id }));
      } catch (e) {
        await reply(channel, msg, t('channels.bot.agent_switch_failed', { msg: errText(e) }));
      }
      return;
    }
    if (cmd.command === 'new') {
      const rec = sKey ? store.getConversationSession(sKey) : null;
      const convId = convSessionIdOf(msg);
      if (rec?.sessionId) { try { sessionManager?.kill?.(rec.sessionId); } catch { /* ignore */ } }
      if (sKey) store.clearConversationSession(sKey);
      if (convId && rec?.agentId && typeof store.clearAgentSession === 'function') {
        try { store.clearAgentSession(channel, convId, rec.agentId); } catch { /* ignore */ }
      }
      promptedProjects.delete(sKey || project.id);
      await reply(channel, msg, t('channels.bot.new_session'));
      return;
    }
    if (cmd.command === 'stop') {
      const turnKey = sKey || project.id;
      const turn = activeTurns.get(turnKey);
      if (turn && !turn.done) {
        turn.cancelled = true;
        try { sessionManager?.write?.(turn.sessionId, '\x03'); } catch { /* ignore */ }
        try { await turn.stop?.(); } catch { /* ignore */ }
      }
      const rec = sKey ? store.getConversationSession(sKey) : null;
      const wfJobId = lastWorkflowByProject.get(turnKey) || rec?.lastWorkflowJobId || '';
      if (wfJobId && typeof stopJob === 'function') {
        const job = await getJobSafe(wfJobId);
        if (job && Number(job.status) === JOB_RUNNING) {
          try { await stopJob(wfJobId); } catch { /* ignore */ }
        }
      }
      await reply(channel, msg, t('channels.bot.stop_req'));
      return;
    }
    if (cmd.command === 'status') {
      const rec = sKey ? store.getConversationSession(sKey) : null;
      const agent = agentForConversation(project, channel, msg);
      let sum = null;
      try { sum = scheduler?.queue?.summary ? await scheduler.queue.summary() : null; } catch { sum = null; }
      const turn = activeTurns.get(sKey || project.id);
      const live = rec?.sessionId && sessionManager?.get ? sessionManager.get(rec.sessionId) : null;
      const online = !!(live && live.alive !== false);
      const wfJobId = lastWorkflowByProject.get(sKey || project.id) || rec?.lastWorkflowJobId || '';
      let wfText = t('channels.bot.workflow_none');
      if (wfJobId) {
        const job = await getJobSafe(wfJobId);
        const state = readWorkflowState(job?.taskId || '', wfJobId, job);
        const t1 = [job ? `job=${job.jobId} ${jobStatusLabel(job.status)}` : `job=${wfJobId}`, ...(state ? [workflowStatusText(null, state)] : [])].filter(Boolean).join(' · ');
        if (t1) wfText = t1;
      }
      await reply(channel, msg, t('channels.bot.status_block', {
        project: `${project.id}（${project.root}）`,
        agent: agent.id,
        session: `${rec?.sessionId || t('channels.bot.session_none')}${turn && !turn.done ? t('channels.bot.busy_suffix') : ''}`,
        online: online ? t('channels.bot.running') : t('channels.bot.stopped'),
        channel,
        state: states[channel]?.running ? t('channels.bot.running') : t('channels.bot.stopped'),
        queue: sum ? t('channels.bot.queue_summary', { queued: sum.queued || 0, running: sum.running || 0 }) : t('channels.bot.queue_unavailable'),
        workflow: wfText,
      }));
      return;
    }
    if (cmd.command === 'list') {
      const list = scheduler?.store?.listTasks ? scheduler.store.listTasks() : [];
      if (!list.length) { await reply(channel, msg, t('channels.bot.no_tasks')); return; }
      const lines = list.slice(0, 30).map((task) => {
        const sch = task.schedule?.mode === 'interval'
          ? t('channels.bot.schedule_every', { n: task.schedule.interval?.every, unit: task.schedule.interval?.unit })
          : task.schedule?.mode === 'daily' ? t('channels.bot.schedule_daily', { at: task.schedule.daily?.at }) : '';
        return `- ${task.id} | ${task.name} | ${task.type}${sch ? ' | ' + sch : ''}${task.enabled === false ? ` | ${t('channels.bot.disabled')}` : ''}`;
      });
      await reply(channel, msg, lines.join('\n'));
      return;
    }
    if (cmd.command === 'task') {
      if (!cmd.rest) { await reply(channel, msg, t('channels.bot.usage_task')); return; }
      const r = await createTaskForOrigin({ origin, prompt: cmd.rest, once: true, run: true });
      if (r.error) { await reply(channel, msg, t('channels.bot.task_create_failed', { msg: r.error })); return; }
      await reply(channel, msg, t('channels.bot.task_queued', { name: r.task.name, id: r.task.id }));
      return;
    }
    if (cmd.command === 'cron') {
      const spec = parseCronSpec(cmd.rest);
      if (spec.error) { await reply(channel, msg, t('channels.bot.usage_cron')); return; }
      const r = await createTaskForOrigin({ origin, prompt: spec.prompt, schedule: spec.schedule, once: false, run: false });
      if (r.error) { await reply(channel, msg, t('channels.bot.cron_create_failed', { msg: r.error })); return; }
      await reply(channel, msg, t('channels.bot.cron_created', { name: r.task.name, id: r.task.id }));
      return;
    }
    if (cmd.command === 'workflow') {
      await handleWorkflowCommand(channel, msg, cmd.rest, project, origin);
      return;
    }
    await reply(channel, msg, t('channels.bot.unknown_cmd'));
  }

  async function handleWorkflowCommand(channel, msg, rest, project, origin) {
    const parsed = parseWorkflowCommand(rest);
    if (parsed.action === 'help') { await reply(channel, msg, t('channels.bot.usage_workflow')); return; }
    if (typeof resolveWorkflow !== 'function') { await reply(channel, msg, t('channels.bot.workflow_unavailable')); return; }
    if (parsed.action === 'list') {
      let r = null;
      try { r = await resolveWorkflow({ projectId: project.id, query: '' }); } catch (e) { r = { error: errText(e) }; }
      if (r && r.error) { await reply(channel, msg, t('channels.bot.workflow_list_failed', { msg: String(r.error) })); return; }
      const list = Array.isArray(r?.workflows) ? r.workflows : [];
      if (!list.length) { await reply(channel, msg, t('channels.bot.workflow_empty')); return; }
      const lines = list.slice(0, 50).map((w) => {
        const steps = Number.isFinite(Number(w.steps)) ? ` | ${t('channels.bot.workflow_steps', { n: Number(w.steps) })}` : '';
        return `- ${w.id} | ${w.label || w.id}${steps}`;
      }).join('\n');
      await reply(channel, msg, t('channels.bot.workflow_list', { list: lines }));
      return;
    }
    if (parsed.action === 'status') {
      let jobId = parsed.jobId;
      if (!jobId) {
        const sKey = conversationKey(channel, msg);
        const rec = sKey ? store.getConversationSession(sKey) : null;
        jobId = lastWorkflowByProject.get(sKey || project.id) || rec?.lastWorkflowJobId || '';
      }
      if (!jobId) { await reply(channel, msg, t('channels.bot.workflow_no_job')); return; }
      const job = await getJobSafe(jobId);
      if (!job) { await reply(channel, msg, t('channels.bot.workflow_job_not_found', { id: jobId })); return; }
      const taskId = job.taskId || '';
      const state = readWorkflowState(taskId, jobId, job);
      const text = [workflowStatusText(job, state)].filter(Boolean).join('\n');
      await reply(channel, msg, text || t('channels.bot.workflow_job_not_found', { id: jobId }));
      return;
    }
    if (!parsed.query) { await reply(channel, msg, t('channels.bot.usage_workflow')); return; }
    let r = null;
    try { r = await resolveWorkflow({ projectId: project.id, query: parsed.query }); } catch (e) { r = { error: errText(e) }; }
    if (r && r.error) {
      if (r.error === 'ambiguous' && Array.isArray(r.candidates) && r.candidates.length) {
        await reply(channel, msg, t('channels.bot.workflow_ambiguous', { query: parsed.query, list: r.candidates.map((x) => x.id || x.label || x).join(', ') }));
      } else if (r.error === 'no-steps') {
        await reply(channel, msg, t('channels.bot.workflow_no_steps', { query: parsed.query }));
      } else if (r.error === 'workflow-dir-missing') {
        await reply(channel, msg, t('channels.bot.workflow_dir_missing', { query: parsed.query }));
      } else {
        await reply(channel, msg, t('channels.bot.workflow_not_found', { query: parsed.query }));
      }
      return;
    }
    const wf = r && r.workflow ? r.workflow : null;
    if (!wf || !wf.dir) { await reply(channel, msg, t('channels.bot.workflow_not_found', { query: parsed.query })); return; }
    const created = await createWorkflowTaskForOrigin({ origin, project, workflow: wf });
    if (created.error) { await reply(channel, msg, t('channels.bot.workflow_run_failed', { msg: created.error })); return; }
    const jobId = String(created.job?.jobId || '');
    if (jobId) {
      const sKey = conversationKey(channel, msg) || project.id;
      lastWorkflowByProject.set(sKey, jobId);
      rememberWorkflowOnSession(channel, msg, jobId, wf.dir);
      startWorkflowWatch({ projectId: project.id, origin, taskId: created.task.id, jobId, name: wf.label || wf.id });
    }
    await reply(channel, msg, t('channels.bot.workflow_queued', { name: wf.label || wf.id, jobId: jobId || '-', taskId: created.task.id }));
  }

  function sanitizeVisible(raw, prompt, marker) {
    const s = stripTuiNoise(stripAnsi(String(raw || '')));
    const m = String(marker || '');
    const id = m.split(':')[1] || '';
    const idPrefix = id.slice(0, 5);
    // TUI/思考过程里也会引用完成标记，取最后一次出现，避免截到思考文本
    let mIdx = m ? s.lastIndexOf(m) : -1;
    if (mIdx < 0 && idPrefix) {
      const doneRe = new RegExp(`DF_DONE[:：]\\s*${idPrefix}[0-9a-f]*\\s*[:：]?\\s*0`, 'g');
      let hit; while ((hit = doneRe.exec(s))) mIdx = hit.index;
      if (mIdx < 0) mIdx = s.lastIndexOf('DF_DONE');
    }
    const head = mIdx >= 0 ? s.slice(0, mIdx) : s;
    let out = '';
    if (id) {
      const startTok = `DFREPLYSTART${id}`;
      const endTok = `DFREPLYEND${id}`;
      const si = head.lastIndexOf(startTok);
      if (si >= 0) {
        const ei = head.indexOf(endTok, si + startTok.length);
        out = ei > si ? head.slice(si + startTok.length, ei) : head.slice(si + startTok.length);
      } else if (idPrefix) {
        // TUI 重绘可能吞掉标记里的若干字符：按 id 前缀做宽松定位
        const startRe = new RegExp(`DFREPLYSTART\\s*${idPrefix}[0-9a-f]*`, 'gi');
        let lastStart = null;
        let ms; while ((ms = startRe.exec(head))) lastStart = ms;
        const endRe = new RegExp(`DFREPLYEND\\s*${idPrefix}[0-9a-f]*`, 'i');
        if (lastStart) {
          const rest = head.slice(lastStart.index + lastStart[0].length);
          const me = endRe.exec(rest);
          out = me ? rest.slice(0, me.index) : rest;
        }
      }
    }
    if (!out) {
      let f = head;
      if (prompt) {
        const p = String(prompt).replace(/\r/g, '');
        const pi = f.lastIndexOf(p);
        if (pi >= 0) f = f.slice(pi + p.length);
      }
      f = f.replace(/^\[DevFlow\][^\r\n]*$/gm, '');
      out = f;
    }
    out = out.replace(/\r/g, '').replace(/\n{3,}/g, '\n\n').trim();
    if (m) out = out.split(m).join('').trim();
    return out;
  }

  function cleanReply(raw, prompt, marker) {
    return sanitizeVisible(raw, prompt, marker);
  }

  // 部分 Agent 会把 JSON 放在 DF_DONE/DFREPLYEND 之后，统一从最后一个标记后面找 JSON
  function trailingReplyJson(raw) {
    const s = stripTuiNoise(stripAnsi(String(raw || '')));
    const a = s.lastIndexOf('DF_DONE');
    const b = s.lastIndexOf('DFREPLYEND');
    const start = Math.max(a, b);
    if (start < 0) return null;
    return extractReplyJson(s.slice(start));
  }

  // TUI 渲染会把长行自动换行/重绘，可能把 JSON 字符串里的换行、反斜杠转坏；
  // 先按原样解析，失败再修复字符串内的非法/多余转义（不放宽引号与括号结构）。
  function repairJsonStrings(text, keepCommonEscapes = true) {
    let out = '';
    let inStr = false;
    for (let i = 0; i < text.length; i++) {
      const ch = text[i];
      if (!inStr) {
        if (ch === '"') inStr = true;
        out += ch;
        continue;
      }
      if (ch === '"') { inStr = false; out += ch; continue; }
      if (ch === '\n') { out += '\\n'; continue; }
      if (ch === '\r') { out += '\\r'; continue; }
      if (ch === '\t') { out += '\\t'; continue; }
      if (ch === '\\') {
        const nxt = text[i + 1];
        if (nxt === undefined) { out += '\\\\'; continue; }
        if (nxt === '"' || nxt === '\\' || nxt === '/') { out += '\\' + nxt; i += 1; continue; }
        if (keepCommonEscapes && (nxt === 'n' || nxt === 't' || nxt === 'b' || nxt === 'f')) { out += '\\' + nxt; i += 1; continue; }
        if (keepCommonEscapes && nxt === 'u') {
          const hex = text.slice(i + 2, i + 6);
          if (/^[0-9a-fA-F]{4}$/.test(hex)) { out += '\\u' + hex; i += 5; continue; }
        }
        // 非法的 JSON 转义（如 Windows 路径 D:\victoria 里的 \v）按字面反斜杠保留
        out += '\\\\';
        continue;
      }
      out += ch;
    }
    return out;
  }

  function isUsableReplyObj(o) {
    if (!o || typeof o !== 'object' || Array.isArray(o)) return false;
    if (!('reply' in o || 'status' in o)) return false;
    if (typeof o.reply === 'string' && o.reply.trim() === t('channels.bot.reply_placeholder')) return false;
    return true;
  }

  function parseReplyCandidate(sub) {
    for (const txt of [sub, repairJsonStrings(sub, true), repairJsonStrings(sub, false)]) {
      try {
        const o = JSON.parse(txt);
        if (isUsableReplyObj(o)) return o;
      } catch { /* next */ }
    }
    return null;
  }

  function collectReplyJsonCandidates(text) {
    const s = String(text || '');
    const candidates = [];
    for (let i = 0; i < s.length; i++) {
      if (s[i] !== '{') continue;
      let depth = 0;
      let inStr = false;
      let esc = false;
      for (let j = i; j < s.length; j++) {
        const ch = s[j];
        if (inStr) {
          if (esc) esc = false;
          else if (ch === '\\') esc = true;
          else if (ch === '"') inStr = false;
          continue;
        }
        if (ch === '"') { inStr = true; continue; }
        if (ch === '{') depth += 1;
        else if (ch === '}') {
          depth -= 1;
          if (depth === 0) {
            const o = parseReplyCandidate(s.slice(i, j + 1));
            if (o) candidates.push(o);
            i = j;
            break;
          }
        }
      }
    }
    return candidates;
  }

  function extractReplyJson(text) {
    const candidates = collectReplyJsonCandidates(text);
    return candidates.length ? candidates[candidates.length - 1] : null;
  }

  // Agent 最终 JSON 里 type=email 的结构化发信指令：提取图片文件地址、邮件标题、邮件内容
  function replyEmailPayload(parsed) {
    if (!parsed || typeof parsed !== 'object') return null;
    if (String(parsed.type || '').trim().toLowerCase() !== 'email') return null;
    const pick = (...vals) => {
      for (const v of vals) {
        if (typeof v === 'string' && v.trim()) return v.trim();
      }
      return '';
    };
    const image = pick(parsed.image, parsed.imageUrl, parsed.imagePath, parsed.imageFile, parsed.picture);
    const title = pick(parsed.title, parsed.subject, parsed.emailTitle);
    const to = pick(parsed.to, parsed.email, parsed.recipient);
    const html = pick(parsed.html, parsed.htmlContent, parsed.richText);
    let content = pick(parsed.content, parsed.body, parsed.emailContent);
    if (!content && !html) content = pick(parsed.html);
    if (image && content && !content.includes(image)) {
      const alt = String(title || 'image').replace(/[[\]]/g, '');
      const md = `![${alt}](<${image}>)`;
      content = `${content}\n\n${md}`;
    } else if (image && !content && !html) {
      const alt = String(title || 'image').replace(/[[\]]/g, '');
      content = `![${alt}](<${image}>)`;
    }
    if (!content && !html) content = pick(parsed.reply);
    const attachments = Array.isArray(parsed.attachments) ? parsed.attachments : [];
    return { image, title, content, html, to, attachments };
  }

  // 只从本轮 marker id 对应的 DFREPLYSTART 之后取第一个 JSON，避免 TUI 重绘带出的上一轮旧回答覆盖本轮结果
  function extractReplyJsonByMarker(raw, marker) {
    const s = stripTuiNoise(stripAnsi(String(raw || '')));
    const id = String(marker || '').split(':')[1] || '';
    if (!id) return null;
    const prefix = id.slice(0, 5);
    const startRe = new RegExp(`DFREPLYSTART\\s*${prefix}[0-9a-f]*`, 'gi');
    let last = null;
    let m;
    while ((m = startRe.exec(s))) last = m;
    if (!last) return null;
    let rest = s.slice(last.index + last[0].length);
    const endRe = new RegExp(`DFREPLYEND\\s*${prefix}[0-9a-f]*`, 'i');
    const em = endRe.exec(rest);
    if (em) rest = rest.slice(0, em.index);
    const candidates = collectReplyJsonCandidates(rest);
    return candidates.length ? candidates[0] : null;
  }

  // 同一会话串行执行（避免并发写坏 PTY）；不同群/会话互不阻塞
  function enqueueProject(projectId, run) {
    const key = String(projectId || '');
    let st = projectLocks.get(key);
    if (!st) { st = { running: false, queue: [] }; projectLocks.set(key, st); }
    return new Promise((resolve, reject) => {
      st.queue.push({ run, resolve, reject });
      if (!st.running) void drainProject(key);
    });
  }

  async function drainProject(projectId) {
    const st = projectLocks.get(projectId);
    if (!st || st.running) return;
    st.running = true;
    while (st.queue.length) {
      const it = st.queue.shift();
      try { await it.run(); it.resolve(); } catch (e) { it.reject(e); }
    }
    st.running = false;
  }

  function chatPromptWithTool(channel, msg, project, text, marker, firstTurn) {
    const cli = `node "${root.replace(/\\/g, '/')}/server/channels/queue-cli.mjs"`;
    const tool = t('channels.bot.prompt_tool', { cli });
    const parts = [];
    if (firstTurn) {
      parts.push(t('channels.bot.prompt_header', { channel, project: project.id, tool }));
      parts.push(t('channels.bot.prompt_async'));
    }
    parts.push(String(text).replace(/\r/g, ' ').replace(/\n+/g, ' '));
    const inAtts = incomingAttachments(msg);
    if (inAtts.length) {
      const list = inAtts.map((a) => {
        const bits = [oneLine(a.path)];
        if (a.kind) bits.push(oneLine(a.kind));
        if (a.name) bits.push(oneLine(a.name));
        return bits.join(' ');
      }).join(', ');
      parts.push(t('channels.bot.prompt_attachments', { list }));
    }
    const [m0, mid, m2] = marker.split(':');
    parts.push(t('channels.bot.reply_format'));
    if (channelCap(channel, 'attachments')) parts.push(t('channels.bot.reply_attachments'));
    parts.push(t('channels.bot.reply_email'));
    parts.push(t('channels.bot.prompt_marker', { a: `${m0}:`, b: mid, c: `:${m2}` }));
    return parts.join(' ');
  }

  // Claude Code TUI 会把正文+回车同一次/过近的写入当粘贴而不提交，需先写正文、稍后单独发回车
  async function submitPromptText(sessionId, agent, text) {
    sessionManager.write(sessionId, text);
    await new Promise((r) => setTimeout(r, isClaudeAgent(agent) ? 150 : 30));
    sessionManager.write(sessionId, '\r');
  }

  // 等待 TUI 就绪再写提示词：避免刚启动的 Agent（如 /agent 切换后）还没进入输入状态就吞掉第一句
  function waitForSessionReady(sessionId, agent, { quietMs = agentReadyQuietMs, timeoutMs = agentReadyTimeoutMs } = {}) {
    if (!sessionManager || typeof sessionManager.on !== 'function' || timeoutMs <= 0) return Promise.resolve(false);
    const isOpencode = /opencode/i.test(`${agent?.id || ''} ${agent?.cmd || ''} ${agent?.resume || ''}`);
    const readyRe = /ctrl\+p commands|tab agents|Ask anything/i;
    return new Promise((resolve) => {
      let done = false;
      let sawData = false;
      let quietTimer = null;
      let maxTimer = null;
      let acc = '';
      const finish = (ok) => {
        if (done) return;
        done = true;
        if (quietTimer) clearTimeout(quietTimer);
        if (maxTimer) clearTimeout(maxTimer);
        try { sessionManager.off?.('data', onData); } catch { /* ignore */ }
        resolve(ok);
      };
      const armQuiet = () => {
        if (isOpencode) return;
        if (quietTimer) clearTimeout(quietTimer);
        quietTimer = setTimeout(() => finish(sawData), Math.max(50, quietMs));
        quietTimer.unref?.();
      };
      const check = (text) => {
        const clean = stripTuiNoise(stripAnsi(text)).replace(/\s+/g, ' ');
        if (readyRe.test(clean)) { finish(true); return true; }
        return false;
      };
      const onData = (session, chunk) => {
        if (!session || session.id !== sessionId) return;
        sawData = true;
        acc += String(chunk || '');
        if (acc.length > 65536) acc = acc.slice(-32768);
        if (check(acc)) return;
        armQuiet();
      };
      maxTimer = setTimeout(() => finish(false), Math.max(100, timeoutMs));
      maxTimer.unref?.();
      sessionManager.on('data', onData);
      const live = typeof sessionManager.get === 'function' ? sessionManager.get(sessionId) : null;
      const ring = live && live.ring ? String(live.ring.content || '') : '';
      if (ring) {
        acc = ring.slice(-65536);
        if (check(acc)) return;
        sawData = true;
        armQuiet();
      } else if (!isOpencode && quietMs <= 0) {
        finish(false);
      }
    });
  }

  async function processChat(channel, msg, project, text) {
    const marker = `DF_DONE:${crypto.randomBytes(4).toString('hex')}:0`;
    const convKey = conversationKey(channel, msg);
    const preKey = convKey || project.id;
    const preAgent = agentForConversation(project, channel, msg);
    const preConvId = convSessionIdOf(msg);
    const preRec = (preConvId && preAgent && preAgent.id && typeof store.getAgentSession === 'function'
      ? store.getAgentSession(channel, preConvId, preAgent.id)
      : null) || (convKey ? store.getConversationSession(convKey) : null);
    const preLive = preRec && preRec.sessionId && sessionManager && typeof sessionManager.get === 'function'
      ? sessionManager.get(preRec.sessionId)
      : null;
    const willRebuild = !preRec || !preRec.sessionId || !!conversationSessionMismatch(preRec, preLive, project, preAgent);
    const firstTurn = !promptedProjects.has(preKey) || willRebuild;
    const basePrompt = chatPromptWithTool(channel, msg, project, text, marker, firstTurn);
    const wf = createMessageWorkflow({ projectRoot: project.root, prompt: basePrompt });
    if (wf.error) addLog(channel, 'warn', `create message workflow failed: ${wf.message || wf.error}`);
    const wfHint = wf.dir ? workflowDirHint(wf.dir, project.root) : '';
    const prompt = wfHint ? `${wfHint}\n\n${basePrompt}` : basePrompt;
    const simulated = !!(msg.extra && msg.extra.simulated);
    const msgRecord = store.addMessage({
      channel,
      userId: msg.userId,
      conversationId: msg.conversationId,
      conversationName: conversationDisplayName(msg),
      question: text,
      ...(wf.dir ? { workflowPath: wf.dir } : {}),
      simulated,
      marker,
      receivedAt: Date.now(),
      status: 'pending',
    });
    const ensured = await ensureConversationSession(project, channel, msg, { initialPrompt: prompt });
    const sessionId = ensured.sessionId;
    const agent = ensured.agent;
    const turnKey = ensured.key || project.id;
    if (msgRecord) {
      try { store.updateMessage(msgRecord.id, { sessionId, agentId: agent.id, status: 'running' }); } catch { /* ignore */ }
    }
    promptedProjects.add(turnKey);
    let resolveDone;
    const done = new Promise((r) => { resolveDone = r; });
    let resolveReady;
    const readyPromise = new Promise((r) => { resolveReady = r; });
    const turn = {
      sessionId, marker, prompt, raw: '', cancelled: false, done: false,
      idleTimer: null, maxTimer: null, nudgeTimer: null, cleanup: null, stop: null,
      lastProgressAt: Date.now(), progressCount: 0, lastProgressText: '', progressChain: Promise.resolve(),
      ready: false, sawStart: false, sawMarker: false, hadMarker: false,
      promptSent: false, lastActivityAt: Date.now(), lastNudgeAt: 0, nudgeCount: 0,
    };
    const markReady = () => {
      if (turn.ready) return;
      turn.ready = true;
      try { resolveReady(true); } catch { /* ignore */ }
    };
    const cleanupTurn = () => {
      if (turn.idleTimer) clearTimeout(turn.idleTimer);
      if (turn.maxTimer) clearTimeout(turn.maxTimer);
      if (turn.nudgeTimer) clearInterval(turn.nudgeTimer);
      try { turn.cleanup?.(); } catch { /* ignore */ }
      if (activeTurns.get(turnKey) === turn) activeTurns.delete(turnKey);
    };
    const finish = async (extraText = '') => {
      if (turn.done) return;
      turn.done = true;
      cleanupTurn();
      if (turn.sawMarker) {
        readySessions.add(sessionId);
        if (ensured.key) {
          try { saveSessionRecord(channel, msg, { lastDoneToken: marker }); } catch { /* ignore */ }
        }
      }
      try { await turn.progressChain; } catch { /* ignore */ }
      const cleaned = cleanReply(turn.raw, prompt, marker);
      const parsed = extraText ? null : (extractReplyJsonByMarker(turn.raw, marker) || extractReplyJson(cleaned) || trailingReplyJson(turn.raw));
      let out;
      let outAttachments = [];
      let replyStatus = extraText ? 'failed' : 'ok';
      let emailPayload = null;
      if (extraText) {
        out = extraText;
      } else if (parsed) {
        const replyText = String(parsed.reply == null ? '' : parsed.reply).trim();
        const status = String(parsed.status || '').trim().toLowerCase();
        if (Array.isArray(parsed.attachments)) outAttachments = parsed.attachments;
        emailPayload = replyEmailPayload(parsed);
        if (status === 'failed') replyStatus = 'failed';
        if (replyText) out = replyText;
        else if (emailPayload) out = replyStatus === 'failed' ? t('channels.bot.reply_failed') : t('channels.bot.email_sent');
        else if (status === 'failed') out = t('channels.bot.reply_failed');
        else { out = t('channels.bot.reply_empty'); replyStatus = 'failed'; }
      } else {
        // 兼容不按约定输出 JSON、直接回自然语言的 Agent：把可见文本当回复
        const plain = cleaned && cleaned.trim();
        if (plain) {
          out = plain;
        } else {
          out = t('channels.bot.reply_failed');
          replyStatus = 'failed';
        }
      }
      let sendMsg = msg;
      if (emailPayload) {
        if (channel === 'email') {
          // 邮件通道：本轮回复本身就是邮件，直接用 type=email 的标题/正文/图片覆盖
          if (emailPayload.title || emailPayload.html) {
            sendMsg = {
              ...msg,
              extra: {
                ...(msg.extra || {}),
                ...(emailPayload.title ? { subject: emailPayload.title } : {}),
                ...(emailPayload.html ? { html: emailPayload.html } : {}),
              },
            };
          }
          if (emailPayload.content) out = emailPayload.content;
          if (emailPayload.attachments.length) outAttachments = [...outAttachments, ...emailPayload.attachments];
        } else {
          // 其他通道：由服务端解析返回 JSON 后调用邮件发送功能，Agent 无需执行脚本
          let r;
          try {
            r = await sendEmailReport({
              title: emailPayload.title,
              body: emailPayload.content,
              html: emailPayload.html,
              attachments: emailPayload.attachments,
              to: emailPayload.to,
            });
          } catch (e) {
            r = { ok: false, error: errText(e) };
          }
          if (r && r.ok) {
            addLog(channel, 'info', `structured email sent to ${r.to || emailPayload.to || ''}`);
          } else {
            const reason = String((r && (r.error || r.reason)) || 'email-failed');
            addLog(channel, 'warn', `structured email failed: ${reason}`);
            replyStatus = 'failed';
            out = t('channels.bot.email_failed', { msg: reason });
          }
        }
      }
      if (msgRecord) {
        try { store.updateMessage(msgRecord.id, { answer: out, repliedAt: Date.now(), sessionId, status: replyStatus === 'failed' ? 'failed' : 'done' }); } catch { /* ignore */ }
      }
      try { await sendRaw(channel, sendMsg, out, { final: true, status: replyStatus }, outAttachments); } finally { resolveDone(); }
    };
    turn.stop = () => finish(t('channels.bot.stop_req'));
    activeTurns.set(turnKey, turn);
    const maybeProgress = () => {
      if (turn.done || turn.cancelled || progressIntervalMs < 0) return;
      if (!turn.sawStart) return;
      if (turn.progressCount >= progressMaxPerTurn) return;
      const now = Date.now();
      if (now - turn.lastProgressAt < progressIntervalMs) return;
      const visible = sanitizeVisible(turn.raw, prompt, marker);
      if (!visible || visible === turn.lastProgressText) return;
      const body = visible.length > progressMaxLen ? `…${visible.slice(-progressMaxLen)}` : visible;
      turn.lastProgressAt = now;
      turn.progressCount += 1;
      turn.lastProgressText = visible;
      turn.progressChain = turn.progressChain
        .then(() => sendRaw(channel, msg, t('channels.bot.progress', { text: body }), { kind: 'progress' }))
        .catch(() => {});
    };
    const idPart = marker.split(':')[1];
    // id 取前 5 位做前缀匹配：TUI 重绘/换行可能吞掉标记末尾字符，前缀通常仍完整
    const idPrefix = idPart.slice(0, 5);
    const donePrefixRe = new RegExp(`DF_DONE[:：]${idPrefix}`);
    const startPrefixRe = new RegExp(`DFREPLYSTART${idPrefix}`, 'i');
    const armIdle = (ms) => {
      if (turn.idleTimer) clearTimeout(turn.idleTimer);
      turn.idleTimer = setTimeout(() => { void finish(); }, ms);
      turn.idleTimer.unref?.();
    };
    const onData = (session, chunk) => {
      if (!session || session.id !== sessionId || turn.done) return;
      turn.lastActivityAt = Date.now();
      const s = String(chunk || '');
      turn.raw += s;
      if (turn.raw.length > 512 * 1024) turn.raw = turn.raw.slice(-256 * 1024);
      const tailRaw = turn.raw.length > DONE_TAIL_CHARS ? turn.raw.slice(-DONE_TAIL_CHARS) : turn.raw;
      const cleanNow = stripTuiNoise(stripAnsi(tailRaw));
      const compactNow = cleanNow.replace(/\s+/g, '');
      if (!turn.ready && ensured.restored) {
        if (ensured.readyToken) {
          if (cleanNow.includes(ensured.readyToken)) markReady();
        } else if (/Ask anything/i.test(cleanNow)) {
          markReady();
        }
      }
      if (!turn.sawStart && startPrefixRe.test(compactNow)) { turn.sawStart = true; turn.hadMarker = true; }
      if (compactNow.includes('DF_DONE') && donePrefixRe.test(compactNow)) {
        turn.hadMarker = true;
        // Claude 的思考过程可能先引用完成标记文本；必须同时解析到最终 JSON 才算完成
        const cleanedNow = cleanReply(turn.raw, prompt, marker);
        if (extractReplyJsonByMarker(turn.raw, marker) || extractReplyJson(cleanedNow) || trailingReplyJson(turn.raw)) {
          turn.sawMarker = true;
          void finish();
          return;
        }
      }
      // 已看到回答开始标记，说明最终答案已开始输出；之后输出静默一小段时间即可兜底结束，
      // 不必等到 180s 空闲超时，也不依赖 TUI 完整渲染完成标记
      armIdle(turn.sawStart ? turnReplyIdleMs : turnIdleMs);
    };
    sessionManager.on?.('data', onData);
    turn.cleanup = () => sessionManager.off?.('data', onData);
    turn.maxTimer = setTimeout(() => { void finish(t('channels.bot.reply_timeout')); }, turnMaxMs);
    turn.maxTimer.unref?.();
    // 看门狗：长时间无输出时向 Agent 发送「继续执行」，避免会话停住
    if (nudgeIdleMs > 0) {
      turn.nudgeTimer = setInterval(() => {
        if (turn.done || stopping || !turn.promptSent) return;
        const now = Date.now();
        if (now - turn.lastActivityAt < nudgeIdleMs) return;
        if (turn.lastNudgeAt && now - turn.lastNudgeAt < nudgeIntervalMs) return;
        if (turn.nudgeCount >= nudgeMax) return;
        turn.nudgeCount += 1;
        turn.lastNudgeAt = now;
        addLog(channel, 'info', `no output for ${Math.round((now - turn.lastActivityAt) / 1000)}s, ask agent to continue (#${turn.nudgeCount})`);
        try {
          sessionManager?.write?.(sessionId, t('channels.bot.continue_nudge'));
          setTimeout(() => {
            if (turn.done || stopping) return;
            try { sessionManager?.write?.(sessionId, '\r'); } catch { /* ignore */ }
          }, isClaudeAgent(agent) ? 150 : 30);
        } catch { /* ignore */ }
      }, Math.min(2000, Math.max(500, Math.floor(nudgeIdleMs / 5))));
      turn.nudgeTimer.unref?.();
    }
    armIdle(turnIdleMs);
    try {
      if (ensured.promptInjected) {
        // 初始提示词已随启动命令带入，由 Agent TUI 就绪后自动提交
        turn.promptSent = true;
      } else if (ensured.restored) {
        const waitMs = Math.max(0, Number(ensured.readyWaitMs ?? restoreReadyTimeoutMs) || 0);
        if (waitMs > 0) {
          let timer = null;
          const timeoutP = new Promise((r) => { timer = setTimeout(() => r(false), waitMs); });
          timer?.unref?.();
          const ok = await Promise.race([readyPromise, timeoutP]);
          if (timer) clearTimeout(timer);
          if (ok) {
            readySessions.add(sessionId);
            await new Promise((r) => setTimeout(r, 150));
          }
        }
        if (stopping || turn.done) { cleanupTurn(); return; }
        await submitPromptText(sessionId, agent, prompt);
        turn.promptSent = true;
      } else {
        const slowTui = agentSupportsPromptArg(agent);
        if (slowTui && !readySessions.has(sessionId)) {
          const ready = await waitForSessionReady(sessionId, agent);
          if (stopping || turn.done) { cleanupTurn(); return; }
          if (ready) {
            readySessions.add(sessionId);
            await new Promise((r) => setTimeout(r, 150));
          }
        } else {
          const wait = Math.max(0, (ensured.readyAt || 0) - Date.now()) + 150;
          if (wait > 0) await new Promise((r) => setTimeout(r, wait));
        }
        if (stopping || turn.done) { cleanupTurn(); return; }
        await submitPromptText(sessionId, agent, prompt);
        turn.promptSent = true;
      }
    } catch (e) {
      addLog(channel, 'error', `write pty failed: ${errText(e)}`);
      await finish(t('channels.bot.write_failed', { msg: errText(e) }));
      turn.cleanup?.();
    }
    await done;
  }

  const handleIncoming = async (channel, rawMsg) => {
    const msg = normalizeIncoming(rawMsg);
    const inAtts = incomingAttachments(msg);
    if (!msg.text && !inAtts.length) return;
    // 插件声明 ignoreIncoming 时完全不处理入站消息（不建会话、不回信），
    // 例如 email 只用于主动发信/附件测试，避免把广告/通知邮件当对话自动回复
    if (channelCap(channel, 'ignoreIncoming')) {
      addLog(channel, 'info', `skip incoming ${msg.userId}: ${String(msg.text || '[attachment]').slice(0, 80)}`);
      return;
    }
    if (isDuplicateMessage(channel, msg)) return;
    addLog(channel, 'info', `incoming ${msg.userId}: ${String(msg.text || '[attachment]').slice(0, 120)}`);
    if (!checkAccess(channel, msg)) {
      addLog(channel, 'warn', `denied ${channel}/${msg.userId}/${msg.conversationId}`);
      await reply(channel, msg, t('channels.bot.denied'));
      return;
    }
    const cmd = parseSlashCommand(msg.text);
    const project = resolveProject(channel, msg.userId, msg);
    if (cmd) {
      const cmdProject = project && !project.error ? project : null;
      try { await handleCommand(channel, msg, cmd, cmdProject); } catch (e) { await reply(channel, msg, t('channels.bot.cmd_failed', { msg: errText(e) })); }
      return;
    }
    if (project && project.error === 'workdir-missing') {
      await reply(channel, msg, t('channels.bot.workdir_missing', { dir: project.root }));
      return;
    }
    if (!project) {
      if (channelCap(channel, 'silentUnbound')) {
        addLog(channel, 'info', `skip unbound ${msg.userId}`);
        return;
      }
      await reply(channel, msg, t('channels.bot.need_bind'));
      return;
    }
    const lockKey = conversationKey(channel, msg) || project.id;
    await enqueueProject(lockKey, async () => {
      try { await processChat(channel, msg, project, msg.text); } catch (e) { await reply(channel, msg, t('channels.bot.chat_failed', { msg: errText(e) })); }
    });
  };

  async function handleIncomingQueued(channel, rawMsg) {
    return handleIncoming(channel, rawMsg);
  }

  // 模拟用户发消息：走完整消息处理链路，但截获回复而不真正发送到平台
  async function simulateIncoming(channel, rawMsg = {}, opts = {}) {
    const ch = String(channel || '').trim();
    if (!ch) throw new Error('channel required');
    const replies = [];
    const forward = opts.forward !== false;
    const raw = {
      ...(rawMsg && typeof rawMsg === 'object' ? rawMsg : {}),
      _replySink: (text) => { replies.push({ text: String(text ?? ''), ts: Date.now() }); },
      _noForward: !forward,
    };
    await handleIncoming(ch, raw);
    const key = conversationKey(ch, raw);
    const rec = key ? store.getConversationSession(key) : null;
    return { replies, forward, sessionId: rec?.sessionId || '' };
  }

  // JS 接口通道：本机下发指令 => 默认 Agent/默认工作目录处理 => 固定 JSON {"status":"ok|failed","reply":"..."}
  async function jsRequest(rawMsg = {}) {
    const raw = rawMsg && typeof rawMsg === 'object' ? rawMsg : {};
    const text = String(raw.text ?? raw.prompt ?? raw.content ?? '').trim();
    if (!text) return { status: 'failed', reply: t('channels.js.text_required') };
    const userId = String(raw.userId || 'js-local').trim() || 'js-local';
    const conversationId = String(raw.conversationId || 'js-default').trim() || 'js-default';
    const replies = [];
    let failed = false;
    const msg = {
      userId,
      conversationId,
      text,
      extra: {
        msgId: `js-${Date.now()}-${crypto.randomBytes(4).toString('hex')}`,
        js: true,
        ...(String(raw.conversationName || raw.name || '').trim()
          ? { conversationName: String(raw.conversationName || raw.name).trim() }
          : {}),
        ...(raw.extra && typeof raw.extra === 'object' ? raw.extra : {}),
      },
      _replySink: (replyText, meta) => {
        if (meta && meta.kind === 'progress') return;
        if (meta && meta.status === 'failed') failed = true;
        replies.push(String(replyText ?? ''));
      },
      _noForward: true,
    };
    try {
      await handleIncoming('js', msg);
    } catch (e) {
      return { status: 'failed', reply: errText(e) || t('channels.js.failed') };
    }
    const reply = replies.join('\n').trim();
    if (!reply || failed) return { status: 'failed', reply: reply || t('channels.js.failed') };
    return { status: 'ok', reply };
  }

  // JS 接口通道：添加 AI 任务（可指定工作目录与要实现的功能），默认一次性任务并立即入队执行。
  function resolveJsTaskCwd(raw) {
    const rawDir = String(raw.workDir ?? raw.cwd ?? raw.dir ?? '').trim();
    if (rawDir) {
      const dir = path.resolve(rawDir);
      if (!dirExists(dir)) return { error: 'workdir-missing', dir: rawDir };
      return { cwd: dir };
    }
    const globalDir = store.workDir();
    if (globalDir) {
      if (!dirExists(globalDir)) return { error: 'workdir-missing', dir: globalDir };
      return { cwd: path.resolve(globalDir) };
    }
    return { error: 'workdir-required' };
  }

  async function jsTaskCreate(rawMsg = {}) {
    if (!scheduler || !scheduler.store || !scheduler.engine || !scheduler.queue) {
      return { status: 'failed', reply: 'scheduler-unavailable' };
    }
    const raw = rawMsg && typeof rawMsg === 'object' ? rawMsg : {};
    const prompt = String(raw.prompt ?? raw.text ?? raw.content ?? raw.feature ?? '').trim();
    if (!prompt) return { status: 'failed', reply: t('channels.js.task_prompt_required') };
    const w = resolveJsTaskCwd(raw);
    if (w.error === 'workdir-missing') return { status: 'failed', reply: t('channels.js.task_workdir_missing', { dir: w.dir }) };
    if (w.error) return { status: 'failed', reply: t('channels.js.task_workdir_required') };
    const cwd = w.cwd;
    const firstLine = prompt.split(/\r?\n/)[0].trim().slice(0, 40);
    const name = String(raw.name || '').trim() || firstLine || t('channels.js.task_default_name');
    const once = raw.once !== false;
    const schedule = raw.schedule && typeof raw.schedule === 'object' && !Array.isArray(raw.schedule)
      ? raw.schedule
      : (once ? { mode: 'interval', interval: { every: 365, unit: 'day' } } : { mode: 'interval', interval: { every: 30, unit: 'minute' } });
    const userId = String(raw.userId || 'js-local').trim() || 'js-local';
    const conversationId = String(raw.conversationId || 'js-default').trim() || 'js-default';
    const origin = { channel: 'js', userId, conversationId, extra: { workDir: cwd } };
    // 不同工作目录必须使用不同会话：用目录归一化路径哈希作为 traceId（同目录复用会话，不同目录互不串）。
    const traceId = 'js-' + crypto.createHash('sha1').update(normPath(cwd)).digest('hex').slice(0, 16);
    const input = {
      name,
      type: 'ai',
      ai: { source: 'prompt', prompt },
      cwd,
      runCwd: cwd,
      schedule,
      once,
      enabled: once ? false : true,
      traceId,
    };
    let r = await createTaskFromInput({ store: scheduler.store, engine: scheduler.engine, queue: scheduler.queue, input, meta: taskMeta(origin) });
    if (r.error === 'dir-taken') {
      // 同一工作目录已有一个占位任务时，第二个起落库到 manifests/<id>（cwd=null），执行目录仍用 runCwd。
      r = await createTaskFromInput({ store: scheduler.store, engine: scheduler.engine, queue: scheduler.queue, input: { ...input, cwd: null }, meta: taskMeta(origin) });
    }
    if (r.error) return { status: 'failed', reply: r.error };
    store.recordTaskOrigin(r.task.id, origin);
    let job = null;
    if (raw.run !== false && once) {
      const rr = await scheduler.engine.manualRun(r.task.id);
      if (rr && rr.error) return { status: 'failed', reply: rr.error, task: r.task };
      job = rr && rr.job ? rr.job : null;
    }
    return {
      status: 'ok',
      reply: t('channels.js.task_created', { name: r.task.name, id: r.task.id }),
      task: r.task,
      ...(job ? { job } : {}),
    };
  }

  async function jsTasksList(rawMsg = {}) {
    if (!scheduler || !scheduler.store) return { status: 'ok', tasks: [] };
    const raw = rawMsg && typeof rawMsg === 'object' ? rawMsg : {};
    const limit = Math.min(Math.max(Number(raw.limit) || 200, 1), 500);
    const list = typeof scheduler.store.listTasks === 'function' ? scheduler.store.listTasks() : [];
    const sorted = list.slice().sort((a, b) => (Number(b.createdAt) || 0) - (Number(a.createdAt) || 0)).slice(0, limit);
    const taskIds = sorted.map((t) => t.id).filter(Boolean);
    let jobs = [];
    if (taskIds.length && scheduler.queue && typeof scheduler.queue.listJobs === 'function') {
      try { jobs = await scheduler.queue.listJobs({ taskIds, limit: Math.min(1000, taskIds.length * 5 + 50) }); } catch { jobs = []; }
    }
    const latest = {};
    for (const j of jobs || []) {
      const tid = String(j && j.taskId || '');
      if (!tid) continue;
      const prev = latest[tid];
      if (!prev || Number(j.createTime) > Number(prev.createTime)) latest[tid] = j;
    }
    const tasks = sorted.map((task) => {
      const j = latest[task.id] || null;
      const origin = typeof store.getTaskOrigin === 'function' ? store.getTaskOrigin(task.id) : null;
      const prompt = task.type === 'ai' && task.ai && task.ai.source === 'prompt'
        ? String(task.ai.prompt || '')
        : (task.type === 'shell' ? String(task.command || '') : '');
      return {
        id: task.id,
        name: task.name,
        type: task.type,
        cwd: task.cwd || '',
        enabled: task.enabled !== false,
        once: !!task.once,
        prompt,
        source: origin ? String(origin.channel || '') : '',
        createdAt: Number(task.createdAt) || 0,
        lastJobId: j ? String(j.jobId || '') : '',
        lastJobStatus: j ? Number(j.status) : null,
        lastJobTime: j ? Number(j.createTime) || 0 : 0,
      };
    });
    return { status: 'ok', tasks };
  }

  // 查询通道登录状态（如 WeLink CLI 的 auth status）：未登录时可选拉起登录命令，
  // 并把登录状态（含终端输出的二维码文本）原样返回给页面展示。
  async function checkChannelAuth(channel, override = {}, opts = {}) {
    const slot = String(channel || '').trim();
    if (!slot) return { ok: false, code: 'bad_channel' };
    const mod = store.channelModule?.(slot);
    if (!mod || typeof mod.checkAuth !== 'function') return { ok: false, code: 'unsupported' };
    const eff = store.effectiveChannel(slot);
    const merged = { ...(eff.config || {}) };
    if (override && typeof override === 'object' && !Array.isArray(override)) {
      for (const [k, v] of Object.entries(override)) {
        if (v == null) continue;
        if (typeof v === 'string' && !v.trim()) continue;
        merged[k] = typeof v === 'string' ? v.trim() : v;
      }
    }
    const cliPath = String(merged.cliPath || merged.cli_path || '').trim();
    const launch = opts.launch !== false;
    try {
      let out;
      if (typeof mod.probeLogin === 'function') {
        out = await mod.probeLogin({ cliPath, launch });
      } else {
        const st = await mod.checkAuth(cliPath);
        if (st.status === 'logged_in' && typeof mod.clearLoginState === 'function') mod.clearLoginState(cliPath);
        if (st.status === 'need_login' && launch && typeof mod.launchLogin === 'function') mod.launchLogin(cliPath);
        out = {
          ok: st.status === 'logged_in',
          status: st.status,
          error: st.status === 'error' ? (st.detail || '') : '',
          state: typeof mod.getState === 'function' ? (mod.getState() || {}) : {},
        };
      }
      const ok = !!(out && out.ok);
      const status = String((out && out.status) || 'unknown');
      const state = out && out.state && typeof out.state === 'object'
        ? out.state
        : (typeof mod.getState === 'function' ? (mod.getState() || {}) : {});
      addLog(slot, 'info', `auth check ${status}`);
      return {
        ok,
        status,
        error: String((out && out.error) || ''),
        state,
      };
    } catch (e) {
      return {
        ok: false,
        code: 'error',
        status: 'error',
        error: errText(e),
        state: typeof mod.getState === 'function' ? (mod.getState() || {}) : {},
      };
    }
  }

  // 通道接口测试：由插件实现 testInterface(config)，用合并后的当前配置校验用户提供的接口
  async function testChannel(channel, override = {}) {
    const slot = String(channel || '').trim();
    if (!slot) return { ok: false, code: 'bad_channel' };
    const mod = store.channelModule?.(slot);
    if (!mod || typeof mod.testInterface !== 'function') return { ok: false, code: 'unsupported' };
    const eff = store.effectiveChannel(slot);
    const merged = { ...(eff.config || {}) };
    if (override && typeof override === 'object' && !Array.isArray(override)) {
      for (const [k, v] of Object.entries(override)) {
        if (v == null) continue;
        if (typeof v === 'string' && !v.trim()) continue;
        merged[k] = typeof v === 'string' ? v.trim() : v;
      }
    }
    try {
      const result = await mod.testInterface(merged, { dir, root });
      addLog(slot, 'info', `interface test ${result && result.ok ? 'ok' : 'failed'}`);
      return result && typeof result === 'object' ? result : { ok: false, code: 'bad_result' };
    } catch (e) {
      addLog(slot, 'warn', `interface test failed: ${errText(e)}`);
      return { ok: false, code: 'error', error: errText(e) };
    }
  }

  async function handleSchedulerEvent(evt, payload) {
    if (evt !== 'run-end' || !payload || !payload.taskId) return;
    if (payload.jobId) {
      const w = workflowWatches.get(String(payload.jobId));
      if (w) { try { w.stop?.(); } catch { /* ignore */ } }
    }
    const origin = store.getTaskOrigin(payload.taskId);
    if (!origin) return;
    let task = null;
    try { task = scheduler?.store?.getTask?.(payload.taskId) || null; } catch { task = null; }
    let result = {};
    try {
      const job = payload.jobId ? await scheduler.queue.getJob(payload.jobId) : null;
      result = job && job.result ? JSON.parse(job.result) : {};
    } catch { result = {}; }
    const ok = Number(payload.status) === 1;
    const statusText = ok ? t('channels.bot.status_success') : t('channels.bot.status_failed');
    let detail = String(result.reportMarkdown || result.error || result.reason || '').trim();
    if (detail.length > 1500) detail = detail.slice(0, 1500) + '…';
    const text = t('channels.bot.task_done', { name: task?.name || payload.taskId, status: statusText, detail: detail ? `\n${detail}` : '' });
    addLog(origin.channel, 'info', `notify task ${payload.taskId}: ${statusText}`);
    await sendRaw(origin.channel, { userId: origin.userId, conversationId: origin.conversationId, extra: origin.extra }, text);
  }

  // 供通道会话里的 Agent（skill）主动发送一条带标题/正文/附件的消息到当前会话
  async function sendAgentMessage({ token, title, body, attachments } = {}) {
    const ctx = verifyToken(token);
    if (!ctx) return { error: 'bad-token', status: 403 };
    const channel = String(ctx.channel || '').trim();
    const conversationId = String(ctx.conversationId || ctx.userId || '').trim();
    if (!channel || !conversationId) return { error: 'bad-context', status: 400 };
    const titleText = String(title == null ? '' : title).trim();
    const bodyText = String(body == null ? '' : body).trim();
    const atts = normalizeOutgoingAttachments(attachments);
    if (!titleText && !bodyText && !atts.length) return { error: 'empty-message', status: 400 };
    if (!adapters.get(channel)) return { error: 'channel-not-running', status: 409 };
    const isEmail = channel === 'email';
    const text = isEmail ? bodyText : [titleText, bodyText].filter(Boolean).join('\n\n');
    const extra = isEmail ? { subject: titleText } : {};
    await sendRaw(channel, { userId: ctx.userId, conversationId, extra }, text, { agentSend: true }, atts);
    return { ok: true, channel, conversationId, attachments: channelCap(channel, 'attachments') ? atts.length : 0 };
  }

  // 开发工作流自验证完成后主动发送邮件通知：仅在「消息接入」中配置并启用了邮件通道时发送，
  // 收件人优先显式 to（如方案提交者邮箱），其次邮件配置的 recipient/to、已绑定的邮件会话、邮箱本身。
  async function sendEmailReport({ title, body, html = '', attachments = [], to = '' } = {}) {
    const eff = store.effectiveChannel('email');
    const mod = store.channelModule?.('email');
    const configured = !!(eff && eff.enabled && mod && (typeof mod.isConfigured !== 'function' || mod.isConfigured(eff.config)));
    if (!configured) return { ok: false, skipped: true, reason: 'email-not-configured' };
    const cfg = eff.config || {};
    const convs = (store.raw()?.conversations || [])
      .filter((c) => c && c.channel === 'email' && String(c.conversationId || '').trim())
      .map((c) => String(c.conversationId).trim());
    const candidates = [to, cfg.recipient, cfg.to, ...convs, cfg.mailbox]
      .map((x) => String(x || '').replace(/[\r\n]+/g, '').trim())
      .filter(Boolean);
    const recipient = candidates.find((x) => /^[^\s@<>()",;:]+@[^\s@<>()",;:]+\.[^\s@<>()",;:]+$/.test(x));
    if (!recipient) return { ok: false, skipped: true, reason: 'email-recipient-missing' };
    const adapter = adapters.get('email');
    if (!adapter) return { ok: false, skipped: true, reason: 'email-not-running' };
    try {
      const atts = normalizeOutgoingAttachments(attachments);
      const richHtml = String(html == null ? '' : html).trim();
      await sendEmailMessage({
        conversationId: recipient,
        userId: recipient,
        text: String(body == null ? '' : body),
        extra: { to: recipient, subject: String(title == null ? '' : title), ...(richHtml ? { html: richHtml } : {}) },
        ...(atts.length ? { attachments: atts } : {}),
      });
      addLog('email', 'info', `report mail sent to ${recipient}`);
      return { ok: true, to: recipient };
    } catch (e) {
      addLog('email', 'warn', `report mail failed: ${errText(e)}`);
      return { ok: false, error: errText(e) };
    }
  }

  // 清除指定通道会话的会话状态（供消息接入页面「清空会话」使用）
  function clearChannelSession({ channel, conversationId, agentId = '' } = {}) {
    const ch = String(channel || '').trim();
    const convId = String(conversationId || '').trim();
    if (!ch || !convId) return { ok: false, error: 'bad-request', status: 400 };
    const key = conversationKey(ch, { conversationId: convId, userId: convId });
    if (key) store.clearConversationSession(key);
    const aid = String(agentId || '').trim();
    if (aid && typeof store.clearAgentSession === 'function') {
      try { store.clearAgentSession(ch, convId, aid); } catch { /* ignore */ }
    } else if (typeof store.listAgentSessions === 'function' && typeof store.clearAgentSession === 'function') {
      for (const rec of store.listAgentSessions()) {
        if (rec && rec.channel === ch && String(rec.conversationId || '') === convId) {
          try { store.clearAgentSession(ch, convId, rec.agentId); } catch { /* ignore */ }
        }
      }
    }
    addLog(ch, 'info', `session cleared ${convId}`);
    return { ok: true, channel: ch, conversationId: convId };
  }


  const api = {
    store,
    start,
    stop,
    reload,
    status,
    publicConfig,
    updateConfig,
    verifyToken,
    recordTaskOrigin,
    handleIncoming: handleIncomingQueued,
    simulateIncoming,
    sendMessage,
    recoverInterrupted,
    checkChannelAuth,
    testChannel,
    jsRequest,
    jsTaskCreate,
    jsTasksList,
    agentSend: sendAgentMessage,
    sendEmailReport,
    handleSchedulerEvent,
    clearChannelSession,
    sessionNameFor,
    messages: (opts) => store.listMessages(opts),
    logs: () => logs.slice(-200),
  };
  return api;
}
