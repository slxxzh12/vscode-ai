import { parseInviteLink } from './usage-report.js';

const MAX_BODY = 8 * 1024 * 1024;   // 上报体会带会话清单（最多 5000 条）+ 用量数字，放宽到 8MB
const MAX_IMAGE_BODY = 10 * 1024 * 1024;   // 统计截图（多模态识别）上限
const MAX_SESSION_ROWS = 5000;   // 与会话账本 MAX_SESSIONS 对齐，避免 slave 会话被截断
const MAX_VOID_SESSION_ROWS = 500;
const MAX_VOID_MONTH_ROWS = 5000;   // 月×用户汇总行数上限

// 上报随附的会话清单：只留展示所需字段并限条数，防过大/脏数据。
function sanitizeSessionRows(v) {
  if (!Array.isArray(v)) return [];
  const out = [];
  for (const r of v) {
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
    if (out.length >= MAX_SESSION_ROWS) break;
  }
  return out;
}

// 上报随附的「每日×会话」输入明细：字段规整 + 条数上限。
function sanitizeVoidSessionDays(v) {
  if (!Array.isArray(v)) return [];
  const out = [];
  for (const r of v) {
    if (!r || typeof r !== 'object') continue;
    const day = String((r && r.day) || '').trim();
    if (!/^\d{4}-\d{2}-\d{2}$/.test(day)) continue;
    out.push({
      day,
      sessionId: String((r && r.sessionId) || ''),
      tabName: String((r && r.tabName) || ''),
      projectId: String((r && r.projectId) || ''),
      userId: String((r && r.userId) || ''),
      userName: String((r && r.userName) || ''),
      messages: Number(r && r.messages) || 0,
      chars: Number(r && r.chars) || 0,
    });
    if (out.length >= MAX_VOID_SESSION_ROWS) break;
  }
  return out;
}

// 上报随附的「月×用户」输入汇总：字段规整 + 条数上限。
function sanitizeVoidMonths(v) {
  if (!Array.isArray(v)) return [];
  const out = [];
  for (const r of v) {
    if (!r || typeof r !== 'object') continue;
    const month = String((r && r.month) || '').trim();
    if (!/^\d{4}-\d{2}$/.test(month)) continue;
    out.push({
      month,
      userId: String((r && r.userId) || ''),
      userName: String((r && r.userName) || ''),
      messages: Number(r && r.messages) || 0,
      chars: Number(r && r.chars) || 0,
    });
    if (out.length >= MAX_VOID_MONTH_ROWS) break;
  }
  return out;
}

function readBody(req, max = MAX_BODY) {
  return new Promise((resolve, reject) => {
    const chunks = [];
    let total = 0;
    req.on('data', (c) => {
      total += c.length;
      if (total > max) { reject(new Error('body too large')); req.destroy(); return; }
      chunks.push(c);
    });
    req.on('end', () => resolve(Buffer.concat(chunks).toString('utf8')));
    req.on('error', reject);
  });
}

function readRaw(req) {
  return new Promise((resolve, reject) => {
    const chunks = [];
    let total = 0;
    req.on('data', (c) => {
      total += c.length;
      if (total > MAX_IMAGE_BODY) { reject(new Error('image too large')); req.destroy(); return; }
      chunks.push(c);
    });
    req.on('end', () => resolve(Buffer.concat(chunks)));
    req.on('error', reject);
  });
}

function sendJson(res, status, obj) {
  res.writeHead(status, { 'Content-Type': 'application/json; charset=utf-8' });
  res.end(JSON.stringify(obj));
}

// 子主机/远端探针令牌：兼容 X-DF-Token 与标准 Authorization: Bearer（值均为统一授权 JWT）
function tokenOf(req) {
  const x = String((req.headers && req.headers['x-df-token']) || '').trim();
  if (x) return x;
  const h = String((req.headers && req.headers.authorization) || '');
  const m = h.match(/^Bearer\s+(.+)$/i);
  return m ? m[1].trim() : '';
}

