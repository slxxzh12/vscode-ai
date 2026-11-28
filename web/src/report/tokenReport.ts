import { t } from '../i18n';
import { mdTable, fmtDateTime, mdNum } from './mdReport';

export const TOKEN_REPORT_NAME = 'token-report.md';

export interface TokenUsageRow {
  machineId: string;
  name: string;
  input: number;
  output: number;
  cacheRead: number;
  cacheWrite: number;
  messages: number;
  chatMessages: number;
  at: number;
}

export interface TokenUsageTotals {
  input: number;
  output: number;
  cacheRead: number;
  cacheWrite: number;
  messages: number;
  chatMessages: number;
}

export interface TokenStatSession {
  userId: string;
  userName: string;
  projectId: string;
  sessionId: string;
  tabName: string;
  messages: number;
  chars: number;
  lastTs: number;
}

export interface TokenStatMonth {
  userId: string;
  userName: string;
  month: string;
  messages: number;
  chars: number;
}

export interface TokenReportInput {
  enabled: boolean;
  address?: string;
  usageRows: TokenUsageRow[];
  usageTotals: TokenUsageTotals;
  sessions?: TokenStatSession[];
  months?: TokenStatMonth[];
  nameOf?: (userId: string, fallback?: string) => string;
  generatedAt?: number;
}

export function buildTokenReport(input: TokenReportInput): string {
  const out: string[] = [];
  const nameOf = input.nameOf || ((uid: string, fallback = '') => fallback || uid);
  const sessions = input.sessions || [];
  const months = input.months || [];

  out.push(`# ${t('report.token.title')}`);
  out.push('');
  out.push(`> ${t('report.generated_at')}: ${fmtDateTime(input.generatedAt ?? Date.now())}`);
  out.push(`> ${t('master.status')}: ${input.enabled ? t('master.on') : t('master.off')}${input.address ? ` (${input.address})` : ''}`);
  out.push('');

  out.push(`## ${t('report.summary')}`);
  out.push('');
  out.push(mdTable([t('report.metric'), t('report.value')], [
    [t('usage.input'), mdNum(input.usageTotals.input)],
    [t('usage.output'), mdNum(input.usageTotals.output)],
    [t('usage.cache_read'), mdNum(input.usageTotals.cacheRead)],
    [t('usage.cache_write'), mdNum(input.usageTotals.cacheWrite)],
    [t('usage.messages'), mdNum(input.usageTotals.messages)],
    [t('usage.chat_messages'), mdNum(input.usageTotals.chatMessages)],
  ]));
  out.push('');

  out.push(`## ${t('report.usage_by_machine')}`);
  out.push('');
  out.push(mdTable(
    [
      t('usage.machine'), t('usage.input'), t('usage.output'), t('usage.cache_read'),
      t('usage.cache_write'), t('usage.messages'), t('usage.chat_messages'), t('usage.last_report'),
    ],
    input.usageRows.map((r) => [
      r.name || r.machineId || '-',
      mdNum(r.input), mdNum(r.output), mdNum(r.cacheRead), mdNum(r.cacheWrite),
      mdNum(r.messages), mdNum(r.chatMessages), fmtDateTime(r.at) || '-',
    ]),
  ));
  out.push('');

  if (sessions.length) {
    out.push(`## ${t('master.sessions_title')}`);
    out.push('');
    out.push(mdTable(
      [t('master.col_user'), t('master.col_session'), t('master.col_project'), t('master.col_messages'), t('master.col_chars'), t('master.col_last')],
      sessions.map((s) => [
        nameOf(s.userId, s.userName),
        s.tabName || s.sessionId || '-',
        s.projectId || '-',
        mdNum(s.messages), mdNum(s.chars), fmtDateTime(s.lastTs) || '-',
      ]),
    ));
    out.push('');
  }

  if (months.length) {
    out.push(`## ${t('master.monthly_title')}`);
    out.push('');
    out.push(mdTable(
      [t('master.col_user'), t('report.month'), t('master.col_messages'), t('master.col_chars')],
      months.map((m) => [nameOf(m.userId, m.userName), m.month, mdNum(m.messages), mdNum(m.chars)]),
    ));
    out.push('');
  }

  return out.join('\n');
}
