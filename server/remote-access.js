import fs from 'node:fs';
import path from 'node:path';

// 远程访问开关：默认关闭；开启后为限时授权，默认 4 小时、最长 8 小时，到期自动关闭。
export const REMOTE_TTL_MAX_MS = 8 * 60 * 60 * 1000;
export const REMOTE_TTL_DEFAULT_MS = 4 * 60 * 60 * 1000;

export function resolveRemoteTtlMs(input = {}) {
  const raw = Number(input && (input.hours ?? input.ttlHours));
  if (!Number.isFinite(raw) || raw <= 0) return REMOTE_TTL_DEFAULT_MS;
  return Math.min(REMOTE_TTL_MAX_MS, Math.max(1000, Math.round(raw * 3600 * 1000)));
}

export function isRemoteEnabled(access, now = Date.now()) {
  if (!access || access.enabled !== true) return false;
  const exp = Number(access.expiresAt) || 0;
  return exp > now;
}

export function loadRemoteAccess(file) {
  if (!file || !fs.existsSync(file)) return { enabled: false, expiresAt: 0 };
  try {
    const v = JSON.parse(fs.readFileSync(file, 'utf8'));
    const enabled = !!(v && v.enabled === true);
    const expiresAt = Number(v && v.expiresAt) || 0;
    if (!enabled || expiresAt <= 0) return { enabled: false, expiresAt: 0 };
    return { enabled: true, expiresAt };
  } catch { return { enabled: false, expiresAt: 0 }; }
}

export function saveRemoteAccess(file, access) {
  const enabled = !!(access && access.enabled === true);
  const expiresAt = enabled ? (Number(access.expiresAt) || 0) : 0;
  const next = (enabled && expiresAt > 0) ? { enabled: true, expiresAt } : { enabled: false, expiresAt: 0 };
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, JSON.stringify(next, null, 2), 'utf8');
  return next;
}
