<script setup lang="ts">
import { computed, nextTick, onBeforeUnmount, onMounted, ref, watch } from 'vue';
import * as echarts from 'echarts/core';
import { BarChart } from 'echarts/charts';
import { GridComponent, TooltipComponent } from 'echarts/components';
import { CanvasRenderer } from 'echarts/renderers';
import { loadPipelineState, type PipelineState } from '../pipeline';
import { requestSchedulerOpen } from '../scheduler/schedulerIntent';
import { useTheme } from '../theme';
import { t } from '../i18n';

echarts.use([BarChart, GridComponent, TooltipComponent, CanvasRenderer]);

const props = defineProps<{
  compact?: boolean;
  since?: string;
  until?: string;
  pipelines?: { id: string; name: string }[];
  pipelineId?: string;
}>();

function dayTime(value: string | undefined, end: boolean): number | null {
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(String(value || ''));
  if (!m) return null;
  const d = new Date(Number(m[1]), Number(m[2]) - 1, Number(m[3]), end ? 23 : 0, end ? 59 : 0, end ? 59 : 0, end ? 999 : 0);
  return Number.isFinite(d.getTime()) ? d.getTime() : null;
}
const rangeFrom = computed(() => dayTime(props.since, false));
const rangeTo = computed(() => dayTime(props.until, true));

const state = ref<PipelineState | null>(null);
const states = ref<{ pipelineId: string; pipelineName: string; stateObj: PipelineState }[]>([]);
const pipelineFilter = ref(String(props.pipelineId || ''));
const loading = ref(false);
const error = ref('');
let timer: ReturnType<typeof setInterval> | null = null;

watch(() => props.pipelineId, (id) => {
  pipelineFilter.value = String(id || '');
});
watch(() => props.pipelines, () => { void load(); }, { deep: true });

const DISPLAY_LIMIT = 20;
const STATUS_KEYS: Record<string, string> = {
  pending: 'codestat.docs.task_status.pending',
  running: 'codestat.docs.task_status.running',
  success: 'codestat.docs.task_status.success',
  failed: 'codestat.docs.task_status.failed',
};
function statusLabel(status: string): string {
  const key = STATUS_KEYS[status];
  return key ? t(key) : String(status || '');
}
const tasks = computed(() => {
  const from = rangeFrom.value;
  const to = rangeTo.value;
  const rows: {
    us: string; commit: string; branch: string; author: string; at: number; atText: string;
    jobId: string; status: string; error: string; mergeStatus: string;
    pipelineId: string; pipelineName: string;
  }[] = [];
  const src = states.value.length
    ? states.value
    : (state.value ? [{ pipelineId: String(props.pipelineId || ''), pipelineName: String(props.pipelines?.find((p) => p.id === props.pipelineId)?.name || ''), stateObj: state.value }] : []);
  for (const entry of src) {
    for (const [us, it] of Object.entries(entry.stateObj.items || {})) {
      const at = Number(it.lastRunAt) || Number(it.queuedAt) || Number(it.finishedAt) || 0;
      rows.push({
        us,
        commit: String(it.commit || ''),
        branch: String(it.branch || ''),
        author: String(it.docAuthor || '').trim(),
        at,
        atText: at ? new Date(at).toLocaleString() : '',
        jobId: String(it.lastJobId || ''),
        status: String(it.status || 'pending'),
        error: String(it.error || ''),
        mergeStatus: String(it.mergeStatus || ''),
        pipelineId: entry.pipelineId,
        pipelineName: entry.pipelineName,
      });
    }
  }
  return rows
    .filter((it) => !pipelineFilter.value || it.pipelineId === pipelineFilter.value)
    .filter((it) => (from == null || it.at >= from) && (to == null || it.at <= to))
    .sort((a, b) => b.at - a.at);
});
const visibleTasks = computed(() => tasks.value.slice(0, DISPLAY_LIMIT));
const hasMoreTasks = computed(() => tasks.value.length > DISPLAY_LIMIT);
const committedTasks = computed(() => tasks.value.filter((it) => !!it.commit));

