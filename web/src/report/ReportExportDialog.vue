<script setup lang="ts">
import { ref, computed, watch } from 'vue';
import { t } from '../i18n';
import { copyText } from '../clipboard';
import { reportFileUrl } from './staticSiteUrl';
import type { NginxRule, NginxSiteInfo } from '../tools/nginx/useNginx';

const props = defineProps<{
  open: boolean;
  title: string;
  fileName: string;
  build: () => string;
}>();
const emit = defineEmits<{ (e: 'close'): void }>();

const rules = ref<NginxRule[]>([]);
const siteInfo = ref<NginxSiteInfo | null>(null);
const siteId = ref('');
const loading = ref(false);
const busy = ref(false);
const error = ref('');
const resultUrl = ref('');
const resultName = ref('');
const copied = ref(false);

const staticSites = computed(() => rules.value.filter((r) => r.enabled && !!String(r.staticDir || '').trim()));
const current = computed(() => staticSites.value.find((r) => r.id === siteId.value) || null);

async function load() {
  loading.value = true;
  error.value = '';
  try {
    const res = await fetch('/api/nginx/rules');
    const j = await res.json().catch(() => ({}));
    rules.value = Array.isArray(j?.items) ? j.items : [];
    siteInfo.value = j?.site && typeof j.site === 'object' ? j.site : null;
    if (!current.value && staticSites.value.length) siteId.value = staticSites.value[0].id || '';
  } catch (e: any) {
    error.value = t('report.failed', { code: String(e?.message || e) });
  } finally {
    loading.value = false;
  }
}

watch(() => props.open, (v) => {
  if (!v) return;
  resultUrl.value = '';
  resultName.value = '';
  copied.value = false;
  error.value = '';
  void load();
});

async function confirm() {
  if (!current.value) { error.value = t('report.no_sites'); return; }
  busy.value = true;
  error.value = '';
  try {
    const content = props.build();
    if (!content.trim()) { error.value = t('report.no_data'); return; }
    const res = await fetch('/api/report/static', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ siteId: current.value.id, fileName: props.fileName, content }),
    });
    const j = await res.json().catch(() => ({}));
    if (!res.ok || !j?.ok) throw new Error(String(j?.error || `HTTP ${res.status}`));
    resultName.value = String(j.name || props.fileName);
    resultUrl.value = reportFileUrl(current.value, resultName.value, globalThis.location, siteInfo.value);
  } catch (e: any) {
    error.value = t('report.failed', { code: String(e?.message || e) });
  } finally {
    busy.value = false;
  }
}

async function copy() {
  if (!resultUrl.value) return;
  await copyText(resultUrl.value);
  copied.value = true;
  setTimeout(() => { copied.value = false; }, 1500);
}

function close() { emit('close'); }
</script>

<template>
  <div v-if="open" class="mask" @click.self="close">
    <div class="dlg">
      <div class="dlgttl">{{ title }}</div>
      <div class="hint">{{ $t('report.pick_site_hint') }}</div>

      <div v-if="loading" class="hint">{{ $t('report.loading') }}</div>
      <div v-else-if="!staticSites.length" class="err">{{ $t('report.no_sites') }}</div>
      <template v-else>
        <label class="fld">
          <span>{{ $t('report.site') }}</span>
          <select v-model="siteId" class="sel">
            <option v-for="r in staticSites" :key="r.id" :value="r.id">{{ r.name }} — {{ r.staticDir }}</option>
          </select>
        </label>
      </template>

      <div v-if="error" class="err">{{ error }}</div>

      <div v-if="resultUrl" class="result">
        <div class="ok">{{ $t('report.generated') }}</div>
        <div class="filerow">
          <span class="fl">{{ $t('report.file') }}: <code>{{ resultName }}</code></span>
        </div>
        <div class="linkrow">
          <input class="link" :value="resultUrl" readonly @focus="($event.target as HTMLInputElement).select()" />
          <button class="ghost" @click="copy">{{ copied ? $t('report.copied') : $t('report.copy_link') }}</button>
          <a class="ghost" :href="resultUrl" target="_blank" rel="noopener">{{ $t('report.open') }}</a>
        </div>
      </div>

      <div class="acts">
        <button class="ghost" @click="close">{{ $t('common.cancel') }}</button>
        <button class="ok" :disabled="busy || loading || !current" @click="confirm">
          {{ busy ? $t('report.generating') : $t('report.confirm') }}
        </button>
      </div>
    </div>
  </div>
</template>

<style scoped>
.mask { position: fixed; inset: 0; background: rgba(0, 0, 0, .45); display: flex; align-items: center; justify-content: center; z-index: 50; }
.dlg { width: min(560px, 92vw); background: var(--bg1); border: 1px solid var(--bd); border-radius: 8px; padding: 16px; box-shadow: 0 8px 30px rgba(0, 0, 0, .4); display: flex; flex-direction: column; gap: 10px; }
.dlgttl { color: var(--tx1); font-size: 14px; font-weight: 700; }
.hint { color: var(--tx3); font-size: 12px; line-height: 1.6; }
.err { color: var(--err); font-size: 12px; }
.fld { display: flex; flex-direction: column; gap: 4px; font-size: 11px; color: var(--tx3); }
.sel { background: var(--bg4); color: var(--tx); border: 1px solid var(--bd); border-radius: 4px; padding: 7px 9px; font-size: 13px; }
.result { display: flex; flex-direction: column; gap: 6px; border-top: 1px dashed var(--bd); padding-top: 10px; }
.ok { color: var(--ok, #16a34a); font-size: 12px; font-weight: 600; }
.fl { color: var(--tx3); font-size: 12px; }
.fl code { color: var(--tx2); font-family: ui-monospace, Consolas, monospace; }
.linkrow { display: flex; gap: 6px; align-items: center; }
.link { flex: 1; min-width: 0; background: var(--bg4); color: var(--tx); border: 1px solid var(--bd); border-radius: 4px; padding: 6px 8px; font-size: 12px; font-family: ui-monospace, Consolas, monospace; }
.ghost { flex: none; background: var(--bg4); color: var(--tx3); border: 1px solid var(--bd); border-radius: 4px; padding: 6px 12px; font-size: 12px; cursor: pointer; text-decoration: none; display: inline-flex; align-items: center; }
.ghost:hover { color: var(--tx1); border-color: var(--ac); }
.acts { display: flex; justify-content: flex-end; gap: 8px; margin-top: 4px; }
.acts .ok { background: var(--ac); color: var(--onac); border: none; border-radius: 4px; padding: 7px 20px; font-weight: 600; cursor: pointer; }
.acts .ok:disabled { opacity: .6; cursor: default; }
</style>
