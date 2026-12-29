<script setup lang="ts">
import { ref, computed, onMounted, watch } from 'vue';
import { t } from '../i18n';
import { useLlm } from '../useLlm';
import { LLM_PROVIDER_PRESETS, isVisionModel } from '@devflow/shared/llm-presets';
import type { OpencodeConfigFile, JsProxyEndpoint } from '../opencodeConfig';
import { providersFromConfig, presetOptions, buildProviders, type ConfiguredProvider } from '../llmPresets';

const emit = defineEmits<{ (e: 'saved'): void }>();
const api = useLlm();
const file = ref<OpencodeConfigFile | null>(null);
const providers = ref<ConfiguredProvider[]>([]);
const originalIds = ref<Set<string>>(new Set());
const removed = ref<string[]>([]);
const model = ref('');
const err = ref('');
const saved = ref(false);
const skipped = ref<string[]>([]);
const revealed = ref<Set<number>>(new Set());   // 已点开明的 ApiKey 行下标
const endpoints = ref<JsProxyEndpoint[]>([]);
const jsProxyModelsByType = ref<Record<string, string[]>>({});
const jsProxyName = ref('');
const jsProxyNames = ref<Record<string, string>>({});
const uploadingPlugin = ref(false);
const pluginUploadMsg = ref('');
const pluginUploadErr = ref('');

const presets = LLM_PROVIDER_PRESETS;
const jsProxyModels = computed(() => {
  const out: string[] = [];
  for (const list of Object.values(jsProxyModelsByType.value)) {
    for (const m of Array.isArray(list) ? list : []) if (m && !out.includes(m)) out.push(m);
  }
  if (out.length) return out;
  for (const e of endpoints.value) {
    for (const m of e.models || []) if (m && !out.includes(m)) out.push(m);
  }
  return out;
});
function endpointModels(e: JsProxyEndpoint): string[] {
  const own = jsProxyModelsByType.value[e.type];
  return Array.isArray(own) ? own : (e.models || []);
}
function jsProxyDisplayName(s: ConfiguredProvider): string {
  return jsProxyNames.value[s.id] || jsProxyName.value || s.name || s.id || t('llm.setup.js_proxy');
}
const options = computed(() => {
  const out: string[] = [];
  for (const s of activeProviders()) {
    const id = s.id.trim();
    if (!id) continue;
    const models = s.jsProxy ? [...new Set([...modelListOf(s), ...jsProxyModels.value])] : modelListOf(s);
    for (const m of models) out.push(`${id}/${m}`);
  }
  return out;
});
const defaultOptions = computed(() => options.value);
const duplicateProviderIds = computed(() => {
  const seen = new Map<string, number>();
  for (const s of providers.value) {
    const id = s.id.trim();
    if (!id) continue;
    seen.set(id, (seen.get(id) || 0) + 1);
  }
  return [...seen.entries()].filter(([, n]) => n > 1).map(([id]) => id);
});
const invalid = computed(() => !!file.value && file.value.exists && file.value.config === null);
const addable = computed(() => presetOptions(providers.value, presets));
const hasJsProxy = computed(() => providers.value.some((p) => p.jsProxy === true));
function isProviderDisabled(s: ConfiguredProvider): boolean {
  return hasJsProxy.value && !s.jsProxy;
}
function modelListOf(s: ConfiguredProvider): string[] {
  return [...new Set([...s.models.map((x) => x.trim()).filter(Boolean), ...extraModelIds(s)])];
}
function activeProviders(): ConfiguredProvider[] {
  return hasJsProxy.value ? providers.value.filter((p) => p.jsProxy) : providers.value;
}
const duplicateModels = computed(() => {
  const owners = new Map<string, number>();
  for (const p of activeProviders()) for (const m of modelListOf(p)) owners.set(m, (owners.get(m) || 0) + 1);
  return [...owners.entries()].filter(([, n]) => n > 1).map(([m]) => m);
});
function modelUsedElsewhere(mid: string, index: number): boolean {
  const self = providers.value[index];
  return activeProviders().some((p) => p !== self && modelListOf(p).includes(mid));
}
const isPreset = (id: string) => !!presets.find((p) => p.id === id);
const presetModels = (id: string) => presets.find((p) => p.id === id)?.models || [];

