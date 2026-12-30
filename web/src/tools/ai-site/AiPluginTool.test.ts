// @vitest-environment happy-dom
import { describe, it, expect, vi, afterEach } from 'vitest';
import { flushPromises } from '@vue/test-utils';
import ElementPlus from 'element-plus';
import { mountC } from '../../test-utils';
import AiPluginTool from './AiPluginTool.vue';
import AiRunView from '../../ai-run/AiRunView.vue';
import type { AiSitePlugin } from './useAiSite';

function okJson(body: unknown) { return { ok: true, status: 200, json: async () => body } as Response; }

const PLUGIN: AiSitePlugin = {
  name: 'code-writer', type: 'workflow', title: '写代码', description: 'd', hasLogo: false, error: null,
  fields: [
    { key: 'mergeUrl', label: 'MR', type: 'text' },
    { key: 'us', label: 'US', type: 'text' },
  ],
};

afterEach(() => { vi.unstubAllGlobals(); vi.restoreAllMocks(); });

describe('AiPluginTool', () => {
  it('按 manifest 字段渲染表单，提交调用 runPlugin 并内嵌 AiRunView', async () => {
    const fetchMock = vi.fn(async (url: string) => {
      const u = String(url);
      if (u === '/api/ai-site/runs/r1') return okJson({ status: 'success', log: 'done', plugin: 'code-writer' });
      if (u === '/api/ai-site/runs/r1/files') return okJson({ items: [] });
      return okJson({ ok: true });
    });
    vi.stubGlobal('fetch', fetchMock);
    const runPlugin = vi.fn(async () => ({ ok: true, runId: 'r1' }));
    const api = { runPlugin, loadRecords: vi.fn() } as any;
    const w = mountC(AiPluginTool, { props: { plugin: PLUGIN, api }, global: { plugins: [ElementPlus] } });
    const inputs = w.findAll('input[type="text"]');
    expect(inputs.length).toBe(2);
    await inputs[0].setValue('https://gitee.com/o/r/pulls/7');
    await inputs[1].setValue('US000001-20261230-x');
    await w.find('.el-button--primary').trigger('click');
    await flushPromises();
    expect(runPlugin).toHaveBeenCalledWith('code-writer', {
      mergeUrl: 'https://gitee.com/o/r/pulls/7',
      us: 'US000001-20261230-x',
    }, {});
    expect(w.findComponent(AiRunView).exists()).toBe(true);
    w.unmount();
  });
});
