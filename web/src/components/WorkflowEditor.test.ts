// @vitest-environment happy-dom
import { describe, it, expect, vi, afterEach } from 'vitest';
import { flushPromises } from '@vue/test-utils';
import { mountC } from '../test-utils';
import WorkflowEditor from './WorkflowEditor.vue';
import { locale } from '../i18n';

function okJson(body: unknown) { return { ok: true, json: async () => body }; }
const xmlUrl = (sid?: string) => {
  const base = `/api/workflows-xml?local=1&lang=${encodeURIComponent(locale.value)}`;
  return sid ? `${base}&sessionId=${encodeURIComponent(sid)}` : base;
};
afterEach(() => vi.unstubAllGlobals());

describe('WorkflowEditor', () => {
  it('点击遮罩/空白处不关闭，只有右上角 × 才关闭', async () => {
    vi.stubGlobal('fetch', vi.fn(async () => okJson({ workflows: [] })));
    const w = mountC(WorkflowEditor);
    await flushPromises();
    await w.find('.weoverlay').trigger('click');
    expect(w.emitted('close')).toBeFalsy();
    await w.find('.wex').trigger('click');
    expect(w.emitted('close')).toBeTruthy();
  });

  it('展示当前工作流提示词目录，点击直接打开', async () => {
    const calls: Array<{ url: string; opt?: RequestInit }> = [];
    vi.stubGlobal('fetch', vi.fn(async (url: string, opt?: RequestInit) => {
      calls.push({ url: String(url), opt });
      if (String(url).startsWith('/api/workflows-tree')) {
        return okJson({ root: 'C:/wf', tree: [{ name: 'W1', type: 'dir', path: '100_W/W1', abs: 'C:/wf/100_W/W1' }] });
      }
      if (String(url) === xmlUrl()) {
        return okJson({ workflows: [{ id: 'w1', label: 'W1', stages: [] }] });
      }
      return okJson({ ok: true });
    }));
    const w = mountC(WorkflowEditor);
    await flushPromises();
    await flushPromises();
    expect(w.find('.wepath').text()).toContain('C:/wf/100_W/W1');
    await w.find('.wepath').trigger('click');
    await flushPromises();
    const call = calls.find((c) => c.url === '/api/workflows-reveal');
    expect(call).toBeTruthy();
    expect(JSON.parse(String(call!.opt!.body))).toEqual({ path: '100_W/W1', local: true });
    w.unmount();
  });

  it('点击「打开目录」在编辑器内弹出目录面板，右上角 × 只关面板', async () => {
    vi.stubGlobal('fetch', vi.fn(async (url: string) => {
      if (String(url).startsWith('/api/workflows-tree')) {
        return okJson({ root: 'C:/wf', tree: [{ name: 'W1', type: 'dir', path: '100_W/W1', abs: 'C:/wf/100_W/W1' }] });
      }
      if (String(url) === xmlUrl()) {
        return okJson({ workflows: [{ id: 'w1', label: 'W1', stages: [] }] });
      }
      return okJson({ ok: true });
    }));
    const w = mountC(WorkflowEditor);
    await flushPromises();
    await flushPromises();
    await w.find('.weopen').trigger('click');
    await flushPromises();
    expect(w.find('.wedir').exists()).toBe(true);
    expect(w.find('.wedirpath').text()).toContain('C:/wf/100_W/W1');
    await w.find('.wedirx').trigger('click');
    await flushPromises();
    expect(w.find('.wedir').exists()).toBe(false);
    expect(w.emitted('close')).toBeFalsy();
    w.unmount();
  });

  it('点击「从文件刷新」重新加载工作流列表', async () => {
    const calls: string[] = [];
    vi.stubGlobal('fetch', vi.fn(async (url: string) => {
      calls.push(String(url));
      return okJson({ workflows: [] });
    }));
    const w = mountC(WorkflowEditor);
    await flushPromises();
    const before = calls.filter((u) => u === xmlUrl()).length;
    await w.find('.wrefresh').trigger('click');
    await flushPromises();
    expect(calls.filter((u) => u === xmlUrl()).length).toBe(before + 1);
  });

  it('轮询自动刷新工作流列表', async () => {
    vi.useFakeTimers();
    let phase = 0;
    vi.stubGlobal('fetch', vi.fn(async () => okJson({
      workflows: phase === 0 ? [] : [{ id: '100_开发交付', label: '开发交付', stages: [] }],
    })));
    const w = mountC(WorkflowEditor);
    await flushPromises();
    expect(w.findAll('.wnitem').length).toBe(0);
    phase = 1;
    await vi.advanceTimersByTimeAsync(2000);
    await flushPromises();
    expect(w.findAll('.wnitem').length).toBe(1);
    w.unmount();
    vi.useRealTimers();
  });

  it('展示默认工作流目录，点击调用 reveal（seed:true）', async () => {
    const calls: Array<{ url: string; opt?: RequestInit }> = [];
    vi.stubGlobal('fetch', vi.fn(async (url: string, opt?: RequestInit) => {
      calls.push({ url: String(url), opt });
      if (String(url).startsWith('/api/workflows-tree')) {
        return okJson({ root: 'C:/wf', seedDir: 'C:/app/config/workflows', tree: [{ name: 'W1', type: 'dir', path: '100_W/W1', abs: 'C:/wf/100_W/W1' }] });
      }
      if (String(url) === xmlUrl()) {
        return okJson({ workflows: [{ id: 'w1', label: 'W1', stages: [] }] });
      }
      return okJson({ ok: true });
    }));
    const w = mountC(WorkflowEditor);
    await flushPromises();
    await flushPromises();
    const seedBtn = w.findAll('.wepath').find((b) => b.text().includes('C:/app/config/workflows'));
    expect(seedBtn).toBeTruthy();
    await seedBtn!.trigger('click');
    await flushPromises();
    const call = calls.find((c) => c.url === '/api/workflows-reveal');
    expect(call).toBeTruthy();
    expect(JSON.parse(String(call!.opt!.body))).toEqual({ seed: true });
    w.unmount();
  });

  it('默认工作流目录不存在时显示空态', async () => {
    vi.stubGlobal('fetch', vi.fn(async (url: string) => {
      if (String(url).startsWith('/api/workflows-tree')) return okJson({ root: '', seedDir: '', tree: [] });
      return okJson({ workflows: [] });
    }));
    const w = mountC(WorkflowEditor);
    await flushPromises();
    await flushPromises();
    const empties = w.findAll('.wepath.empty').map((n) => n.text());
    expect(empties.some((t) => t.includes('默认工作流目录') || t.toLowerCase().includes('default workflows'))).toBe(true);
    w.unmount();
  });

  it('当前目录未初始化时显示引导，点击初始化后自动加载', async () => {
    const calls: Array<{ url: string; opt?: RequestInit }> = [];
    let initialized = false;
    vi.stubGlobal('fetch', vi.fn(async (url: string, opt?: RequestInit) => {
      calls.push({ url: String(url), opt });
      if (String(url) === '/api/workflows-init') {
        initialized = true;
        return okJson({ ok: true, root: 'C:/p/.void/workflows', workflows: [{ id: '100_示例工作流', label: '示例工作流', stages: [] }] });
      }
      if (String(url).startsWith('/api/workflows-tree')) {
        return okJson({
          root: initialized ? 'C:/p/.void/workflows' : '',
          seedDir: 'C:/app/config/workflows',
          tree: initialized ? [{ name: '示例工作流', type: 'dir', path: '100_示例工作流', abs: 'C:/p/.void/workflows/100_示例工作流' }] : [],
        });
      }
      if (String(url) === xmlUrl()) {
        return okJson({ workflows: initialized ? [{ id: '100_示例工作流', label: '示例工作流', stages: [] }] : [] });
      }
      return okJson({ ok: true });
    }));
    const w = mountC(WorkflowEditor);
    await flushPromises();
    await flushPromises();
    expect(w.find('.weinit').exists()).toBe(true);
    await w.find('.weinit').trigger('click');
    await flushPromises();
    await flushPromises();
    const call = calls.find((c) => c.url === '/api/workflows-init');
    expect(call).toBeTruthy();
    expect(JSON.parse(String(call!.opt!.body))).toEqual({ local: true });
    expect(w.find('.weinit').exists()).toBe(false);
    w.unmount();
  });

  it('传入 sessionId 时本地请求都会携带它', async () => {
    const calls: Array<{ url: string; opt?: RequestInit }> = [];
    vi.stubGlobal('fetch', vi.fn(async (url: string, opt?: RequestInit) => {
      calls.push({ url: String(url), opt });
      if (String(url).startsWith('/api/workflows-tree')) {
        return okJson({ root: '', seedDir: 'C:/app/config/workflows', tree: [] });
      }
      if (String(url).startsWith('/api/workflows-xml')) {
        return okJson({ workflows: [] });
      }
      return okJson({ ok: true });
    }));
    const w = mountC(WorkflowEditor, { props: { sessionId: 's1' } });
    await flushPromises();
    await flushPromises();
    expect(calls.some((c) => c.url === xmlUrl('s1'))).toBe(true);
    expect(calls.some((c) => c.url === '/api/workflows-tree?local=1&sessionId=s1')).toBe(true);
    await w.find('.weinit').trigger('click');
    await flushPromises();
    await flushPromises();
    const call = calls.find((c) => c.url === '/api/workflows-init');
    expect(call).toBeTruthy();
    expect(JSON.parse(String(call!.opt!.body))).toEqual({ local: true, sessionId: 's1' });
    w.unmount();
  });

  it('传入 projectId 时本地请求也会携带它', async () => {
    const calls: Array<{ url: string; opt?: RequestInit }> = [];
    vi.stubGlobal('fetch', vi.fn(async (url: string, opt?: RequestInit) => {
      calls.push({ url: String(url), opt });
      if (String(url).startsWith('/api/workflows-tree')) {
        return okJson({ root: 'C:/p/.opencode/workflows', tree: [{ name: 'W1', type: 'dir', path: 'W1', abs: 'C:/p/.opencode/workflows/W1', children: [] }] });
      }
      if (String(url).startsWith('/api/workflows-xml')) {
        return okJson({ workflows: [{ id: 'w1', label: 'W1', stages: [] }] });
      }
      return okJson({ ok: true });
    }));
    const w = mountC(WorkflowEditor, { props: { sessionId: 's1', projectId: 'p1' } });
    await flushPromises();
    await flushPromises();
    expect(calls.some((c) => c.url.includes('local=1') && c.url.includes('projectId=p1'))).toBe(true);
    await w.find('.weopen').trigger('click');
    await flushPromises();
    await flushPromises();
    expect(calls.some((c) => c.url.startsWith('/api/workflows-tree?workflowId=w1') && c.url.includes('projectId=p1'))).toBe(true);
    w.unmount();
  });
});
