<script setup lang="ts">
import { computed, onMounted, reactive, ref } from 'vue';
import { t } from '../../i18n';
import { useProjects } from '../../useProjects';
import { useDiskClean } from './useDiskClean';
import { formatBytes } from './selection';
import type { DiskSettings } from './types';
import { requestAgentRun } from '../../uiIntents';
import { copyText } from '../../clipboard';

const dc = useDiskClean();
const projects = useProjects();
const overview = ref<any>(null);
const showSettings = ref(false);
const copied = ref(false);
const draft = reactive<{ exclusionDirs: string[]; patternsText: string; customDirs: string[] }>({
  exclusionDirs: [], patternsText: '', customDirs: [],
});

const errorText = computed(() => {
  const e = dc.error.value;
  if (!e) return '';
  if (e === 'unsupported_platform') return t('diskclean.unsupported');
  return e;
});

const agentPrompt = computed(() => t('diskclean.agent_prompt', {
  home: String(overview.value?.home || '%USERPROFILE%'),
  drive: String(overview.value?.drive || 'C:'),
  custom: (dc.settings.value.customDirs || []).join('、') || t('diskclean.agent_none'),
  exclusions: (dc.settings.value.exclusions?.dirs || []).join('、') || t('diskclean.agent_none'),
}));

onMounted(async () => {
  overview.value = await dc.loadBasics();
  if (!overview.value) dc.error.value = 'unsupported_platform';
  syncDraft(dc.settings.value);
});

function syncDraft(s: DiskSettings) {
  draft.exclusionDirs = [...(s.exclusions.dirs || [])];
  draft.patternsText = (s.exclusions.patterns || []).join('\n');
  draft.customDirs = [...(s.customDirs || [])];
}

async function pick(into: string[]) {
  try {
    const r = await projects.pickFolder();
    if (r?.path) into.push(r.path);
  } catch { /* ignore */ }
}

async function openSettings() {
  syncDraft(dc.settings.value);
  showSettings.value = true;
}

async function saveSettings() {
  try {
    const saved = await dc.saveSettings({
      exclusions: { dirs: draft.exclusionDirs, patterns: draft.patternsText.split('\n').map((s) => s.trim()).filter(Boolean) },
      customDirs: draft.customDirs,
    });
    syncDraft(saved);
    showSettings.value = false;
    dc.error.value = '';
  } catch (e: any) {
    dc.error.value = t('diskclean.settings_bad_dir', { error: String(e?.message || e) });
  }
}

function startAgentAnalysis() {
  const dir = String(overview.value?.home || '').trim();
  if (!dir) { dc.error.value = t('diskclean.agent_need_home'); return; }
  dc.error.value = '';
  requestAgentRun(dir, agentPrompt.value, { workflow: true });
}

async function copyAgentPrompt() {
  await copyText(agentPrompt.value);
  copied.value = true;
  setTimeout(() => { copied.value = false; }, 1500);
}
</script>

