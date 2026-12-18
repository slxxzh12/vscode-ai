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
.actabs :deep(.el-tabs__header) { margin: 0; padding: 0 10px; flex: none; border-bottom: 1px solid var(--bd2); }
.actabs :deep(.el-tabs__nav-wrap::after) { display: none; }
.actabs :deep(.el-tabs__item) { height: 28px; line-height: 28px; padding: 0 10px; font-size: 12px; color: var(--tx3); }
.actabs :deep(.el-tabs__item.is-active) { color: var(--ac2); font-weight: 700; }
.actabs :deep(.el-tabs__active-bar) { height: 2px; background-color: var(--ac2); }
.actabs :deep(.el-tabs__content) { flex: 1; min-height: 0; overflow: hidden; }
.actabs :deep(.el-tab-pane) { height: 100%; }
</style>
