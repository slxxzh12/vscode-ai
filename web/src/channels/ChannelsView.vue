<script setup lang="ts">
import { computed, onMounted, ref } from 'vue';
import { ElMessage } from 'element-plus';
import { t } from '../i18n';
import { useChannels, type ChannelBindingItem, type ChannelWhitelistItem } from './useChannels';

const api = useChannels();
const form = ref<any>(null);
const customConfigText = ref('{}');
const busy = ref(false);
const msg = ref('');

const status = computed(() => api.config.value?.status);
const projects = computed(() => api.projects.value || []);

function syncForm() {
  const c = api.config.value;
  if (!c) return;
  form.value = {
    accessMode: c.accessMode,
    whitelist: (c.whitelist || []).map((x) => ({ ...x })),
    bindings: (c.bindings || []).map((x) => ({ ...x })),
    dingtalk: { ...c.dingtalk, appSecret: '' },
    custom: { enabled: c.custom.enabled, pluginPath: c.custom.pluginPath },
  };
  try { customConfigText.value = JSON.stringify(c.custom.config || {}, null, 2); } catch { customConfigText.value = '{}'; }
}

onMounted(async () => {
  try { await api.load(); syncForm(); } catch (e: any) { msg.value = String(e?.message || e); }
});

function addWhitelist() {
  form.value?.whitelist?.push({ channel: 'dingtalk', userId: '', conversationId: '' });
}
function removeWhitelist(i: number) { form.value?.whitelist?.splice(i, 1); }
function addBinding() {
  form.value?.bindings?.push({ channel: 'dingtalk', userId: '', projectId: '' });
}
function removeBinding(i: number) { form.value?.bindings?.splice(i, 1); }

async function saveAll() {
  if (!form.value) return;
  busy.value = true; msg.value = '';
  try {
    let customCfg: Record<string, any> = {};
    try { customCfg = JSON.parse(customConfigText.value || '{}'); } catch { throw new Error(t('channels.error.bad_json')); }
    const f = form.value;
    await api.save({
      accessMode: f.accessMode,
      whitelist: (f.whitelist || []).map((x: ChannelWhitelistItem) => ({
        channel: String(x.channel || 'dingtalk').trim() || 'dingtalk',
        userId: String(x.userId || '').trim(),
        conversationId: String(x.conversationId || '').trim(),
      })).filter((x: ChannelWhitelistItem) => x.userId || x.conversationId),
      bindings: (f.bindings || []).map((x: ChannelBindingItem) => ({
        channel: String(x.channel || 'dingtalk').trim() || 'dingtalk',
        userId: String(x.userId || '').trim(),
        projectId: String(x.projectId || '').trim(),
      })).filter((x: ChannelBindingItem) => x.userId && x.projectId),
      dingtalk: {
        enabled: !!f.dingtalk.enabled,
        appKey: String(f.dingtalk.appKey || '').trim(),
        appSecret: String(f.dingtalk.appSecret || ''),
        clearAppSecret: !!(f.dingtalk.clearAppSecret),
        pluginPath: String(f.dingtalk.pluginPath || '').trim(),
      },
      custom: {
        enabled: !!f.custom.enabled,
        pluginPath: String(f.custom.pluginPath || '').trim(),
        config: customCfg,
      },
    });
    syncForm();
    ElMessage.success(t('channels.saved'));
  } catch (e: any) {
    msg.value = String(e?.message || e);
  } finally { busy.value = false; }
}

async function doAction(kind: 'start' | 'stop' | 'reload') {
  busy.value = true; msg.value = '';
  try {
    if (kind === 'start') await api.start();
    else if (kind === 'stop') await api.stop();
    else await api.reload();
    syncForm();
    ElMessage.success(t('channels.action_done'));
  } catch (e: any) { msg.value = String(e?.message || e); }
  finally { busy.value = false; }
}

function statusTag(s: any) {
  if (!s) return { text: '-', type: 'info' as const };
  if (s.running) return { text: t('channels.status.running'), type: 'success' as const };
  if (s.error === 'not-implemented') return { text: t('channels.status.not_implemented'), type: 'warning' as const };
  if (s.error) return { text: `${t('channels.status.error')}: ${s.error}`, type: 'danger' as const };
  return { text: t('channels.status.stopped'), type: 'info' as const };
}
</script>