function applyFile(f: OpencodeConfigFile) {
  file.value = f;
  providers.value = providersFromConfig(f.config, presets);
  endpoints.value = Array.isArray(f.jsProxyEndpoints) ? f.jsProxyEndpoints : [];
  jsProxyModelsByType.value = f.jsProxyModels && typeof f.jsProxyModels === 'object' ? f.jsProxyModels : {};
  jsProxyName.value = typeof f.jsProxyName === 'string' ? f.jsProxyName : '';
  jsProxyNames.value = f.jsProxyNames && typeof f.jsProxyNames === 'object' ? f.jsProxyNames : {};
  originalIds.value = new Set(providers.value.map((p) => p.id));
  removed.value = [];
  model.value = f.config && typeof f.config.model === 'string' ? f.config.model : '';
}
async function load() {
  err.value = '';
  saved.value = false;
  skipped.value = [];
  try { applyFile(await api.opencodeConfig()); } catch (e: any) { err.value = e?.message || String(e); }
}
onMounted(load);

async function refreshJsProxyInfo() {
  try {
    const f = await api.opencodeConfig();
    endpoints.value = Array.isArray(f.jsProxyEndpoints) ? f.jsProxyEndpoints : [];
    jsProxyModelsByType.value = f.jsProxyModels && typeof f.jsProxyModels === 'object' ? f.jsProxyModels : {};
    jsProxyName.value = typeof f.jsProxyName === 'string' ? f.jsProxyName : '';
    jsProxyNames.value = f.jsProxyNames && typeof f.jsProxyNames === 'object' ? f.jsProxyNames : {};
  } catch (e: any) {
    err.value = e?.message || String(e);
  }
}
async function onAdd(e: Event) {
  const el = e.target as HTMLSelectElement;
  const v = el.value;
  el.value = '';
  if (!v) return;
  if (v === '__jsproxy__' && hasJsProxy.value) return;
  const preset = presets.find((p) => p.id === v);
  if (preset) {
    providers.value.unshift({ id: preset.id, name: preset.name, baseURL: preset.baseURL, custom: false, hasKey: false, apiKey: '', keyOriginal: '', models: [], extraModels: '', modelVision: {} });
  } else if (v === '__jsproxy__') {
    await refreshJsProxyInfo();
    providers.value.unshift({ id: '', name: jsProxyName.value || '', baseURL: '', custom: true, jsProxy: true, hasKey: false, apiKey: '', keyOriginal: '', models: [], extraModels: '', modelVision: {} });
  } else {
    providers.value.unshift({ id: '', name: '', baseURL: '', custom: true, hasKey: false, apiKey: '', keyOriginal: '', models: [], extraModels: '', modelVision: {} });
  }
}
function removeProvider(i: number) {
  const p = providers.value[i];
  if (originalIds.value.has(p.id)) removed.value.push(p.id);
  providers.value.splice(i, 1);
  if (p.id && model.value.startsWith(`${p.id}/`)) model.value = '';
}
async function onUploadPlugin(e: Event) {
  const input = e.target as HTMLInputElement;
  const f = input.files?.[0];
  input.value = '';
  if (!f) return;
  pluginUploadMsg.value = '';
  pluginUploadErr.value = '';
  uploadingPlugin.value = true;
  try {
    await api.uploadPlugin(f);
    await load();
    pluginUploadMsg.value = t('llm.setup.js_proxy_upload_ok');
    emit('saved');
  } catch (err: any) {
    pluginUploadErr.value = t('llm.setup.js_proxy_upload_err', { msg: err?.message || String(err) });
  } finally {
    uploadingPlugin.value = false;
  }
}
function toggleReveal(i: number) {
  const next = new Set(revealed.value);
  if (next.has(i)) next.delete(i); else next.add(i);
  revealed.value = next;
}
function toggle(s: ConfiguredProvider, mid: string) {
  const i = s.models.indexOf(mid);
  if (i >= 0) s.models.splice(i, 1); else s.models.push(mid);
}
function extraModelIds(s: ConfiguredProvider): string[] {
  return [...new Set(s.extraModels.split(',').map((x) => x.trim()).filter(Boolean))];
}
function visionOf(s: ConfiguredProvider, mid: string): boolean {
  const v = s.modelVision?.[mid];
  return typeof v === 'boolean' ? v : isVisionModel(s.id, mid);
}
function setVision(s: ConfiguredProvider, mid: string, e: Event) {
  if (!s.modelVision) s.modelVision = {};
  s.modelVision[mid] = (e.target as HTMLInputElement).checked;
}
watch(options, (list) => {
  if (model.value && !list.includes(model.value)) model.value = '';
});
async function save() {
  err.value = '';
  if (duplicateProviderIds.value.length) {
    err.value = t('llm.setup.dup_providers', { ids: duplicateProviderIds.value.join(', ') });
    return;
  }
  if (duplicateModels.value.length) {
    err.value = t('llm.setup.dup_models', { models: duplicateModels.value.join(', ') });
    return;
  }
  try {
    const prepared = providers.value.map((p) => (
      p.jsProxy
        ? { ...p, name: jsProxyDisplayName(p), models: [], extraModels: jsProxyModels.value.join(', '), modelVision: {} }
        : p
    ));
    const r = await api.saveOpencodeConfig({ providers: buildProviders(prepared), remove: removed.value, model: model.value.trim() });
    skipped.value = r.skipped || [];
    await load();
    saved.value = true;
    emit('saved');
  } catch (e: any) { err.value = e?.message || String(e); }
}
</script>

