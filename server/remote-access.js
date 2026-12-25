import fs from 'node:fs';
import path from 'node:path';

// 远程访问开关：默认关闭；开启后为限时授权，默认 30 分钟、最长 4 小时，到期自动关闭。
export const REMOTE_TTL_MAX_MS = 4 * 60 * 60 * 1000;
export const REMOTE_TTL_DEFAULT_MS = 30 * 60 * 1000;

export function resolveRemoteTtlMs(input = {}) {
  const raw = Number(input && (input.hours ?? input.ttlHours));
  if (!Number.isFinite(raw) || raw <= 0) return REMOTE_TTL_DEFAULT_MS;
  return Math.min(REMOTE_TTL_MAX_MS, Math.max(1000, Math.round(raw * 3600 * 1000)));
}

const EMPTY = { enabled: false, expiresAt: 0, webEnabled: false, accessToken: '' };

export function isRemoteEnabled(access, now = Date.now()) {
  if (!access || access.enabled !== true) return false;
  const exp = Number(access.expiresAt) || 0;
  return exp > now;
}

// 只有远程访问开启且管理员明确允许「网页访问 Server」时才允许网页/API 访问
export function isRemoteWebAllowed(access, now = Date.now()) {
  return isRemoteEnabled(access, now) && access.webEnabled === true;
}

export function loadRemoteAccess(file) {
  if (!file || !fs.existsSync(file)) return { ...EMPTY };
  try {
    const v = JSON.parse(fs.readFileSync(file, 'utf8'));
    const enabled = !!(v && v.enabled === true);
    const expiresAt = Number(v && v.expiresAt) || 0;
    if (!enabled || expiresAt <= 0) return { ...EMPTY };
    return {
      enabled: true,
      expiresAt,
      webEnabled: v.webEnabled === true,
      accessToken: String(v.accessToken || ''),
    };
  } catch { return { ...EMPTY }; }
}

export function saveRemoteAccess(file, access) {
  const enabled = !!(access && access.enabled === true);
  const expiresAt = enabled ? (Number(access.expiresAt) || 0) : 0;
  const active = enabled && expiresAt > 0;
  const next = active
    ? {
      enabled: true,
      expiresAt,
      webEnabled: access && access.webEnabled === true,
      accessToken: String((access && access.accessToken) || ''),
    }
    : { ...EMPTY };
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, JSON.stringify(next, null, 2), 'utf8');
  return next;
}
