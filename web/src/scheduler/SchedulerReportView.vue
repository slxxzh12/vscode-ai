<script setup lang="ts">
import { computed, onBeforeUnmount, onMounted, ref } from 'vue';
import type { SchedulerJob } from '@devflow/shared/scheduler';
import type { TaskView, TaskPrompt } from './useScheduler';
import { formatTime, runStatusLabel, jobStatusClass, scheduleSummary, typeLabel } from './format';
import { formatNgaEvents } from './ngaProcess';
import { t } from '../i18n';
import { renderRemoteMarkdown } from '../markdown';
import { useMarkdownEnhance } from '../markdown-enhance/useEnhance';
import VerifyReportPanel from './VerifyReportPanel.vue';
import JobPromptView from '../jobs/JobPromptView.vue';
import { fetchJobPrompt, type JobPromptDetail } from '../jobs/jobPrompt';

const props = defineProps<{
  task: TaskView;
  loadJobs: (taskId: string, limit?: number) => Promise<SchedulerJob[]>;
  loadJobLog?: (jobId: string) => Promise<string>;
  loadPrompts?: (taskId: string, hash?: string) => Promise<{ prompts: TaskPrompt[]; activeId: number | null }>;
  onBack: () => void;
  onOpenSession?: (sessionId: string, agent?: string) => void;
  onEditPrompt?: (promptId: number | null) => void;
  inModal?: boolean;
}>();

const jobs = ref<SchedulerJob[]>([]);
const activeId = ref('');
const prompts = ref<TaskPrompt[]>([]);
const activePromptId = ref<number | null>(null);
const logText = ref('');
const logLoading = ref(false);
const jobPrompt = ref<JobPromptDetail | null>(null);
const jobPromptLoading = ref(false);
const jobPromptKey = ref('');
const continuing = ref(false);
const retrying = ref(false);
const cliAgents = ref<{ id: string; name?: string; cmd?: string }[]>([]);
const defaultCliAgent = ref('');
const retryAgentId = ref('');
const actionMsg = ref('');
let logSeq = 0;
let promptSeq = 0;
let timer: ReturnType<typeof setInterval> | null = null;

const activeJob = computed(() => jobs.value.find((j) => j.jobId === activeId.value) || null);
const activeResult = computed(() => parseResult(activeJob.value));
const activePrompt = computed(() => prompts.value.find((p) => p.id === activePromptId.value) || prompts.value[0] || null);
const report = computed(() => {
  const r = activeResult.value;
  for (const k of ['reportMarkdown', 'result', 'output', 'text']) {
    if (typeof r[k] === 'string' && r[k].trim()) return r[k];
  }
  return '';
});
const reportHtml = computed(() => (report.value ? renderRemoteMarkdown(report.value) : ''));
const reportBody = ref<HTMLElement | null>(null);
useMarkdownEnhance(reportHtml, reportBody);
const verifyItems = computed(() => {
  const items = activeResult.value?.usDev?.items;
  return Array.isArray(items) ? items.filter((x: any) => x?.verify) : [];
});
const fallbackPrompt = computed(() => {
  if (props.task.type === 'shell') return String(props.task.command || '');
  const ai = props.task.ai;
  if (props.task.type !== 'ai' || !ai) return '';
  if (ai.source === 'file') return props.task.filePath || '';
  if (ai.source === 'command') return ai.commandName || '';
  return ai.prompt || '';
});
const promptText = computed(() => activePrompt.value?.prompt || fallbackPrompt.value);
const promptTitle = computed(() => (props.task.type === 'ai' ? t('sched.detail.prompt') : t('sched.field.command')));
const taskTypeText = computed(() => typeLabel(String(props.task.type || 'shell')));
const taskStatusText = computed(() => (props.task.enabled ? t('sched.enabled') : t('sched.status.paused')));
const taskScheduleText = computed(() => (props.task.schedule ? scheduleSummary(props.task.schedule) : '—'));
const taskLanguageText = computed(() => String(props.task.language || '').trim() || t('sched.language.default'));
const taskNextRunText = computed(() => formatTime(props.task.nextRunAt));
const promptMeta = computed(() => {
  const p = activePrompt.value;
  if (!p) return '';
  return [p.employeeId, p.createIP, formatTime(p.createdAt)].filter(Boolean).join(' · ');
});
const hasRunning = computed(() => jobs.value.some((j) => j.status === 3));
const processText = computed(() => formatNgaEvents(logText.value));
const hasWorkflow = computed(() => !!((props.task.ai as any)?.workflowDir || (props.task as any).workflowDir));
const canContinue = computed(() => hasWorkflow.value && !!activeJob.value && activeJob.value.status === 2);
const canRetry = computed(() => !!activeJob.value && activeJob.value.status === 2);
const defaultAgentLabel = computed(() => {
  const cur = cliAgents.value.find((a) => a.id === defaultCliAgent.value);
  const base = t('jobs.retry.agent_default');
  return cur ? `${base} · ${cur.name || cur.id}` : base;
});
const folderPath = computed(() => {
  const cwd = String(props.task.cwd || '').trim();
  if (cwd) return cwd;
  const fp = String(props.task.filePath || '').trim();
  if (fp) {
    const i = Math.max(fp.lastIndexOf('\\'), fp.lastIndexOf('/'));
    if (i > 0) return fp.slice(0, i);
  }
  const wf = String((props.task as any).workflowDir || (props.task.ai as any)?.workflowDir || '').trim();
  return wf;
});
function openFolder() {
  if (!folderPath.value) return;
  window.dispatchEvent(new CustomEvent('df-open-folder', { detail: { path: folderPath.value } }));
  props.onBack?.();
}

