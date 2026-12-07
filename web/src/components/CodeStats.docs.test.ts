// @vitest-environment happy-dom
import { describe, it, expect, vi, afterEach } from 'vitest';
import { flushPromises } from '@vue/test-utils';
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

afterEach(() => { vi.unstubAllGlobals(); });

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
});
