import crypto from 'node:crypto';
import { createChannelStore } from './store.js';
import { loadChannelPlugin, channelPluginInfo } from './plugin.js';
import { parseSlashCommand, parseCronSpec, splitMessageText } from './commands.js';
import { createTaskFromInput } from '../scheduler/task-create.js';
import { stripAnsi } from '../workflow-marker.js';
import { t } from '../i18n.js';

const LOG_MAX = 200;
const TOKEN_TTL_MS = 24 * 60 * 60 * 1000;
const CHAT_MAX_LEN = 3500;

function errText(e) { return String((e && e.message) || e || 'error'); }

export function createChannels({
  dir,
  root = process.cwd(),
  port = 22222,
  sessionManager = null,
  scheduler = null,
  projects = null,
  resolveAgent = () => ({ id: 'opencode', cmd: 'opencode' }),
  prepareAgentCreate = null,
  logger = console,
  launchDelayMs = 1200,
  turnIdleMs = 180000,
  turnMaxMs = 30 * 60 * 1000,
} = {}) {
  const store = createChannelStore({ dir, logger });
  const logs = [];
  const adapters = new Map();
  const states = { dingtalk: { running: false, error: null, implemented: null, pluginPath: '' }, custom: { running: false, error: null, implemented: null, pluginPath: '' } };
  const tokens = new Map();
  const chats = new Map();
  const seenMsgIds = new Map();
  let started = false;
  let stopping = false;

  function addLog(channel, level, text) {
    const item = { ts: Date.now(), channel, level, text: String(text || '').slice(0, 2000) };
    logs.push(item);
    if (logs.length > LOG_MAX) logs.shift();
    try { logger?.[level === 'error' ? 'warn' : 'info']?.(`[channel:${channel}] ${item.text}`); } catch { /* ignore */ }
  }

  function slotConfig(slot) {
    const cfg = store.raw();
    if (slot === 'dingtalk') {
      const eff = store.effectiveDingtalk();
      return {
        pluginPath: cfg.dingtalk.pluginPath,
        config: { appKey: eff.appKey, appSecret: eff.appSecret, clientId: eff.appKey, clientSecret: eff.appSecret },
      };
    }
    return { pluginPath: cfg.custom.pluginPath, config: { ...(cfg.custom.config || {}) } };
  }

  function slotEnabled(slot) {
    const cfg = store.raw();
    return slot === 'dingtalk' ? cfg.dingtalk.enabled : cfg.custom.enabled;
  }

  async function startSlot(slot) {
    const info = slotConfig(slot);
    states[slot] = { ...states[slot], pluginPath: info.pluginPath, error: null };
    if (!slotEnabled(slot)) {
      states[slot].running = false;
      states[slot].implemented = null;
      return;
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
      await plugin.start({
        config: info.config,
        logger: chLog,
        onMessage: (msg) => handleIncomingQueued(slot, msg),
      });
      adapters.set(slot, plugin);
      states[slot].running = true;
      addLog(slot, 'info', `channel started: ${plugin.name || slot}`);
    } catch (e) {
      if (plugin) { try { await plugin.stop(); } catch { /* ignore */ } }
      adapters.delete(slot);
      states[slot].running = false;
      states[slot].error = errText(e);
      addLog(slot, 'error', `channel start failed: ${errText(e)}`);
    }
  }

  async function stopSlot(slot) {
    const adapter = adapters.get(slot);
    adapters.delete(slot);
    states[slot].running = false;
    if (!adapter) return;
    try { await adapter.stop(); } catch (e) { addLog(slot, 'warn', `channel stop failed: ${errText(e)}`); }
  }

  async function reload() {
    stopping = false;
    await Promise.all(['dingtalk', 'custom'].map((s) => stopSlot(s)));
    await Promise.all(['dingtalk', 'custom'].map((s) => startSlot(s)));
    started = true;
  }

  async function start() {
    if (started) return status();
    await reload();
    return status();
  }

  async function stop() {
    stopping = true;
    await Promise.all(['dingtalk', 'custom'].map((s) => stopSlot(s)));
    started = false;
  }

  function status() {
    const cfg = store.raw();
    return {
      started,
      accessMode: cfg.accessMode,
      channels: {
        dingtalk: { ...states.dingtalk, enabled: cfg.dingtalk.enabled, plugin: channelPluginInfo(root, cfg.dingtalk.pluginPath) },
        custom: { ...states.custom, enabled: cfg.custom.enabled, plugin: channelPluginInfo(root, cfg.custom.pluginPath) },
      },
    };
  }

  function publicConfig() {
    const cfg = store.publicConfig();
    return {
      ...cfg,
      status: status(),
      logs: logs.slice(-80),
    };
  }

  async function updateConfig(patch) {
    const saved = store.update(patch);
    if (started) await reload();
    return publicConfig();
  }

  function issueToken(ctx) {
    const token = 'ch_' + crypto.randomBytes(16).toString('hex');
    tokens.set(token, { ...ctx, expiresAt: Date.now() + TOKEN_TTL_MS });
    return token;
  }

  function verifyToken(token) {
    const t = String(token || '').trim();
    if (!t) return null;
    const hit = tokens.get(t);
    if (!hit) return null;
    if (hit.expiresAt <= Date.now()) { tokens.delete(t); return null; }
    return { ...hit };
  }

  function recordTaskOrigin(task, origin) {
    if (!task || !task.id || !origin) return;
    store.recordTaskOrigin(task.id, origin);
  }

  function checkAccess(channel, msg) {
    return store.isAllowed(channel, msg);
  }

  async function sendRaw(channel, msg, text) {
    const parts = splitMessageText(text, CHAT_MAX_LEN);
    if (!parts.length) return;
    const adapter = adapters.get(channel);
    if (!adapter) { addLog(channel, 'warn', 'channel adapter not running, reply skipped'); return; }
    for (const part of parts) {
      try {
        await adapter.send({
          conversationId: String(msg.conversationId || ''),
          userId: String(msg.userId || ''),
          text: part,
          extra: msg.extra && typeof msg.extra === 'object' ? msg.extra : {},
        });
      } catch (e) {
        addLog(channel, 'warn', `send failed: ${errText(e)}`);
      }
    }
  }

  function projectRootOf(projectId) {
    try {
      const list = projects && typeof projects.listProjects === 'function' ? projects.listProjects() : [];
      const hit = list.find((p) => p.id === projectId);
      return hit && hit.root && hit.exists !== false ? hit.root : '';
    } catch { return ''; }
  }

  function resolveProject(channel, userId) {
    const pid = store.findBinding(channel, userId);
    if (!pid) return null;
    const rootDir = projectRootOf(pid);
    if (!rootDir) return null;
    return { id: pid, root: rootDir };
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

  async function createTaskForOrigin({ origin, prompt, name, schedule, once, run }) {
    if (!scheduler || !scheduler.store || !scheduler.engine || !scheduler.queue) {
      return { error: 'scheduler-unavailable' };
    }
    const project = resolveProject(origin.channel, origin.userId);
    if (!project) return { error: 'no-project' };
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
    const meta = { createIP: '127.0.0.1', employeeId: `channel:${origin.channel}` };
    const r = await createTaskFromInput({ store: scheduler.store, engine: scheduler.engine, queue: scheduler.queue, input, meta });
    if (r.error) return r;
    store.recordTaskOrigin(r.task.id, origin);
    if (run && once) {
      const rr = await scheduler.engine.manualRun(r.task.id);
      if (rr && rr.error) return { task: r.task, error: rr.error };
      return { task: r.task, job: rr && rr.job };
    }
    return { task: r.task };
  }

  function helpText() {
    return t('channels.bot.help');
  }

  function normalizeIncoming(raw) {
    const m = raw && typeof raw === 'object' ? raw : {};
    return {
      userId: String(m.userId || m.senderId || m.senderStaffId || '').trim(),
      conversationId: String(m.conversationId || m.chatId || m.userId || '').trim(),
      text: String(m.text ?? m.content ?? '').trim(),
      extra: m.extra && typeof m.extra === 'object' ? m.extra : {},
    };
  }

  async function handleCommand(channel, msg, cmd, project) {
    const origin = originOf(channel, msg);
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
      const hit = list.find((p) => p.id === want || p.name === cmd.rest);
      if (!hit) { await reply(channel, msg, t('channels.bot.project_not_found', { name: cmd.rest })); return; }
      store.setBinding({ channel, userId: msg.userId, projectId: hit.id });
      await reply(channel, msg, t('channels.bot.project_bound', { id: hit.id, root: hit.root }));
      return;
    }
    if (!project) {
      await reply(channel, msg, t('channels.bot.need_bind'));
      return;
    }
    if (cmd.command === 'new') {
      const key = chatKey(channel, msg.userId, project.id);
      const st = chats.get(key);
      if (st?.sessionId) { try { sessionManager?.kill?.(st.sessionId); } catch { /* ignore */ } }
      chats.delete(key);
      await reply(channel, msg, t('channels.bot.new_session'));
      return;
    }
    if (cmd.command === 'stop') {
      const key = chatKey(channel, msg.userId, project.id);
      const st = chats.get(key);
      if (st?.turn) { st.turn.cancelled = true; try { sessionManager?.write?.(st.sessionId, '\x03'); } catch { /* ignore */ } }
      await reply(channel, msg, t('channels.bot.stop_req'));
      return;
    }
    if (cmd.command === 'status') {
      const key = chatKey(channel, msg.userId, project.id);
      const st = chats.get(key);
      let sum = null;
      try { sum = scheduler?.queue?.summary ? await scheduler.queue.summary() : null; } catch { sum = null; }
      await reply(channel, msg, t('channels.bot.status_block', {
        project: `${project.id}（${project.root}）`,
        session: `${st?.sessionId || t('channels.bot.session_none')}${st?.turn ? t('channels.bot.busy_suffix') : ''}`,
        channel,
        state: states[channel]?.running ? t('channels.bot.running') : t('channels.bot.stopped'),
        queue: sum ? t('channels.bot.queue_summary', { queued: sum.queued || 0, running: sum.running || 0 }) : t('channels.bot.queue_unavailable'),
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
    await reply(channel, msg, t('channels.bot.unknown_cmd'));
  }

  function chatKey(channel, userId, projectId) {
    return `${channel}:${userId}:${projectId}`;
  }

  function cleanReply(raw, prompt, marker) {
    let s = stripAnsi(raw);
    if (prompt) {
      const p = String(prompt).replace(/\r/g, '');
      const pi = s.lastIndexOf(p);
      if (pi >= 0) s = s.slice(pi + p.length);
    }
    const idx = s.indexOf('DF_DONE:');
    if (idx >= 0) s = s.slice(0, idx);
    s = s.replace(/\[DevFlow\][\s\S]*$/g, '');
    s = s.replace(/\r/g, '').replace(/\n{3,}/g, '\n\n');
    try { s = s.replace(new RegExp(String(marker || '').replace(/[.*+?^${}()|[\]\\]/g, '\\$&'), 'g'), ''); } catch { /* ignore */ }
    return s.trim();
  }

  async function ensureChatSession(channel, msg, project) {
    const key = chatKey(channel, msg.userId, project.id);
    let st = chats.get(key);
    if (st?.sessionId) {
      const live = sessionManager?.get?.(st.sessionId);
      if (live && live.alive !== false) return { key, st };
      chats.delete(key);
      st = null;
    }
    if (!sessionManager) throw new Error('session-manager-unavailable');
    if (!st) st = { sessionId: '', key, turn: null, queue: [], readyAt: 0, token: '', startedOnce: false };
    const agent = (typeof resolveAgent === 'function' ? resolveAgent() : null) || {};
    const agentId = agent.id || 'opencode';
    const agentCmd = agent.cmd || 'opencode';
    const ctx = { channel, userId: msg.userId, projectId: project.id, conversationId: msg.conversationId };
    const token = issueToken(ctx);
    const env = {
      DEVFLOW_CHANNEL_TOKEN: token,
      DEVFLOW_CHANNELS_API: `http://127.0.0.1:${port}`,
      DEVFLOW_CHANNEL_ID: channel,
      DEVFLOW_CHANNEL_USER: msg.userId,
      DEVFLOW_CHANNEL_PROJECT: project.id,
    };
    try { if (typeof prepareAgentCreate === 'function') prepareAgentCreate({ kind: 'agent', projectId: project.id, cwd: project.root, agentId }); } catch { /* ignore */ }
    const session = await sessionManager.create({
      projectId: project.id, cwd: project.root,
      name: t('channels.bot.session_name', { channel, user: msg.userId }),
      kind: 'agent', agentId, agentCmd, env,
    });
    st.sessionId = session.id;
    st.turn = null;
    st.queue = st.queue || [];
    st.readyAt = 0;
    st.token = token;
    chats.set(key, st);
    const launch = agent.cmd ? String(agent.cmd) : 'opencode';
    st.readyAt = Date.now() + 100 + launchDelayMs;
    setTimeout(() => {
      try { sessionManager.write(session.id, `${launch}\r`); } catch { /* ignore */ }
    }, 100);
    return { key, st };
  }

  function chatPromptWithTool(channel, msg, project, text, marker, firstTurn) {
    const cli = `node "${root.replace(/\\/g, '/')}/server/channels/queue-cli.mjs"`;
    const tool = t('channels.bot.prompt_tool', { cli });
    const parts = [];
    if (firstTurn) parts.push(t('channels.bot.prompt_header', { channel, project: project.id, tool }));
    parts.push(String(text).replace(/\r/g, ' ').replace(/\n+/g, ' '));
    const [m0, mid, m2] = marker.split(':');
    parts.push(t('channels.bot.prompt_marker', { a: `${m0}:`, b: mid, c: `:${m2}` }));
    return parts.join(' ');
  }

  async function processChat(channel, msg, project, text) {
    const { key, st } = await ensureChatSession(channel, msg, project);
    const marker = `DF_DONE:${crypto.randomBytes(4).toString('hex')}:0`;
    const firstTurn = !st.turn && !st.startedOnce;
    st.startedOnce = true;
    const prompt = chatPromptWithTool(channel, msg, project, text, marker, firstTurn);
    const wait = Math.max(0, (st.readyAt || 0) - Date.now()) + 150;
    if (wait > 0) await new Promise((r) => setTimeout(r, wait));
    if (stopping) return;
    const turn = {
      marker, prompt, raw: '', buffer: '', cancelled: false, done: false,
      idleTimer: null, maxTimer: null, resolve: null,
    };
    st.turn = turn;
    const finish = async (extraText = '') => {
      if (turn.done) return;
      turn.done = true;
      if (turn.idleTimer) clearTimeout(turn.idleTimer);
      if (turn.maxTimer) clearTimeout(turn.maxTimer);
      try { turn.cleanup?.(); } catch { /* ignore */ }
      st.turn = null;
      const cleaned = cleanReply(turn.raw, prompt, marker) || extraText;
      const out = cleaned && cleaned.trim() ? cleaned.trim() : t('channels.bot.reply_empty');
      await sendRaw(channel, msg, out);
    };
    const onData = (session, chunk) => {
      if (!session || session.id !== st.sessionId || turn.done) return;
      const s = String(chunk || '');
      turn.raw += s;
      if (turn.raw.length > 512 * 1024) turn.raw = turn.raw.slice(-256 * 1024);
      const idPart = marker.split(':')[1];
      const cleanNow = stripAnsi(turn.raw);
      if (cleanNow.includes('DF_DONE:') && new RegExp(`DF_DONE:\\s*${idPart.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}\\s*:0`).test(cleanNow)) {
        void finish();
        return;
      }
      if (turn.idleTimer) clearTimeout(turn.idleTimer);
      turn.idleTimer = setTimeout(() => { void finish(); }, turnIdleMs);
      turn.idleTimer.unref?.();
    };
    sessionManager.on?.('data', onData);
    turn.cleanup = () => sessionManager.off?.('data', onData);
    turn.maxTimer = setTimeout(() => { void finish(t('channels.bot.reply_timeout')); }, turnMaxMs);
    turn.maxTimer.unref?.();
    turn.idleTimer = setTimeout(() => { void finish(); }, turnIdleMs);
    turn.idleTimer.unref?.();
    try {
      sessionManager.write(st.sessionId, prompt);
      await new Promise((r) => setTimeout(r, 30));
      sessionManager.write(st.sessionId, '\r');
    } catch (e) {
      addLog(channel, 'error', `write pty failed: ${errText(e)}`);
      await finish(t('channels.bot.write_failed', { msg: errText(e) }));
      turn.cleanup?.();
    }
  }

  async function handleIncoming(channel, rawMsg) {
    const msg = normalizeIncoming(rawMsg);
    if (!msg.text) return;
    const msgId = String(msg.extra?.msgId || '').trim();
    if (msgId) {
      const now = Date.now();
      for (const [k, t] of seenMsgIds) if (now - t > 10 * 60 * 1000) seenMsgIds.delete(k);
      if (seenMsgIds.has(`${channel}:${msgId}`)) return;
      seenMsgIds.set(`${channel}:${msgId}`, now);
    }
    addLog(channel, 'info', `incoming ${msg.userId}: ${msg.text.slice(0, 120)}`);
    if (!checkAccess(channel, msg)) {
      addLog(channel, 'warn', `denied ${channel}/${msg.userId}/${msg.conversationId}`);
      await reply(channel, msg, t('channels.bot.denied'));
      return;
    }
    const cmd = parseSlashCommand(msg.text);
    const project = resolveProject(channel, msg.userId);
    if (cmd && cmd.command !== 'project') {
      try { await handleCommand(channel, msg, cmd, project); } catch (e) { await reply(channel, msg, t('channels.bot.cmd_failed', { msg: errText(e) })); }
      return;
    }
    try { await handleCommand(channel, msg, cmd, project); } catch (e) { await reply(channel, msg, t('channels.bot.cmd_failed', { msg: errText(e) })); }
  }

  async function processQueueItem(channel, msg, project, text) {
    try { await processChat(channel, msg, project, text); } catch (e) { await reply(channel, msg, t('channels.bot.chat_failed', { msg: errText(e) })); }
  }

  // 普通对话串行：同一 (channel,user,project) 排队，避免并发写同一个 PTY
  const origHandleIncoming = handleIncoming;
  async function handleIncomingQueued(channel, rawMsg) {
    const msg = normalizeIncoming(rawMsg);
    if (!msg.text) return;
    const cmd = parseSlashCommand(msg.text);
    if (cmd) return origHandleIncoming(channel, rawMsg);
    if (!checkAccess(channel, msg)) return origHandleIncoming(channel, rawMsg);
    const project = resolveProject(channel, msg.userId);
    if (!project) { await reply(channel, msg, t('channels.bot.need_bind')); return; }
    const key = chatKey(channel, msg.userId, project.id);
    let st = chats.get(key);
    if (!st) { st = { key, sessionId: '', turn: null, queue: [], readyAt: 0, token: '' }; chats.set(key, st); }
    if (!st.queue) st.queue = [];
    const item = { channel, msg, project, text: msg.text };
    if (st.turn || st.queue.length) {
      st.queue.push(item);
      return;
    }
    await processQueueItem(channel, msg, project, msg.text);
    while (st.queue.length) {
      const next = st.queue.shift();
      await processQueueItem(next.channel, next.msg, next.project, next.text);
    }
  }

  async function handleSchedulerEvent(evt, payload) {
    if (evt !== 'run-end' || !payload || !payload.taskId) return;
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

  // 对外暴露：挂载 HTTP 所需的验证与状态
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
    handleSchedulerEvent,
    logs: () => logs.slice(-200),
  };
  return api;
}