<template>
  <div class="channels-view">
    <div class="cv-head">
      <div class="cv-title">{{ $t('channels.title') }}</div>
      <div class="cv-actions">
        <el-button size="small" :loading="busy" @click="doAction('reload')">{{ $t('channels.reload') }}</el-button>
        <el-button size="small" :loading="busy" @click="doAction('start')">{{ $t('channels.start') }}</el-button>
        <el-button size="small" :loading="busy" @click="doAction('stop')">{{ $t('channels.stop') }}</el-button>
        <el-button size="small" type="primary" :loading="busy" @click="saveAll">{{ $t('common.save') }}</el-button>
      </div>
    </div>
    <div v-if="msg" class="cv-msg">{{ msg }}</div>
    <div class="cv-body">
      <section class="cv-card">
        <div class="cv-card-title">{{ $t('channels.dingtalk.title') }}</div>
        <div class="cv-row">
          <span class="cv-label">{{ $t('channels.enabled') }}</span>
          <el-switch v-model="form.dingtalk.enabled" v-if="form" />
          <el-tag size="small" :type="statusTag(status?.channels?.dingtalk).type" class="cv-tag">{{ statusTag(status?.channels?.dingtalk).text }}</el-tag>
        </div>
        <template v-if="form">
          <el-form label-position="top" size="small">
            <el-form-item :label="$t('channels.dingtalk.app_key')">
              <el-input v-model="form.dingtalk.appKey" data-field="dt-app-key" :placeholder="$t('channels.dingtalk.app_key_ph')" />
            </el-form-item>
            <el-form-item :label="$t('channels.dingtalk.app_secret')">
              <el-input v-model="form.dingtalk.appSecret" type="password" show-password data-field="dt-app-secret" :placeholder="form.dingtalk.appSecretSet ? $t('channels.secret_keep_ph') : $t('channels.dingtalk.app_secret_ph')" />
            </el-form-item>
            <el-form-item :label="$t('channels.plugin_path')">
              <el-input v-model="form.dingtalk.pluginPath" data-field="dt-plugin-path" />
            </el-form-item>
          </el-form>
          <div class="cv-hint">{{ $t('channels.dingtalk.hint') }}</div>
          <div class="cv-hint" v-if="form.dingtalk.envAppKey || form.dingtalk.envAppSecret">{{ $t('channels.env_override') }}</div>
        </template>
      </section>

      <section class="cv-card">
        <div class="cv-card-title">{{ $t('channels.custom.title') }}</div>
        <div class="cv-row">
          <span class="cv-label">{{ $t('channels.enabled') }}</span>
          <el-switch v-model="form.custom.enabled" v-if="form" />
          <el-tag size="small" :type="statusTag(status?.channels?.custom).type" class="cv-tag">{{ statusTag(status?.channels?.custom).text }}</el-tag>
        </div>
        <template v-if="form">
          <el-form label-position="top" size="small">
            <el-form-item :label="$t('channels.plugin_path')">
              <el-input v-model="form.custom.pluginPath" data-field="custom-plugin-path" />
            </el-form-item>
            <el-form-item :label="$t('channels.custom.config_json')">
              <el-input v-model="customConfigText" type="textarea" :rows="3" data-field="custom-config" />
            </el-form-item>
          </el-form>
          <div class="cv-hint">{{ $t('channels.custom.hint') }}</div>
        </template>
      </section>

      <section class="cv-card">
        <div class="cv-card-title">{{ $t('channels.access.title') }}</div>
        <el-radio-group v-model="form.accessMode" v-if="form" data-field="access-mode">
          <el-radio value="whitelist">{{ $t('channels.access.whitelist') }}</el-radio>
          <el-radio value="all">{{ $t('channels.access.all') }}</el-radio>
        </el-radio-group>
        <div class="cv-hint">{{ $t('channels.access.hint') }}</div>
      </section>

      <section class="cv-card">
        <div class="cv-card-title">{{ $t('channels.whitelist.title') }}</div>
        <el-table :data="form?.whitelist || []" size="small" border>
          <el-table-column :label="$t('channels.whitelist.channel')" width="130">
            <template #default="{ row }">
              <el-select v-model="row.channel" size="small">
                <el-option label="dingtalk" value="dingtalk" />
                <el-option label="custom" value="custom" />
              </el-select>
            </template>
          </el-table-column>
          <el-table-column :label="$t('channels.whitelist.user_id')">
            <template #default="{ row }"><el-input v-model="row.userId" size="small" /></template>
          </el-table-column>
          <el-table-column :label="$t('channels.whitelist.conversation_id')">
            <template #default="{ row }"><el-input v-model="row.conversationId" size="small" /></template>
          </el-table-column>
          <el-table-column width="80">
            <template #default="{ $index }"><el-button link type="danger" size="small" @click="removeWhitelist($index)">{{ $t('common.delete') }}</el-button></template>
          </el-table-column>
        </el-table>
        <el-button size="small" class="cv-add" @click="addWhitelist">{{ $t('channels.whitelist.add') }}</el-button>
      </section>

      <section class="cv-card">
        <div class="cv-card-title">{{ $t('channels.bindings.title') }}</div>
        <el-table :data="form?.bindings || []" size="small" border>
          <el-table-column :label="$t('channels.whitelist.channel')" width="130">
            <template #default="{ row }">
              <el-select v-model="row.channel" size="small">
                <el-option label="dingtalk" value="dingtalk" />
                <el-option label="custom" value="custom" />
              </el-select>
            </template>
          </el-table-column>
          <el-table-column :label="$t('channels.whitelist.user_id')">
            <template #default="{ row }"><el-input v-model="row.userId" size="small" /></template>
          </el-table-column>
          <el-table-column :label="$t('channels.bindings.project')">
            <template #default="{ row }">
              <el-select v-model="row.projectId" size="small" filterable allow-create>
                <el-option v-for="p in projects" :key="p.id" :label="`${p.name || p.id} (${p.id})`" :value="p.id" />
              </el-select>
            </template>
          </el-table-column>
          <el-table-column width="80">
            <template #default="{ $index }"><el-button link type="danger" size="small" @click="removeBinding($index)">{{ $t('common.delete') }}</el-button></template>
          </el-table-column>
        </el-table>
        <el-button size="small" class="cv-add" @click="addBinding">{{ $t('channels.bindings.add') }}</el-button>
      </section>

      <section class="cv-card">
        <div class="cv-card-title">{{ $t('channels.logs.title') }}</div>
        <div class="cv-logs">
          <div v-for="(l, i) in (api.config.value?.logs || [])" :key="i" class="cv-log">
            <span class="cv-log-time">{{ new Date(l.ts).toLocaleTimeString() }}</span>
            <span class="cv-log-ch">[{{ l.channel }}]</span>
            <span>{{ l.text }}</span>
          </div>
          <div v-if="!(api.config.value?.logs || []).length" class="cv-hint">{{ $t('channels.logs.empty') }}</div>
        </div>
      </section>
    </div>
  </div>
