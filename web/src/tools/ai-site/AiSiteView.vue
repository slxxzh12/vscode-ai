<script setup lang="ts">
import { computed, onMounted, ref } from 'vue';
import { ElMessage } from 'element-plus';
import { t } from '../../i18n';
import { pickErrorText } from '../../pickFolder';
import { copyText } from '../../clipboard';
import { siteHost } from '../../siteHost';
import AiRunView from '../../ai-run/AiRunView.vue';
import AuthSettingsHint from '../../auth/AuthSettingsHint.vue';
import AiResultView from './AiResultView.vue';
import { useAiSite, type AiSiteConfig, type AiSitePlugin, type AiSiteRecord } from './useAiSite';

const api = useAiSite();
const form = ref<AiSiteConfig | null>(null);
const msg = ref('');
const busy = ref(false);
const uploadBusy = ref(false);
const uploadInput = ref<HTMLInputElement | null>(null);

const toolOpen = ref(false);
const toolPlugin = ref<AiSitePlugin | null>(null);
const toolValues = ref<Record<string, any>>({});
const toolFiles = ref<Record<string, File | null>>({});
const toolBusy = ref(false);
const toolMsg = ref('');
const toolResult = ref<any>(null);
const toolFileUrl = ref('');
const toolRunId = ref('');

const recordOpen = ref(false);
const activeRecord = ref<AiSiteRecord | null>(null);

function normPath(p: string | undefined): string {
  return String(p || '').replace(/\\/g, '/').replace(/\/+$/, '').toLowerCase();
}
function samePath(a: string | undefined, b: string | undefined): boolean {
  const x = normPath(a);
  return !!x && x === normPath(b);
}

const running = computed(() => api.status.value?.status === 'running');
const statusType = computed(() => {
  const s = api.status.value?.status;
  return s === 'running' ? 'success' : s === 'error' ? 'danger' : 'info';
});
const statusText = computed(() => {
  const s = api.status.value?.status;
  if (s === 'running') return t('nginx.running');
  if (s === 'error') return api.status.value?.error || t('nginx.error');
  return t('nginx.stopped');
});
const usingDefault = computed(() => {
  const f = form.value;
  if (!f) return false;
  return !!f.pluginRootDefault || samePath(f.pluginRoot, f.pluginRootDefaultPath);
});

function baseHost(): string {
  const c = form.value;
  if (!c) return '';
  const host = siteHost(c.listenHost, api.lanHost.value, location.hostname);
  return `http://${host}:${c.listenPort}${c.pathPrefix}`;
}
function accessUrl(): string { return `${baseHost()}/`; }

onMounted(async () => {
  try {
    await api.load();
    form.value = api.config.value ? { ...api.config.value } : null;
  } catch (e) { msg.value = String((e as Error)?.message || e); }
});

async function pickDir() {
  try {
    const r = await api.pickFolder();
    if (r.error) { msg.value = pickErrorText(r); return; }
    if (r.cancelled || !r.path || !form.value) return;
    form.value = { ...form.value, pluginRoot: r.path, pluginRootDefault: false };
  } catch (e) { msg.value = String((e as Error)?.message || e); }
}

function useDefaultDir() {
  if (!form.value) return;
  form.value = { ...form.value, pluginRoot: form.value.pluginRootDefaultPath || '', pluginRootDefault: true };
}

async function doSave() {
  if (!form.value) return;
  busy.value = true; msg.value = '';
  try {
    const { pluginRootDefault: _pd, pluginRootDefaultPath: _pp, ...payload } = form.value;
    const saved = await api.save(payload);
    form.value = { ...saved };
    ElMessage.success(t('nginx.saved_ok'));
  } catch (e) { msg.value = String((e as Error)?.message || e); } finally { busy.value = false; }
}

async function toggle() {
  busy.value = true;
  try {
    if (running.value) await api.stop(); else await api.start();
    form.value = api.config.value ? { ...api.config.value } : null;
  } catch (e) { msg.value = String((e as Error)?.message || e); } finally { busy.value = false; }
}

