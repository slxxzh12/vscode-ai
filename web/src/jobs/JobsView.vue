<script setup lang="ts">
import { computed, onMounted, onUnmounted, ref, watch } from 'vue';
import { t } from '../i18n';
import { loadPipelineConfig, retryPipelineUs } from '../pipeline';
import { useJobs, type Job } from './useJobs';
import { jobStatusLabel, periodLabel, periodTagType } from './format';
import { renderRemoteMarkdown } from '../markdown';
import { useMarkdownEnhance } from '../markdown-enhance/useEnhance';
import JobQueueIcon from './JobQueueIcon.vue';
import Pager from '../components/Pager.vue';
import CleanupDialog from '../scheduler/CleanupDialog.vue';
import VerifyReportPanel from '../scheduler/VerifyReportPanel.vue';
import { copyText } from '../clipboard';

const jobs = useJobs();
const props = defineProps<{ terminal?: any; onOpenSession?: (sessionId: string) => void; initialTaskId?: string; initialJobId?: string }>();
const resuming = ref(false);
let timer: ReturnType<typeof setInterval> | null = null;
onMounted(async () => {
  if (props.initialTaskId) jobs.state.taskId = props.initialTaskId;
  await jobs.refresh();
  void jobs.loadPeriodStats();
  void loadWorkers();
  void loadConfig();
  if (props.initialJobId) openJobById(props.initialJobId);
  timer = setInterval(() => { void jobs.refresh(); void jobs.loadPeriodStats(); void loadWorkers(); }, 2000);
});
function openJobById(jobId: string) {
  const hit = jobs.state.jobs.find((j) => String(j.jobId) === String(jobId));
  if (hit) openDetail(hit);
}
watch([() => props.initialTaskId, () => props.initialJobId], async ([tid, jid]) => {
  if (tid) { jobs.state.taskId = tid; await jobs.refresh(); }
  if (jid) openJobById(jid);
});
onUnmounted(() => { if (timer) clearInterval(timer); });
const detail = ref<Job | null>(null);
const cleanupOpen = ref(false);
const sortedJobs = computed(() => [...jobs.state.jobs].sort((a, b) =>
  (b.createTime || 0) - (a.createTime || 0) || String(b.jobId).localeCompare(String(a.jobId))));
const userJobs = computed(() => sortedJobs.value.filter((j) => j.groupName === 'ai-site'));
const workers = ref<any[]>([]);
const isMaster = ref(false);
const configOpen = ref(false);
const config = ref({ backend: 'sqlite', host: '', port: 3306, user: '', database: '', hasPassword: false, password: '', partitionCount: 16, retentionDays: 90 });
const priorityInput = ref(0);
const offPeakRatioText = computed(() => `${((Number(jobs.state.periodStats.offPeakRatio) || 0) * 100).toFixed(1)}%`);
const byTypeText = computed(() => jobs.state.periodStats.byType.map((x) => `${x.type} ${x.total}`).join(' · '));
async function reclassify() {
  if (!window.confirm(t('jobs.stats.reclassify_confirm'))) return;
  const r: any = await jobs.reclassify();
  await jobs.refresh();
  await jobs.loadPeriodStats();
  alert(t('jobs.stats.reclassified', { n: r?.updated ?? 0 }));
}

