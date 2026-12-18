<script setup lang="ts">
import { onMounted, ref } from 'vue';
import { useCollab } from './useCollab';
import MasterModeView from './MasterModeView.vue';
import TokenStatsView from './TokenStatsView.vue';

const collab = useCollab();
const tab = ref<'master' | 'token'>('master');

function onTabChange(v: string | number) {
  if (v === 'token') void collab.refresh().catch(() => {});
}

onMounted(() => {
  collab.refresh().catch(() => {});
});
</script>

<template>
  <div class="ac">
    <el-tabs v-model="tab" class="actabs" @tab-change="onTabChange">
      <el-tab-pane :label="$t('master_mode.title')" name="master">
        <MasterModeView />
      </el-tab-pane>
      <el-tab-pane :label="$t('codestat.tab.token')" name="token">
        <TokenStatsView :collab="collab" />
      </el-tab-pane>
    </el-tabs>
  </div>
</template>

<style scoped>
.ac { display: flex; flex-direction: column; height: 100%; min-height: 0; }
.actabs { flex: 1; min-height: 0; display: flex; flex-direction: column; }
.actabs :deep(.el-tabs__header) { margin: 0; padding: 4px 10px 0; flex: none; }
.actabs :deep(.el-tabs__content) { flex: 1; min-height: 0; overflow: hidden; }
.actabs :deep(.el-tab-pane) { height: 100%; }
</style>
