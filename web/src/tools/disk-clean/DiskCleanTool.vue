<script setup lang="ts">
import { computed, onMounted, ref } from 'vue';
import { t } from '../../i18n';
import { useProjects } from '../../useProjects';
import { useDiskClean } from './useDiskClean';
import { formatBytes } from './selection';
import { requestAgentRun } from '../../uiIntents';

const dc = useDiskClean();
const projects = useProjects();
const overview = ref<any>(null);

const errorText = computed(() => {
  const e = dc.error.value;
  if (!e) return '';
  if (e === 'unsupported_platform') return t('diskclean.unsupported');
  return e;
});

onMounted(async () => {
  overview.value = await dc.loadBasics();
  if (!overview.value) dc.error.value = 'unsupported_platform';
});

async function startAgentAnalysis() {
  dc.error.value = '';
  let dir = '';
  try {
    const [curId, list] = await Promise.all([projects.current(), projects.list()]);
    const hit = list.find((p) => p.id === curId) || list[0];
    dir = String(hit?.root || '').trim();
  } catch { /* ignore */ }
  if (!dir) { dc.error.value = t('diskclean.agent_need_home'); return; }
  requestAgentRun(dir, '', { workflow: true });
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
    </div>

    <div class="hint">{{ $t('diskclean.agent_analyze_hint') }}</div>
    <div v-if="errorText" class="err">{{ errorText }}</div>

    <div class="hist" v-if="dc.history.value.length">
      <div class="label">{{ $t('diskclean.history') }}</div>
      <div v-for="(h, i) in dc.history.value.slice(-20).reverse()" :key="i" class="histline">
        {{ h.ts }} · {{ formatBytes(h.bytes || 0) }} · {{ h.removed || 0 }}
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
.hist { display: flex; flex-direction: column; gap: 4px; max-width: 1000px; }
.label { font-size: 12px; color: var(--tx2); font-weight: 600; }
.histline { font-size: 12px; color: var(--tx3); }
</style>
