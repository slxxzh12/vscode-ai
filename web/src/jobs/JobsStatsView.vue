<script setup lang="ts">
import { nextTick, onBeforeUnmount, onMounted, reactive, ref, watch } from 'vue';
import * as echarts from 'echarts/core';
import { LineChart, PieChart } from 'echarts/charts';
import { GridComponent, LegendComponent, TooltipComponent } from 'echarts/components';
import { CanvasRenderer } from 'echarts/renderers';
import { useTheme } from '../theme';
import { t } from '../i18n';
import { taskTypeLabel } from './format';
import { EMPTY_JOB_STATS, fetchJobStats, statusSliceLabel, type JobStats } from './jobStats';

echarts.use([PieChart, LineChart, GridComponent, TooltipComponent, LegendComponent, CanvasRenderer]);

const { isDark } = useTheme();
const filters = reactive({ status: 'all', category: 'all' as 'all' | 'peak' | 'offPeak', taskId: '' });
const dateRange = ref<[Date, Date] | null>(null);
const from = ref<number | null>(null);
const to = ref<number | null>(null);
const stats = ref<JobStats>({ ...EMPTY_JOB_STATS });
const loading = ref(false);
const error = ref('');
let timer: ReturnType<typeof setInterval> | null = null;

const statusEl = ref<HTMLElement | null>(null);
const typeEl = ref<HTMLElement | null>(null);
const periodEl = ref<HTMLElement | null>(null);
const trendEl = ref<HTMLElement | null>(null);
const periodTrendEl = ref<HTMLElement | null>(null);
const charts: Record<string, echarts.ECharts | null> = {
  status: null, type: null, period: null, trend: null, periodTrend: null,
};

async function load() {
  loading.value = true;
  try {
    stats.value = await fetchJobStats({
      status: filters.status, category: filters.category, from: from.value, to: to.value, taskId: filters.taskId,
    });
    error.value = '';
    await nextTick();
    draw();
  } catch (e: any) {
    error.value = String(e?.message || e);
  } finally {
    loading.value = false;
  }
}

function apply() {
  const range = dateRange.value;
  if (range && range[0] && range[1]) {
    const start = new Date(range[0]); start.setHours(0, 0, 0, 0);
    const end = new Date(range[1]); end.setHours(23, 59, 59, 999);
    from.value = start.getTime();
    to.value = end.getTime();
  } else {
    from.value = null;
    to.value = null;
  }
  void load();
}

function axisColors() {
  return {
    axis: isDark.value ? '#8b96a5' : '#6b7280',
    split: isDark.value ? '#2a323e' : '#e5e7eb',
    text: isDark.value ? '#c9d1d9' : '#374151',
  };
}

function pieOption(data: { name: string; value: number }[], radius: [string, string]) {
  const c = axisColors();
  return {
    tooltip: { trigger: 'item', formatter: (p: any) => `${p.name}: ${p.value} (${p.percent}%)` },
    legend: { bottom: 0, textStyle: { color: c.axis, fontSize: 11 }, type: 'scroll' },
    series: [{
      type: 'pie',
      radius,
      center: ['50%', '44%'],
      avoidLabelOverlap: true,
      itemStyle: { borderColor: isDark.value ? '#1e242c' : '#fff', borderWidth: 2, borderRadius: 4 },
      label: { color: c.text, fontSize: 11, formatter: '{b} {d}%' },
      data,
    }],
  };
}

function lineOption(dates: string[], series: { name: string; data: number[]; color?: string }[], area = false) {
  const c = axisColors();
  return {
    grid: { left: 42, right: 18, top: 30, bottom: 28 },
    tooltip: { trigger: 'axis' },
    legend: { top: 0, right: 0, type: 'scroll', textStyle: { color: c.axis, fontSize: 11 } },
    xAxis: {
      type: 'category', boundaryGap: false, data: dates,
      axisLabel: { color: c.axis, fontSize: 10 },
      axisLine: { lineStyle: { color: c.split } },
    },
    yAxis: {
      type: 'value', minInterval: 1,
      axisLabel: { color: c.axis, fontSize: 10 },
      splitLine: { lineStyle: { color: c.split } },
    },
    series: series.map((s) => ({
      name: s.name,
      type: 'line',
      smooth: true,
      symbolSize: 5,
      connectNulls: true,
      lineStyle: s.color ? { color: s.color, width: 2 } : { width: 2 },
      itemStyle: s.color ? { color: s.color } : undefined,
      areaStyle: area ? { opacity: 0.12 } : undefined,
      data: s.data,
    })),
  };
}

function mountChart(key: string, el: HTMLElement | null, option: any) {
  if (!el) return;
  let chart = charts[key];
  if (!chart) {
    chart = echarts.init(el, isDark.value ? 'dark' : null);
    charts[key] = chart;
  }
  chart.setOption(option, true);
  chart.resize();
}

function draw() {
  const s = stats.value;
  if (!s.total) return;
  const dates = s.daily.map((d) => d.date);

  mountChart('status', statusEl.value, pieOption(
    s.byStatus.map((x) => ({ name: statusSliceLabel(x.status), value: x.count })),
    ['45%', '70%'],
  ));
  mountChart('type', typeEl.value, pieOption(
    s.byType.map((x) => ({ name: taskTypeLabel(x.type), value: x.total })),
    ['38%', '66%'],
  ));
  mountChart('period', periodEl.value, pieOption(
    [
      { name: t('jobs.period.peak'), value: s.byPeriod.peak },
      { name: t('jobs.period.off_peak'), value: s.byPeriod.offPeak },
    ],
    ['45%', '70%'],
  ));
  mountChart('trend', trendEl.value, lineOption(dates, [
    { name: t('jobs.stats.total'), data: s.daily.map((d) => d.total), color: '#409eff' },
    { name: t('jobs.summary.success'), data: s.daily.map((d) => d.success), color: '#67c23a' },
    { name: t('jobs.summary.failed'), data: s.daily.map((d) => d.failed), color: '#f56c6c' },
  ], true));
  mountChart('periodTrend', periodTrendEl.value, lineOption(dates, [
    { name: t('jobs.period.peak'), data: s.daily.map((d) => d.peak), color: '#e6a23c' },
    { name: t('jobs.period.off_peak'), data: s.daily.map((d) => d.offPeak), color: '#67c23a' },
  ]));
}