// 按触发人（方案目录最近提交作者 docAuthor）分组统计
interface AuthorRow {
  author: string;
  count: number;
  lastAt: number;
  us: { us: string; commit: string; jobId: string }[];
}
const authorRows = computed<AuthorRow[]>(() => {
  const map = new Map<string, AuthorRow>();
  for (const it of committedTasks.value) {
    const key = it.author || '';
    let row = map.get(key);
    if (!row) { row = { author: key, count: 0, lastAt: 0, us: [] }; map.set(key, row); }
    row.count += 1;
    row.lastAt = Math.max(row.lastAt, it.at);
    row.us.push({ us: it.us, commit: it.commit, jobId: it.jobId });
  }
  return [...map.values()].sort((a, b) => b.count - a.count || b.lastAt - a.lastAt);
});

function usShort(us: string): string {
  const m = /US\d{6}/.exec(us);
  return m ? m[0] : us;
}

// 柱状图：横轴=触发人，纵轴=触发次数
const { isDark } = useTheme();
const chartEl = ref<HTMLElement | null>(null);
let chart: echarts.ECharts | null = null;

function disposeChart() {
  if (chart) { chart.dispose(); chart = null; }
}

function draw() {
  const el = chartEl.value;
  if (!el) { disposeChart(); return; }
  // happy-dom 等无布局环境尺寸为 0，跳过避免 canvas 初始化报错
  if (!el.clientWidth && !el.clientHeight) return;
  try {
    if (!chart) chart = echarts.init(el);
    const axis = isDark.value ? '#8b96a5' : '#6b7280';
    const split = isDark.value ? '#2a323e' : '#e5e7eb';
    const labels = authorRows.value.map((r) => r.author || t('codestat.docs.auto_stat_unknown'));
    const counts = authorRows.value.map((r) => r.count);
    chart.setOption({
      grid: { left: 36, right: 12, top: 16, bottom: 58 },
      tooltip: { trigger: 'axis', axisPointer: { type: 'shadow' } },
      xAxis: {
        type: 'category', data: labels,
        axisLabel: { color: axis, fontSize: 10, interval: 0, rotate: 30 },
        axisLine: { lineStyle: { color: split } },
      },
      yAxis: {
        type: 'value', minInterval: 1,
        axisLabel: { color: axis, fontSize: 10 },
        splitLine: { lineStyle: { color: split } },
      },
      series: [{ type: 'bar', data: counts, barMaxWidth: 36, itemStyle: { color: '#5b9bd5', borderRadius: [4, 4, 0, 0] } }],
    }, true);
    chart.resize();
  } catch { /* 忽略渲染失败，不影响列表展示 */ }
}

async function load() {
  loading.value = true;
  error.value = '';
  try {
    const list = (props.pipelines || []).filter((p) => p && p.id);
    if (list.length) {
      const results = await Promise.all(list.map(async (p) => ({
        pipelineId: p.id,
        pipelineName: String(p.name || p.id),
        stateObj: await loadPipelineState(p.id),
      })));
      states.value = results;
      state.value = null;
    } else {
      states.value = [];
      state.value = await loadPipelineState(props.pipelineId);
    }
  } catch (e: any) {
    error.value = String(e?.message || e);
  } finally {
    loading.value = false;
  }
  await nextTick();
  draw();
}

function open(jobId: string) {
  if (jobId) requestSchedulerOpen({ jobId, selectOnly: true });
}
function openPipelineJobs() {
  requestSchedulerOpen({ type: 'pipeline' });
}

function onResize() { chart?.resize(); }

watch(authorRows, async () => { await nextTick(); draw(); });
watch(isDark, async () => { await nextTick(); draw(); });

onMounted(() => {
  void load();
  timer = setInterval(() => { void load(); }, 5000);
  window.addEventListener('resize', onResize);
});
onBeforeUnmount(() => {
  if (timer) clearInterval(timer);
  window.removeEventListener('resize', onResize);
  disposeChart();
});
</script>

