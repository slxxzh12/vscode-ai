<script setup lang="ts">
import { ref, watch } from 'vue';
import { t } from '../i18n';

const props = defineProps<{ open: boolean; role?: string }>();
const emit = defineEmits<{ (e: 'close'): void; (e: 'changed'): void }>();

async function api(method: string, path: string, body?: unknown) {
  const init: RequestInit = { method };
  if (body !== undefined) { init.headers = { 'Content-Type': 'application/json' }; init.body = JSON.stringify(body); }
  const res = await fetch(path, init);
  const text = await res.text();
  const data = text ? JSON.parse(text) : {};
  if (!res.ok) throw new Error(data.error || res.statusText);
  return data;
}

const jobDays = ref(90);
const onceDays = ref(15);
const recordDays = ref(30);
const isMaster = ref(props.role === 'master');
const loading = ref(false);
const busy = ref('');

function valid(d: number) { return Number.isInteger(d) && d >= 0 && d <= 3650; }

async function loadConfig() {
  loading.value = true;
  try {
    const d = await api('GET', '/api/scheduler/queue/config');
    if (typeof d.retentionDays === 'number') jobDays.value = d.retentionDays;
    if (typeof d.onceRetentionDays === 'number') onceDays.value = d.onceRetentionDays;
    if (typeof d.recordRetentionDays === 'number') recordDays.value = d.recordRetentionDays;
    if (d.role) isMaster.value = d.role === 'master';
  } catch { /* ignore */ }
  finally { loading.value = false; }
}

watch(() => props.open, (v) => { if (v) void loadConfig(); });

async function cleanupByConfig() {
  const out = { jobs: 0, once: 0, records: 0 };
  if (isMaster.value && jobDays.value > 0) {
    try {
      const r = await api('POST', '/api/scheduler/jobs/cleanup', { days: jobDays.value });
      out.jobs = Number(r.deleted) || 0;
    } catch { /* ignore */ }
  }
  if (onceDays.value > 0) {
    try {
      const r = await api('POST', '/api/scheduler/tasks/cleanup-once', { days: onceDays.value });
      out.once = Number(r.deleted) || 0;
    } catch { /* ignore */ }
  }
  if (recordDays.value > 0) {
    try {
      const r = await api('POST', '/api/scheduler/records/cleanup', { days: recordDays.value });
      const d = r.deleted || {};
      out.records = (Number(d.tasks) || 0) + (Number(d.logs) || 0) + (Number(d.reports) || 0);
    } catch { /* ignore */ }
  }
  return out;
}

async function saveConfig() {
  if (!valid(jobDays.value) || !valid(onceDays.value) || !valid(recordDays.value)) { alert(t('sched.cleanup.invalid')); return; }
  busy.value = 'save';
  try {
    const patch: Record<string, number> = { onceRetentionDays: onceDays.value, recordRetentionDays: recordDays.value };
    if (isMaster.value) patch.jobRetentionDays = jobDays.value;
    await api('PUT', '/api/scheduler/queue/cleanup-config', patch);
    const c = await cleanupByConfig();
    alert(t('sched.cleanup.saved_cleaned', { j: c.jobs, o: c.once, r: c.records }));
    emit('changed');
  } catch (e: any) { alert(String(e?.message || e)); }
  finally { busy.value = ''; }
}

async function cleanupFinishedAll() {
  if (!window.confirm(t('jobs.cleanup.all_confirm'))) return;
  busy.value = 'all';
  try {
    let jobs = 0;
    if (isMaster.value) {
      const r = await api('POST', '/api/scheduler/jobs/cleanup', { all: true });
      jobs = Number(r.deleted) || 0;
    }
    let once = 0;
    try {
      const ob = await api('POST', '/api/scheduler/tasks/cleanup-once');
      once = Number(ob.deleted) || 0;
    } catch { /* ignore */ }
    alert(t('jobs.cleanup.done', { n: jobs + once }));
    emit('changed');
  } catch (e: any) { alert(String(e?.message || e)); }
  finally { busy.value = ''; }
}
</script>

<template>
  <div v-if="open" class="cleanup-modal" @click.self="emit('close')">
    <div class="panel">
      <h3>{{ $t('sched.cleanup.title') }}</h3>
      <div v-if="loading" class="dim">…</div>
      <template v-else>
        <label v-if="isMaster" class="row">
          <span>{{ $t('sched.cleanup.job_days') }}</span>
          <input type="number" min="0" max="3650" v-model.number="jobDays" />
        </label>
        <label class="row">
          <span>{{ $t('sched.cleanup.once_days') }}</span>
          <input type="number" min="0" max="3650" v-model.number="onceDays" />
        </label>
        <div class="dim hint">{{ $t('sched.once.retention_hint') }}</div>
        <label class="row">
          <span>{{ $t('sched.cleanup.record_days') }}</span>
          <input type="number" min="0" max="3650" v-model.number="recordDays" />
        </label>
        <div class="dim hint">{{ $t('sched.records.retention_hint') }}</div>
        <div class="actions">
          <button :disabled="!!busy" @click="saveConfig">{{ $t('sched.cleanup.save') }}</button>
        </div>
        <div class="sep" />
        <div class="actions wrap">
          <button class="danger" :disabled="!!busy" @click="cleanupFinishedAll">{{ $t('jobs.action.cleanup') }}</button>
        </div>
      </template>
      <div class="foot">
        <button @click="emit('close')">{{ $t('common.close') }}</button>
      </div>
    </div>
  </div>
</template>

<style scoped>
.cleanup-modal { position: fixed; inset: 0; z-index: 90; background: rgba(0, 0, 0, .45); display: flex; align-items: center; justify-content: center; }
.panel { width: 420px; max-width: 92vw; background: var(--bg1); border: 1px solid var(--bd); border-radius: 8px; box-shadow: 0 12px 40px rgba(0, 0, 0, .4); padding: 14px 16px; color: var(--tx); }
.panel h3 { margin: 0 0 10px; font-size: 14px; }
.row { display: flex; align-items: center; justify-content: space-between; gap: 10px; margin: 6px 0; font-size: 12px; }
.row input { width: 110px; background: var(--bg3); color: var(--tx); border: 1px solid var(--bd); border-radius: 4px; padding: 4px 8px; }
.dim { opacity: .6; font-size: 11px; }
.hint { margin: 0 0 6px; }
.actions { display: flex; gap: 8px; margin-top: 8px; }
.actions.wrap { flex-wrap: wrap; }
.actions button, .foot button { background: var(--bg4); color: var(--tx); border: 1px solid var(--bd); border-radius: 4px; padding: 4px 12px; font-size: 12px; cursor: pointer; }
.actions button:disabled { opacity: .5; cursor: default; }
.actions button.danger { color: var(--err); }
.sep { border-top: 1px solid var(--bd); margin: 10px 0 2px; }
.foot { display: flex; justify-content: flex-end; margin-top: 12px; }
</style>
