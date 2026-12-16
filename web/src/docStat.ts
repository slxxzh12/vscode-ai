import { defaultRange } from './gitStat';

export type DocStatGranularity = 'day' | 'week' | 'month';
export type DocStatMetric = 'entries' | 'commits';
export interface AuthorTrendSeries { key: string; name: string; values: number[] }
export interface AuthorTrend { buckets: string[]; series: AuthorTrendSeries[] }

export interface DocStatCategory { key: string; dir: string; ok: boolean; error?: string; truncated?: boolean }
export interface DocStatEntry { category: string; entry: string; isVersion: boolean; date: string; author: string; email: string }
export interface DocStatCommit {
  category: string; hash: string; short: string; author: string; email: string; date: string; subject: string;
  files: { path: string; status: string }[];
}
export interface DocStatsResult {
  range: { since: string; until: string };
  categories: DocStatCategory[];
  entries: DocStatEntry[];
  commits: DocStatCommit[];
}

export interface DocCategoryCount { entries: number; commits: number }
export interface DocSummary { totalEntries: number; totalCommits: number; byCategory: Record<string, DocCategoryCount> }
export interface DocAuthorRow {
  author: string; email: string; entries: number; commits: number;
  byCategory: Record<string, DocCategoryCount>;
}
export interface TrendSeries { key: string; values: number[] }
export interface Trend { buckets: string[]; series: TrendSeries[] }

export const defaultDocRange = defaultRange;

function authorKey(x: { author: string; email: string }): string { return x.email || x.author || ''; }

function ensureCount(map: Record<string, DocCategoryCount>, cat: string): DocCategoryCount {
  let c = map[cat];
  if (!c) { c = { entries: 0, commits: 0 }; map[cat] = c; }
  return c;
}

export function summarize(entries: DocStatEntry[], commits: DocStatCommit[], categories: DocStatCategory[]): DocSummary {
  const byCategory: Record<string, DocCategoryCount> = {};
  for (const c of categories) byCategory[c.key] = { entries: 0, commits: 0 };
  for (const e of entries) ensureCount(byCategory, e.category).entries += 1;
  for (const c of commits) ensureCount(byCategory, c.category).commits += 1;
  return { totalEntries: entries.length, totalCommits: commits.length, byCategory };
}

export function aggregateByAuthor(entries: DocStatEntry[], commits: DocStatCommit[]): DocAuthorRow[] {
  const map = new Map<string, DocAuthorRow>();
  function rowOf(x: { author: string; email: string }): DocAuthorRow {
    const k = authorKey(x);
    let r = map.get(k);
    if (!r) { r = { author: x.author, email: x.email, entries: 0, commits: 0, byCategory: {} }; map.set(k, r); }
    if (!r.author && x.author) r.author = x.author;
    if (!r.email && x.email) r.email = x.email;
    return r;
  }
  for (const e of entries) {
    const r = rowOf(e);
    r.entries += 1;
    ensureCount(r.byCategory, e.category).entries += 1;
  }
  for (const c of commits) {
    const r = rowOf(c);
    r.commits += 1;
    ensureCount(r.byCategory, c.category).commits += 1;
  }
  return [...map.values()].sort((a, b) =>
    b.commits - a.commits || b.entries - a.entries || a.author.localeCompare(b.author));
}