<template>
  <div class="act" :class="{ compact: props.compact }">
    <div class="act-head">
      <span class="act-title">{{ $t('codestat.docs.auto_tasks') }}</span>
      <span v-if="tasks.length" class="act-count">{{ $t('codestat.docs.auto_tasks_count', { n: tasks.length }) }}</span>
      <button class="act-refresh" :disabled="loading" @click="load">{{ $t('sched.refresh') }}</button>
    </div>
    <div class="act-hint">{{ $t('codestat.docs.auto_tasks_hint') }}</div>
    <div v-if="(props.pipelines || []).length" class="act-filters">
      <button
        v-if="(props.pipelines || []).length > 1"
        type="button"
        class="act-ftag"
        :class="{ on: !pipelineFilter }"
        @click="pipelineFilter = ''"
      >{{ $t('codestat.docs.auto_tasks_filter_all') }}</button>
      <button
        v-for="p in props.pipelines"
        :key="p.id"
        type="button"
        class="act-ftag"
        :class="{ on: pipelineFilter === p.id }"
        :title="p.name || p.id"
        @click="pipelineFilter = pipelineFilter === p.id ? '' : p.id"
      >{{ p.name || p.id }}</button>
    </div>
    <div v-if="error" class="act-err">{{ error }}</div>
    <div v-else-if="!tasks.length" class="act-empty">{{ $t('codestat.docs.auto_tasks_empty') }}</div>
    <template v-else>
      <div class="act-stats">
        <div class="act-stats-head">{{ $t('codestat.docs.auto_stat_title') }}</div>
        <div ref="chartEl" class="act-chart" />
        <div class="act-tbl-wrap">
          <table class="act-tbl">
            <thead>
              <tr>
                <th class="author">{{ $t('codestat.docs.auto_stat_user') }}</th>
                <th class="num">{{ $t('codestat.docs.auto_stat_count') }}</th>
                <th>{{ $t('codestat.docs.auto_stat_us') }}</th>
                <th>{{ $t('codestat.docs.auto_stat_last') }}</th>
              </tr>
            </thead>
            <tbody>
              <tr v-for="row in authorRows" :key="row.author">
                <td class="author" :title="row.author || $t('codestat.docs.auto_stat_unknown')">
                  {{ row.author || $t('codestat.docs.auto_stat_unknown') }}
                </td>
                <td class="num">{{ row.count }}</td>
                <td class="uscell">
                  <span v-for="u in row.us" :key="u.us" class="us-tag" :title="u.us">{{ usShort(u.us) }}</span>
                </td>
                <td class="last">{{ row.lastAt ? new Date(row.lastAt).toLocaleString() : '-' }}</td>
              </tr>
            </tbody>
          </table>
        </div>
      </div>
      <div class="act-list" data-testid="auto-task-list">
        <button v-for="it in visibleTasks" :key="it.pipelineId + ':' + it.us" class="act-item" :disabled="!it.jobId" @click="open(it.jobId)">
          <span class="at-main">
            <span class="at-us" :title="it.us">{{ it.us }}</span>
            <span v-if="it.pipelineName" class="at-pipe" :title="$t('codestat.docs.auto_tasks_pipeline') + ': ' + it.pipelineName">{{ it.pipelineName }}</span>
            <span class="at-status" :class="'st-' + it.status" :title="it.error || ''">{{ statusLabel(it.status) }}</span>
          </span>
          <span class="at-commit" :title="it.commit">{{ it.commit ? it.commit.slice(0, 8) : '' }}</span>
          <span class="at-branch" :title="it.branch">{{ it.branch }}</span>
          <span class="at-time">{{ it.atText }}</span>
          <span class="at-go">{{ $t('codestat.docs.view_task') }} →</span>
        </button>
      </div>
      <button v-if="hasMoreTasks" type="button" class="act-more" data-testid="auto-task-more" @click="openPipelineJobs">
        {{ $t('codestat.docs.auto_tasks_more', { n: tasks.length }) }} →
      </button>
    </template>
  </div>
</template>