<template>
  <section class="card">
    <div class="ch">{{ $t('llm.setup.title') }}
      <span class="row">
        <button class="ghost" @click="load">{{ $t('llm.setup.reload') }}</button>
        <button :disabled="invalid || duplicateModels.length > 0 || duplicateProviderIds.length > 0" @click="save">{{ saved ? $t('llm.setup.saved') : $t('llm.setup.save') }}</button>
      </span>
    </div>
    <div class="muted">{{ $t('llm.setup.flow_hint') }}</div>
    <details class="fileinfo">
      <summary>{{ $t('llm.setup.file_toggle') }}</summary>
      <div class="muted">{{ $t('llm.setup.file', { path: file?.path || '' }) }}</div>
    </details>
    <div v-if="file && !file.exists" class="muted">{{ $t('llm.setup.missing') }}</div>
    <div v-if="invalid" class="warn">{{ $t('llm.setup.invalid') }}</div>
    <div v-if="file?.format === 'jsonc'" class="muted">{{ $t('llm.setup.jsonc_hint') }}</div>
    <div v-if="err" class="err">{{ err }}</div>
    <div v-for="id in skipped" :key="id" class="warn">{{ $t('llm.setup.need_key', { id }) }}</div>
    <div v-if="duplicateProviderIds.length" class="warn">{{ $t('llm.setup.dup_providers', { ids: duplicateProviderIds.join(', ') }) }}</div>
    <div v-if="duplicateModels.length" class="warn">{{ $t('llm.setup.dup_models', { models: duplicateModels.join(', ') }) }}</div>
    <div v-if="hasJsProxy" class="muted">{{ $t('llm.setup.js_proxy_only') }}</div>

    <div class="section">
      <div class="step-title">{{ $t('llm.setup.step_provider') }}</div>
      <div class="row">
        <span class="muted">{{ $t('llm.setup.choose_provider') }}</span>
        <select data-test="add" @change="onAdd">
          <option value="">—</option>
          <option v-for="p in addable" :key="p.id" :value="p.id" :disabled="p.added || hasJsProxy">{{ p.name }}{{ p.added ? $t('llm.setup.added') : '' }}</option>
          <option value="__jsproxy__" :disabled="hasJsProxy">{{ $t('llm.setup.js_proxy') }}</option>
          <option value="__custom__" :disabled="hasJsProxy">{{ $t('llm.setup.custom') }}</option>
        </select>
      </div>
      <div v-if="!providers.length" class="muted">{{ $t('llm.setup.none') }}</div>
    </div>

    <div v-for="(s, i) in providers" :key="i" class="prov" :class="{ disabled: isProviderDisabled(s) }">
      <div class="phead">
        <span class="step-tag">{{ s.jsProxy ? $t('llm.setup.js_proxy') : $t('llm.setup.provider') }}</span>
        <input v-if="s.custom && !s.jsProxy" v-model="s.name" :disabled="isProviderDisabled(s)" :placeholder="$t('llm.setup.name')" />
        <b v-else>{{ s.jsProxy ? jsProxyDisplayName(s) : s.name }}</b>
        <span class="muted">{{ s.jsProxy ? s.id : s.id + ' · ' + s.baseURL }}</span>
        <button class="ghost rm" :disabled="isProviderDisabled(s)" @click="removeProvider(i)">{{ $t('llm.setup.remove') }}</button>
      </div>
      <div v-if="s.custom" class="field">
        <span class="flabel">{{ $t('llm.setup.provider_id') }}</span>
        <input v-model="s.id" :disabled="isProviderDisabled(s)" :placeholder="$t('llm.setup.provider_id')" />
        <template v-if="!s.jsProxy">
          <span class="flabel">{{ $t('llm.setup.baseurl') }}</span>
          <input v-model="s.baseURL" :disabled="isProviderDisabled(s)" :placeholder="$t('llm.setup.baseurl')" />
        </template>
      </div>
      <template v-if="s.jsProxy">
        <div class="muted">{{ $t('llm.setup.js_proxy_hint') }}</div>
        <div class="row">
          <label class="muted">{{ $t('llm.setup.js_proxy_upload') }}</label>
          <input type="file" accept=".zip,application/zip" data-test="js-proxy-upload" :disabled="uploadingPlugin" @change="onUploadPlugin" />
        </div>
        <div class="muted">{{ $t('llm.setup.js_proxy_upload_hint') }}</div>
        <div v-if="uploadingPlugin" class="muted">{{ $t('llm.setup.js_proxy_uploading') }}</div>
        <div v-if="pluginUploadMsg" class="muted">{{ pluginUploadMsg }}</div>
        <div v-if="pluginUploadErr" class="err">{{ pluginUploadErr }}</div>
        <div class="step-title sub">{{ $t('llm.setup.js_proxy_endpoints') }}</div>
        <el-table v-if="endpoints.length" :data="endpoints" size="small" class="endpointtable">
          <el-table-column prop="type" :label="$t('llm.setup.ep_type')" width="100" />
          <el-table-column prop="method" :label="$t('llm.setup.ep_method')" width="80" />
          <el-table-column prop="path" :label="$t('llm.setup.ep_path')" min-width="180" />
          <el-table-column :label="$t('llm.setup.ep_models')" min-width="220">
            <template #default="{ row }">{{ endpointModels(row).join(', ') || '-' }}</template>
          </el-table-column>
        </el-table>
        <div v-else class="muted">{{ $t('llm.setup.js_proxy_empty') }}</div>
      </template>
      <template v-else>
        <div class="field">
          <span class="flabel">{{ $t('llm.setup.key') }}</span>
          <div class="row">
            <input v-model="s.apiKey" :disabled="isProviderDisabled(s)" :type="revealed.has(i) ? 'text' : 'password'" :placeholder="s.hasKey ? $t('llm.setup.key_set') : $t('llm.setup.key')" />
            <button class="ghost" :disabled="isProviderDisabled(s)" @click="toggleReveal(i)">{{ revealed.has(i) ? $t('llm.setup.hide') : $t('llm.setup.reveal') }}</button>
          </div>
        </div>

        <div class="step-title sub">{{ $t('llm.setup.step_models') }}</div>
        <div v-if="isPreset(s.id)" class="models">
          <div v-for="m in presetModels(s.id)" :key="m.id" class="modelrow">
            <label class="mchk">
              <input type="checkbox" :checked="s.models.includes(m.id)" :disabled="isProviderDisabled(s) || (!s.models.includes(m.id) && modelUsedElsewhere(m.id, i))" @change="toggle(s, m.id)" />
              <span class="mname">{{ m.id }}</span>
            </label>
            <label class="vchk">
              <input type="checkbox" :checked="visionOf(s, m.id)" :disabled="isProviderDisabled(s)" @change="setVision(s, m.id, $event)" />
              {{ $t('llm.setup.vision_support') }}
            </label>
          </div>
        </div>
        <div class="field">
          <span class="flabel">{{ isPreset(s.id) ? $t('llm.setup.manual') : $t('llm.setup.custom_models') }}</span>
          <input v-model="s.extraModels" :disabled="isProviderDisabled(s)" :placeholder="isPreset(s.id) ? $t('llm.setup.manual') : $t('llm.setup.custom_models')" />
          <div v-if="extraModelIds(s).length" class="extralist">
            <div v-for="mid in extraModelIds(s)" :key="mid" class="modelrow">
              <span class="mname">{{ mid }}</span>
              <label class="vchk">
                <input type="checkbox" :checked="visionOf(s, mid)" :disabled="isProviderDisabled(s)" @change="setVision(s, mid, $event)" />
                {{ $t('llm.setup.vision_support') }}
              </label>
            </div>
          </div>
        </div>
      </template>
    </div>

    <div class="section">
      <div class="step-title">{{ $t('llm.setup.step_default_model') }}</div>
      <div class="row">
        <span class="muted">{{ $t('llm.setup.default_model') }}</span>
        <select v-model="model">
          <option value="">{{ $t('llm.setup.model_none') }}</option>
          <option v-for="m in defaultOptions" :key="m" :value="m">{{ m }}</option>
        </select>
      </div>
    </div>
  </section>