function openDetail(row: Job) {
  detail.value = row;
  priorityInput.value = Number(row.weight) || 0;
}
async function applyPriority() {
  if (!detail.value) return;
  const w = Number(priorityInput.value);
  if (!Number.isInteger(w) || w < -1000000 || w > 1000000) { alert(t('jobs.priority.invalid')); return; }
  try {
    await jobs.setPriority(detail.value.jobId, w);
    detail.value = { ...detail.value, weight: w };
    await jobs.refresh();
    alert(t('jobs.priority.saved'));
  } catch (e: any) {
    const msg = String(e?.message || e);
    alert(msg === 'not-adjustable' ? t('jobs.priority.not_adjustable') : msg === 'invalid-weight' ? t('jobs.priority.invalid') : msg);
  }
}
async function saveRetention() {
  const days = Number(config.value.retentionDays);
  if (!Number.isInteger(days) || days < 0 || days > 3650) { alert(t('jobs.config.retention_invalid')); return; }
  try {
    await jobs.saveRetention(days);
    alert(t('jobs.config.retention_saved'));
  } catch (e: any) {
    const msg = String(e?.message || e);
    alert(msg === 'invalid-days' ? t('jobs.config.retention_invalid') : msg);
  }
}
async function openExecution(job: Job) {
  const direct = directSessionUrl(job);
  if (direct) { window.open(direct, '_blank', 'noopener'); return; }
  const sid = sessionIdOf(job);
  if (!sid) { alert(t('jobs.session.preparing')); return; }
  const win = window.open('', '_blank');
  resuming.value = true;
  try {
    const r = await jobs.resume(job.jobId);
    if (!r || !r.ok || !r.sessionId) { win?.close(); alert(t('jobs.resume.failed')); return; }
    try { await props.terminal?.listSessions?.(); } catch { /* ignore */ }
    const url = sessionDeepLink(String(r.sessionId));
    if (win) win.location.href = url; else window.open(url, '_blank', 'noopener');
  } catch { win?.close(); alert(t('jobs.resume.failed')); }
  finally { resuming.value = false; }
}

// 作业记录里的 devflow 会话 id（s_ 开头）；nga 的 ses_ 需要先 resume 才能得到 s_。
function devflowSessionIdOf(job: Job): string {
  const r = resultOf(job);
  const p = paramOf(job);
  const s = String(r.sessionId || p.sessionId || '');
  return /^s_/.test(s) ? s : '';
}
// 用会话 id（可带 agent 类型）拼可直接恢复会话的深链。
function sessionDeepLink(sid: string, agent?: string): string {
  const q = new URLSearchParams({ sessionid: sid });
  if (agent) q.set('agent', agent);
  return `${location.origin}${location.pathname}?${q.toString()}`;
}
// 能直接拼出深链的情况：devflow 会话 id，或作业结果里已记录 agent + agent 会话 id。
function directSessionUrl(job: Job): string {
  const s = devflowSessionIdOf(job);
  if (s) return sessionDeepLink(s);
  const r = resultOf(job);
  const agent = String(r.agentId || '').trim();
  const agentSid = String(r.agentSessionId || r.ngaSessionId || '').trim();
  if (agent && agentSid) return sessionDeepLink(agentSid, agent);
  return '';
}
function sessionUrlOf(job: Job): string {
  return directSessionUrl(job);
}
// 直接拿到 s_；若作业只有 ses_(nga/id)，通过 resume 续接得到一个 devflow 会话再返回其 id。
async function resolveSessionId(job: Job): Promise<string> {
  const direct = devflowSessionIdOf(job);
  if (direct) return direct;
  const r = await jobs.resume(job.jobId);
  return r && r.ok && r.sessionId ? String(r.sessionId) : '';
}
// 复制会话链接（有直接可拼的 URL 时不再 resume）。
async function copySessionLink(job: Job) {
  try {
    const direct = directSessionUrl(job);
    const sid = direct ? '' : await resolveSessionId(job);
    const url = direct || (sid ? sessionDeepLink(sid) : '');
    if (!url) { alert(t('jobs.session.copy_fail')); return; }
    const ok = await copyText(url);
    alert(ok ? t('jobs.session.copy_ok') : t('jobs.session.copy_fail'));
  } catch { alert(t('jobs.session.copy_fail')); }
}

