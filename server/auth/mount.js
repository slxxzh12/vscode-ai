import fs from 'node:fs';

const LOOPBACK = new Set(['127.0.0.1', '::1', '::ffff:127.0.0.1']);

function defaultIsLocal(req) {
  const ip = String((req.socket && req.socket.remoteAddress) || '').replace(/^::ffff:/, '');
  if (!ip) return true; // 非 socket 调用（单测）
  return LOOPBACK.has(ip) || ip.startsWith('127.');
}

function sendJson(res, status, obj) {
  res.writeHead(status, { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store' });
  res.end(JSON.stringify(obj));
}

function readBody(req, limit = 256 * 1024) {
  return new Promise((resolve, reject) => {
    let total = 0;
    const chunks = [];
    req.on('data', (c) => {
      total += c.length;
      if (total > limit) { reject(Object.assign(new Error('too large'), { code: 'bad-request' })); req.destroy(); return; }
      chunks.push(c);
    });
    req.on('end', () => resolve(Buffer.concat(chunks.map((c) => Buffer.from(c))).toString('utf8')));
    req.on('error', reject);
  });
}

function statusOf(code) {
  if (code === 'forbidden') return 403;
  if (code === 'not-found') return 404;
  if (code === 'duplicate-employee') return 409;
  return 400;
}

function mergeUserInfo(a, b) {
  const x = (a && typeof a === 'object') ? a : {};
  const y = (b && typeof b === 'object') ? b : {};
  const preferY = Number(y.lastSeenAt) > Number(x.lastSeenAt) || (!!y.online && !x.online);
  const pick = (field) => {
    const xv = x[field];
    const yv = y[field];
    return preferY ? (yv || xv || '') : (xv || yv || '');
  };
  return {
    online: x.online === true || y.online === true,
    lastSeenAt: Math.max(Number(x.lastSeenAt) || 0, Number(y.lastSeenAt) || 0),
    host: pick('host'),
    port: Number(pick('port')) || 0,
    hostname: pick('hostname'),
    version: pick('version'),
  };
}

export function createAuthMount({ auth, isLocal = defaultIsLocal, logger = console, onlineUsers = null, userInfo = null } = {}) {
  if (!auth) throw new Error('auth required');

  return async function mount(req, res, url) {
    if (!isLocal(req)) return sendJson(res, 403, { error: 'forbidden' });
    const pathname = url.pathname || '';
    const seg = pathname.replace(/^\/api\/auth\/?/, '').split('/').filter(Boolean).map((s) => {
      try { return decodeURIComponent(s); } catch { return s; }
    });
    const method = req.method || 'GET';
    let body = {};
    try {
      if (method === 'POST' || method === 'PATCH' || method === 'PUT') {
        const raw = await readBody(req);
        body = raw ? JSON.parse(raw) : {};
        if (!body || typeof body !== 'object' || Array.isArray(body)) body = {};
      }
    } catch {
      return sendJson(res, 400, { error: 'bad-request' });
    }

    try {
      if (seg[0] === 'users' && !seg[1]) {
        if (method === 'GET') {
          const users = auth.listUsers(url.searchParams.get('q') || '');
          let onlineMap = {};
          try {
            if (typeof onlineUsers === 'function') onlineMap = onlineUsers() || {};
          } catch { onlineMap = {}; }
          let infoMap = {};
          try {
            if (typeof userInfo === 'function') infoMap = userInfo() || {};
          } catch { infoMap = {}; }
          const withOnline = users.map((u) => {
            const info = mergeUserInfo(infoMap[u.id], infoMap[u.employeeId]);
            const seenMap = Math.max(Number(onlineMap[u.id]) || 0, Number(onlineMap[u.employeeId]) || 0);
            const seen = Math.max(seenMap, Number(info.lastSeenAt) || 0);
            const online = info.online === true || seenMap > 0;
            return {
              ...u,
              online,
              lastSeenAt: seen,
              host: info.host || '',
              port: Number(info.port) || 0,
              hostname: info.hostname || '',
              version: info.version || '',
            };
          });
          const m = auth.meta();
          return sendJson(res, 200, { users: withOnline, migrated: !!m.legacyMigrated });
        }
        if (method === 'POST') {
          const user = auth.createUser(body);
          const token = auth.issueToken(user.employeeId);
          const next = auth.getUser(user.id) || user;
          return sendJson(res, 200, { ok: true, user: next, token });
        }
        return sendJson(res, 405, { error: 'method-not-allowed' });
      }

      if (seg[0] === 'users' && seg[1] && !seg[2]) {
        const id = seg[1];
        if (method === 'PATCH') {
          const user = auth.updateUser(id, body);
          return sendJson(res, 200, { ok: true, user });
        }
        if (method === 'DELETE') {
          const removed = auth.removeUser(id);
          if (!removed) return sendJson(res, 404, { error: 'not-found' });
          return sendJson(res, 200, { ok: true });
        }
        return sendJson(res, 405, { error: 'method-not-allowed' });
      }

      if (seg[0] === 'users' && seg[1] && seg[2] === 'revoke' && !seg[3]) {
        if (method !== 'POST') return sendJson(res, 405, { error: 'method-not-allowed' });
        const user = auth.revokeUser(seg[1], body.revoked !== false);
        return sendJson(res, 200, { ok: true, user });
      }

      if (seg[0] === 'users' && seg[1] && seg[2] === 'token' && !seg[3]) {
        const id = seg[1];
        const user = auth.getUser(id);
        if (!user) return sendJson(res, 404, { error: 'not-found' });
        if (method === 'POST') {
          const token = auth.reissueToken(id, {
            expiresAt: body.expiresAt,
            revokeOld: body.revokeOld !== false,
          });
          return sendJson(res, 200, { ok: true, token });
        }
        if (method === 'GET') {
          const tokens = auth.listTokensForUser(user.employeeId);
          return sendJson(res, 200, { ok: true, tokens });
        }
        return sendJson(res, 405, { error: 'method-not-allowed' });
      }

      if (seg[0] === 'groups' && !seg[1]) {
        if (method === 'GET') {
          return sendJson(res, 200, { groups: auth.listGroups(), defaultGroup: auth.defaultGroup });
        }
        if (method === 'POST') {
          const group = auth.addGroup(body.name);
          return sendJson(res, 200, { ok: true, group, groups: auth.listGroups(), defaultGroup: auth.defaultGroup });
        }
        return sendJson(res, 405, { error: 'method-not-allowed' });
      }

      if (seg[0] === 'rotate-secret' && !seg[1]) {
        if (method !== 'POST') return sendJson(res, 405, { error: 'method-not-allowed' });
        const reissue = body.reissue !== false;
        const reissued = auth.rotateSecret({ reissue });
        return sendJson(res, 200, { ok: true, rotated: true, reissued });
      }

      if (seg[0] === 'secret' && !seg[1]) {
        if (method !== 'POST') return sendJson(res, 405, { error: 'method-not-allowed' });
        const reissue = body.reissue !== false;
        const r = auth.setSecret(body.secret ?? '', { reissue });
        return sendJson(res, 200, { ok: true, rotated: true, generated: r.generated, reissued: r.reissued });
      }

      return sendJson(res, 404, { error: 'not-found' });
    } catch (e) {
      const code = (e && e.code) || 'bad-request';
      if (!['bad-request', 'not-found', 'duplicate-employee', 'forbidden'].includes(code)) {
        logger?.warn?.('auth mount error', (e && e.message) || e);
        return sendJson(res, 500, { error: 'internal' });
      }
      return sendJson(res, statusOf(code), { error: code });
    }
  };
}

// 用于测试/工具：读取文件是否存在
export function authFilesExist(auth) {
  try {
    return Object.values(auth.files || {}).every((f) => fs.existsSync(f));
  } catch { return false; }
}
