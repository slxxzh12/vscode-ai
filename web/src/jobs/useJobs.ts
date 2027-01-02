import { reactive } from 'vue';

export interface Job {
  jobId: string; parentJobId?: string | null; topic?: string; groupName?: string | null;
  methodName?: string | null;
  uniqueKey?: string | null; partitionId: number; status: number; weight?: number; runtime?: number | null;
  createIP?: string | null; workIP?: string | null; traceId?: string | null;
  createTime: number; lastUpdateTime: number; paramStr?: string; result?: string | null;
  maxRunMilliSecond?: number;
  startTime?: number | null;
  category?: 'peak' | 'offPeak' | null;
  cleanTime?: number | null;
  retentionMs?: number | null;
}
export interface PartitionStat { id: number; queued: number; running: number; pending: number; }
export interface JobSummary { queued: number; running: number; pending: number; success: number; failed: number; total: number; }
export interface PeriodTypeStat { type: string; total: number; peak: number; offPeak: number; }
export interface PeriodStats { from?: number; to?: number; total: number; peak: number; offPeak: number; offPeakRatio: number; byType: PeriodTypeStat[]; }
export type JobCategoryFilter = 'all' | 'peak' | 'offPeak';

const EMPTY_PERIOD_STATS: PeriodStats = { total: 0, peak: 0, offPeak: 0, offPeakRatio: 0, byType: [] };

async function api(method: string, path: string, body?: unknown) {
  const init: RequestInit = { method };
  if (body !== undefined) { init.headers = { 'Content-Type': 'application/json' }; init.body = JSON.stringify(body); }
  const res = await fetch(path, init);
  const text = await res.text();
  const data = text ? JSON.parse(text) : {};
  if (!res.ok) throw new Error(data.error || res.statusText);
  return data;
}

