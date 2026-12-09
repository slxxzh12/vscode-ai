// @vitest-environment happy-dom
import { describe, it, expect, vi, afterEach } from 'vitest';
import { flushPromises } from '@vue/test-utils';
import { mountC } from '../test-utils';

const h = vi.hoisted(() => {
  const chart = { setOption: vi.fn(), resize: vi.fn(), dispose: vi.fn() };
  return { chart, init: vi.fn(() => chart), use: vi.fn() };
});
vi.mock('echarts/core', () => ({ use: h.use, init: h.init }));
vi.mock('echarts/charts', () => ({ BarChart: {} }));
vi.mock('echarts/components', () => ({ GridComponent: {}, TooltipComponent: {} }));
vi.mock('echarts/renderers', () => ({ CanvasRenderer: {} }));

import AutoCommitTasks from './AutoCommitTasks.vue';

const PIPE_STATE = {
  solutionDir: 'D:/sol',
  revs: {},
  baseline: [],
  items: {
    US000001: { status: 'success', attempts: 1, lastJobId: 'j1', branch: 'feat/a', commit: 'aaaa1111', error: null, lastRunAt: 2000, prUrl: null, mergeStatus: 'merged', docAuthor: 'alice' },
    US000002: { status: 'success', attempts: 1, lastJobId: 'j2', branch: 'feat/b', commit: 'bbbb2222', error: null, lastRunAt: 3000, prUrl: null, mergeStatus: 'merged', docAuthor: 'alice' },
    US000003: { status: 'success', attempts: 1, lastJobId: 'j3', branch: 'feat/c', commit: 'cccc3333', error: null, lastRunAt: 1000, prUrl: null, mergeStatus: 'opened', docAuthor: 'bob' },
    US000004: { status: 'running', attempts: 1, lastJobId: 'j4', branch: 'feat/d', commit: null, error: null, lastRunAt: 4000, prUrl: null, mergeStatus: null, docAuthor: 'bob' },
  },
};

function ok(payload: unknown) {
  return { ok: true, status: 200, json: async () => payload, text: async () => JSON.stringify(payload) };
}

afterEach(() => { h.chart.setOption.mockClear(); h.init.mockClear(); vi.unstubAllGlobals(); });

describe('AutoCommitTasks 统计', () => {
  it('按 docAuthor 分组统计触发次数并渲染表格', async () => {
    vi.stubGlobal('fetch', vi.fn(async (url: string) => {
      if (String(url).startsWith('/api/pipeline/state')) return ok(PIPE_STATE);
      return ok({});
    }));
    const w = mountC(AutoCommitTasks);
    await flushPromises();
    await flushPromises();

    const rows = w.findAll('.act-tbl tbody tr');
    expect(rows.length).toBe(2);
    // 次数从高到低：alice 2 次、bob 1 次
    expect(rows[0].text()).toContain('alice');
    expect(rows[0].text()).toContain('2');
    expect(rows[0].text()).toContain('US000001');
    expect(rows[0].text()).toContain('US000002');
    expect(rows[1].text()).toContain('bob');
    expect(rows[1].text()).toContain('1');
    expect(rows[1].text()).toContain('US000003');

    // 明细列表仍然只列有 commit 的任务
    const list = w.find('[data-testid="auto-task-list"]');
    expect(list.text()).toContain('US000001');
    expect(list.text()).toContain('US000003');
    expect(list.text()).not.toContain('US000004');

    w.unmount();
  });
});
