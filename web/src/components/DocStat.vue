<script setup lang="ts">
import { ref, computed, onMounted, onBeforeUnmount, watch } from 'vue';
import { t } from '../i18n';
import {
  defaultDocRange, fetchDocStats, summarize, aggregateByAuthor, bucketTrend,
  type DocStatsResult, type DocStatGranularity, type DocStatMetric,
} from '../docStat';
import { toCsv, zipStamp, downloadZip } from '../csv';
import { DOC_SLOTS } from '../docUpdate';
import AutoCommitTasks from './AutoCommitTasks.vue';
import ReportExportDialog from '../report/ReportExportDialog.vue';
import { buildDocStatReport, DOC_STAT_REPORT_NAME } from '../report/docStatReport';

const RANGE_KEY = 'devflow-docstat-range';
function loadSavedRange(): { since: string; until: string } | null {
  try {
    const raw = localStorage.getItem(RANGE_KEY);
    if (!raw) return null;
    const j = JSON.parse(raw);
    const ok = (s: unknown): s is string => typeof s === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(s);
    if (ok(j?.since) && ok(j?.until) && j.since <= j.until) return { since: j.since, until: j.until };
  } catch { /* ignore */ }
  return null;
}
function saveRange() {
  try { localStorage.setItem(RANGE_KEY, JSON.stringify({ since: since.value, until: until.value })); } catch { /* ignore */ }
}
const init = defaultDocRange();
const savedRange = loadSavedRange();
const since = ref(savedRange?.since || init.since);
const until = ref(savedRange?.until || init.until);
let seq = 0;
const loading = ref(false);
const error = ref('');
const result = ref<DocStatsResult | null>(null);
const catFilter = ref('');
const authorFilter = ref('');
const metric = ref<DocStatMetric>('entries');
const authorMetric = ref<DocStatMetric>('entries');
const granularity = ref<DocStatGranularity>('week');
const exporting = ref(false);
const subTab = ref<'stats' | 'auto'>('stats');
const reportOpen = ref(false);

interface DirItem { key: string; dir: string; kind: 'files' | 'version'; label?: string }
const DIRS_KEY = 'devflow-docstat-dirs';
const dirs = ref<DirItem[]>([]);
let dirsLoaded = false;
function baseName(p: string): string {
  const s = String(p || '').split(/[\\/]/);
  return s[s.length - 1] || String(p || '');
}
function nextCustomKey(): string {
  let n = 1;
  while (dirs.value.some((d) => d.key === `custom:${n}`)) n += 1;
  return `custom:${n}`;
}
function normalizeDirItem(raw: any): DirItem | null {
  if (!raw || typeof raw !== 'object') return null;
  const dir = String(raw.dir || '').trim();
  if (!dir) return null;
  const kind = raw.kind === 'version' ? 'version' : 'files';
  const key = String(raw.key || '').trim() || `custom:${Math.random().toString(36).slice(2, 8)}`;
  const label = typeof raw.label === 'string' && raw.label.trim() ? raw.label.trim() : undefined;
  return { key, dir, kind, ...(label ? { label } : {}) };
}
function loadSavedDirs(): DirItem[] {
  try {
    const raw = JSON.parse(localStorage.getItem(DIRS_KEY) || 'null');
    if (!Array.isArray(raw)) return [];
    return raw.map(normalizeDirItem).filter(Boolean) as DirItem[];
  } catch { return []; }
}
function saveDirs() {
  if (!dirsLoaded) return;
  try { localStorage.setItem(DIRS_KEY, JSON.stringify(dirs.value)); } catch { /* ignore */ }
}
async function prefillFromPipeline(): Promise<DirItem[]> {
  try {
    const st = await fetch('/api/doc-update').then((x) => (x.ok ? x.json() : null));
    if (!st || typeof st !== 'object') return [];
    const out: DirItem[] = [];
    for (const slot of DOC_SLOTS) {
      if (slot === 'code') continue;
      const src = (st as any)?.[slot];
      const path = String(src?.path || '').trim();
      if (!src?.selected || !path) continue;
      out.push({ key: slot, dir: path, kind: slot === 'solution' ? 'version' : 'files' });
    }
    return out;
  } catch { return []; }
}
async function loadDirs() {
  const saved = loadSavedDirs();
  dirs.value = saved.length ? saved : await prefillFromPipeline();
  dirsLoaded = true;
}
function addDir() {
  dirs.value.push({ key: nextCustomKey(), dir: '', kind: 'files' });
}
function removeDir(i: number) { dirs.value.splice(i, 1); }
async function importFromPipeline() {
  const list = await prefillFromPipeline();
  if (list.length) dirs.value = list;
  saveDirs();
}
watch(dirs, saveDirs, { deep: true });

