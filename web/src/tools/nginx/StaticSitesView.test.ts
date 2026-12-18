// @vitest-environment happy-dom
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { flushPromises } from '@vue/test-utils';
import { mountC } from '../../test-utils';
import { t, locale } from '../../i18n';
import StaticSitesView from './StaticSitesView.vue';

function okJson(body: unknown) { return Promise.resolve({ ok: true, status: 200, json: () => Promise.resolve(body) } as Response); }

const STATIC = {
  id: 's', name: 'site', mode: 'path', enabled: true, listenHost: '0.0.0.0', listenPort: 0,
  pathPrefix: '/index', stripPrefix: true, staticDir: 'C:/www', sitePrefix: '/index', target: { protocol: 'http', host: '', port: 0 },
  tlsInsecure: true, headers: [], rewrites: [], capture: false,
};
const PROXY = {
  id: 'p', name: 'api', mode: 'port', enabled: true, listenHost: '127.0.0.1', listenPort: 8081,
  pathPrefix: '', stripPrefix: true, staticDir: '', target: { protocol: 'http', host: 'a.local', port: 1111 },
  tlsInsecure: true, headers: [], rewrites: [], capture: false,
};

let fetchMock: ReturnType<typeof vi.fn>;

beforeEach(() => {
  vi.restoreAllMocks();
  fetchMock = vi.fn((u: string) => {
    if (String(u) === '/api/nginx/rules') return okJson({ items: [STATIC, PROXY], status: { s: { status: 'running', error: null } }, site: { listenHost: '127.0.0.1', listenPort: 22300, defaultStaticDir: 'D:/app/demo_ppt' } });
    return okJson({});
  });
  vi.stubGlobal('fetch', fetchMock);
});

describe('StaticSitesView', () => {
  it('只展示静态网站规则并显示访问地址', async () => {
    const w = mountC(StaticSitesView);
    await flushPromises();
    const cards = w.findAll('.sscard[data-rule-id]');
    expect(cards).toHaveLength(1);
    const dir = cards[0].find('[data-field="static-dir"]').element as HTMLInputElement;
    const prefix = cards[0].find('[data-field="site-prefix"]').element as HTMLInputElement;
    expect(dir.value).toBe('C:/www');
    expect(prefix.value).toBe('/index');
    expect(cards[0].text()).toContain('http://127.0.0.1:22300/index/');
    w.unmount();
  });

  it('默认展开新建静态网站表单', async () => {
    const w = mountC(StaticSitesView);
    await flushPromises();
    const drafts = w.findAll('.sscard').filter((c) => !c.attributes('data-rule-id'));
    expect(drafts).toHaveLength(1);
    w.unmount();
  });

  it('默认静态网站名称随界面语言显示为英文', async () => {
    fetchMock.mockImplementation((u: string) => (String(u) === '/api/nginx/rules'
      ? okJson({ items: [{ ...STATIC, name: '静态网站' }], status: {}, site: { listenHost: '127.0.0.1', listenPort: 22300 } })
      : okJson({})));
    locale.value = 'en';
    try {
      const w = mountC(StaticSitesView);
      await flushPromises();
      expect(w.find('.ssname').text()).toBe('Static site');
      w.unmount();
    } finally {
      locale.value = 'zh-CN';
    }
  });

  it('新建静态网站默认前缀为 /void，根目录留空（由内置 demo_ppt 动态提供）', async () => {
    const w = mountC(StaticSitesView);
    await flushPromises();
    const card = w.find('.sscard');
    expect((card.find('[data-field="site-prefix"]').element as HTMLInputElement).value).toBe('/void');
    expect((card.find('[data-field="static-dir"]').element as HTMLInputElement).value).toBe('');
    w.unmount();
  });

  it('已占用 /void 前缀时新静态网站依次使用 /void2', async () => {
    fetchMock.mockImplementation((u: string) => (String(u) === '/api/nginx/rules'
      ? okJson({ items: [{ ...STATIC, sitePrefix: '/void' }], status: {}, site: { listenHost: '127.0.0.1', listenPort: 22300 } })
      : okJson({})));
    const w = mountC(StaticSitesView);
    await flushPromises();
    const draft = w.findAll('.sscard').find((c) => !c.attributes('data-rule-id'));
    expect(draft).toBeTruthy();
    expect((draft!.find('[data-field="site-prefix"]').element as HTMLInputElement).value).toBe('/void2');
    w.unmount();
  });

  it('恢复默认目录显示 demo_ppt 路径，保存时提交空目录', async () => {
    fetchMock.mockImplementation((u: string, opt?: RequestInit) => {
      if (String(u) === '/api/nginx/rules') {
        if (opt?.method === 'POST') {
          const body = JSON.parse(String(opt.body || '{}'));
          return okJson({ ok: true, item: { ...STATIC, ...body, id: 'n1' } });
        }
        return okJson({ items: [STATIC, PROXY], status: {}, site: { listenHost: '127.0.0.1', listenPort: 22300, defaultStaticDir: 'D:/app/demo_ppt' } });
      }
      return okJson({});
    });
    const w = mountC(StaticSitesView);
    await flushPromises();
    const card = w.find('.sscard');
    const restore = card.findAll('.ssrow .ssbtn').find((b) => b.text() === t('static_site.restore_default_dir'));
    expect(restore).toBeTruthy();
    await restore!.trigger('click');
    expect((card.find('[data-field="static-dir"]').element as HTMLInputElement).value).toBe('D:/app/demo_ppt');
    const saveBtn = card.findAll('.ssactions .ssbtn')[0];
    await saveBtn.trigger('click');
    await flushPromises();
    const post = fetchMock.mock.calls.find((c) => (c[1] as RequestInit | undefined)?.method === 'POST');
    expect(post).toBeTruthy();
    const payload = JSON.parse(String((post![1] as RequestInit).body));
    expect(payload.staticDir).toBe('');
    expect(payload.defaultStatic).toBe(true);
    w.unmount();
  });

  it('未选择目录时不提交保存', async () => {
    const w = mountC(StaticSitesView);
    await flushPromises();
    const card = w.find('.sscard');
    expect(card.exists()).toBe(true);
    const saveBtn = card.findAll('.ssactions .ssbtn')[0];
    await saveBtn.trigger('click');
    await flushPromises();
    expect(card.text()).toContain(t('static_site.pick_first'));
    const posts = fetchMock.mock.calls.filter((c) => (c[1] as RequestInit | undefined)?.method === 'POST');
    expect(posts).toHaveLength(0);
    w.unmount();
  });
});
