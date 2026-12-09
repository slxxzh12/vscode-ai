<script setup lang="ts">
import { computed, ref, watch } from 'vue';
import type { Workflow } from '../workflowModel';

const props = defineProps<{ model: Workflow[] }>();
const wfIndex = ref(0);
watch(() => props.model.length, () => { if (wfIndex.value >= props.model.length) wfIndex.value = 0; });

const current = computed<Workflow | null>(() => props.model[wfIndex.value] || null);
// 2 级结构：工作流下直接是提示词，不再展示中间阶段/分组。
const prompts = computed<string[]>(() => {
  const out: string[] = [];
  for (const stage of current.value?.stages || []) {
    for (const p of stage.prompts || []) {
      if (String(p).trim()) out.push(p);
    }
  }
  return out;
});

function chipText(s: string) {
  const first = String(s || '').split(/\r?\n/).find((line) => line.trim()) || '';
  const one = first.replace(/\s+/g, ' ').trim();
  return one.length > 40 ? one.slice(0, 40) + '…' : one;
}
</script>

<template>
  <div class="pv">
    <div v-if="!current" class="empty">{{ $t('wfe.preview.empty') }}</div>
    <template v-else>
      <div class="wfbtns">
        <button v-for="(w, i) in model" :key="w.id" class="wfbtn" :class="{ on: i === wfIndex }" @click="wfIndex = i">{{ w.label }}</button>
      </div>
      <div v-if="prompts.length" class="chipbar">
        <span class="chips-label">{{ $t('wfe.preview.prompts') }}</span>
        <span v-for="(p, i) in prompts" :key="i" class="chip" :title="p"><span class="cdot" />{{ chipText(p) }}</span>
      </div>
    </template>
  </div>
</template>

<style scoped>
.pv { flex: 1; min-height: 0; overflow: auto; display: flex; flex-direction: column; gap: 12px; padding: 8px; }
.empty { color: var(--tx3); font-size: 13px; }
.wfbtns { display: flex; gap: 6px; flex-wrap: wrap; }
.wfbtn { background: var(--bg4); color: var(--tx2); border: 1px solid var(--bd); border-radius: 4px; padding: 2px 12px; font-size: 12px; cursor: pointer; font-family: inherit; }
.wfbtn.on { background: var(--ac); color: var(--onac); border-color: var(--ac); }
.chipbar { display: flex; align-items: center; gap: 6px; flex-wrap: wrap; background: var(--bg3); border: 1px solid var(--bd2); border-radius: 6px; padding: 6px 8px; }
.chips-label { color: var(--tx3); font-size: 11px; }
.chip { display: inline-flex; align-items: center; gap: 4px; background: var(--bg1); border: 1px solid var(--bd); border-radius: 12px; padding: 2px 10px; font-size: 12px; color: var(--tx2); max-width: 320px; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.cdot { width: 6px; height: 6px; border-radius: 50%; background: var(--ac2); flex: none; }
</style>
