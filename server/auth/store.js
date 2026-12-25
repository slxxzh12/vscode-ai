import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { signJwt, verifyJwt } from '../llm-jwt.js';
import { tLang } from '../i18n.js';

const DAY_MS = 86400000;
const DEFAULT_DAYS = 365;
const SECRET_BYTES = 24; // 48 hex chars（>= 24 位）
export const SECRET_MIN_LENGTH = 24;
const MAX_GROUPS = 200;
const DEFAULT_GROUP = tLang('zh-CN', 'auth.groups.default');

function err(code, message) { const e = new Error(message || code); e.code = code; return e; }

function generateSecret() {
  return crypto.randomBytes(SECRET_BYTES).toString('hex');
}

function normalizeManualSecret(value) {
  const s = String(value ?? '').trim();
  if (!s) return '';
  if (s.length < SECRET_MIN_LENGTH) throw err('bad-request', 'secret too short');
  if (s.length > 512 || /[\u0000-\u001f\u007f]/.test(s)) throw err('bad-request', 'invalid secret');
  return s;
}

function writeJsonAtomic(file, obj) {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  const tmp = `${file}.${process.pid}.${crypto.randomBytes(4).toString('hex')}.tmp`;
  fs.writeFileSync(tmp, JSON.stringify(obj, null, 2), 'utf8');
  try {
    fs.renameSync(tmp, file);
  } catch (e) {
    try { fs.rmSync(tmp, { force: true }); } catch { /* ignore */ }
    throw e;
  }
}

function readJson(file) {
  try { return JSON.parse(fs.readFileSync(file, 'utf8')); } catch { return null; }
}

function stamp(ms) {
  const d = new Date(ms);
  const p = (n) => String(n).padStart(2, '0');
  return `${d.getFullYear()}${p(d.getMonth() + 1)}${p(d.getDate())}${p(d.getHours())}${p(d.getMinutes())}${p(d.getSeconds())}`;
}

function backupFile(file, now) {
  if (!file || !fs.existsSync(file)) return null;
  const base = `${file}.bak-${stamp(now)}`;
  let target = base;
  let i = 1;
  while (fs.existsSync(target)) target = `${base}-${i++}`;
  try { fs.copyFileSync(file, target); return target; } catch { return null; }
}

// 统一身份键 employeeId：去空白、长度上限、字符白名单（字母/数字/中文/._@-），防控制字符。
export function normalizeEmployeeId(value) {
  const s = String(value ?? '').trim();
  if (!s || s.length > 64 || !/^[\p{L}\p{N}._@-]+$/u.test(s)) throw err('bad-request', 'invalid employeeId');
  return s;
}

function normalizeUsername(value) {
  const s = String(value || '').trim();
  if (!s || s.length > 64 || /[\u0000-\u001f]/.test(s)) throw err('bad-username', 'invalid username');
  return s;
}

function normalizeOptionalUsername(value) {
  if (value === undefined) return undefined;
  if (value === null) return null;
  const s = String(value).trim();
  if (!s) return null;
  try { return normalizeUsername(s); } catch { throw err('bad-request', 'invalid username'); }
}

function normalizeGroups(value) {
  const list = Array.isArray(value)
    ? value
    : (typeof value === 'string' ? value.split(/[,，、\n]+/) : []);
  const out = [];
  const seen = new Set();
  for (const raw of list) {
    const s = String(raw ?? '').trim();
    if (!s || s.length > 32 || /[\u0000-\u001f]/.test(s)) continue;
    const key = s.toLowerCase();
    if (seen.has(key)) continue;
    seen.add(key);
    out.push(s);
    if (out.length >= 32) break;
  }
  return out;
}

function normalizeGroupName(value) {
  const s = String(value ?? '').trim();
  if (!s || s.length > 32 || /[\u0000-\u001f]/.test(s)) throw err('bad-request', 'invalid group');
  return s;
}

function sameGroup(a, b) {
  return String(a || '').toLowerCase() === String(b || '').toLowerCase();
}

function isDefaultGroupName(name) {
  return sameGroup(name, DEFAULT_GROUP);
}