async function copyAccess() { await copyText(accessUrl()); ElMessage.success(t('nginx.copied')); }
function openSite() { window.open(accessUrl(), '_blank', 'noopener'); }

function openTool(p: AiSitePlugin) {
  if (p.error) return;
  const values: Record<string, any> = {};
  for (const f of p.fields || []) {
    if (f.type === 'file') { values[f.key] = ''; continue; }
    if (f.type === 'checkbox') values[f.key] = f.default === 'true';
    else if (f.type === 'number') values[f.key] = f.default !== undefined && f.default !== '' ? Number(f.default) : undefined;
    else values[f.key] = f.default ?? '';
  }
  toolPlugin.value = p;
  toolValues.value = values;
  toolFiles.value = {};
  toolMsg.value = '';
  toolResult.value = null;
  toolFileUrl.value = '';
  toolRunId.value = '';
  toolBusy.value = false;
  toolOpen.value = true;
}

function onPickFile(key: string, e: Event) {
  const input = e.target as HTMLInputElement;
  const file = input.files?.[0] || null;
  toolFiles.value = { ...toolFiles.value, [key]: file };
}

function readFileBase64(file: File): Promise<string> {
  return new Promise((resolve, reject) => {
    const r = new FileReader();
    r.onload = () => {
      const s = String(r.result || '');
      const i = s.indexOf(',');
      resolve(i >= 0 ? s.slice(i + 1) : s);
    };
    r.onerror = () => reject(r.error || new Error('read failed'));
    r.readAsDataURL(file);
  });
}

const toolSubmitText = computed(() => toolPlugin.value?.ui?.submitText || t('ai_site.form.run'));

async function submitTool() {
  const p = toolPlugin.value;
  if (!p) return;
  const missing = (p.fields || []).filter((f) => f.required
    && (f.type === 'file' ? !toolFiles.value[f.key] : !String(toolValues.value[f.key] ?? '').trim()));
  if (missing.length) {
    ElMessage.warning(t('ai_site.required', { name: missing.map((f) => f.label).join(', ') }));
    return;
  }
  toolBusy.value = true;
  toolMsg.value = '';
  toolResult.value = null;
  toolFileUrl.value = '';
  toolRunId.value = '';
  try {
    const values: Record<string, string> = {};
    const files: Record<string, { name: string; data: string }> = {};
    for (const f of p.fields || []) {
      if (f.type === 'file') {
        const file = toolFiles.value[f.key];
        if (file) files[f.key] = { name: file.name, data: await readFileBase64(file) };
        continue;
      }
      if (f.type === 'checkbox') { if (toolValues.value[f.key]) values[f.key] = '1'; }
      else values[f.key] = String(toolValues.value[f.key] ?? '');
    }
    const j = await api.runPlugin(p.name, values, files);
    if (j.runId) {
      toolRunId.value = j.runId;
    } else {
      toolResult.value = j.result ?? null;
      toolFileUrl.value = j.fileUrl || '';
      await api.loadRecords();
    }
  } catch (e) {
    toolMsg.value = String((e as Error)?.message || e);
  } finally {
    toolBusy.value = false;
  }
}

function openRecord(rec: AiSiteRecord) {
  activeRecord.value = rec;
  recordOpen.value = true;
}
function recordFileUrl(rec: AiSiteRecord): string {
  if (rec.fileUrl) return rec.fileUrl;
  const file = rec.result && rec.result.kind === 'file' ? String(rec.result.file || '') : '';
  if (!file) return '';
  return `/api/ai-site/plugin-file?plugin=${encodeURIComponent(rec.plugin)}&path=${encodeURIComponent(file)}`;
}
function fmtTime(ts: number): string {
  try { return new Date(Number(ts) || 0).toLocaleString(); } catch { return String(ts || ''); }
}

