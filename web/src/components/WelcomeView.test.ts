// @vitest-environment happy-dom
import { describe, it, expect, vi, afterEach } from 'vitest';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { flushPromises } from '@vue/test-utils';
import { mountC } from '../test-utils';
import WelcomeView from './WelcomeView.vue';
import { MINI_TOOLS } from '../tools/catalog';
import { DESKTOP_URL } from '../marketApps';

function mount() { return mountC(WelcomeView); }

afterEach(() => { vi.restoreAllMocks(); });

describe('WelcomeView', () => {
  it('首页展示静态网站展示入口并按站点端口拼接访问地址', async () => {
    vi.stubGlobal('fetch', vi.fn(() => Promise.resolve({ ok: true, json: () => Promise.resolve({ items: [{ name: 'demo_ppt', staticDir: 'C:/demo', sitePrefix: '/void', enabled: true }], site: { listenHost: '127.0.0.1', listenPort: 22345, defaultStaticDir: 'C:/app/demo_ppt' } }) })));
    const w = mount();
    await flushPromises();
    const btn = w.find('.wstatic');
    expect(btn.exists()).toBe(true);
    expect(btn.text()).toContain('http://127.0.0.1:22345/void/');
    expect(w.find('.wdemopath').exists()).toBe(false);
    w.unmount();
  });
  it('静态网站目录缺失（状态 error）时回退到当前包 demo_ppt 默认 /void 地址', async () => {
    vi.stubGlobal('fetch', vi.fn(() => Promise.resolve({ ok: true, json: () => Promise.resolve({
      items: [{ id: 'bad', name: '静态网站', staticDir: 'C:/missing', sitePrefix: '', enabled: true }],
      status: { bad: { status: 'error', error: 'bad-static-dir' } },
      site: { listenHost: '127.0.0.1', listenPort: 22345 },
    }) })));
    const w = mount();
    await flushPromises();
    const btn = w.find('.wstatic');
    expect(btn.text()).toContain('http://127.0.0.1:22345/void/');
    w.unmount();
  });
  it('未配置静态网站时默认展示当前包 demo_ppt 的 /void 地址', async () => {
    vi.stubGlobal('fetch', vi.fn(() => Promise.resolve({ ok: true, json: () => Promise.resolve({ items: [], site: { listenHost: '0.0.0.0', listenPort: 22345 } }) })));
    const w = mount();
    await flushPromises();
    const btn = w.find('.wstatic');
    expect(btn.text()).toContain(`http://${location.hostname}:22345/void/`);
    w.unmount();
  });
  it('黑洞图标链接到 Gitee issue 提交页面', () => {
    const w = mount();
    const link = w.find('.wlogo-link');
    expect(link.exists()).toBe(true);
    expect(link.attributes('href')).toBe('https://gitee.com/slxxzh12/vscode-ai/issues');
    expect(link.attributes('target')).toBe('_blank');
    w.unmount();
  });
  it('渲染主按钮与工具卡片', () => {
    const w = mount();
    expect(w.find('.wprimary').exists()).toBe(true);
    expect(w.findAll('.tcard')).toHaveLength(MINI_TOOLS.length);
  });

  it('首页提供桌面端（Windows）下载地址入口', () => {
    const w = mount();
    const link = w.find('.wdl');
    expect(link.exists()).toBe(true);
    expect(link.attributes('href')).toBe(DESKTOP_URL);
    expect(link.attributes('target')).toBe('_blank');
    expect(link.text()).toContain(DESKTOP_URL);
    w.unmount();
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

  it('右侧最近会话默认展示 11 个，加载更多每次再加 20 个', async () => {
    const sessions = Array.from({ length: 35 }, (_, i) => ({
      id: `s${i}`, name: `会话${i}`, updatedAt: 1000 + i, running: false, cwd: 'D:/work/a',
    }));
    const w = mountC(WelcomeView, { props: { sessions } });
    expect(w.findAll('.wrrow')).toHaveLength(11);
    await w.find('.wrmore').trigger('click');
    expect(w.findAll('.wrrow')).toHaveLength(31);
    await w.find('.wrmore').trigger('click');
    expect(w.findAll('.wrrow')).toHaveLength(35);
    await w.find('.wrmore').trigger('click');
    expect(w.emitted('open-all-sessions')).toHaveLength(1);
  });

  it('右侧最近会话完整展示路径，不省略', () => {
    const cwd = 'D:\\work\\very\\long\\repo\\alpha';
    const w = mountC(WelcomeView, { props: { sessions: [{ id: 's1', name: '会话一', updatedAt: Date.now(), running: false, cwd }] } });
    expect(w.find('.wrcwd').text()).toBe(cwd);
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

  it('首页背景先写纯色兜底，避免旧浏览器不支持 color-mix 时透出黑色终端', () => {
    const css = readFileSync(resolve(process.cwd(), 'src/components/WelcomeView.vue'), 'utf8');
    expect(css).toMatch(/\.welcome \{[^}]*background: var\(--bg1\); background: radial-gradient/);
    expect(css).toMatch(/\.wrecent \{[^}]*background: var\(--bg1\); background: linear-gradient/);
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
