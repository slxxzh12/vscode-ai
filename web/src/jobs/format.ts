import { t } from '../i18n';

export const JOB_STATUS_LABEL: Record<number, string> = {
  0: 'jobs.status.queued', 1: 'jobs.status.success', 2: 'jobs.status.failed',
  3: 'jobs.status.running', 4: 'jobs.status.pending',
};
export function jobStatusLabel(s: number): string { return t(JOB_STATUS_LABEL[s] || 'jobs.status.failed'); }
export function jobStatusClass(s: number): string {
  return s === 1 ? 'ok' : s === 2 ? 'bad' : s === 3 ? 'run' : s === 4 ? 'wait' : 'queue';
}

export type JobPeriod = 'peak' | 'offPeak' | null | undefined;

export function periodLabel(p: JobPeriod): string {
  if (p === 'peak') return t('jobs.period.peak');
  if (p === 'offPeak') return t('jobs.period.off_peak');
  return '';
}

export function periodTagType(p: JobPeriod): 'warning' | 'success' | 'info' {
  if (p === 'peak') return 'warning';
  if (p === 'offPeak') return 'success';
  return 'info';
}
