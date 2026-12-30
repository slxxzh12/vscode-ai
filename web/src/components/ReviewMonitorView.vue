<script setup lang="ts">
import { computed, onBeforeUnmount, onMounted, ref, watch } from 'vue';
import PipelineTabs from './PipelineTabs.vue';
import {
  loadPipelineState, loadReviewMonitor, saveReviewMonitor, triggerReviewScan, startReviewFix,
  type PipelineState, type PipelineUsItem,
} from '../pipeline';
import { requestSchedulerOpen } from '../scheduler/schedulerIntent';
import { t } from '../i18n';

interface ReviewRow { us: string; item: PipelineUsItem }

const props = defineProps<{
  pipelines: { id: string; name: string; solutionDir?: string }[];
  pipelineId: string;
}>();
const emit = defineEmits<{
  (e: 'switch', id: string): void;
  (e: 'add'): void;
  (e: 'remove', id: string): void;
  (e: 'rename', payload: { id: string; name: string }): void;
}>();

const reviewOn = ref(false);
const reviewBusy = ref(false);
const reviewPending = ref(0);
const reviewLastScan = ref(0);
const reviewError = ref('');
const scanBusy = ref(false);
const scanHint = ref('');
const scanError = ref('');

const state = ref<PipelineState | null>(null);
const stateError = ref('');
const stateLoading = ref(false);

const selectedUs = ref('');
const comments = ref('');
const fixBusy = ref(false);
const fixHint = ref('');
const fixError = ref('');
const fixTaskId = ref('');
const fixJobId = ref('');
const rowBusyUs = ref('');

let timer: ReturnType<typeof setInterval> | null = null;

const rows = computed<ReviewRow[]>(() => {
  const items = state.value?.items || {};
  const out: ReviewRow[] = [];
  for (const [us, item] of Object.entries(items)) {
    if (!item || item.status !== 'success') continue;
    out.push({ us, item });
  }
  return out.sort((a, b) => (Number(b.item.lastRunAt) || 0) - (Number(a.item.lastRunAt) || 0) || a.us.localeCompare(b.us));
});

watch(rows, (list) => {
  if (selectedUs.value && !list.some((r) => r.us === selectedUs.value)) selectedUs.value = '';
});

function kindLabel(kind: string): string {
  if (kind === 'review') return t('pipeline.review_fix_kind.review');
  if (kind === 'conflict') return t('pipeline.review_fix_kind.conflict');
  return kind;
}

async function loadStatus() {
  try {
    const r = await loadReviewMonitor(props.pipelineId || undefined);
    reviewOn.value = !!r.running;
    reviewPending.value = Number(r.pending || 0);
    reviewLastScan.value = Number(r.lastScanAt || 0);
    reviewError.value = String(r.error || '');
  } catch { /* ignore */ }
}

async function loadState() {
  stateLoading.value = true;
  try {
    state.value = await loadPipelineState(props.pipelineId || undefined);
    stateError.value = '';
  } catch (e: any) {
    stateError.value = String(e?.message || e);
  } finally {
    stateLoading.value = false;
  }
}

async function loadAll() {
  await Promise.all([loadStatus(), loadState()]);
}

async function toggleMonitor(e: Event) {
  const target = e.target as HTMLInputElement;
  const v = !!target.checked;
  reviewBusy.value = true;
  try {
    const r = await saveReviewMonitor(v, props.pipelineId || undefined);
    reviewOn.value = !!r.running;
    reviewPending.value = Number(r.pending || 0);
    reviewLastScan.value = Number(r.lastScanAt || 0);
    reviewError.value = String(r.error || '');
  } catch {
    target.checked = !v;
    reviewOn.value = !v;
    reviewError.value = t('pipeline.config_failed');
  } finally {
    reviewBusy.value = false;
  }
}

