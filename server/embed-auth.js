export function tokenFromReq(req) {
  const h = (req && req.headers) || {};
  const x = String(h['x-df-token'] || '').trim();
  if (x) return x;
  const a = String(h.authorization || h.Authorization || '').trim();
  if (/^bearer\s+/i.test(a)) return a.replace(/^bearer\s+/i, '').trim();
  try {
    const u = new URL((req && req.url) || '/', 'http://localhost');
    return String(u.searchParams.get('token') || '').trim();
  } catch { return ''; }
}

export function isEmbedMemberUser({ user, groups, selfId } = {}) {
  if (!user) return false;
  const emp = String(user.employeeId || '').trim();
  const un = String(user.username || '').trim();
  const name = String(user.name || '').trim();
  if (!emp && !un && !name) return false;
  for (const g of Array.isArray(groups) ? groups : []) {
    if (!g || !g.hubId || g.hubId !== selfId) continue;
    for (const m of Array.isArray(g.members) ? g.members : []) {
      if (!m) continue;
      const cands = [m.authEmployeeId, m.employeeId, m.authUsername, m.username, m.authName, m.name]
        .map((v) => String(v || '').trim()).filter(Boolean);
      if (!cands.length) continue;
      if (emp && cands.includes(emp)) return true;
      if (un && cands.includes(un)) return true;
      if (name && cands.includes(name)) return true;
    }
  }
  return false;
}

export function isEmbedShellPath(pathname) {
  const p = String(pathname || '');
  if (p === '/embed') return true;
  if (p.startsWith('/assets/')) return true;
  if (/^\/(favicon[^/]*|apple-touch-icon\.png|icon-\d+\.png|wechat\.png|robots\.txt|manifest\.webmanifest)$/.test(p)) return true;
  return false;
}

export function createEmbedAuth({ auth, getGroups = () => [], getSelfId = () => '', isServerModeOn = () => false } = {}) {
  return function resolve(req) {
    try {
      if (!isServerModeOn()) return null;
      const token = tokenFromReq(req);
      if (!token || !auth || typeof auth.verify !== 'function') return null;
      const user = auth.verify(token, { touch: false });
      if (!user) return null;
      if (!isEmbedMemberUser({ user, groups: getGroups(), selfId: getSelfId() })) return null;
      return { user, token };
    } catch { return null; }
  };
}
