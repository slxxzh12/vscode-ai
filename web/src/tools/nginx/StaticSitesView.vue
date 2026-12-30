<script setup lang="ts">
import { computed, onMounted, onUnmounted, ref } from 'vue';
import { ElMessage } from 'element-plus';
import type { UploadFile } from 'element-plus';
import { DEFAULT_STATIC_SITE_PREFIX, AI_SITE_DEFAULT_PORT } from '@devflow/shared';
import { t } from '../../i18n';
import { siteHost } from '../../siteHost';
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
function siteOrigin(): string {
  const site = api.site.value;
  const host = siteHost(site?.listenHost, site?.lanHost, location.hostname);
  const port = Number(site?.listenPort) || AI_SITE_DEFAULT_PORT;
  return `http://${host}:${port}`;
}
function recordUrl(r: StaticUploadRecord): string {
  return `${siteOrigin()}${recordPath(r)}`;
}
const uploadOpen = ref(false);
const uploadFile = ref<File | null>(null);
const uploadFileList = ref<UploadFile[]>([]);
const uploadPath = ref('');
const uploadSite = ref('');
const uploading = ref(false);
const uploadErr = ref('');
const defaultStaticDir = computed(() => String(api.site.value?.defaultStaticDir || '').trim());
const sites = computed(() => api.rules.value.filter((r) => !!r.staticDir || !!r.defaultStatic));
function normSitePrefix(v: string): string {
  const s = String(v || '').trim().replace(/\\/g, '/').replace(/^\/+|\/+$/g, '');
  return s ? `/${s}` : '';
}
interface UploadRootOption { id: string; label: string; root: string; prefix: string; defaultStatic: boolean }
const uploadRoots = computed<UploadRootOption[]>(() => {
  const out: UploadRootOption[] = sites.value.map((r) => {
    const root = String(r.staticDir || (r.defaultStatic ? defaultStaticDir.value : '') || '').trim();
    const name = String(r.name || r.id || '').trim();
    const prefix = normSitePrefix(r.sitePrefix);
    return {
      id: String(r.id || ''),
      label: prefix ? `${name} · ${prefix}` : name,
      root,
      prefix,
      defaultStatic: !!r.defaultStatic,
    };
  });
  if (!out.length && defaultStaticDir.value) {
    out.push({
      id: '',
      label: t('static_upload.site_auto'),
      root: defaultStaticDir.value,
      prefix: '',
      defaultStatic: true,
    });
  }
  return out;
});
const defaultUploadSiteId = computed(() => {
  const pick = uploadRoots.value.find((x) => x.defaultStatic) || uploadRoots.value[0];
  return pick ? pick.id : '';
});
const selectedUploadRoot = computed(() => uploadRoots.value.find((x) => x.id === uploadSite.value) || null);
function restoreDefaultUploadSite() {
  uploadSite.value = defaultUploadSiteId.value;
  uploadErr.value = '';
}
function openUploadDialog() {
  uploadErr.value = '';
  const cur = uploadRoots.value.find((x) => x.id === uploadSite.value);
  if (!cur) uploadSite.value = defaultUploadSiteId.value;
  uploadOpen.value = true;
}
function onUploadFileChange(file: UploadFile) {
  uploadFile.value = file.raw || null;
  uploadErr.value = '';
}
function onUploadFileRemove() {
  uploadFile.value = null;
  uploadFileList.value = [];
}
function onUploadExceed(files: File[]) {
  const f = Array.isArray(files) ? files[0] : null;
  if (!f) return;
  uploadFile.value = f;
  uploadFileList.value = [{ name: f.name, raw: f, uid: Date.now(), status: 'ready' } as UploadFile];
  uploadErr.value = '';
}
async function uploadZip() {
  if (uploading.value) return;
  uploadErr.value = '';
  if (!uploadRoots.value.some((x) => x.id === uploadSite.value)) {
    uploadErr.value = t('static_upload.root_none');
    return;
  }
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
    ElMessage.success(t('static_upload.upload_ok', { path: recordPath(rec), files: String(rec.files || 0) }));
    uploadFile.value = null;
    uploadFileList.value = [];
    uploadPath.value = '';
    uploadOpen.value = false;
    await loadRecords();
  } catch (e: any) {
    uploadErr.value = t('static_upload.upload_failed', { msg: (e as Error)?.message || String(e) });
  } finally {
    uploading.value = false;
  }
}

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
    rule: { ...emptyRule(), name: t('static_site.default_name'), mode: 'path', listenPort: 0, sitePrefix: nextPrefix(), spaFallback: true, showTree: true },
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
        <el-button type="primary" size="small" class="ur-open" data-action="open-upload-dialog" @click="openUploadDialog">
          {{ $t('static_upload.upload_btn') }}
        </el-button>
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
          <template #default="{ row }">
            <a class="urpathlink" :href="recordUrl(row)" target="_blank" rel="noopener" :title="$t('static_site.open')">{{ recordPath(row) }}</a>
          </template>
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

    <el-dialog v-model="uploadOpen" :title="$t('static_upload.dialog_title')" width="560px" append-to-body data-dialog="static-upload">
      <el-form label-position="top" class="urdlg">
        <el-form-item :label="$t('static_upload.root_dir')">
          <div class="urroot-row">
            <el-select v-model="uploadSite" class="urroot-sel" :placeholder="$t('static_upload.root_dir_ph')" data-field="upload-site">
              <el-option v-for="o in uploadRoots" :key="o.id || '__default__'" :label="o.label" :value="o.id" :title="o.root" />
            </el-select>
            <el-button size="small" :disabled="!uploadRoots.length || uploadSite === defaultUploadSiteId" data-action="restore-default-root" @click="restoreDefaultUploadSite">
              {{ $t('term.restore_default') }}
            </el-button>
          </div>
          <div v-if="selectedUploadRoot?.root" class="urroot-hint" :title="selectedUploadRoot.root">{{ selectedUploadRoot.root }}</div>
          <div v-if="!uploadRoots.length" class="urerr">{{ $t('static_upload.root_none') }}</div>
        </el-form-item>
        <el-form-item :label="$t('static_upload.sub_path')">
          <el-input v-model="uploadPath" :placeholder="$t('static_upload.root_path_ph')" data-field="upload-path" />
        </el-form-item>
        <el-form-item :label="$t('static_upload.zip_file')">
          <el-upload
            v-model:file-list="uploadFileList"
            class="urup"
            drag
            :auto-upload="false"
            :limit="1"
            accept=".zip,application/zip"
            :on-change="onUploadFileChange"
            :on-remove="onUploadFileRemove"
            :on-exceed="onUploadExceed"
          >
            <div class="urup-text">{{ $t('static_upload.pick_zip') }}</div>
          </el-upload>
        </el-form-item>
        <div v-if="uploadErr" class="urerr">{{ uploadErr }}</div>
      </el-form>
      <template #footer>
        <el-button :disabled="uploading" @click="uploadOpen = false">{{ $t('common.cancel') }}</el-button>
        <el-button type="primary" :loading="uploading" data-action="upload-zip" @click="uploadZip">
          {{ uploading ? $t('static_upload.uploading') : $t('static_upload.upload_btn') }}
        </el-button>
      </template>
    </el-dialog>
  </div>