function withDefaultGroup(list) {
  const out = normalizeGroups(list).filter((g) => !isDefaultGroupName(g));
  return [DEFAULT_GROUP, ...out];
}

function normalizeOptionalName(value) {
  if (value === undefined) return undefined;
  if (value === null) return null;
  const s = String(value).trim();
  if (!s) return null;
  if (s.length > 128 || /[\u0000-\u001f]/.test(s)) throw err('bad-request', 'invalid name');
  return s;
}

function parseExpiresAt(value, { defaultMs } = {}) {
  if (value === undefined || value === null || value === '') {
    if (defaultMs === undefined) return undefined;
    return Math.floor(defaultMs / 1000);
  }
  const n = typeof value === 'string' && !/^-?\d+(\.\d+)?$/.test(value.trim()) ? Date.parse(value) : Number(value);
  if (!Number.isFinite(n)) throw err('bad-request', 'invalid expiresAt');
  if (n <= 0) return 0;
  return Math.floor(n / 1000);
}

function normalizeUser(raw) {
  if (!raw || typeof raw !== 'object') return null;
  const id = String(raw.id || '').trim();
  const employeeId = String(raw.employeeId || '').trim();
  if (!id || !employeeId) return null;
  return {
    id,
    employeeId,
    username: raw.username ? String(raw.username) : null,
    name: raw.name ? String(raw.name) : null,
    enabled: raw.enabled !== false,
    exp: Number(raw.exp) || 0,
    revoked: !!raw.revoked,
    createdAt: Number(raw.createdAt) || 0,
    updatedAt: Number(raw.updatedAt) || 0,
    lastLoginAt: Number(raw.lastLoginAt) || 0,
    uses: Number(raw.uses) || 0,
    lastRunAt: Number(raw.lastRunAt) || 0,
    groups: normalizeGroups(raw.groups),
    ...(Array.isArray(raw.sources) && raw.sources.length ? { sources: raw.sources.map(String) } : {}),
  };
}

function normalizeToken(raw) {
  if (!raw || typeof raw !== 'object') return null;
  const id = String(raw.id || '').trim();
  const employeeId = String(raw.employeeId || '').trim();
  const jti = String(raw.jti || '').trim();
  if (!id || !employeeId || !jti) return null;
  return {
    id,
    employeeId,
    jti,
    iat: Number(raw.iat) || 0,
    exp: Number(raw.exp) || 0,
    revoked: !!raw.revoked,
    jwt: String(raw.jwt || ''),
    lastUsedAt: Number(raw.lastUsedAt) || 0,
    uses: Number(raw.uses) || 0,
  };
}

function mergeExp(a, b) {
  const x = Number(a) || 0;
  const y = Number(b) || 0;
  const pos = [x, y].filter((v) => v > 0);
  return pos.length ? Math.max(...pos) : 0;
}

/**
 * 统一用户授权存储：<数据目录>/auth/{secret,users,tokens}.json
 * 读内存缓存，写操作原子落盘（临时文件 + rename）。
 */
