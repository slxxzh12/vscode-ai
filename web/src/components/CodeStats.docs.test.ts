// @vitest-environment happy-dom
import { describe, it, expect, vi, afterEach } from 'vitest';
import { flushPromises } from '@vue/test-utils';
import { ElMessageBox } from 'element-plus';
import { mountC } from '../test-utils';
import CodeStats from './CodeStats.vue';
import AutoCommitTasks from './AutoCommitTasks.vue';

const PIPE_STATE = {
  solutionDir: 'D:/sol',
  revs: {},
  baseline: [],
  items: {
    US000001: { status: 'success', attempts: 1, lastJobId: 'j1', branch: 'feat/x', commit: 'abcdef1234567890', error: null, lastRunAt: 1700000000000, prUrl: null, mergeStatus: null },
    US000002: { status: 'running', attempts: 1, lastJobId: 'j2', branch: 'feat/y', commit: null, error: null, lastRunAt: 1700000001000, prUrl: null, mergeStatus: null },
  },
};

function ok(payload: unknown) {
  return { ok: true, status: 200, json: async () => payload, text: async () => JSON.stringify(payload) };
}

function mockFetch() {
  const fn = vi.fn(async (url: string) => {
    const u = String(url);
    if (u.startsWith('/api/pipeline/state')) return ok(PIPE_STATE);
    if (u.startsWith('/api/pipeline/config')) return ok({ autoDev: false, autoMerge: false, baseBranch: 'master' });
    if (u.startsWith('/api/pipeline/prompt')) return ok({ template: 'T', isDefault: true });
    if (u.startsWith('/api/pipeline/watch')) return ok({ running: false, pending: 0, lastScanAt: 0 });
    if (u.startsWith('/api/code/prefs')) return ok({});
    if (u.startsWith('/api/code/groups')) return ok({ groups: [], members: {} });
    if (u.startsWith('/api/collab/snapshot')) return ok({ identity: { publicKey: '' } });
    if (u.startsWith('/api/doc-update')) return ok({});
    return ok({});
  });
  vi.stubGlobal('fetch', fn);
  return fn;
}

afterEach(() => { vi.unstubAllGlobals(); vi.restoreAllMocks(); });

describe('CodeStats 代码生成流水线', () => {
  it('docs 页签在右侧栏渲染自动提交任务，底部不再有旧列表', async () => {
    mockFetch();
    const w = mountC(CodeStats, { props: { tab: 'docs' } });
    await flushPromises();
    await flushPromises();

    const aside = w.find('.docaside');
    expect(aside.exists()).toBe(true);
    expect(w.find('.docmain').exists()).toBe(true);
    expect(aside.findComponent(AutoCommitTasks).exists()).toBe(true);

    const list = aside.find('[data-testid="auto-task-list"]');
    expect(list.exists()).toBe(true);
    expect(list.text()).toContain('US000001');
    expect(list.text()).not.toContain('US000002');

    expect(w.find('.autotasks').exists()).toBe(false);

    w.unmount();
  });

  it('每个流水线页签都能单独删除（含默认仓）', async () => {
    const fn = vi.fn(async (url: string, init?: any) => {
      const u = String(url);
      if (u.startsWith('/api/pipeline/pipelines/remove')) return ok({ ok: true, activeId: 'default' });
      if (u.startsWith('/api/pipeline/pipelines')) return ok({
        activeId: 'default',
        pipelines: [
          { id: 'default', name: '默认', solutionDir: 'D:/sol', codeDir: '' },
          { id: 'repo_a', name: 'A', solutionDir: 'D:/a', codeDir: '' },
        ],
      });
      if (u.startsWith('/api/pipeline/state')) return ok({ solutionDir: 'D:/sol', revs: {}, baseline: [], items: {} });
      if (u.startsWith('/api/pipeline/config')) return ok({ autoDev: false, autoMerge: false, baseBranch: 'master' });
      if (u.startsWith('/api/pipeline/watch')) return ok({ running: false, pending: 0, lastScanAt: 0 });
      if (u.startsWith('/api/doc-update')) return ok({});
      return ok({});
    });
    vi.stubGlobal('fetch', fn);

    const confirm = vi.spyOn(ElMessageBox, 'confirm').mockResolvedValue('confirm' as any);

    const w = mountC(CodeStats, { props: { tab: 'docs' } });
    await flushPromises();
    await flushPromises();

    const xs = w.findAll('.ptab-x');
    expect(xs.length).toBe(2);

    await xs[1].trigger('click');
    await flushPromises();
    expect(confirm).toHaveBeenCalledTimes(1);
    const call = fn.mock.calls.find((c) => String(c[0]).startsWith('/api/pipeline/pipelines/remove'));
    expect(call).toBeTruthy();
    expect(JSON.parse(String(call?.[1]?.body))).toMatchObject({ id: 'repo_a' });

    w.unmount();
  });

  it('检测开始时间日期输入回显并修改即保存', async () => {
    const fn = vi.fn(async (url: string, init?: any) => {
      const u = String(url);
      if (u.startsWith('/api/pipeline/state')) return ok(PIPE_STATE);
      if (u.startsWith('/api/pipeline/config')) {
        const body = init?.body ? JSON.parse(String(init.body)) : {};
        return ok({ autoDev: true, autoMerge: true, baseBranch: 'master', gitProvider: 'auto', detectStartDate: body.detectStartDate ?? '2026-12-16', gateCheck: false });
      }
      if (u.startsWith('/api/pipeline/pipelines')) return ok({ activeId: 'default', pipelines: [{ id: 'default', name: '默认', solutionDir: 'D:/sol', codeDir: '' }] });
      if (u.startsWith('/api/pipeline/watch')) return ok({ running: false, pending: 0, lastScanAt: 0 });
      if (u.startsWith('/api/code/prefs')) return ok({});
      if (u.startsWith('/api/code/groups')) return ok({ groups: [], members: {} });
      if (u.startsWith('/api/collab/snapshot')) return ok({ identity: { publicKey: '' } });
      if (u.startsWith('/api/doc-update')) return ok({});
      return ok({});
    });
    vi.stubGlobal('fetch', fn);
    const w = mountC(CodeStats, { props: { tab: 'docs' } });
    await flushPromises();
    await flushPromises();
    const input = w.find('input[type="date"]');
    expect(input.exists()).toBe(true);
    expect((input.element as HTMLInputElement).value).toBe('2026-12-16');
    await input.setValue('2026-12-01');
    await input.trigger('change');
    await flushPromises();
    const call = fn.mock.calls.find((c) => String(c[0]).startsWith('/api/pipeline/config') && c[1]?.method === 'POST');
    expect(call).toBeTruthy();
    expect(JSON.parse(String(call?.[1]?.body))).toMatchObject({ detectStartDate: '2026-12-01' });
    w.unmount();
  });
});
