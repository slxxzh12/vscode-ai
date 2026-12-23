// 统计展示用的授权用户清单与名称解析：授权用户统一以工号（employeeId）展示。
export function collectStatsAuthUsers(auth, onlineUsers = null) {
  try {
    const list = auth && typeof auth.listUsers === 'function' ? auth.listUsers() : [];
    if (!Array.isArray(list)) return [];
    const onlineMap = typeof onlineUsers === 'function' ? (onlineUsers() || {}) : (onlineUsers || {});
    return list
      .filter((u) => u && u.enabled !== false && !u.revoked)
      .map((u) => {
        const seen = Math.max(Number(onlineMap[u.id]) || 0, Number(onlineMap[u.employeeId]) || 0);
        return {
          id: String(u.id || ''),
          employeeId: String(u.employeeId || ''),
          username: String(u.username || ''),
          name: String(u.name || ''),
          groups: Array.isArray(u.groups) ? [...u.groups] : [],
          online: seen > 0,
          lastSeenAt: seen,
        };
      });
  } catch {
    return [];
  }
}

const norm = (s) => String(s || '').trim().toLowerCase();

export function findStatsAuthUser(authUsers, { userId = '', userName = '' } = {}) {
  const list = Array.isArray(authUsers) ? authUsers : [];
  const id = String(userId || '').trim();
  const name = String(userName || '').trim();
  if (id) {
    const byId = list.find((u) => u.id && u.id === id)
      || list.find((u) => u.employeeId && norm(u.employeeId) === norm(id));
    if (byId) return byId;
  }
  const key = norm(name);
  if (key) {
    return list.find((u) => (u.username && norm(u.username) === key)
      || (u.name && norm(u.name) === key)
      || (u.employeeId && norm(u.employeeId) === key)) || null;
  }
  return null;
}

export function statsDisplayName(authUsers, userId, userName) {
  const raw = String(userName || '').trim();
  const u = findStatsAuthUser(authUsers, { userId, userName: raw });
  if (u && u.employeeId) return u.employeeId;
  return raw;
}

// 把统计行里的用户名统一映射为授权用户工号，保持未授权/未匹配的原名不变。
export function remapStatsNames(stats, authUsers) {
  if (!stats || typeof stats !== 'object') return stats;
  const fix = (row) => (row && typeof row === 'object'
    ? { ...row, userName: statsDisplayName(authUsers, row.userId, row.userName) }
    : row);
  return {
    ...stats,
    users: Array.isArray(stats.users) ? stats.users.map(fix) : stats.users,
    months: Array.isArray(stats.months) ? stats.months.map(fix) : stats.months,
    days: Array.isArray(stats.days) ? stats.days.map(fix) : stats.days,
    voidSessionDays: Array.isArray(stats.voidSessionDays) ? stats.voidSessionDays.map(fix) : stats.voidSessionDays,
    sessions: Array.isArray(stats.sessions) ? stats.sessions.map(fix) : stats.sessions,
  };
}
