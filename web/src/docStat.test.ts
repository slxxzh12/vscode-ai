import { describe, it, expect, vi, afterEach } from 'vitest';
import {
  summarize, aggregateByAuthor, bucketKey, bucketTrend, fetchDocStats,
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