function normalizeIp(raw) {
  return String(raw || '').trim().replace(/^::ffff:/, '').trim();
}
function isLoopbackIp(ip) {
  const s = normalizeIp(ip);
  return !s || s === '::1' || s === '0.0.0.0' || s === '::' || s === 'localhost' || /^127\./.test(s);
}
function hostFromMachineId(id) {
  const raw = String(id || '').trim();
  const bracket = raw.match(/^\[([^\]]+)\]:\d+$/);
  if (bracket && !isLoopbackIp(bracket[1])) return bracket[1];
  const plain = raw.match(/^([^:]+):\d+$/);
  if (plain && /^\d{1,3}(?:\.\d{1,3}){3}$/.test(plain[1]) && !isLoopbackIp(plain[1])) return plain[1];
  return '';
}
function remoteIpOf(req, reportedHost = '', machineId = '') {
  const xff = normalizeIp(String((req.headers && req.headers['x-forwarded-for']) || '').split(',')[0].trim());
  const sock = normalizeIp(String((req.socket && req.socket.remoteAddress) || ''));
  const host = normalizeIp(reportedHost);
  if (xff && !isLoopbackIp(xff)) return xff;
  if (sock && !isLoopbackIp(sock)) return sock;
  if (host && !isLoopbackIp(host) && !/^[a-z][a-z0-9+.-]*:\/\//i.test(host)) return host;
  const fromId = hostFromMachineId(machineId);
  if (fromId) return fromId;
  return '';
}

function verifyToken(checkToken, req) {
  if (typeof checkToken !== 'function') return null;
  try { return checkToken(tokenOf(req)); } catch { return null; }
}

function jwtEmployeeIdOf(verified) {
  return (verified && typeof verified === 'object' && verified.employeeId) ? String(verified.employeeId) : '';
}

// /api/usage/* 的 HTTP 面：远端收上报（令牌），本机界面看汇总/配上报器
export function createUsageMount({ peers, reporter, checkToken, onReport, pullFromHub = null, probe = null, loadProbe = null, saveProbe = null, onImage = null, onMultimodal = null, setCwd = null, isHub = null, selfId = null, logger = console }) {
  const freshCache = new Map();   // masterId -> 最近一次成功拉到的 members
  async function route(req, res, url) {
    const m = req.method;
    const seg = url.pathname.replace(/^\/api\/usage\/?/, '').split('/').filter(Boolean);

    if (seg[0] === 'report' && seg.length === 1 && m === 'POST') {
      const verified = verifyToken(checkToken, req);
      if (!verified) return sendJson(res, 403, { error: 'bad-token' });
      let body = {};
      try { body = JSON.parse((await readBody(req)) || '{}'); } catch { body = {}; }
      if (!body || typeof body.machineId !== 'string' || !body.machineId || !body.usage || typeof body.usage !== 'object' || Array.isArray(body.usage)) {
        return sendJson(res, 400, { error: 'bad-body' });
      }
      const jwtEmployeeId = jwtEmployeeIdOf(verified);
      const remoteIp = remoteIpOf(req, typeof body.host === 'string' ? body.host : '', typeof body.machineId === 'string' ? body.machineId : '');
      const rec = peers.upsert({
        ...body.usage,
        machineId: body.machineId,
        employeeId: jwtEmployeeId || (typeof body.employeeId === 'string' ? body.employeeId : ''),
        username: typeof body.username === 'string' ? body.username : '',
        host: typeof body.host === 'string' ? body.host : '',
        port: Number(body.port) || 0,
        hostname: typeof body.hostname === 'string' ? body.hostname.trim().slice(0, 255) : '',
        version: typeof body.version === 'string' ? body.version.trim().slice(0, 64) : '',
        ...(remoteIp ? { remoteIp } : {}),
        ...(Number.isFinite(Number(body.voidMessages)) ? { voidMessages: Math.max(0, Math.round(Number(body.voidMessages))) } : {}),
        ...(Number.isFinite(Number(body.voidChars)) ? { voidChars: Math.max(0, Math.round(Number(body.voidChars))) } : {}),
        ...(Array.isArray(body.sessionRows) ? { sessionRows: sanitizeSessionRows(body.sessionRows) } : {}),
        ...(Array.isArray(body.voidSessionDays) ? { voidSessionDays: sanitizeVoidSessionDays(body.voidSessionDays) } : {}),
        ...(Array.isArray(body.voidMonths) ? { voidMonths: sanitizeVoidMonths(body.voidMonths) } : {}),
      });
      if (body.chatDaily && typeof body.chatDaily === 'object' && !Array.isArray(body.chatDaily)) {
        for (const [day, n] of Object.entries(body.chatDaily)) {
          if (/^\d{4}-\d{2}-\d{2}$/.test(day) && Number.isFinite(Number(n))) {
            peers.upsertChatDay?.(body.machineId, day, Number(n));
          }
        }
      }
      try { onReport?.(rec); } catch (e) { logger?.warn?.('usage onReport failed', (e && e.message) || e); }
      return sendJson(res, 200, { ok: true });
    }

    if (seg[0] === 'peers' && seg.length === 1 && m === 'GET') {
      const fresh = ['1', 'true', 'yes'].includes(String(url.searchParams.get('fresh') || '').toLowerCase());
      const days = Number(url.searchParams.get('days')) || 0;
      if (!fresh) return sendJson(res, 200, peers.snapshot());
      const masterId = url.searchParams.get('masterId') || undefined;
      const key = masterId || '*';
      if (typeof pullFromHub === 'function') {
        try {
          const r = await pullFromHub(masterId, { days });
          if (r && r.code === 'ok') {
            const payload = {
              members: r.members || {},
              online: (r.online && typeof r.online === 'object') ? r.online : {},
              server: r.server && typeof r.server === 'object' ? r.server : null,
              daily: r.daily && typeof r.daily === 'object' ? r.daily : {},
              ...(Array.isArray(r.authUsers) ? { authUsers: r.authUsers } : {}),
            };
            freshCache.set(key, payload);
            return sendJson(res, 200, {
              updatedAt: r.updatedAt || Date.now(), peers: payload.members, online: payload.online,
              server: payload.server, daily: payload.daily,
              ...(Array.isArray(payload.authUsers) ? { authUsers: payload.authUsers } : {}),
            });
          }
        } catch (e) { logger?.warn?.('usage fresh pull failed', (e && e.message) || e); }
      }
      const cached = freshCache.get(key);
      if (cached) return sendJson(res, 200, {
        updatedAt: Date.now(), peers: cached.members || {}, online: cached.online || {},
        server: cached.server || null, daily: cached.daily || {}, stale: true,
        ...(Array.isArray(cached.authUsers) ? { authUsers: cached.authUsers } : {}),
      });
      return sendJson(res, 200, { ...peers.snapshot(), stale: true });
    }

    // 每日留存（每台每天一条）供趋势曲线；始终按 machineId 嵌套；?days= 可扩大读取窗口
    if (seg[0] === 'daily' && seg.length === 1 && m === 'GET') {
      const id = url.searchParams.get('machineId') || '';
      const dayArg = Number(url.searchParams.get('days')) || 0;
      const win = dayArg > 0 ? dayArg : undefined;
      if (!id) return sendJson(res, 200, { daily: peers.listDaily(undefined, win) });
      const days = peers.listDaily(id, win);
      return sendJson(res, 200, { daily: Object.keys(days).length ? { [id]: days } : {} });
    }

    // 本机用量探针缓存：上次采集/探针的命令行原文（仅本机有原文，故只对自己那台有意义）
    if (seg[0] === 'probe' && seg.length === 1 && m === 'GET') {
      const cached = typeof loadProbe === 'function' ? loadProbe() : null;
      return sendJson(res, 200, cached ? { ...cached, cached: true } : { none: true });
    }
    // 现场跑一次统计命令，回原文 + 解析结果，并写入缓存
    if (seg[0] === 'probe' && seg.length === 1 && m === 'POST') {
      if (typeof probe !== 'function') return sendJson(res, 500, { error: 'probe-unavailable' });
      try {
        const r = await probe();
        try { saveProbe?.(r); } catch (e) { logger?.warn?.('usage probe cache save failed', (e && e.message) || e); }
        return sendJson(res, 200, r);
      } catch (e) {
        logger?.warn?.('usage probe failed', (e && e.message) || e);
        return sendJson(res, 500, { error: String((e && e.message) || e) });
      }
    }

    if (seg[0] === 'reporter' && seg.length === 1 && m === 'GET') {
      return sendJson(res, 200, { config: reporter.config(), status: reporter.status() });
    }
    if (seg[0] === 'reporter' && seg.length === 1 && m === 'POST') {
      let body = {};
      try { body = JSON.parse((await readBody(req)) || '{}'); } catch { body = {}; }
      if (typeof body.link === 'string' && body.link.trim()) {
        const parsed = parseInviteLink(body.link);
        if (parsed.error) return sendJson(res, 400, { error: parsed.error });
        reporter.setConfig({ masterUrl: parsed.masterUrl, token: parsed.token, days: body.days, masterPublicKey: parsed.masterPublicKey });
      } else {
        reporter.setConfig({ masterUrl: body.masterUrl, token: body.token, days: body.days });
      }
      return sendJson(res, 200, { config: reporter.config(), status: reporter.status() });
    }
    if (seg[0] === 'reporter' && seg[1] === 'now' && seg.length === 2 && m === 'POST') {
      await reporter.reportNow();
      return sendJson(res, 200, { status: reporter.status() });
    }

    // 记录用户当前选中目录（根）：stats 采集从该目录向上找 .git 执行，找不到回退用户主目录
    if (seg[0] === 'cwd' && seg.length === 1 && m === 'POST') {
      let body = {};
      try { body = JSON.parse((await readBody(req)) || '{}'); } catch { body = {}; }
      const root = typeof body.root === 'string' ? body.root.trim() : '';
      try { setCwd?.(root); } catch (e) { logger?.warn?.('usage setCwd failed', (e && e.message) || e); }
      return sendJson(res, 200, { ok: true, root });
    }

    // 统计截图多模态识别：识别结果写回用量库（source=image）并上报 master
    if (seg[0] === 'image' && seg.length === 1 && m === 'POST') {
      if (typeof onImage !== 'function') return sendJson(res, 500, { error: 'unavailable' });
      let data;
      try { data = await readRaw(req); } catch { return sendJson(res, 413, { error: 'image too large' }); }
      const mime = String(url.searchParams.get('mime') || '');
      try {
        const r = await onImage({ data, mime });
        return sendJson(res, 200, r);
      } catch (e) {
        const code = (e && e.code) || 'internal';
        const status = ['no-provider', 'no-key', 'bad-model', 'empty-image', 'image-too-large', 'bad-json', 'empty-result'].includes(code)
          ? 400 : code === 'timeout' ? 504 : code === 'upstream' ? 502 : 500;
        return sendJson(res, status, { error: code, message: (e && e.message) || '' });
      }
    }

    // 群主清理：删除指定机器的用量快照与历史（仅当前群 hub 可调用，且不能删自己）
    if (seg[0] === 'peers' && seg[1] === 'remove' && seg.length === 2 && m === 'POST') {
      let body = {};
      try { body = JSON.parse((await readBody(req)) || '{}'); } catch { body = {}; }
      const groupId = String(body.groupId || '');
      if (typeof isHub !== 'function' || !isHub(groupId)) return sendJson(res, 403, { error: 'not-master' });
      const me = typeof selfId === 'function' ? String(selfId() || '') : '';
      const ids = (Array.isArray(body.machineIds) ? body.machineIds : [])
        .map((x) => String(x || '')).filter((id) => id && id !== me);
      if (!ids.length) return sendJson(res, 400, { error: 'no-target' });
      peers.remove(ids);
      return sendJson(res, 200, { removed: ids });
    }

    // 群主通用多模态接口：成员带令牌调用，转发给群主配置的多模态模型
    if (seg[0] === 'multimodal' && seg.length === 1 && m === 'POST') {
      if (!verifyToken(checkToken, req)) return sendJson(res, 403, { error: 'bad-token' });
      if (typeof onMultimodal !== 'function') return sendJson(res, 500, { error: 'unavailable' });
      let body = {};
      try { body = JSON.parse((await readBody(req, MAX_IMAGE_BODY)) || '{}'); } catch { body = {}; }
      if (!Array.isArray(body.messages) || !body.messages.length) return sendJson(res, 400, { error: 'bad-body' });
      const model = typeof body.model === 'string' && body.model.trim() ? body.model.trim() : 'image';
      try {
        return sendJson(res, 200, await onMultimodal({ messages: body.messages, model }));
      } catch (e) {
        const code = (e && e.code) || 'internal';
        const status = ['no-provider', 'no-key', 'bad-model', 'bad-messages', 'empty-result'].includes(code)
          ? 400 : code === 'timeout' ? 504 : code === 'upstream' ? 502 : 500;
        return sendJson(res, status, { error: code, message: (e && e.message) || '' });
      }
    }

    return sendJson(res, 404, { error: 'not found' });
  }

  return (req, res, url) => {
    const u = url || new URL(req.url, 'http://localhost');
    if (!u.pathname.startsWith('/api/usage/')) return sendJson(res, 404, { error: 'not found' });
    route(req, res, u).catch((e) => {
      logger?.error?.('usage mount error', e);
      sendJson(res, 500, { error: 'internal' });
    });
  };
}
