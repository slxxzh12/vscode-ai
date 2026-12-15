// @vitest-environment happy-dom
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { flushPromises } from '@vue/test-utils';
import ElementPlus from 'element-plus';
import { mountC } from '../../test-utils';
import AiSiteView from './AiSiteView.vue';
import { pendingProxyTab, clearPendingProxyTab } from '../../uiIntents';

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

  it('「用户授权」入口切到统一用户授权页签', async () => {
    const w = mountC(AiSiteView, { global: { plugins: [ElementPlus] } });
    await flushPromises();
    await w.find('[data-action="open-auth"]').trigger('click');
    expect(pendingProxyTab.value).toBe('auth');
    w.unmount();
  });
});
