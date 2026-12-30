<script setup lang="ts">
import { onBeforeUnmount, ref } from 'vue';
import { t } from '../i18n';
import { commitPlan, startPlanTask, uploadPlanZip } from '../pipeline';
import { requestSchedulerOpen } from '../scheduler/schedulerIntent';

const props = defineProps<{ pipelineId?: string }>();

const fileInput = ref<HTMLInputElement | null>(null);
const file = ref<File | null>(null);
const us = ref('');
const branchUser = ref(loadStored('df-plan-upload-branch-user'));
const dts = ref('');
const scheduledAt = ref('');
const doCommit = ref(true);
const busy = ref(false);
const error = ref('');
const uploadedDir = ref('');
const commitBranch = ref('');
const mergeUrl = ref('');
const taskId = ref('');
const jobId = ref('');
const jobStatus = ref<number | null>(null);
const statusText = ref('');
let pollTimer: ReturnType<typeof setInterval> | null = null;

function loadStored(key: string): string {
  try { return String(localStorage.getItem(key) || ''); } catch { return ''; }
}
function store(key: string, value: string) {
  try { if (value) localStorage.setItem(key, value); } catch { /* ignore */ }
}
function errMsg(e: any): string {
  return String(e?.message || e || '');
}
function onFileChange(e: Event) {
  const input = e.target as HTMLInputElement;
  file.value = input.files && input.files[0] ? input.files[0] : null;
  error.value = '';
}
function statusLabel(st: number): string {
  if (st === 0) return t('pipeline.plan_upload.status.queued');
  if (st === 1) return t('pipeline.plan_upload.status.success');
  if (st === 2) return t('pipeline.plan_upload.status.failed');
  if (st === 3) return t('pipeline.plan_upload.status.running');
  if (st === 4) return t('pipeline.plan_upload.status.pending');
  return '';
}
function stopPoll() {
  if (pollTimer) { clearInterval(pollTimer); pollTimer = null; }
}
async function refreshJobStatus() {
  if (!jobId.value) return;
  try {
    const res = await fetch(`/api/scheduler/jobs/${encodeURIComponent(jobId.value)}`);
    if (!res.ok) return;
    const data = await res.json();
    const st = Number(data?.job?.status);
    if (Number.isFinite(st)) {
      jobStatus.value = st;
      statusText.value = statusLabel(st);
      if (st === 1 || st === 2 || st === 4) stopPoll();
    }
  } catch { /* ignore */ }
}
function startPoll() {
  stopPoll();
  void refreshJobStatus();
  pollTimer = setInterval(() => { void refreshJobStatus(); }, 2000);
}
function openTask() {
  if (!taskId.value && !jobId.value) return;
  requestSchedulerOpen({
    selectOnly: true,
    ...(taskId.value ? { taskId: taskId.value } : {}),
    ...(jobId.value ? { jobId: jobId.value } : {}),
  });
}
async function submit() {
  if (busy.value) return;
  const f = file.value;
  if (!f) { error.value = t('pipeline.plan_upload.need_file'); return; }
  busy.value = true;
  error.value = '';
  uploadedDir.value = '';
  commitBranch.value = '';
  mergeUrl.value = '';
  taskId.value = '';
  jobId.value = '';
  jobStatus.value = null;
  statusText.value = '';
  stopPoll();
  try {
    const up = await uploadPlanZip(props.pipelineId || '', us.value.trim(), f);
    if (up.error || up.ok === false) throw new Error(`${up.error || 'upload-failed'}${up.message ? ': ' + up.message : ''}`);
    const planUs = String(up.us || us.value || '').trim();
    if (planUs) { us.value = planUs; store('df-plan-upload-us', planUs); }
    uploadedDir.value = String(up.dir || '');
    const user = branchUser.value.trim();
    if (user) store('df-plan-upload-branch-user', user);
    if (doCommit.value) {
      const cm = await commitPlan({ id: props.pipelineId, us: planUs, ...(user ? { branchUser: user } : {}) });
      if (cm.error || cm.ok === false) {
        const detail = [cm.error, cm.message, cm.merge?.error, cm.merge?.message].filter(Boolean).join(' / ');
        throw new Error(t('pipeline.plan_upload.commit_failed', { msg: detail || 'commit-failed' }));
      }
      commitBranch.value = String(cm.branch || '');
      mergeUrl.value = String(cm.mergeUrl || cm.merge?.url || '');
    }
    const st = await startPlanTask({
      id: props.pipelineId, us: planUs, dts: dts.value.trim(),
      ...(user ? { branchUser: user } : {}),
      ...(scheduledAt.value.trim() ? { scheduledAt: scheduledAt.value.trim() } : {}),
    });
    if (st.error || st.ok === false) {
      throw new Error(t('pipeline.plan_upload.start_failed', { msg: [st.error, st.message].filter(Boolean).join(': ') || 'start-failed' }));
    }
    taskId.value = String(st.taskId || '');
    jobId.value = String(st.jobId || '');
    if (st.scheduled) {
      statusText.value = t('pipeline.plan_upload.scheduled', {
        taskId: taskId.value, time: st.timerAt ? new Date(Number(st.timerAt)).toLocaleString() : '-',
      });
    } else if (jobId.value) {
      startPoll();
    }
  } catch (e: any) {
    const msg = errMsg(e);
    error.value = msg;
  } finally {
    busy.value = false;
  }
}
onBeforeUnmount(() => stopPoll());
</script>

