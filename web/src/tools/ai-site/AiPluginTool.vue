<script setup lang="ts">
import { computed, ref, watch } from 'vue';
import { ElMessage } from 'element-plus';
import { t } from '../../i18n';
import AiRunView from '../../ai-run/AiRunView.vue';
import AiResultView from './AiResultView.vue';
import { useAiSite, type AiSiteApi, type AiSitePlugin } from './useAiSite';

const props = withDefaults(defineProps<{
  plugin: AiSitePlugin;
  api?: AiSiteApi;
  apiEndpoint?: string;
  showDescription?: boolean;
}>(), { showDescription: true });

const emit = defineEmits<{
  (e: 'done', payload: { runId?: string; result?: any; recordId?: string }): void;
}>();

const ownApi = props.api ? null : useAiSite();
const api = props.api || (ownApi as AiSiteApi);

const values = ref<Record<string, any>>({});
const files = ref<Record<string, File | null>>({});
const busy = ref(false);
const msg = ref('');
const result = ref<any>(null);
const fileUrl = ref('');
const runId = ref('');

function reset() {
  const v: Record<string, any> = {};
  for (const f of props.plugin.fields || []) {
    if (f.type === 'file') { v[f.key] = ''; continue; }
    if (f.type === 'checkbox') v[f.key] = f.default === 'true';
    else if (f.type === 'number') v[f.key] = f.default !== undefined && f.default !== '' ? Number(f.default) : undefined;
    else v[f.key] = f.default ?? '';
  }
  values.value = v;
  files.value = {};
  busy.value = false;
  msg.value = '';
  result.value = null;
  fileUrl.value = '';
  runId.value = '';
}
watch(() => props.plugin, reset, { immediate: true });

function onPickFile(key: string, e: Event) {
  const input = e.target as HTMLInputElement;
  const file = input.files?.[0] || null;
  files.value = { ...files.value, [key]: file };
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

const submitText = computed(() => props.plugin.ui?.submitText || t('ai_site.form.run'));

async function submit() {
  const p = props.plugin;
  if (!p) return;
  const missing = (p.fields || []).filter((f) => f.required
    && (f.type === 'file' ? !files.value[f.key] : !String(values.value[f.key] ?? '').trim()));
  if (missing.length) {
    ElMessage.warning(t('ai_site.required', { name: missing.map((f) => f.label).join(', ') }));
    return;
  }
  busy.value = true;
  msg.value = '';
  result.value = null;
  fileUrl.value = '';
  runId.value = '';
  try {
    const vals: Record<string, string> = {};
    const fls: Record<string, { name: string; data: string }> = {};
    for (const f of p.fields || []) {
      if (f.type === 'file') {
        const file = files.value[f.key];
        if (file) fls[f.key] = { name: file.name, data: await readFileBase64(file) };
        continue;
      }
      if (f.type === 'checkbox') { if (values.value[f.key]) vals[f.key] = '1'; }
      else vals[f.key] = String(values.value[f.key] ?? '');
    }
    const j = await api.runPlugin(p.name, vals, fls);
    if (j.runId) {
      runId.value = j.runId;
      emit('done', { runId: j.runId, recordId: j.recordId });
    } else {
      result.value = j.result ?? null;
      fileUrl.value = j.fileUrl || '';
      await api.loadRecords();
      emit('done', { result: result.value, recordId: j.recordId });
    }
  } catch (e) {
    msg.value = String((e as Error)?.message || e);
  } finally {
    busy.value = false;
  }
}
</script>

<template>
  <div v-if="plugin" class="toolbody">
    <p v-if="showDescription && plugin.description" class="hint">{{ plugin.description }}</p>
    <template v-if="plugin.type === 'js'">
      <p><b>{{ $t('ai_site.api.method') }}:</b> POST</p>
      <p><b>{{ $t('ai_site.api.endpoint') }}:</b> <code>{{ apiEndpoint || '' }}</code></p>
      <p class="hint">{{ $t('ai_site.api.auth_hint') }}</p>
      <p class="hint">{{ $t('ai_site.api.body_hint') }}</p>
    </template>
    <template v-else>
      <el-form label-position="top" class="runform">
        <el-form-item v-for="f in plugin.fields || []" :key="f.key" :label="f.label + (f.required ? ' *' : '')">
          <template v-if="f.type === 'file'">
            <input type="file" :accept="f.accept || ''" @change="(e: Event) => onPickFile(f.key, e)" />
            <span v-if="files[f.key]" class="hint">{{ files[f.key]?.name }}</span>
          </template>
          <el-select v-else-if="f.type === 'select'" v-model="values[f.key]" style="width: 100%">
            <el-option v-for="o in f.options || []" :key="o" :label="o" :value="o" />
          </el-select>
          <el-input v-else-if="f.type === 'textarea'" v-model="values[f.key]" type="textarea" :autosize="{ minRows: 2, maxRows: 6 }" :placeholder="f.placeholder || ''" />
          <el-input-number v-else-if="f.type === 'number'" v-model="values[f.key]" :min="f.min" :max="f.max" :step="f.step" controls-position="right" style="width: 100%" />
          <el-switch v-else-if="f.type === 'checkbox'" v-model="values[f.key]" />
          <el-date-picker v-else-if="f.type === 'date'" v-model="values[f.key]" type="date" value-format="YYYY-MM-DD" style="width: 100%" />
          <el-input v-else v-model="values[f.key]" :type="f.type === 'password' ? 'password' : 'text'" :placeholder="f.placeholder || ''" />
        </el-form-item>
        <el-empty v-if="!(plugin.fields || []).length" :description="$t('ai_site.form.fields_hint')" :image-size="60" />
      </el-form>
      <div class="pluginform-actions">
        <el-button size="small" type="primary" :loading="busy" @click="submit">{{ submitText }}</el-button>
        <span v-if="msg" class="msg">{{ msg }}</span>
      </div>
      <div v-if="runId" class="toolresult">
        <AiRunView :run-id="runId" api-root="/api/ai-site" :show-back="false" />
      </div>
      <div v-else-if="result" class="toolresult">
        <AiResultView :result="result" :ui="plugin.ui" :file-url="fileUrl" />
      </div>
    </template>
  </div>
</template>

<style scoped>
.toolbody { min-height: 120px; }
.runform :deep(.el-form-item) { margin-bottom: 8px; }
.pluginform-actions { margin-top: 10px; display: flex; align-items: center; gap: 8px; }
.hint { color: var(--tx4); font-size: 12px; line-height: 1.6; margin: 0 0 8px; }
.msg { color: var(--err); font-size: 12px; }
.toolresult { margin-top: 10px; }
</style>
