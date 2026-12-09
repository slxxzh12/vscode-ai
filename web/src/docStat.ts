import { defaultRange } from './gitStat';

export type DocStatGranularity = 'day' | 'week' | 'month';
export type DocStatMetric = 'entries' | 'commits';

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
