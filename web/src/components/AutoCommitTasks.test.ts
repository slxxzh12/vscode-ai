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
import { pendingSchedulerOpen } from '../scheduler/schedulerIntent';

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

    // 明细列表展示扫描到的全部任务（含运行中）及其状态
    const list = w.find('[data-testid="auto-task-list"]');
    expect(list.text()).toContain('US000001');
    expect(list.text()).toContain('US000003');
    expect(list.text()).toContain('US000004');
    expect(list.find('.at-status.st-running').exists()).toBe(true);
    expect(list.find('.at-status.st-success').exists()).toBe(true);

    w.unmount();
  });

  it('默认只展示前 20 条，超出时「查看更多」跳任务队列并按 codegen 筛选', async () => {
    const items: Record<string, any> = {};
    for (let i = 1; i <= 25; i += 1) {
      const us = `US${String(i).padStart(6, '0')}`;
      items[us] = { status: 'success', attempts: 1, lastJobId: `j${i}`, branch: `feat/${i}`, commit: `c${i}`, error: null, lastRunAt: i, prUrl: null, mergeStatus: 'merged', docAuthor: 'alice' };
    }
    vi.stubGlobal('fetch', vi.fn(async (url: string) => {
      if (String(url).startsWith('/api/pipeline/state')) return ok({ solutionDir: 'D:/sol', revs: {}, baseline: [], items });
      return ok({});
    }));
    const w = mountC(AutoCommitTasks);
    await flushPromises();
    await flushPromises();

    const list = w.find('[data-testid="auto-task-list"]');
    expect(list.findAll('.act-item').length).toBe(20);
    const more = w.find('[data-testid="auto-task-more"]');
    expect(more.exists()).toBe(true);
    expect(more.text()).toContain('25');
    pendingSchedulerOpen.value = null;
    await more.trigger('click');
    expect(pendingSchedulerOpen.value).toEqual({ type: 'codegen' });
    pendingSchedulerOpen.value = null;
    w.unmount();
  });

  it('按流水线标签展示并筛选自动提交任务', async () => {
    const OTHER_STATE = {
      solutionDir: 'D:/repo-a', revs: {}, baseline: [],
      items: {
        US000010: { status: 'success', attempts: 1, lastJobId: 'j10', branch: 'feat/z', commit: 'dddd4444', error: null, lastRunAt: 5000, prUrl: null, mergeStatus: 'merged', docAuthor: 'carol' },
      },
    };
    vi.stubGlobal('fetch', vi.fn(async (url: string) => {
      const u = String(url);
      if (u.includes('/api/pipeline/state?id=repo_a')) return ok(OTHER_STATE);
      if (u.startsWith('/api/pipeline/state')) return ok(PIPE_STATE);
      return ok({});
    }));
    const pipelines = [{ id: 'default', name: '默认仓' }, { id: 'repo_a', name: 'A 仓' }];
    const w = mountC(AutoCommitTasks, { props: { pipelines, pipelineId: 'default' } });
    await flushPromises();
    await flushPromises();

    const list = () => w.find('[data-testid="auto-task-list"]');
    expect(list().text()).toContain('US000001');
    expect(list().text()).not.toContain('US000010');
    expect(list().findAll('.at-pipe').length).toBeGreaterThan(0);

    const allTag = w.findAll('.act-ftag').find((x) => x.classes('act-ftag') && !x.classes('on'));
    await allTag!.trigger('click');
    await flushPromises();
    expect(list().text()).toContain('US000001');
    expect(list().text()).toContain('US000010');

    const repoTag = w.findAll('.act-ftag').find((x) => x.text().includes('A 仓'));
    await repoTag!.trigger('click');
    await flushPromises();
    expect(list().text()).not.toContain('US000001');
    expect(list().text()).toContain('US000010');
    w.unmount();
  });

  it('按共享时间范围筛选统计表与任务列表', async () => {
    const jan = new Date(2026, 0, 10).getTime();
    const jun = new Date(2026, 5, 10).getTime();
    const dec = new Date(2026, 11, 1).getTime();
    const ranged = {
      solutionDir: 'D:/sol', revs: {}, baseline: [],
      items: {
        US000001: { status: 'success', attempts: 1, lastJobId: 'j1', branch: 'feat/a', commit: 'aaaa1111', error: null, lastRunAt: jan, prUrl: null, mergeStatus: 'merged', docAuthor: 'alice' },
        US000002: { status: 'success', attempts: 1, lastJobId: 'j2', branch: 'feat/b', commit: 'bbbb2222', error: null, lastRunAt: jun, prUrl: null, mergeStatus: 'merged', docAuthor: 'bob' },
        US000003: { status: 'success', attempts: 1, lastJobId: 'j3', branch: 'feat/c', commit: 'cccc3333', error: null, lastRunAt: dec, prUrl: null, mergeStatus: 'merged', docAuthor: 'carol' },
      },
    };
    vi.stubGlobal('fetch', vi.fn(async (url: string) => {
      if (String(url).startsWith('/api/pipeline/state')) return ok(ranged);
      return ok({});
    }));
    const w = mountC(AutoCommitTasks, { props: { since: '2026-06-01', until: '2026-06-30' } });
    await flushPromises();
    await flushPromises();

    const list = w.find('[data-testid="auto-task-list"]');
    expect(list.text()).toContain('US000002');
    expect(list.text()).not.toContain('US000001');
    expect(list.text()).not.toContain('US000003');
    const rows = w.findAll('.act-tbl tbody tr');
    expect(rows.length).toBe(1);
    expect(rows[0].text()).toContain('bob');
    w.unmount();
  });
});
