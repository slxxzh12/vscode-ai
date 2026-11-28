import { t } from '../i18n';
import { mdTable, fmtDateTime } from './mdReport';
import type { DocSummary, DocAuthorRow, Trend } from '../docStat';

export const DOC_STAT_REPORT_NAME = 'docstat-report.md';

export interface DocStatReportInput {
  range: { since: string; until: string };
  summary: DocSummary;
  rows: DocAuthorRow[];
  categories: { key: string }[];
  categoryLabel: (key: string) => string;
  trend: Trend;
  generatedAt?: number;
}

export function buildDocStatReport(input: DocStatReportInput): string {
  const { range, summary, rows, categories, categoryLabel, trend } = input;
  const out: string[] = [];

  out.push(`# ${t('report.docstat.title')}`);
  out.push('');
  out.push(`> ${t('report.generated_at')}: ${fmtDateTime(input.generatedAt ?? Date.now())}`);
  out.push(`> ${t('report.range')}: ${range.since} ~ ${range.until}`);
  out.push('');

  out.push(`## ${t('docstat.summary')}`);
  out.push('');
  out.push(mdTable([t('report.metric'), t('report.value')], [
    [t('docstat.stat.entries'), summary.totalEntries],
    [t('docstat.stat.commits'), summary.totalCommits],
  ]));
  out.push('');

  out.push(`## ${t('report.by_category')}`);
  out.push('');
  out.push(mdTable(
    [t('docstat.col.category'), t('docstat.col.entries'), t('docstat.col.commits')],
    categories.map((c) => [
      categoryLabel(c.key),
      summary.byCategory[c.key]?.entries || 0,
      summary.byCategory[c.key]?.commits || 0,
    ]),
  ));
  out.push('');

  out.push(`## ${t('docstat.by_author')}`);
  out.push('');
  out.push(mdTable(
    [t('docstat.col.author'), t('docstat.col.email'), t('docstat.col.entries'), t('docstat.col.commits')],
    rows.map((r) => [r.author || '-', r.email || '-', r.entries, r.commits]),
  ));
  out.push('');

  if (trend.buckets.length) {
    out.push(`## ${t('docstat.trend')}`);
    out.push('');
    out.push(mdTable(
      [t('report.period'), ...trend.series.map((s) => categoryLabel(s.key))],
      trend.buckets.map((b, i) => [b, ...trend.series.map((s) => s.values[i] ?? 0)]),
    ));
    out.push('');
  }

  return out.join('\n');
}