function pad(n: number): string { return String(n).padStart(2, '0'); }
function ymd(d: Date): string { return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`; }

export type DocRangePreset = 'month' | 'halfYear' | 'year';

// 以今天为终点回退若干个月，日期超出目标月天数时收敛到月末（如 3-31 回退 1 月 → 2-28/29）。
function shiftMonths(d: Date, months: number): Date {
  const day = d.getDate();
  const out = new Date(d.getFullYear(), d.getMonth() - months, 1);
  const last = new Date(out.getFullYear(), out.getMonth() + 1, 0).getDate();
  out.setDate(Math.min(day, last));
  return out;
}

// 快捷区间：最近一个月 / 半年 / 一年（终点为今天）。
export function presetRange(preset: DocRangePreset, today: Date = new Date()): { since: string; until: string } {
  const until = new Date(today.getFullYear(), today.getMonth(), today.getDate());
  const months = preset === 'month' ? 1 : preset === 'halfYear' ? 6 : 12;
  return { since: ymd(shiftMonths(until, months)), until: ymd(until) };
}

export function bucketKey(date: string, g: DocStatGranularity): string {
  const y = parseInt(date.slice(0, 4), 10) || 1970;
  const m = parseInt(date.slice(5, 7), 10) || 1;
  const d = parseInt(date.slice(8, 10), 10) || 1;
  const dt = new Date(y, m - 1, d);
  if (g === 'month') return `${dt.getFullYear()}-${pad(dt.getMonth() + 1)}`;
  if (g === 'week') {
    const off = (dt.getDay() + 6) % 7; // 周一为一周起点
    dt.setDate(dt.getDate() - off);
    return ymd(dt);
  }
  return ymd(dt);
}

export function bucketTrend(
  items: { date: string; category: string }[],
  g: DocStatGranularity,
  categoryOrder: string[] = [],
): Trend {
  const grid = new Map<string, Map<string, number>>();
  const catSet = new Set<string>(categoryOrder);
  for (const it of items) {
    const b = bucketKey(it.date, g);
    let m = grid.get(b);
    if (!m) { m = new Map(); grid.set(b, m); }
    m.set(it.category, (m.get(it.category) || 0) + 1);
    catSet.add(it.category);
  }
  const buckets = [...grid.keys()].sort();
  const series = [...catSet].map((cat) => ({
    key: cat,
    values: buckets.map((b) => grid.get(b)?.get(cat) || 0),
  }));
  return { buckets, series };
}

// 按日期范围生成连续的统计桶（日/周/月），用于按人折线图对齐横轴。
export function buildDateBuckets(since: string, until: string, g: DocStatGranularity): string[] {
  const m1 = /^(\d{4})-(\d{2})-(\d{2})$/.exec(String(since || ''));
  const m2 = /^(\d{4})-(\d{2})-(\d{2})$/.exec(String(until || ''));
  if (!m1 || !m2) return [];
  let cur = new Date(Number(m1[1]), Number(m1[2]) - 1, Number(m1[3]));
  const end = new Date(Number(m2[1]), Number(m2[2]) - 1, Number(m2[3]));
  if (Number.isNaN(cur.getTime()) || Number.isNaN(end.getTime()) || cur > end) return [];
  const out: string[] = [];
  const seen = new Set<string>();
  const push = (k: string) => { if (k && !seen.has(k)) { seen.add(k); out.push(k); } };
  if (g === 'month') {
    cur = new Date(cur.getFullYear(), cur.getMonth(), 1);
    while (cur <= end) {
      push(bucketKey(ymd(cur), 'month'));
      cur = new Date(cur.getFullYear(), cur.getMonth() + 1, 1);
    }
    return out;
  }
  while (cur <= end) {
    push(bucketKey(ymd(cur), g));
    cur = new Date(cur.getFullYear(), cur.getMonth(), cur.getDate() + 1);
  }
  return out;
}

// 按作者拆分的时间序列：每个人一条线，横轴为日/周/月桶。
export function bucketAuthorTrend(
  entries: DocStatEntry[],
  commits: DocStatCommit[],
  metric: DocStatMetric,
  g: DocStatGranularity,
  range?: { since: string; until: string },
): AuthorTrend {
  const items = metric === 'commits'
    ? (commits || []).map((c) => ({ date: c.date, author: c.author, email: c.email }))
    : (entries || []).map((e) => ({ date: e.date, author: e.author, email: e.email }));
  const buckets = range ? buildDateBuckets(range.since, range.until, g) : [];
  const bucketSet = new Set(buckets);
  const grid = new Map<string, Map<string, number>>();
  const names = new Map<string, string>();
  for (const it of items) {
    const key = it.email || it.author || '';
    if (!key) continue;
    if (!names.has(key)) names.set(key, it.author || it.email || key);
    const b = bucketKey(String(it.date || '').slice(0, 10), g);
    let m = grid.get(b);
    if (!m) { m = new Map(); grid.set(b, m); }
    m.set(key, (m.get(key) || 0) + 1);
    if (!bucketSet.has(b)) { bucketSet.add(b); buckets.push(b); }
  }
  buckets.sort();
  const totals = new Map<string, number>();
  for (const m of grid.values()) for (const [k, n] of m) totals.set(k, (totals.get(k) || 0) + n);
  const keys = [...names.keys()].sort((a, b) => (totals.get(b) || 0) - (totals.get(a) || 0) || a.localeCompare(b));
  return {
    buckets,
    series: keys.map((key) => ({
      key,
      name: names.get(key) || key,
      values: buckets.map((b) => grid.get(b)?.get(key) || 0),
    })),
  };
}

export interface DocStatDirInput { key: string; dir: string; kind?: 'files' | 'version' }

export async function fetchDocStats(params: { since: string; until: string; categories?: DocStatDirInput[] }): Promise<DocStatsResult> {
  const body: Record<string, unknown> = { since: params.since, until: params.until };
  if (Array.isArray(params.categories)) body.categories = params.categories;
  const res = await fetch('/api/doc-stats', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(body),
  });
  if (!res.ok) {
    let msg = `HTTP ${res.status}`;
    try {
      const j = await res.json();
      msg = (j.error || msg) + (j.message ? `：${j.message}` : '');
    } catch { /* keep status */ }
    throw new Error(msg);
  }
  return res.json() as Promise<DocStatsResult>;
}
