// @vitest-environment happy-dom
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { flushPromises } from '@vue/test-utils';
import ElementPlus from 'element-plus';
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

  it('静态网站卡片名称与访问地址可直接点击跳转', async () => {
    const w = mountC(StaticSitesView);
    await flushPromises();
    const card = w.find('.sscard[data-rule-id]');
    const nameLink = card.find('a.ssname');
    expect(nameLink.exists()).toBe(true);
    expect(nameLink.attributes('href')).toBe('http://127.0.0.1:22300/index/');
    expect(nameLink.attributes('target')).toBe('_blank');
    const urlLink = card.find('a.ssurllink');
    expect(urlLink.exists()).toBe(true);
    expect(urlLink.attributes('href')).toBe('http://127.0.0.1:22300/index/');
    expect(urlLink.text()).toBe('http://127.0.0.1:22300/index/');
    w.unmount();
  });

  it('上传记录路径为可点击链接并拼出站点地址', async () => {
    fetchMock.mockImplementation((u: string) => {
      const s = String(u);
      if (s === '/api/nginx/rules') return okJson({ items: [STATIC, PROXY], status: {}, site: { listenHost: '127.0.0.1', listenPort: 22300, defaultStaticDir: 'D:/app/demo_ppt' } });
      if (s.startsWith('/api/static-upload/records')) return okJson({ items: [{ id: 'r1', ts: 1000, fileName: 'web.zip', size: 10, path: 'sub/index.html', sitePrefix: '/index', files: 1 }] });
      return okJson({});
    });
    const w = mountC(StaticSitesView, { global: { plugins: [ElementPlus] } });
    await flushPromises();
    const link = w.find('a.urpathlink');
    expect(link.exists()).toBe(true);
    expect(link.attributes('href')).toBe('http://127.0.0.1:22300/index/sub/index.html');
    expect(link.attributes('target')).toBe('_blank');
    expect(link.text()).toBe('/index/sub/index.html');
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

  it('新建静态网站默认前缀为 /void，根目录直接展示默认 demo_ppt 路径', async () => {
    const w = mountC(StaticSitesView);
    await flushPromises();
    const card = w.find('.sscard');
    expect((card.find('[data-field="site-prefix"]').element as HTMLInputElement).value).toBe('/void');
    expect((card.find('[data-field="static-dir"]').element as HTMLInputElement).value).toBe('D:/app/demo_ppt');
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

  it('根目录直接展示默认 demo_ppt 路径，保存时清空 staticDir 并标记默认目录', async () => {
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
    const draft = w.findAll('.sscard').find((c) => !c.attributes('data-rule-id'))!;
    expect((draft.find('[data-field="static-dir"]').element as HTMLInputElement).value).toBe('D:/app/demo_ppt');
    const saveBtn = draft.findAll('.ssactions .ssbtn')[0];
    await saveBtn.trigger('click');
    await flushPromises();
    const post = fetchMock.mock.calls.find((c) => (c[1] as RequestInit | undefined)?.method === 'POST');
    expect(post).toBeTruthy();
    const payload = JSON.parse(String((post![1] as RequestInit).body));
    expect(payload.staticDir).toBe('');
    expect(payload.defaultStatic).toBe(true);
    w.unmount();
  });

  it('没有默认目录且未选择目录时不提交保存', async () => {
    fetchMock.mockImplementation((u: string) => (String(u) === '/api/nginx/rules'
      ? okJson({ items: [STATIC, PROXY], status: {}, site: { listenHost: '127.0.0.1', listenPort: 22300 } })
      : okJson({})));
    const w = mountC(StaticSitesView);
    await flushPromises();
    const draft = w.findAll('.sscard').find((c) => !c.attributes('data-rule-id'))!;
    expect(draft.exists()).toBe(true);
    const saveBtn = draft.findAll('.ssactions .ssbtn')[0];
    await saveBtn.trigger('click');
    await flushPromises();
    expect(draft.text()).toContain(t('static_site.pick_first'));
    const posts = fetchMock.mock.calls.filter((c) => (c[1] as RequestInit | undefined)?.method === 'POST');
    expect(posts).toHaveLength(0);
    w.unmount();
  });

  it('点击上传并解压弹出对话框，选择根目录并上传 zip', async () => {
    fetchMock.mockImplementation((u: string, opt?: RequestInit) => {
      const s = String(u);
      if (s === '/api/nginx/rules') return okJson({ items: [STATIC, PROXY], status: {}, site: { listenHost: '127.0.0.1', listenPort: 22300, defaultStaticDir: 'D:/app/demo_ppt' } });
      if (s.startsWith('/api/static-upload/records')) return okJson({ items: [] });
      if (s === '/api/static-upload' && opt?.method === 'POST') return okJson({ ok: true, record: { fileName: 'web.zip', path: '', sitePrefix: '/index', files: 2 } });
      return okJson({});
    });
    const w = mountC(StaticSitesView, {
      global: {
        plugins: [ElementPlus],
        stubs: {
          teleport: true,
          ElSelect: { template: '<div class="sel-stub"><slot /></div>' },
          ElOption: { props: ['label', 'value'], template: '<span class="opt-stub">{{ label }}</span>' },
        },
      },
    });
    await flushPromises();
    expect(w.find('input[type="file"]').exists()).toBe(false);
    await w.find('[data-action="open-upload-dialog"]').trigger('click');
    await flushPromises();
    expect(w.text()).toContain(t('static_upload.dialog_title'));
    expect(w.text()).toContain('site · /index');
    expect(w.find('.urroot-hint').text()).toBe('C:/www');
    expect(w.find('[data-action="restore-default-root"]').exists()).toBe(true);
    const input = w.find('input[type="file"]');
    expect(input.exists()).toBe(true);
    const file = new File(['zip'], 'web.zip', { type: 'application/zip' });
    Object.defineProperty(input.element, 'files', { value: [file], configurable: true });
    await input.trigger('change');
    await w.find('[data-action="upload-zip"]').trigger('click');
    await flushPromises();
    const post = fetchMock.mock.calls.find((c) => String(c[0]) === '/api/static-upload' && (c[1] as RequestInit | undefined)?.method === 'POST');
    expect(post).toBeTruthy();
    const fd = (post![1] as RequestInit).body as FormData;
    expect(fd.get('site')).toBe('s');
    expect(fd.get('file')).toBeTruthy();
    w.unmount();
  });

  it('自定义根目录后可点击恢复默认目录回显默认路径', async () => {
    const w = mountC(StaticSitesView);
    await flushPromises();
    const card = w.find('.sscard[data-rule-id]');
    const input = card.find('[data-field="static-dir"]');
    const restore = card.find('[data-action="restore-default-dir"]');
    await input.setValue('C:/custom');
    expect((input.element as HTMLInputElement).value).toBe('C:/custom');
    expect(restore.text()).toBe(t('static_site.restore_default_dir'));
    expect(restore.attributes('disabled')).toBeUndefined();
    await restore.trigger('click');
    expect((card.find('[data-field="static-dir"]').element as HTMLInputElement).value).toBe('D:/app/demo_ppt');
    expect(restore.attributes('disabled')).toBeDefined();
    w.unmount();
  });
});
