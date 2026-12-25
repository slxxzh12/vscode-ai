<script setup lang="ts">
import { onMounted } from 'vue';
import { useCollab } from './useCollab';
import TokenStatsView from './TokenStatsView.vue';

const collab = useCollab();

onMounted(() => {
  collab.refresh().catch(() => {});
});
</script>

<template>
  <div class="ac">
    <TokenStatsView :collab="collab" />
  </div>
</template>

<style scoped>
.ac { display: flex; flex-direction: column; height: 100%; min-height: 0; }
</style>