</template>

<style scoped>
.ssbody { display: flex; flex-direction: column; height: 100%; min-height: 0; gap: 10px; overflow: auto; padding: 4px 2px; box-sizing: border-box; }
.ssempty { padding: 12px; opacity: .6; }
.uploadrec { border: 1px solid var(--bd); border-radius: 8px; background: var(--bg3); padding: 10px; flex: none; display: flex; flex-direction: column; gap: 8px; }
.urhead { display: flex; align-items: center; gap: 10px; flex-wrap: wrap; }
.urtitle { font-weight: 700; color: var(--tx1); font-size: 13px; }
.urhint { color: var(--tx4); font-size: 12px; }
.ur-open { margin-left: auto; }
.urempty { color: var(--tx4); font-size: 12px; padding: 6px 0; }
.urform { display: flex; align-items: center; gap: 8px; flex-wrap: wrap; }
.urdlg { padding: 0 2px; }
.urroot-row { display: flex; align-items: center; gap: 8px; max-width: 100%; }
.urroot-sel { width: 240px; max-width: 100%; }
.urroot-hint { width: 100%; margin-top: 4px; font-size: 12px; color: var(--tx4); overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.urup { width: 100%; }
.urup :deep(.el-upload-dragger) { padding: 18px 10px; }
.urup-text { color: var(--tx3); font-size: 12px; }
.urfile { font-size: 12px; color: var(--tx2); max-width: 260px; }
.urin { background: var(--bg2); border: 1px solid var(--bd); color: var(--tx2); border-radius: 6px; padding: 4px 8px; font-size: 12px; }
.urpath { min-width: 220px; }
.urbtn { background: var(--ac); border: 1px solid var(--ac); color: var(--onac); border-radius: 6px; padding: 5px 12px; cursor: pointer; font-size: 12px; }
.urbtn:disabled { opacity: .5; cursor: default; }
.urmsg { color: var(--ac2); font-size: 12px; }
.urerr { color: var(--err); font-size: 12px; }
.urtable { width: 100%; }
.urpathlink { color: var(--ac2); text-decoration: none; }
.urpathlink:hover { text-decoration: underline; }
</style>
