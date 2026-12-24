<script setup lang="ts">
import { computed, onMounted, ref } from 'vue';
import { ElMessage } from 'element-plus';
import { locale, t } from '../i18n';
import { useChannels, type ChannelBindingItem, type ChannelWhitelistItem } from './useChannels';

const api = useChannels();
const form = ref<any>(null);
const configJsonTexts = ref<Record<string, string>>({});
const busy = ref(false);
const msg = ref('');

const status = computed(() => api.config.value?.status);
const projects = computed(() => api.projects.value || []);
const channelIds = computed<string[]>(() => (form.value?.channels || []).map((c: any) => String(c.id || '')).filter(Boolean));
function defaultChannelId() { return channelIds.value[0] || ''; }

function syncForm() {
  const c = api.config.value;
  if (!c) return;
  form.value = {
    accessMode: c.accessMode,
    whitelist: (c.whitelist || []).map((x) => ({ ...x })),
    bindings: (c.bindings || []).map((x) => ({ ...x })),
    channels: (c.channels || []).map((ch) => ({
      ...ch,
      fields: Array.isArray(ch.fields) ? ch.fields.map((f) => ({ ...f })) : [],
      config: { ...(ch.config || {}) },
      secretsSet: { ...(ch.secretsSet || {}) },
      meta: { ...(ch.meta || {}) },
    })),
  };
  const texts: Record<string, string> = {};
  for (const ch of c.channels || []) {
    if (!ch.configJson) continue;
    try { texts[ch.id] = JSON.stringify(ch.config || {}, null, 2); } catch { texts[ch.id] = '{}'; }
  }
  configJsonTexts.value = texts;
}

onMounted(async () => {
  try { await api.load(); syncForm(); } catch (e: any) { msg.value = String(e?.message || e); }
});

function addWhitelist() {
  form.value?.whitelist?.push({ channel: defaultChannelId(), userId: '', conversationId: '' });
}
function removeWhitelist(i: number) { form.value?.whitelist?.splice(i, 1); }
function addBinding() {
  form.value?.bindings?.push({ channel: defaultChannelId(), userId: '', projectId: '' });
}
function removeBinding(i: number) { form.value?.bindings?.splice(i, 1); }

async function saveAll() {
  if (!form.value) return;
  busy.value = true; msg.value = '';
  try {
    const f = form.value;
    const fallbackCh = defaultChannelId();
    const channels = (f.channels || []).map((ch: any) => {
      let cfgObj: Record<string, any> = {};
      if (ch.configJson) {
        try { cfgObj = JSON.parse(configJsonTexts.value[ch.id] || '{}'); } catch { throw new Error(t('channels.error.bad_json')); }
      }
      for (const field of ch.fields || []) {
        const val = ch.config ? ch.config[field.key] : '';
        if (field.secret) {
          const s = String(val ?? '');
          if (s) cfgObj[field.key] = s;
        } else {
          cfgObj[field.key] = typeof val === 'string' ? val.trim() : val;
        }
      }
      return {
        id: String(ch.id || '').trim(),
        enabled: !!ch.enabled,
        pluginPath: String(ch.pluginPath || '').trim(),
        config: cfgObj,
      };
    }).filter((ch: any) => ch.id);
    await api.save({
      accessMode: f.accessMode,
      whitelist: (f.whitelist || []).map((x: ChannelWhitelistItem) => ({
        channel: String(x.channel || fallbackCh).trim() || fallbackCh,
        userId: String(x.userId || '').trim(),
        conversationId: String(x.conversationId || '').trim(),
      })).filter((x: ChannelWhitelistItem) => x.userId || x.conversationId),
      bindings: (f.bindings || []).map((x: ChannelBindingItem) => ({
        channel: String(x.channel || fallbackCh).trim() || fallbackCh,
        userId: String(x.userId || '').trim(),
        projectId: String(x.projectId || '').trim(),
      })).filter((x: ChannelBindingItem) => x.userId && x.projectId),
      channels,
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

function pickText(value: any, key?: string): string {
  if (key) return t(key);
  if (typeof value === 'string') return value;
  if (value && typeof value === 'object') {
    const loc = String(locale.value || '');
    return String(value[loc] || value['zh-CN'] || value.en || Object.values(value)[0] || '');
  }
  return '';
}
function fieldPlaceholder(ch: any, field: any): string {
  if (field.secret && ch.secretsSet && ch.secretsSet[field.key]) return t('channels.secret_keep_ph');
  return pickText(field.placeholder, field.placeholderKey);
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
      <section v-for="ch in (form?.channels || [])" :key="ch.id" class="cv-card">
        <div class="cv-card-title">{{ pickText(ch.title, ch.titleKey) || ch.id }}</div>
        <div class="cv-row">
          <span class="cv-label">{{ $t('channels.enabled') }}</span>
          <el-switch v-model="ch.enabled" v-if="form" />
          <el-tag size="small" :type="statusTag(status?.channels?.[ch.id]).type" class="cv-tag">{{ statusTag(status?.channels?.[ch.id]).text }}</el-tag>
        </div>
        <template v-if="form">
          <el-form label-position="top" size="small">
            <el-form-item v-for="field in (ch.fields || [])" :key="field.key" :label="pickText(field.label, field.labelKey)">
              <el-input
                v-model="ch.config[field.key]"
                :type="field.secret ? 'password' : 'text'"
                :show-password="!!field.secret"
                :data-field="field.dataField || undefined"
                :placeholder="fieldPlaceholder(ch, field)"
              />
            </el-form-item>
            <el-form-item :label="$t('channels.plugin_path')">
              <el-input v-model="ch.pluginPath" :data-field="`${ch.id}-plugin-path`" />
            </el-form-item>
            <el-form-item v-if="ch.configJson" :label="pickText(ch.configJsonLabel, ch.configJsonLabelKey)">
              <el-input v-model="configJsonTexts[ch.id]" type="textarea" :rows="3" :data-field="`${ch.id}-config`" />
            </el-form-item>
          </el-form>
          <div class="cv-hint" v-if="ch.hint || ch.hintKey">{{ pickText(ch.hint, ch.hintKey) }}</div>
          <div class="cv-hint" v-if="ch.meta?.envOverride">{{ $t('channels.env_override') }}</div>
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
                <el-option v-for="cid in channelIds" :key="cid" :label="cid" :value="cid" />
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
                <el-option v-for="cid in channelIds" :key="cid" :label="cid" :value="cid" />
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
