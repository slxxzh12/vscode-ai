// @vitest-environment happy-dom
import { describe, it, expect, vi, afterEach } from 'vitest';
import { useNavicat, quoteIdent } from './useNavicat';

function okJson(body: unknown) { return { ok: true, status: 200, json: async () => body }; }
function errJson(status: number, body: unknown) { return { ok: false, status, json: async () => body }; }

afterEach(() => vi.unstubAllGlobals());

const PROFILE = { name: 'A', type: 'mysql', host: 'h', port: '3306', user: 'u', database: 'd', password: 'p' };

describe('useNavicat', () => {
  it('load 拉取 items', async () => {
    vi.stubGlobal('fetch', vi.fn(async () => okJson({ items: [{ id: '1', name: 'A' }] })));
    const s = useNavicat();
    await s.load();
    expect(s.profiles.value).toHaveLength(1);
  });

  it('save：无 id 走 POST，有 id 走 PATCH', async () => {
    const calls: any[] = [];
    vi.stubGlobal('fetch', vi.fn(async (u: string, init?: RequestInit) => {
      calls.push([String(u), init?.method]);
      return okJson({ ok: true, item: { id: '1', name: 'A' } });
    }));
    const s = useNavicat();
    await s.save({ ...PROFILE } as any);
    await s.save({ ...PROFILE, id: '1' } as any);
    expect(calls.find((c) => c[1] === 'POST')).toEqual(['/api/navicat/profiles', 'POST']);
    expect(calls.find((c) => c[1] === 'PATCH')).toEqual(['/api/navicat/profiles', 'PATCH']);
  });

  it('exec：needConfirm 透出，确认后返回结果', async () => {
    vi.stubGlobal('fetch', vi.fn(async (u: string, init?: RequestInit) => {
      const b = init?.body ? JSON.parse(String(init.body)) : {};
      if (b.confirm) return okJson({ ok: true, result: { columns: ['a'], rows: [[1]], affected: null, truncated: false, durationMs: 2 } });
      return okJson({ needConfirm: true, kind: 'write' });
    }));
    const s = useNavicat();
    const a = await s.exec('1', 'INSERT INTO t VALUES (1)');
    expect(a.needConfirm).toBe(true);
    const b = await s.exec('1', 'INSERT INTO t VALUES (1)', '', true);
    expect(b.result?.rows).toEqual([[1]]);
  });

  it('exec：database 写入请求体', async () => {
    const bodies: any[] = [];
    vi.stubGlobal('fetch', vi.fn(async (_u: string, init?: RequestInit) => {
      bodies.push(init?.body ? JSON.parse(String(init.body)) : {});
      return okJson({ ok: true, result: { columns: [], rows: [], affected: 1, truncated: false, durationMs: 1 } });
    }));
    const s = useNavicat();
    await s.exec('1', 'SELECT 1', 'db2');
    expect(bodies[0].database).toBe('db2');
  });

  it('listDatabases / listTables 打 schema 端点', async () => {
    const urls: string[] = [];
    vi.stubGlobal('fetch', vi.fn(async (u: string) => {
      urls.push(String(u));
      if (String(u).startsWith('/api/navicat/schema/databases')) return okJson({ items: ['db1'] });
      return okJson({ items: ['t1'] });
    }));
    const s = useNavicat();
    expect(await s.listDatabases('1')).toEqual(['db1']);
    expect(await s.listTables('1', 'db2')).toEqual(['t1']);
    expect(urls[0]).toBe('/api/navicat/schema/databases?id=1');
    expect(urls[1]).toBe('/api/navicat/schema/tables?id=1&database=db2');
  });

  it('quoteIdent：mysql 反引号，pg/sqlite 双引号并转义', () => {
    expect(quoteIdent('mysql', 'a`b')).toBe('`a``b`');
    expect(quoteIdent('postgres', 'a"b')).toBe('"a""b"');
    expect(quoteIdent('sqlite', 'users')).toBe('"users"');
  });

  it('exec：失败抛 message', async () => {
    vi.stubGlobal('fetch', vi.fn(async () => errJson(504, { error: 'timeout', message: '执行超时' })));
    const s = useNavicat();
    await expect(s.exec('1', 'SELECT 1')).rejects.toThrow('执行超时');
  });

  it('pickFile 打 pick-file 端点', async () => {
    const urls: string[] = [];
    vi.stubGlobal('fetch', vi.fn(async (u: string) => { urls.push(String(u)); return okJson({ path: 'C:\\a\\x.db' }); }));
    const s = useNavicat();
    expect(await s.pickFile()).toEqual({ path: 'C:\\a\\x.db' });
    expect(urls[0]).toBe('/api/navicat/pick-file');
  });

  it('removeHistory：DELETE history 并从本地列表移除', async () => {
    const calls: any[] = [];
    vi.stubGlobal('fetch', vi.fn(async (u: string, init?: RequestInit) => {
      calls.push([String(u), init?.method]);
      if (String(u) === '/api/navicat/history' && (!init || !init.method)) {
        return okJson({ items: [{ id: 'h1', sql: 'SELECT 1', createdAt: 1 }, { id: 'h2', sql: 'SELECT 2', createdAt: 2 }] });
      }
      return okJson({ ok: true });
    }));
    const s = useNavicat();
    await s.loadHistory();
    await s.removeHistory('h1');
    expect(calls).toContainEqual(['/api/navicat/history?id=h1', 'DELETE']);
    expect(s.history.value.map((x) => x.id)).toEqual(['h2']);
  });

  it('createFolder：透传 kind（磁盘节点）', async () => {
    const bodies: any[] = [];
    vi.stubGlobal('fetch', vi.fn(async (u: string, init?: RequestInit) => {
      const s = String(u);
      if (s === '/api/navicat/folders' && init?.method === 'POST') {
        bodies.push(JSON.parse(String(init.body)));
        return okJson({ ok: true, item: { id: 'g1', name: '本地磁盘 D:', kind: 'disk' } });
      }
      return okJson({ items: [] });
    }));
    const s = useNavicat();
    await s.createFolder('本地磁盘 D:', '', 'disk');
    await s.createFolder('普通分组', '');
    expect(bodies[0]).toEqual({ name: '本地磁盘 D:', parentId: '', kind: 'disk' });
    expect(bodies[1]).toEqual({ name: '普通分组', parentId: '', kind: 'folder' });
  });

  it('reveal/connstr/exportNcx 打对应端点', async () => {
    const urls: string[] = [];
    vi.stubGlobal('fetch', vi.fn(async (u: string) => {
      urls.push(String(u));
      if (String(u).endsWith('/reveal')) return okJson({ password: 'p' });
      if (String(u).endsWith('/connstr')) return okJson({ text: 'mysql://u@h/d' });
      return okJson({ xml: '<Connections/>' });
    }));
    const s = useNavicat();
    expect(await s.reveal('1')).toBe('p');
    expect(await s.connstr('1', true)).toBe('mysql://u@h/d');
    expect(await s.exportNcx(['1'])).toContain('Connections');
    expect(urls).toEqual(['/api/navicat/reveal', '/api/navicat/connstr', '/api/navicat/ncx']);
  });
});
