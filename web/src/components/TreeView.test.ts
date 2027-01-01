// @vitest-environment happy-dom
import { describe, it, expect, vi } from 'vitest';
import { flushPromises } from '@vue/test-utils';
import ElementPlus from 'element-plus';
import { mountC } from '../test-utils';
import TreeView from './TreeView.vue';
import type { TreeSource, TreeSourceNode } from '../tree/treeSource';

function fakeSource(over: Partial<TreeSource> = {}): TreeSource {
  const root: TreeSourceNode[] = [
    { key: 'docs', name: 'docs', kind: 'dir' },
    { key: 'a.txt', name: 'a.txt', kind: 'item' },
  ];
  return {
    async loadChildren(dir) { return dir === '' ? root : dir === 'docs' ? [{ key: 'docs/b.txt', name: 'b.txt', kind: 'item' }] : []; },
    open: vi.fn(),
    createFile: vi.fn(async () => {}),
    createFolder: vi.fn(async () => {}),
    rename: vi.fn(async () => {}),
    remove: vi.fn(async () => {}),
    move: vi.fn(async () => {}),
    copyName: vi.fn(),
    copyPath: vi.fn(),
    ...over,
  };
}

describe('TreeView', () => {
  it('加载根节点并渲染行', async () => {
    const w = mountC(TreeView, { props: { source: fakeSource() } });
    await flushPromises();
    const rows = w.findAll('.ftrow');
    expect(rows.map((r) => r.text())).toEqual(expect.arrayContaining([expect.stringContaining('docs'), expect.stringContaining('a.txt')]));
  });

  it('点目录懒加载子节点；点文件调用 source.open', async () => {
    const src = fakeSource();
    const w = mountC(TreeView, { props: { source: src } });
    await flushPromises();
    await w.findAll('.ftrow')[0].find('.ftname').trigger('click');
    await flushPromises();
    expect(w.findAll('.ftrow').length).toBe(3);
    await w.findAll('.ftrow')[2].trigger('click');
    expect(src.open).toHaveBeenCalled();
  });

  it('singleGroup：展开同组目录时自动折叠其它已展开目录', async () => {
    const src = fakeSource({
      async loadChildren(dir) {
        if (dir === '') return [
          { key: 'c:1', name: 'A', kind: 'dir' },
          { key: 'c:2', name: 'B', kind: 'dir' },
        ];
        return [{ key: `${dir}/x`, name: `${dir}-x`, kind: 'item' }];
      },
      singleGroup: (n) => (n.key.startsWith('c:') ? 'conn' : ''),
    });
    const w = mountC(TreeView, { props: { source: src } });
    await flushPromises();
    await w.findAll('.ftrow')[0].find('.ftname').trigger('click');
    await flushPromises();
    expect(w.findAll('.ftrow').length).toBe(3);
    const bRow = w.findAll('.ftrow').find((r) => r.text().includes('B'))!;
    await bRow.find('.ftname').trigger('click');
    await flushPromises();
    const rows = w.findAll('.ftrow').map((r) => r.text());
    expect(rows.some((r) => r.includes('A'))).toBe(true);
    expect(rows.some((r) => r.includes('B'))).toBe(true);
    expect(rows.some((r) => r.includes('c:1-x'))).toBe(false);
    expect(rows.some((r) => r.includes('c:2-x'))).toBe(true);
  });

  it('highlight=green 且为当前激活目录时图标变绿', async () => {
    const src = fakeSource({
      async loadChildren(dir) {
        if (dir) return [];
        return [{ key: 'c:1', name: 'A', kind: 'dir', elIcon: 'Coin', highlight: 'green' }];
      },
    });
    const w = mountC(TreeView, { props: { source: src, activeFolder: 'c:1' } });
    await flushPromises();
    expect(w.find('.fticon').classes()).toContain('icon-green');
  });

  it('点文件行/图标区域也能打开（不限于文件名）', async () => {
    const src = fakeSource();
    const w = mountC(TreeView, { props: { source: src } });
    await flushPromises();
    await w.findAll('.ftrow')[1].find('.fticon').trigger('click');
    expect(src.open).toHaveBeenCalledWith(expect.objectContaining({ key: 'a.txt' }));
  });

  it('头部不再显示新建文件夹按钮；新建文件直接按时间 markdown 创建不再弹询问', async () => {
    const prompt = vi.fn();
    vi.stubGlobal('prompt', prompt);
    const src = fakeSource({ quickCreateFile: true, defaultName: () => '20261227-113025.md' });
    const w = mountC(TreeView, { props: { source: src } });
    await flushPromises();
    const acts = w.findAll('.fthead .ftic');
    expect(acts).toHaveLength(2);
    await acts[1].trigger('click');
    await flushPromises();
    expect(prompt).not.toHaveBeenCalled();
    expect(src.createFile).toHaveBeenCalledWith('', '20261227-113025.md');
    vi.unstubAllGlobals();
  });

  it('右键空白区域打开根菜单，可新建文件夹', async () => {
    const prompt = vi.fn(() => 'docs2');
    vi.stubGlobal('prompt', prompt);
    const src = fakeSource();
    const w = mountC(TreeView, { props: { source: src } });
    await flushPromises();
    await w.find('.ftv').trigger('contextmenu', { clientX: 20, clientY: 20 });
    const items = w.findAll('.ftmenuitem.ftmenu-new');
    expect(items).toHaveLength(2);
    await items[1].trigger('click');
    await flushPromises();
    expect(src.createFolder).toHaveBeenCalledWith('', 'docs2');
    vi.unstubAllGlobals();
  });

  it('右键菜单按能力显隐；重命名调用 source.rename', async () => {
    const src = fakeSource({ createFile: undefined, createFolder: undefined });
    const w = mountC(TreeView, { props: { source: src } });
    await flushPromises();
    await w.findAll('.ftrow')[0].trigger('contextmenu');          // docs 目录
    expect(w.find('.ftmenuitem.ftmenu-new').exists()).toBe(false);
    await w.findAll('.ftrow')[1].trigger('contextmenu');          // a.txt 文件
    await w.find('.ftmenuitem.ftmenu-rename').trigger('click');
    await w.find('.ftedit').setValue('renamed.txt');
    await w.find('.ftedit').trigger('keydown.enter');
    await flushPromises();
    expect(src.rename).toHaveBeenCalledWith(expect.objectContaining({ key: 'a.txt' }), 'renamed.txt');
  });

  it('右键删除经确认后调用 source.remove 并刷新', async () => {
    const confirm = vi.fn(() => true);
    vi.stubGlobal('confirm', confirm);
    const src = fakeSource();
    const w = mountC(TreeView, { props: { source: src } });
    await flushPromises();
    await w.findAll('.ftrow')[1].trigger('contextmenu');
    await w.find('.ftmenuitem.ftmenu-del').trigger('click');
    await flushPromises();
    expect(confirm).toHaveBeenCalled();
    expect(src.remove).toHaveBeenCalledWith(expect.objectContaining({ key: 'a.txt' }));
    vi.unstubAllGlobals();
  });

  it('确认取消时不调用 source.remove', async () => {
    vi.stubGlobal('confirm', vi.fn(() => false));
    const src = fakeSource();
    const w = mountC(TreeView, { props: { source: src } });
    await flushPromises();
    await w.findAll('.ftrow')[0].trigger('contextmenu');
    await w.find('.ftmenuitem.ftmenu-del').trigger('click');
    await flushPromises();
    expect(src.remove).not.toHaveBeenCalled();
    vi.unstubAllGlobals();
  });

  it('右键靠近底部时菜单向上弹出，避免最后一个文件右键菜单被截断', async () => {
    const w = mountC(TreeView, { props: { source: fakeSource() } });
    await flushPromises();
    const vh = window.innerHeight || 768;
    await w.findAll('.ftrow')[1].trigger('contextmenu', { clientX: 40, clientY: vh - 5 });
    const style = w.find('.ftmenu').attributes('style') || '';
    const top = Number((style.match(/top:\s*(-?[\d.]+)px/) || [])[1]);
    expect(Number.isFinite(top)).toBe(true);
    expect(top).toBeLessThan(vh - 5);
    expect(top).toBeGreaterThanOrEqual(0);
  });

  it('头部刷新按钮重新加载；showRoot 渲染根行', async () => {
    const src = fakeSource();
    const w = mountC(TreeView, { props: { source: src, title: 'X', showRoot: true } });
    await flushPromises();
    expect(w.find('.ftroot').exists()).toBe(true);
    await w.find('.fthead .ftic').trigger('click');
    await flushPromises();
    expect(w.findAll('.ftrow').length).toBe(2);
  });

  it('收到 df-refresh-tree 事件时重新加载根（首次添加目录后自动刷新）', async () => {
    let calls = 0;
    const src = fakeSource({
      loadChildren: vi.fn(async (dir: string): Promise<TreeSourceNode[]> => {
        calls += 1;
        return dir === '' ? [{ key: 'a.txt', name: 'a.txt', kind: 'item' }] : [];
      }),
    });
    const w = mountC(TreeView, { props: { source: src } });
    await flushPromises();
    expect(calls).toBe(1);
    window.dispatchEvent(new CustomEvent('df-refresh-tree'));
    await flushPromises();
    expect(calls).toBe(2);
    w.unmount();
  });

  it('未传 title 时不显示标题文字，但能力按钮仍渲染', async () => {
    const w = mountC(TreeView, { props: { source: fakeSource({ search: vi.fn() }) } });
    await flushPromises();
    expect(w.find('.fthead').exists()).toBe(true);
    expect(w.find('.fttitle').exists()).toBe(false);
    expect(w.find('.ftsearch').exists()).toBe(true);
  });

  it('source.search 存在时显示搜索按钮，缺失时不显示', async () => {
    const withSearch = mountC(TreeView, {
      props: { source: fakeSource({ search: vi.fn() }), title: 'X' },
      global: { plugins: [ElementPlus], stubs: { teleport: true } },
    });
    await flushPromises();
    expect(withSearch.find('.ftsearch').exists()).toBe(true);

    const without = mountC(TreeView, { props: { source: fakeSource(), title: 'X' } });
    await flushPromises();
    expect(without.find('.ftsearch').exists()).toBe(false);
  });
});