<template>
  <div class="dc">
    <div class="head">
      <div>
        <div class="ttl">{{ $t('diskclean.title') }}</div>
        <div class="desc">{{ $t('diskclean.desc') }}</div>
      </div>
      <div class="ov" v-if="overview">
        {{ $t('diskclean.overview', { drive: overview.drive, free: formatBytes(overview.free), total: formatBytes(overview.total) }) }}
      </div>
    </div>

    <div class="bar">
      <button class="btn primary" @click="startAgentAnalysis">{{ $t('diskclean.agent_analyze') }}</button>
      <button class="btn" @click="copyAgentPrompt">{{ copied ? $t('diskclean.agent_copied') : $t('diskclean.agent_copy') }}</button>
      <button class="btn" @click="openSettings">{{ $t('diskclean.settings') }}</button>
    </div>

    <div class="hint">{{ $t('diskclean.agent_analyze_hint') }}</div>
    <div v-if="errorText" class="err">{{ errorText }}</div>

    <div class="prompt-block">
      <div class="label">{{ $t('diskclean.agent_prompt_title') }}</div>
      <pre class="prompt-pre">{{ agentPrompt }}</pre>
    </div>

    <div class="hist" v-if="dc.history.value.length">
      <div class="label">{{ $t('diskclean.history') }}</div>
      <div v-for="(h, i) in dc.history.value.slice(-20).reverse()" :key="i" class="histline">
        {{ h.ts }} · {{ formatBytes(h.bytes || 0) }} · {{ h.removed || 0 }}
      </div>
    </div>

    <div v-if="showSettings" class="mask" @click.self="showSettings = false">
      <div class="dlg">
        <div class="dlg-title">{{ $t('diskclean.settings') }}</div>
        <div class="sect">
          <div class="label">{{ $t('diskclean.settings_exclusions') }}</div>
          <div v-for="(d, i) in draft.exclusionDirs" :key="'e' + i" class="rowline">
            <input v-model="draft.exclusionDirs[i]" />
            <button class="btn" @click="draft.exclusionDirs.splice(i, 1)">×</button>
          </div>
          <button class="btn" @click="pick(draft.exclusionDirs)">＋ {{ $t('diskclean.settings_add_dir') }}</button>
        </div>
        <div class="sect">
          <div class="label">{{ $t('diskclean.settings_patterns') }}</div>
          <textarea v-model="draft.patternsText" rows="4" />
        </div>
        <div class="sect">
          <div class="label">{{ $t('diskclean.settings_custom') }}</div>
          <div v-for="(d, i) in draft.customDirs" :key="'c' + i" class="rowline">
            <input v-model="draft.customDirs[i]" />
            <button class="btn" @click="draft.customDirs.splice(i, 1)">×</button>
          </div>
          <button class="btn" @click="pick(draft.customDirs)">＋ {{ $t('diskclean.settings_add_dir') }}</button>
        </div>
        <div class="dlg-actions">
          <button class="btn" @click="showSettings = false">{{ $t('diskclean.close') }}</button>
          <button class="btn primary" @click="saveSettings">{{ $t('diskclean.save') }}</button>
        </div>
      </div>
    </div>
  </div>
</template>

<style scoped>
.dc { height: 100%; overflow: auto; padding: 16px 18px; box-sizing: border-box; display: flex; flex-direction: column; gap: 12px; }
.head { display: flex; justify-content: space-between; align-items: flex-start; gap: 12px; flex-wrap: wrap; }
.head .ttl { font-size: 16px; font-weight: 700; color: var(--tx1); }
.head .desc { margin-top: 4px; font-size: 12px; color: var(--tx3); }
.ov { font-size: 12px; color: var(--tx2); }
.bar { display: flex; gap: 8px; align-items: center; flex-wrap: wrap; }
.btn { background: var(--bg4); color: var(--tx2); border: 1px solid var(--bd); border-radius: 4px; padding: 6px 14px; cursor: pointer; font-size: 13px; }
.btn:hover:not(:disabled) { border-color: var(--ac2); color: var(--ac2); }
.btn.primary { background: var(--ac); border-color: var(--ac); color: var(--onac); font-weight: 600; }
.btn.primary:hover:not(:disabled) { border-color: var(--ac2); color: var(--onac); }
.hint { font-size: 12px; color: var(--tx3); line-height: 1.5; }
.err { color: var(--err); font-size: 12px; }
.prompt-block { display: flex; flex-direction: column; gap: 6px; max-width: 1000px; }
.prompt-pre { margin: 0; background: var(--bg2); border: 1px solid var(--bd); border-radius: 6px; padding: 10px; font-size: 12px; line-height: 1.55; color: var(--tx2); white-space: pre-wrap; word-break: break-word; }
.mask { position: fixed; inset: 0; background: rgba(0,0,0,.45); display: flex; align-items: center; justify-content: center; z-index: 50; }
.dlg { width: min(720px, 92vw); max-height: 86vh; overflow: auto; background: var(--bg1); border: 1px solid var(--bd); border-radius: 8px; padding: 16px; display: flex; flex-direction: column; gap: 10px; }
.dlg-title { font-size: 15px; font-weight: 700; color: var(--tx1); }
.sect { display: flex; flex-direction: column; gap: 6px; }
.label { font-size: 12px; color: var(--tx2); font-weight: 600; }
.rowline { display: flex; gap: 6px; }
.rowline input, textarea { flex: 1; background: var(--bg2); color: var(--tx1); border: 1px solid var(--bd); border-radius: 4px; padding: 6px 8px; font-size: 12px; }
.dlg-actions { display: flex; justify-content: flex-end; gap: 8px; margin-top: 6px; }
.hist { display: flex; flex-direction: column; gap: 4px; max-width: 1000px; }
.histline { font-size: 12px; color: var(--tx3); }
</style>
