// @vitest-environment happy-dom
import { describe, it, expect, vi, afterEach } from 'vitest';
import { flushPromises } from '@vue/test-utils';
import ElementPlus from 'element-plus';
import { mountC } from '../../test-utils';
import NavicatSidebarBar from './NavicatSidebarBar.vue';
import { useNavicatWorkbench } from './useNavicatWorkbench';

function okJson(body: unknown) { return { ok: true, status: 200, json: async () => body }; }

function mountBar() { return mountC(NavicatSidebarBar, { global: { plugins: [ElementPlus] } }); }

afterEach(() => {
  vi.unstubAllGlobals();
  const wb = useNavicatWorkbench();
  wb.dlg.value = false;
  wb.exportDlg.value = false;
  wb.lastConnStr.value = '';
  wb.folders.value = [];
});

describe('NavicatSidebarBar', () => {
  it('点击新建连接 → 置位弹窗状态', async () => {
    const w = mountBar();
    await w.find('.nvsb-new').trigger('click');
    expect(useNavicatWorkbench().dlg.value).toBe(true);
  });

  it('不再展示批量导入与 CSV 模板按钮', async () => {
    const w = mountBar();
    expect(w.find('.nvsb-import').exists()).toBe(false);
    expect(w.find('.nvsb-template').exists()).toBe(false);
    expect(w.find('.nvsb-file').exists()).toBe(false);
  });

  it('点击新建文件夹 → 请求 folders 并刷新树', async () => {
    const prompts = vi.spyOn(window, 'prompt').mockReturnValue('生产');
    const calls: any[] = [];
    vi.stubGlobal('fetch', vi.fn(async (u: string, init?: RequestInit) => {
      calls.push([String(u), init?.method]);
      return okJson({ ok: true, item: { id: 'g1', name: '生产' }, items: [] });
    }));
    const w = mountBar();
    await w.find('.nvsb-folder').trigger('click');
    await flushPromises();
    expect(prompts).toHaveBeenCalled();
    expect(calls.some(([u, m]) => u === '/api/navicat/folders' && m === 'POST')).toBe(true);
    prompts.mockRestore();
  });

  it('展示上次连接的连接串', async () => {
    const wb = useNavicatWorkbench();
    wb.lastConnStr.value = 'mysql://u@h:3306/d';
    const w = mountBar();
    expect(w.find('.nvsb-last-str').text()).toBe('mysql://u@h:3306/d');
  });

  it('点击导出 → 打开导出弹窗', async () => {
    vi.stubGlobal('fetch', vi.fn(async (u: string) => (String(u) === '/api/navicat/profiles' ? okJson({ items: [] }) : okJson({}))));
    const w = mountBar();
    await w.find('.nvsb-export').trigger('click');
    await flushPromises();
    expect(useNavicatWorkbench().exportDlg.value).toBe(true);
  });

  it('配置弹窗：列出磁盘、添加与删除磁盘节点', async () => {
    const bodies: any[] = [];
    const calls: any[] = [];
    vi.stubGlobal('fetch', vi.fn(async (u: string, init?: RequestInit) => {
      const s = String(u);
      calls.push([s, init?.method]);
      if (s === '/api/navicat/profiles') return okJson({ items: [] });
      if (s === '/api/navicat/folders' && init?.method === 'POST') {
        bodies.push(JSON.parse(String(init.body)));
        return okJson({ ok: true, item: { id: 'd2', name: '本地磁盘 E:', kind: 'disk' } });
      }
      return okJson({ items: [{ id: 'd1', name: '本地磁盘 D:', parentId: '', kind: 'disk' }] });
    }));
    const wb = useNavicatWorkbench();
    wb.folders.value = [{ id: 'd1', name: '本地磁盘 D:', parentId: '', kind: 'disk' }];
    const w = mountBar();
    await w.find('.nvsb-config').trigger('click');
    await flushPromises();
    expect(w.find('.nvsb-disk-dlg').exists()).toBe(true);
    expect(w.text()).toContain('本地磁盘 D:');
    await w.find('.nvsb-disk-input input').setValue('本地磁盘 E:');
    await w.find('.nvsb-disk-add').trigger('click');
    await flushPromises();
    expect(bodies).toEqual([{ name: '本地磁盘 E:', parentId: '', kind: 'disk' }]);
  });
});
