<script setup lang="ts">
import { computed, nextTick, onMounted, onUnmounted, ref, watch } from 'vue';
import { t } from '../i18n';
import { loadPipelineConfig, retryPipelineUs } from '../pipeline';
import { useJobs, type Job } from './useJobs';
import { jobStatusLabel, periodLabel, periodTagType, taskTypeLabel, taskTypeTagType } from './format';
import { renderRemoteMarkdown } from '../markdown';
import { useMarkdownEnhance } from '../markdown-enhance/useEnhance';
import JobQueueIcon from './JobQueueIcon.vue';
import Pager from '../components/Pager.vue';
import CleanupDialog from '../scheduler/CleanupDialog.vue';
import VerifyReportPanel from '../scheduler/VerifyReportPanel.vue';
import JobPromptView from './JobPromptView.vue';
import { fetchJobPrompt, type JobPromptDetail } from './jobPrompt';
import { copyText } from '../clipboard';
import { requestWorkflowRun } from '../uiIntents';

const jobs = useJobs();
const props = defineProps<{ terminal?: any; onOpenSession?: (sessionId: string, agent?: string, workflowPath?: string) => void; initialTaskId?: string; initialJobId?: string; selectOnly?: boolean; initialType?: string }>();
const resuming = ref(false);
let timer: ReturnType<typeof setInterval> | null = null;
const jobsTableRef = ref<any>(null);
const selectedJobId = ref('');
function resetFiltersForSelect() {
  jobs.state.status = null;
  jobs.state.category = 'all';
  jobs.state.from = null;
  jobs.state.to = null;
  jobs.state.partition = null;
  jobs.state.taskId = '';
  jobs.state.jobId = '';
  jobs.state.type = '';
  jobs.state.page = 1;
}
function rowClass({ row }: { row: Job }) {
  return String(row.jobId) === String(selectedJobId.value) ? 'job-selected' : '';
}
function findJob(jobId: string): Job | undefined {
  return jobs.state.jobs.find((j) => String(j.jobId) === String(jobId));
}
async function selectJobById(jobId: string) {
  const id = String(jobId || '').trim();
  if (!id) return;
  selectedJobId.value = id;
  const hit = findJob(id);
  await nextTick();
  if (!hit) return;
  jobsTableRef.value?.setCurrentRow?.(hit);
  await nextTick();
  const rowEl = jobsTableRef.value?.$el?.querySelector?.('.job-selected, .current-row');
  rowEl?.scrollIntoView?.({ block: 'center' });
}
function applySelectFilters(tid?: string, jid?: string, type?: string) {
  resetFiltersForSelect();
  if (type) jobs.state.type = String(type).trim();
  if (jid) jobs.state.jobId = String(jid).trim();
  else if (tid) jobs.state.taskId = String(tid).trim();
}
onMounted(async () => {
  if (props.selectOnly) applySelectFilters(props.initialTaskId, props.initialJobId, props.initialType);
  else {
    if (props.initialTaskId) jobs.state.taskId = props.initialTaskId;
    if (props.initialType) jobs.state.type = String(props.initialType).trim();
  }
  await jobs.refresh();
  void jobs.loadPeriodStats();
  void loadWorkers();
  void loadConfig();
  void loadCliAgents();
  if (props.initialJobId) {
    if (props.selectOnly) await selectJobById(props.initialJobId);
    else openJobById(props.initialJobId);
  }
  timer = setInterval(async () => {
    await jobs.refresh();
    syncDetail();
    void jobs.loadPeriodStats();
    void loadWorkers();
  }, 2000);
});
function openJobById(jobId: string) {
  const hit = findJob(jobId);
  if (hit) openRow(hit);
}
watch([() => props.initialTaskId, () => props.initialJobId, () => props.selectOnly, () => props.initialType], async ([tid, jid, sel, typ]) => {
  if (sel) {
    applySelectFilters(tid, jid, typ);
    await jobs.refresh();
    if (jid) await selectJobById(jid);
    return;
  }
  if (tid) jobs.state.taskId = tid;
  if (typ) jobs.state.type = String(typ).trim();
  if (tid || typ) await jobs.refresh();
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
const initBusy = ref(false);
const config = ref({ backend: 'sqlite', host: '', port: 3306, user: '', database: '', hasPassword: false, password: '', partitionCount: 16, retentionDays: 90 });
const priorityInput = ref(0);
const dateRange = ref<[Date, Date] | null>(
  jobs.state.from && jobs.state.to ? [new Date(jobs.state.from), new Date(jobs.state.to)] : null,
);
const statusFilter = computed({
  get: () => (jobs.state.status === null ? 'all' : String(jobs.state.status)),
  set: (v: string) => { jobs.state.status = v === 'all' ? null : Number(v); },
});
const typeFilter = computed({
  get: () => (jobs.state.type ? jobs.state.type : 'all'),
  set: (v: string) => { jobs.state.type = v === 'all' ? '' : String(v || '').trim(); },
});
const TYPE_FILTER_OPTIONS = ['pipeline', 'codegen', 'ai', 'shell', 'docs', 'init', 'docscan'];
const offPeakRatioText = computed(() => `${((Number(jobs.state.periodStats.offPeakRatio) || 0) * 100).toFixed(1)}%`);
async function reclassify() {
  if (!window.confirm(t('jobs.stats.reclassify_confirm'))) return;
  const r: any = await jobs.reclassify();
  await jobs.refresh();
  await jobs.loadPeriodStats();
  alert(t('jobs.stats.reclassified', { n: r?.updated ?? 0 }));
}

const detailPrompt = ref<JobPromptDetail | null>(null);
const detailPromptLoading = ref(false);
let detailPromptSeq = 0;
async function loadDetailPrompt(row: Job | null) {
  const id = String(row?.jobId || '').trim();
  if (!id) { detailPrompt.value = null; detailPromptLoading.value = false; return; }
  const seq = ++detailPromptSeq;
  detailPromptLoading.value = true;
  try {
    const d = await fetchJobPrompt(id);
    if (seq === detailPromptSeq) detailPrompt.value = d;
  } finally {
    if (seq === detailPromptSeq) detailPromptLoading.value = false;
  }
}
const editWorkflowPath = ref('');
const editCwd = ref('');
const editAgentId = ref('');
const savingTaskConfig = ref(false);
function openDetail(row: Job) {
  detail.value = row;
  priorityInput.value = Number(row.weight) || 0;
  editWorkflowPath.value = jobTaskWorkflowPathOf(row);
  editCwd.value = jobTaskCwdOf(row);
  editAgentId.value = jobTaskAgentIdOf(row);
  if (!cliAgents.value.length) void loadCliAgents();
  void loadDetailPrompt(row);
}
async function saveTaskConfig() {
  if (!detail.value || savingTaskConfig.value) return;
  savingTaskConfig.value = true;
  try {
    const r: any = await jobs.updateJobTaskConfig(detail.value.jobId, {
      workflowPath: editWorkflowPath.value.trim(),
      cwd: editCwd.value.trim(),
      agentId: editAgentId.value.trim(),
    });
    if (r?.job) detail.value = r.job;
    await jobs.refresh();
    syncDetail();
    if (detail.value) void loadDetailPrompt(detail.value);
    alert(t('jobs.task_config.saved'));
  } catch (e: any) {
    const msg = String(e?.message || e);
    alert(msg === 'bad-snapshot' ? t('jobs.task_config.bad_snapshot') : msg);
  } finally {
    savingTaskConfig.value = false;
  }
}
const retryOpen = ref(false);
const retryTarget = ref<Job | null>(null);
const retryCliAgent = ref('');
const retryBusy = ref(false);
const retryErr = ref('');
const cliAgents = ref<{ id: string; name?: string; cmd?: string }[]>([]);
const defaultCliAgent = ref('');
function jobCliAgentOf(job: Job | null): string {
  if (!job) return '';
  return String(paramOf(job).task?.agentId || '').trim();
}
const defaultCliAgentLabel = computed(() => {
  const cur = cliAgents.value.find((a) => a.id === defaultCliAgent.value);
  const base = t('jobs.retry.agent_default');
  return cur ? `${base} · ${cur.name || cur.id}` : base;
});
async function loadCliAgents() {
  try {
    const r = await jobs.listCliAgents();
    cliAgents.value = r.agents;
    defaultCliAgent.value = r.defaultId;
  } catch { cliAgents.value = []; defaultCliAgent.value = ''; }
}
function openRetry(row: Job) {
  retryTarget.value = row;
  retryCliAgent.value = jobCliAgentOf(row);
  retryErr.value = '';
  retryBusy.value = false;
  retryOpen.value = true;
  void loadCliAgents();
}
const runNowBusy = ref('');
async function runJobNow(row: Job) {
  if (!row?.jobId || runNowBusy.value) return;
  runNowBusy.value = row.jobId;
  try {
    await jobs.runNow(row.jobId);
    await jobs.refresh();
    syncDetail();
  } catch (e: any) {
    const msg = String(e?.message || e);
    alert(msg === 'not-active' ? t('jobs.run_now.not_active') : msg);
  } finally {
    runNowBusy.value = '';
  }
}
async function confirmRetry() {
  if (!retryTarget.value || retryBusy.value) return;
  retryBusy.value = true;
  retryErr.value = '';
  try {
    await jobs.retry(retryTarget.value.jobId, undefined, {
      agentId: retryCliAgent.value.trim(), fresh: true,
    });
    retryOpen.value = false;
    await jobs.refresh();
    syncDetail();
  } catch (e: any) {
    retryErr.value = String(e?.message || e);
  } finally { retryBusy.value = false; }
}
watch(() => {
  const d = detail.value;
  return d ? `${d.jobId}:${d.status}` : '';
}, (key, old) => {
  if (!key) { detailPromptSeq += 1; detailPrompt.value = null; detailPromptLoading.value = false; return; }
  if (key !== old && detail.value) void loadDetailPrompt(detail.value);
});
function syncDetail() {
  if (!detail.value) return;
  const hit = jobs.state.jobs.find((j) => String(j.jobId) === String(detail.value!.jobId));
  if (hit) detail.value = hit;
}
function isAiJob(job: Job): boolean {
  const task = paramOf(job).task || {};
  const type = String(task.type || job.methodName || '');
  return type === 'ai' || type === 'codegen' || type === 'init' || type === 'docscan';
}
// 可打开/恢复会话：已有会话 ID，或任务已结束（可回退到 resume）。
// 排队/运行中且尚无会话的 AI 任务不可点击，避免在会话尚未建立时 resume 失败。
function canOpenJob(job: Job): boolean {
  if (sessionIdOf(job)) return true;
  if (!isAiJob(job)) return false;
  const st = Number(job.status);
  return st === 1 || st === 2;
}
function openRow(row: Job) {
  if (canOpenJob(row)) { void openExecution(row); return; }
  openDetail(row);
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
function setUrlWorkflowPath(workflowPath?: string, sessionId?: string) {
  try {
    const u = new URL(window.location.href);
    if (workflowPath) {
      u.searchParams.set('workflowPath', workflowPath);
      if (sessionId) u.searchParams.set('workflowSession', sessionId); else u.searchParams.delete('workflowSession');
    } else {
      u.searchParams.delete('workflowPath');
      u.searchParams.delete('workflowSession');
    }
    window.history.replaceState({}, '', u.pathname + u.search + u.hash);
  } catch { /* ignore */ }
}
async function openExecution(job: Job) {
  const workflowPath = jobWorkflowPathOf(job);
  const direct = directSessionInfo(job);
  if (direct) { openSessionTab(direct.sid, direct.agent, workflowPath); return; }
  resuming.value = true;
  try {
    const r = await jobs.resume(job.jobId);
    if (!r || !r.ok || !r.sessionId) {
      alert(r && r.error === 'no-session' ? t('jobs.session.preparing') : t('jobs.resume.failed'));
      return;
    }
    const sid = String(r.sessionId);
    const path = String(r.workflowPath || workflowPath || '').trim();
    try { await props.terminal?.listSessions?.(); } catch { /* ignore */ }
    openSessionTab(sid, String(r.agent || '') || undefined, path);
    if (r.created) {
      requestWorkflowRun({
        sessionId: sid,
        workflowId: String(r.workflowId || ''),
        workflowPath: path,
      });
    }
  } catch { alert(t('jobs.resume.failed')); }
  finally { resuming.value = false; }
}
function openSessionTab(sid: string, agent?: string, workflowPath?: string) {
  setUrlWorkflowPath(workflowPath, sid);
  if (props.onOpenSession) {
    if (workflowPath) props.onOpenSession(sid, agent, workflowPath);
    else props.onOpenSession(sid, agent);
    return;
  }
  window.dispatchEvent(new CustomEvent('df-open-session', {
    detail: { sessionId: sid, agent, ...(workflowPath ? { workflowPath } : {}) },
  }));
}

// 作业记录里的 devflow 会话 id（s_ 开头）；nga 的 ses_ 需要先 resume 才能得到 s_。
function devflowSessionIdOf(job: Job): string {
  const r = resultOf(job);
  const p = paramOf(job);
  const s = String(r.sessionId || r.workflowState?.sessionId || p.sessionId || p.task?.ai?.sessionId || '');
  return /^s_/.test(s) ? s : '';
}
// 用会话 id（可带 agent 类型）拼可直接恢复会话的深链。
function sessionDeepLink(sid: string, agent?: string, workflowPath?: string): string {
  const q = new URLSearchParams({ sessionid: sid });
  if (agent) q.set('agent', agent);
  if (workflowPath) { q.set('workflowPath', workflowPath); q.set('workflowSession', sid); }
  return `${location.origin}${location.pathname}?${q.toString()}`;
}
// 能直接打开页签的情况：devflow 会话 id，或作业结果里已记录 agent + agent 会话 id。
function directSessionInfo(job: Job): { sid: string; agent?: string } | null {
  const s = devflowSessionIdOf(job);
  if (s) return { sid: s };
  const r = resultOf(job);
  const agent = String(r.agentId || '').trim();
  const agentSid = String(r.agentSessionId || r.ngaSessionId || r.workflowState?.sessionId || '').trim();
  if (agent && agentSid) return { sid: agentSid, agent };
  return null;
}
// 能直接拼出深链的情况：devflow 会话 id，或作业结果里已记录 agent + agent 会话 id。
function directSessionUrl(job: Job): string {
  const info = directSessionInfo(job);
  return info ? sessionDeepLink(info.sid, info.agent, jobWorkflowPathOf(job)) : '';
}
function sessionUrlOf(job: Job): string {
  return directSessionUrl(job);
}
// 直接拿到 s_；若作业只有 ses_(nga/id)，通过 resume 续接得到一个 devflow 会话再返回其 id。
async function resolveSessionId(job: Job): Promise<string> {
  const direct = devflowSessionIdOf(job);
  if (direct) return direct;
  const r = await jobs.resume(job.jobId);
  const sid = r && r.ok && r.sessionId ? String(r.sessionId) : '';
  if (sid && r && r.workflowPath) {
    try {
      const u = new URL(window.location.href);
      u.searchParams.set('workflowPath', String(r.workflowPath));
      u.searchParams.set('workflowSession', sid);
      window.history.replaceState({}, '', u.pathname + u.search + u.hash);
    } catch { /* ignore */ }
  }
  return sid;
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
async function initQueueDb() {
  if (initBusy.value) return;
  if (config.value.backend === 'mysql' && (!String(config.value.host || '').trim() || !String(config.value.database || '').trim())) {
    alert(t('jobs.config.host_database_required'));
    return;
  }
  initBusy.value = true;
  try {
    const body: any = { ...config.value };
    if (!body.password && body.hasPassword) delete body.password;
    await jobs.initConfig(body);
    alert(t('jobs.config.init_ok'));
  } catch (e: any) {
    alert(`${t('jobs.config.init_failed')}: ${e?.message || e}`);
  } finally {
    initBusy.value = false;
  }
}
async function cleanup() {
  await jobs.cleanup();
  await jobs.refresh();
}
function applyFilters() {
  const range = dateRange.value;
  if (range && range[0] && range[1]) {
    const from = new Date(range[0]); from.setHours(0, 0, 0, 0);
    const to = new Date(range[1]); to.setHours(23, 59, 59, 999);
    jobs.state.from = from.getTime();
    jobs.state.to = to.getTime();
  } else {
    jobs.state.from = null;
    jobs.state.to = null;
  }
  jobs.state.partition = null;
  jobs.state.page = 1;
  void jobs.refresh();
  void jobs.loadPeriodStats();
}
async function savePartitions() {
  await jobs.setPartitions(config.value.partitionCount);
  configOpen.value = false;
  alert(t('jobs.config.restart_required'));
}
function jobTagType(s: number): 'success' | 'danger' | 'primary' | 'warning' | 'info' {
  return s === 1 ? 'success' : s === 2 ? 'danger' : s === 3 ? 'primary' : s === 4 ? 'warning' : 'info';
}
function typeTooltip(x: { total: number; peak: number; offPeak: number }): string {
  return `${t('jobs.period.peak')} ${x.peak} · ${t('jobs.period.off_peak')} ${x.offPeak}`;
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
// 任务对应的工作流目录（工作目录 + 工作流目录；优先任务/结果里的 workflowPath）。
function jobWorkflowPathOf(job: Job | null): string {
  if (!job) return '';
  const p = paramOf(job);
  const r = resultOf(job);
  const t = p.task || {};
  return String(
    r.workflowPath
    || t.workflowPath
    || t.ai?.workflowDir
    || t.workflowDir
    || t.codegen?.subtaskDir
    || '',
  ).trim();
}
function resultOf(job: Job | null): any {
  try { return JSON.parse(job?.result || '{}'); } catch { return {}; }
}
function taskSnapshotOf(job: Job | null): any {
  if (!job) return {};
  const t = paramOf(job).task;
  return t && typeof t === 'object' ? t : {};
}
function declaredTaskCwd(task: any): string {
  const type = String(task?.type || '');
  const raw = type === 'init' ? task?.init?.base
    : type === 'docscan' ? task?.docscan?.base
      : type === 'codegen' ? task?.codegen?.codeDir
        : String(task?.ai?.workflowProjectCwd || '');
  return String(raw || '').trim();
}
function jobTaskWorkflowPathOf(job: Job | null): string {
  const t = taskSnapshotOf(job);
  return String(
    t.workflowPath
    || t.ai?.workflowDir
    || t.workflowDir
    || t.codegen?.subtaskDir
    || resultOf(job)?.workflowPath
    || '',
  ).trim();
}
function jobTaskCwdOf(job: Job | null): string {
  const t = taskSnapshotOf(job);
  return String(t.runCwd || t.cwd || declaredTaskCwd(t) || resultOf(job)?.cwd || '').trim();
}
function jobTaskAgentIdOf(job: Job | null): string {
  const t = taskSnapshotOf(job);
  return String(t.agentId || resultOf(job)?.agentId || '').trim();
}
function executorOf(job: Job): string {
  const p = paramOf(job);
  const r = resultOf(job);
  return String(p.executor || r.executor || (job.groupName === 'ai-site' ? p.user : '') || 'system');
}
function sessionIdOf(job: Job): string {
  const r = resultOf(job);
  const p = paramOf(job);
  return String(r.sessionId || r.agentSessionId || r.ngaSessionId || r.workflowState?.sessionId || p.sessionId || p.task?.ai?.sessionId || '');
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
function detailResultOf(): Record<string, any> {
  if (!detail.value) return {};
  try { const r = JSON.parse(detail.value.result || '{}'); return r && typeof r === 'object' ? r : {}; } catch { return {}; }
}
const detailCommit = computed(() => String(detailResultOf().commit || ''));
const detailBranch = computed(() => String(detailResultOf().branch || ''));
const detailPrUrl = computed(() => String(detailResultOf().prUrl || ''));
const detailMergeStatus = computed(() => String(detailResultOf().mergeStatus || ''));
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
    <section class="queue-config panel-card" data-section="queue-config">
      <div class="qc-row">
        <span class="qc-title">{{ $t('jobs.config.connection_title') }}</span>
        <el-select v-model="config.backend" size="small" class="qc-backend" :disabled="!isMaster">
          <el-option value="sqlite" :label="$t('jobs.config.backend_sqlite')" />
          <el-option value="mysql" :label="$t('jobs.config.backend_mysql')" />
        </el-select>
        <template v-if="config.backend === 'mysql'">
          <el-input v-model="config.host" size="small" class="qc-input" :disabled="!isMaster" :placeholder="$t('jobs.config.host_ip')" />
          <el-input v-model.number="config.port" size="small" class="qc-port" type="number" :disabled="!isMaster" :placeholder="$t('jobs.config.port')" />
          <el-input v-model="config.user" size="small" class="qc-input" :disabled="!isMaster" :placeholder="$t('jobs.config.user')" />
          <el-input v-model="config.password" size="small" class="qc-input" type="password" show-password :disabled="!isMaster" :placeholder="config.hasPassword ? '******' : $t('jobs.config.password')" />
          <el-input v-model="config.database" size="small" class="qc-input" :disabled="!isMaster" :placeholder="$t('jobs.config.database')" />
        </template>
        <div class="qc-actions">
          <el-button size="small" :disabled="!isMaster || initBusy" :loading="initBusy" @click="initQueueDb()">{{ $t('jobs.config.init') }}</el-button>
          <el-button size="small" type="primary" :disabled="!isMaster" @click="saveConfig()">{{ $t('sched.save') }}</el-button>
        </div>
      </div>
      <div class="dim hint">{{ $t('jobs.config.connection_hint') }}</div>
    </section>
    <header class="jobs-head panel-card">
      <div class="head-title">
        <span class="title">{{ $t('jobs.title') }}</span>
        <span class="dim">{{ jobs.state.topic }}</span>
      </div>
      <div class="head-filters">
        <el-select v-model="statusFilter" size="small" class="f-select" @change="applyFilters()">
          <el-option value="all" :label="$t('jobs.filter.all')" />
          <el-option value="0" :label="$t('jobs.status.queued')" />
          <el-option value="3" :label="$t('jobs.status.running')" />
          <el-option value="4" :label="$t('jobs.status.pending')" />
          <el-option value="1" :label="$t('jobs.status.success')" />
          <el-option value="2" :label="$t('jobs.status.failed')" />
        </el-select>
        <el-select v-model="typeFilter" size="small" class="f-select" :placeholder="$t('jobs.filter.type')" @change="applyFilters()">
          <el-option value="all" :label="$t('jobs.filter.type_all')" />
          <el-option v-for="tp in TYPE_FILTER_OPTIONS" :key="tp" :value="tp" :label="taskTypeLabel(tp)" />
        </el-select>
        <el-select v-model="jobs.state.category" size="small" class="f-select" :placeholder="$t('jobs.filter.period')" @change="applyFilters()">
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
          @change="applyFilters()"
        />
        <el-input
          v-model="jobs.state.jobId"
          size="small"
          clearable
          class="f-input f-input-id"
          :placeholder="$t('jobs.filter.job_id')"
          @keyup.enter="applyFilters()"
          @clear="applyFilters()"
        />
        <el-input
          v-model="jobs.state.taskId"
          size="small"
          clearable
          class="f-input"
          :placeholder="$t('jobs.filter.task')"
          @keyup.enter="applyFilters()"
          @clear="applyFilters()"
        />
      </div>
      <div class="head-actions">
        <el-button size="small" @click="jobs.refresh()">{{ $t('sched.refresh') }}</el-button>
        <el-button size="small" @click="cleanupOpen = true">{{ $t('jobs.action.cleanup') }}</el-button>
        <el-button v-if="isMaster" size="small" @click="reclassify">{{ $t('jobs.action.reclassify') }}</el-button>
        <el-button v-if="isMaster" size="small" @click="configOpen = true; loadConfig()">{{ $t('jobs.config.title') }}</el-button>
      </div>
    </header>
    <div class="summary">
      <div class="sum-card sum-queued"><span class="num">{{ jobs.state.summary.queued }}</span><span class="lbl">{{ $t('jobs.summary.queued') }}</span></div>
      <div class="sum-card sum-running"><span class="num">{{ jobs.state.summary.running }}</span><span class="lbl">{{ $t('jobs.summary.running') }}</span></div>
      <div class="sum-card sum-pending"><span class="num">{{ jobs.state.summary.pending }}</span><span class="lbl">{{ $t('jobs.summary.pending') }}</span></div>
      <div class="sum-card sum-success"><span class="num">{{ jobs.state.summary.success }}</span><span class="lbl">{{ $t('jobs.summary.success') }}</span></div>
      <div class="sum-card sum-failed"><span class="num">{{ jobs.state.summary.failed }}</span><span class="lbl">{{ $t('jobs.summary.failed') }}</span></div>
    </div>
    <section class="period-panel panel-card">
      <div class="period-head">
        <span class="panel-title">{{ $t('jobs.stats.by_type') }}</span>
        <div v-if="jobs.state.periodStats.byType.length" class="type-tags">
          <el-tooltip v-for="x in jobs.state.periodStats.byType" :key="x.type" :content="typeTooltip(x)" placement="top">
            <el-tag size="small" :type="taskTypeTagType(x.type)" effect="light" round class="type-tag">
              {{ taskTypeLabel(x.type) }} · {{ x.total }}
            </el-tag>
          </el-tooltip>
        </div>
      </div>
      <div class="period-summary">
        <div class="sum-card"><span class="num">{{ jobs.state.periodStats.total }}</span><span class="lbl">{{ $t('jobs.stats.ai_total') }}</span></div>
        <div class="sum-card sum-peak"><span class="num">{{ jobs.state.periodStats.peak }}</span><span class="lbl">{{ $t('jobs.stats.peak') }}</span></div>
        <div class="sum-card sum-offpeak"><span class="num">{{ jobs.state.periodStats.offPeak }}</span><span class="lbl">{{ $t('jobs.stats.off_peak') }}</span></div>
        <div class="sum-card"><span class="num">{{ offPeakRatioText }}</span><span class="lbl">{{ $t('jobs.stats.off_peak_ratio') }}</span></div>
      </div>
    </section>
    <section class="workers">
      <el-tag v-for="w in workers" :key="w.id" size="small" :type="w.online ? 'success' : 'info'" effect="plain" class="worker" :class="{ off: !w.online }">
        {{ w.hostport }} · {{ w.role }} · {{ w.online ? $t('jobs.worker.online') : $t('jobs.worker.offline') }} · P{{ w.partitionIds }}
      </el-tag>
    </section>
    <section v-if="userJobs.length" class="user-jobs">
      <div class="uj-title">{{ $t('jobs.user.title') }}</div>
      <el-table :data="userJobs" size="small" stripe class="jobs-table" @row-click="openRow">
        <el-table-column :label="$t('jobs.col.actions')" width="150">
          <template #default="{ row }">
            <div class="row-actions">
              <button class="detail-btn" data-action="job-detail" @click.stop="openDetail(row)">{{ $t('jobs.action.detail') }}</button>
              <button v-if="row.status === 2" class="detail-btn retry-btn" data-action="job-retry" @click.stop="openRetry(row)">{{ $t('jobs.action.retry') }}</button>
              <button v-if="row.status === 3" class="detail-btn retry-btn" data-action="job-run-now" :disabled="runNowBusy === row.jobId" @click.stop="runJobNow(row)">{{ $t('jobs.action.run_now') }}</button>
            </div>
          </template>
        </el-table-column>
        <el-table-column :label="$t('sched.col.status')" width="96">
          <template #default="{ row }">
            <el-tag size="small" :type="jobTagType(row.status)">{{ jobStatusLabel(row.status) }}</el-tag>
            <JobQueueIcon :status="row.status" class="st-icon" />
          </template>
        </el-table-column>
        <el-table-column :label="$t('sched.col.name')" min-width="130" show-overflow-tooltip>
          <template #default="{ row }">
            <button v-if="canOpenJob(row)" class="task-title-link" :title="taskNameOf(row)" @click.stop="openExecution(row)">{{ taskNameOf(row) }}</button>
            <span v-else>{{ taskNameOf(row) }}</span>
          </template>
        </el-table-column>
        <el-table-column :label="$t('jobs.col.executor')" width="96" show-overflow-tooltip>
          <template #default="{ row }">{{ executorOf(row) }}</template>
        </el-table-column>
        <el-table-column :label="$t('jobs.col.period')" width="76">
          <template #default="{ row }">
            <el-tag v-if="row.category" size="small" :type="periodTagType(row.category)">{{ periodLabel(row.category) }}</el-tag>
            <span v-else class="dim">—</span>
          </template>
        </el-table-column>
        <el-table-column :label="$t('jobs.col.session')" min-width="110" show-overflow-tooltip>
          <template #default="{ row }">
            <template v-if="sessionIdOf(row)">
              <button class="sess-open" :title="sessionIdOf(row)" @click.stop="openExecution(row)">{{ sessionIdOf(row) }}</button>
              <button class="sess-linkcopy" :title="$t('jobs.session.copy_url')" @click.stop="copySessionLink(row)">🔗</button>
            </template>
            <span v-else class="dim">{{ row.status === 3 ? $t('jobs.session.preparing') : '—' }}</span>
          </template>
        </el-table-column>
        <el-table-column :label="$t('jobs.col.unique_key')" min-width="110" show-overflow-tooltip>
          <template #default="{ row }">{{ row.uniqueKey || '—' }}</template>
        </el-table-column>
        <el-table-column :label="$t('jobs.col.weight')" width="68">
          <template #default="{ row }">{{ row.weight ?? 0 }}</template>
        </el-table-column>
        <el-table-column :label="$t('jobs.col.trace_id')" min-width="100" show-overflow-tooltip>
          <template #default="{ row }"><span class="jid">{{ row.traceId || '—' }}</span></template>
        </el-table-column>
        <el-table-column :label="$t('jobs.col.time')" width="150">
          <template #default="{ row }">{{ formatTime(row.createTime) }}</template>
        </el-table-column>
        <el-table-column :label="$t('jobs.col.clean_time')" width="150">
          <template #default="{ row }">{{ formatTime(row.cleanTime) }}</template>
        </el-table-column>
        <el-table-column :label="$t('jobs.col.job')" min-width="110" show-overflow-tooltip>
          <template #default="{ row }"><span class="jid">{{ row.jobId }}</span></template>
        </el-table-column>
      </el-table>
    </section>
    <div class="job-list">
      <el-table
        ref="jobsTableRef"
        :data="sortedJobs"
        size="small"
        stripe
        row-key="jobId"
        highlight-current-row
        :row-class-name="rowClass"
        class="jobs-table"
        :empty-text="$t('sched.jobs.empty')"
        @row-click="openRow"
      >
        <el-table-column :label="$t('jobs.col.actions')" width="150">
          <template #default="{ row }">
            <div class="row-actions">
              <button class="detail-btn" data-action="job-detail" @click.stop="openDetail(row)">{{ $t('jobs.action.detail') }}</button>
              <button v-if="row.status === 2" class="detail-btn retry-btn" data-action="job-retry" @click.stop="openRetry(row)">{{ $t('jobs.action.retry') }}</button>
              <button v-if="row.status === 3" class="detail-btn retry-btn" data-action="job-run-now" :disabled="runNowBusy === row.jobId" @click.stop="runJobNow(row)">{{ $t('jobs.action.run_now') }}</button>
            </div>
          </template>
        </el-table-column>
        <el-table-column :label="$t('sched.col.status')" width="96">
          <template #default="{ row }">
            <el-tag size="small" :type="jobTagType(row.status)">{{ jobStatusLabel(row.status) }}</el-tag>
            <JobQueueIcon :status="row.status" class="st-icon" />
          </template>
        </el-table-column>
        <el-table-column :label="$t('sched.col.name')" min-width="130" show-overflow-tooltip>
          <template #default="{ row }">
            <button v-if="canOpenJob(row)" class="task-title-link" :title="taskNameOf(row)" @click.stop="openExecution(row)">{{ taskNameOf(row) }}</button>
            <span v-else>{{ taskNameOf(row) }}</span>
          </template>
        </el-table-column>
        <el-table-column :label="$t('jobs.col.executor')" width="96" show-overflow-tooltip>
          <template #default="{ row }">{{ executorOf(row) }}</template>
        </el-table-column>
        <el-table-column :label="$t('jobs.col.period')" width="76">
          <template #default="{ row }">
            <el-tag v-if="row.category" size="small" :type="periodTagType(row.category)">{{ periodLabel(row.category) }}</el-tag>
            <span v-else class="dim">—</span>
          </template>
        </el-table-column>
        <el-table-column :label="$t('jobs.col.session')" min-width="110" show-overflow-tooltip>
          <template #default="{ row }">
            <template v-if="sessionIdOf(row)">
              <button class="sess-open" :title="sessionIdOf(row)" @click.stop="openExecution(row)">{{ sessionIdOf(row) }}</button>
              <button class="sess-linkcopy" :title="$t('jobs.session.copy_url')" @click.stop="copySessionLink(row)">🔗</button>
            </template>
            <span v-else class="dim">{{ row.status === 3 ? $t('jobs.session.preparing') : '—' }}</span>
          </template>
        </el-table-column>
        <el-table-column :label="$t('jobs.col.unique_key')" min-width="110" show-overflow-tooltip>
          <template #default="{ row }">{{ row.uniqueKey || '—' }}</template>
        </el-table-column>
        <el-table-column :label="$t('jobs.col.weight')" width="68">
          <template #default="{ row }">{{ row.weight ?? 0 }}</template>
        </el-table-column>
        <el-table-column :label="$t('jobs.col.trace_id')" min-width="100" show-overflow-tooltip>
          <template #default="{ row }"><span class="jid">{{ row.traceId || '—' }}</span></template>
        </el-table-column>
        <el-table-column :label="$t('jobs.col.partition')" width="64">
          <template #default="{ row }">P{{ row.partitionId }}</template>
        </el-table-column>
        <el-table-column :label="$t('jobs.col.ip')" min-width="90" show-overflow-tooltip>
          <template #default="{ row }">{{ row.workIP || row.createIP || '—' }}</template>
        </el-table-column>
        <el-table-column :label="$t('jobs.col.time')" width="150">
          <template #default="{ row }">{{ formatTime(row.createTime) }}</template>
        </el-table-column>
        <el-table-column :label="$t('jobs.col.clean_time')" width="150">
          <template #default="{ row }">{{ formatTime(row.cleanTime) }}</template>
        </el-table-column>
        <el-table-column :label="$t('jobs.col.runtime')" width="84" align="right">
          <template #default="{ row }">{{ row.runtime != null ? `${row.runtime} ms` : '—' }}</template>
        </el-table-column>
        <el-table-column :label="$t('jobs.col.job')" min-width="110" show-overflow-tooltip>
          <template #default="{ row }"><span class="jid">{{ row.jobId }}</span></template>
        </el-table-column>
      </el-table>
    </div>
    <Pager
      v-if="jobs.state.total > 0"
      :total="jobs.state.total" :page="jobs.state.page" :page-size="jobs.state.pageSize"
      @update:page="jobs.goPage($event)" @update:page-size="jobs.setPageSize($event)"
    />
    <div v-if="detail" class="job-modal-mask" data-section="job-detail-modal" @click.self="detail = null">
      <section class="job-modal" role="dialog" aria-modal="true">
        <header class="jm-head">
          <h3>{{ $t('jobs.detail.title') }}</h3>
          <button class="jm-close" @click="detail = null">×</button>
        </header>
        <div class="jm-body">
          <div class="jm-grid">
            <div class="jm-row"><span class="jm-label">jobId</span><span class="jm-value jid">{{ detail.jobId }}</span></div>
            <div class="jm-row"><span class="jm-label">{{ $t('jobs.col.executor') }}</span><span class="jm-value">{{ executorOf(detail) }}</span></div>
            <div class="jm-row">
              <span class="jm-label">{{ $t('jobs.col.session') }}</span>
              <span class="jm-value">
                <button v-if="sessionIdOf(detail)" class="sess-open" @click="openExecution(detail)">{{ sessionIdOf(detail) }}</button>
                <button v-if="sessionIdOf(detail)" class="sess-linkcopy" :title="$t('jobs.session.copy_url')" @click="copySessionLink(detail)">🔗</button>
                <span v-if="!sessionIdOf(detail)" class="dim">{{ detail.status === 3 ? $t('jobs.session.preparing') : '—' }}</span>
              </span>
            </div>
            <div v-if="sessionUrlOf(detail)" class="jm-row jm-span"><span class="jm-label">URL</span><span class="jm-value session-url"><a :href="sessionUrlOf(detail)" target="_blank" rel="noopener">{{ sessionUrlOf(detail) }}</a></span></div>
            <div v-if="detailCommit" class="jm-row"><span class="jm-label">{{ $t('jobs.detail.commit') }}</span><span class="jm-value jid">{{ detailCommit }}</span></div>
            <div v-if="detailBranch" class="jm-row"><span class="jm-label">{{ $t('jobs.detail.branch') }}</span><span class="jm-value">{{ detailBranch }}</span></div>
            <div v-if="detailPrUrl" class="jm-row jm-span"><span class="jm-label">{{ $t('jobs.detail.pr') }}</span><span class="jm-value report-url"><a :href="detailPrUrl" target="_blank" rel="noopener">{{ detailPrUrl }}</a></span></div>
            <div v-if="detailMergeStatus" class="jm-row"><span class="jm-label">{{ $t('jobs.detail.merge_status') }}</span><span class="jm-value">{{ detailMergeStatus }}</span></div>
            <div class="jm-row"><span class="jm-label">{{ $t('jobs.col.ip') }}</span><span class="jm-value">{{ detail.workIP || detail.createIP || '—' }}</span></div>
            <div class="jm-row"><span class="jm-label">parentJobId</span><span class="jm-value">{{ detail.parentJobId || '—' }}</span></div>
            <div class="jm-row"><span class="jm-label">traceId</span><span class="jm-value">{{ detail.traceId || '—' }}</span></div>
            <div class="jm-row"><span class="jm-label">{{ $t('sched.field.topic') }}</span><span class="jm-value">{{ detail.topic || jobs.state.topic }}</span></div>
            <div class="jm-row"><span class="jm-label">uniqueKey</span><span class="jm-value">{{ detail.uniqueKey || '—' }}</span></div>
            <div class="jm-row"><span class="jm-label">partition</span><span class="jm-value">P{{ detail.partitionId }}</span></div>
            <div class="jm-row"><span class="jm-label">{{ $t('jobs.col.weight') }}</span><span class="jm-value">{{ detail.weight ?? 0 }}</span></div>
            <div class="jm-row"><span class="jm-label">status</span><span class="jm-value">{{ jobStatusLabel(detail.status) }} <JobQueueIcon :status="detail.status" class="st-icon" /></span></div>
            <div class="jm-row"><span class="jm-label">runtime</span><span class="jm-value">{{ detail.runtime ?? '—' }} ms</span></div>
            <div class="jm-row"><span class="jm-label">{{ $t('jobs.col.time') }}</span><span class="jm-value">{{ formatTime(detail.createTime) }}</span></div>
            <div class="jm-row"><span class="jm-label">{{ $t('jobs.col.clean_time') }}</span><span class="jm-value">{{ formatTime(detail.cleanTime) }}</span></div>
            <div v-if="detailNgaSession" class="jm-row jm-span"><span class="jm-label">nga session</span><span class="jm-value">{{ detailNgaSession }}</span></div>
            <div v-if="detailReportId" class="jm-row"><span class="jm-label">{{ $t('sched.report.id') }}</span><span class="jm-value">{{ detailReportId }}</span></div>
            <div v-if="detailReportArchive" class="jm-row jm-span"><span class="jm-label">{{ $t('sched.report.archive') }}</span><span class="jm-value" :title="detailReportArchive">{{ detailReportArchive }}</span></div>
            <div v-if="detailReportUrl" class="jm-row jm-span"><span class="jm-label">Report URL</span><span class="jm-value report-url"><a :href="detailReportUrl" target="_blank" rel="noopener">{{ detailReportUrl }}</a></span></div>
          </div>
          <div class="task-config-edit" data-section="job-task-config">
            <div class="tce-title">{{ $t('jobs.task_config.title') }}</div>
            <div class="tce-grid">
              <label class="tce-row tce-span">
                <span class="jm-label">{{ $t('jobs.task_config.workflow') }}</span>
                <input v-model="editWorkflowPath" class="tce-input" :placeholder="$t('jobs.task_config.workflow_ph')" />
              </label>
              <label class="tce-row tce-span">
                <span class="jm-label">{{ $t('jobs.task_config.cwd') }}</span>
                <input v-model="editCwd" class="tce-input" :placeholder="$t('jobs.task_config.cwd_ph')" />
              </label>
              <label class="tce-row">
                <span class="jm-label">{{ $t('jobs.task_config.agent') }}</span>
                <el-select v-model="editAgentId" size="small" filterable default-first-option :placeholder="$t('jobs.retry.agent_default')" class="tce-select">
                  <el-option value="" :label="defaultCliAgentLabel" />
                  <el-option v-for="a in cliAgents" :key="a.id" :value="a.id" :label="a.name || a.id" />
                </el-select>
              </label>
            </div>
            <div class="tce-actions">
              <button class="tce-save" :disabled="savingTaskConfig" @click="saveTaskConfig">{{ $t('jobs.task_config.save') }}</button>
            </div>
          </div>
          <div v-if="detail.status === 0 || detail.status === 4" class="priority-edit">
            <label>{{ $t('jobs.col.weight') }}
              <input type="number" min="-1000000" max="1000000" v-model.number="priorityInput" />
            </label>
            <button @click="applyPriority">{{ $t('jobs.action.set_priority') }}</button>
          </div>
          <JobPromptView :detail="detailPrompt" :loading="detailPromptLoading" />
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
          <div class="jm-report-title">{{ $t('jobs.detail.title') }} · {{ $t('sched.detail.report') }}</div>
          <div v-if="detailReport" ref="detailReportBody" class="report md-body" v-html="detailReportHtml" />
          <pre v-else class="report empty">{{ $t('sched.report.empty') }}</pre>
        </div>
        <footer class="acts">
          <button v-if="detail && sessionIdOf(detail) && onOpenSession" :disabled="resuming" @click="openExecution(detail)">{{ $t('jobs.action.resume_session') }}</button>
          <button v-if="detail.status === 4" @click="jobs.approve(detail.jobId)">{{ $t('jobs.action.approve') }}</button>
          <button v-if="detail.status === 4" @click="jobs.reject(detail.jobId)">{{ $t('jobs.action.reject') }}</button>
          <button v-if="detail.status === 0 || detail.status === 3" @click="jobs.cancel(detail.jobId)">{{ $t('jobs.action.cancel') }}</button>
          <button v-if="detail.status === 3" :disabled="runNowBusy === detail.jobId" @click="runJobNow(detail)">{{ $t('jobs.action.run_now') }}</button>
          <button v-if="detail.status === 2" @click="openRetry(detail)">{{ $t('jobs.action.retry') }}</button>
          <button class="jm-footer-close" @click="detail = null">{{ $t('common.close') }}</button>
        </footer>
      </section>
    </div>
    <div v-if="retryOpen" class="job-modal-mask retry-mask" data-section="job-retry-modal" @click.self="retryOpen = false">
      <section class="job-modal retry-modal" role="dialog" aria-modal="true">
        <header class="jm-head">
          <h3>{{ $t('jobs.retry.title') }}</h3>
          <button class="jm-close" @click="retryOpen = false">×</button>
        </header>
        <div class="jm-body">
          <div class="jm-row"><span class="jm-label">jobId</span><span class="jm-value jid">{{ retryTarget?.jobId }}</span></div>
          <div class="jm-row"><span class="jm-label">{{ $t('jobs.col.name') }}</span><span class="jm-value">{{ retryTarget ? taskNameOf(retryTarget) : '' }}</span></div>
          <div class="retry-agent-row">
            <label class="jm-label">{{ $t('jobs.retry.cli_agent') }}</label>
            <el-select v-model="retryCliAgent" size="small" filterable default-first-option :placeholder="$t('jobs.retry.agent_default')" class="retry-agent-select">
              <el-option value="" :label="defaultCliAgentLabel" />
              <el-option v-for="a in cliAgents" :key="a.id" :value="a.id" :label="a.name || a.id" />
            </el-select>
          </div>
          <div v-if="retryErr" class="retry-err">{{ retryErr }}</div>
        </div>
        <footer class="acts">
          <button :disabled="retryBusy" @click="confirmRetry">{{ $t('jobs.retry.confirm') }}</button>
          <button class="jm-footer-close" @click="retryOpen = false">{{ $t('common.cancel') }}</button>
        </footer>
      </section>
    </div>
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
.jobs-view { flex: 1; min-height: 0; width: 100%; min-width: 0; overflow: auto; scrollbar-gutter: stable; padding: 12px; box-sizing: border-box; background: var(--bg1, transparent); }
.panel-card { border: 1px solid var(--bd, var(--border-color, #333)); border-radius: 10px; background: var(--bg2, transparent); }
.queue-config { padding: 10px 12px; margin-bottom: 12px; }
.qc-row { display: flex; align-items: center; gap: 8px; flex-wrap: wrap; }
.qc-title { font-size: 13px; font-weight: 600; }
.qc-backend { width: 150px; }
.qc-input { width: 140px; }
.qc-port { width: 90px; }
.qc-actions { display: flex; align-items: center; gap: 6px; margin-left: auto; }
.queue-config .hint { margin-top: 6px; font-size: 12px; opacity: .65; }
.jobs-head { display: flex; align-items: center; gap: 10px; flex-wrap: wrap; padding: 10px 12px; margin-bottom: 12px; }
.head-title { display: flex; align-items: baseline; gap: 8px; margin-right: auto; }
.jobs-head .title { font-weight: 600; font-size: 15px; }
.jobs-head .dim { opacity: .6; font-size: 12px; }
.head-filters { display: flex; align-items: center; gap: 8px; flex-wrap: wrap; }
.head-actions { display: flex; align-items: center; gap: 6px; flex-wrap: wrap; }
.f-select { width: 120px; }
.f-date { width: 260px !important; }
.f-input { width: 190px; }
.f-input-id { width: 160px; }
.summary { display: grid; grid-template-columns: repeat(auto-fit, minmax(120px, 1fr)); gap: 10px; margin: 0 0 12px; }
.sum-card { display: flex; flex-direction: column; gap: 2px; padding: 10px 14px; border: 1px solid var(--bd, var(--border-color, #333)); border-left: 3px solid var(--ac2, #3b82f6); border-radius: 10px; background: var(--bg2, transparent); transition: border-color .15s, box-shadow .15s; }
.sum-card:hover { box-shadow: 0 2px 10px rgba(0, 0, 0, .18); }
.sum-card .num { font-size: 22px; font-weight: 700; line-height: 1.2; }
.sum-card .lbl { font-size: 12px; opacity: .7; }
.sum-queued { border-left-color: #909399; }
.sum-running { border-left-color: #409eff; }
.sum-pending { border-left-color: #e6a23c; }
.sum-success { border-left-color: #67c23a; }
.sum-failed { border-left-color: #f56c6c; }
.sum-peak { border-left-color: #e6a23c; }
.sum-offpeak { border-left-color: #67c23a; }
.period-panel { padding: 10px 14px 12px; margin-bottom: 12px; }
.period-head { display: flex; align-items: center; gap: 10px; flex-wrap: wrap; margin-bottom: 10px; }
.panel-title { font-size: 13px; font-weight: 600; color: var(--tx2, inherit); }
.type-tags { display: flex; align-items: center; gap: 6px; flex-wrap: wrap; }
.type-tag { font-weight: 600; }
.period-summary { display: grid; grid-template-columns: repeat(auto-fit, minmax(130px, 1fr)); gap: 10px; }
.workers { display: flex; gap: 8px; flex-wrap: wrap; margin-bottom: 12px; }
.worker { font-size: 12px; }
.worker.off { opacity: .5; }
.job-list { border: 1px solid var(--bd, var(--border-color, #333)); border-radius: 10px; overflow: hidden; background: var(--bg2, transparent); }
.user-jobs { margin-bottom: 12px; border: 1px solid var(--bd, var(--border-color, #333)); border-radius: 10px; overflow: hidden; background: var(--bg2, transparent); }
.user-jobs .uj-title { padding: 10px 12px; font-weight: 600; border-bottom: 1px solid var(--bd, var(--border-color, #333)); }
.jobs-table { width: 100%; cursor: pointer; }
:deep(.jobs-table .el-table__body tr.job-selected > td.el-table__cell) { background: color-mix(in srgb, var(--ac2, #3b82f6) 18%, transparent); }
.task-title-link { border: 0; background: transparent; padding: 0; color: var(--ac2, #3b82f6); cursor: pointer; font: inherit; text-align: left; max-width: 100%; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; vertical-align: bottom; }
.task-title-link:hover { text-decoration: underline; }
.sess-open { border: 0; background: transparent; padding: 0; color: var(--ac2, #3b82f6); cursor: pointer; font-family: ui-monospace, SFMono-Regular, Consolas, monospace; font-size: 12px; }
.sess-open:hover { text-decoration: underline; }
.sess-linkcopy { border: 0; background: transparent; padding: 0 2px; cursor: pointer; font-size: 12px; color: var(--ac2, #3b82f6); }
.sess-linkcopy:hover { text-decoration: underline; }
.session-url { font-size: 12px; word-break: break-all; }
.session-url a { color: var(--ac2, #3b82f6); }
.st-icon { margin-left: 6px; }
.task-config-edit { display: flex; flex-direction: column; gap: 6px; padding: 8px 0; border-top: 1px solid var(--bd, var(--border-color, #333)); }
.tce-title { font-size: 12px; font-weight: 700; color: var(--tx1, var(--tx)); }
.tce-grid { display: flex; flex-direction: column; gap: 6px; }
.tce-row { display: flex; align-items: center; gap: 8px; font-size: 12px; }
.tce-row .jm-label { min-width: 90px; }
.tce-input { flex: 1; min-width: 0; background: var(--bg1, transparent); color: var(--tx1, inherit); border: 1px solid var(--bd, var(--border-color, #333)); border-radius: 4px; padding: 4px 6px; font-size: 12px; }
.tce-select { flex: 1; min-width: 0; }
.tce-actions { display: flex; justify-content: flex-end; }
.tce-save { border: 1px solid var(--bd, var(--border-color, #333)); background: var(--bg1, transparent); color: var(--tx1, inherit); border-radius: 4px; padding: 4px 10px; font-size: 12px; cursor: pointer; }
.tce-save:hover { border-color: var(--ac2, #3b82f6); color: var(--ac2, #3b82f6); }
.priority-edit { display: flex; align-items: center; gap: 6px; margin: 6px 0; }
.priority-edit input { width: 90px; }
.hint { font-size: 12px; opacity: .65; }
.jid { opacity: .55; font-family: ui-monospace, SFMono-Regular, Consolas, monospace; }
.job-modal-mask { position: fixed; inset: 0; z-index: 60; display: flex; align-items: center; justify-content: center; padding: 16px; background: rgba(0, 0, 0, .45); }
.job-modal { width: min(920px, calc(100vw - 32px)); max-height: calc(100vh - 48px); display: flex; flex-direction: column; background: var(--bg2, var(--bg1)); color: var(--tx1, var(--tx)); border: 1px solid var(--bd, var(--border-color, #333)); border-radius: 10px; box-shadow: 0 12px 40px rgba(0, 0, 0, .35); overflow: hidden; }
.jm-head { flex: none; display: flex; align-items: center; justify-content: space-between; gap: 10px; padding: 12px 16px; border-bottom: 1px solid var(--bd, var(--border-color, #333)); background: var(--bg2, var(--bg1)); }
.jm-head h3 { margin: 0; font-size: 15px; color: var(--tx1, var(--tx)); }
.jm-close { background: transparent; border: none; color: var(--tx3, var(--tx2)); font-size: 20px; line-height: 1; cursor: pointer; padding: 2px 6px; }
.jm-close:hover { color: var(--ac2); }
.jm-body { flex: 1; min-height: 0; overflow: auto; padding: 12px 16px 16px; display: flex; flex-direction: column; gap: 10px; }
.jm-body > * { flex-shrink: 0; }
.jm-grid { display: grid; grid-template-columns: repeat(auto-fit, minmax(260px, 1fr)); gap: 6px 18px; }
.jm-row { display: flex; align-items: flex-start; gap: 8px; font-size: 12px; line-height: 1.65; min-width: 0; }
.jm-span { grid-column: 1 / -1; }
.jm-label { flex: none; min-width: 90px; color: var(--tx4, var(--tx3)); }
.jm-value { min-width: 0; color: var(--tx1, var(--tx)); word-break: break-all; }
.jm-value a, .session-url a, .uspr a, .uslogs a { color: var(--ac2); word-break: break-all; }
.jm-body .sess-open, .jm-body .sess-linkcopy { background: transparent; border: none; color: var(--ac2); cursor: pointer; padding: 0 2px; font-size: 12px; text-decoration: underline dotted; }
.jm-body .report { white-space: pre-wrap; word-break: break-word; font-size: 12px; line-height: 1.6; color: var(--tx2, var(--tx)); background: var(--bg1, var(--bg2)); border: 1px solid var(--bd, var(--border-color, #333)); border-radius: 6px; padding: 10px 12px; overflow: auto; }
.jm-body .report.empty { color: var(--tx4, var(--tx3)); }
.jm-report-title { font-size: 12px; font-weight: 700; color: var(--tx2, var(--tx)); margin-top: 2px; }
.detail-btn { background: var(--bg5, var(--bg4)); color: var(--tx2); border: 1px solid var(--bd); border-radius: 4px; padding: 2px 8px; cursor: pointer; font-size: 11px; }
.detail-btn:hover { border-color: var(--ac2); color: var(--ac2); }
.row-actions { display: flex; align-items: center; gap: 4px; flex-wrap: wrap; }
.retry-btn { border-color: var(--ac2); color: var(--ac2); }
.retry-mask { z-index: 70; }
.retry-modal { width: min(440px, calc(100vw - 32px)); }
.retry-agent-row { display: flex; align-items: center; gap: 8px; }
.retry-agent-select { width: 220px; }
.retry-err { color: var(--errtx, #f56c6c); font-size: 12px; }
.usdev { margin: 4px 0 0; padding: 8px 0; border-top: 1px solid var(--bd, var(--border-color, #333)); }
.usdev h4 { margin: 0 0 8px; font-size: 13px; color: var(--tx1, var(--tx)); }
.usrow { padding: 6px 0; font-size: 12px; border-bottom: 1px dashed var(--bd, var(--border-color, #333)); color: var(--tx2, var(--tx)); }
.ushead { display: flex; gap: 8px; flex-wrap: wrap; align-items: center; }
.uslogs { display: flex; gap: 8px; margin: 4px 0; }
.uspr { margin: 4px 0; word-break: break-all; }
.acts { flex: none; display: flex; gap: 8px; justify-content: flex-end; flex-wrap: wrap; padding: 10px 16px; border-top: 1px solid var(--bd, var(--border-color, #333)); background: var(--bg2, var(--bg1)); }
.acts button { background: var(--bg4); color: var(--tx2); border: 1px solid var(--bd); border-radius: 4px; padding: 4px 12px; cursor: pointer; font-size: 12px; }
.acts button:hover { border-color: var(--ac2); color: var(--ac2); }
.acts .jm-footer-close { color: var(--tx3); }
.modal { position: fixed; left: 50%; top: 50%; transform: translate(-50%, -50%); display: flex; flex-direction: column; gap: 8px; width: 320px; padding: 16px; background: var(--panel-bg, #1e1e1e); border: 1px solid var(--border-color, #333); border-radius: 8px; z-index: 30; }
.modal label { display: flex; justify-content: space-between; gap: 8px; }
</style>
