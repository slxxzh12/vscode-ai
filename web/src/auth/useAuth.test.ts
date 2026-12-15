import { describe, it, expect, vi, afterEach } from 'vitest';
import { useAuth } from './useAuth';

type Call = { url: string; init?: RequestInit };

function stub(handler: (url: string, init?: RequestInit) => { ok?: boolean; status?: number; body?: unknown }): Call[] {
  const calls: Call[] = [];
  vi.stubGlobal('fetch', vi.fn(async (url: string, init?: RequestInit) => {
    calls.push({ url, init });
    const r = handler(url, init);
    return { ok: r.ok ?? true, status: r.status ?? 200, json: async () => r.body ?? {} };
  }));
  return calls;
}

describe('useAuth', () => {
  afterEach(() => vi.unstubAllGlobals());
  const auth = useAuth();

  it('list 支持 q 查询，create/update/revoke/reissue/tokens/rotate 走约定接口', async () => {
    const calls = stub((url) => {
      if (url.startsWith('/api/auth/users?')) return { body: { users: [] } };
      if (url.endsWith('/token') && !url.includes('?')) return { body: { ok: true, tokens: [] } };
      return { body: { ok: true } };
    });
    await auth.list('e 1');
    expect(calls[0].url).toBe('/api/auth/users?q=e%201');

    await auth.create({ employeeId: 'E1' });
    expect(calls[1].url).toBe('/api/auth/users');
    expect(calls[1].init?.method).toBe('POST');
    expect(JSON.parse(String(calls[1].init?.body))).toEqual({ employeeId: 'E1' });

    await auth.update('u 1', { enabled: false });
    expect(calls[2].url).toBe('/api/auth/users/u%201');
    expect(calls[2].init?.method).toBe('PATCH');

    await auth.revoke('u1', true);
    expect(calls[3].url).toBe('/api/auth/users/u1/revoke');
    expect(JSON.parse(String(calls[3].init?.body))).toEqual({ revoked: true });

    await auth.reissue('u1', { revokeOld: true });
    expect(calls[4].url).toBe('/api/auth/users/u1/token');
    expect(calls[4].init?.method).toBe('POST');

    await auth.tokens('u1');
    expect(calls[5].url).toBe('/api/auth/users/u1/token');
    expect(calls[5].init?.method).toBeUndefined();

    await auth.rotateSecret(true);
    expect(calls[6].url).toBe('/api/auth/rotate-secret');
    expect(JSON.parse(String(calls[6].init?.body))).toEqual({ reissue: true });

    await auth.remove('u1');
    expect(calls[7].url).toBe('/api/auth/users/u1');
    expect(calls[7].init?.method).toBe('DELETE');
  });

  it('非 2xx 抛错，优先 error/message', async () => {
    stub(() => ({ ok: false, status: 409, body: { error: 'duplicate-employee' } }));
    await expect(auth.create({ employeeId: 'E1' })).rejects.toThrow('duplicate-employee');
  });
});