const CAT_KEYS = ['solution', 'rules', 'knowledge', 'experience', 'workflow', 'skills'];
const GRANS: DocStatGranularity[] = ['day', 'week', 'month'];

function catLabel(key: string): string {
  if (CAT_KEYS.includes(key)) return t('docstat.cat.' + key);
  const hit = dirs.value.find((d) => d.key === key);
  return hit ? (hit.label || baseName(hit.dir) || key) : key;
}

const categories = computed(() => result.value?.categories ?? []);
const summary = computed(() => (result.value ? summarize(result.value.entries, result.value.commits, result.value.categories) : null));
const rows = computed(() => (result.value ? aggregateByAuthor(result.value.entries, result.value.commits) : []));
const detail = computed(() => {
  const list = result.value?.entries ?? [];
  return list
    .filter((e) => (!catFilter.value || e.category === catFilter.value)
      && (!authorFilter.value || (e.email || e.author) === authorFilter.value))
    .slice()
    .sort((a, b) => b.date.localeCompare(a.date));
});
const trend = computed(() => {
  if (!result.value) return { buckets: [] as string[], series: [] as { key: string; values: number[] }[] };
  const items = metric.value === 'entries'
    ? result.value.entries.map((e) => ({ date: e.date, category: e.category }))
    : result.value.commits.map((c) => ({ date: c.date, category: c.category }));
  return bucketTrend(items, granularity.value, categories.value.map((c) => c.key));
});
const trendMax = computed(() => {
  let max = 1;
  for (const s of trend.value.series) for (const v of s.values) if (v > max) max = v;
  return max;
});
const failedCats = computed(() => categories.value.filter((c) => !c.ok));

async function run() {
  if (since.value > until.value) { error.value = t('gitstat.bad_range'); return; }
  if (loading.value) return;
  const my = ++seq;
  loading.value = true;
  error.value = '';
  try {
    const categories = dirs.value
      .filter((d) => d.dir.trim())
      .map((d) => ({ key: d.key, dir: d.dir.trim(), kind: d.kind }));
    const r = await fetchDocStats({ since: since.value, until: until.value, categories });
    if (my !== seq) return;
    result.value = r;
    saveRange();
  } catch (e: any) {
    if (my !== seq) return;
    error.value = String(e?.message || e);
  } finally {
    if (my === seq) loading.value = false;
  }
}

onMounted(async () => {
  await loadDirs();
  void run();
});
onBeforeUnmount(() => { seq += 1; });

async function exportCsv() {
  if (!result.value || !summary.value) return;
  exporting.value = true;
  try {
    const catRows = Object.entries(summary.value.byCategory).map(([k, v]) => [catLabel(k), v.entries, v.commits]);
    const authorRows = rows.value.map((r) => [r.author, r.email, r.entries, r.commits]);
    const entryRows = (result.value.entries || []).map((e) => [catLabel(e.category), e.entry, e.author, e.email, e.date]);
    await downloadZip(`docstat-${zipStamp()}.zip`, [
      { name: 'doc-overview.csv', content: toCsv([t('docstat.col.category'), t('docstat.col.entries'), t('docstat.col.commits')], catRows) },
      { name: 'doc-authors.csv', content: toCsv([t('docstat.col.author'), t('docstat.col.email'), t('docstat.col.entries'), t('docstat.col.commits')], authorRows) },
      { name: 'doc-entries.csv', content: toCsv([t('docstat.col.category'), t('docstat.col.entry'), t('docstat.col.author'), t('docstat.col.email'), t('docstat.col.date')], entryRows) },
    ]);
  } catch (e: any) {
    alert(t('codestat.export_failed', { msg: e?.message || String(e) }));
  } finally {
    exporting.value = false;
  }
}

function buildReport(): string {
  if (!result.value || !summary.value) return '';
  return buildDocStatReport({
    range: result.value.range,
    summary: summary.value,
    rows: rows.value,
    categories: categories.value.map((c) => ({ key: c.key })),
    categoryLabel: catLabel,
    trend: trend.value,
  });
}
</script>