function onResize() {
  for (const key of Object.keys(charts)) charts[key]?.resize();
}

onMounted(() => {
  window.addEventListener('resize', onResize);
  void load();
  timer = setInterval(() => { void load(); }, 5000);
});

onBeforeUnmount(() => {
  window.removeEventListener('resize', onResize);
  if (timer) clearInterval(timer);
  for (const key of Object.keys(charts)) { charts[key]?.dispose(); charts[key] = null; }
});

watch(isDark, async () => {
  for (const key of Object.keys(charts)) { charts[key]?.dispose(); charts[key] = null; }
  await nextTick();
  draw();
});
</script>

<template>
  <div class="jobs-stats">
    <header class="stats-head panel-card">
      <div class="head-title">
        <span class="title">{{ $t('jobs.stats.title') }}</span>
        <span class="dim">{{ $t('jobs.stats.total_jobs') }}: {{ stats.total }}</span>
      </div>
      <div class="head-filters">
        <el-select v-model="filters.status" size="small" class="f-select" @change="apply()">
          <el-option value="all" :label="$t('jobs.filter.all')" />
          <el-option value="0" :label="$t('jobs.status.queued')" />
          <el-option value="3" :label="$t('jobs.status.running')" />
          <el-option value="4" :label="$t('jobs.status.pending')" />
          <el-option value="1" :label="$t('jobs.status.success')" />
          <el-option value="2" :label="$t('jobs.status.failed')" />
        </el-select>
        <el-select v-model="filters.category" size="small" class="f-select" :placeholder="$t('jobs.filter.period')" @change="apply()">
          <el-option value="all" :label="$t('jobs.filter.period_all')" />
          <el-option value="peak" :label="$t('jobs.filter.peak')" />
          <el-option value="offPeak" :label="$t('jobs.filter.off_peak')" />
        </el-select>
        <el-date-picker
          v-model="dateRange"
          type="daterange"
          size="small"
          class="f-date"
          :start-placeholder="$t('jobs.filter.date_start')"
          :end-placeholder="$t('jobs.filter.date_end')"
          :range-separator="'→'"
          @change="apply()"
        />
        <el-input
          v-model="filters.taskId"
          size="small"
          clearable
          class="f-input"
          :placeholder="$t('jobs.filter.task')"
          @keyup.enter="apply()"
          @clear="apply()"
        />
        <el-button size="small" :loading="loading" @click="load()">{{ $t('sched.refresh') }}</el-button>
      </div>
      <div v-if="error" class="err">{{ error }}</div>
    </header>

    <el-empty v-if="!stats.total" :description="$t('jobs.stats.empty')" />
    <div class="stats-grid" v-show="stats.total">
      <el-card shadow="never" class="stat-card">
        <template #header>{{ $t('jobs.stats.status_dist') }}</template>
        <div ref="statusEl" class="chart" />
      </el-card>
      <el-card shadow="never" class="stat-card">
        <template #header>{{ $t('jobs.stats.type_dist') }}</template>
        <div ref="typeEl" class="chart" />
      </el-card>
      <el-card shadow="never" class="stat-card">
        <template #header>{{ $t('jobs.stats.period_dist') }}</template>
        <div ref="periodEl" class="chart" />
      </el-card>
      <el-card shadow="never" class="stat-card wide">
        <template #header>{{ $t('jobs.stats.trend') }}</template>
        <div ref="trendEl" class="chart" />
      </el-card>
      <el-card shadow="never" class="stat-card wide">
        <template #header>{{ $t('jobs.stats.period_trend') }}</template>
        <div ref="periodTrendEl" class="chart" />
      </el-card>
    </div>
  </div>
</template>

<style scoped>
.jobs-stats { flex: 1; min-height: 0; width: 100%; overflow: auto; scrollbar-gutter: stable; padding: 12px; box-sizing: border-box; background: var(--bg1, transparent); }
.panel-card { border: 1px solid var(--bd, var(--border-color, #333)); border-radius: 10px; background: var(--bg2, transparent); }
.stats-head { display: flex; align-items: center; gap: 10px; flex-wrap: wrap; padding: 10px 12px; margin-bottom: 12px; }
.head-title { display: flex; align-items: baseline; gap: 8px; margin-right: auto; }
.head-title .title { font-weight: 600; font-size: 15px; }
.dim { opacity: .65; font-size: 12px; }
.head-filters { display: flex; align-items: center; gap: 8px; flex-wrap: wrap; }
.f-select { width: 120px; }
.f-date { width: 260px !important; }
.f-input { width: 180px; }
.err { width: 100%; color: #f56c6c; font-size: 12px; }
.stats-grid { display: grid; grid-template-columns: repeat(3, minmax(0, 1fr)); gap: 12px; }
.stat-card { border-radius: 10px; }
.stat-card.wide { grid-column: span 3; }
.stat-card :deep(.el-card__header) { padding: 10px 14px; font-size: 13px; font-weight: 600; }
.stat-card :deep(.el-card__body) { padding: 10px 12px; }
.chart { height: 260px; }
@media (max-width: 900px) {
  .stats-grid { grid-template-columns: 1fr; }
  .stat-card.wide { grid-column: span 1; }
}
</style>
