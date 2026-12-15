import { jobStatusLabel } from './format';

export interface JobStatsDaily {
  date: string;
  total: number;
  success: number;
  failed: number;
  other: number;
  peak: number;
  offPeak: number;
}

export interface JobStatsType {
  type: string;
  total: number;
  peak: number;
  offPeak: number;
  success: number;
  failed: number;
}

export interface JobStats {
  total: number;
  byStatus: { status: number; count: number }[];
  byType: JobStatsType[];
  byPeriod: { peak: number; offPeak: number };
  daily: JobStatsDaily[];
}

export interface JobStatsQuery {
  status: string;
  category: 'all' | 'peak' | 'offPeak';
  from: number | null;
  to: number | null;
  taskId: string;
}

export const EMPTY_JOB_STATS: JobStats = {
  total: 0,
  byStatus: [],
  byType: [],
  byPeriod: { peak: 0, offPeak: 0 },
  daily: [],
};

export function statsQueryString(q: Partial<JobStatsQuery>): string {
  const params = new URLSearchParams();
  if (q.status && q.status !== 'all') params.set('status', q.status);
  if (q.category && q.category !== 'all') params.set('category', q.category);
  if (q.from) params.set('from', String(q.from));
  if (q.to) params.set('to', String(q.to));
  if (q.taskId && q.taskId.trim()) params.set('taskId', q.taskId.trim());
  return params.toString();
}

export async function fetchJobStats(q: Partial<JobStatsQuery>): Promise<JobStats> {
  const qs = statsQueryString(q);
  const res = await fetch(`/api/scheduler/jobs/stats${qs ? `?${qs}` : ''}`);
  const text = await res.text();
  const data = text ? JSON.parse(text) : {};
  if (!res.ok) throw new Error(data.error || res.statusText);
  return {
    ...EMPTY_JOB_STATS,
    ...data,
    byPeriod: { ...EMPTY_JOB_STATS.byPeriod, ...(data.byPeriod || {}) },
    byStatus: data.byStatus || [],
    byType: data.byType || [],
    daily: data.daily || [],
  };
}

export function statusSliceLabel(status: number): string {
  return jobStatusLabel(status);
}