async function runScan() {
  if (scanBusy.value) return;
  scanBusy.value = true;
  scanHint.value = '';
  scanError.value = '';
  try {
    const r = await triggerReviewScan(props.pipelineId || undefined, true);
    if (r.error) throw new Error(r.error);
    if (r.skipped) {
      scanHint.value = t('pipeline.review_scan_skipped', { reason: r.reason || '' });
    } else {
      scanHint.value = t('pipeline.review_scan_done', {
        scheduled: Number(r.scheduled || 0),
        pending: Number(r.pending || 0),
      });
    }
    await loadAll();
  } catch (e: any) {
    scanError.value = t('pipeline.review_scan_failed', { msg: String(e?.message || e) });
  } finally {
    scanBusy.value = false;
  }
}

async function runFix(us: string) {
  const key = String(us || '').trim();
  if (!key) { fixError.value = t('pipeline.review_manual_need_us'); return; }
  if (fixBusy.value) return;
  fixBusy.value = true;
  rowBusyUs.value = key;
  fixHint.value = '';
  fixError.value = '';
  fixTaskId.value = '';
  fixJobId.value = '';
  try {
    const r = await startReviewFix({ id: props.pipelineId || undefined, us: key, comments: comments.value });
    if (!r.ok) {
      const code = String(r.error || 'fix-failed');
      throw new Error(code === 'no-conflict' ? t('pipeline.review_error_no_conflict') : code);
    }
    fixTaskId.value = String(r.taskId || '');
    fixJobId.value = String(r.jobId || '');
    fixHint.value = t('pipeline.review_manual_done', { kind: kindLabel(String(r.kind || '')), job: r.jobId || '-' });
    comments.value = '';
    await loadAll();
  } catch (e: any) {
    fixError.value = t('pipeline.review_manual_failed', { msg: String(e?.message || e) });
  } finally {
    fixBusy.value = false;
    rowBusyUs.value = '';
  }
}

function openJob(jobId: string) {
  if (jobId) requestSchedulerOpen({ jobId });
}

function openFixTask() {
  if (fixTaskId.value) requestSchedulerOpen({ taskId: fixTaskId.value, ...(fixJobId.value ? { jobId: fixJobId.value } : {}) });
  else if (fixJobId.value) requestSchedulerOpen({ jobId: fixJobId.value });
}

watch(() => props.pipelineId, () => {
  selectedUs.value = '';
  comments.value = '';
  fixHint.value = '';
  fixError.value = '';
  scanHint.value = '';
  scanError.value = '';
  void loadAll();
});

onMounted(() => {
  void loadAll();
  timer = setInterval(() => { void loadAll(); }, 5000);
});
onBeforeUnmount(() => {
  if (timer) clearInterval(timer);
  timer = null;
});
</script>

