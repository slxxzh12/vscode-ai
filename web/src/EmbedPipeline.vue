<script setup lang="ts">
import { ref } from 'vue';
import CodeStats from './components/CodeStats.vue';

const tab = ref<any>('docs');
</script>

<template>
  <div class="embed-pipeline">
    <div v-if="tab !== 'docs'" class="embed-back">
      <button type="button" class="embed-back-btn" @click="tab = 'docs'">{{ $t('codestat.docs.back_to_pipeline') }}</button>
    </div>
    <CodeStats v-model:tab="tab" hide-tabs inline-docs />
  </div>
</template>

<style scoped>
.embed-pipeline { width: 100vw; height: 100vh; display: flex; flex-direction: column; overflow: hidden; background: var(--bg1); color: var(--tx); }
.embed-pipeline :deep(.cs) { flex: 1; min-height: 0; height: auto; }
.embed-back { flex: none; display: flex; align-items: center; padding: 6px 12px; border-bottom: 1px solid var(--bd); background: var(--bg2); }
.embed-back-btn { background: var(--bg4); border: 1px solid var(--bd); color: var(--tx1); border-radius: 6px; padding: 4px 12px; font-size: 12px; cursor: pointer; font-family: inherit; }
.embed-back-btn:hover { border-color: var(--ac2); color: var(--ac2); }
</style>
