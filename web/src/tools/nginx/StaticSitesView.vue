<script setup lang="ts">
import { computed, onMounted, onUnmounted, ref } from 'vue';
import { DEFAULT_STATIC_SITE_PREFIX } from '@devflow/shared';
import { t } from '../../i18n';
import { useNginx, emptyRule, type NginxRule } from './useNginx';
import StaticSiteCard from './StaticSiteCard.vue';

const api = useNginx();
const draft = ref<{ key: string; rule: NginxRule } | null>(null);
const highlightId = ref('');
let timer: ReturnType<typeof setInterval> | null = null;

interface StaticUploadRecord {
  id: string;
  ts: number;
  fileName: string;
  size: number;
  path: string;
  siteName?: string;
  sitePrefix?: string;
  files?: number;
  employeeId?: string;
  username?: string;
  name?: string;
}
const records = ref<StaticUploadRecord[]>([]);
async function loadRecords() {
  try {
    const j = await fetch('/api/static-upload/records?limit=100')
      .then((x) => (x.ok ? x.json() : { items: [] }))
      .catch(() => ({ items: [] }));
    records.value = Array.isArray(j?.items) ? j.items : [];
  } catch { records.value = []; }
}
function fmtTime(ts: number) {
  if (!ts) return '-';
  try { return new Date(ts).toLocaleString(); } catch { return '-'; }
}
function fmtSize(n: number) {
  const v = Number(n) || 0;
  if (v < 1024) return `${v} B`;
  if (v < 1024 * 1024) return `${(v / 1024).toFixed(1)} KB`;
  return `${(v / 1024 / 1024).toFixed(2)} MB`;
}
function recordPath(r: StaticUploadRecord) {
  const prefix = String(r.sitePrefix || '').replace(/\/+$/, '');
  const rel = String(r.path || '').replace(/^\/+|\/+$/g, '');
  return (!prefix && !rel) ? '/' : `${prefix}/${rel}`;
}
function recordUser(r: StaticUploadRecord) {
  return r.employeeId || r.name || r.username || '-';
}
const fileInput = ref<HTMLInputElement | null>(null);
const uploadFile = ref<File | null>(null);
const uploadPath = ref('');
const uploadSite = ref('');
const uploading = ref(false);
const uploadMsg = ref('');
const uploadErr = ref('');
function onPickZip(e: Event) {
  const el = e.target as HTMLInputElement;
  uploadFile.value = el.files && el.files[0] ? el.files[0] : null;
  uploadMsg.value = '';
  uploadErr.value = '';
}
function siteOptionLabel(r: NginxRule) {
  const name = String(r.name || r.id || '').trim();
  const prefix = String(r.sitePrefix || '').trim();
  return prefix ? `${name} · ${prefix}` : name;
}
async function uploadZip() {
  if (uploading.value) return;
  uploadMsg.value = '';
  uploadErr.value = '';
  if (!uploadFile.value) { uploadErr.value = t('static_upload.no_file'); return; }
  const fd = new FormData();
  fd.append('file', uploadFile.value, uploadFile.value.name);
  const rel = uploadPath.value.trim();
  if (rel) fd.append('path', rel);
  if (uploadSite.value) fd.append('site', uploadSite.value);
  uploading.value = true;
  try {
    const res = await fetch('/api/static-upload', { method: 'POST', body: fd });
    const j = await res.json().catch(() => ({}));
    if (!res.ok) throw new Error(String(j?.error || `HTTP ${res.status}`));
    const rec = j.record || {};
    uploadMsg.value = t('static_upload.upload_ok', { path: recordPath(rec), files: String(rec.files || 0) });
    uploadFile.value = null;
    uploadPath.value = '';
    if (fileInput.value) fileInput.value.value = '';
    await loadRecords();
  } catch (e: any) {
    uploadErr.value = t('static_upload.upload_failed', { msg: (e as Error)?.message || String(e) });
  } finally {
    uploading.value = false;
  }
}

const sites = computed(() => api.rules.value.filter((r) => !!r.staticDir || !!r.defaultStatic));

function nextPrefix(): string {
  const used = new Set(api.rules.value
    .filter((r) => !!r.staticDir || !!r.defaultStatic)
    .map((r) => String(r.sitePrefix || '').trim().replace(/\\/g, '/').replace(/^\/+|\/+$/g, '').toLowerCase())
    .filter(Boolean)
    .map((s) => `/${s}`));
  let n = 1;
  let prefix = DEFAULT_STATIC_SITE_PREFIX;
  while (used.has(prefix)) { n += 1; prefix = `${DEFAULT_STATIC_SITE_PREFIX}${n}`; }
  return prefix;
}

function newSite() {
  draft.value = {
    key: `static-${Date.now()}-${Math.random().toString(36).slice(2)}`,
    rule: { ...emptyRule(), name: t('static_site.default_name'), mode: 'path', listenPort: 0, sitePrefix: nextPrefix(), spaFallback: true },
  };
}
function onSaved(rule: NginxRule) {
  draft.value = null;
  highlightId.value = rule.id || '';
}
function clearDraft() { draft.value = null; }