<template>
  <div class="pu" :aria-label="$t('pipeline.plan_upload.title')">
    <div class="pu-head">{{ $t('pipeline.plan_upload.title') }}</div>
    <div class="pu-row">
      <label class="pu-label">{{ $t('pipeline.plan_upload.zip') }}</label>
      <input ref="fileInput" class="pu-file" type="file" accept=".zip" @change="onFileChange" />
    </div>
    <div class="pu-row">
      <label class="pu-label">{{ $t('pipeline.plan_upload.us') }}</label>
      <input v-model="us" class="pu-input" :placeholder="$t('pipeline.plan_upload.us_ph')" />
    </div>
    <div class="pu-row">
      <label class="pu-label">{{ $t('pipeline.plan_upload.branch_user') }}</label>
      <input v-model="branchUser" class="pu-input" :placeholder="$t('pipeline.plan_upload.branch_user_ph')" />
    </div>
    <div class="pu-row">
      <label class="pu-label">{{ $t('pipeline.plan_upload.dts') }}</label>
      <input v-model="dts" class="pu-input" :placeholder="$t('pipeline.plan_upload.dts_ph')" />
    </div>
    <div class="pu-row">
      <label class="pu-label">{{ $t('pipeline.plan_upload.schedule') }}</label>
      <input v-model="scheduledAt" class="pu-input" :placeholder="$t('pipeline.plan_upload.schedule_ph')" />
    </div>
    <label class="pu-check">
      <input v-model="doCommit" type="checkbox" />
      <span>{{ $t('pipeline.plan_upload.commit') }}</span>
    </label>
    <button class="pu-submit" :disabled="busy" @click="submit">
      {{ busy ? $t('pipeline.plan_upload.busy') : $t('pipeline.plan_upload.submit') }}
    </button>
    <div v-if="error" class="pu-err">{{ error }}</div>
    <div v-if="uploadedDir" class="pu-ok">{{ $t('pipeline.plan_upload.uploaded', { dir: uploadedDir }) }}</div>
    <div v-if="commitBranch" class="pu-ok">
      <template v-if="mergeUrl">
        {{ $t('pipeline.plan_upload.committed', { branch: commitBranch, url: mergeUrl }) }}
        <a class="pu-link" :href="mergeUrl" target="_blank" rel="noopener">{{ mergeUrl }}</a>
      </template>
      <template v-else>{{ $t('pipeline.plan_upload.committed_no_url', { branch: commitBranch }) }}</template>
    </div>
    <div v-if="taskId || jobId" class="pu-task">
      <span v-if="statusText" class="pu-status">{{ statusText }}</span>
      <button type="button" class="pu-view" @click="openTask">{{ $t('pipeline.plan_upload.view_task') }}</button>
    </div>
  </div>
</template>

<style scoped>
.pu { display: flex; flex-direction: column; gap: 6px; padding: 10px 12px; border: 1px solid var(--bd); border-radius: 8px; background: var(--bg2); min-width: 0; }
.pu-head { font-size: 14px; font-weight: 600; color: var(--tx1); }
.pu-row { display: flex; align-items: center; gap: 6px; font-size: 12px; color: var(--tx3); }
.pu-label { flex: none; width: 72px; color: var(--tx4); }
.pu-input { flex: 1; min-width: 0; background: var(--bg1); color: var(--tx); border: 1px solid var(--bd); border-radius: 4px; padding: 4px 6px; font: inherit; }
.pu-file { flex: 1; min-width: 0; font-size: 11px; color: var(--tx3); }
.pu-check { display: flex; align-items: center; gap: 6px; font-size: 12px; color: var(--tx3); cursor: pointer; }
.pu-submit { background: var(--ac); color: var(--onac); border: none; border-radius: 4px; padding: 7px 12px; font-size: 13px; font-weight: 600; cursor: pointer; }
.pu-submit:disabled { opacity: .6; cursor: default; }
.pu-err { color: var(--err); font-size: 12px; word-break: break-all; }
.pu-ok { color: var(--ok, #3fb950); font-size: 12px; word-break: break-all; }
.pu-link { color: var(--ac2); word-break: break-all; }
.pu-task { display: flex; align-items: center; gap: 8px; font-size: 12px; }
.pu-status { color: var(--tx3); }
.pu-view { background: var(--bg4); color: var(--ac2); border: 1px solid var(--bd); border-radius: 4px; padding: 3px 8px; font-size: 12px; cursor: pointer; }
</style>