<template>
  <div class="reviewview">
    <PipelineTabs
      :pipelines="pipelines"
      :active-id="pipelineId"
      @switch="(id) => emit('switch', id)"
      @add="emit('add')"
      @remove="(id) => emit('remove', id)"
      @rename="(p) => emit('rename', p)"
    />

    <div class="review-monitor">
      <div class="review-monitor-head">
        <label class="review-toggle">
          <input type="checkbox" :checked="reviewOn" :disabled="reviewBusy" data-testid="review-monitor-toggle" @change="toggleMonitor" />
          <span>{{ $t('pipeline.monitor_review') }}</span>
        </label>
        <span class="review-state" :class="{ on: reviewOn }">{{ reviewOn ? $t('pipeline.monitor_running') : $t('pipeline.monitor_stopped') }}</span>
        <span v-if="reviewPending" class="review-meta"> · {{ $t('pipeline.monitor_pending', { count: reviewPending }) }}</span>
        <span v-if="reviewLastScan" class="review-meta"> · {{ $t('pipeline.monitor_last_scan', { time: new Date(reviewLastScan).toLocaleTimeString() }) }}</span>
        <button type="button" class="review-btn" :disabled="scanBusy" data-testid="review-scan-btn" @click="runScan">
          {{ scanBusy ? $t('pipeline.review_scanning') : $t('pipeline.review_scan') }}
        </button>
      </div>
      <div class="review-hint">{{ $t('pipeline.monitor_review_hint') }}</div>
      <div v-if="reviewError" class="review-err">{{ $t('pipeline.monitor_error', { msg: reviewError }) }}</div>
      <div v-if="scanHint" class="review-ok">{{ scanHint }}</div>
      <div v-if="scanError" class="review-err">{{ scanError }}</div>
    </div>

    <div class="review-group">
      <div class="review-group-title">{{ $t('pipeline.review_manual_title') }}</div>
      <div class="manual-row">
        <el-select v-model="selectedUs" class="manual-us" filterable :placeholder="$t('pipeline.review_manual_us_ph')">
          <el-option v-for="r in rows" :key="r.us" :label="r.us" :value="r.us" />
        </el-select>
        <button type="button" class="review-btn primary" :disabled="fixBusy || !selectedUs" data-testid="review-fix-btn" @click="runFix(selectedUs)">
          {{ fixBusy ? $t('pipeline.review_manual_running') : $t('pipeline.review_manual_btn') }}
        </button>
        <button v-if="fixJobId || fixTaskId" type="button" class="review-link" @click="openFixTask">
          {{ $t('pipeline.review_manual_view') }}
        </button>
      </div>
      <el-input v-model="comments" class="manual-comments" type="textarea" :rows="3" :placeholder="$t('pipeline.review_manual_comments_ph')" />
      <div class="review-hint">{{ $t('pipeline.review_manual_hint') }}</div>
      <div v-if="fixHint" class="review-ok">{{ fixHint }}</div>
      <div v-if="fixError" class="review-err">{{ fixError }}</div>
    </div>

    <div class="review-group">
      <div class="review-group-head">
        <div class="review-group-title">{{ $t('pipeline.review_list_title') }}</div>
        <button type="button" class="review-btn" :disabled="stateLoading" @click="loadAll">{{ $t('pipeline.review_refresh') }}</button>
      </div>
      <div v-if="stateError" class="review-err">{{ stateError }}</div>
      <el-table :data="rows" row-key="us" size="small" :empty-text="$t('pipeline.review_list_empty')" class="review-table">
        <el-table-column :label="$t('pipeline.review_col.us')" min-width="180">
          <template #default="{ row }">
            <span class="rv-us" :title="row.us">{{ row.us }}</span>
          </template>
        </el-table-column>
        <el-table-column :label="$t('pipeline.review_col.status')" width="80">
          <template #default="{ row }">{{ $t('pipeline.usdev.status.' + row.item.status) }}</template>
        </el-table-column>
        <el-table-column :label="$t('pipeline.review_col.branch')" min-width="140" show-overflow-tooltip>
          <template #default="{ row }">{{ row.item.branch || '-' }}</template>
        </el-table-column>
        <el-table-column :label="$t('pipeline.review_col.pr')" width="90">
          <template #default="{ row }">
            <a v-if="row.item.prUrl" :href="row.item.prUrl" target="_blank" rel="noopener">{{ $t('pipeline.review_open_pr') }}</a>
            <span v-else>-</span>
          </template>
        </el-table-column>
        <el-table-column :label="$t('pipeline.review_col.conflict')" width="90">
          <template #default="{ row }">
            <span class="rv-conflict" :class="{ on: row.item.reviewConflict }">
              {{ row.item.reviewConflict ? $t('pipeline.review_conflict_yes') : $t('pipeline.review_conflict_no') }}
            </span>
          </template>
        </el-table-column>
        <el-table-column :label="$t('pipeline.review_col.checked')" width="150">
          <template #default="{ row }">{{ row.item.reviewCheckedAt ? new Date(row.item.reviewCheckedAt).toLocaleString() : '-' }}</template>
        </el-table-column>
        <el-table-column :label="$t('pipeline.review_col.fix')" min-width="180">
          <template #default="{ row }">
            <div class="rv-fix">
              <span v-if="row.item.reviewFixKind" class="rv-tag">{{ kindLabel(row.item.reviewFixKind) }}</span>
              <span v-if="row.item.reviewFixAt" class="rv-time">{{ new Date(row.item.reviewFixAt).toLocaleString() }}</span>
              <span v-if="!row.item.reviewFixKind && !row.item.reviewFixAt" class="rv-none">{{ $t('pipeline.review_fix_none') }}</span>
              <span v-if="row.item.reviewError" class="rv-err">{{ row.item.reviewError }}</span>
            </div>
          </template>
        </el-table-column>
        <el-table-column :label="$t('pipeline.review_col.actions')" width="170">
          <template #default="{ row }">
            <div class="rv-actions">
              <button type="button" class="review-link" :disabled="fixBusy" :data-testid="'review-row-fix-' + row.us" @click="runFix(row.us)">
                {{ fixBusy && rowBusyUs === row.us ? $t('pipeline.review_fix_busy') : $t('pipeline.review_fix_action') }}
              </button>
              <button v-if="row.item.reviewFixJobId || row.item.lastJobId" type="button" class="review-link" @click="openJob(row.item.reviewFixJobId || row.item.lastJobId || '')">
                {{ $t('pipeline.review_fix_view') }}
              </button>
            </div>
          </template>
        </el-table-column>
      </el-table>
    </div>
  </div>
