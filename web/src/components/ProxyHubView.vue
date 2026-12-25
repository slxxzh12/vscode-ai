<script setup lang="ts">
import { computed, onMounted, ref, watch } from 'vue';
import { ElMessage, ElMessageBox } from 'element-plus';
import { t } from '../i18n';
import { useNginx } from '../tools/nginx/useNginx';
import NginxTool from '../tools/nginx/NginxTool.vue';
import StaticSitesView from '../tools/nginx/StaticSitesView.vue';
import AiSiteView from '../tools/ai-site/AiSiteView.vue';
import LlmProxyView from './ProxyView.vue';
import AgentClusterView from '../collaboration/AgentClusterView.vue';
import MasterModeView from '../collaboration/MasterModeView.vue';
import AuthUsersView from '../auth/AuthUsersView.vue';
import ChannelsView from '../channels/ChannelsView.vue';
import { pendingProxyTab, clearPendingProxyTab, activeProxyTab, type ProxyTab } from '../uiIntents';

const KEY = 'devflow-proxy-tab';
function loadTab(): ProxyTab {
  try {
    const v = sessionStorage.getItem(KEY);
    if (v === 'llm' || v === 'ai' || v === 'nginx' || v === 'static' || v === 'master' || v === 'auth' || v === 'channels') return v;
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

const nginxApi = useNginx();
const importInput = ref<HTMLInputElement | null>(null);

async function onExportConfig() {
  try {
    const name = await nginxApi.exportRules();
    ElMessage.success(t('nginx.export_ok', { name }));
  } catch (e) {
    ElMessage.error(t('nginx.export_failed', { msg: (e as Error)?.message || String(e) }));
  }
}

function pickImportConfig() {
  if (importInput.value) importInput.value.value = '';
  importInput.value?.click();
}

async function onImportConfigFile(ev: Event) {
  const input = ev.target as HTMLInputElement;
  const file = input.files?.[0];
  if (!file) return;
  try {
    const text = await file.text();
    let data: any;
    try { data = JSON.parse(text); } catch { throw new Error(t('nginx.import_invalid')); }
    const items = Array.isArray(data) ? data : data?.items;
    if (!Array.isArray(items)) throw new Error(t('nginx.import_invalid'));
    try {
      await ElMessageBox.confirm(t('nginx.import_confirm'), t('nginx.import_config'), { type: 'warning' });
    } catch { return; }
    const res = await nginxApi.importRules(data);
    ElMessage.success(t('nginx.import_ok', { count: res.count }));
  } catch (e) {
    ElMessage.error(t('nginx.import_failed', { msg: (e as Error)?.message || String(e) }));
  } finally {
    input.value = '';
  }
}
</script>

<template>
  <div class="hub">
    <div class="hubactions">
      <el-button size="small" @click="onExportConfig">{{ $t('nginx.export_config') }}</el-button>
      <el-button size="small" @click="pickImportConfig">{{ $t('nginx.import_config') }}</el-button>
      <!-- Hidden native file input: no Element Plus control fits a one-shot file picker here -->
      <input ref="importInput" type="file" accept=".json,application/json" style="display: none" @change="onImportConfigFile" />
    </div>
    <el-tabs :model-value="tab" class="hubtabs" @tab-change="(n: string | number) => setTab(n as ProxyTab)">
      <el-tab-pane :label="$t('proxy.tabs.master')" name="master"><AgentClusterView /></el-tab-pane>
      <el-tab-pane :label="$t('proxy.tabs.auth')" name="auth">
        <div class="authtab">
          <MasterModeView class="serverpart" @server-mode-change="onServerModeChange" />
          <AuthUsersView class="userspart" :invite-base="inviteBase" :server-mode-enabled="serverModeOn" embedded />
        </div>
      </el-tab-pane>
      <el-tab-pane :label="$t('proxy.tabs.channels')" name="channels"><ChannelsView /></el-tab-pane>
      <el-tab-pane :label="$t('proxy.tabs.ai')" name="ai"><AiSiteView /></el-tab-pane>
      <el-tab-pane :label="$t('proxy.tabs.static')" name="static"><StaticSitesView /></el-tab-pane>
      <el-tab-pane :label="$t('proxy.tabs.llm')" name="llm"><LlmProxyView /></el-tab-pane>
      <el-tab-pane :label="$t('proxy.tabs.nginx')" name="nginx"><NginxTool /></el-tab-pane>
    </el-tabs>
  </div>
</template>

<style scoped>
.hub { position: relative; display: flex; flex-direction: column; height: 100%; min-height: 0; }
.hubactions { position: absolute; top: 6px; right: 12px; z-index: 5; display: flex; gap: 6px; }
.hubtabs { flex: 1; min-height: 0; display: flex; flex-direction: column; }
.hubtabs :deep(.el-tabs__header) { margin: 0; padding: 4px 10px 0; flex: none; padding-right: 200px; }
.hubtabs :deep(.el-tabs__content) { flex: 1; min-height: 0; overflow: hidden; }
.hubtabs :deep(.el-tab-pane) { height: 100%; }
.authtab { height: 100%; overflow: auto; display: flex; flex-direction: column; gap: 12px; padding-bottom: 12px; box-sizing: border-box; }
.authtab :deep(.mm) { height: auto; flex: none; overflow: visible; }
.authtab :deep(.authview.embedded) { flex: none; padding: 0 14px; }
.authtab :deep(.authview.embedded .tablewrap) { height: 420px; }
</style>
