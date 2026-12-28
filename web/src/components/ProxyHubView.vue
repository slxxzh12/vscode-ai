<script setup lang="ts">
import { computed, onMounted, ref, watch } from 'vue';
import NginxTool from '../tools/nginx/NginxTool.vue';
import StaticSitesView from '../tools/nginx/StaticSitesView.vue';
import AiSiteView from '../tools/ai-site/AiSiteView.vue';
import LlmProxyView from './ProxyView.vue';
import AgentClusterView from '../collaboration/AgentClusterView.vue';
import MasterModeView from '../collaboration/MasterModeView.vue';
import AuthUsersView from '../auth/AuthUsersView.vue';
import { pendingProxyTab, clearPendingProxyTab, activeProxyTab, type ProxyTab } from '../uiIntents';

const KEY = 'devflow-proxy-tab';
function loadTab(): ProxyTab {
  try {
    const v = sessionStorage.getItem(KEY);
    if (v === 'llm' || v === 'ai' || v === 'nginx' || v === 'static' || v === 'master' || v === 'auth') return v;
  } catch { /* ignore */ }
  return 'master';
}
const inviteBase = ref('');
const serverModeOn = ref<boolean | null>(null);
function onServerModeChange(enabled: boolean) { serverModeOn.value = enabled; }
function fallbackInviteBase(): string {
  const host = (typeof location !== 'undefined' && location.hostname) || '127.0.0.1';
  const port = (typeof location !== 'undefined' && location.port) || '22222';
  return `http://${host}:${port}`;
}
onMounted(async () => {
  try {
    const r = await fetch('/api/remote/state').then((x) => x.json());
    const host = r.address || (r.host && r.host !== '0.0.0.0' ? r.host : '') || (typeof location !== 'undefined' && location.hostname) || '127.0.0.1';
    const port = Number(r.port) || Number((typeof location !== 'undefined' && location.port) || 0) || 22222;
    inviteBase.value = `http://${host}:${port}`;
  } catch {
    inviteBase.value = fallbackInviteBase();
  }
});
const tab = computed<ProxyTab>({
  get: () => activeProxyTab.value,
  set: (v) => { activeProxyTab.value = v; },
});
function setTab(v: ProxyTab) {
  tab.value = v;
}
watch(tab, (v) => {
  try { sessionStorage.setItem(KEY, v); } catch { /* ignore */ }
}, { immediate: true });
// URL 未指定代理子页签时，沿用上次保存的子页签
try {
  const hasHashSub = /^#\/?proxy\/[^/?#]+/.test(window.location.hash || '');
  if (!hasHashSub && !pendingProxyTab.value) {
    const saved = loadTab();
    if (saved !== activeProxyTab.value) tab.value = saved;
  }
} catch { /* ignore */ }

watch(pendingProxyTab, (v) => {
  if (!v) return;
  setTab(v);
  clearPendingProxyTab();
}, { immediate: true });

</script>

<template>
  <div class="hub">
    <el-tabs :model-value="tab" class="hubtabs" @tab-change="(n: string | number) => setTab(n as ProxyTab)">
      <el-tab-pane :label="$t('proxy.tabs.master')" name="master"><AgentClusterView /></el-tab-pane>
      <el-tab-pane :label="$t('proxy.tabs.auth')" name="auth">
        <div class="authtab">
          <MasterModeView class="serverpart" @server-mode-change="onServerModeChange" />
          <AuthUsersView class="userspart" :invite-base="inviteBase" :server-mode-enabled="serverModeOn" embedded />
        </div>
      </el-tab-pane>
      <el-tab-pane :label="$t('proxy.tabs.ai')" name="ai"><AiSiteView /></el-tab-pane>
      <el-tab-pane :label="$t('proxy.tabs.static')" name="static"><StaticSitesView /></el-tab-pane>
      <el-tab-pane :label="$t('proxy.tabs.llm')" name="llm"><LlmProxyView /></el-tab-pane>
      <el-tab-pane :label="$t('proxy.tabs.nginx')" name="nginx"><NginxTool /></el-tab-pane>
    </el-tabs>
  </div>
</template>

<style scoped>
.hub { position: relative; display: flex; flex-direction: column; height: 100%; min-height: 0; }
.hubtabs { flex: 1; min-height: 0; display: flex; flex-direction: column; }
.hubtabs :deep(.el-tabs__header) { margin: 0; padding: 4px 10px 0; flex: none; }
.hubtabs :deep(.el-tabs__nav-wrap) { height: auto; }
.hubtabs :deep(.el-tabs__nav-scroll) { overflow: visible; }
.hubtabs :deep(.el-tabs__nav) { display: flex; flex-wrap: wrap; white-space: normal; row-gap: 2px; }
.hubtabs :deep(.el-tabs__item) { height: 32px; line-height: 32px; padding: 0 12px; white-space: nowrap; }
.hubtabs :deep(.el-tabs__active-bar) { display: none; }
.hubtabs :deep(.el-tabs__item.is-active) { box-shadow: inset 0 -2px 0 var(--ac2); }
.hubtabs :deep(.el-tabs__content) { flex: 1; min-height: 0; overflow: hidden; }
.hubtabs :deep(.el-tab-pane) { height: 100%; }
.authtab { height: 100%; overflow: auto; display: flex; flex-direction: column; gap: 12px; padding-bottom: 12px; box-sizing: border-box; }
.authtab :deep(.mm) { height: auto; flex: none; overflow: visible; }
.authtab :deep(.authview.embedded) { flex: none; padding: 0 14px; }
.authtab :deep(.authview.embedded .tablewrap) { height: 420px; }
</style>
