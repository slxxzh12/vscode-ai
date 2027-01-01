// @vitest-environment happy-dom
import { describe, it, expect, vi, afterEach } from 'vitest';
import { ElMessageBox } from 'element-plus';
import { useNavicatWorkbench } from './useNavicatWorkbench';

function okJson(body: unknown) { return { ok: true, status: 200, json: async () => body }; }
const P = { id: '1', name: 'A', type: 'mysql', host: 'h', port: '3306', user: 'u', database: 'd', hasPassword: false };

afterEach(() => { vi.restoreAllMocks(); vi.unstubAllGlobals(); });

describe('useNavicatWorkbench', () => {
  it('单例', () => { expect(useNavicatWorkbench()).toBe(useNavicatWorkbench()); });

  it('onFolder 选中连接/库，pickTable 追加 SELECT', async () => {
    vi.stubGlobal('fetch', vi.fn(async (u: string) => (u === '/api/navicat/profiles' ? okJson({ items: [P] }) : okJson({}))));
    const wb = useNavicatWorkbench();
    await wb.load();
    wb.onFolder('c:1');
    expect(wb.activeId.value).toBe('1');
    wb.sql.value = 'SELECT 1';
    wb.pickTable('1', 'db1', 'users');
    expect(wb.sql.value).toBe('SELECT 1;\nSELECT * FROM `users`;');
  });

  it('选中连接记录上次连接串并持久化', async () => {
    localStorage.removeItem('devflow-navicat-last-connstr');
    vi.stubGlobal('fetch', vi.fn(async (u: string) => {
      if (u === '/api/navicat/profiles') return okJson({ items: [P] });
      if (u === '/api/navicat/connstr') return okJson({ text: 'mysql://u@h:3306/d' });
      return okJson({});
    }));
    const wb = useNavicatWorkbench();
    wb.lastConnStr.value = '';
    await wb.load();
    wb.onFolder('c:1');
    await new Promise((r) => setTimeout(r, 0));
    expect(wb.lastConnStr.value).toBe('mysql://u@h:3306/d');
    expect(localStorage.getItem('devflow-navicat-last-connstr')).toBe('mysql://u@h:3306/d');
  });

  it('onFolder 选库设置 activeDatabase 并高亮', async () => {
    vi.stubGlobal('fetch', vi.fn(async (u: string) => (u === '/api/navicat/profiles' ? okJson({ items: [P] }) : okJson({}))));
    const wb = useNavicatWorkbench();
    await wb.load();
    wb.onFolder('d:1\u0000db1');
    expect(wb.activeId.value).toBe('1');
    expect(wb.activeDatabase.value).toBe('db1');
    expect(wb.activeFolder.value).toBe('d:1\u0000db1');
  });

  it('delete 当前连接清空活动项', async () => {
    vi.spyOn(ElMessageBox, 'confirm').mockResolvedValue('confirm' as any);
    vi.stubGlobal('fetch', vi.fn(async (u: string) => (u === '/api/navicat/profiles' ? okJson({ items: [P] }) : okJson({ ok: true }))));
    const wb = useNavicatWorkbench();
    await wb.load();
    wb.onFolder('c:1');
    await wb.onRemove(P as any);
    expect(wb.activeId.value).toBe('');
  });

  it('browseFile：选中写回 form.database', async () => {
    vi.stubGlobal('fetch', vi.fn(async (u: string) => (String(u) === '/api/navicat/pick-file' ? okJson({ path: 'C:\\a\\x.db' }) : okJson({ items: [P] }))));
    const wb = useNavicatWorkbench();
    wb.openNew();
    wb.form.value = { ...wb.form.value, type: 'sqlite' };
    await wb.browseFile();
    expect(wb.form.value.database).toBe('C:\\a\\x.db');
  });

  it('browseFile：unsupported 置 dlgMsg', async () => {
    vi.stubGlobal('fetch', vi.fn(async (u: string) => (String(u) === '/api/navicat/pick-file' ? okJson({ error: 'unsupported' }) : okJson({ items: [P] }))));
    const wb = useNavicatWorkbench();
    wb.dlgMsg.value = '';
    await wb.browseFile();
    expect(wb.dlgMsg.value).not.toBe('');
  });

  it('openSqliteFile：没有则新建 sqlite 连接并选中', async () => {
    const bodies: any[] = [];
    vi.stubGlobal('fetch', vi.fn(async (u: string, init?: RequestInit) => {
      if (String(u) === '/api/navicat/profiles' && init?.method === 'POST') {
        bodies.push(JSON.parse(String(init.body)));
        return okJson({ item: { id: '9', name: 'a.db', type: 'sqlite', database: 'C:\\d\\a.db' } });
      }
      if (String(u) === '/api/navicat/profiles') return okJson({ items: [] });
      return okJson({});
    }));
    const wb = useNavicatWorkbench();
    await wb.openSqliteFile('C:\\d\\a.db', 'a.db');
    expect(bodies[0]).toMatchObject({ type: 'sqlite', database: 'C:\\d\\a.db', name: 'a.db' });
    expect(wb.activeId.value).toBe('9');
  });

  it('openSqliteFile：同路径复用不新增', async () => {
    const posts: any[] = [];
    vi.stubGlobal('fetch', vi.fn(async (u: string, init?: RequestInit) => {
      if (String(u) === '/api/navicat/profiles' && init?.method === 'POST') { posts.push(1); return okJson({ item: { id: '9' } }); }
      if (String(u) === '/api/navicat/profiles') return okJson({ items: [{ id: '9', name: 'a.db', type: 'sqlite', database: 'C:\\d\\a.db' }] });
      return okJson({});
    }));
    const wb = useNavicatWorkbench();
    await wb.openSqliteFile('C:\\d\\a.db', 'a.db');
    expect(posts).toHaveLength(0);
    expect(wb.activeId.value).toBe('9');
  });

  it('文件夹：创建/移动连接/删除（删除文件夹时清活动文件夹）', async () => {
    vi.spyOn(ElMessageBox, 'confirm').mockResolvedValue('confirm' as any);
    const calls: any[] = [];
    vi.stubGlobal('fetch', vi.fn(async (u: string, init?: RequestInit) => {
      const s = String(u);
      calls.push([s, init?.method]);
      if (s === '/api/navicat/profiles') return okJson({ items: [P] });
      if (s === '/api/navicat/folders' && (!init || !init.method)) return okJson({ items: [{ id: 'g1', name: '生产', parentId: '' }] });
      if (s === '/api/navicat/folders' && init?.method === 'POST') return okJson({ ok: true, item: { id: 'g2', name: '测试' } });
      if (s === '/api/navicat/move') return okJson({ ok: true, item: P });
      return okJson({ ok: true });
    }));
    const wb = useNavicatWorkbench();
    await wb.load();
    expect(wb.folders.value).toHaveLength(1);
    await wb.createFolder('测试', '');
    await wb.moveConnection('1', 'g1');
    wb.activeFolder.value = 'g:g1';
    await wb.removeFolder('g1');
    expect(calls.some(([u, m]) => u === '/api/navicat/folders' && m === 'POST')).toBe(true);
    expect(calls.some(([u, m]) => u === '/api/navicat/move' && m === 'POST')).toBe(true);
    expect(calls.some(([u, m]) => u.startsWith('/api/navicat/folders?id=g1') && m === 'DELETE')).toBe(true);
    expect(wb.activeFolder.value).toBe('');
  });

  it('load 完成后派发 df-refresh-tree，让左树展示已加载的磁盘/连接', async () => {
    vi.stubGlobal('fetch', vi.fn(async (u: string) => (u === '/api/navicat/profiles' ? okJson({ items: [P] }) : okJson({ items: [] }))));
    let n = 0;
    const on = () => { n++; };
    window.addEventListener('df-refresh-tree', on);
    const wb = useNavicatWorkbench();
    await wb.load();
    window.removeEventListener('df-refresh-tree', on);
    expect(n).toBeGreaterThanOrEqual(1);
  });

  it('磁盘配置：createFolder 传 kind=disk，removeFolder 删除磁盘节点', async () => {
    vi.spyOn(ElMessageBox, 'confirm').mockResolvedValue('confirm' as any);
    const bodies: any[] = [];
    const calls: any[] = [];
    vi.stubGlobal('fetch', vi.fn(async (u: string, init?: RequestInit) => {
      const s = String(u);
      calls.push([s, init?.method]);
      if (s === '/api/navicat/profiles') return okJson({ items: [P] });
      if (s === '/api/navicat/folders' && (!init || !init.method)) return okJson({ items: [{ id: 'd1', name: '本地磁盘 D:', parentId: '', kind: 'disk' }] });
      if (s === '/api/navicat/folders' && init?.method === 'POST') {
        bodies.push(JSON.parse(String(init.body)));
        return okJson({ ok: true, item: { id: 'd2', name: '本地磁盘 E:', kind: 'disk' } });
      }
      return okJson({ ok: true });
    }));
    const wb = useNavicatWorkbench();
    await wb.load();
    await wb.createFolder('本地磁盘 E:', '', 'disk');
    expect(bodies).toEqual([{ name: '本地磁盘 E:', parentId: '', kind: 'disk' }]);
    await wb.removeFolder('d1');
    expect(calls.some(([u, m]) => u === '/api/navicat/folders?id=d1' && m === 'DELETE')).toBe(true);
  });

  it('removeHistory：DELETE 并从历史列表移除', async () => {
    const calls: any[] = [];
    vi.stubGlobal('fetch', vi.fn(async (u: string, init?: RequestInit) => {
      calls.push([String(u), init?.method]);
      return okJson({ ok: true, items: [P] });
    }));
    const wb = useNavicatWorkbench();
    wb.history.value = [{ id: 'h1', sql: 'SELECT 1', createdAt: 1 } as any];
    await wb.removeHistory('h1');
    expect(calls).toContainEqual(['/api/navicat/history?id=h1', 'DELETE']);
    expect(wb.history.value).toEqual([]);
  });

  it('openExport：默认全选连接、N=30、SQL/CSV 都勾选', async () => {
    vi.stubGlobal('fetch', vi.fn(async (u: string) => (String(u) === '/api/navicat/profiles' ? okJson({ items: [P] }) : okJson({}))));
    const wb = useNavicatWorkbench();
    await wb.openExport();
    expect(wb.exportIds.value).toEqual(['1']);
    expect(wb.exportN.value).toBe(30);
    expect(wb.exportSql.value).toBe(true);
    expect(wb.exportCsv.value).toBe(true);
    expect(wb.exportDlg.value).toBe(true);
  });

  it('doExportData：启动异步导出、轮询进度并下载', async () => {
    const bodies: any[] = [];
    vi.stubGlobal('fetch', vi.fn(async (u: string, init?: RequestInit) => {
      const s = String(u);
      if (s === '/api/navicat/profiles') return okJson({ items: [P] });
      if (s === '/api/navicat/export') {
        bodies.push(JSON.parse(String(init?.body)));
        return okJson({ ok: true, jobId: 'j1' });
      }
      if (s === '/api/navicat/export/jobs/j1') {
        return okJson({ status: 'done', progress: { dbIndex: 1, dbTotal: 1, tablesDone: 2 }, errors: [], errorsCount: 0, error: '' });
      }
      if (s === '/api/navicat/export/jobs/j1/download') return { ok: true, status: 200, blob: async () => new Blob(['zip']) };
      return okJson({});
    }));
    if (!URL.createObjectURL) (URL as any).createObjectURL = () => 'blob:x';
    if (!URL.revokeObjectURL) (URL as any).revokeObjectURL = () => {};
    const create = vi.spyOn(URL, 'createObjectURL').mockReturnValue('blob:x');
    const revoke = vi.spyOn(URL, 'revokeObjectURL').mockImplementation(() => {});
    const click = vi.spyOn(HTMLAnchorElement.prototype, 'click').mockImplementation(() => {});
    const wb = useNavicatWorkbench();
    wb.exportDlg.value = true;
    wb.exportIds.value = ['1'];
    wb.exportN.value = 5;
    wb.exportSql.value = false;
    wb.exportCsv.value = true;
    wb.exportDbs.value = { '1': 'db1' };
    wb.exportOutDir.value = 'out';
    await wb.doExportData();
    expect(bodies).toEqual([{ ids: ['1'], n: 5, formats: ['csv'], databases: { '1': 'db1' }, sample: true, outDir: 'out', async: true }]);
    expect(create).toHaveBeenCalled();
    expect(revoke).toHaveBeenCalled();
    expect(click).toHaveBeenCalled();
    expect(wb.exportDlg.value).toBe(false);
  });
});
