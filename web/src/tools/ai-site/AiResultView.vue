<script setup lang="ts">
import { computed } from 'vue';
import { t } from '../../i18n';

interface ResultColumn { key: string; label?: string; width?: number }
interface ResultUi {
  type?: string;
  rows?: string;
  columns?: ResultColumn[];
  summary?: { key: string; label?: string }[];
}
const props = defineProps<{
  result?: any;
  ui?: { result?: ResultUi } | null;
  fileUrl?: string;
}>();

function getByPath(obj: any, pathStr: string): any {
  if (!obj || !pathStr) return undefined;
  let cur = obj;
  for (const part of String(pathStr).split('.')) {
    if (cur == null) return undefined;
    cur = cur[part];
  }
  return cur;
}
function detectRows(json: any): any[] | null {
  if (Array.isArray(json)) return json;
  if (json && typeof json === 'object') {
    for (const k of ['items', 'list', 'rows', 'data', 'records', 'results']) {
      if (Array.isArray(json[k])) return json[k];
    }
    for (const k of Object.keys(json)) if (Array.isArray(json[k])) return json[k];
  }
  return null;
}

const out = computed<any>(() => props.result || null);
const jsonValue = computed<any>(() => (out.value && out.value.kind === 'json' ? out.value.json : out.value));
const explicitType = computed(() => {
  const ty = props.ui?.result?.type;
  return ty && ty !== 'auto' ? ty : '';
});
const displayType = computed(() => {
  if (!out.value) return 'empty';
  if (explicitType.value) return explicitType.value;
  if (out.value.kind === 'csv') return 'csv';
  if (out.value.kind === 'markdown') return 'markdown';
  if (out.value.kind === 'file') return 'file';
  const rows = detectRows(jsonValue.value);
  return rows ? 'table' : 'json';
});
const rows = computed<any[]>(() => {
  const r = props.ui?.result?.rows ? getByPath(jsonValue.value, props.ui.result.rows) : detectRows(jsonValue.value);
  return Array.isArray(r) ? r : [];
});
const columns = computed<ResultColumn[]>(() => {
  const configured = props.ui?.result?.columns;
  if (configured && configured.length) return configured;
  const first = rows.value[0];
  if (first && typeof first === 'object' && !Array.isArray(first)) {
    return Object.keys(first).map((key) => ({ key, label: key }));
  }
  return [];
});
const summaryItems = computed(() => {
  const configured = props.ui?.result?.summary || [];
  return configured.map((s) => ({ label: s.label || s.key, value: getByPath(jsonValue.value, s.key) }));
});
const jsonText = computed(() => {
  try { return JSON.stringify(jsonValue.value ?? null, null, 2); } catch { return String(jsonValue.value); }
});
function cell(row: any, key: string): any {
  const v = row && typeof row === 'object' ? getByPath(row, key) : '';
  if (v && typeof v === 'object') {
    try { return JSON.stringify(v); } catch { return String(v); }
  }
  return v == null ? '' : v;
}
</script>

<template>
  <div class="ai-result" data-section="plugin-result">
    <div v-if="displayType === 'empty'" class="muted">{{ $t('ai_site.result.empty') }}</div>
    <template v-else-if="displayType === 'table'">
      <div v-if="summaryItems.length" class="summary">
        <span v-for="s in summaryItems" :key="s.label">{{ s.label }}: <b>{{ s.value }}</b></span>
      </div>
      <el-table :data="rows" size="small" border max-height="360">
        <el-table-column
          v-for="c in columns"
          :key="c.key"
          :label="c.label || c.key"
          :min-width="c.width || 120"
          show-overflow-tooltip
        >
          <template #default="{ row }">{{ cell(row, c.key) }}</template>
        </el-table-column>
      </el-table>
    </template>
    <pre v-else-if="displayType === 'csv'" class="result-pre">{{ out?.csv || '' }}</pre>
    <pre v-else-if="displayType === 'markdown'" class="result-pre">{{ out?.markdown || '' }}</pre>
    <template v-else-if="displayType === 'file'">
      <a v-if="fileUrl" :href="fileUrl" target="_blank" rel="noopener">{{ out?.file || $t('ai_site.jsrun.download') }}</a>
      <span v-else>{{ out?.file }}</span>
    </template>
    <pre v-else class="result-pre">{{ jsonText }}</pre>
  </div>
</template>

<style scoped>
.ai-result { margin-top: 8px; }
.muted { color: var(--tx4); font-size: 12px; }
.summary { display: flex; flex-wrap: wrap; gap: 14px; margin-bottom: 6px; color: var(--tx3); font-size: 12px; }
.summary b { color: var(--tx1); }
.result-pre { margin: 0; padding: 10px; background: var(--bg2); border: 1px solid var(--bd); border-radius: 6px; white-space: pre-wrap; word-break: break-word; max-height: 360px; overflow: auto; font: 12px/1.5 ui-monospace, Consolas, monospace; color: var(--tx1); }
</style>
