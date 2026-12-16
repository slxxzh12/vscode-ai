import { describe, it, expect, vi, afterEach } from 'vitest';
import {
  summarize, aggregateByAuthor, bucketKey, bucketTrend, bucketAuthorTrend, buildDateBuckets, fetchDocStats, presetRange,
  type DocStatEntry, type DocStatCommit, type DocStatCategory,
} from './docStat';

const e = (category: string, entry: string, author: string, email: string, date: string): DocStatEntry =>
  ({ category, entry, isVersion: false, author, email, date });
const c = (category: string, author: string, email: string, date: string): DocStatCommit =>
  ({ category, hash: author + date, short: author, author, email, date, subject: '', files: [] });
const cat = (key: string): DocStatCategory => ({ key, dir: '/d', ok: true });

describe('summarize', () => {
  it('按类别统计新增条目/提交，含配置但为 0 的类别', () => {
    const s = summarize(
      [e('knowledge', 'a.md', 'Ann', 'a@x', '2026-09-02'), e('solution', 'US1', 'Bob', 'b@x', '2026-09-03')],
      [c('knowledge', 'Ann', 'a@x', '2026-09-02')],
      [cat('knowledge'), cat('solution'), cat('rules')],
    );
    expect(s.totalEntries).toBe(2);
    expect(s.totalCommits).toBe(1);
    expect(s.byCategory.knowledge).toEqual({ entries: 1, commits: 1 });
    expect(s.byCategory.solution).toEqual({ entries: 1, commits: 0 });
    expect(s.byCategory.rules).toEqual({ entries: 0, commits: 0 });
  });
});

describe('aggregateByAuthor', () => {
  it('按邮箱合并，累计条目/提交并按类别拆分，按提交数降序', () => {
    const rows = aggregateByAuthor(
      [e('knowledge', 'a.md', 'Ann', 'a@x', '2026-09-02'), e('solution', 'US1', 'Ann', 'a@x', '2026-09-03'), e('rules', 'r.md', 'Bob', 'b@x', '2026-09-04')],
      [c('knowledge', 'Ann', 'a@x', '2026-09-02'), c('rules', 'Bob', 'b@x', '2026-09-04'), c('solution', 'Bob', 'b@x', '2026-09-05')],
    );
    expect(rows[0].author).toBe('Bob');
    expect(rows[0].commits).toBe(2);
    expect(rows[0].entries).toBe(1);
    expect(rows[0].byCategory.rules).toEqual({ entries: 1, commits: 1 });
    const ann = rows.find((r) => r.author === 'Ann')!;
    expect(ann.entries).toBe(2);
    expect(ann.commits).toBe(1);
    expect(ann.byCategory.solution).toEqual({ entries: 1, commits: 0 });
  });
});

describe('bucketKey', () => {
  it('日/周/月分桶', () => {
    expect(bucketKey('2026-09-02T10:00:00', 'day')).toBe('2026-09-02');
    expect(bucketKey('2026-09-02T10:00:00', 'week')).toBe('2026-08-31'); // 周三 → 周一
    expect(bucketKey('2026-09-30T10:00:00', 'month')).toBe('2026-09');
  });
});

describe('bucketTrend', () => {
  it('分桶升序、series 与桶对齐、保留空类别', () => {
    const t = bucketTrend(
      [
        { date: '2026-09-02T10:00:00', category: 'knowledge' },
        { date: '2026-09-09T10:00:00', category: 'knowledge' },
        { date: '2026-09-02T10:00:00', category: 'rules' },
      ],
      'week',
      ['knowledge', 'rules', 'solution'],
    );
    expect(t.buckets).toEqual(['2026-08-31', '2026-09-07']);
    const k = t.series.find((s) => s.key === 'knowledge')!;
    const r = t.series.find((s) => s.key === 'rules')!;
    const s = t.series.find((s) => s.key === 'solution')!;
    expect(k.values).toEqual([1, 1]);
    expect(r.values).toEqual([1, 0]);
    expect(s.values).toEqual([0, 0]);
  });
});