onMounted(async () => {
  const wanted = new URLSearchParams(location.search).get('rule') || '';
  await Promise.all([api.load(), loadRecords()]);
  if (!draft.value) newSite();
  if (wanted && sites.value.some((r) => r.id === wanted)) highlightId.value = wanted;
  timer = setInterval(() => { void api.load(); void loadRecords(); }, 2000);
});
onUnmounted(() => { if (timer) clearInterval(timer); });
</script>

<template>
  <div class="ssbody">
    <StaticSiteCard
      v-if="draft"
      :key="draft.key"
      :rule="draft.rule"
      :api="api"
      draft
      @saved="onSaved"
      @deleted="clearDraft"
    />

    <StaticSiteCard
      v-for="r in sites"
      :key="r.id"
      :rule="r"
      :api="api"
      :status="r.id ? api.status.value[r.id] : null"
      :highlight="highlightId === r.id"
    />

    <div v-if="!sites.length && !draft" class="ssempty">{{ $t('static_site.empty') }}</div>

    <section class="uploadrec">
      <div class="urhead">
        <span class="urtitle">{{ $t('static_upload.records_title') }}</span>
        <span class="urhint">{{ $t('static_upload.hint') }}</span>
      </div>
      <div class="urform">
        <input ref="fileInput" class="urfile" type="file" accept=".zip,application/zip" data-field="upload-zip" @change="onPickZip" />
        <input v-model="uploadPath" class="urin urpath" data-field="upload-path" :placeholder="$t('static_upload.root_path_ph')" :title="$t('static_upload.root_path')" />
        <select v-model="uploadSite" class="urin ursite" data-field="upload-site" :title="$t('static_upload.site')">
          <option value="">{{ $t('static_upload.site_auto') }}</option>
          <option v-for="s in sites" :key="s.id" :value="s.id">{{ siteOptionLabel(s) }}</option>
        </select>
        <button class="urbtn" :disabled="uploading" data-action="upload-zip" @click="uploadZip">
          {{ uploading ? $t('static_upload.uploading') : $t('static_upload.upload_btn') }}
        </button>
        <span v-if="uploadMsg" class="urmsg">{{ uploadMsg }}</span>
        <span v-if="uploadErr" class="urerr">{{ uploadErr }}</span>
      </div>
      <div v-if="!records.length" class="urempty">{{ $t('static_upload.records_empty') }}</div>
      <el-table v-else :data="records" size="small" class="urtable" max-height="260">
        <el-table-column :label="$t('static_upload.col_time')" width="170">
          <template #default="{ row }">{{ fmtTime(row.ts) }}</template>
        </el-table-column>
        <el-table-column :label="$t('static_upload.col_file')" min-width="160">
          <template #default="{ row }">{{ row.fileName }}</template>
        </el-table-column>
        <el-table-column :label="$t('static_upload.col_path')" min-width="180">
          <template #default="{ row }">{{ recordPath(row) }}</template>
        </el-table-column>
        <el-table-column :label="$t('static_upload.col_files')" width="80">
          <template #default="{ row }">{{ row.files || 0 }}</template>
        </el-table-column>
        <el-table-column :label="$t('static_upload.col_size')" width="110">
          <template #default="{ row }">{{ fmtSize(row.size) }}</template>
        </el-table-column>
        <el-table-column :label="$t('static_upload.col_user')" min-width="120">
          <template #default="{ row }">{{ recordUser(row) }}</template>
        </el-table-column>
      </el-table>
    </section>
  </div>
</template>

<style scoped>
.ssbody { display: flex; flex-direction: column; height: 100%; min-height: 0; gap: 10px; overflow: auto; padding: 4px 2px; box-sizing: border-box; }
.ssempty { padding: 12px; opacity: .6; }
.uploadrec { border: 1px solid var(--bd); border-radius: 8px; background: var(--bg3); padding: 10px; flex: none; display: flex; flex-direction: column; gap: 8px; }
.urhead { display: flex; align-items: baseline; gap: 10px; flex-wrap: wrap; }
.urtitle { font-weight: 700; color: var(--tx1); font-size: 13px; }
.urhint { color: var(--tx4); font-size: 12px; }
.urempty { color: var(--tx4); font-size: 12px; padding: 6px 0; }
.urform { display: flex; align-items: center; gap: 8px; flex-wrap: wrap; }
.urfile { font-size: 12px; color: var(--tx2); max-width: 260px; }
.urin { background: var(--bg2); border: 1px solid var(--bd); color: var(--tx2); border-radius: 6px; padding: 4px 8px; font-size: 12px; }
.urpath { min-width: 220px; }
.urbtn { background: var(--ac); border: 1px solid var(--ac); color: var(--onac); border-radius: 6px; padding: 5px 12px; cursor: pointer; font-size: 12px; }
.urbtn:disabled { opacity: .5; cursor: default; }
.urmsg { color: var(--ac2); font-size: 12px; }
.urerr { color: var(--err); font-size: 12px; }
.urtable { width: 100%; }
</style>
