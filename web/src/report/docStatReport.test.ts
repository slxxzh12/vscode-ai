import { describe, it, expect } from 'vitest';
import { buildDocStatReport, DOC_STAT_REPORT_NAME } from './docStatReport';

describe('buildDocStatReport', () => {
  const md = buildDocStatReport({
    range: { since: '2026-01-01', until: '2026-01-31' },
    summary: { totalEntries: 3, totalCommits: 2, byCategory: { solution: { entries: 3, commits: 2 } } },
    rows: [{ author: 'Alice', email: 'a@example.com', entries: 3, commits: 2, byCategory: { solution: { entries: 3, commits: 2 } } }],
    categories: [{ key: 'solution' }],
    categoryLabel: (k) => k,
    trend: { buckets: ['2026-01'], series: [{ key: 'solution', values: [3] }] },
    generatedAt: Date.UTC(2026, 0, 31, 10, 0),
  });

  it('默认文件名为 docstat-report.md', () => {
    expect(DOC_STAT_REPORT_NAME).toBe('docstat-report.md');
  });

  it('包含标题、统计区间与贡献人', () => {
    expect(md.startsWith('# ')).toBe(true);
    expect(md).toContain('2026-01-01');
    expect(md).toContain('2026-01-31');
    expect(md).toContain('Alice');
    expect(md).toContain('a@example.com');
  });

  it('包含分类与趋势表格行', () => {
    expect(md).toContain('| solution |');
    expect(md).toContain('| 2026-01 |');
    expect(md).toContain('| 3 |');
  });

  it('趋势为空时不输出趋势表', () => {
    const empty = buildDocStatReport({
      range: { since: '2026-01-01', until: '2026-01-31' },
      summary: { totalEntries: 0, totalCommits: 0, byCategory: {} },
      rows: [],
      categories: [],
      categoryLabel: (k) => k,
      trend: { buckets: [], series: [] },
      generatedAt: Date.UTC(2026, 0, 31),
    });
    expect(empty).not.toContain('| 2026-01 |');
  });
});
