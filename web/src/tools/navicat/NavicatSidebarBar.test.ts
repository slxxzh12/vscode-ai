// @vitest-environment happy-dom
import { describe, it, expect, vi, afterEach } from 'vitest';
import { flushPromises } from '@vue/test-utils';
import { mountC } from '../../test-utils';
import NavicatSidebarBar from './NavicatSidebarBar.vue';
import { useNavicatWorkbench } from './useNavicatWorkbench';

function okJson(body: unknown) { return { ok: true, status: 200, json: async () => body }; }

afterEach(() => {
  vi.unstubAllGlobals();
  const wb = useNavicatWorkbench();
  wb.dlg.value = false;
  wb.exportDlg.value = false;
  wb.lastConnStr.value = '';
});

describe('NavicatSidebarBar', () => {
  it('点击新建连接 → 置位弹窗状态', async () => {
    const w = mountC(NavicatSidebarBar);
    await w.find('.nvsb-new').trigger('click');
    expect(useNavicatWorkbench().dlg.value).toBe(true);
  });

  it('不再展示批量导入与 CSV 模板按钮', async () => {
    const w = mountC(NavicatSidebarBar);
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
    const w = mountC(NavicatSidebarBar);
    await w.find('.nvsb-folder').trigger('click');
    await flushPromises();
    expect(prompts).toHaveBeenCalled();
    expect(calls.some(([u, m]) => u === '/api/navicat/folders' && m === 'POST')).toBe(true);
    prompts.mockRestore();
  });

  it('展示上次连接的连接串', async () => {
    const wb = useNavicatWorkbench();
    wb.lastConnStr.value = 'mysql://u@h:3306/d';
    const w = mountC(NavicatSidebarBar);
    expect(w.find('.nvsb-last-str').text()).toBe('mysql://u@h:3306/d');
  });

  it('点击导出 → 打开导出弹窗', async () => {
    vi.stubGlobal('fetch', vi.fn(async (u: string) => (String(u) === '/api/navicat/profiles' ? okJson({ items: [] }) : okJson({}))));
    const w = mountC(NavicatSidebarBar);
    await w.find('.nvsb-export').trigger('click');
    await flushPromises();
    expect(useNavicatWorkbench().exportDlg.value).toBe(true);
  });
});
