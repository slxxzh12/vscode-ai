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
    const openWin: any = { location: { href: '' }, close: vi.fn() };
    const openSpy = vi.spyOn(window, 'open').mockImplementation(() => openWin);
    const w = mountC(JobsView, { global: { plugins: [ElementPlus] } });
    await flushPromises();
    expect(w.find('.running-spinner').exists()).toBe(false);
    expect(w.findAll('.job-qicon.is-running').length).toBeGreaterThan(0);
    expect(w.text()).toContain('uk-1');
    expect(w.text()).toContain('tr-1');
    expect(w.text()).toContain('5');
    await w.find('.sess-open').trigger('click');
    await flushPromises();
    expect(openSpy).toHaveBeenCalled();
    expect(openWin.location.href).toContain('sessionid=s1');
    openSpy.mockRestore();
  });

  it('作业记录了 agent + 会话 ID 时，点击直接新窗口打开深链', async () => {
    vi.stubGlobal('fetch', vi.fn(async (url: string) => {
      if (String(url).startsWith('/api/scheduler/jobs?')) {
        return ok({ jobs: [{
          jobId: 'j_codegen', status: 1, partitionId: 0, createTime: 20, lastUpdateTime: 20,
          result: JSON.stringify({ agentSessionId: 'ses_codegen', agentId: 'nga' }),
          paramStr: '{"task":{"name":"代码生成：default"}}',
        }], summary: { queued: 0, running: 0, pending: 0, success: 1, failed: 0, total: 1 }, partitions: [], partitionCount: 16 });
      }
      if (url === '/api/scheduler/queue/config') return ok({ role: 'master', retentionDays: 90 });
      return ok({ workers: [] });
    }));
    const openSpy = vi.spyOn(window, 'open').mockImplementation(() => null as any);
    const w = mountC(JobsView, { global: { plugins: [ElementPlus] } });
    await flushPromises();
    await w.find('.sess-open').trigger('click');
    await flushPromises();
    expect(openSpy).toHaveBeenCalled();
    const url = String(openSpy.mock.calls[0][0]);
    expect(url).toContain('sessionid=ses_codegen');
    expect(url).toContain('agent=nga');
    openSpy.mockRestore();
  });

  it('AI 类型任务点击整行或标题都在新页签打开会话，不展示右侧详情', async () => {
    vi.stubGlobal('fetch', vi.fn(async (url: string) => {
      if (String(url).startsWith('/api/scheduler/jobs?')) {
        return ok({ jobs: [{
          jobId: 'j_ai_row', status: 1, partitionId: 0, createTime: 40, lastUpdateTime: 40,
          methodName: 'ai',
          result: JSON.stringify({ ngaSessionId: 'ses_ai_row' }),
          paramStr: '{"task":{"name":"AI 任务","type":"ai"}}',
        }], summary: { queued: 0, running: 0, pending: 0, success: 1, failed: 0, total: 1 }, partitions: [], partitionCount: 16 });
      }
      if (url === '/api/scheduler/jobs/j_ai_row/resume') return ok({ ok: true, sessionId: 's_ai_row' });
      if (url === '/api/scheduler/queue/config') return ok({ role: 'master', retentionDays: 90 });
      return ok({ workers: [] });
    }));
    const openWin: any = { location: { href: '' }, close: vi.fn() };
    const openSpy = vi.spyOn(window, 'open').mockImplementation(() => openWin);
    const w = mountC(JobsView, { global: { plugins: [ElementPlus] } });
    await flushPromises();
    const row = w.find('.el-table__row');
    expect(row.find('.task-title-link').exists()).toBe(true);
    await row.trigger('click');
    await flushPromises();
    expect(w.find('.job-drawer').exists()).toBe(false);
    expect(openSpy).toHaveBeenCalled();
    expect(openWin.location.href).toContain('sessionid=s_ai_row');
    openSpy.mockRestore();
  });

  it('AI 任务无结果会话时点击标题通过 resume 回到会话', async () => {
    vi.stubGlobal('fetch', vi.fn(async (url: string) => {
      if (String(url).startsWith('/api/scheduler/jobs?')) {
        return ok({ jobs: [{
          jobId: 'j_ai_resume', status: 2, partitionId: 0, createTime: 41, lastUpdateTime: 41,
          methodName: 'ai',
          result: JSON.stringify({ error: 'interrupted' }),
          paramStr: '{"task":{"name":"中断AI任务","type":"ai"}}',
        }], summary: { queued: 0, running: 0, pending: 0, success: 0, failed: 1, total: 1 }, partitions: [], partitionCount: 16 });
      }
      if (url === '/api/scheduler/jobs/j_ai_resume/resume') return ok({ ok: true, sessionId: 's_recovered' });
      if (url === '/api/scheduler/queue/config') return ok({ role: 'master', retentionDays: 90 });
      return ok({ workers: [] });
    }));
    const openWin: any = { location: { href: '' }, close: vi.fn() };
    const openSpy = vi.spyOn(window, 'open').mockImplementation(() => openWin);
    const w = mountC(JobsView, { global: { plugins: [ElementPlus] } });
    await flushPromises();
    const link = w.find('.task-title-link');
    expect(link.exists()).toBe(true);
    await link.trigger('click');
    await flushPromises();
    expect(openWin.location.href).toContain('sessionid=s_recovered');
    expect(w.find('.job-drawer').exists()).toBe(false);
    openSpy.mockRestore();
  });

  it('点击任务标题直接新窗口打开会话深链，不弹出右侧详情', async () => {
    vi.stubGlobal('fetch', vi.fn(async (url: string) => {
      if (String(url).startsWith('/api/scheduler/jobs?')) {
        return ok({ jobs: [{
          jobId: 'j_title', status: 1, partitionId: 0, createTime: 30, lastUpdateTime: 30,
          result: JSON.stringify({ agentSessionId: 'ses_title', agentId: 'nga' }),
          paramStr: '{"task":{"name":"标题跳转任务"}}',
        }], summary: { queued: 0, running: 0, pending: 0, success: 1, failed: 0, total: 1 }, partitions: [], partitionCount: 16 });
      }
      if (url === '/api/scheduler/queue/config') return ok({ role: 'master', retentionDays: 90 });
      return ok({ workers: [] });
    }));
    const openSpy = vi.spyOn(window, 'open').mockImplementation(() => null as any);
    const w = mountC(JobsView, { global: { plugins: [ElementPlus] } });
    await flushPromises();
    const link = w.find('.task-title-link');
    expect(link.exists()).toBe(true);
    expect(link.text()).toContain('标题跳转任务');
    await link.trigger('click');
    await flushPromises();
    expect(openSpy).toHaveBeenCalled();
    const url = String(openSpy.mock.calls[0][0]);
    expect(url).toContain('sessionid=ses_title');
    expect(url).toContain('agent=nga');
    expect(w.find('.job-drawer').exists()).toBe(false);
    openSpy.mockRestore();
  });
});