</template>

<style scoped>
.card { border: 1px solid var(--bd); border-radius: 8px; padding: 10px; background: var(--bg2); display: flex; flex-direction: column; gap: 8px; }
.ch { display: flex; align-items: center; justify-content: space-between; font-weight: 700; color: var(--tx1); }
.row { display: flex; gap: 6px; align-items: center; flex-wrap: wrap; }
.row input, .row select { background: var(--bg1); color: var(--tx1); border: 1px solid var(--bd); border-radius: 4px; padding: 5px 8px; font-size: 12px; }
button { background: var(--ac); color: var(--onac); border: 1px solid var(--ac); border-radius: 4px; padding: 5px 12px; cursor: pointer; font-family: inherit; }
button.ghost { background: var(--bg5); color: var(--tx2); border-color: var(--bd); }
button:disabled { opacity: .5; cursor: default; }
.muted { color: var(--tx4); font-size: 12px; }
.warn { color: var(--warn); font-size: 12px; }
.err { color: var(--err); font-size: 12px; }
.fileinfo summary { cursor: pointer; color: var(--tx3); font-size: 12px; }
.fileinfo .muted { margin-top: 4px; word-break: break-all; }
.section { display: flex; flex-direction: column; gap: 6px; }
.step-title { font-weight: 600; font-size: 13px; color: var(--tx1); }
.step-title.sub { margin-top: 2px; }
.step-tag { font-size: 11px; color: var(--ac2); border: 1px solid var(--ac2); border-radius: 10px; padding: 1px 7px; flex: none; }
.prov { border: 1px solid var(--bd); border-radius: 6px; padding: 8px; display: flex; flex-direction: column; gap: 8px; }
.prov.disabled { opacity: .5; }
.phead { display: flex; gap: 8px; align-items: center; }
.phead input { background: var(--bg1); color: var(--tx1); border: 1px solid var(--bd); border-radius: 4px; padding: 4px 6px; font-size: 12px; }
.phead .muted { flex: 1; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.phead .rm { margin-left: auto; }
.field { display: flex; flex-direction: column; gap: 4px; }
.field > input { background: var(--bg1); color: var(--tx1); border: 1px solid var(--bd); border-radius: 4px; padding: 5px 8px; font-size: 12px; }
.flabel { color: var(--tx3); font-size: 12px; }
.models, .extralist { display: flex; flex-direction: column; gap: 6px; }
.modelrow { display: flex; flex-wrap: wrap; gap: 12px; align-items: center; font-size: 12px; }
.mchk, .vchk { display: flex; gap: 4px; align-items: center; cursor: pointer; }
.mchk { color: var(--tx2); }
.vchk { color: var(--tx3); }
.mname { color: var(--tx2); }
.endpointtable { border: 1px solid var(--bd); border-radius: 6px; overflow: hidden; }
</style>
