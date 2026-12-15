// @vitest-environment happy-dom
import { describe, it, expect, vi, afterEach } from 'vitest';
import { flushPromises } from '@vue/test-utils';
import ElementPlus from 'element-plus';
import { mountC } from '../test-utils';
import JobsStatsView from './JobsStatsView.vue';

const h = vi.hoisted(() => {
  const charts: any[] = [];
  return {
    charts,
    use: vi.fn(),
    init: vi.fn(() => {
      const c = { setOption: vi.fn(), resize: vi.fn(), dispose: vi.fn() };
      charts.push(c);
      return c;
    }),
  };
});
vi.mock('echarts/core', () => ({ use: h.use, init: h.init }));
vi.mock('echarts/charts', () => ({ PieChart: {}, LineChart: {} }));
vi.mock('echarts/components', () => ({ GridComponent: {}, TooltipComponent: {}, LegendComponent: {} }));
vi.mock('echarts/renderers', () => ({ CanvasRenderer: {} }));

function ok(data: unknown) { return { ok: true, text: async () => JSON.stringify(data) } as any; }

const SAMPLE = {
  total: 3,
  byStatus: [{ status: 1, count: 2 }, { status: 2, count: 1 }],
  byType: [{ type: 'ai', total: 2, peak: 1, offPeak: 1, success: 2, failed: 0 }, { type: 'shell', total: 1, peak: 0, offPeak: 1, success: 0, failed: 1 }],
  byPeriod: { peak: 1, offPeak: 2 },
  daily: [{ date: '2026-12-01', total: 3, success: 2, failed: 1, other: 0, peak: 1, offPeak: 2 }],
};

afterEach(() => {
  vi.unstubAllGlobals();
  h.charts.length = 0;
  h.init.mockClear();
});

describe('JobsStatsView', () => {
  it('加载筛选统计并渲染饼图/折线图', async () => {
    const fetchMock = vi.fn(async (_url: string) => ok(SAMPLE));
    vi.stubGlobal('fetch', fetchMock);
    const w = mountC(JobsStatsView, { global: { plugins: [ElementPlus] } });
    await flushPromises();
    expect(String(fetchMock.mock.calls[0][0])).toBe('/api/scheduler/jobs/stats');
    expect(w.find('.stats-grid').exists()).toBe(true);
    expect(w.find('.el-empty').exists()).toBe(false);
    expect(h.init).toHaveBeenCalledTimes(5);
  });

  it('无数据时显示空态', async () => {
    vi.stubGlobal('fetch', vi.fn(async () => ok({ total: 0, byStatus: [], byType: [], byPeriod: { peak: 0, offPeak: 0 }, daily: [] })));
    const w = mountC(JobsStatsView, { global: { plugins: [ElementPlus] } });
    await flushPromises();
    expect(w.find('.el-empty').exists()).toBe(true);
    expect(h.init).not.toHaveBeenCalled();
  });
});