async function loadWorkers() {
  try { workers.value = (await jobs.loadWorkers()).workers || []; } catch { workers.value = []; }
}
async function loadConfig() {
  try { const d = await jobs.loadConfig(); config.value = { ...config.value, ...d, password: '' }; isMaster.value = d.role === 'master'; } catch { isMaster.value = false; }
}
async function saveConfig() {
  const body: any = { ...config.value };
  if (!body.password && body.hasPassword) delete body.password;
  await jobs.saveConfig(body);
  configOpen.value = false;
  alert(t('jobs.config.restart_required'));
}
async function cleanup() {
  await jobs.cleanup();
  await jobs.refresh();
}
function applyFilters() {
  jobs.state.partition = null;
  jobs.state.page = 1;
  void jobs.refresh();
}
async function savePartitions() {
  await jobs.setPartitions(config.value.partitionCount);
  configOpen.value = false;
  alert(t('jobs.config.restart_required'));
}
function jobTagType(s: number): 'success' | 'danger' | 'primary' | 'warning' | 'info' {
  return s === 1 ? 'success' : s === 2 ? 'danger' : s === 3 ? 'primary' : s === 4 ? 'warning' : 'info';
}
function taskNameOf(job: Job): string {
  try { return JSON.parse(job.paramStr || '{}').task?.name || '—'; } catch { return '—'; }
}
function formatTime(ts: number | null | undefined): string {
  if (!ts) return '—';
  return new Date(ts).toLocaleString();
}
function reportOf(job: Job): string {
  try {
    const r = JSON.parse(job.result || '{}');
    for (const k of ['reportMarkdown', 'result', 'output', 'text']) {
      if (typeof r[k] === 'string' && r[k].trim()) return r[k];
    }
    return '';
  } catch { return ''; }
}
function paramOf(job: Job): any {
  try { return JSON.parse(job.paramStr || '{}'); } catch { return {}; }
}
function resultOf(job: Job): any {
  try { return JSON.parse(job.result || '{}'); } catch { return {}; }
}
function executorOf(job: Job): string {
  const p = paramOf(job);
  const r = resultOf(job);
  return String(p.executor || r.executor || (job.groupName === 'ai-site' ? p.user : '') || 'system');
}
function sessionIdOf(job: Job): string {
  const r = resultOf(job);
  const p = paramOf(job);
  return String(r.sessionId || r.agentSessionId || r.ngaSessionId || p.sessionId || '');
}
function userOf(job: Job): string {
  return executorOf(job);
}
function ngaSessionOf(job: Job | null): string {
  if (!job) return '';
  try { return String(JSON.parse(job.result || '{}').ngaSessionId || ''); } catch { return ''; }
}
const detailReport = computed(() => (detail.value ? reportOf(detail.value) : ''));
const detailReportHtml = computed(() => (detailReport.value ? renderRemoteMarkdown(detailReport.value) : ''));
const detailReportBody = ref<HTMLElement | null>(null);
useMarkdownEnhance(detailReportHtml, detailReportBody);
const detailNgaSession = computed(() => ngaSessionOf(detail.value));
const detailReportId = computed(() => {
  if (!detail.value) return '';
  try { return String(JSON.parse(detail.value.result || '{}').reportId || ''); } catch { return ''; }
});
const detailReportArchive = computed(() => {
  if (!detail.value) return '';
  try { return String(JSON.parse(detail.value.result || '{}').reportArchivePath || ''); } catch { return ''; }
});
const detailReportUrl = computed(() => {
  if (!detail.value) return '';
  try { return String(JSON.parse(detail.value.result || '{}').reportUrl || ''); } catch { return ''; }
});
interface UsDevItem {
  us: string; status: string; branch?: string | null; commit?: string | null;
  error?: string | null; logFiles?: string[]; commands?: Record<string, { exitCode?: number | null }>;
  prUrl?: string | null; mergeStatus?: string | null; mergeProvider?: string | null;
  verify?: { result?: string | null } | null;
}
const pipelineAutoDev = ref(false);
async function loadPipelineAutoDev() {
  try { pipelineAutoDev.value = (await loadPipelineConfig()).autoDev; } catch { pipelineAutoDev.value = false; }
}
const detailUsDev = computed<{ items: UsDevItem[]; failed?: number; skipped?: string } | null>(() => {
  if (!detail.value) return null;
  try { return JSON.parse(detail.value.result || '{}').usDev || null; } catch { return null; }
});
function usLogUrl(item: UsDevItem, file: string): string {
  const jobId = detail.value?.jobId || '';
  return `/api/pipeline/logs?jobId=${encodeURIComponent(jobId)}&us=${encodeURIComponent(item.us)}&file=${encodeURIComponent(file)}`;
}
function usErrorText(code: string): string {
  const key = `pipeline.usdev.error.${code}`;
  const text = t(key);
  return text === key ? code : text;
}
async function retryUs(us: string) {
  await retryPipelineUs(us);
  await jobs.refresh();
}
onMounted(() => { void loadPipelineAutoDev(); });
</script>

