// 独立通道网关守护进程：托管长连接通道插件（如微信），收到的消息先落盘队列，
// server 重启期间连接不断、消息不丢；server 启动后再拉取队列并处理。
// 由 server/channels/gateway/client.js 在通道启用时拉起，独立控制台/进程运行。
import fs from 'node:fs';
import path from 'node:path';
import http from 'node:http';
import crypto from 'node:crypto';
import { createChannelStore } from '../store.js';
import { loadChannelPlugin } from '../plugin.js';
import { createInbox } from './queue.js';
import { resolveDefaultPorts } from '@devflow/shared';

function parseArgs(argv) {
  const out = {};
  for (let i = 0; i < argv.length; i++) {
    const a = String(argv[i] || '');
    if (!a.startsWith('--')) continue;
    const key = a.slice(2);
    const next = argv[i + 1];
    if (next != null && !String(next).startsWith('--')) { out[key] = String(next); i++; }
    else out[key] = '1';
  }
  return out;
}

const args = parseArgs(process.argv.slice(2));
const DIR = String(args.dir || process.env.DEVFLOW_CHANNELS_DIR || '').trim();
const ROOT = String(args.root || process.env.DEVFLOW_APP_ROOT || process.cwd()).trim();
const SERVER_PORT = Number(args.port || process.env.DEVFLOW_PORT || 0) || 0;

// 网关本地 HTTP 端口：从主端口连续向上排（主端口+4，避让 LLM 中转/代理/站点），绑不上就依次重试下一个。
function candidatePorts() {
  if (!SERVER_PORT) return [0];
  const start = resolveDefaultPorts(SERVER_PORT).gateway;
  const out = [];
  for (let i = 0; i < 20; i++) {
    const p = start + i;
    if (p > 0 && p <= 65535 && p !== SERVER_PORT) out.push(p);
  }
  return out;
}
if (!DIR) { console.error('[channel-gateway] --dir required'); process.exit(2); }

const gwDir = path.join(DIR, 'gateway');
fs.mkdirSync(gwDir, { recursive: true });
const infoFile = path.join(gwDir, 'gateway.json');
const lockFile = path.join(gwDir, 'daemon.pid');
const logFile = path.join(gwDir, 'daemon.log');

function pidAlive(pid) {
  try { process.kill(pid, 0); return true; } catch { return false; }
}

function acquireLock() {
  for (let i = 0; i < 3; i++) {
    try {
      fs.writeFileSync(lockFile, JSON.stringify({ pid: process.pid, startedAt: Date.now() }), { flag: 'wx' });
      return true;
    } catch (e) {
      if (e && e.code !== 'EEXIST') return false;
      let old = 0;
      try { old = Number(JSON.parse(fs.readFileSync(lockFile, 'utf8')).pid) || 0; } catch { old = 0; }
      if (old && old !== process.pid && pidAlive(old)) return false;
      try { fs.unlinkSync(lockFile); } catch { /* ignore */ }
    }
  }
  return false;
}

function releaseLock() {
  try {
    const cur = JSON.parse(fs.readFileSync(lockFile, 'utf8'));
    if (Number(cur && cur.pid) === process.pid) fs.unlinkSync(lockFile);
  } catch { /* ignore */ }
}

function writeInfo(info) {
  const tmp = `${infoFile}.${process.pid}.tmp`;
  fs.writeFileSync(tmp, JSON.stringify(info, null, 2), 'utf8');
  fs.renameSync(tmp, infoFile);
}

function removeInfo() {
  try {
    const cur = JSON.parse(fs.readFileSync(infoFile, 'utf8'));
    if (Number(cur && cur.pid) === process.pid) fs.unlinkSync(infoFile);
  } catch { /* ignore */ }
}