</template>

<style scoped>
.channels-view { height: 100%; overflow: auto; padding: 10px 14px 24px; box-sizing: border-box; display: flex; flex-direction: column; gap: 10px; }
.cv-head { display: flex; align-items: center; justify-content: space-between; gap: 10px; }
.cv-title { font-size: 14px; font-weight: 700; color: var(--tx1); }
.cv-actions { display: flex; gap: 6px; flex-wrap: wrap; }
.cv-msg { color: var(--err); font-size: 12px; }
.cv-body { display: flex; flex-direction: column; gap: 12px; }
.cv-card { border: 1px solid var(--bd); border-radius: 8px; padding: 10px 12px; background: var(--bg2); display: flex; flex-direction: column; gap: 8px; }
.cv-card-title { font-weight: 700; color: var(--tx1); font-size: 13px; }
.cv-row { display: flex; align-items: center; gap: 8px; }
.cv-label { color: var(--tx4); font-size: 12px; }
.cv-tag { margin-left: 4px; }
.cv-hint { color: var(--tx4); font-size: 12px; line-height: 1.5; }
.cv-add { align-self: flex-start; }
.cv-logs { max-height: 220px; overflow: auto; font-family: ui-monospace, Consolas, monospace; font-size: 12px; color: var(--tx2); display: flex; flex-direction: column; gap: 4px; }
.cv-log { display: flex; gap: 6px; word-break: break-all; }
.cv-log-time { color: var(--tx4); }
.cv-log-ch { color: var(--ac2); }
</style>