function pickPluginZip() { uploadInput.value?.click(); }
async function onUploadPlugin(e: Event) {
  const input = e.target as HTMLInputElement;
  const file = input.files?.[0];
  input.value = '';
  if (!file) return;
  uploadBusy.value = true;
  try {
    const r = await api.uploadPlugin(file);
    ElMessage.success(t('ai_site.plugins.upload_ok', { name: r.plugin }));
  } catch (err) {
    ElMessage.error(`${t('ai_site.plugins.upload')}: ${String((err as Error)?.message || err)}`);
  } finally {
    uploadBusy.value = false;
  }
}

</script>

<template>
  <div v-if="form" class="aibody-wrap">
    <div class="ai-layout">
      <aside class="reclist" data-section="records">
        <div class="rechead">{{ $t('ai_site.records.title') }}</div>
        <div v-if="!api.records.value.length" class="hint">{{ $t('ai_site.records.empty') }}</div>
        <button v-for="rec in api.records.value" :key="rec.id" class="recitem" type="button" @click="openRecord(rec)">
          <span class="recname">{{ rec.pluginTitle || rec.plugin }}</span>
          <span class="recmeta">{{ rec.userInfo?.username || rec.user }} · {{ fmtTime(rec.startedAt) }}</span>
          <el-tag size="small" :type="rec.status === 'error' ? 'danger' : 'success'">
            {{ rec.status === 'error' ? $t('ai_site.record.error') : $t('ai_site.record.success') }}
          </el-tag>
        </button>
      </aside>
      <div class="aimain aibody">
    <div class="accessbar" data-field="access-url">
      <span>{{ $t('nginx.access_url') }}: <a class="urllink" :href="accessUrl()" target="_blank" rel="noopener" :title="accessUrl()"><code>{{ accessUrl() }}</code></a></span>
      <el-button size="small" @click="copyAccess">{{ $t('nginx.copy') }}</el-button>
      <el-button size="small" @click="openSite">{{ $t('static_site.open') }}</el-button>
    </div>
    <el-card shadow="never" class="aicard config">
      <template #header>
        <div class="head">
          <div class="title">
            <span class="dot" :class="api.status.value?.status" />
            <span>{{ $t('ai_site.title') }}</span>
            <el-tag size="small" :type="statusType" effect="plain">{{ statusText }}</el-tag>
          </div>
          <el-button :type="running ? 'danger' : 'success'" size="small" :loading="busy" @click="toggle">
            {{ running ? $t('nginx.stop') : $t('nginx.start') }}
          </el-button>
        </div>
      </template>

      <el-form label-position="top" class="aiform">
        <el-form-item :label="$t('static_site.root_dir')">
          <div class="dirrow">
            <el-input
              v-model="form.pluginRoot"
              data-field="plugin-root"
              :placeholder="form.pluginRootDefaultPath || $t('nginx.static_dir_ph')"
              clearable
            />
            <el-button size="small" @click="pickDir">{{ $t('nginx.pick_dir') }}</el-button>
            <el-button size="small" @click="useDefaultDir">{{ $t('ai_site.use_default_dir') }}</el-button>
            <el-tag v-if="usingDefault" type="success" effect="plain">{{ $t('ai_site.default_dir') }}</el-tag>
          </div>
          <div class="hint">{{ $t('ai_site.default_dir_hint') }}</div>
        </el-form-item>

        <div class="grid3">
          <el-form-item :label="$t('nginx.listen_port')">
            <el-input-number v-model="form.listenPort" data-field="listen-port" :min="1" :max="65535" controls-position="right" />
          </el-form-item>
          <el-form-item :label="$t('nginx.path_prefix')">
            <el-input v-model="form.pathPrefix" data-field="path-prefix" placeholder="/ai" />
          </el-form-item>
          <el-form-item :label="$t('ai_site.login.title')">
            <el-switch v-model="form.requireAuth" data-field="require-auth" />
          </el-form-item>
        </div>
        <div class="hint">{{ $t('ai_site.port_hint') }}</div>

        <div class="actions">
          <el-button type="primary" size="small" :loading="busy" @click="doSave">{{ $t('nginx.saved') }}</el-button>
          <span v-if="msg" class="msg">{{ msg }}</span>
        </div>
      </el-form>
    </el-card>

    <el-card shadow="never" class="aicard users authcard" data-section="auth-users">
      <AuthSettingsHint />
    </el-card>

    <el-card shadow="never" class="aicard plugins">
      <template #header>
        <div class="head">
          <div class="title">{{ $t('ai_site.result.output') }}</div>
          <el-button size="small" :loading="uploadBusy" @click="pickPluginZip">{{ $t('ai_site.plugins.upload') }}</el-button>
          <input ref="uploadInput" type="file" accept=".zip,application/zip" style="display: none" @change="onUploadPlugin" />
        </div>
      </template>
      <div class="hint">{{ $t('ai_site.plugins.upload_hint') }}</div>
      <el-table :data="api.plugins.value" size="small" :empty-text="$t('ai_site.plugins.empty')">
        <el-table-column :label="$t('ai_site.plugin.title')" prop="title" min-width="140" />
        <el-table-column :label="$t('ai_site.plugin.id')" prop="name" width="150" />
        <el-table-column :label="$t('ai_site.plugin.type')" width="110">
          <template #default="{ row }">
            <el-tag size="small" effect="plain">{{ $t(`ai_site.plugin.type.${row.type || 'workflow'}`) }}</el-tag>
          </template>
        </el-table-column>
        <el-table-column :label="$t('ai_site.plugin.description')" prop="description" min-width="240" show-overflow-tooltip />
        <el-table-column :label="$t('ai_site.plugin.status')" width="100">
          <template #default="{ row }">
            <el-tag v-if="row.error" type="danger" size="small">{{ $t('ai_site.plugins.bad') }}</el-tag>
            <el-tag v-else type="success" size="small">{{ $t('ai_site.plugin.ok') }}</el-tag>
          </template>
        </el-table-column>
        <el-table-column :label="$t('ai_site.result.actions')" width="90" align="right">
          <template #default="{ row }">
            <el-button size="small" type="primary" link :disabled="!!row.error" @click="openTool(row)">
              {{ (row.type || 'workflow') === 'workflow' ? $t('ai_site.form.run') : $t('ai_site.form.open') }}
            </el-button>
          </template>
        </el-table-column>
      </el-table>
    </el-card>
      </div>
    </div>

    <el-dialog
      v-model="toolOpen"
      :title="toolPlugin?.title || ''"
      width="82%"
      top="5vh"
      append-to-body
      class="ai-tool-dialog"
      data-dialog="plugin"
    >
      <div v-if="toolPlugin" class="toolbody">
        <p class="hint">{{ toolPlugin.description }}</p>
        <template v-if="toolPlugin.type === 'js'">
          <p><b>{{ $t('ai_site.api.method') }}:</b> POST</p>
          <p><b>{{ $t('ai_site.api.endpoint') }}:</b> <code>{{ `${accessUrl()}p/${encodeURIComponent(toolPlugin.name)}/api` }}</code></p>
          <p class="hint">{{ $t('ai_site.api.auth_hint') }}</p>
          <p class="hint">{{ $t('ai_site.api.body_hint') }}</p>
        </template>
        <template v-else>
          <el-form label-position="top" class="runform">
            <el-form-item v-for="f in toolPlugin.fields || []" :key="f.key" :label="f.label + (f.required ? ' *' : '')">
              <template v-if="f.type === 'file'">
                <input type="file" :accept="f.accept || ''" @change="(e: Event) => onPickFile(f.key, e)" />
                <span v-if="toolFiles[f.key]" class="hint">{{ toolFiles[f.key]?.name }}</span>
              </template>
              <el-select v-else-if="f.type === 'select'" v-model="toolValues[f.key]" style="width: 100%">
                <el-option v-for="o in f.options || []" :key="o" :label="o" :value="o" />
              </el-select>
              <el-input v-else-if="f.type === 'textarea'" v-model="toolValues[f.key]" type="textarea" :autosize="{ minRows: 2, maxRows: 6 }" :placeholder="f.placeholder || ''" />
              <el-input-number v-else-if="f.type === 'number'" v-model="toolValues[f.key]" :min="f.min" :max="f.max" :step="f.step" controls-position="right" style="width: 100%" />
              <el-switch v-else-if="f.type === 'checkbox'" v-model="toolValues[f.key]" />
              <el-date-picker v-else-if="f.type === 'date'" v-model="toolValues[f.key]" type="date" value-format="YYYY-MM-DD" style="width: 100%" />
              <el-input v-else v-model="toolValues[f.key]" :type="f.type === 'password' ? 'password' : 'text'" :placeholder="f.placeholder || ''" />
            </el-form-item>
            <el-empty v-if="!(toolPlugin.fields || []).length" :description="$t('ai_site.form.fields_hint')" :image-size="60" />
          </el-form>
          <div class="pluginform-actions">
            <el-button size="small" type="primary" :loading="toolBusy" @click="submitTool">{{ toolSubmitText }}</el-button>
            <span v-if="toolMsg" class="msg">{{ toolMsg }}</span>
          </div>
          <div v-if="toolRunId" class="toolresult">
            <AiRunView :run-id="toolRunId" api-root="/api/ai-site" :show-back="false" />
          </div>
          <div v-else-if="toolResult" class="toolresult">
            <AiResultView :result="toolResult" :ui="toolPlugin.ui" :file-url="toolFileUrl" />
          </div>
        </template>
      </div>
    </el-dialog>

    <el-dialog
      v-model="recordOpen"
      :title="$t('ai_site.record.detail')"
      width="72%"
      top="6vh"
      append-to-body
      data-dialog="record"
    >
      <div v-if="activeRecord" class="recbody">
        <el-descriptions :column="2" size="small" border>
          <el-descriptions-item :label="$t('ai_site.record.user')">{{ activeRecord.userInfo?.username || activeRecord.user || '-' }}</el-descriptions-item>
          <el-descriptions-item :label="$t('ai_site.record.employee_id')">{{ activeRecord.userInfo?.employeeId || '-' }}</el-descriptions-item>
          <el-descriptions-item :label="$t('ai_site.record.plugin')">{{ activeRecord.pluginTitle || activeRecord.plugin }}</el-descriptions-item>
          <el-descriptions-item :label="$t('ai_site.record.time')">{{ fmtTime(activeRecord.startedAt) }}</el-descriptions-item>
          <el-descriptions-item :label="$t('ai_site.record.status')">
            <el-tag size="small" :type="activeRecord.status === 'error' ? 'danger' : 'success'">
              {{ activeRecord.status === 'error' ? $t('ai_site.record.error') : $t('ai_site.record.success') }}
            </el-tag>
          </el-descriptions-item>
        </el-descriptions>
        <div class="recrestitle">{{ $t('ai_site.record.result') }}</div>
        <div v-if="activeRecord.error" class="msg">{{ activeRecord.error }}</div>
        <AiResultView v-else :result="activeRecord.result" :ui="activeRecord.ui" :file-url="recordFileUrl(activeRecord)" />
      </div>
    </el-dialog>
  </div>