export function createAuth({
  dir,
  logger = console,
  now = () => Date.now(),
  legacyAiSiteFile = '',
  legacyLlmFile = '',
  getLegacyLlmTokens = null,
  stripLegacyLlm = null,
} = {}) {
  if (!dir) throw err('bad-config', 'auth dir required');
  const secretFile = path.join(dir, 'secret.json');
  const usersFile = path.join(dir, 'users.json');
  const tokensFile = path.join(dir, 'tokens.json');
  const groupsFile = path.join(dir, 'groups.json');

  let loaded = false;
  let secret = '';
  let users = [];
  let tokens = [];
  let groups = [DEFAULT_GROUP];
  let meta = { migrated: false, legacyLlmPending: false, legacyMigrated: false };

  function persistSecret() {
    writeJsonAtomic(secretFile, { jwtSecret: secret });
  }

  function persistGroups() {
    writeJsonAtomic(groupsFile, { groups });
  }

  function mergeGroupsIntoGlobal(list) {
    let changed = false;
    for (const g of Array.isArray(list) ? list : []) {
      const name = String(g ?? '').trim();
      if (!name) continue;
      if (isDefaultGroupName(name)) {
        if (groups[0] !== DEFAULT_GROUP) { groups = [DEFAULT_GROUP, ...groups.filter((x) => !isDefaultGroupName(x))]; changed = true; }
        continue;
      }
      if (groups.some((x) => sameGroup(x, name))) continue;
      if (groups.length >= MAX_GROUPS) break;
      groups.push(name);
      changed = true;
    }
    return changed;
  }

  function persistUsers() {
    writeJsonAtomic(usersFile, {
      migrated: !!meta.migrated,
      legacyLlmPending: !!meta.legacyLlmPending,
      legacyMigrated: !!meta.legacyMigrated,
      users,
    });
  }

  function persistTokens() {
    writeJsonAtomic(tokensFile, { tokens });
  }

  function loadSecret() {
    const raw = readJson(secretFile);
    const existing = typeof raw?.jwtSecret === 'string' ? raw.jwtSecret.trim() : '';
    if (existing) return existing;
    if (fs.existsSync(secretFile)) logger?.warn?.('auth: secret.json invalid, regenerating');
    const next = generateSecret();
    try {
      fs.mkdirSync(dir, { recursive: true });
      try { fs.chmodSync(dir, 0o700); } catch { /* ignore */ }
      writeJsonAtomic(secretFile, { jwtSecret: next });
      try { fs.chmodSync(secretFile, 0o600); } catch { /* ignore */ }
    } catch (e) {
      logger?.warn?.('auth: persist secret failed', (e && e.message) || e);
    }
    return next;
  }

  function ensureLoaded() {
    if (loaded) return;
    fs.mkdirSync(dir, { recursive: true });
    try { fs.chmodSync(dir, 0o700); } catch { /* ignore */ }
    secret = loadSecret();

    const rawUsers = readJson(usersFile);
    if (rawUsers && typeof rawUsers === 'object') {
      users = (Array.isArray(rawUsers.users) ? rawUsers.users : []).map(normalizeUser).filter(Boolean);
      meta = {
        migrated: rawUsers.migrated === true,
        legacyLlmPending: rawUsers.legacyLlmPending === true,
        legacyMigrated: rawUsers.legacyMigrated === true,
      };
      let usersChanged = false;
      for (const u of users) {
        const next = withDefaultGroup(u.groups);
        if (next.length !== (Array.isArray(u.groups) ? u.groups.length : 0) || next.some((g, i) => g !== (u.groups || [])[i])) {
          u.groups = next;
          usersChanged = true;
        }
      }
      if (usersChanged) try { persistUsers(); } catch { /* ignore */ }
    } else {
      users = [];
      meta = { migrated: false, legacyLlmPending: false, legacyMigrated: false };
      try { persistUsers(); } catch { /* ignore */ }
    }

    const rawGroups = readJson(groupsFile);
    groups = [DEFAULT_GROUP];
    if (rawGroups && typeof rawGroups === 'object') {
      mergeGroupsIntoGlobal(Array.isArray(rawGroups.groups) ? rawGroups.groups : []);
    }
    let groupsChanged = !rawGroups || !Array.isArray(rawGroups.groups) || !sameGroup(rawGroups.groups[0], DEFAULT_GROUP);
    for (const u of users) {
      if (mergeGroupsIntoGlobal(u.groups)) groupsChanged = true;
    }
    if (groupsChanged) try { persistGroups(); } catch { /* ignore */ }

    const rawTokens = readJson(tokensFile);
    if (rawTokens && typeof rawTokens === 'object') {
      tokens = (Array.isArray(rawTokens.tokens) ? rawTokens.tokens : []).map(normalizeToken).filter(Boolean);
    } else {
      tokens = [];
      try { persistTokens(); } catch { /* ignore */ }
    }
    loaded = true;
  }

  function nowSec(ms = now()) { return Math.floor(ms / 1000); }

  function isUserExpired(user, ms = now()) {
    return Number(user?.exp) > 0 && nowSec(ms) >= Number(user.exp);
  }

  function isTokenExpired(rec, ms = now()) {
    return Number(rec?.exp) > 0 && nowSec(ms) >= Number(rec.exp);
  }

  function findUserByEmployeeId(employeeId) {
    const key = String(employeeId || '').trim().toLowerCase();
    if (!key) return null;
    return users.find((u) => u.employeeId.toLowerCase() === key) || null;
  }

  function findUserById(id) {
    return users.find((u) => u.id === String(id || '')) || null;
  }

  function findUser(identifier) {
    return findUserById(identifier) || findUserByEmployeeId(identifier);
  }

  function signTokenRec(rec) {
    const payload = { sub: rec.employeeId, jti: rec.jti, iat: rec.iat };
    if (Number(rec.exp) > 0) payload.exp = Number(rec.exp);
    return signJwt(payload, secret, { now: Number(rec.iat) ? Number(rec.iat) * 1000 : now() });
  }

  function tokenView(t) {
    const out = {
      id: t.id,
      employeeId: t.employeeId,
      jti: t.jti,
      iat: t.iat,
      exp: t.exp,
      revoked: !!t.revoked,
      jwt: t.jwt,
      lastUsedAt: t.lastUsedAt,
      uses: t.uses,
    };
    return out;
  }

  function userView(u) {
    const hasToken = tokens.some((t) => t.employeeId === u.employeeId && !t.revoked && !isTokenExpired(t));
    return {
      id: u.id,
      employeeId: u.employeeId,
      username: u.username || null,
      name: u.name || null,
      enabled: !!u.enabled,
      exp: Number(u.exp) || 0,
      revoked: !!u.revoked,
      createdAt: u.createdAt,
      updatedAt: u.updatedAt,
      lastLoginAt: u.lastLoginAt,
      uses: u.uses,
      lastRunAt: u.lastRunAt,
      groups: Array.isArray(u.groups) ? [...u.groups] : [],
      hasToken,
    };
  }

  function makeTokenRec(user, exp, at = now()) {
    const iat = nowSec(at);
    const rec = {
      id: crypto.randomUUID(),
      employeeId: user.employeeId,
      jti: crypto.randomUUID(),
      iat,
      exp: Number(exp) > 0 ? Math.floor(Number(exp)) : 0,
      revoked: false,
      jwt: '',
      lastUsedAt: 0,
      uses: 0,
    };
    rec.jwt = signTokenRec(rec);
    return rec;
  }

  function ensureUniqueEmployee(employeeId, selfId = null) {
    const key = employeeId.toLowerCase();
    if (users.some((u) => u.id !== selfId && u.employeeId.toLowerCase() === key)) {
      throw err('duplicate-employee', 'employeeId exists');
    }
  }

  function createUserRecord(input = {}, { at = now() } = {}) {
    const employeeId = normalizeEmployeeId(input.employeeId);
    ensureUniqueEmployee(employeeId);
    const username = normalizeOptionalUsername(input.username);
    const name = normalizeOptionalName(input.name);
    const exp = parseExpiresAt(input.expiresAt, { defaultMs: at + DEFAULT_DAYS * DAY_MS });
    const u = {
      id: crypto.randomUUID(),
      employeeId,
      username: username === undefined ? null : username,
      name: name === undefined ? null : name,
      enabled: input.enabled !== false,
      exp,
      revoked: false,
      createdAt: at,
      updatedAt: at,
      lastLoginAt: 0,
      uses: 0,
      lastRunAt: 0,
      groups: withDefaultGroup(input.groups),
    };
    users.push(u);
    return u;
  }

  function listGroups() {
    ensureLoaded();
    return [...groups];
  }

  function addGroup(name) {
    ensureLoaded();
    const clean = normalizeGroupName(name);
    if (isDefaultGroupName(clean)) return DEFAULT_GROUP;
    const existing = groups.find((g) => sameGroup(g, clean));
    if (existing) return existing;
    if (groups.length >= MAX_GROUPS) throw err('bad-request', 'too many groups');
    groups.push(clean);
    persistGroups();
    return clean;
  }

  function issueToken(employeeId, { exp, at = now() } = {}) {
    ensureLoaded();
    const u = findUserByEmployeeId(employeeId);
    if (!u) throw err('not-found', 'user not found');
    let expSec = u.exp;
    if (exp !== undefined) {
      const n = Number(exp);
      if (!Number.isFinite(n)) throw err('bad-request', 'invalid exp');
      expSec = n > 0 ? Math.floor(n) : 0;
    }
    const rec = makeTokenRec(u, expSec, at);
    tokens.push(rec);
    persistTokens();
    return tokenView(rec);
  }

  function issueJwtFor(tokenRec) {
    ensureLoaded();
    return signTokenRec(tokenRec);
  }

  function verify(token, { at = now(), touch = true } = {}) {
    ensureLoaded();
    const raw = String(token || '').trim();
    if (!raw) return null;
    let payload;
    // 有效期以服务端 store 中的 user/token 记录为准（支持网页续期后旧 JWT 不更换仍有效）
    try { payload = verifyJwt(raw, secret, { now: at, ignoreExp: true }); } catch { return null; }
    if (!payload || typeof payload !== 'object' || !payload.jti) return null;
    const rec = tokens.find((t) => t.jti === payload.jti);
    if (!rec || rec.revoked) return null;
    if (payload.sub !== rec.employeeId) return null;
    if (isTokenExpired(rec, at)) return null;
    const u = findUserByEmployeeId(rec.employeeId);
    if (!u || !u.enabled || u.revoked) return null;
    if (isUserExpired(u, at)) return null;
    if (touch) {
      const ms = now();
      rec.lastUsedAt = ms;
      rec.uses = (rec.uses || 0) + 1;
      u.lastLoginAt = ms;
    }
    return userView(u);
  }

  function listUsers(q = '') {
    ensureLoaded();
    const query = String(q || '').trim().toLowerCase();
    return users
      .filter((u) => {
        if (!query) return true;
        return [u.employeeId, u.username, u.name, ...(u.groups || [])]
          .filter(Boolean)
          .some((v) => String(v).toLowerCase().includes(query));
      })
      .map(userView);
  }

  function getUser(id) {
    ensureLoaded();
    const u = findUserById(id);
    return u ? userView(u) : null;
  }

  function getUserByEmployeeId(employeeId) {
    ensureLoaded();
    const u = findUserByEmployeeId(employeeId);
    return u ? userView(u) : null;
  }

  function getActiveUser(identifier) {
    ensureLoaded();
    const u = findUser(identifier);
    if (!u || !u.enabled || u.revoked || isUserExpired(u)) return null;
    u.lastLoginAt = now();
    return userView(u);
  }

  function createUser(input = {}) {
    ensureLoaded();
    const u = createUserRecord(input);
    if (mergeGroupsIntoGlobal(u.groups)) persistGroups();
    persistUsers();
    return userView(u);
  }

  function updateUser(id, patch = {}) {
    ensureLoaded();
    const u = findUserById(id);
    if (!u) throw err('not-found', 'user not found');
    const ts = now();
    if (patch.username !== undefined) {
      const username = normalizeOptionalUsername(patch.username);
      u.username = username || null;
    }
    if (patch.name !== undefined) {
      const name = normalizeOptionalName(patch.name);
      u.name = name || null;
    }
    if (patch.enabled !== undefined) u.enabled = !!patch.enabled;
    if (patch.groups !== undefined) {
      u.groups = withDefaultGroup(patch.groups);
      if (mergeGroupsIntoGlobal(u.groups)) persistGroups();
    }
    if (patch.expiresAt !== undefined) {
      const exp = parseExpiresAt(patch.expiresAt, { defaultMs: 0 });
      u.exp = exp === undefined ? 0 : exp;
      // 用户有效期变化时同步其 token 的 exp 并重签 JWT
      for (const t of tokens) {
        if (t.employeeId !== u.employeeId) continue;
        t.exp = u.exp;
        t.jwt = signTokenRec(t);
      }
      persistTokens();
    }
    u.updatedAt = ts;
    persistUsers();
    return userView(u);
  }

  function removeUser(id) {
    ensureLoaded();
    const u = findUserById(id);
    if (!u) return false;
    users = users.filter((x) => x.id !== u.id);
    tokens = tokens.filter((t) => t.employeeId !== u.employeeId);
    persistTokens();
    persistUsers();
    return true;
  }

  function revokeUser(identifier, revoked = true) {
    ensureLoaded();
    const u = findUser(identifier);
    if (!u) throw err('not-found', 'user not found');
    u.revoked = !!revoked;
    u.updatedAt = now();
    persistUsers();
    return userView(u);
  }

  function setEnabled(identifier, enabled) {
    ensureLoaded();
    const u = findUser(identifier);
    if (!u) throw err('not-found', 'user not found');
    u.enabled = !!enabled;
    u.updatedAt = now();
    persistUsers();
    return userView(u);
  }

  function revokeToken(id, revoked = true) {
    ensureLoaded();
    const rec = tokens.find((t) => t.id === String(id || ''));
    if (!rec) return null;
    rec.revoked = !!revoked;
    persistTokens();
    return tokenView(rec);
  }

  function revokeTokensForUser(identifier) {
    ensureLoaded();
    const u = findUser(identifier);
    if (!u) return 0;
    let n = 0;
    for (const t of tokens) {
      if (t.employeeId !== u.employeeId || t.revoked) continue;
      t.revoked = true;
      n += 1;
    }
    if (n) persistTokens();
    return n;
  }

  function reissueToken(userId, { expiresAt, revokeOld = true, at = now() } = {}) {
    ensureLoaded();
    const u = findUserById(userId);
    if (!u) throw err('not-found', 'user not found');
    if (expiresAt !== undefined) {
      const exp = parseExpiresAt(expiresAt, { defaultMs: 0 });
      u.exp = exp === undefined ? 0 : exp;
      u.updatedAt = at;
      persistUsers();
    }
    if (revokeOld) {
      for (const t of tokens) {
        if (t.employeeId === u.employeeId) t.revoked = true;
      }
    }
    const rec = makeTokenRec(u, u.exp, at);
    tokens.push(rec);
    persistTokens();
    if (revokeOld) persistUsers();
    return tokenView(rec);
  }

  function getToken(id) {
    ensureLoaded();
    const rec = tokens.find((t) => t.id === String(id || ''));
    return rec ? tokenView(rec) : null;
  }

  function listTokensForUser(identifier) {
    ensureLoaded();
    const u = findUser(identifier);
    if (!u) return [];
    return tokens
      .filter((t) => t.employeeId === u.employeeId)
      .slice()
      .sort((a, b) => (b.iat - a.iat) || b.jti.localeCompare(a.jti))
      .map(tokenView);
  }

  function latestActiveTokenForUser(identifier) {
    ensureLoaded();
    const u = findUser(identifier);
    if (!u || !u.enabled || u.revoked || isUserExpired(u)) return null;
    const active = tokens
      .filter((t) => t.employeeId === u.employeeId && !t.revoked && !isTokenExpired(t))
      .sort((a, b) => (b.iat - a.iat) || b.jti.localeCompare(a.jti));
    return active.length ? tokenView(active[0]) : null;
  }

  function recordUse(employeeId, { at = now() } = {}) {
    ensureLoaded();
    const u = findUser(employeeId);
    if (!u) return null;
    u.uses = (u.uses || 0) + 1;
    u.lastRunAt = at;
    try { persistUsers(); } catch { /* ignore */ }
    return userView(u);
  }

  function applySecret(nextSecret, { reissue = true, at = now() } = {}) {
    secret = nextSecret;
    persistSecret();
    const reissued = [];
    if (reissue) {
      let changed = false;
      for (const u of users) {
        if (!u.enabled || u.revoked || isUserExpired(u, at)) continue;
        for (const t of tokens) {
          if (t.employeeId !== u.employeeId || t.revoked) continue;
          t.revoked = true;
          changed = true;
        }
        const rec = makeTokenRec(u, u.exp, at);
        tokens.push(rec);
        changed = true;
        reissued.push(tokenView(rec));
      }
      if (changed) persistTokens();
    }
    return reissued;
  }

  function rotateSecret({ reissue = true, at = now() } = {}) {
    ensureLoaded();
    return applySecret(generateSecret(), { reissue, at });
  }

  // 手工设置签名密钥；留空则自动生成 24 位以上随机密钥。
  function setSecret(value, { reissue = true, at = now() } = {}) {
    ensureLoaded();
    const manual = normalizeManualSecret(value);
    const next = manual || generateSecret();
    const reissued = applySecret(next, { reissue, at });
    return { generated: !manual, reissued };
  }

  function hasSecret() {
    ensureLoaded();
    return !!secret;
  }

  function migrateLegacy(options = {}) {
    ensureLoaded();
    const optAiFile = options.legacyAiSiteFile ?? options.aiSiteFile ?? legacyAiSiteFile;
    const optLlmFile = options.legacyLlmFile ?? options.llmFile ?? legacyLlmFile;
    const optGetLlm = options.getLegacyLlmTokens ?? options.getLlmTokens ?? getLegacyLlmTokens;
    const optStrip = options.stripLegacyLlm ?? options.stripLlm ?? stripLegacyLlm;
    const at = now();

    if (meta.migrated && !meta.legacyLlmPending && options.force !== true) {
      return { migrated: false, already: true, pending: false, users: users.length, issued: 0 };
    }

    const firstPass = !meta.migrated || options.force === true;
    const snapshot = {
      users: users.map((u) => ({ ...u, sources: Array.isArray(u.sources) ? [...u.sources] : undefined })),
      tokens: tokens.map((t) => ({ ...t })),
      groups: [...groups],
      meta: { ...meta },
    };

    try {
      let aiUsers = [];
      let blacklist = new Set();
      if (firstPass && optAiFile && fs.existsSync(optAiFile)) {
        const raw = JSON.parse(fs.readFileSync(optAiFile, 'utf8'));
        aiUsers = Array.isArray(raw?.users) ? raw.users : [];
        blacklist = new Set((Array.isArray(raw?.blacklist) ? raw.blacklist : [])
          .map((s) => String(s || '').trim().toLowerCase()).filter(Boolean));
        backupFile(optAiFile, at);
      }

      let llmTokens = [];
      let pending = false;
      const llmExists = !!(optLlmFile && fs.existsSync(optLlmFile));
      if (llmExists) {
        let info = null;
        if (typeof optGetLlm === 'function') {
          try { info = optGetLlm(); } catch (e) { logger?.warn?.('auth: read legacy llm tokens failed', (e && e.message) || e); info = null; }
        }
        if (info === null || info === undefined) pending = true;
        else if (Array.isArray(info)) llmTokens = info;
        else if (Array.isArray(info.tokens)) llmTokens = info.tokens;
        else pending = true;
      }

      const upsert = (employeeId, patch) => {
        let u = findUserByEmployeeId(employeeId);
        if (!u) {
          u = {
            id: patch.id || crypto.randomUUID(),
            employeeId,
            username: patch.username ?? null,
            name: patch.name ?? null,
            enabled: patch.enabled !== false,
            exp: mergeExp(0, patch.exp),
            revoked: !!patch.revoked,
            createdAt: patch.createdAt || at,
            updatedAt: patch.updatedAt || at,
            lastLoginAt: patch.lastLoginAt || 0,
            uses: patch.uses || 0,
            lastRunAt: patch.lastRunAt || 0,
            groups: withDefaultGroup(patch.groups),
            sources: patch.source ? [patch.source] : [],
          };
          if (findUserById(u.id)) u.id = crypto.randomUUID();
          users.push(u);
          return u;
        }
        u.enabled = u.enabled && patch.enabled !== false;
        u.revoked = u.revoked || !!patch.revoked;
        u.exp = mergeExp(u.exp, patch.exp);
        if (!u.username && patch.username) u.username = patch.username;
        if (!u.name && patch.name) u.name = patch.name;
        u.createdAt = u.createdAt && patch.createdAt ? Math.min(u.createdAt, patch.createdAt) : (u.createdAt || patch.createdAt || at);
        u.lastLoginAt = Math.max(u.lastLoginAt || 0, patch.lastLoginAt || 0);
        u.lastRunAt = Math.max(u.lastRunAt || 0, patch.lastRunAt || 0);
        u.uses = Math.max(u.uses || 0, patch.uses || 0);
        u.updatedAt = Math.max(u.updatedAt || 0, patch.updatedAt || 0) || at;
        if (patch.source && !(u.sources || []).includes(patch.source)) u.sources = [...(u.sources || []), patch.source];
        return u;
      };

      for (const raw of aiUsers) {
        if (!raw || typeof raw !== 'object') continue;
        const rawName = String(raw.username || '').trim();
        let employeeId;
        try { employeeId = normalizeEmployeeId(rawName); }
        catch { employeeId = `legacy-${crypto.randomUUID()}`; }
        const enabled = raw.enabled !== false;
        const revoked = blacklist.has(rawName.toLowerCase()) || !!raw.revoked;
        upsert(employeeId, {
          id: raw.id ? String(raw.id) : '',
          username: rawName || null,
          name: raw.name ? String(raw.name) : null,
          enabled,
          revoked,
          exp: Number(raw.exp) || 0,
          createdAt: Number(raw.createdAt) || 0,
          updatedAt: Number(raw.updatedAt) || 0,
          lastLoginAt: Number(raw.lastLoginAt) || 0,
          lastRunAt: Number(raw.lastRunAt) || 0,
          uses: Number(raw.uses) || 0,
          source: 'ai-site',
        });
      }

      for (const raw of llmTokens) {
        if (!raw || typeof raw !== 'object') continue;
        const rawId = String(raw.employeeId || '').trim();
        if (!rawId) continue;
        let employeeId;
        try { employeeId = normalizeEmployeeId(rawId); }
        catch { employeeId = rawId.slice(0, 64); }
        upsert(employeeId, {
          enabled: true,
          revoked: !!raw.revoked,
          exp: Number(raw.exp) || 0,
          createdAt: Number(raw.iat) > 0 ? Number(raw.iat) * 1000 : (Number(raw.createdAt) || at),
          source: 'llm',
        });
      }

      // 合并后用户 exp 可能变化：同步已有未撤销 token 的有效期并重签
      for (const u of users) {
        for (const t of tokens) {
          if (t.employeeId !== u.employeeId || t.revoked || t.exp === u.exp) continue;
          t.exp = u.exp;
          t.jwt = signTokenRec(t);
        }
      }

      let issued = 0;
      for (const u of users) {
        if (!u.enabled || u.revoked) continue;
        const hasActive = tokens.some((t) => t.employeeId === u.employeeId && !t.revoked);
        if (hasActive) continue;
        const rec = makeTokenRec(u, u.exp, at);
        tokens.push(rec);
        issued += 1;
      }

      meta.migrated = true;
      meta.legacyLlmPending = pending;
      if (aiUsers.length || llmTokens.length) meta.legacyMigrated = true;

      for (const u of users) mergeGroupsIntoGlobal(u.groups);
      persistGroups();
      persistUsers();
      persistTokens();

      if (!pending && llmExists) {
        backupFile(optLlmFile, at);
        if (typeof optStrip === 'function') {
          try { optStrip(); } catch (e) { logger?.warn?.('auth: strip legacy llm auth failed', (e && e.message) || e); }
        }
      }
      if (pending) logger?.warn?.('auth: legacy llm vault locked; migration deferred until vault unlock');
      return { migrated: true, pending, users: users.length, issued };
    } catch (e) {
      // 回滚内存状态，不写 migrated 标记，保留旧数据
      users = snapshot.users;
      tokens = snapshot.tokens;
      groups = snapshot.groups;
      meta = snapshot.meta;
      logger?.warn?.('auth: legacy migration failed', (e && e.message) || e);
      return { migrated: false, error: String((e && e.message) || e) };
    }
  }

  // 初始化时确保目录与基础文件存在（不自动迁移；启动流程显式调用 migrateLegacy）
  ensureLoaded();

  return {
    dir,
    files: { secretFile, usersFile, tokensFile, groupsFile },
    defaultGroup: DEFAULT_GROUP,
    listGroups,
    addGroup,
    getSecret() { ensureLoaded(); return secret; },
    hasSecret,
    issueToken,
    issueJwtFor,
    verify,
    listUsers,
    getUser,
    getUserByEmployeeId,
    getActiveUser,
    createUser,
    updateUser,
    removeUser,
    revokeUser,
    setEnabled,
    revokeToken,
    revokeTokensForUser,
    reissueToken,
    getToken,
    listTokensForUser,
    latestActiveTokenForUser,
    recordUse,
    rotateSecret,
    setSecret,
    migrateLegacy,
    meta() { ensureLoaded(); return { ...meta }; },
  };
}