<template>
  <div class="jobs-view">
    <header class="jobs-head">
      <span class="title">{{ $t('jobs.title') }}</span>
      <span class="dim">{{ jobs.state.topic }}</span>
      <button @click="jobs.refresh()">{{ $t('sched.refresh') }}</button>
      <select v-model="jobs.state.status" @change="applyFilters()">
        <option :value="null">{{ $t('jobs.filter.all') }}</option>
        <option :value="0">{{ $t('jobs.status.queued') }}</option>
        <option :value="3">{{ $t('jobs.status.running') }}</option>
        <option :value="4">{{ $t('jobs.status.pending') }}</option>
        <option :value="1">{{ $t('jobs.status.success') }}</option>
        <option :value="2">{{ $t('jobs.status.failed') }}</option>
      </select>
      <select v-model="jobs.state.category" @change="applyFilters()">
        <option value="all">{{ $t('jobs.filter.period_all') }}</option>
        <option value="peak">{{ $t('jobs.filter.peak') }}</option>
        <option value="offPeak">{{ $t('jobs.filter.off_peak') }}</option>
      </select>
      <input v-model="jobs.state.taskId" :placeholder="$t('jobs.filter.task')" @keyup.enter="applyFilters()" />
      <button @click="cleanupOpen = true">{{ $t('jobs.action.cleanup') }}</button>
      <button v-if="isMaster" @click="reclassify">{{ $t('jobs.action.reclassify') }}</button>
      <button v-if="isMaster" @click="configOpen = true; loadConfig()">{{ $t('jobs.config.title') }}</button>
    </header>
    <div class="summary">
      <div class="sum-card sum-queued"><span class="num">{{ jobs.state.summary.queued }}</span><span>{{ $t('jobs.summary.queued') }}</span></div>
      <div class="sum-card sum-running"><span class="num">{{ jobs.state.summary.running }}</span><span>{{ $t('jobs.summary.running') }}</span></div>
      <div class="sum-card sum-pending"><span class="num">{{ jobs.state.summary.pending }}</span><span>{{ $t('jobs.summary.pending') }}</span></div>
      <div class="sum-card sum-success"><span class="num">{{ jobs.state.summary.success }}</span><span>{{ $t('jobs.summary.success') }}</span></div>
      <div class="sum-card sum-failed"><span class="num">{{ jobs.state.summary.failed }}</span><span>{{ $t('jobs.summary.failed') }}</span></div>
    </div>
    <div class="summary period-summary">
      <div class="sum-card"><span class="num">{{ jobs.state.periodStats.total }}</span><span>{{ $t('jobs.stats.ai_total') }}</span></div>
      <div class="sum-card sum-peak"><span class="num">{{ jobs.state.periodStats.peak }}</span><span>{{ $t('jobs.stats.peak') }}</span></div>
      <div class="sum-card sum-offpeak"><span class="num">{{ jobs.state.periodStats.offPeak }}</span><span>{{ $t('jobs.stats.off_peak') }}</span></div>
      <div class="sum-card"><span class="num">{{ offPeakRatioText }}</span><span>{{ $t('jobs.stats.off_peak_ratio') }}</span></div>
      <div v-if="jobs.state.periodStats.byType.length" class="sum-card period-bytype">
        <span class="num">{{ byTypeText }}</span><span>{{ $t('jobs.stats.by_type') }}</span>
      </div>
    </div>
    <section class="workers">
      <span v-for="w in workers" :key="w.id" class="worker" :class="{ off: !w.online }">
        {{ w.hostport }} · {{ w.role }} · {{ w.online ? $t('jobs.worker.online') : $t('jobs.worker.offline') }} · P{{ w.partitionIds }}
      </span>
    </section>
    <section v-if="userJobs.length" class="user-jobs">
      <div class="uj-title">{{ $t('jobs.user.title') }}</div>
      <el-table :data="userJobs" size="small" stripe class="jobs-table" @row-click="openDetail">
        <el-table-column :label="$t('sched.col.status')" width="120">
          <template #default="{ row }">
            <el-tag size="small" :type="jobTagType(row.status)">{{ jobStatusLabel(row.status) }}</el-tag>
            <JobQueueIcon :status="row.status" class="st-icon" />
          </template>
        </el-table-column>
        <el-table-column :label="$t('sched.col.name')" min-width="180" show-overflow-tooltip>
          <template #default="{ row }">{{ taskNameOf(row) }}</template>
        </el-table-column>
        <el-table-column :label="$t('jobs.col.executor')" width="120" show-overflow-tooltip>
          <template #default="{ row }">{{ executorOf(row) }}</template>
        </el-table-column>
        <el-table-column :label="$t('jobs.col.period')" width="90">
          <template #default="{ row }">
            <el-tag v-if="row.category" size="small" :type="periodTagType(row.category)">{{ periodLabel(row.category) }}</el-tag>
            <span v-else class="dim">—</span>
          </template>
        </el-table-column>
        <el-table-column :label="$t('jobs.col.session')" min-width="150" show-overflow-tooltip>
          <template #default="{ row }">
            <template v-if="sessionIdOf(row)">
              <button class="sess-open" :title="sessionIdOf(row)" @click.stop="openExecution(row)">{{ sessionIdOf(row) }}</button>
              <button class="sess-linkcopy" :title="$t('jobs.session.copy_url')" @click.stop="copySessionLink(row)">🔗</button>
            </template>
            <span v-else class="dim">{{ row.status === 3 ? $t('jobs.session.preparing') : '—' }}</span>
          </template>
        </el-table-column>
        <el-table-column :label="$t('jobs.col.unique_key')" min-width="150" show-overflow-tooltip>
          <template #default="{ row }">{{ row.uniqueKey || '—' }}</template>
        </el-table-column>
        <el-table-column :label="$t('jobs.col.weight')" width="90">
          <template #default="{ row }">{{ row.weight ?? 0 }}</template>
        </el-table-column>
        <el-table-column :label="$t('jobs.col.trace_id')" min-width="140" show-overflow-tooltip>
          <template #default="{ row }"><span class="jid">{{ row.traceId || '—' }}</span></template>
        </el-table-column>
        <el-table-column :label="$t('jobs.col.time')" width="180">
          <template #default="{ row }">{{ formatTime(row.createTime) }}</template>
        </el-table-column>
        <el-table-column :label="$t('jobs.col.job')" min-width="150" show-overflow-tooltip>
          <template #default="{ row }"><span class="jid">{{ row.jobId }}</span></template>
        </el-table-column>
      </el-table>
    </section>
    <div class="job-list">
      <el-table
        :data="sortedJobs"
        size="small"
        stripe
        class="jobs-table"
        :empty-text="$t('sched.jobs.empty')"
        @row-click="openDetail"
      >
        <el-table-column :label="$t('sched.col.status')" width="120">
          <template #default="{ row }">
            <el-tag size="small" :type="jobTagType(row.status)">{{ jobStatusLabel(row.status) }}</el-tag>
            <JobQueueIcon :status="row.status" class="st-icon" />
          </template>
        </el-table-column>
        <el-table-column :label="$t('sched.col.name')" min-width="180" show-overflow-tooltip>
          <template #default="{ row }">{{ taskNameOf(row) }}</template>
        </el-table-column>
        <el-table-column :label="$t('jobs.col.executor')" width="120" show-overflow-tooltip>
          <template #default="{ row }">{{ executorOf(row) }}</template>
        </el-table-column>
        <el-table-column :label="$t('jobs.col.period')" width="90">
          <template #default="{ row }">
            <el-tag v-if="row.category" size="small" :type="periodTagType(row.category)">{{ periodLabel(row.category) }}</el-tag>
            <span v-else class="dim">—</span>
          </template>
        </el-table-column>
        <el-table-column :label="$t('jobs.col.session')" min-width="150" show-overflow-tooltip>
          <template #default="{ row }">
            <template v-if="sessionIdOf(row)">
              <button class="sess-open" :title="sessionIdOf(row)" @click.stop="openExecution(row)">{{ sessionIdOf(row) }}</button>
              <button class="sess-linkcopy" :title="$t('jobs.session.copy_url')" @click.stop="copySessionLink(row)">🔗</button>
            </template>
            <span v-else class="dim">{{ row.status === 3 ? $t('jobs.session.preparing') : '—' }}</span>
          </template>
        </el-table-column>
        <el-table-column :label="$t('jobs.col.unique_key')" min-width="150" show-overflow-tooltip>
          <template #default="{ row }">{{ row.uniqueKey || '—' }}</template>
        </el-table-column>
        <el-table-column :label="$t('jobs.col.weight')" width="90">
          <template #default="{ row }">{{ row.weight ?? 0 }}</template>
        </el-table-column>
        <el-table-column :label="$t('jobs.col.trace_id')" min-width="140" show-overflow-tooltip>
          <template #default="{ row }"><span class="jid">{{ row.traceId || '—' }}</span></template>
        </el-table-column>
        <el-table-column :label="$t('jobs.col.partition')" width="80">
          <template #default="{ row }">P{{ row.partitionId }}</template>
        </el-table-column>
        <el-table-column :label="$t('jobs.col.ip')" min-width="130" show-overflow-tooltip>
          <template #default="{ row }">{{ row.workIP || row.createIP || '—' }}</template>
        </el-table-column>
        <el-table-column :label="$t('jobs.col.time')" width="180">
          <template #default="{ row }">{{ formatTime(row.createTime) }}</template>
        </el-table-column>
        <el-table-column :label="$t('jobs.col.runtime')" width="100" align="right">
          <template #default="{ row }">{{ row.runtime != null ? `${row.runtime} ms` : '—' }}</template>
        </el-table-column>
        <el-table-column :label="$t('jobs.col.job')" min-width="150" show-overflow-tooltip>
          <template #default="{ row }"><span class="jid">{{ row.jobId }}</span></template>
        </el-table-column>
      </el-table>
    </div>
    <Pager
      v-if="jobs.state.total > 0"
      :total="jobs.state.total" :page="jobs.state.page" :page-size="jobs.state.pageSize"
      @update:page="jobs.goPage($event)" @update:page-size="jobs.setPageSize($event)"
    />
    <aside v-if="detail" class="job-drawer">
      <button class="close" @click="detail = null">×</button>
      <h3>{{ $t('jobs.detail.title') }}</h3>
      <div>jobId: {{ detail.jobId }}</div>
      <div>{{ $t('jobs.col.executor') }}: {{ executorOf(detail) }}</div>
      <div>{{ $t('jobs.col.session') }}:
        <button v-if="sessionIdOf(detail)" class="sess-open" @click="openExecution(detail)">{{ sessionIdOf(detail) }}</button>
        <button v-if="sessionIdOf(detail)" class="sess-linkcopy" :title="$t('jobs.session.copy_url')" @click="copySessionLink(detail)">🔗</button>
        <span v-if="!sessionIdOf(detail)" class="dim">{{ detail.status === 3 ? $t('jobs.session.preparing') : '—' }}</span>
      </div>
      <div v-if="sessionUrlOf(detail)" class="session-url">
        <a :href="sessionUrlOf(detail)" target="_blank" rel="noopener">{{ sessionUrlOf(detail) }}</a>
      </div>
      <div>{{ $t('jobs.col.ip') }}: {{ detail.createIP || '—' }}</div>
      <div>parentJobId: {{ detail.parentJobId || '—' }}</div>
      <div>traceId: {{ detail.traceId || '—' }}</div>
      <div>{{ $t('sched.field.topic') }}: {{ detail.topic || jobs.state.topic }}</div>
      <div>uniqueKey: {{ detail.uniqueKey || '—' }}</div>
      <div>partition: P{{ detail.partitionId }}</div>
      <div>{{ $t('jobs.col.weight') }}: {{ detail.weight ?? 0 }}</div>
      <div>status: {{ jobStatusLabel(detail.status) }} <JobQueueIcon :status="detail.status" class="st-icon" /></div>
      <div>workIP: {{ detail.workIP || '—' }}</div>
      <div>runtime: {{ detail.runtime ?? '—' }} ms</div>
      <div v-if="detail.status === 0 || detail.status === 4" class="priority-edit">
        <label>{{ $t('jobs.col.weight') }}
          <input type="number" min="-1000000" max="1000000" v-model.number="priorityInput" />
        </label>
        <button @click="applyPriority">{{ $t('jobs.action.set_priority') }}</button>
      </div>
      <div v-if="detailNgaSession" class="dim">nga session: {{ detailNgaSession }}</div>
      <div v-if="detailReportId" class="dim">{{ $t('sched.report.id') }}: {{ detailReportId }}</div>
      <div v-if="detailReportArchive" class="dim" :title="detailReportArchive">{{ $t('sched.report.archive') }}: {{ detailReportArchive }}</div>
      <div v-if="detailReportUrl" class="dim report-url"><a :href="detailReportUrl" target="_blank" rel="noopener">{{ detailReportUrl }}</a></div>
      <div v-if="detailUsDev?.items?.length" class="usdev">
        <h4>{{ $t('pipeline.usdev.title') }}</h4>
        <div v-for="it in detailUsDev.items" :key="it.us" class="usrow">
          <div class="ushead">
            <b>{{ it.us }}</b>
            <span class="dim">{{ $t('pipeline.usdev.status.' + it.status) }}</span>
            <span v-if="it.branch" class="dim">{{ it.branch }}</span>
            <span v-if="it.commit" class="dim">{{ it.commit.slice(0, 7) }}</span>
          </div>
          <div v-if="it.error" class="dim">{{ usErrorText(it.error) }}</div>
          <div v-if="it.prUrl" class="uspr">
            <a :href="it.prUrl" target="_blank" rel="noopener">{{ it.prUrl }}</a>
            <span v-if="it.mergeStatus" class="dim">· {{ $t('pipeline.usdev.merge.' + it.mergeStatus) }}</span>
          </div>
          <div v-if="it.logFiles?.length" class="uslogs">
            <a v-for="f in it.logFiles" :key="f" :href="usLogUrl(it, f)" target="_blank" rel="noopener">{{ f }}</a>
          </div>
          <VerifyReportPanel v-if="it.verify" :job-id="detail.jobId" :us="it.us" />
          <button v-if="it.status === 'failed' && pipelineAutoDev" @click="retryUs(it.us)">{{ $t('pipeline.usdev.retry') }}</button>
        </div>
      </div>
      <div v-if="detailReport" ref="detailReportBody" class="report md-body" v-html="detailReportHtml" />
      <pre v-else class="report">{{ $t('sched.report.empty') }}</pre>
      <div class="acts">
        <button v-if="detail && sessionIdOf(detail) && onOpenSession" :disabled="resuming" @click="openExecution(detail)">{{ $t('jobs.action.resume_session') }}</button>
        <button v-if="detail.status === 4" @click="jobs.approve(detail.jobId)">{{ $t('jobs.action.approve') }}</button>
        <button v-if="detail.status === 4" @click="jobs.reject(detail.jobId)">{{ $t('jobs.action.reject') }}</button>
        <button v-if="detail.status === 0 || detail.status === 3" @click="jobs.cancel(detail.jobId)">{{ $t('jobs.action.cancel') }}</button>
        <button v-if="detail.status === 2" @click="jobs.retry(detail.jobId)">{{ $t('jobs.action.retry') }}</button>
      </div>
    </aside>
    <div v-if="configOpen" class="modal">
      <h3>{{ $t('jobs.config.title') }}</h3>
      <label>{{ $t('jobs.config.backend') }}: <b>{{ config.backend }}</b></label>
      <label>{{ $t('jobs.config.host') }} <input v-model="config.host" /></label>
      <label>{{ $t('jobs.config.port') }} <input type="number" v-model.number="config.port" /></label>
      <label>{{ $t('jobs.config.user') }} <input v-model="config.user" /></label>
      <label>{{ $t('jobs.config.database') }} <input v-model="config.database" /></label>
      <label>{{ $t('jobs.config.password') }} <input type="password" v-model="config.password" :placeholder="config.hasPassword ? '******' : ''" /></label>
      <label>{{ $t('jobs.config.partition_count') }} <input type="number" v-model.number="config.partitionCount" /></label>
      <div class="dim hint">{{ $t('jobs.config.partition_hint') }}</div>
      <button @click="savePartitions()">{{ $t('jobs.config.partition_count') }}</button>
      <label>{{ $t('jobs.config.retention_days') }} <input type="number" min="0" max="3650" v-model.number="config.retentionDays" /></label>
      <div class="dim hint">{{ $t('jobs.config.retention_hint') }}</div>
      <button @click="saveRetention()">{{ $t('jobs.config.retention_days') }}</button>
      <button @click="saveConfig()">{{ $t('sched.save') }}</button>
      <button @click="configOpen = false">{{ $t('sched.cancel') }}</button>
    </div>
    <CleanupDialog :open="cleanupOpen" :role="isMaster ? 'master' : 'slave'" @close="cleanupOpen = false" @changed="jobs.refresh()" />
  </div>