function parseResult(job: SchedulerJob | null): any {
  if (!job?.result) return {};
  try { return JSON.parse(job.result); } catch { return {}; }
}
async function loadLog(jobId: string) {
  if (!jobId || !props.loadJobLog) { logText.value = ''; return; }
  const seq = ++logSeq;
  logLoading.value = true;
  try {
    const text = await props.loadJobLog(jobId);
    if (seq === logSeq) logText.value = String(text || '');
  } catch {
    if (seq === logSeq) logText.value = '';
  } finally {
    if (seq === logSeq) logLoading.value = false;
  }
}
async function loadJobPrompt(jobId: string, force = false) {
  const job = jobs.value.find((j) => j.jobId === jobId) || null;
  const key = `${jobId}:${job ? job.status : ''}`;
  if (!jobId) { jobPromptSeqClear(); return; }
  if (!force && jobPromptKey.value === key) return;
  jobPromptKey.value = key;
  const seq = ++promptSeq;
  jobPromptLoading.value = true;
  try {
    const d = await fetchJobPrompt(jobId);
    if (seq === promptSeq) jobPrompt.value = d;
  } finally {
    if (seq === promptSeq) jobPromptLoading.value = false;
  }
}
function jobPromptSeqClear() {
  promptSeq += 1;
  jobPromptLoading.value = false;
  jobPromptKey.value = '';
  jobPrompt.value = null;
}
function selectJob(id: string) {
  activeId.value = id;
  actionMsg.value = '';
  void loadLog(id);
  void loadJobPrompt(id);
}
async function refreshJobs() {
  jobs.value = await props.loadJobs(props.task.id);
  if (jobs.value.length && !jobs.value.some((j) => j.jobId === activeId.value)) {
    activeId.value = jobs.value[0].jobId;
  }
  if (activeId.value) {
    void loadLog(activeId.value);
    void loadJobPrompt(activeId.value);
  } else {
    logText.value = '';
    jobPromptSeqClear();
  }
}
async function continueWorkflow() {
  const job = activeJob.value;
  if (!job || continuing.value) return;
  continuing.value = true;
  actionMsg.value = '';
  try {
    const res = await fetch(`/api/scheduler/jobs/${encodeURIComponent(job.jobId)}/continue`, { method: 'POST' });
    const r = await res.json().catch(() => ({}));
    if (!res.ok || r.error) throw new Error(r.error || `HTTP ${res.status}`);
    actionMsg.value = t('sched.detail.continue_started');
    await refreshJobs();
    if (r.job?.jobId) selectJob(String(r.job.jobId));
  } catch (e: any) {
    actionMsg.value = t('sched.detail.continue_failed', { msg: String(e?.message || e) });
  } finally {
    continuing.value = false;
  }
}
async function loadCliAgents() {
  try {
    const res = await fetch('/api/agents');
    const d = await res.json();
    cliAgents.value = Array.isArray(d?.agents) ? d.agents.map((a: any) => ({
      id: String(a?.id || ''), name: String(a?.name || ''), cmd: String(a?.cmd || ''),
    })).filter((a: any) => a.id) : [];
    defaultCliAgent.value = String(d?.default || '');
  } catch { cliAgents.value = []; defaultCliAgent.value = ''; }
}
async function retryJob() {
  const job = activeJob.value;
  if (!job || retrying.value) return;
  retrying.value = true;
  actionMsg.value = '';
  try {
    const res = await fetch(`/api/scheduler/jobs/${encodeURIComponent(job.jobId)}/retry`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ agentId: retryAgentId.value || '', fresh: true }),
    });
    const r = await res.json().catch(() => ({}));
    if (!res.ok || r.error) throw new Error(r.error || `HTTP ${res.status}`);
    actionMsg.value = t('sched.detail.retry_started');
    await refreshJobs();
    if (r.job?.jobId) selectJob(String(r.job.jobId));
  } catch (e: any) {
    actionMsg.value = t('sched.detail.retry_failed', { msg: String(e?.message || e) });
  } finally {
    retrying.value = false;
  }
}
async function refreshPrompts() {
  if (!props.loadPrompts || props.task.type !== 'ai') return;
  const r = await props.loadPrompts(props.task.id, props.task.promptHash || '');
  prompts.value = r.prompts;
  activePromptId.value = r.activeId;
}
function openSession() {
  const sid = activeResult.value.sessionId;
  if (sid) { props.onOpenSession?.(sid); return; }
  const job = activeJob.value;
  const agent = String(activeResult.value.agentId || '').trim();
  const nga = activeResult.value.ngaSessionId || activeResult.value.agentSessionId;
  if (job && nga && agent) { props.onOpenSession?.(String(nga), agent); return; }
  if (!job || !nga) return;
  void (async () => {
    try {
      const r = await fetch(`/api/scheduler/jobs/${encodeURIComponent(job.jobId)}/resume`, { method: 'POST' }).then((x) => x.json());
      if (r && r.ok && r.sessionId) props.onOpenSession?.(r.sessionId);
    } catch { /* 忽略，保持当前页 */ }
  })();
}
const hasSession = computed(() => !!(activeResult.value.sessionId || activeResult.value.ngaSessionId || activeResult.value.agentSessionId));

