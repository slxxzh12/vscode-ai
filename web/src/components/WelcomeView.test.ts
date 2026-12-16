// @vitest-environment happy-dom
import { describe, it, expect, vi, afterEach } from 'vitest';
import { flushPromises } from '@vue/test-utils';
import { mountC } from '../test-utils';
import WelcomeView from './WelcomeView.vue';
import { MINI_TOOLS } from '../tools/catalog';

function mount() { return mountC(WelcomeView); }

afterEach(() => { vi.restoreAllMocks(); });

describe('WelcomeView', () => {
  it('首页展示 AI 网站入口并按监听端口拼接访问地址', async () => {
    vi.stubGlobal('fetch', vi.fn(() => Promise.resolve({ ok: true, json: () => Promise.resolve({ config: { listenHost: '0.0.0.0', listenPort: 22345, pathPrefix: '/ai' } }) })));
    const w = mount();
    await flushPromises();
    const btn = w.find('.waisite');
    expect(btn.exists()).toBe(true);
    expect(btn.text()).toContain(`http://${location.hostname}:22345/ai/`);
    w.unmount();
  });
  it('渲染主按钮与工具卡片', () => {
    const w = mount();
    expect(w.find('.wprimary').exists()).toBe(true);
    expect(w.findAll('.tcard')).toHaveLength(MINI_TOOLS.length);
  });

  it('点主按钮 emit new-agent', async () => {
    const w = mount();
    await w.find('.wprimary').trigger('click');
    expect(w.emitted('new-agent')).toHaveLength(1);
  });

  it('点工具卡片 emit open-tool 带 id', async () => {
    const w = mount();
    const tile = w.findAll('.tcard').find((x) => x.find('.ticon').text() === '🧾');
    expect(tile).toBeTruthy();
    await tile!.trigger('click');
    expect(w.emitted('open-tool')?.[0]).toEqual(['yaml']);
  });

  it('右侧展示最近会话，点击 emit open-session', async () => {
    const sessions = [
      { id: 's1', name: '会话一', updatedAt: Date.now(), running: true, cwd: 'D:/work/a' },
      { id: 's2', name: '会话二', updatedAt: 1000, running: false, cwd: 'D:/work/b' },
    ];
    const w = mountC(WelcomeView, { props: { sessions } });
    const rows = w.findAll('.wrrow');
    expect(rows).toHaveLength(2);
    expect(rows[0].find('.wrname').text()).toBe('会话一');
    await rows[0].trigger('click');
    expect(w.emitted('open-session')?.[0]?.[0]).toMatchObject({ id: 's1', name: '会话一' });
  });

  it('加载更多下方显示历史消息搜索按钮，点击 emit open-message-search', async () => {
    const w = mountC(WelcomeView);
    expect(w.find('.wrsearch').exists()).toBe(true);
    await w.find('.wrsearch').trigger('click');
    expect(w.emitted('open-message-search')).toHaveLength(1);
  });

  it('最近会话面板可最小化为右侧图标，点击图标重新展开', async () => {
    sessionStorage.clear();
    localStorage.clear();
    const w = mountC(WelcomeView);
    expect(w.find('.wrecent').exists()).toBe(true);
    expect(w.find('.wrecent-fab').exists()).toBe(false);
    await w.find('.wrcollapse').trigger('click');
    expect(w.find('.wrecent').exists()).toBe(false);
    expect(w.find('.wrecent-fab').exists()).toBe(true);
    expect(sessionStorage.getItem('df:welcome:recent-closed')).toBe(null);
    expect(localStorage.getItem('df:welcome:recent-closed')).toBe(null);
    await w.find('.wrecent-fab').trigger('click');
    expect(w.find('.wrecent').exists()).toBe(true);
    expect(w.find('.wrecent-fab').exists()).toBe(false);
  });
});
