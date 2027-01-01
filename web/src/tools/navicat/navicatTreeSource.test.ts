import { describe, it, expect, vi } from 'vitest';
import { navicatTreeSource } from './navicatTreeSource';
import { t } from '../../i18n';
import type { NavicatProfile } from './useNavicat';
import type { SearchEvent } from '../../tree/treeSource';

const MYSQL: NavicatProfile = { id: '1', name: 'Alpha', type: 'mysql', host: 'h', port: '3306', user: 'u', database: '' };
const SQLITE: NavicatProfile = { id: '2', name: 'Sqlite', type: 'sqlite', host: '', port: '', user: '', database: 'f.db' };

function make(over: Record<string, unknown> = {}) {
  const picked: string[] = [];
  const opened: string[] = [];
  const src = navicatTreeSource({
    profiles: () => [MYSQL, SQLITE],
    profileById: (id) => [MYSQL, SQLITE].find((p) => p.id === id) || null,
    databases: vi.fn(async () => ['db1']),
    tables: vi.fn(async () => ['users', 'orders']),
    openConnection: (id) => opened.push(`c:${id}`),
    openDatabase: (id, db) => opened.push(`d:${id}:${db}`),
    pickTable: (id, db, table) => picked.push(`${id}:${db}:${table}`),
    renameConnection: vi.fn(async () => {}),
    removeConnection: vi.fn(async () => {}),
    ...over,
  });
  return { src, picked, opened };
}