let seq = 0;
const logs = [];
function addLog(channel, level, text) {
  const item = {
    seq: ++seq,
    ts: Date.now(),
    channel: String(channel || 'gateway'),
    level: level === 'error' ? 'error' : (level === 'warn' ? 'warn' : 'info'),
    text: String(text == null ? '' : text).slice(0, 2000),
  };
  logs.push(item);
  if (logs.length > 500) logs.shift();
  try {
    fs.appendFileSync(logFile, `${new Date(item.ts).toISOString()} [${item.level}] [${item.channel}] ${item.text}\n`, 'utf8');
  } catch { /* ignore */ }
  return item;
}

async function healthAlive() {
  try {
    if (!fs.existsSync(infoFile)) return false;
    const old = JSON.parse(fs.readFileSync(infoFile, 'utf8'));
    if (!old || !old.port || !old.token || !pidAlive(Number(old.pid))) return false;
    const r = await fetch(`http://127.0.0.1:${old.port}/health`, {
      headers: { 'x-df-gateway-token': String(old.token) },
      signal: AbortSignal.timeout(1500),
    });
    return r.ok;
  } catch { return false; }
}

if (!(await healthAlive()) && !acquireLock()) {
  addLog('gateway', 'info', 'another gateway is already running, exit');
  process.exit(0);
}

const inbox = createInbox(DIR);
let store = createChannelStore({ dir: DIR, root: ROOT, logger: {
  info: () => {},
  warn: (m) => addLog('gateway', 'warn', m),
  error: (m) => addLog('gateway', 'error', m),
} });
const adapters = new Map();
const states = {};
let stopping = false;

function setState(slot, patch) {
  states[slot] = {
    running: false, error: null, implemented: true, pluginPath: '',
    ...(states[slot] || {}),
    ...(patch && typeof patch === 'object' ? patch : {}),
    gateway: true,
  };
}

function watchable(slot) {
  const mod = store.channelModule(slot);
  return !!(mod && typeof mod.startWatch === 'function');
}

async function stopWatcher(slot) {
  const plugin = adapters.get(slot);
  adapters.delete(slot);
  setState(slot, { running: false });
  if (!plugin) return;
  try {
    if (typeof plugin.raw?.stopWatch === 'function') await plugin.raw.stopWatch();
    else await plugin.stop();
  } catch (e) {
    addLog(slot, 'warn', `stop watcher failed: ${(e && e.message) || e}`);
  }
}

async function stopWatchers() {
  await Promise.all([...adapters.keys()].map((slot) => stopWatcher(slot)));
}

async function startWatcher(slot) {
  const eff = store.effectiveChannel(slot);
  setState(slot, { pluginPath: eff.pluginPath, implemented: true, error: null });
  if (!eff.enabled) { setState(slot, { running: false }); return; }
  try {
    const plugin = await loadChannelPlugin({ root: ROOT, pluginPath: eff.pluginPath });
    if (plugin.implemented === false) { setState(slot, { running: false, implemented: false }); return; }
    if (typeof plugin.raw?.startWatch !== 'function') { setState(slot, { running: false, implemented: null }); return; }
    const chLog = {
      info: (m) => addLog(slot, 'info', m),
      warn: (m) => addLog(slot, 'warn', m),
      error: (m) => addLog(slot, 'error', m),
      debug: () => {},
    };
    await plugin.raw.startWatch({
      config: eff.config,
      getConfig: () => {
        try { store.reloadConfig(); } catch { /* ignore */ }
        return store.effectiveChannel(slot);
      },
      root: ROOT,
      dir: DIR,
      watchIntervalMs: 3000,
      logger: chLog,
      onMessage: (msg) => {
        const it = inbox.append(slot, msg);
        addLog(slot, 'info', `queued message ${String(msg?.userId || '')}: ${String(msg?.text || '').slice(0, 120)} (qid=${it?.qid || ''})`);
      },
      onState: (st) => {
        setState(slot, {
          running: !!(st && st.running),
          error: (st && st.error) || null,
        });
      },
    });
    adapters.set(slot, plugin);
    setState(slot, { running: true, error: null, implemented: true, pluginPath: eff.pluginPath });
    addLog(slot, 'info', 'gateway watcher started');
  } catch (e) {
    setState(slot, { running: false, error: String((e && e.message) || e) });
    addLog(slot, 'warn', `gateway watcher failed: ${(e && e.message) || e}`);
  }
}

