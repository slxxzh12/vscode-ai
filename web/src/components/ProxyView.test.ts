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
  online: true, lastSeenAt: now, host: '10.0.0.8', port: 33333, version: 'v20261225',
};
const USER2 = { ...USER, id: 'u2', employeeId: 'E1002', username: 'bob', name: 'Bob', online: false, lastSeenAt: 0 };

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
  it('用户列表用 Element Plus 表格展示，参考用户授权的在线状态，右侧提供下载 opencode.json 配置包', async () => {
    const w = mountC(ProxyView, { global: { plugins: [ElementPlus] } });
    await flushPromises();
    await flushPromises();
    expect(w.find('.el-table').exists()).toBe(true);
    const rows = w.findAll('.el-table__body tbody tr');
    expect(rows.length).toBe(2);
    expect(rows[0].find('.online-dot').classes()).toContain('on');
    expect(rows[0].text()).toContain(t('auth.online'));
    expect(rows[1].find('.online-dot').classes()).not.toContain('on');
    expect(rows[1].text()).toContain(t('auth.offline'));
    expect(rows[0].text()).toContain('10.0.0.8:33333');
    expect(rows[0].text()).toContain('v20261225');
    const dl = rows[0].find('[data-action="download-opencode-json"]');
    expect(dl.exists()).toBe(true);
    expect(dl.attributes('href')).toBe('/api/llm-admin/opencode-bundle?token=t1');
    w.unmount();
  });

  it('展开用户后点测试链接，展示带该用户 JWT 的 curl 列表', async () => {
    vi.stubGlobal('fetch', vi.fn((u: string) => {
      const s = String(u);
      if (s === '/api/llm-admin/status') {
        return okJson({
          vault: { initialized: true, unlocked: true }, enabled: true, host: '127.0.0.1', port: 22224, defaultProvider: null,
          providers: [{ id: 'p1', name: 'P1', baseURL: 'https://api.example.com/v1', hasKey: true, models: ['m1'] }],
        });
      }
      if (s === '/api/llm-admin/plugins') return okJson({ entries: [], dir: '', template: '' });
      if (s === '/api/llm-admin/opencode') return okJson({ exists: false, config: null });
      if (s.startsWith('/api/llm-admin/test-example')) return okJson({ nonStream: '', stream: '' });
      if (s === '/api/auth/users') return okJson({ users: [USER], migrated: false });
      if (s === '/api/auth/users/u1/token') {
        return okJson({ ok: true, tokens: [{ id: 't1', employeeId: 'E1001', jti: 'j1', iat: 1, exp, revoked: false, jwt: 'a.b.c', lastUsedAt: now - 1000, uses: 3 }] });
      }
      return okJson({ ok: true });
    }));
    const w = mountC(ProxyView, { global: { plugins: [ElementPlus] } });
    await flushPromises();
    await flushPromises();
    await w.findAll('.el-table__body tbody tr')[0].trigger('click');
    await flushPromises();
    await w.find('[data-action="test-links"]').trigger('click');
    await flushPromises();
    expect(w.text()).toContain('Authorization: Bearer a.b.c');
    expect(w.text()).toContain('http://127.0.0.1:22224/api/llm/p1/v1/chat/completions');
    w.unmount();
  });
});