describe('navicatTreeSource', () => {
  it('连接为 dir；mysql 展开为库 dir，库展开为表 item；sqlite 直接表', async () => {
    const { src } = make();
    const roots = await src.loadChildren('');
    expect(roots.map((n) => [n.key, n.kind, n.elIcon])).toEqual([
      ['c:1', 'dir', 'Coin'], ['c:2', 'dir', 'Coin'],
    ]);
    expect(await src.loadChildren('c:1')).toEqual([
      { key: 'h:1', name: t('nv.queries'), kind: 'dir', elIcon: 'Clock' },
      { key: 'd:1\u0000db1', name: 'db1', kind: 'dir', elIcon: 'Collection' },
    ]);
    expect(await src.loadChildren('d:1\u0000db1')).toEqual([
      { key: 't:1\u0000db1\u0000users', name: 'users', kind: 'item', elIcon: 'Grid' },
      { key: 't:1\u0000db1\u0000orders', name: 'orders', kind: 'item', elIcon: 'Grid' },
    ]);
    expect(await src.loadChildren('c:2')).toEqual([
      { key: 'h:2', name: t('nv.queries'), kind: 'dir', elIcon: 'Clock' },
      { key: 't:2\u0000f.db\u0000users', name: 'users', kind: 'item', elIcon: 'Grid' },
      { key: 't:2\u0000f.db\u0000orders', name: 'orders', kind: 'item', elIcon: 'Grid' },
    ]);
  });

  it('文件夹：根节点先列文件夹，文件夹内列子文件夹与该组连接', async () => {
    const F1 = { id: 'g1', name: '生产', parentId: '' };
    const F2 = { id: 'g2', name: '只读', parentId: 'g1' };
    const P1: NavicatProfile = { ...MYSQL, id: '1', folderId: 'g1' };
    const P2: NavicatProfile = { ...SQLITE, id: '2', folderId: '' };
    const { src } = make({
      profiles: () => [P1, P2],
      profileById: (id: string) => [P1, P2].find((p) => p.id === id) || null,
      folders: () => [F1, F2],
    });
    const roots = await src.loadChildren('');
    expect(roots.map((n) => [n.key, n.kind, n.elIcon])).toEqual([
      ['g:g1', 'dir', 'Folder'],
      ['c:2', 'dir', 'Coin'],
    ]);
    const children = await src.loadChildren('g:g1');
    expect(children.map((n) => [n.key, n.elIcon])).toEqual([
      ['g:g2', 'Folder'],
      ['c:1', 'Coin'],
    ]);
  });

  it('文件夹：创建/重命名/删除/移动连接', async () => {
    const created: any[] = [];
    const renamed: any[] = [];
    const removed: any[] = [];
    const moved: any[] = [];
    const F1 = { id: 'g1', name: '生产', parentId: '' };
    const { src } = make({
      folders: () => [F1],
      createFolder: async (name: string, parentId: string) => { created.push([name, parentId]); },
      renameFolder: async (id: string, name: string) => { renamed.push([id, name]); },
      removeFolder: async (id: string) => { removed.push(id); },
      moveConnection: async (id: string, folderId: string) => { moved.push([id, folderId]); },
    });
    await src.createFolder!('', '新分组');
    await src.createFolder!('g:g1', '子组');
    await src.rename!({ key: 'g:g1', name: '生产', kind: 'dir' }, '生产环境');
    await src.remove!({ key: 'g:g1', name: '生产', kind: 'dir' });
    await src.move!({ key: 'c:1', name: 'Alpha', kind: 'dir' }, 'g:g1');
    await src.move!({ key: 'c:1', name: 'Alpha', kind: 'dir' }, '');
    expect(created).toEqual([['新分组', ''], ['子组', 'g1']]);
    expect(renamed).toEqual([['g1', '生产环境']]);
    expect(removed).toEqual(['g1']);
    expect(moved).toEqual([['1', 'g1'], ['1', '']]);
    expect(src.canDrag!({ key: 'c:1', name: 'Alpha', kind: 'dir' })).toBe(true);
    expect(src.canDrag!({ key: 'g:g1', name: '生产', kind: 'dir' })).toBe(false);
  });

  it('每个连接下都有「查询语句」目录（最近一天/一周/一月/全部），按连接过滤且可删除', async () => {
    const now = Date.now();
    const H = (id: string, sql: string, agoMs: number, profileId: string, extra: Record<string, unknown> = {}) => ({ id, sql, profileId, createdAt: now - agoMs, ...extra });
    const history = [
      H('q1', 'SELECT 1', 60 * 60 * 1000, '1', { profileName: 'Alpha', database: 'db1' }),
      H('q2', 'SELECT 2', 3 * 24 * 60 * 60 * 1000, '1', { profileName: 'Alpha' }),
      H('q3', '  SELECT\n  *  FROM t  ', 10 * 24 * 60 * 60 * 1000, '2', { profileName: 'Sqlite', database: 'app' }),
      H('q4', 'SELECT 4', 40 * 24 * 60 * 60 * 1000, '1', { profileName: 'Alpha' }),
    ];
    const opened: string[] = [];
    const removed: string[] = [];
    const { src } = make({
      history: () => history,
      openHistory: (id: string) => opened.push(id),
      removeHistory: async (id: string) => { removed.push(id); },
    });
    const roots = await src.loadChildren('');
    expect(roots.map((n) => [n.key, n.name])).toEqual([['c:1', 'Alpha'], ['c:2', 'Sqlite']]);
    expect(roots[0].highlight).toBe('green');
    const conn1 = await src.loadChildren('c:1');
    expect(conn1[0]).toEqual({ key: 'h:1', name: t('nv.queries'), kind: 'dir', elIcon: 'Clock' });
    expect(await src.loadChildren('h:1')).toEqual([
      { key: 'hr:1\u0000day', name: t('nv.range_day'), kind: 'dir', elIcon: 'Clock' },
      { key: 'hr:1\u0000week', name: t('nv.range_week'), kind: 'dir', elIcon: 'Clock' },
      { key: 'hr:1\u0000month', name: t('nv.range_month'), kind: 'dir', elIcon: 'Clock' },
      { key: 'hr:1\u0000all', name: t('nv.range_all'), kind: 'dir', elIcon: 'Clock' },
    ]);
    expect((await src.loadChildren('hr:1\u0000day')).map((n) => n.key)).toEqual(['q:q1']);
    expect((await src.loadChildren('hr:1\u0000week')).map((n) => n.key)).toEqual(['q:q1', 'q:q2']);
    const month = await src.loadChildren('hr:1\u0000month');
    expect(month.map((n) => [n.key, n.name])).toEqual([
      ['q:q1', '[db1] SELECT 1'],
      ['q:q2', 'SELECT 2'],
    ]);
    expect(month[0].time).toBeTruthy();
    expect((await src.loadChildren('hr:1\u0000all')).map((n) => n.key)).toEqual(['q:q1', 'q:q2', 'q:q4']);
    expect((await src.loadChildren('hr:2\u0000all')).map((n) => [n.key, n.name])).toEqual([
      ['q:q3', '[app] SELECT * FROM t'],
    ]);
    src.open(month[0]);
    expect(opened).toEqual(['q1']);
    await src.remove!({ key: 'q:q1', name: '[db1] SELECT 1', kind: 'item' });
    expect(removed).toEqual(['q1']);
    expect(src.singleGroup!({ key: 'c:1', name: 'Alpha', kind: 'dir' })).toBe('navicat-connection');
    expect(src.singleGroup!({ key: 'h:1', name: 'x', kind: 'dir' })).toBe('');
  });

  it('磁盘节点：kind=disk 用 HardDisk 图标，其下可列连接', async () => {
    const D = { id: 'd1', name: '本地磁盘 D:', parentId: '', kind: 'disk' as const };
    const F = { id: 'g1', name: '普通分组', parentId: '' };
    const P1: NavicatProfile = { ...MYSQL, id: '1', folderId: 'd1' };
    const { src } = make({
      profiles: () => [P1],
      profileById: (id: string) => (id === '1' ? P1 : null),
      folders: () => [D, F],
    });
    const roots = await src.loadChildren('');
    expect(roots.map((n) => [n.key, n.name, n.elIcon])).toEqual([
      ['g:d1', '本地磁盘 D:', 'HardDisk'],
      ['g:g1', '普通分组', 'Folder'],
    ]);
    const children = await src.loadChildren('g:d1');
    expect(children.map((n) => [n.key, n.elIcon])).toEqual([['c:1', 'Coin']]);
  });

  it('连接指定了数据库时只展示该库，不再查询全部库', async () => {
    const BOUND: NavicatProfile = { id: '3', name: 'Bound', type: 'mysql', host: 'h', port: '3306', user: 'u', database: 'only' };
    const databases = vi.fn(async () => ['a', 'b']);
    const { src } = make({ profiles: () => [BOUND], profileById: (id: string) => (id === '3' ? BOUND : null), databases });
    expect(await src.loadChildren('c:3')).toEqual([
      { key: 'h:3', name: t('nv.queries'), kind: 'dir', elIcon: 'Clock' },
      { key: 'd:3\u0000only', name: 'only', kind: 'dir', elIcon: 'Collection' },
    ]);
    expect(databases).not.toHaveBeenCalled();
  });

  it('open 表 → pickTable；search/openHit → 选中连接', async () => {
    const { src, picked, opened } = make();
    src.open({ key: 't:1\u0000db1\u0000users', name: 'users', kind: 'item' });
    expect(picked).toEqual(['1:db1:users']);
    const events: SearchEvent[] = [];
    for await (const ev of src.search!('alp', { caseSensitive: false, name: true, content: false, all: false })) events.push(ev);
    expect(events.flatMap((e) => (e.type === 'name' ? e.hits.map((h) => h.path) : []))).toEqual(['c:1']);
    src.openHit!({ path: 'c:1', name: 'Alpha' });
    expect(opened).toEqual(['c:1']);
  });

  it('rename/remove 只作用于连接', async () => {
    const rename = vi.fn(async () => {});
    const remove = vi.fn(async () => {});
    const { src } = make({ renameConnection: rename, removeConnection: remove });
    await src.rename!({ key: 'c:1', name: 'A', kind: 'dir' }, 'A2');
    await src.remove!({ key: 'c:1', name: 'A', kind: 'dir' });
    expect(rename).toHaveBeenCalledWith('1', 'A2');
    expect(remove).toHaveBeenCalledWith('1');
  });

  it('statusOf 给连接节点标绿/红（可连接/不可连接）', async () => {
    const { src } = make({ statusOf: (id: string) => (id === '1' ? 'pass' : id === '2' ? 'fail' : undefined) });
    const roots = await src.loadChildren('');
    expect(roots.map((n) => n.status)).toEqual(['pass', 'fail']);
  });

  it('failedIds 命中的连接根节点带 fail 状态', async () => {
    const { src } = make({ failedIds: () => new Set(['1']) });
    const roots = await src.loadChildren('');
    expect(roots[0].status).toBe('fail');
    expect(roots[1].status).toBeUndefined();
  });
});
