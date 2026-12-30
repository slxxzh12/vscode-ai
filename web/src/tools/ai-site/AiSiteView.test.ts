// @vitest-environment happy-dom
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { flushPromises } from '@vue/test-utils';
import ElementPlus from 'element-plus';
import { mountC } from '../../test-utils';
import AiSiteView from './AiSiteView.vue';
import { clearPendingProxyTab } from '../../uiIntents';

function okJson(body: unknown) { return Promise.resolve({ ok: true, status: 200, json: () => Promise.resolve(body) } as Response); }

const CONFIG = { pluginRoot: 'C:/plugins', pluginRootDefault: false, pluginRootDefaultPath: 'C:/app/demo_plugins', mode: 'port', listenHost: '0.0.0.0', listenPort: 22300, pathPrefix: '/ai', enabled: true, requireAuth: true };

let fetchMock: ReturnType<typeof vi.fn>;
beforeEach(() => {
  vi.restoreAllMocks();
  clearPendingProxyTab();
  fetchMock = vi.fn((u: string) => {
    const s = String(u);
    if (s === '/api/ai-site/config') return okJson({ config: CONFIG, status: { status: 'running', error: null } });
    if (s === '/api/ai-site/plugins') return okJson({ items: [{ name: 'p1', title: 'P1', description: 'd' }] });
    if (s.startsWith('/api/projects/pick')) return okJson({ path: 'C:/plugins' });
    return okJson({ ok: true });
  });
  vi.stubGlobal('fetch', fetchMock);
});

describe('AiSiteView', () => {
  it('展示配置与插件，不再维护用户列表', async () => {
    const w = mountC(AiSiteView, { global: { plugins: [ElementPlus] } });
    await flushPromises();
    expect((w.find('[data-field="plugin-root"]').element as HTMLInputElement).value).toBe('C:/plugins');
    expect(w.text()).toContain('P1');
    expect(w.find('[data-action="add-user"]').exists()).toBe(false);
    expect(fetchMock.mock.calls.some((c) => String(c[0]) === '/api/ai-site/users')).toBe(false);
    w.unmount();
  });

  it('访问地址为可点击链接，直接打开 AI 站点', async () => {
    const w = mountC(AiSiteView, { global: { plugins: [ElementPlus] } });
    await flushPromises();
    const link = w.find('a.urllink');
    expect(link.exists()).toBe(true);
    expect(link.attributes('href')).toBe(`http://${location.hostname}:22300/ai/`);
    expect(link.attributes('target')).toBe('_blank');
    expect(link.text()).toBe(`http://${location.hostname}:22300/ai/`);
    w.unmount();
  });

  it('保存时不上传页面展示的动态 IP/lanHost', async () => {
    const w = mountC(AiSiteView, { global: { plugins: [ElementPlus] } });
    await flushPromises();
    await w.find('[data-action="save"], .actions .el-button--primary').trigger('click');
    await flushPromises();
    const call = fetchMock.mock.calls.find((c) => String(c[0]) === '/api/ai-site/config' && (c[1] as RequestInit | undefined)?.method === 'POST');
    expect(call).toBeTruthy();
    const body = JSON.parse(String((call![1] as RequestInit).body || '{}'));
    expect(body.lanHost).toBeUndefined();
    expect(body.listenHost).toBeUndefined();
    expect(body.listenPort).toBe(22300);
    w.unmount();
  });

  it('页面提示前往独立的用户授权页签管理用户', async () => {
    const w = mountC(AiSiteView, { global: { plugins: [ElementPlus] } });
    await flushPromises();
    expect(w.find('[data-section="auth-users"]').exists()).toBe(true);
    expect(w.find('[data-section="auth-hint"]').exists()).toBe(true);
    expect(fetchMock.mock.calls.some((c) => String(c[0]) === '/api/auth/users')).toBe(false);
    expect(w.find('[data-action="open-auth"]').exists()).toBe(true);
    w.unmount();
  });
});
