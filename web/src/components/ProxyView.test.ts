// @vitest-environment happy-dom
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { flushPromises } from '@vue/test-utils';
import ElementPlus from 'element-plus';
import { mountC } from '../test-utils';
import ProxyView from './ProxyView.vue';
import { t } from '../i18n';

function okJson(body: unknown) { return Promise.resolve({ ok: true, status: 200, json: () => Promise.resolve(body) } as Response); }

const now = Date.now();
const exp = Math.floor(now / 1000) + 86400;
const USER = {
  id: 'u1', employeeId: 'E1001', username: 'alice', name: 'Alice', enabled: true,
  exp, revoked: false, createdAt: 1, updatedAt: 1, lastLoginAt: 0, uses: 3, lastRunAt: 0, hasToken: true,
};
const USER2 = { ...USER, id: 'u2', employeeId: 'E1002', username: 'bob', name: 'Bob' };

beforeEach(() => {
  vi.restoreAllMocks();
  vi.stubGlobal('fetch', vi.fn((u: string) => {
    const s = String(u);
    if (s === '/api/llm-admin/status') {
      return okJson({ vault: { initialized: true, unlocked: true }, enabled: true, host: '127.0.0.1', port: 22224, defaultProvider: null, providers: [] });
    }
    if (s === '/api/llm-admin/plugins') return okJson({ entries: [], dir: '', template: '' });
    if (s === '/api/llm-admin/opencode') return okJson({ exists: false, config: null });
    if (s === '/api/auth/users') return okJson({ users: [USER, USER2], migrated: false });
    if (s === '/api/auth/users/u1/token') {
      return okJson({ ok: true, tokens: [{ id: 't1', employeeId: 'E1001', jti: 'j1', iat: 1, exp, revoked: false, jwt: 'a.b.c', lastUsedAt: now - 1000, uses: 3 }] });
    }
    if (s === '/api/auth/users/u2/token') {
      return okJson({ ok: true, tokens: [{ id: 't2', employeeId: 'E1002', jti: 'j2', iat: 1, exp, revoked: false, jwt: 'd.e.f', lastUsedAt: 0, uses: 0 }] });
    }
    return okJson({ ok: true });
  }));
});

describe('ProxyView 客户端接入 Token', () => {
  it('最近使用过的 token 展示绿色呼吸灯与在线，未使用展示离线', async () => {
    const w = mountC(ProxyView, { global: { plugins: [ElementPlus] } });
    await flushPromises();
    await flushPromises();
    const rows = w.findAll('.tok .trow');
    expect(rows.length).toBe(2);
    expect(rows[0].find('.tok-dot').classes()).toContain('on');
    expect(rows[0].text()).toContain(t('usage.online'));
    expect(rows[1].find('.tok-dot').classes()).not.toContain('on');
    expect(rows[1].text()).toContain(t('usage.offline'));
    const dl = rows[0].find('a.dlbtn-sm');
    expect(dl.exists()).toBe(true);
    expect(dl.attributes('href')).toBe('/api/llm-admin/opencode-bundle?token=t1');
    w.unmount();
  });
});