<style scoped>
.act { display: flex; flex-direction: column; gap: 8px; min-width: 0; }
.act-head { display: flex; align-items: baseline; gap: 10px; flex-wrap: wrap; }
.act-title { font-size: 14px; font-weight: 600; color: var(--tx1); }
.act-count { font-size: 12px; color: var(--ac2); }
.act-refresh { margin-left: auto; background: var(--bg4); border: 1px solid var(--bd); color: var(--tx2); border-radius: 4px; padding: 4px 12px; font-size: 12px; cursor: pointer; }
.act-refresh:disabled { opacity: .5; cursor: default; }
.act-hint { color: var(--tx4); font-size: 12px; }
.act-filters { display: flex; flex-wrap: wrap; gap: 4px; }
.act-ftag { border: 1px solid var(--bd); background: var(--bg2); color: var(--tx3); border-radius: 999px; padding: 2px 9px; font-size: 11px; cursor: pointer; font-family: inherit; max-width: 160px; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.act-ftag:hover { border-color: var(--ac2); color: var(--tx1); }
.act-ftag.on { background: color-mix(in srgb, var(--ac) 18%, transparent); border-color: var(--ac2); color: var(--ac2); }
.act-err { color: var(--err); font-size: 12px; }
.act-empty { color: var(--tx4); font-size: 13px; padding: 12px 0; }
.act-stats { display: flex; flex-direction: column; gap: 8px; padding-bottom: 8px; border-bottom: 1px solid var(--bd2); }
.act-stats-head { font-size: 12px; font-weight: 600; color: var(--tx2); }
.act-chart { width: 100%; height: 180px; }
.act-tbl-wrap { overflow: auto; max-height: 220px; }
.act-tbl { border-collapse: collapse; width: 100%; font-size: 12px; }
.act-tbl th, .act-tbl td { border: 1px solid var(--bd); padding: 4px 8px; text-align: left; white-space: nowrap; color: var(--tx2); }
.act-tbl th { position: sticky; top: 0; background: var(--bg4); color: var(--tx1); }
.act-tbl th.num, .act-tbl td.num { text-align: right; }
.act-tbl td.author { color: var(--tx1); font-weight: 600; max-width: 160px; overflow: hidden; text-overflow: ellipsis; }
.act-tbl td.uscell { white-space: normal; }
.act-tbl td.last { color: var(--tx4); }
.us-tag { display: inline-block; margin: 1px 4px 1px 0; padding: 0 6px; border-radius: 4px; background: var(--bg4); border: 1px solid var(--bd); color: var(--ac2); font-size: 11px; }
.act-list { display: flex; flex-direction: column; gap: 4px; }
.act-item { display: flex; align-items: center; gap: 12px; width: 100%; text-align: left; padding: 8px 12px; border: 1px solid var(--bd); border-radius: 8px; background: var(--bg2); color: var(--tx2); font-size: 13px; cursor: pointer; }
.act-item:hover:not(:disabled) { border-color: var(--ac2); background: var(--bg4); }
.act-item:disabled { opacity: .6; cursor: default; }
.at-main { display: flex; align-items: center; gap: 6px; min-width: 0; flex: 1 1 auto; }
.at-us { color: var(--tx1); font-weight: 600; min-width: 0; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.at-status { flex: none; font-size: 10px; line-height: 16px; padding: 0 6px; border-radius: 999px; border: 1px solid var(--bd); color: var(--tx3); background: var(--bg4); white-space: nowrap; }
.at-status.st-pending { color: var(--tx3); border-color: var(--bd); }
.at-status.st-running { color: var(--ac2); border-color: var(--ac2); }
.at-status.st-success { color: var(--ok, #3fb950); border-color: var(--ok, #3fb950); }
.at-status.st-failed { color: var(--err); border-color: var(--err); }
.act-more { align-self: flex-start; background: var(--bg4); border: 1px solid var(--bd); color: var(--ac2); border-radius: 6px; padding: 5px 10px; font-size: 12px; cursor: pointer; font-family: inherit; }
.act-more:hover { border-color: var(--ac2); }
.at-pipe { flex: none; max-width: 120px; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; border: 1px solid var(--bd); border-radius: 999px; padding: 0 6px; font-size: 10px; line-height: 16px; color: var(--ac2); background: var(--bg4); }
.at-commit { font-family: ui-monospace, Consolas, monospace; color: var(--ac2); }
.at-branch { color: var(--tx3); min-width: 140px; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.at-time { color: var(--tx4); }
.at-go { margin-left: auto; color: var(--ac2); font-size: 12px; }

/* compact：窄侧栏两行布局（US + 短哈希 / 分支 + 时间 + 查看），避免横向溢出 */
.act.compact .act-item {
  display: grid;
  grid-template-columns: minmax(0, 1fr) auto auto;
  grid-template-areas:
    "us us commit"
    "branch time go";
  align-items: center;
  gap: 4px 10px;
  min-width: 0;
}
.act.compact .at-main { grid-area: us; min-width: 0; }
.act.compact .at-commit { grid-area: commit; justify-self: end; }
.act.compact .at-branch { grid-area: branch; min-width: 0; }
.act.compact .at-time { grid-area: time; justify-self: end; }
.act.compact .at-go { grid-area: go; justify-self: end; margin-left: 0; }
.act.compact .act-chart { height: 140px; }
.act.compact .act-tbl { font-size: 11px; }
.act.compact .act-tbl-wrap { max-height: 180px; }
</style>
