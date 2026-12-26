import { COLLAB_HEARTBEAT_TIMEOUT_MS } from '@devflow/shared/collab';

function isLoopbackHost(host) {
  const s = String(host || '').trim().replace(/^\[|\]$/g, '');
  return !s || s === '::1' || s === '::' || s === '0.0.0.0' || s === 'localhost' || /^127\./.test(s);
}
function hostFromMachineId(id) {
  const raw = String(id || '').trim();
  const bracket = raw.match(/^\[([^\]]+)\]:\d+$/);
  if (bracket && !isLoopbackHost(bracket[1])) return bracket[1];
  const plain = raw.match(/^([^:]+):\d+$/);
  if (plain && /^\d{1,3}(?:\.\d{1,3}){3}$/.test(plain[1]) && !isLoopbackHost(plain[1])) return plain[1];
  return '';
}
// 上报的主机地址可能是 127.0.0.1/loopback（本机绑定地址被误当对外地址），优先回退到 machineId 里的非回环 IP。
export function nonLoopbackHost(host, ...machineIds) {
  const h = String(host || '').trim();
  if (!isLoopbackHost(h)) return h;
  for (const id of machineIds) {
    const fallback = hostFromMachineId(id);
    if (fallback) return fallback;
  }
  return '';
}

// 根据群成员身份（join 时已用 JWT 校验并写入 authEmployeeId/employeeId）、成员资料与心跳时间，
// 汇总“授权用户 → 在线状态 / 最近在线时间 / IP+端口 / 黑洞版本”。本机（Server 自己）始终视为在线。
export function collectMemberUserInfo({ engine, now = Date.now() } = {}) {
  const out = {};
  const put = (key, info = {}) => {
    const k = String(key || '').trim();
    if (!k) return;
    const incoming = {
      online: !!info.online,
      lastSeenAt: Number(info.lastSeenAt) || 0,
      host: String(info.host || '').trim(),
      port: Number(info.port) || 0,
      hostname: String(info.hostname || '').trim(),
      version: String(info.version || '').trim(),
    };
    const prev = out[k];
    if (!prev) { out[k] = incoming; return; }
    const preferNew = (incoming.online !== prev.online)
      ? incoming.online
      : incoming.lastSeenAt >= prev.lastSeenAt;
    const pick = (field) => (preferNew ? (incoming[field] || prev[field]) : (prev[field] || incoming[field]));
    out[k] = {
      online: prev.online || incoming.online,
      lastSeenAt: Math.max(prev.lastSeenAt, incoming.lastSeenAt),
      host: pick('host'),
      port: pick('port'),
      hostname: pick('hostname'),
      version: pick('version'),
    };
  };
  if (!engine) return out;
  const pub = engine.pub || engine.identity || {};
  const meId = String(pub.machineId || '').trim();
  const selfEmp = String(pub.employeeId || '').trim();
  const selfInfo = {
    online: true, lastSeenAt: now,
    host: nonLoopbackHost(pub.host, meId), port: pub.port, hostname: pub.hostname, version: pub.version,
  };
  if (selfEmp) put(selfEmp, selfInfo);
  let heartbeats = {};
  try { heartbeats = engine.store?.listMemberHeartbeats?.() || {}; } catch { heartbeats = {}; }
  let groups = [];
  try { groups = engine.store?.listGroups?.() || []; } catch { groups = []; }
  for (const g of Array.isArray(groups) ? groups : []) {
    const members = (g && Array.isArray(g.members)) ? g.members : [];
    for (const m of members) {
      if (!m || !m.machineId) continue;
      const mid = String(m.machineId);
      const isSelf = !!meId && mid === meId;
      const at = isSelf ? now : Number(heartbeats[mid]) || 0;
      const online = isSelf || (!!at && now - at <= COLLAB_HEARTBEAT_TIMEOUT_MS);
      put(m.authEmployeeId || m.employeeId, {
        online, lastSeenAt: at,
        host: nonLoopbackHost(m.host, m.machineId), port: m.port, hostname: m.hostname, version: m.version,
      });
    }
  }
  return out;
}

// 汇总“授权用户 → 最近在线时间”（仅在线用户），保留原返回结构兼容统计等调用方。
export function collectMemberOnlineUsers({ engine, now = Date.now() } = {}) {
  const info = collectMemberUserInfo({ engine, now });
  const out = {};
  for (const [key, it] of Object.entries(info)) {
    if (it && it.online) out[key] = Number(it.lastSeenAt) || 0;
  }
  return out;
}