<template>
  <div class="ds">
    <div class="subnav">
      <button :class="{ on: subTab === 'stats' }" @click="subTab = 'stats'">{{ $t('docstat.tab.stats') }}</button>
      <button :class="{ on: subTab === 'auto' }" @click="subTab = 'auto'">{{ $t('docstat.tab.auto') }}</button>
    </div>
    <template v-if="subTab === 'stats'">
    <div class="form">
      <label class="fld"><span>{{ $t('gitstat.since') }}</span><input v-model="since" type="date" /></label>
      <label class="fld"><span>{{ $t('gitstat.until') }}</span><input v-model="until" type="date" /></label>
      <button class="go" :disabled="loading" @click="run">{{ loading ? $t('gitstat.querying') : $t('gitstat.query') }}</button>
      <button class="ghost" :disabled="exporting || !result" @click="exportCsv">{{ $t('codestat.export') }}</button>
      <button class="ghost" :disabled="!result" @click="reportOpen = true">{{ $t('report.export') }}</button>
    </div>

    <div class="dirs">
      <div class="dirs-head">
        <span class="dirs-title">{{ $t('docstat.dirs.title') }}</span>
        <button class="ghost sm" @click="importFromPipeline">{{ $t('docstat.dirs.from_pipeline') }}</button>
        <button class="ghost sm" @click="addDir">{{ $t('docstat.dirs.add') }}</button>
      </div>
      <div v-for="(d, i) in dirs" :key="d.key" class="dirrow">
        <input v-model="d.dir" :placeholder="$t('docstat.dirs.placeholder')" spellcheck="false" />
        <button class="rm" :title="$t('docstat.dirs.remove')" @click="removeDir(i)">×</button>
      </div>
      <div v-if="!dirs.length" class="hint">{{ $t('docstat.dirs.empty') }}</div>
    </div>

    <div v-if="error" class="err">{{ error }}</div>
    <div v-if="result && !categories.length" class="hint">{{ $t('docstat.need_config') }}</div>

    <div v-if="result && categories.length" class="res">
      <div v-for="c in failedCats" :key="c.key" class="warn">{{ $t('docstat.dir_failed', { dir: c.dir }) }}</div>

      <section v-if="summary" class="block">
        <h3 class="sub">{{ $t('docstat.summary') }}</h3>
        <div class="cards">
          <div class="card"><b>{{ summary.totalEntries }}</b><span>{{ $t('docstat.stat.entries') }}</span></div>
          <div class="card"><b>{{ summary.totalCommits }}</b><span>{{ $t('docstat.stat.commits') }}</span></div>
          <div v-for="c in categories" :key="c.key" class="card">
            <b>{{ summary.byCategory[c.key]?.entries || 0 }} / {{ summary.byCategory[c.key]?.commits || 0 }}</b>
            <span>{{ catLabel(c.key) }}</span>
          </div>
        </div>
      </section>

      <section class="block">
        <h3 class="sub">{{ $t('docstat.by_author') }}</h3>
        <div class="trendctrl">
          <label class="fld"><span>{{ $t('docstat.trend.metric') }}</span>
            <select v-model="authorMetric">
              <option value="entries">{{ $t('docstat.trend.entries') }}</option>
              <option value="commits">{{ $t('docstat.trend.commits') }}</option>
            </select>
          </label>
          <span class="dimhint">{{ $t('docstat.dimension_hint') }}</span>
        </div>
        <div class="tblwrap">
          <table class="tbl">
            <thead><tr>
              <th>{{ $t('docstat.col.author') }}</th>
              <th>{{ $t('docstat.col.email') }}</th>
              <th v-for="c in categories" :key="c.key" class="num">{{ catLabel(c.key) }}</th>
              <th class="num">{{ $t('docstat.total') }}</th>
            </tr></thead>
            <tbody>
              <tr v-for="r in rows" :key="r.author + r.email">
                <td>{{ r.author }}</td>
                <td class="mono">{{ r.email }}</td>
                <td v-for="c in categories" :key="c.key" class="num">{{ (r.byCategory[c.key]?.[authorMetric]) || 0 }}</td>
                <td class="num strong">{{ authorMetric === 'entries' ? r.entries : r.commits }}</td>
              </tr>
              <tr v-if="!rows.length"><td :colspan="categories.length + 3" class="empty">{{ $t('docstat.empty') }}</td></tr>
              <tr v-if="rows.length && summary" class="totalrow">
                <td>{{ $t('docstat.total') }}</td>
                <td></td>
                <td v-for="c in categories" :key="c.key" class="num">{{ (summary.byCategory[c.key]?.[authorMetric]) || 0 }}</td>
                <td class="num strong">{{ authorMetric === 'entries' ? summary.totalEntries : summary.totalCommits }}</td>
              </tr>
            </tbody>
          </table>
        </div>
      </section>

      <section class="block">
        <h3 class="sub">{{ $t('docstat.trend') }}</h3>
        <div class="trendctrl">
          <label class="fld"><span>{{ $t('docstat.trend.metric') }}</span>
            <select v-model="metric">
              <option value="entries">{{ $t('docstat.trend.entries') }}</option>
              <option value="commits">{{ $t('docstat.trend.commits') }}</option>
            </select>
          </label>
          <div class="grans">
            <button v-for="g in GRANS" :key="g" class="gr" :class="{ on: granularity === g }" @click="granularity = g">{{ $t('docstat.gran.' + g) }}</button>
          </div>
        </div>
        <div v-if="trend.buckets.length" class="chart">
          <div v-for="(b, i) in trend.buckets" :key="b" class="col">
            <div class="bars">
              <div v-for="s in trend.series" :key="s.key" class="seg" :class="'c-' + s.key" :style="{ height: Math.round((s.values[i] / trendMax) * 100) + '%' }" :title="catLabel(s.key) + ': ' + s.values[i]"></div>
            </div>
            <span class="xlab">{{ b }}</span>
          </div>
        </div>
        <div v-else class="empty">{{ $t('docstat.empty') }}</div>
        <div class="legend">
          <span v-for="s in trend.series" :key="s.key" class="lg"><i :class="'c-' + s.key"></i>{{ catLabel(s.key) }}</span>
        </div>
      </section>

      <section class="block">
        <h3 class="sub">{{ $t('docstat.details') }}</h3>
        <div class="filters">
          <select v-model="catFilter">
            <option value="">{{ $t('docstat.filter.all') }}</option>
            <option v-for="c in categories" :key="c.key" :value="c.key">{{ catLabel(c.key) }}</option>
          </select>
          <select v-model="authorFilter">
            <option value="">{{ $t('docstat.filter.all') }}</option>
            <option v-for="r in rows" :key="r.author + r.email" :value="r.email || r.author">{{ r.author }}</option>
          </select>
        </div>
        <table class="tbl">
          <thead><tr>
            <th>{{ $t('docstat.col.category') }}</th>
            <th>{{ $t('docstat.col.entry') }}</th>
            <th>{{ $t('docstat.col.author') }}</th>
            <th>{{ $t('docstat.col.date') }}</th>
          </tr></thead>
          <tbody>
            <tr v-for="e in detail" :key="e.category + e.entry">
              <td>{{ catLabel(e.category) }}</td>
              <td class="mono">{{ e.entry }}</td>
              <td>{{ e.author }}</td>
              <td>{{ e.date.slice(0, 10) }}</td>
            </tr>
            <tr v-if="!detail.length"><td colspan="4" class="empty">{{ $t('docstat.empty') }}</td></tr>
          </tbody>
        </table>
      </section>
    </div>
    </template>
    <AutoCommitTasks v-else />
    <ReportExportDialog
      :open="reportOpen"
      :title="$t('report.docstat.title')"
      :file-name="DOC_STAT_REPORT_NAME"
      :build="buildReport"
      @close="reportOpen = false"
    />
  </div>