async function startWatchers() {
  for (const slot of store.channelIds()) {
    if (stopping) return;
    if (!watchable(slot)) continue;
    if (!store.effectiveChannel(slot).enabled) { setState(slot, { running: false, pluginPath: store.effectiveChannel(slot).pluginPath }); continue; }
    await startWatcher(slot);
  }
}

async function reloadAll() {
  await stopWatchers();
  store = createChannelStore({ dir: DIR, root: ROOT, logger: {
    info: () => {},
    warn: (m) => addLog('gateway', 'warn', m),
    error: (m) => addLog('gateway', 'error', m),
  } });
  await startWatchers();
}

function activeWatchCount() {
  let n = 0;
  for (const slot of store.channelIds()) {
    if (watchable(slot) && store.effectiveChannel(slot).enabled) n++;
  }
  return n;
}

const token = crypto.randomBytes(24).toString('hex');
const startedAt = Date.now();

function sendJson(res, status, obj) {
  const body = JSON.stringify(obj);
  res.writeHead(status, { 'Content-Type': 'application/json; charset=utf-8', 'Content-Length': Buffer.byteLength(body) });
  res.end(body);
}

function readBody(req, limit = 1024 * 1024) {
  return new Promise((resolve, reject) => {
    const chunks = []; let total = 0;
    req.on('data', (c) => {
      total += c.length;
      if (total > limit) { reject(new Error('body too large')); req.destroy(); return; }
      chunks.push(c);
    });
    req.on('end', () => { try { resolve(chunks.length ? JSON.parse(Buffer.concat(chunks).toString('utf8')) : {}); } catch (e) { reject(e); } });
    req.on('error', reject);
  });
}

function authorized(req) {
  const got = String(req.headers['x-df-gateway-token'] || '');
  if (!got) return false;
  const a = Buffer.from(got);
  const b = Buffer.from(token);
  return a.length === b.length && crypto.timingSafeEqual(a, b);
}

function channelStates() {
  const out = {};
  for (const slot of store.channelIds()) {
    if (!watchable(slot)) continue;
    const eff = store.effectiveChannel(slot);
    if (!eff.enabled) continue;
    out[slot] = { ...(states[slot] || { running: false, error: null, implemented: true, pluginPath: eff.pluginPath }), gateway: true };
  }
  return out;
}

let server = null;

async function shutdown(code = 0) {
  if (stopping) return;
  stopping = true;
  inbox.wakeAll();
  await stopWatchers();
  try { if (server) await new Promise((r) => server.close(() => r())); } catch { /* ignore */ }
  removeInfo();
  releaseLock();
  addLog('gateway', 'info', 'gateway stopped');
  setTimeout(() => process.exit(code), 50);
}

process.on('SIGINT', () => { void shutdown(0); });
process.on('SIGTERM', () => { void shutdown(0); });
process.on('exit', () => { removeInfo(); releaseLock(); });

