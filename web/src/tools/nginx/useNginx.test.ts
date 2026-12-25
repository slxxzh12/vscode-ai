import { describe, it, expect, vi, beforeEach } from 'vitest';
import { useNginx, emptyRule, deepseekFlashRule, type NginxRule } from './useNginx';

function okJson(body: unknown) { return Promise.resolve({ ok: true, status: 200, json: () => Promise.resolve(body) } as Response); }

beforeEach(() => { vi.restoreAllMocks(); vi.unstubAllGlobals(); });

describe('useNginx', () => {
  it('默认监听 22224，且新建规则与样例默认启用', () => {
    expect(emptyRule().listenPort).toBe(22224);
    expect(emptyRule().enabled).toBe(true);
    expect(emptyRule().preserveHost).toBe(true);
    expect(deepseekFlashRule().listenPort).toBe(22224);
    expect(deepseekFlashRule().enabled).toBe(true);
    expect(deepseekFlashRule().tlsInsecure).toBe(true);
    expect(deepseekFlashRule().rewrites).toEqual([{ from: '/rest/v1', to: '/v1' }, { from: '/v2', to: '/v1' }]);
  });

  it('load 读取规则与状态', async () => {
    const calls: string[] = [];
    vi.stubGlobal('fetch', vi.fn((u: string) => { calls.push(String(u)); return okJson({ items: [{ id: '1', name: 'a' }], status: { '1': { status: 'running' } } }); }));
    const api = useNginx();
    await api.load();
    expect(calls[0]).toBe('/api/nginx/rules');
    expect(api.rules.value.length).toBe(1);
    expect(api.status.value['1'].status).toBe('running');
  });

  it('save：无 id 用 POST，有 id 用 PATCH', async () => {
    const methods: string[] = [];
    vi.stubGlobal('fetch', vi.fn((_u: string, init?: RequestInit) => { if (init?.method) methods.push(String(init.method)); return okJson({ ok: true, item: { id: '1' } }); }));
    const api = useNginx();
    await api.save({ name: 'a' } as NginxRule);
    await api.save({ id: '1', name: 'a' } as NginxRule);
    expect(methods).toEqual(['POST', 'PATCH']);
  });

  it('capture 详情读取', async () => {
    const urls: string[] = [];
    vi.stubGlobal('fetch', vi.fn((u: string) => { urls.push(String(u)); return okJson({ item: { record: { id: 'c1' } } }); }));
    const api = useNginx();
    const rec = await api.capture('r1', 'c1');
    expect(urls[0]).toBe('/api/nginx/captures/r1/c1');
    expect(rec.record.id).toBe('c1');
  });

  it('exportRules 下载 JSON 并返回文件名', async () => {
    const anchor = { href: '', download: '', clicks: 0, click() { this.clicks += 1; } };
    vi.stubGlobal('document', { createElement: () => anchor });
    const res = {
      ok: true,
      status: 200,
      text: () => Promise.resolve('{"items":[]}'),
      headers: { get: (k: string) => (k.toLowerCase() === 'content-disposition' ? 'attachment; filename="nginx-rules-20260101-120000.json"' : null) },
    } as unknown as Response;
    const urls: string[] = [];
    vi.stubGlobal('fetch', vi.fn((u: string) => { urls.push(String(u)); return Promise.resolve(res); }));
    const api = useNginx();
    const name = await api.exportRules();
    expect(urls[0]).toBe('/api/nginx/export');
    expect(name).toBe('nginx-rules-20260101-120000.json');
    expect(anchor.download).toBe('nginx-rules-20260101-120000.json');
    expect(anchor.clicks).toBe(1);
  });

  it('importRules：POST 提交整份 JSON 并返回条数', async () => {
    const calls: Array<{ url: string; method?: string; body?: string }> = [];
    vi.stubGlobal('fetch', vi.fn((u: string, init?: RequestInit) => {
      calls.push({ url: String(u), method: init?.method, body: init?.body ? String(init.body) : undefined });
      return okJson({ ok: true, count: 2 });
    }));
    const api = useNginx();
    const r = await api.importRules({ items: [{ name: 'a' }] });
    expect(r.count).toBe(2);
    expect(calls[0].url).toBe('/api/nginx/import');
    expect(calls[0].method).toBe('POST');
    expect(JSON.parse(calls[0].body || '{}')).toEqual({ items: [{ name: 'a' }] });
  });

  it('importRules：服务端拒绝时抛出带明细的错误', async () => {
    vi.stubGlobal('fetch', vi.fn(() => Promise.resolve({
      ok: false, status: 400, json: () => Promise.resolve({ error: 'bad-request', message: 'rule[0]: bad listen port' }),
    } as Response)));
    const api = useNginx();
    await expect(api.importRules({ items: [{}] })).rejects.toThrow('rule[0]: bad listen port');
  });
});
