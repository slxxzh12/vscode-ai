<script setup lang="ts">
import { onMounted, ref } from 'vue';
import { t } from '../i18n';
import { commitPlan, uploadPlanZip } from '../pipeline';

const props = defineProps<{ pipelineId?: string }>();

const fileInput = ref<HTMLInputElement | null>(null);
const file = ref<File | null>(null);
const us = ref('');
const branchUser = ref(loadStored('df-plan-upload-branch-user'));
const doCommit = ref(true);
const busy = ref(false);
const error = ref('');
const uploadedDir = ref('');
const commitBranch = ref('');
const mergeUrl = ref('');

function loadStored(key: string): string {
  try { return String(localStorage.getItem(key) || ''); } catch { return ''; }
}
function store(key: string, value: string) {
  try { if (value) localStorage.setItem(key, value); } catch { /* ignore */ }
}
function errMsg(e: any): string {
  return String(e?.message || e || '');
}
onMounted(async () => {
  if (String(branchUser.value || '').trim()) return;
  try {
    const r = await fetch('/api/collab/identity').then((x) => (x.ok ? x.json() : null));
    const id = String(r?.identity?.employeeId || '').trim();
    if (id && !String(branchUser.value || '').trim()) branchUser.value = id;
  } catch { /* ignore */ }
});
function onFileChange(e: Event) {
  const input = e.target as HTMLInputElement;
  file.value = input.files && input.files[0] ? input.files[0] : null;
  error.value = '';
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
  } catch (e: any) {
    const msg = errMsg(e);
    error.value = msg;
  } finally {
    busy.value = false;
  }
}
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
