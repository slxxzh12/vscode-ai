// @vitest-environment happy-dom
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { flushPromises } from '@vue/test-utils';
import ElementPlus from 'element-plus';
import { mountC } from '../test-utils';
import JobsView from './JobsView.vue';

function ok(data: unknown) { return { ok: true, text: async () => JSON.stringify(data) } as any; }

beforeEach(() => {
  vi.stubGlobal('fetch', vi.fn(async (url: string) => {
    if (String(url).startsWith('/api/scheduler/jobs')) {
      return ok({ jobs: [
        { jobId: 'old', status: 0, partitionId: 0, createTime: 1, lastUpdateTime: 1, paramStr: '{"task":{"name":"scan"}}' },
        { jobId: 'new', status: 1, partitionId: 3, createTime: 100, lastUpdateTime: 100, paramStr: '{"task":{"name":"report"}}' },
      ], summary: { queued: 1, running: 0, pending: 0, success: 1, failed: 0, total: 2 }, partitions: Array.from({ length: 16 }, (_, id) => ({ id, queued: id === 0 ? 1 : 0, running: 0, pending: 0 })), partitionCount: 16 });
    }
    if (url === '/api/scheduler/workers') return ok({ workers: [] });
    return ok({});
  }));
});

describe('JobsView', () => {
  it('用 Element Plus 表格平铺渲染作业并按时间倒序', async () => {
    const w = mountC(JobsView, { global: { plugins: [ElementPlus] } });
    await flushPromises();
    expect(w.findAll('.partition-col').length).toBe(0);
    const rows = w.findAll('.el-table__row');
    expect(rows.length).toBe(2);
    expect(rows[0].text()).toContain('report');
    expect(rows[1].text()).toContain('scan');
    expect(rows[0].text()).toContain('P3');
    expect(w.find('.sum-queued .num').text()).toBe('1');
  });

  it('运行中显示动态下载图标；会话可点击进入', async () => {
    vi.stubGlobal('fetch', vi.fn(async (url: string) => {
      if (String(url).startsWith('/api/scheduler/jobs?')) {
        return ok({ jobs: [{
          jobId: 'j_running', status: 3, partitionId: 0, createTime: 10, lastUpdateTime: 10,
          uniqueKey: 'uk-1', weight: 5, traceId: 'tr-1', result: JSON.stringify({ ngaSessionId: 'ses_x' }),
          paramStr: '{"task":{"name":"run"}}',
        }], summary: { queued: 0, running: 1, pending: 0, success: 0, failed: 0, total: 1 }, partitions: [], partitionCount: 16 });
      }
      if (url === '/api/scheduler/jobs/j_running/resume') return ok({ ok: true, sessionId: 's1' });
      if (url === '/api/scheduler/queue/config') return ok({ role: 'master', retentionDays: 90 });
      return ok({ workers: [] });
    }));
    const onOpenSession = vi.fn();
    const w = mountC(JobsView, { props: { onOpenSession }, global: { plugins: [ElementPlus] } });
    await flushPromises();
    expect(w.find('.running-spinner').exists()).toBe(false);
    expect(w.findAll('.job-qicon.is-running').length).toBeGreaterThan(0);
    expect(w.text()).toContain('uk-1');
    expect(w.text()).toContain('tr-1');
    expect(w.text()).toContain('5');
    await w.find('.sess-open').trigger('click');
    await flushPromises();
    expect(onOpenSession).toHaveBeenCalledWith('s1');
  });
});