onMounted(async () => {
  await Promise.all([refreshJobs(), refreshPrompts(), loadCliAgents()]);
  timer = setInterval(() => {
    if (hasRunning.value) void refreshJobs();
    else if (activeId.value) void loadLog(activeId.value);
  }, 2000);
});
onBeforeUnmount(() => { if (timer) clearInterval(timer); });
</script>

<template>
  <div class="report-view">
    <header class="rv-head">
      <button v-if="!inModal" class="rv-back" @click="onBack">← {{ $t('sched.detail.back') }}</button>
      <span class="rv-title">{{ task.name }}</span>
      <span v-if="activeJob" class="rv-meta">{{ runStatusLabel(activeJob.status) }} · {{ formatTime(activeJob.createTime) }}</span>
      <span v-if="activeResult.ngaSessionId" class="rv-meta" :title="String(activeResult.ngaSessionId)">Nga: {{ activeResult.ngaSessionId }}</span>
      <button v-if="hasSession" class="rv-session" @click="openSession">{{ $t('sched.open_session') }}</button>
      <button v-if="canContinue" class="rv-continue" :disabled="continuing" @click="continueWorkflow">{{ $t('sched.detail.continue') }}</button>
      <template v-if="canRetry">
        <el-select v-model="retryAgentId" size="small" class="rv-agent-select" :placeholder="$t('jobs.retry.agent_default')">
          <el-option value="" :label="defaultAgentLabel" />
          <el-option v-for="a in cliAgents" :key="a.id" :value="a.id" :label="a.name || a.id" />
        </el-select>
        <button class="rv-retry" :disabled="retrying" @click="retryJob">{{ $t('jobs.action.retry') }}</button>
      </template>
      <span v-if="actionMsg" class="rv-action-msg">{{ actionMsg }}</span>
    </header>
    <div v-if="folderPath" class="rv-folder-row">
      <span class="rv-folder-label">{{ $t('sched.field.task_folder') }}</span>
      <button class="rv-folder" :title="folderPath" @click="openFolder">📁 {{ folderPath }}</button>
    </div>
    <div class="rv-info" data-section="task-detail">
      <div class="rv-info-title">{{ $t('sched.detail.task_info') }}</div>
      <div class="rv-info-grid">
        <div class="rv-info-item"><span class="rv-info-label">{{ $t('sched.field.type') }}</span><span class="rv-info-val">{{ taskTypeText }}</span></div>
        <div class="rv-info-item"><span class="rv-info-label">{{ $t('sched.col.status') }}</span><span class="rv-info-val">{{ taskStatusText }}</span></div>
        <div class="rv-info-item"><span class="rv-info-label">{{ $t('sched.detail.schedule') }}</span><span class="rv-info-val">{{ taskScheduleText }}</span></div>
        <div class="rv-info-item"><span class="rv-info-label">{{ $t('sched.detail.next_run') }}</span><span class="rv-info-val">{{ taskNextRunText }}</span></div>
        <div class="rv-info-item"><span class="rv-info-label">{{ $t('sched.field.language') }}</span><span class="rv-info-val">{{ taskLanguageText }}</span></div>
        <div v-if="task.uniqueKey" class="rv-info-item"><span class="rv-info-label">{{ $t('sched.field.unique_key') }}</span><span class="rv-info-val" :title="task.uniqueKey">{{ task.uniqueKey }}</span></div>
        <div v-if="task.traceId" class="rv-info-item"><span class="rv-info-label">traceId</span><span class="rv-info-val" :title="task.traceId">{{ task.traceId }}</span></div>
      </div>
    </div>
    <div class="rv-body">
      <div class="rv-list">
        <div class="rv-list-title">{{ $t('sched.detail.runs') }}</div>
        <button
          v-for="j in jobs"
          :key="j.jobId"
          class="report-item"
          :class="{ on: j.jobId === activeId }"
          @click="selectJob(j.jobId)"
        >
          <span class="status-dot" :class="jobStatusClass(j.status)" />
          <span class="ri-time">{{ formatTime(j.createTime) }}</span>
          <span class="ri-status">{{ runStatusLabel(j.status) }}</span>
          <span class="ri-dur">{{ j.runtime == null ? '—' : `${j.runtime}ms` }}</span>
        </button>
        <div v-if="!jobs.length" class="rv-empty">{{ $t('sched.detail.empty') }}</div>
      </div>
      <div class="rv-main">
        <div v-if="promptText" class="prompt-box">
          <div class="prompt-head">
            <span class="prompt-title">{{ promptTitle }}</span>
            <select v-if="prompts.length > 1" v-model.number="activePromptId" class="prompt-ver">
              <option v-for="p in prompts" :key="p.id" :value="p.id">{{ formatTime(p.createdAt) }}</option>
            </select>
            <span v-if="promptMeta" class="prompt-meta">{{ promptMeta }}</span>
            <button v-if="onEditPrompt && task.type === 'ai'" class="prompt-edit" @click="onEditPrompt(activePrompt?.id ?? null)">{{ $t('sched.prompt.edit') }}</button>
          </div>
          <pre class="prompt-text">{{ promptText }}</pre>
          <div v-if="activePrompt?.hash" class="prompt-hash" :title="activePrompt.hash">#{{ activePrompt.id }} · sha256: {{ activePrompt.hash }}</div>
        </div>
        <div v-if="activeJob" class="rv-exec-prompt">
          <JobPromptView :detail="jobPrompt" :loading="jobPromptLoading" />
        </div>
        <div v-if="activeJob" class="rv-job-info" data-section="job-detail">
          <div class="rv-info-title">{{ $t('jobs.detail.title') }}</div>
          <div class="rv-info-grid">
            <div class="rv-info-item"><span class="rv-info-label">{{ $t('jobs.col.job') }}</span><span class="rv-info-val">{{ activeJob.jobId }}</span></div>
            <div class="rv-info-item"><span class="rv-info-label">{{ $t('sched.col.status') }}</span><span class="rv-info-val">{{ runStatusLabel(activeJob.status) }}</span></div>
            <div class="rv-info-item"><span class="rv-info-label">{{ $t('jobs.col.time') }}</span><span class="rv-info-val">{{ formatTime(activeJob.createTime) }}</span></div>
            <div class="rv-info-item"><span class="rv-info-label">{{ $t('jobs.col.runtime') }}</span><span class="rv-info-val">{{ activeJob.runtime == null ? '—' : `${activeJob.runtime} ms` }}</span></div>
            <div class="rv-info-item"><span class="rv-info-label">{{ $t('jobs.col.ip') }}</span><span class="rv-info-val">{{ activeJob.workIP || activeJob.createIP || '—' }}</span></div>
            <div v-if="activeJob.uniqueKey" class="rv-info-item"><span class="rv-info-label">{{ $t('jobs.col.unique_key') }}</span><span class="rv-info-val" :title="activeJob.uniqueKey">{{ activeJob.uniqueKey }}</span></div>
            <div v-if="activeJob.traceId" class="rv-info-item"><span class="rv-info-label">{{ $t('jobs.col.trace_id') }}</span><span class="rv-info-val" :title="activeJob.traceId">{{ activeJob.traceId }}</span></div>
            <div class="rv-info-item"><span class="rv-info-label">partition</span><span class="rv-info-val">P{{ activeJob.partitionId }}</span></div>
            <div class="rv-info-item"><span class="rv-info-label">{{ $t('jobs.col.weight') }}</span><span class="rv-info-val">{{ activeJob.weight ?? 0 }}</span></div>
          </div>
        </div>
        <div v-if="hasWorkflow || activeJob" class="rv-process">
          <div class="rv-process-head">
            <span class="prompt-title">{{ $t('sched.detail.process') }}</span>
            <span v-if="logLoading" class="rv-meta">{{ $t('sched.pipeline.verify.loading') }}</span>
            <span v-if="activeJob" class="rv-meta">{{ formatTime(activeJob.createTime) }} · {{ runStatusLabel(activeJob.status) }}</span>
          </div>
          <pre v-if="processText" class="rv-process-text">{{ processText }}</pre>
          <div v-else class="rv-empty rv-process-empty">{{ $t('sched.detail.process_empty') }}</div>
        </div>
        <div v-if="activeJob?.workIP" class="rv-meta rv-worker">workIP: {{ activeJob.workIP }}</div>
        <div v-if="activeJob && verifyItems.length" class="rv-verify">
          <VerifyReportPanel v-for="it in verifyItems" :key="it.us" :job-id="activeJob.jobId" :us="it.us" />
        </div>
        <div v-if="activeResult.reportId" class="rv-meta rv-report-meta">{{ $t('sched.report.id') }}: {{ activeResult.reportId }}</div>
        <div v-if="activeResult.reportArchivePath" class="rv-meta rv-report-meta" :title="activeResult.reportArchivePath">{{ $t('sched.report.archive') }}: {{ activeResult.reportArchivePath }}</div>
        <div v-if="report" ref="reportBody" class="md-body" v-html="reportHtml" />
        <div v-else class="rv-empty">{{ $t('sched.report.empty') }}</div>
      </div>
    </div>
  </div>
