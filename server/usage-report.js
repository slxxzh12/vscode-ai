import fs from 'node:fs';
import os from 'node:os';
import { collectAgentStats, isClaudeFamily, readStatsFile, refreshStatsOutput } from './collaboration/agent-stats.js';
import { SOURCE_AUTO, SOURCE_IMAGE } from './usage-store.js';
import path from 'node:path';

// 自动采集窗口：每天 13:00-14:00、18:00-19:00 与 22:00 之后各一次，其他时间不主动调用 stats。
export const REPORT_SLOT_HOURS = [13, 18, 22];
const LAST_SLOT_HOUR = REPORT_SLOT_HOURS[REPORT_SLOT_HOURS.length - 1];
const DAY_MS = 24 * 60 * 60 * 1000;
const DEFAULT_CONFIG = { masterUrl: '', token: '', days: 60, masterPublicKey: '', lastSlot: '' };

// 上报随附的会话清单条数上限（按最近活跃排序后截断）。会话账本本身最多保留 5000 个（session-ledger 的 MAX_SESSIONS），
// 这里与之对齐，保证 slave 上报的会话不被额外截断。
export const MAX_SESSION_ROWS = 5000;

// 「黑洞」每日×会话输入明细：按最近天数窗口 + 条数上限截断。
export const MAX_VOID_SESSION_ROWS = 500;

// 「黑洞」按月×用户输入汇总条数上限。
export const MAX_VOID_MONTH_ROWS = 5000;

function numOr0(v) {
  return Math.max(0, Math.round(Number(v) || 0));
}

// 把本机「月×用户」输入汇总规整成上报用的最小字段集（含历史 seed，不受最近天数窗口限制）。
export function pickVoidMonths(rows, { maxRows = MAX_VOID_MONTH_ROWS } = {}) {
  if (!Array.isArray(rows)) return [];
  const out = [];
  for (const r of rows) {
    if (!r || typeof r !== 'object') continue;
    const month = String(r.month || '');
    if (!/^\d{4}-\d{2}$/.test(month)) continue;
    const messages = numOr0(r.messages);
    const chars = numOr0(r.chars);
    if (!messages && !chars) continue;
    out.push({
      month,
      userId: String(r.userId || ''),
      userName: String(r.userName || ''),
      messages,
      chars,
    });
  }
  out.sort((a, b) => b.month.localeCompare(a.month) || b.messages - a.messages || b.chars - a.chars);
  return out.slice(0, Math.max(0, Number(maxRows) || MAX_VOID_MONTH_ROWS));
}

// 把本机「天×会话」输入明细规整成上报用最小字段集，并按窗口/上限截断。
export function pickVoidSessionDays(rows, { days = 60, nowTs = Date.now(), maxRows = MAX_VOID_SESSION_ROWS } = {}) {
  if (!Array.isArray(rows)) return [];
  const win = Math.max(1, Number(days) || 60);
  const cutoff = localDayKey(nowTs - win * DAY_MS);
  const out = [];
  for (const r of rows) {
    if (!r || typeof r !== 'object') continue;
    const day = String(r.day || '');
    if (!/^\d{4}-\d{2}-\d{2}$/.test(day)) continue;
    if (cutoff && day < cutoff) continue;
    const messages = numOr0(r.messages);
    const chars = numOr0(r.chars);
    if (!messages && !chars) continue;
    out.push({
      day,
      sessionId: String(r.sessionId || ''),
      tabName: String(r.tabName || ''),
      projectId: String(r.projectId || ''),
      userId: String(r.userId || ''),
      userName: String(r.userName || ''),
      messages,
      chars,
    });
  }
  out.sort((a, b) => b.day.localeCompare(a.day) || b.messages - a.messages || b.chars - a.chars);
  return out.slice(0, Math.max(0, Number(maxRows) || MAX_VOID_SESSION_ROWS));
}

// 把本机会话行规整成上报用的最小字段集（只留会话名/sessionId 等展示需要的信息）。
export function pickSessionRows(rows) {
  if (!Array.isArray(rows)) return [];
  const out = [];
  for (const r of rows) {
    const sessionId = String((r && r.sessionId) || '').trim();
    if (!sessionId) continue;
    out.push({
      sessionId,
      tabName: String((r && r.tabName) || ''),
      projectId: String((r && r.projectId) || ''),
      userId: String((r && r.userId) || ''),
      userName: String((r && r.userName) || ''),
      messages: Number(r && r.messages) || 0,
      chars: Number(r && r.chars) || 0,
      lastTs: Number(r && r.lastTs) || 0,
    });
  }
  out.sort((a, b) => b.lastTs - a.lastTs);
  return out.slice(0, MAX_SESSION_ROWS);
}

