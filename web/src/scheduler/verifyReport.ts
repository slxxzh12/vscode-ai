export interface VerifyCommandResult {
  command: string;
  exitCode: number | null;
  timedOut: boolean;
  ok: boolean;
}

export type VerifyAcceptanceStatus = 'pass' | 'fail' | 'n/a' | 'unknown';

export interface VerifyAcceptanceItem {
  id: string;
  text: string;
  status: VerifyAcceptanceStatus;
  note: string;
}

export interface VerifyReport {
  us: string;
  branch: string | null;
  commit: string | null;
  base: string;
  generatedAt: string;
  changedFiles: string[];
  commands: Record<string, VerifyCommandResult>;
  acceptance: VerifyAcceptanceItem[];
  result: 'pass' | 'fail';
  error: string | null;
}

export const VERIFY_COMMANDS = ['test', 'build', 'package'] as const;

// 读取某作业的自验证报告；不存在（404）或读取失败都返回 null，由界面显示空态。
export async function loadVerifyReport(jobId: string, us?: string): Promise<VerifyReport | null> {
  if (!jobId) return null;
  const qs = us ? `?us=${encodeURIComponent(us)}` : '';
  try {
    const res = await fetch(`/api/scheduler/jobs/${encodeURIComponent(jobId)}/verify-report${qs}`);
    if (!res.ok) return null;
    return (await res.json()) as VerifyReport;
  } catch {
    return null;
  }
}

export function verifyReportUrl(jobId: string, us: string | undefined, ext: '' | '.md'): string {
  const qs = us ? `?us=${encodeURIComponent(us)}` : '';
  return `/api/scheduler/jobs/${encodeURIComponent(jobId)}/verify-report${ext}${qs}`;
}