async function handleRequest(req, res) {
  try {
    if (!authorized(req)) return sendJson(res, 401, { ok: false, error: 'unauthorized' });
    const url = new URL(req.url, 'http://localhost');
    const p = url.pathname;
    if (p === '/health' && req.method === 'GET') {
      return sendJson(res, 200, { ok: true, pid: process.pid, startedAt });
    }
    if (p === '/status' && req.method === 'GET') {
      return sendJson(res, 200, { ok: true, pid: process.pid, startedAt, seq, channels: channelStates(), counts: inbox.counts() });
    }
    if (p === '/poll' && req.method === 'GET') {
      const after = Number(url.searchParams.get('after') || 0) || 0;
      const newer = logs.filter((it) => it.seq > after);
      return sendJson(res, 200, { ok: true, seq, logs: newer, channels: channelStates(), counts: inbox.counts() });
    }
    if (p === '/inbox' && req.method === 'GET') {
      const channel = String(url.searchParams.get('channel') || '').trim();
      const timeout = Math.min(Math.max(0, Number(url.searchParams.get('timeout') || 0) || 0), 30000);
      if (!channel) return sendJson(res, 400, { ok: false, error: 'channel required' });
      const messages = timeout > 0 ? await inbox.wait(channel, timeout) : inbox.list(channel);
      return sendJson(res, 200, { ok: true, channel, messages });
    }
    if (p === '/ack' && req.method === 'POST') {
      const body = await readBody(req);
      const removed = inbox.ack(body.channel, body.ids);
      return sendJson(res, 200, { ok: true, removed });
    }
    if (p === '/send' && req.method === 'POST') {
      const body = await readBody(req);
      const channel = String(body.channel || '').trim();
      const plugin = adapters.get(channel);
      if (!plugin) return sendJson(res, 400, { ok: false, error: `channel adapter not running: ${channel}` });
      try {
        await plugin.send({
          conversationId: String(body.conversationId || ''),
          userId: String(body.userId || ''),
          text: String(body.text || ''),
          extra: body.extra && typeof body.extra === 'object' ? body.extra : {},
          attachments: Array.isArray(body.attachments) ? body.attachments : [],
        });
        return sendJson(res, 200, { ok: true });
      } catch (e) {
        return sendJson(res, 500, { ok: false, error: String((e && e.message) || e) });
      }
    }
    if (p === '/reload' && req.method === 'POST') {
      await reloadAll();
      return sendJson(res, 200, { ok: true, channels: channelStates() });
    }
    if (p === '/shutdown' && req.method === 'POST') {
      sendJson(res, 200, { ok: true });
      setImmediate(() => { void shutdown(0); });
      return;
    }
    return sendJson(res, 404, { ok: false, error: 'not found' });
  } catch (e) {
    try { return sendJson(res, 500, { ok: false, error: String((e && e.message) || e) }); } catch { /* ignore */ }
  }
}

function listenOnce(listenPort) {
  return new Promise((resolve, reject) => {
    const s = http.createServer(handleRequest);
    const onErr = (e) => { try { s.close(); } catch { /* ignore */ } reject(e); };
    s.once('error', onErr);
    s.listen(listenPort, '127.0.0.1', () => {
      s.removeListener('error', onErr);
      resolve(s);
    });
  });
}

let port = 0;
for (const candidate of candidatePorts()) {
  try {
    server = await listenOnce(candidate);
    port = server.address().port;
    if (candidate !== port) addLog('gateway', 'info', `gateway port ${candidate} bound as ${port}`);
    break;
  } catch (e) {
    const code = (e && e.code) || 'error';
    if (candidate === 0) throw e;
    addLog('gateway', 'warn', `gateway port ${candidate} unavailable (${code}), retry next`);
  }
}
if (!server) {
  addLog('gateway', 'warn', 'all candidate ports unavailable, fallback to ephemeral port');
  server = await listenOnce(0);
  port = server.address().port;
}
if (SERVER_PORT && port > SERVER_PORT && port <= SERVER_PORT + 100) addLog('gateway', 'info', `gateway port picked ${port} (server port ${SERVER_PORT})`);

writeInfo({ pid: process.pid, port, token, startedAt, dir: DIR, root: ROOT });
addLog('gateway', 'info', `gateway listening pid=${process.pid} port=${port}`);
await startWatchers();

if (!activeWatchCount()) {
  addLog('gateway', 'info', 'no enabled watchable channel, gateway exit');
  await shutdown(0);
}
