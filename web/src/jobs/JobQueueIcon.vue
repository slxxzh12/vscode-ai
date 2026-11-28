<script setup lang="ts">
import { computed } from 'vue';
import { t } from '../i18n';

const props = defineProps<{ status?: number | null }>();
const isWaiting = computed(() => Number(props.status) === 0);
const isRunning = computed(() => Number(props.status) === 3);
const label = computed(() => (isRunning.value ? t('jobs.status.running') : t('jobs.status.queued')));
</script>

<template>
  <span
    v-if="isWaiting || isRunning"
    class="job-qicon"
    :class="isRunning ? 'is-running' : 'is-waiting'"
    role="status"
    :aria-label="label"
    :title="label"
  >
    <svg v-if="isWaiting" viewBox="0 0 24 24" width="13" height="13" aria-hidden="true">
      <path
        fill="currentColor"
        d="M12 2a10 10 0 1 0 0 20 10 10 0 0 0 0-20Zm0 18a8 8 0 1 1 0-16 8 8 0 0 1 0 16Zm.75-13h-1.5v6l4.77 2.86.77-1.26-4.04-2.42V7Z"
      />
    </svg>
    <svg v-else viewBox="0 0 24 24" width="13" height="13" aria-hidden="true">
      <path fill="currentColor" d="M4 17.5h16V19a1 1 0 0 1-1 1H5a1 1 0 0 1-1-1v-1.5Z" />
      <g class="dl-arrow">
        <path
          d="M12 3v9m0 0 3.75-3.75M12 12 8.25 8.25"
          fill="none"
          stroke="currentColor"
          stroke-width="2"
          stroke-linecap="round"
          stroke-linejoin="round"
        />
      </g>
    </svg>
  </span>
</template>

<style scoped>
.job-qicon {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  vertical-align: middle;
}
.job-qicon.is-waiting { color: var(--tx5, #6b7280); }
.job-qicon.is-running { color: var(--ac2, #3b82f6); overflow: hidden; }
.job-qicon.is-running .dl-arrow {
  animation: dl-fall 1.1s cubic-bezier(0.4, 0, 0.2, 1) infinite;
}
@keyframes dl-fall {
  0% { transform: translateY(-3px); opacity: 0; }
  30% { opacity: 1; }
  70% { opacity: 1; }
  100% { transform: translateY(3px); opacity: 0; }
}
@media (prefers-reduced-motion: reduce) {
  .job-qicon.is-running .dl-arrow { animation-duration: 3s; }
}
</style>
