<script setup lang="ts">
import { ref } from 'vue';
import ChannelsView from '../channels/ChannelsView.vue';
import AppMarketView from './AppMarketView.vue';

const KEY = 'devflow-mobile-tab';
type MobileTab = 'programming' | 'market';
function loadTab(): MobileTab {
  try {
    const v = sessionStorage.getItem(KEY);
    if (v === 'programming' || v === 'market') return v;
  } catch { /* ignore */ }
  return 'programming';
}
const tab = ref<MobileTab>(loadTab());
function setTab(v: string | number) {
  tab.value = (v === 'market' ? 'market' : 'programming');
  try { sessionStorage.setItem(KEY, tab.value); } catch { /* ignore */ }
}
</script>

<template>
  <div class="hub">
    <el-tabs :model-value="tab" class="hubtabs" @tab-change="setTab">
      <el-tab-pane :label="$t('mobile.tabs.programming')" name="programming"><ChannelsView /></el-tab-pane>
      <el-tab-pane :label="$t('mobile.tabs.market')" name="market"><AppMarketView /></el-tab-pane>
    </el-tabs>
  </div>
</template>

<style scoped>
.hub { position: relative; display: flex; flex-direction: column; height: 100%; min-height: 0; }
.hubtabs { flex: 1; min-height: 0; display: flex; flex-direction: column; }
.hubtabs :deep(.el-tabs__header) { margin: 0; padding: 4px 10px 0; flex: none; }
.hubtabs :deep(.el-tabs__content) { flex: 1; min-height: 0; overflow: hidden; }
.hubtabs :deep(.el-tab-pane) { height: 100%; }
</style>
