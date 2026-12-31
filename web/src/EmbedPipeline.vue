<script setup lang="ts">
import CodeStats from './components/CodeStats.vue';
</script>

<template>
  <div class="embed-pipeline">
    <CodeStats tab="docs" hide-tabs inline-docs />
  </div>
</template>

<style scoped>
.embed-pipeline { width: 100vw; height: 100vh; display: flex; flex-direction: column; overflow: hidden; background: var(--bg1); color: var(--tx); }
.embed-pipeline :deep(.cs) { flex: 1; min-height: 0; height: 100%; }
</style>