</template>

<style scoped>
.ds { display: flex; flex-direction: column; min-width: 0; width: 100%; box-sizing: border-box; padding: 16px 22px; gap: 14px; }
.subnav { display: flex; gap: 4px; border-bottom: 1px solid var(--bd); margin-bottom: 2px; }
.subnav button { background: none; border: none; color: var(--tx3); padding: 8px 14px; font-size: 13px; cursor: pointer; border-bottom: 2px solid transparent; margin-bottom: -1px; }
.subnav button.on { color: var(--ac2); border-bottom-color: var(--ac2); }
.form { display: flex; flex-wrap: wrap; gap: 10px; align-items: flex-end; }
.fld { display: flex; flex-direction: column; gap: 4px; font-size: 11px; color: var(--tx3); }
.fld input, .fld select { background: var(--bg4); color: var(--tx); border: 1px solid var(--bd); border-radius: 4px; padding: 5px 8px; font-size: 13px; }
.go { background: var(--ac); color: var(--onac); border: none; border-radius: 4px; padding: 9px 36px; font-size: 14px; font-weight: 600; cursor: pointer; margin-left: auto; }
.go:disabled { opacity: .6; cursor: default; }
.ghost { background: var(--bg4); color: var(--tx3); border: 1px solid var(--bd); border-radius: 4px; padding: 9px 18px; font-size: 13px; cursor: pointer; }
.dirs { display: flex; flex-direction: column; gap: 6px; }
.dirs-head { display: flex; align-items: center; gap: 8px; }
.dirs-title { font-size: 12px; color: var(--tx3); }
.ghost.sm { padding: 4px 10px; font-size: 12px; }
.dirrow { display: flex; gap: 6px; align-items: center; }
.dirrow input { flex: 1; background: var(--bg4); color: var(--tx); border: 1px solid var(--bd); border-radius: 4px; padding: 6px 8px; font-size: 12px; font-family: ui-monospace, Consolas, monospace; }
.rm { background: transparent; border: 0; color: var(--tx3); cursor: pointer; font-size: 16px; padding: 0 6px; }
.rm:hover { color: var(--err); }
.err { padding: 6px 10px; border-radius: 4px; background: color-mix(in srgb, var(--err) 15%, transparent); color: var(--err); font-size: 12px; }
.warn { padding: 6px 10px; border-radius: 4px; background: color-mix(in srgb, var(--warn) 15%, transparent); color: var(--warn); font-size: 12px; word-break: break-all; }
.hint { padding: 10px; color: var(--tx3); font-size: 13px; }
.res { display: flex; flex-direction: column; gap: 16px; }
.block { display: flex; flex-direction: column; gap: 8px; }
.sub { color: var(--tx1); font-size: 13px; margin: 0; }
.cards { display: flex; flex-wrap: wrap; gap: 8px; }
.card { display: flex; flex-direction: column; align-items: center; min-width: 72px; padding: 6px 12px; border: 1px solid var(--bd); border-radius: 6px; background: var(--bg2); }
.card b { font-size: 18px; color: var(--tx1); }
.card span { font-size: 11px; color: var(--tx3); }
.tbl { width: 100%; border-collapse: collapse; font-size: 12px; }
.tbl th, .tbl td { text-align: left; padding: 5px 8px; border-bottom: 1px solid var(--bd2); }
.tbl th { color: var(--tx3); font-weight: 600; }
.mono { font-family: ui-monospace, Consolas, monospace; word-break: break-all; }
.empty { color: var(--tx4); text-align: center; }
.trendctrl { display: flex; align-items: flex-end; gap: 14px; }
.grans { display: flex; gap: 4px; }
.gr { background: var(--bg4); color: var(--tx3); border: 1px solid var(--bd); border-radius: 4px; padding: 4px 12px; font-size: 12px; cursor: pointer; }
.gr.on { color: var(--ac2); border-color: var(--ac2); }
.chart { display: flex; align-items: flex-end; gap: 6px; height: 160px; padding: 8px 0; overflow-x: auto; }
.col { display: flex; flex-direction: column; align-items: center; min-width: 34px; flex: 1; height: 100%; justify-content: flex-end; }
.bars { display: flex; flex-direction: column-reverse; width: 100%; height: 100%; justify-content: flex-start; }
.seg { width: 100%; min-height: 1px; }
.xlab { font-size: 10px; color: var(--tx4); margin-top: 4px; white-space: nowrap; }
.legend { display: flex; flex-wrap: wrap; gap: 10px; font-size: 11px; color: var(--tx3); }
.lg { display: inline-flex; align-items: center; gap: 4px; }
.lg i { width: 10px; height: 10px; border-radius: 2px; display: inline-block; }
.c-solution, .lg .c-solution { background: #7c3aed; }
.c-rules, .lg .c-rules { background: #dc2626; }
.c-knowledge, .lg .c-knowledge { background: #2563eb; }
.c-experience, .lg .c-experience { background: #16a34a; }
.c-workflow, .lg .c-workflow { background: #d97706; }
.c-skills, .lg .c-skills { background: #0891b2; }
.filters { display: flex; gap: 8px; }
.filters select { background: var(--bg4); color: var(--tx); border: 1px solid var(--bd); border-radius: 4px; padding: 5px 8px; font-size: 12px; }
.dimhint { font-size: 11px; color: var(--tx4); }
.tblwrap { width: 100%; overflow-x: auto; }
.tbl .num { text-align: right; font-variant-numeric: tabular-nums; white-space: nowrap; }
.tbl td.strong { font-weight: 600; color: var(--tx1); }
.tbl tr.totalrow td { border-top: 1px solid var(--bd); color: var(--tx1); font-weight: 600; background: var(--bg2); }
</style>