</template>

<style scoped>
.reviewview { display: flex; flex-direction: column; gap: 14px; min-width: 0; padding: 12px; box-sizing: border-box; }
.review-monitor { display: flex; flex-direction: column; gap: 6px; border: 1px solid var(--bd); border-radius: 8px; padding: 10px 12px; background: var(--bg2); }
.review-monitor-head { display: flex; align-items: center; flex-wrap: wrap; gap: 8px; }
.review-toggle { display: inline-flex; align-items: center; gap: 6px; color: var(--tx1); font-size: 13px; font-weight: 600; cursor: pointer; }
.review-state { font-size: 12px; color: var(--tx3); }
.review-state.on { color: var(--ok, #16a34a); }
.review-meta { font-size: 12px; color: var(--tx4); }
.review-btn { margin-left: auto; background: var(--bg4); border: 1px solid var(--bd); color: var(--tx2); border-radius: 4px; padding: 4px 12px; font-size: 12px; cursor: pointer; font-family: inherit; }
.review-btn:hover:not(:disabled) { border-color: var(--ac2); color: var(--tx1); }
.review-btn:disabled { opacity: .5; cursor: default; }
.review-btn.primary { margin-left: 0; background: var(--ac, #2563eb); border-color: var(--ac, #2563eb); color: var(--onac, #fff); font-weight: 600; }
.review-link { background: none; border: 0; padding: 0; color: var(--ac2, #3b82f6); cursor: pointer; font: inherit; font-size: 12px; font-weight: 600; }
.review-link:hover:not(:disabled) { text-decoration: underline; }
.review-link:disabled { opacity: .5; cursor: default; }
.review-hint { color: var(--tx4); font-size: 12px; }
.review-ok { color: var(--ok, #16a34a); font-size: 12px; }
.review-err { color: var(--err, #dc2626); font-size: 12px; }
.review-group { display: flex; flex-direction: column; gap: 8px; border: 1px solid var(--bd); border-radius: 8px; padding: 10px 12px; background: var(--bg2); min-width: 0; }
.review-group-head { display: flex; align-items: center; gap: 10px; }
.review-group-head .review-btn { margin-left: auto; }
.review-group-title { font-size: 13px; font-weight: 600; color: var(--tx1); }
.manual-row { display: flex; align-items: center; flex-wrap: wrap; gap: 8px; }
.manual-us { width: min(340px, 100%); }
.manual-comments { width: 100%; }
.rev-none, .rv-time { color: var(--tx4); font-size: 12px; }
.rv-fix { display: flex; flex-wrap: wrap; align-items: center; gap: 6px; }
.rv-tag { border: 1px solid var(--bd); border-radius: 999px; padding: 0 6px; font-size: 11px; line-height: 16px; color: var(--ac2); background: var(--bg4); }
.rv-err { color: var(--err, #dc2626); font-size: 12px; }
.rv-actions { display: flex; align-items: center; gap: 10px; flex-wrap: wrap; }
.rv-us { color: var(--tx1); font-weight: 600; }
.rv-conflict { color: var(--tx4); font-size: 12px; }
.rv-conflict.on { color: var(--err, #dc2626); font-weight: 600; }
.review-table { width: 100%; background: transparent; }
</style>
