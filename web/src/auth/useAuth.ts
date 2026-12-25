export interface AuthUser {
  id: string;
  employeeId: string;
  username: string | null;
  name: string | null;
  enabled: boolean;
  exp: number;
  revoked: boolean;
  createdAt: number;
  updatedAt: number;
  lastLoginAt: number;
  uses: number;
  lastRunAt: number;
  groups?: string[];
  hasToken: boolean;
  online?: boolean;
  lastSeenAt?: number;
  host?: string;
  port?: number;
  hostname?: string;
  version?: string;
}

export interface AuthToken {
  id: string;
  employeeId: string;
  jti: string;
  iat: number;
  exp: number;
  revoked: boolean;
  jwt: string;
  lastUsedAt: number;
  uses: number;
}

export interface CreateAuthUserInput {
  employeeId: string;
  username?: string;
  name?: string;
  enabled?: boolean;
  expiresAt?: number;
  groups?: string[];
}

export interface UpdateAuthUserInput {
  username?: string | null;
  name?: string | null;
  enabled?: boolean;
  expiresAt?: number;
  groups?: string[];
}

async function json<T>(url: string, init?: RequestInit): Promise<T> {
  const res = await fetch(url, init);
  const body: any = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error(String(body?.message || body?.error || `HTTP ${res.status}`));
  return body as T;
}
const post = <T>(url: string, obj: unknown) =>
  json<T>(url, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(obj || {}) });
const patch = <T>(url: string, obj: unknown) =>
  json<T>(url, { method: 'PATCH', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(obj || {}) });

export function useAuth() {
  return {
    list: (q = '') => {
      const query = q ? `?q=${encodeURIComponent(q)}` : '';
      return json<{ users: AuthUser[]; migrated?: boolean }>(`/api/auth/users${query}`);
    },
    create: (input: CreateAuthUserInput) => post<{ ok: boolean; user: AuthUser; token: AuthToken }>('/api/auth/users', input),
    update: (id: string, body: UpdateAuthUserInput) => patch<{ ok: boolean; user: AuthUser }>(`/api/auth/users/${encodeURIComponent(id)}`, body),
    remove: (id: string) => json<{ ok: boolean }>(`/api/auth/users/${encodeURIComponent(id)}`, { method: 'DELETE' }),
    revoke: (id: string, revoked: boolean) => post<{ ok: boolean; user: AuthUser }>(`/api/auth/users/${encodeURIComponent(id)}/revoke`, { revoked }),
    reissue: (id: string, body: { expiresAt?: number; revokeOld?: boolean } = {}) =>
      post<{ ok: boolean; token: AuthToken }>(`/api/auth/users/${encodeURIComponent(id)}/token`, body),
    tokens: (id: string) => json<{ ok: boolean; tokens: AuthToken[] }>(`/api/auth/users/${encodeURIComponent(id)}/token`),
    listGroups: () => json<{ groups: string[]; defaultGroup?: string }>('/api/auth/groups'),
    addGroup: (name: string) =>
      post<{ ok: boolean; group: string; groups: string[]; defaultGroup?: string }>('/api/auth/groups', { name }),
    rotateSecret: (reissue = true) =>
      post<{ ok: boolean; rotated: boolean; reissued: AuthToken[] }>('/api/auth/rotate-secret', { reissue }),
    setSecret: (secret: string, reissue = true) =>
      post<{ ok: boolean; rotated: boolean; generated: boolean; reissued: AuthToken[] }>('/api/auth/secret', { secret, reissue }),
  };
}
