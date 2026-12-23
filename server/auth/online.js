import { COLLAB_HEARTBEAT_TIMEOUT_MS } from '@devflow/shared/collab';

// 根据群成员身份（join 时已用 JWT 校验并写入 authEmployeeId/employeeId）与心跳时间，
// 汇总“授权用户 → 最近在线时间”。本机（Server 自己）始终视为在线。
export function collectMemberOnlineUsers({ engine, now = Date.now() } = {}) {
  const out = {};
  const put = (key, at) => {
    const k = String(key || '').trim();
    if (!k) return;
    const ts = Number(at) || 0;
    out[k] = Math.max(Number(out[k]) || 0, ts);
  };
  if (!engine) return out;
  const meId = String(engine.pub?.machineId || engine.identity?.machineId || '').trim();
  const selfEmp = String(engine.pub?.employeeId || engine.identity?.employeeId || '').trim();
  if (selfEmp) put(selfEmp, now);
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
      if (!isSelf && (!at || now - at > COLLAB_HEARTBEAT_TIMEOUT_MS)) continue;
      put(m.authEmployeeId || m.employeeId, at);
    }
  }
  return out;
}