// 解析 master 的访问链接：http://<host>:<port>/?access=<token>
export function parseInviteLink(link) {
  let u;
  try { u = new URL(String(link || '').trim()); } catch { return { error: 'bad-link' }; }
  if (u.protocol !== 'http:' && u.protocol !== 'https:') return { error: 'bad-link' };
  const token = u.searchParams.get('access') || '';
  const port = Number(u.port || (u.protocol === 'https:' ? 443 : 80));
  if (!u.hostname || !port || !token) return { error: 'bad-link' };
  // pk = 群主公钥（PEM 的 base64url），作为身份锚点钉住：群主换 IP 后仍是同一台机器
  const pkB64 = u.searchParams.get('pk') || '';
  let masterPublicKey = '';
  if (pkB64) { try { masterPublicKey = Buffer.from(pkB64, 'base64url').toString('utf8'); } catch { masterPublicKey = ''; } }
  return { masterUrl: `${u.protocol}//${u.hostname}:${port}`, token, masterPublicKey };
}

function localDayKey(ts = Date.now()) {
  const d = new Date(ts);
  const p = (n) => String(n).padStart(2, '0');
  return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())}`;
}

// 当前所处的采集窗口 key（13 点窗口为 "<日期>:13"，18 点窗口为 "<日期>:18"，22 点后为 "<日期>:22"），不在窗口返回 ''。
export function currentSlotKey(ts = Date.now()) {
  const hour = new Date(ts).getHours();
  if (hour >= LAST_SLOT_HOUR) return `${localDayKey(ts)}:${LAST_SLOT_HOUR}`;
  if (REPORT_SLOT_HOURS.includes(hour)) return `${localDayKey(ts)}:${hour}`;
  return '';
}

// 下一个自动采集点：处于窗口内且本窗口尚未跑过 → 立刻；否则等到下一个 13:00 / 18:00 / 22:00。
// lastSlot 用于避免同一天同一窗口因重启重复采集。
export function nextSlot(ts = Date.now(), lastSlot = '') {
  const cur = currentSlotKey(ts);
  if (cur && cur !== lastSlot) return { key: cur, at: ts };
  const d = new Date(ts);
  const candidates = [];
  for (let offset = 0; offset <= 2; offset += 1) {
    const base = new Date(d.getFullYear(), d.getMonth(), d.getDate() + offset);
    for (const hour of REPORT_SLOT_HOURS) {
      const at = new Date(base.getFullYear(), base.getMonth(), base.getDate(), hour, 0, 0, 0).getTime();
      const key = `${localDayKey(at)}:${hour}`;
      if (key !== lastSlot && at >= ts) candidates.push({ key, at });
    }
  }
  candidates.sort((a, b) => a.at - b.at);
  return candidates[0] || { key: '', at: ts + DAY_MS };
}

export function nextDelay(nowMs = Date.now(), lastSlot = '') {
  const slot = nextSlot(nowMs, lastSlot);
  return Math.max(0, slot.at - nowMs);
}

export function loadReportConfig(file) {
  if (!file || !fs.existsSync(file)) return { ...DEFAULT_CONFIG };
  try {
    const raw = JSON.parse(fs.readFileSync(file, 'utf8'));
    return {
      masterUrl: typeof raw.masterUrl === 'string' ? raw.masterUrl : '',
      token: typeof raw.token === 'string' ? raw.token : '',
      days: Number.isFinite(Number(raw.days)) && Number(raw.days) > 0 ? Number(raw.days) : DEFAULT_CONFIG.days,
      masterPublicKey: typeof raw.masterPublicKey === 'string' ? raw.masterPublicKey : '',
      lastSlot: typeof raw.lastSlot === 'string' ? raw.lastSlot : '',
    };
  } catch { return { ...DEFAULT_CONFIG }; }
}

export function saveReportConfig(file, cfg) {
  const next = {
    masterUrl: String((cfg && cfg.masterUrl) || ''),
    token: String((cfg && cfg.token) || ''),
    days: Number.isFinite(Number(cfg && cfg.days)) && Number(cfg.days) > 0 ? Number(cfg.days) : DEFAULT_CONFIG.days,
    masterPublicKey: String((cfg && cfg.masterPublicKey) || ''),
    lastSlot: String((cfg && cfg.lastSlot) || ''),
  };
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, JSON.stringify(next, null, 2), 'utf8');
  return next;
}

// slave 侧上报器：只在每天 13:00-14:00、18:00-19:00 与 22:00 之后各采集上报一次（先本地落库自己这份，再发给 master）；
// 其他时间不主动调用 stats。手动「立即上报」与图片识别上报不受此限制。
export function createUsageReporter({
  file, identity, peers = null, onLocal = null, onCollected = null, cmd = 'opencode', statsCmd = '', resolveAgent = null, collect = null,
  getStartDir = null,   // () => 用户当前选中目录根；采集时作为 stats 命令的起始目录（无则回退用户主目录）
  statsFile = null,     // 采集原文落盘路径（如 <数据目录>/cache/collaboration/stats.txt），传给采集器
  getChatDaily = null,  // () => { 'YYYY-MM-DD': 当天用户聊天消息数 }（上报前一天），与 agent stats 一起上报
  getSessions = null,   // () => 本机会话行数组（含 sessionId/tabName 等），随用量一起上报给 master
  getVoidTotals = null, // () => { messages, chars } 本应用（黑洞）自身记录的用户消息总数/字符数
  getVoidSessionDays = null, // () => 每日×会话输入明细（黑洞口径）
  getVoidMonths = null, // () => 月×用户输入汇总（黑洞口径，含历史 seed）
  readStats = readStatsFile,     // 读采集结果文件（消费）
  refresh = refreshStatsOutput,  // 后台刷新采集文件（生产）
  fetchFn = fetch, logger = console,
  now = () => Date.now(), scheduleFn = (fn, ms) => setTimeout(fn, ms),
} = {}) {
  let timer = null;
  let stopped = false;
  let status = { lastAt: 0, lastOk: null, lastError: '', nextAt: 0 };

  const config = () => loadReportConfig(file);
  const statusOf = () => ({ ...status, config: config() });

  const currentAgent = () => {
    const r = typeof resolveAgent === 'function' ? resolveAgent() : null;
    return {
      cmd: (r && r.cmd) || cmd,
      statsCmd: (r && r.statsCmd) || statsCmd,
    };
  };

  // 上报一份已采集的用量（本地落库 + 发给 master）；source 缺省 auto，图片识别显式传 image
  async function submit(usage) {
    const cfg = config();
    const chatDaily = typeof getChatDaily === 'function' ? (getChatDaily() || {}) : {};
    const sessionRows = typeof getSessions === 'function' ? pickSessionRows(getSessions()) : null;
    const vtot = typeof getVoidTotals === 'function' ? (getVoidTotals() || {}) : null;
    const voidSessionDays = typeof getVoidSessionDays === 'function'
      ? pickVoidSessionDays(getVoidSessionDays(), { days: cfg.days, nowTs: now() })
      : null;
    const voidMonths = typeof getVoidMonths === 'function'
      ? pickVoidMonths(getVoidMonths())
      : null;
    const voidFields = vtot && Number.isFinite(Number(vtot.messages)) && Number.isFinite(Number(vtot.chars))
      ? { voidMessages: Math.max(0, Math.round(Number(vtot.messages))), voidChars: Math.max(0, Math.round(Number(vtot.chars))) }
      : {};
    const today = localDayKey(now());
    const todayChat = Number(chatDaily[today]);
    const clean = {
      ...(usage || {}),
      ...(Number.isFinite(todayChat) ? { chatMessages: Math.round(todayChat) } : {}),
      source: (usage && usage.source) === SOURCE_IMAGE ? SOURCE_IMAGE : SOURCE_AUTO,
    };
    const me = (typeof identity === 'function' ? identity() : identity) || {};
    const self = {
      ...clean,
      ...voidFields,
      machineId: me.machineId || '', employeeId: me.employeeId || '', username: me.username || '',
      host: me.host || '', port: me.port || 0,
      hostname: me.hostname || os.hostname() || '',
      version: me.version || '',
    };
    // 本机自己也留一份：每台机器的「机器用量」至少能看到自己
    try {
      if (peers && typeof peers.upsert === 'function' && self.machineId) {
        const rec = peers.upsert(self);
        onLocal?.(rec);
      }
      if (peers && typeof peers.upsertChatDay === 'function' && self.machineId) {
        for (const [day, n] of Object.entries(chatDaily)) {
          if (/^\d{4}-\d{2}-\d{2}$/.test(day) && Number.isFinite(Number(n))) peers.upsertChatDay(self.machineId, day, Number(n));
        }
      }
    } catch (e) { logger?.warn?.('usage local upsert failed', (e && e.message) || e); }

    if (!cfg.masterUrl || !cfg.token) {
      status = { ...status, lastAt: now(), lastOk: false, lastError: 'not-configured' };
      return { ok: false, error: 'not-configured' };
    }
    const wire = {
      machineId: self.machineId, employeeId: self.employeeId, username: self.username,
      host: self.host, port: self.port, hostname: self.hostname, version: self.version, usage: clean,
      ...voidFields,
      ...(sessionRows ? { sessionRows } : {}),
      ...(voidSessionDays && voidSessionDays.length ? { voidSessionDays } : {}),
      ...(voidMonths && voidMonths.length ? { voidMonths } : {}),
      ...(Object.keys(chatDaily).length ? { chatDaily } : {}),
    };
    try {
      const res = await fetchFn(`${cfg.masterUrl}/api/usage/report`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', 'X-DF-Token': cfg.token },
        body: JSON.stringify(wire),
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok || data.ok === false) throw new Error(data.error || `HTTP ${res.status}`);
      status = { ...status, lastAt: now(), lastOk: true, lastError: '' };
      return { ok: true };
    } catch (e) {
      const msg = String((e && e.message) || e);
      status = { ...status, lastAt: now(), lastOk: false, lastError: msg };
      logger?.warn?.('usage report failed', msg);
      return { ok: false, error: msg };
    }
  }

  // 默认采集周期：claude 系本机日志同步解析；其余读 stats.txt（消费）+ 触发后台刷新（生产）
  async function collectFromFile(args) {
    if (isClaudeFamily(args.cmd) && !String(args.statsCmd || '').trim()) return collectAgentStats(args);
    const snap = readStats(args.statsFile);
    try { refresh({ cmd: args.cmd, statsCmd: args.statsCmd, days: args.days, startDir: args.startDir, statsFile: args.statsFile }); }
    catch (e) { logger?.warn?.('usage refresh failed', (e && e.message) || e); }
    if (!snap.exists) return { agent: args.cmd, days: args.days, error: 'no-data', raw: '', statsFileMtime: snap.mtimeMs };
    return { agent: args.cmd, days: args.days, ...(snap.parsed || {}), raw: snap.raw, statsFileMtime: snap.mtimeMs };
  }
  const runCollect = typeof collect === 'function' ? collect : collectFromFile;

  async function reportNow() {
    const cfg = config();
    const a = currentAgent();
    let usage;
    try { usage = await runCollect({ cmd: a.cmd, statsCmd: a.statsCmd, days: cfg.days, startDir: (typeof getStartDir === 'function' ? getStartDir() : null) || undefined, statsFile }); }
    catch (e) { usage = { agent: a.cmd, days: cfg.days, error: String((e && e.message) || e) }; }
    // 本机缓存一份带原文的采集结果，供「采集信息」弹窗即时展示
    try { onCollected?.(usage); } catch (e) { logger?.warn?.('usage onCollected failed', (e && e.message) || e); }
    if (usage && usage.error === 'no-data') return { ok: false, error: 'no-data' };
    // raw/cmdline 只留本机，不进 peers/上报体
    const { raw: _raw, cmdline: _cmdline, ...usageClean } = usage || {};
    return submit(usageClean);
  }

  // 图片识别采集：直接把识别出的用量上报（来源标记 image）
  async function reportImage(usage) {
    return submit({ ...(usage || {}), source: SOURCE_IMAGE });
  }

  function markSlot(key) {
    if (!key) return;
    try { saveReportConfig(file, { ...config(), lastSlot: key }); }
    catch (e) { logger?.warn?.('usage report slot mark failed', (e && e.message) || e); }
  }

  function schedule() {
    if (stopped) return;
    const nowTs = now();
    const slot = nextSlot(nowTs, config().lastSlot);
    const delay = Math.max(0, slot.at - nowTs);
    status.nextAt = nowTs + delay;
    timer = scheduleFn(async () => {
      if (stopped) return;
      const current = nextSlot(now(), config().lastSlot);
      await reportNow();
      markSlot(current.key || slot.key);
      schedule();
    }, delay);
    if (timer && timer.unref) timer.unref();
  }

  return {
    config,
    status: statusOf,
    setConfig(patch) { return saveReportConfig(file, { ...config(), ...patch }); },
    reportNow,
    reportImage,
    start() { stopped = false; schedule(); },
    stop() { stopped = true; if (timer) { clearTimeout(timer); timer = null; } },
  };
}