describe('bucketAuthorTrend', () => {
  it('按作者拆分日/周/月时间序列，横轴覆盖完整区间', () => {
    const entries = [
      e('knowledge', 'a.md', 'Ann', 'a@x', '2026-09-02T10:00:00'),
      e('knowledge', 'b.md', 'Ann', 'a@x', '2026-09-03T10:00:00'),
      e('solution', 'US1', 'Bob', 'b@x', '2026-09-03T10:00:00'),
    ];
    expect(buildDateBuckets('2026-09-01', '2026-09-04', 'day')).toEqual([
      '2026-09-01', '2026-09-02', '2026-09-03', '2026-09-04',
    ]);
    const day = bucketAuthorTrend(entries, [], 'entries', 'day', { since: '2026-09-01', until: '2026-09-04' });
    expect(day.buckets).toEqual(['2026-09-01', '2026-09-02', '2026-09-03', '2026-09-04']);
    expect(day.series.map((s) => s.name)).toEqual(['Ann', 'Bob']);
    expect(day.series[0].values).toEqual([0, 1, 1, 0]);
    expect(day.series[1].values).toEqual([0, 0, 1, 0]);

    const week = bucketAuthorTrend(entries, [], 'entries', 'week', { since: '2026-09-01', until: '2026-09-14' });
    expect(week.buckets).toEqual(['2026-08-31', '2026-09-07', '2026-09-14']);
    expect(week.series[0].values).toEqual([2, 0, 0]);

    const month = bucketAuthorTrend(entries, [], 'entries', 'month', { since: '2026-08-01', until: '2026-09-30' });
    expect(month.buckets).toEqual(['2026-08', '2026-09']);
    expect(month.series[0].values).toEqual([0, 2]);
  });
});

describe('presetRange', () => {
  const today = new Date(2026, 8, 15); // 2026-09-15
  it('最近一个月 / 半年 / 一年均以今天为终点', () => {
    expect(presetRange('month', today)).toEqual({ since: '2026-08-15', until: '2026-09-15' });
    expect(presetRange('halfYear', today)).toEqual({ since: '2026-03-15', until: '2026-09-15' });
    expect(presetRange('year', today)).toEqual({ since: '2025-09-15', until: '2026-09-15' });
  });
  it('回退到不存在的日期时收敛到月末', () => {
    expect(presetRange('month', new Date(2026, 2, 31))).toEqual({ since: '2026-02-28', until: '2026-03-31' });
  });
});

describe('fetchDocStats', () => {
  afterEach(() => vi.unstubAllGlobals());
  const params = { since: '2026-09-01', until: '2026-09-10' };

  it('POST /api/doc-stats 成功返回', async () => {
    const calls: Array<{ url: string; init: RequestInit }> = [];
    vi.stubGlobal('fetch', vi.fn(async (url: string, init: RequestInit) => {
      calls.push({ url, init });
      return { ok: true, status: 200, json: async () => ({ categories: [], entries: [], commits: [] }) };
    }));
    await fetchDocStats(params);
    expect(calls[0].url).toBe('/api/doc-stats');
    expect(calls[0].init.method).toBe('POST');
  });

  it('显式 categories 写入请求体', async () => {
    const calls: Array<{ url: string; init: RequestInit }> = [];
    vi.stubGlobal('fetch', vi.fn(async (url: string, init: RequestInit) => {
      calls.push({ url, init });
      return { ok: true, status: 200, json: async () => ({ categories: [], entries: [], commits: [] }) };
    }));
    await fetchDocStats({ ...params, categories: [{ key: 'solution', dir: 'D:/sol', kind: 'version' }] });
    expect(JSON.parse(String(calls[0].init.body)).categories)
      .toEqual([{ key: 'solution', dir: 'D:/sol', kind: 'version' }]);
  });

  it('失败：拼 error 与 message', async () => {
    vi.stubGlobal('fetch', vi.fn(async () => ({ ok: false, status: 400, json: async () => ({ error: 'bad date' }) })));
    await expect(fetchDocStats(params)).rejects.toThrow('bad date');
  });
});