</template>

<style scoped>
.jobs-view { width: 100%; height: 100%; overflow: auto; padding: 12px; box-sizing: border-box; }
.jobs-head { display: flex; align-items: center; gap: 8px; flex-wrap: wrap; }
.jobs-head .title { font-weight: 600; }
.jobs-head .dim { opacity: .6; font-size: 12px; }
.jobs-head input { width: 180px; }
.summary { display: flex; gap: 8px; margin: 12px 0; }
.sum-card { display: flex; flex-direction: column; min-width: 72px; padding: 8px 10px; border: 1px solid var(--border-color, #333); border-radius: 6px; }
.sum-card .num { font-size: 20px; font-weight: 600; }
.period-summary { flex-wrap: wrap; gap: 6px; }
.period-bytype .num { font-size: 12px; font-weight: 400; opacity: .85; }
.workers { display: flex; gap: 10px; flex-wrap: wrap; margin-bottom: 10px; font-size: 12px; opacity: .8; }
.worker.off { opacity: .45; }
.job-list { border: 1px solid var(--border-color, #333); border-radius: 6px; overflow: hidden; }
.user-jobs { margin-bottom: 12px; border: 1px solid var(--border-color, #333); border-radius: 6px; overflow: hidden; }
.user-jobs .uj-title { padding: 8px 10px; font-weight: 600; border-bottom: 1px solid var(--border-color, #333); }
.jobs-table { width: 100%; cursor: pointer; }
.sess-open { border: 0; background: transparent; padding: 0; color: var(--ac2, #3b82f6); cursor: pointer; font-family: ui-monospace, SFMono-Regular, Consolas, monospace; font-size: 12px; }
.sess-open:hover { text-decoration: underline; }
.sess-linkcopy { border: 0; background: transparent; padding: 0 2px; cursor: pointer; font-size: 12px; color: var(--ac2, #3b82f6); }
.sess-linkcopy:hover { text-decoration: underline; }
.session-url { font-size: 12px; word-break: break-all; }
.session-url a { color: var(--ac2, #3b82f6); }
.st-icon { margin-left: 6px; }
.priority-edit { display: flex; align-items: center; gap: 6px; margin: 6px 0; }
.priority-edit input { width: 90px; }
.hint { font-size: 12px; opacity: .65; }
.jid { opacity: .55; font-family: ui-monospace, SFMono-Regular, Consolas, monospace; }
.job-drawer { position: fixed; right: 0; top: 0; bottom: 0; width: 360px; overflow: auto; padding: 14px; background: var(--panel-bg, #1e1e1e); border-left: 1px solid var(--border-color, #333); z-index: 20; }
.job-drawer .close { float: right; }
.job-drawer .report { white-space: pre-wrap; word-break: break-word; font-size: 12px; max-height: 50vh; overflow: auto; }
.usdev { margin: 10px 0; padding: 8px 0; border-top: 1px solid var(--border-color, #333); }
.usdev h4 { margin: 0 0 8px; font-size: 13px; }
.usrow { padding: 6px 0; font-size: 12px; border-bottom: 1px dashed var(--border-color, #333); }
.ushead { display: flex; gap: 8px; flex-wrap: wrap; align-items: center; }
.uslogs { display: flex; gap: 8px; margin: 4px 0; }
.uspr { margin: 4px 0; word-break: break-all; }
.job-drawer .acts { display: flex; gap: 6px; margin-top: 10px; }
.modal { position: fixed; left: 50%; top: 50%; transform: translate(-50%, -50%); display: flex; flex-direction: column; gap: 8px; width: 320px; padding: 16px; background: var(--panel-bg, #1e1e1e); border: 1px solid var(--border-color, #333); border-radius: 8px; z-index: 30; }
.modal label { display: flex; justify-content: space-between; gap: 8px; }
</style>
