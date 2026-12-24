<script setup lang="ts">
import { computed, onMounted, watch } from 'vue';
import { useCollab } from './useCollab';
import MasterModeView from './MasterModeView.vue';
import TokenStatsView from './TokenStatsView.vue';
import { activeClusterTab, type ClusterTab } from '../uiIntents';

const collab = useCollab();
const tab = computed<ClusterTab>({
  get: () => activeClusterTab.value,
  set: (v) => { activeClusterTab.value = v; },
});

watch(tab, (v) => {
  if (v === 'token') void collab.refresh().catch(() => {});
});

onMounted(() => {
  collab.refresh().catch(() => {});
});
</script>

<template>
  <div class="ac">
    <el-tabs v-model="tab" class="actabs">
      <el-tab-pane :label="$t('codestat.tab.token')" name="token">
        <TokenStatsView :collab="collab" />
      </el-tab-pane>
      <el-tab-pane :label="$t('master_mode.title')" name="server">
        <MasterModeView />
      </el-tab-pane>
    </el-tabs>
  </div>
</template>

<style scoped>
.ac { display: flex; flex-direction: column; height: 100%; min-height: 0; }
.actabs { flex: 1; min-height: 0; display: flex; flex-direction: column; }
.actabs :deep(.el-tabs__header) { margin: 0; padding: 0 10px; flex: none; }
.actabs :deep(.el-tabs__content) { flex: 1; min-height: 0; overflow: hidden; }
.actabs :deep(.el-tab-pane) { height: 100%; }
</style>