export function useJobs() {
  const state = reactive({
    jobs: [] as Job[], summary: { queued: 0, running: 0, pending: 0, success: 0, failed: 0, total: 0 } as JobSummary,
    partitions: [] as PartitionStat[], partitionCount: 16, topic: 'scheduler.jobs', retentionDays: 90,
    recordRetentionDays: 30, onceRetentionDays: 15, role: 'master',
    status: null as number | null, partition: null as number | null, taskId: '', jobId: '', type: '',
    category: 'all',
    from: null as number | null, to: null as number | null,
    page: 1, pageSize: 50, total: 0,
    periodStats: { ...EMPTY_PERIOD_STATS } as PeriodStats,
    loading: false, error: '',
  });
  async function refresh() {
    state.loading = true;
    try {
      const q = new URLSearchParams();
      if (state.status !== null) q.set('status', String(state.status));
      if (state.partition !== null) q.set('partition', String(state.partition));
      if (state.jobId.trim()) q.set('jobId', state.jobId.trim());
      if (state.taskId.trim()) q.set('taskId', state.taskId.trim());
      if (state.type.trim()) q.set('type', state.type.trim());
      if (state.category !== 'all') q.set('category', state.category);
      if (state.from) q.set('from', String(state.from));
      if (state.to) q.set('to', String(state.to));
      q.set('page', String(state.page));
      q.set('pageSize', String(state.pageSize));
      const d = await api('GET', `/api/scheduler/jobs?${q}`);
      state.jobs = d.jobs || [];
      state.summary = { queued: 0, running: 0, pending: 0, success: 0, failed: 0, total: 0, ...(d.summary || {}) };
      state.partitions = d.partitions || [];
      state.partitionCount = d.partitionCount || 16;
      state.topic = d.topic || 'scheduler.jobs';
      state.total = typeof d.total === 'number' ? d.total : state.jobs.length;
      if (typeof d.page === 'number') state.page = d.page;
      if (typeof d.pageSize === 'number') state.pageSize = d.pageSize;
      state.error = '';
    } catch (e: any) { state.error = String(e?.message || e); }
    finally { state.loading = false; }
  }
  function goPage(page: number) { state.page = Math.max(1, Math.trunc(Number(page)) || 1); return refresh(); }
  function setPageSize(size: number) { state.pageSize = size; state.page = 1; return refresh(); }
  async function loadPeriodStats() {
    try {
      const q = new URLSearchParams();
      if (state.from) q.set('from', String(state.from));
      if (state.to) q.set('to', String(state.to));
      const qs = q.toString();
      const d = await api('GET', `/api/scheduler/jobs/off-peak-stats${qs ? `?${qs}` : ''}`);
      state.periodStats = { ...EMPTY_PERIOD_STATS, ...(d || {}) };
    } catch { /* 保留上次统计结果 */ }
  }
  const action = (name: string) => (id: string) => api('POST', `/api/scheduler/jobs/${encodeURIComponent(id)}/${name}`);
  return {
    state, refresh, goPage, setPageSize, loadPeriodStats,
    approve: action('approve'), reject: action('reject'), cancel: action('cancel'),
    runNow: action('run-now'),
    retry: (id: string, agent?: string, opts: { agentId?: string; fresh?: boolean } = {}) => api('POST', `/api/scheduler/jobs/${encodeURIComponent(id)}/retry`, {
      ...(agent !== undefined ? { agent } : {}),
      ...(opts.agentId !== undefined ? { agentId: opts.agentId } : {}),
      ...(opts.fresh ? { fresh: true } : {}),
    }),
    listAgents: () => api('GET', '/api/scheduler/agents'),
    listCliAgents: async () => {
      const d = await api('GET', '/api/agents');
      return {
        defaultId: String(d?.default || ''),
        agents: Array.isArray(d?.agents) ? d.agents.map((a: any) => ({
          id: String(a?.id || ''), name: String(a?.name || ''), cmd: String(a?.cmd || ''),
        })).filter((a: any) => a.id) : [],
      };
    },
    reclassify: () => api('POST', '/api/scheduler/jobs/reclassify'),
    cleanup: (opts?: { days?: number; all?: boolean; partitionId?: number }) => api('POST', '/api/scheduler/jobs/cleanup', opts || {}),
    cleanupPreview: (days?: number) => api('GET', `/api/scheduler/jobs/cleanup/preview${typeof days === 'number' ? `?days=${days}` : ''}`),
    cleanupAll: () => api('POST', '/api/scheduler/jobs/cleanup', { all: true }),
    loadWorkers: () => api('GET', '/api/scheduler/workers'),
    loadConfig: async () => {
      const d = await api('GET', '/api/scheduler/queue/config');
      if (typeof d.retentionDays === 'number') state.retentionDays = d.retentionDays;
      if (typeof d.recordRetentionDays === 'number') state.recordRetentionDays = d.recordRetentionDays;
      if (typeof d.onceRetentionDays === 'number') state.onceRetentionDays = d.onceRetentionDays;
      if (d.role) state.role = d.role;
      return d;
    },
    saveConfig: (body: unknown) => api('PUT', '/api/scheduler/queue/config', body),
    initConfig: (body: unknown) => api('POST', '/api/scheduler/queue/config/init', body),
    setPartitions: (count: number) => api('PUT', '/api/scheduler/queue/partitions', { count }),
    saveRetention: async (days: number) => {
      const r = await api('PUT', '/api/scheduler/queue/retention', { days });
      state.retentionDays = days;
      return r;
    },
    saveCleanupConfig: async (patch: { jobRetentionDays?: number; recordRetentionDays?: number; onceRetentionDays?: number }) => {
      const r = await api('PUT', '/api/scheduler/queue/cleanup-config', patch);
      if (typeof patch.jobRetentionDays === 'number') state.retentionDays = patch.jobRetentionDays;
      if (typeof patch.recordRetentionDays === 'number') state.recordRetentionDays = patch.recordRetentionDays;
      if (typeof patch.onceRetentionDays === 'number') state.onceRetentionDays = patch.onceRetentionDays;
      return r;
    },
    setPriority: (id: string, weight: number) => api('PUT', `/api/scheduler/jobs/${encodeURIComponent(id)}/priority`, { weight }),
    updateJobTaskConfig: (id: string, body: { workflowPath?: string; cwd?: string; agentId?: string }) =>
      api('PUT', `/api/scheduler/jobs/${encodeURIComponent(id)}/task-config`, body),
    resume: (id: string) => api('POST', `/api/scheduler/jobs/${encodeURIComponent(id)}/resume`),
  };
}