</template>

<style scoped>
.aibody-wrap { height: 100%; min-height: 0; overflow: auto; }
.ai-layout { display: flex; gap: 10px; align-items: flex-start; padding: 6px; box-sizing: border-box; }
.aimain { flex: 1; min-width: 0; padding: 0; }
.reclist { width: 260px; flex: none; position: sticky; top: 6px; max-height: calc(100vh - 120px); overflow: auto; border: 1px solid var(--bd); border-radius: 6px; background: var(--bg1); padding: 6px; box-sizing: border-box; }
.rechead { font-weight: 600; font-size: 13px; color: var(--tx1); padding: 2px 4px 6px; }
.recitem { display: flex; flex-direction: column; align-items: flex-start; gap: 3px; width: 100%; text-align: left; border: 1px solid transparent; border-radius: 6px; background: transparent; padding: 6px 8px; cursor: pointer; font: inherit; color: inherit; }
.recitem:hover { background: var(--bg2); border-color: var(--bd); }
.recname { font-size: 13px; color: var(--tx1); font-weight: 600; }
.recmeta { font-size: 11px; color: var(--tx4); word-break: break-all; }
.pluginform { padding: 4px 2px; }
.pluginform-actions { margin-top: 10px; display: flex; align-items: center; gap: 8px; }
.toolbody { min-height: 300px; }
.toolresult { margin-top: 10px; }
.recrestitle { margin: 12px 0 6px; font-weight: 600; color: var(--tx1); font-size: 13px; }
.aibody { display: flex; flex-direction: column; gap: 8px; padding: 6px 8px; box-sizing: border-box; }
@media (max-width: 900px) {
  .ai-layout { flex-direction: column; }
  .reclist { width: 100%; position: static; max-height: 220px; }
}
.aicard { min-width: 0; }
.aicard.users, .aicard.plugins { display: block; }
.aicard.users :deep(.el-card__body), .aicard.plugins :deep(.el-card__body) { overflow: visible; }
.aicard :deep(.el-card__header) { padding: 5px 10px; }
.aicard :deep(.el-card__body) { padding: 8px 10px; }
.head { display: flex; align-items: center; gap: 10px; }
.title { display: flex; align-items: center; gap: 8px; flex: 1; font-weight: 600; color: var(--tx1); }
.dot { width: 9px; height: 9px; border-radius: 50%; background: var(--tx4); flex: none; }
.dot.running { background: #22c55e; box-shadow: 0 0 0 3px rgba(34, 197, 94, .18); }
.dot.error { background: #ef4444; }
.aiform { display: flex; flex-direction: column; gap: 2px; }
.aiform :deep(.el-form-item) { margin-bottom: 8px; }
.dirrow { display: flex; gap: 8px; align-items: center; flex-wrap: wrap; width: 100%; }
.dirrow .el-input { flex: 0 1 320px; min-width: 180px; max-width: 320px; }
.grid3 { display: grid; grid-template-columns: repeat(auto-fit, minmax(180px, 1fr)); gap: 0 12px; }
.actions { display: flex; align-items: center; gap: 10px; margin: 0 0 10px; }
.msg { color: var(--err); font-size: 12px; }
.accessbar { display: flex; gap: 8px; align-items: center; flex-wrap: wrap; padding: 8px; border: 1px solid var(--bd); border-radius: 6px; background: var(--bg1); }
.accessbar .urllink { color: inherit; text-decoration: none; }
.accessbar .urllink:hover code { color: var(--ac2); border-color: var(--ac2); }
.accessbar code { font-family: ui-monospace, Consolas, monospace; font-size: 11px; color: var(--tx3); background: var(--bg2); border: 1px solid var(--bd); border-radius: 6px; padding: 4px 6px; overflow-wrap: anywhere; }
.accessbar .el-button + .el-button { margin-left: 0; }
.adduser { display: flex; gap: 8px; align-items: center; flex-wrap: wrap; }
.newuser { width: 180px; }
.expwrap { display: inline-flex; }
.hint { color: var(--tx4); font-size: 12px; line-height: 1.6; margin: 0 0 8px; }
.usertable { width: 100%; }
.expdate { width: 140px; }
.runform :deep(.el-form-item) { margin-bottom: 8px; }
@media (max-width: 1100px) {
  .aibody { grid-template-columns: 1fr; grid-template-rows: auto; }
}
:deep(.ai-tool-dialog .el-dialog__body) { max-height: 74vh; overflow: auto; }
</style>
