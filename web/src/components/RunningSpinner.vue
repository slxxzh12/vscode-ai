<script setup lang="ts">
import { computed } from 'vue';
import { t } from '../i18n';

const props = defineProps<{ label?: string }>();
const text = computed(() => props.label || t('jobs.status.running'));
</script>

<template>
  <span class="running-spinner" role="status" :aria-label="text" :title="text" />
</template>

<style scoped>
.running-spinner {
  display: inline-block;
  width: 12px;
  height: 12px;
  border: 2px solid var(--tx5, #6b7280);
  border-top-color: var(--ac2, #3b82f6);
  border-radius: 50%;
  animation: running-spin 0.8s linear infinite;
  vertical-align: middle;
}
@keyframes running-spin { to { transform: rotate(360deg); } }
@media (prefers-reduced-motion: reduce) {
  .running-spinner { animation-duration: 2.4s; }
}
</style>