</template>

<style scoped>
.report-view { flex: 1; min-height: 0; display: flex; flex-direction: column; background: var(--bg0, var(--bg1)); }
.rv-head { display: flex; align-items: center; gap: 10px; height: 40px; padding: 0 12px; border-bottom: 1px solid var(--bd); }
.rv-back, .rv-session, .rv-continue, .rv-retry { background: var(--bg5, var(--bg4)); color: var(--tx); border: 1px solid var(--bd); border-radius: 4px; padding: 3px 10px; cursor: pointer; }
.rv-continue { color: var(--ac2); }
.rv-continue:disabled, .rv-retry:disabled { opacity: .6; cursor: default; }
.rv-agent-select { width: 170px; }
.rv-action-msg { color: var(--tx4); font-size: 11px; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.rv-process { flex: none; max-height: 32vh; display: flex; flex-direction: column; border-bottom: 1px solid var(--bd); background: var(--bg1); }
.rv-process-head { display: flex; align-items: center; gap: 8px; padding: 6px 12px 4px; }
.rv-process-text { margin: 0; padding: 0 12px 8px; overflow: auto; white-space: pre-wrap; word-break: break-word; font-family: ui-monospace, Consolas, monospace; font-size: 12px; color: var(--tx2); }
.rv-process-empty { padding: 8px 12px; text-align: left; }
.rv-title { font-weight: 700; color: var(--tx1); }
.rv-meta { color: var(--tx5); font-size: 12px; }
.rv-info, .rv-job-info { flex: none; padding: 6px 12px; border-bottom: 1px solid var(--bd); background: var(--bg1); }
.rv-info-title { color: var(--tx5); font-size: 11px; margin-bottom: 4px; }
.rv-info-grid { display: flex; flex-wrap: wrap; gap: 4px 18px; font-size: 12px; }
.rv-info-item { display: flex; align-items: center; gap: 6px; min-width: 0; max-width: 100%; }
.rv-info-label { color: var(--tx5); flex: none; }
.rv-info-val { color: var(--tx2); overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.rv-folder-row { flex: none; display: flex; align-items: center; gap: 8px; padding: 5px 12px; border-bottom: 1px solid var(--bd); }
.rv-folder-label { flex: none; color: var(--tx5); font-size: 11px; }
.rv-folder { min-width: 0; background: transparent; border: none; padding: 0; color: var(--ac2); cursor: pointer; font-size: 12px; font-family: ui-monospace, Consolas, monospace; text-align: left; word-break: break-all; }
.rv-folder:hover { text-decoration: underline; }
.rv-worker { padding: 6px 12px; border-bottom: 1px solid var(--bd); }
.rv-verify { padding: 0 12px; flex: none; max-height: 50vh; overflow: auto; }
.rv-report-meta { padding: 4px 12px; border-bottom: 1px solid var(--bd); overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.rv-body { flex: 1; display: flex; min-height: 0; }
.rv-list { width: 300px; flex: none; border-right: 1px solid var(--bd); overflow: auto; padding: 8px; }
.rv-list-title { color: var(--tx5); font-size: 11px; padding: 2px 6px 6px; }
.report-item { display: flex; align-items: center; gap: 8px; width: 100%; background: none; border: none; border-radius: 4px; color: var(--tx2); padding: 6px; cursor: pointer; font-size: 12px; text-align: left; }
.report-item:hover, .report-item.on { background: var(--bg5, var(--bg4)); }
.status-dot { width: 8px; height: 8px; border-radius: 50%; flex: none; background: var(--tx5); }
.status-dot.ok { background: #3fb950; }
.status-dot.bad { background: #e5534b; }
.status-dot.run { background: var(--ac2); }
.status-dot.wait { background: #d29922; }
.status-dot.queue { background: var(--tx5); }
.ri-time { flex: 1; }
.ri-status { color: var(--tx4); }
.ri-dur { color: var(--tx5); }
.rv-main { flex: 1; min-width: 0; display: flex; flex-direction: column; }
.prompt-box { flex: none; max-height: 30vh; overflow: auto; padding: 8px 12px; border-bottom: 1px solid var(--bd); background: var(--bg1); }
.rv-exec-prompt { flex: none; max-height: 42vh; overflow: auto; padding: 0 12px; border-bottom: 1px solid var(--bd); background: var(--bg1); }
.prompt-head { display: flex; align-items: center; gap: 8px; margin-bottom: 4px; }
.prompt-title { color: var(--tx5); font-size: 11px; }
.prompt-ver { font-size: 11px; max-width: 180px; }
.prompt-meta { color: var(--tx5); font-size: 11px; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.prompt-edit { margin-left: auto; flex: none; background: var(--bg5, var(--bg4)); color: var(--tx); border: 1px solid var(--bd); border-radius: 4px; padding: 2px 8px; cursor: pointer; font-size: 11px; }
.prompt-text { margin: 0; white-space: pre-wrap; word-break: break-word; font-size: 12px; color: var(--tx2); font-family: inherit; }
.prompt-hash { margin-top: 4px; color: var(--tx5); font-size: 10px; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.md-body { flex: 1; overflow: auto; padding: 12px 16px; color: var(--tx); }
.rv-empty { color: var(--tx5); padding: 24px; text-align: center; }
</style>
