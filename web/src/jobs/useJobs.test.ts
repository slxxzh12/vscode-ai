import { describe, it, expect, vi, beforeEach } from 'vitest';
import { useJobs } from './useJobs';

const calls: Array<{ url: string; method: string }> = [];
beforeEach(() => {
  calls.length = 0;
  vi.stubGlobal('fetch', vi.fn(async (url: string, init: any = {}) => {
    calls.push({ url, method: init.method || 'GET' });
    if (url.startsWith('/api/scheduler/jobs?') || url === '/api/scheduler/jobs') {
      return { ok: true, text: async () => JSON.stringify({ jobs: [{ jobId: 'j1', status: 0 }], summary: { queued: 1 }, partitions: [{ id: 0, queued: 1 }], partitionCount: 16 }) } as any;
    }
    if (url === '/api/scheduler/jobs/off-peak-stats') {
      return { ok: true, text: async () => JSON.stringify({ total: 3, peak: 1, offPeak: 2, offPeakRatio: 2 / 3, byType: [{ type: 'ai', total: 3, peak: 1, offPeak: 2 }] }) } as any;
    }
    return { ok: true, text: async () => JSON.stringify({ ok: true }) } as any;
  }));
});

describe('useJobs', () => {
  it('refresh 拉取作业与统计', async () => {
    const j = useJobs();
    await j.refresh();
    expect(j.state.jobs.length).toBe(1);
    expect(j.state.summary.queued).toBe(1);
    expect(j.state.partitions[0].id).toBe(0);
  });
  it('动作走后端', async () => {
    const j = useJobs();
    await j.approve('j1');
    await j.reject('j1');
    await j.cancel('j1');
    await j.retry('j1');
    await j.runNow('j1');
    expect(calls.map((c) => c.url)).toContain('/api/scheduler/jobs/j1/approve');
    expect(calls.map((c) => c.url)).toContain('/api/scheduler/jobs/j1/retry');
    expect(calls.map((c) => c.url)).toContain('/api/scheduler/jobs/j1/run-now');
  });
  it('按 partition 过滤', async () => {
    const j = useJobs();
    j.state.partition = 3;
    await j.refresh();
    expect(calls.some((c) => c.url.includes('partition=3'))).toBe(true);
  });
  it('按日期范围筛选作业并传给统计接口', async () => {
    const j = useJobs();
    j.state.from = 1000;
    j.state.to = 2000;
    await j.refresh();
    expect(calls.some((c) => c.url.includes('from=1000') && c.url.includes('to=2000'))).toBe(true);
    await j.loadPeriodStats();
    expect(calls.some((c) => c.url.includes('/off-peak-stats?') && c.url.includes('from=1000') && c.url.includes('to=2000'))).toBe(true);
  });
  it('按时段筛选并拉取错峰统计', async () => {
    const j = useJobs();
    j.state.category = 'offPeak';
    await j.refresh();
    expect(calls.some((c) => c.url.includes('category=offPeak'))).toBe(true);
    await j.loadPeriodStats();
    expect(j.state.periodStats.total).toBe(3);
    expect(j.state.periodStats.offPeak).toBe(2);
    expect(j.state.periodStats.byType[0].type).toBe('ai');
  });
  it('重试可携带 agent，并可获取 agent 列表', async () => {
    const bodies: Array<{ url: string; body?: string }> = [];
    vi.stubGlobal('fetch', vi.fn(async (url: string, init: any = {}) => {
      bodies.push({ url: String(url), body: typeof init.body === 'string' ? init.body : undefined });
      if (url === '/api/scheduler/agents') return { ok: true, text: async () => JSON.stringify({ agents: ['developer', 'document'] }) } as any;
      return { ok: true, text: async () => JSON.stringify({ ok: true }) } as any;
    }));
    const j = useJobs();
    await j.retry('j1', 'developer');
    const r = await j.listAgents() as { agents?: string[] };
    expect(r.agents).toEqual(['developer', 'document']);
    expect(bodies.find((b) => b.url === '/api/scheduler/jobs/j1/retry')?.body).toBe(JSON.stringify({ agent: 'developer' }));
  });
  it('保留天数 / 优先级 / 会话接口', async () => {
    const j = useJobs();
    await j.saveRetention(30);
    expect(j.state.retentionDays).toBe(30);
    await j.setPriority('j1', 5);
    await j.resume('j1');
    const urls = calls.map((c) => c.url);
    expect(urls).toContain('/api/scheduler/queue/retention');
    expect(urls).toContain('/api/scheduler/jobs/j1/priority');
    expect(urls).toContain('/api/scheduler/jobs/j1/resume');
  });
});
