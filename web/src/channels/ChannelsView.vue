<script setup lang="ts">
import { computed, onMounted, ref } from 'vue';
import { ElMessage } from 'element-plus';
import { locale, t } from '../i18n';
import { useChannels } from './useChannels';
import { pickFolderPath } from '../pickFolder';

const api = useChannels();
const form = ref<any>(null);
const activeChannelId = ref('');
const agents = ref<{ id: string; name?: string }[]>([]);
const projects = ref<{ id: string; name: string; root: string }[]>([]);
const simForms = ref<Record<string, any>>({});
const configJsonTexts = ref<Record<string, string>>({});
const busy = ref(false);
const msg = ref('');

const status = computed(() => api.config.value?.status);

async function loadAgents() {
  try {
    const res = await fetch('/api/agents');
    const j: any = await res.json();
    agents.value = Array.isArray(j?.agents) ? j.agents.map((a: any) => ({ id: String(a.id || ''), name: String(a.name || a.id || '') })).filter((a: any) => a.id) : [];
  } catch { agents.value = []; }
}

async function loadProjects() {
  try {
    const res = await fetch('/api/projects');
    const j: any = await res.json();
    projects.value = Array.isArray(j?.projects)
      ? j.projects
        .map((p: any) => ({ id: String(p.id || ''), name: String(p.name || p.id || ''), root: String(p.root || '') }))
        .filter((p: any) => p.root)
      : [];
  } catch { projects.value = []; }
}

function ensureSimForm(id: string) {
  const chId = String(id || '');
  if (!chId) return null;
  if (!simForms.value[chId]) {
    simForms.value[chId] = {
      userId: `sim-${chId}-user`,
      conversationId: `sim-${chId}-conv`,
      text: '',
      forward: true,
      busy: false,
      error: '',
      replies: [] as string[],
      elapsedMs: null as number | null,
    };
  }
  return simForms.value[chId];
}

async function runSimulate(id: string) {
  const sim = ensureSimForm(id);
  if (!sim || sim.busy) return;
  const text = String(sim.text || '').trim();
  if (!text) { sim.error = t('channels.sim.error_required'); return; }
  sim.busy = true;
  sim.error = '';
  sim.replies = [];
  sim.elapsedMs = null;
  try {
    const r = await api.simulate({
      channel: id,
      userId: String(sim.userId || '').trim(),
      conversationId: String(sim.conversationId || '').trim(),
      text,
      forward: sim.forward !== false,
    });
    sim.replies = Array.isArray(r?.replies) ? r.replies.map((x: any) => String(x?.text ?? x)) : [];
    sim.elapsedMs = Number(r?.elapsedMs) || 0;
  } catch (e: any) {
    sim.error = String(e?.message || e);
  } finally {
    sim.busy = false;
  }
}

function syncForm() {
  const c = api.config.value;
  if (!c) return;
  const configured = (c.conversations || []).map((x) => ({ ...x, observed: false }));
  const seen = new Set(configured.map((x) => `${x.channel}:${x.conversationId}`));
  const observed = (c.conversationSessions || [])
    .filter((s) => s.channel && s.conversationId && !seen.has(`${s.channel}:${s.conversationId}`))
    .map((s) => ({ channel: s.channel, conversationId: s.conversationId, workDir: '', observed: true }));
  form.value = {
    workDir: c.workDir || '',
    defaultAgent: c.defaultAgent || '',
    conversations: [...configured, ...observed],
    channels: (c.channels || []).map((ch) => ({
      ...ch,
      fields: Array.isArray(ch.fields) ? ch.fields.map((f) => ({ ...f })) : [],
      config: { ...(ch.config || {}) },
      secretsSet: { ...(ch.secretsSet || {}) },
      meta: { ...(ch.meta || {}) },
    })),
  };
  for (const ch of c.channels || []) {
    const sim = ensureSimForm(ch.id);
    if (!sim) continue;
    const observed = (c.conversationSessions || []).find((s) => s.channel === ch.id && s.conversationId);
    if (observed && (!sim.conversationId || String(sim.conversationId).startsWith(`sim-${ch.id}`))) {
      sim.conversationId = observed.conversationId;
    }
  }
  const texts: Record<string, string> = {};
  for (const ch of c.channels || []) {
    if (!ch.configJson) continue;
    try { texts[ch.id] = JSON.stringify(ch.config || {}, null, 2); } catch { texts[ch.id] = '{}'; }
  }
  configJsonTexts.value = texts;
  const ids = (c.channels || []).map((ch) => ch.id);
  if (!activeChannelId.value || !ids.includes(activeChannelId.value)) activeChannelId.value = ids[0] || '';
}

onMounted(async () => {
  try { await Promise.all([api.load(), loadAgents(), loadProjects()]); syncForm(); } catch (e: any) { msg.value = String(e?.message || e); }
});

function addConversationRow() {
  if (!form.value) return;
  const ch = activeChannelId.value || form.value.channels?.[0]?.id || '';
  form.value.conversations.push({ channel: ch, conversationId: '', workDir: '', observed: false });
}

function removeConversationRow(i: number) {
  if (!form.value) return;
  form.value.conversations.splice(i, 1);
}

async function pickWorkDir(row?: any) {
  try {
    const p = await pickFolderPath('/api/projects/pick');
    if (!p) return;
    if (row) row.workDir = p;
    else if (form.value) form.value.workDir = p;
  } catch (e: any) { msg.value = String(e?.message || e); }
}

async function saveAll() {
  if (!form.value) return;
  busy.value = true; msg.value = '';
  try {
    const f = form.value;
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
        config: cfgObj,
      };
    }).filter((ch: any) => ch.id);
    const conversations = (f.conversations || []).map((row: any) => ({
      channel: String(row.channel || activeChannelId.value || f.channels?.[0]?.id || '').trim(),
      conversationId: String(row.conversationId || '').trim(),
      workDir: String(row.workDir || '').trim(),
    })).filter((row: any) => row.channel && row.conversationId && row.workDir);
    await api.save({
      accessMode: 'all', whitelist: [], channels,
      workDir: String(f.workDir || '').trim(),
      defaultAgent: String(f.defaultAgent || '').trim(),
      conversations,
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
      <section v-if="form" class="cv-card">
        <div class="cv-card-title">{{ $t('channels.workdir.title') }}</div>
        <el-form label-position="top" size="small">
          <el-form-item :label="$t('channels.workdir.label')">
            <div class="cv-pick-row" :title="form.workDir">
              <el-select
                v-model="form.workDir"
                class="cv-dir-select"
                size="small"
                filterable
                allow-create
                default-first-option
                clearable
                :placeholder="$t('channels.workdir.placeholder')"
              >
                <el-option v-for="p in projects" :key="p.id" :label="p.name" :value="p.root" :title="p.root" />
              </el-select>
              <el-button size="small" @click="pickWorkDir()">{{ $t('channels.workdir.browse') }}</el-button>
            </div>
          </el-form-item>
          <el-form-item :label="$t('channels.default_agent.label')">
            <el-select v-model="form.defaultAgent" class="cv-agent-select" size="small" clearable :placeholder="$t('channels.default_agent.placeholder')">
              <el-option v-for="a in agents" :key="a.id" :label="a.name || a.id" :value="a.id" />
            </el-select>
          </el-form-item>
        </el-form>
      </section>

      <section v-if="form" class="cv-card">
        <div class="cv-card-title">{{ $t('channels.conversations.title') }}</div>
        <div class="cv-hint">{{ $t('channels.conversations.hint') }}</div>
        <el-table :data="form.conversations || []" size="small" border max-height="260">
          <el-table-column :label="$t('channels.whitelist.channel')" width="130">
            <template #default="{ row }">
              <el-select v-model="row.channel" size="small" :disabled="!!row.observed">
                <el-option v-for="ch in (form.channels || [])" :key="ch.id" :label="ch.id" :value="ch.id" />
              </el-select>
            </template>
          </el-table-column>
          <el-table-column :label="$t('channels.conversations.conversation')" width="180">
            <template #default="{ row }">
              <el-input v-model="row.conversationId" size="small" :disabled="!!row.observed" />
            </template>
          </el-table-column>
          <el-table-column :label="$t('channels.conversations.workdir')" width="280">
            <template #default="{ row }">
              <div class="cv-pick-row" :title="row.workDir">
                <el-select
                  v-model="row.workDir"
                  size="small"
                  filterable
                  allow-create
                  default-first-option
                  clearable
                >
                  <el-option v-for="p in projects" :key="p.id" :label="p.name" :value="p.root" :title="p.root" />
                </el-select>
                <el-button size="small" @click="pickWorkDir(row)">{{ $t('channels.workdir.browse') }}</el-button>
              </div>
            </template>
          </el-table-column>
          <el-table-column width="90">
            <template #default="{ $index }">
              <el-button size="small" link type="danger" @click="removeConversationRow($index)">{{ $t('channels.conversations.remove') }}</el-button>
            </template>
          </el-table-column>
          <template #empty>
            <div class="cv-hint">{{ $t('channels.conversations.empty') }}</div>
          </template>
        </el-table>
        <el-button class="cv-add" size="small" @click="addConversationRow">{{ $t('channels.conversations.add') }}</el-button>
      </section>

      <section v-if="form?.channels?.length" class="cv-card cv-channel-card">
        <el-tabs v-model="activeChannelId" class="cv-tabs">
          <el-tab-pane v-for="ch in (form?.channels || [])" :key="ch.id" :name="ch.id" :label="pickText(ch.title, ch.titleKey) || ch.id">
            <div class="cv-row">
              <span class="cv-label">{{ $t('channels.enabled') }}</span>
              <el-switch v-model="ch.enabled" />
              <el-tag size="small" :type="statusTag(status?.channels?.[ch.id]).type" class="cv-tag">{{ statusTag(status?.channels?.[ch.id]).text }}</el-tag>
            </div>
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
              <el-form-item v-if="ch.configJson" :label="pickText(ch.configJsonLabel, ch.configJsonLabelKey)">
                <el-input v-model="configJsonTexts[ch.id]" type="textarea" :rows="3" :data-field="`${ch.id}-config`" />
              </el-form-item>
            </el-form>
            <div class="cv-hint" v-if="ch.hint || ch.hintKey">{{ pickText(ch.hint, ch.hintKey) }}</div>
            <div class="cv-hint" v-if="ch.meta?.envOverride">{{ $t('channels.env_override') }}</div>
            <div v-if="(ch.id === 'dingtalk' || ch.id === 'weixin') && simForms[ch.id]" class="cv-sim">
              <div class="cv-card-title">{{ $t('channels.sim.title') }}</div>
              <div class="cv-hint">{{ $t('channels.sim.hint') }}</div>
              <el-form label-position="top" size="small">
                <el-form-item :label="$t('channels.sim.user_id')">
                  <el-input v-model="simForms[ch.id].userId" :placeholder="$t('channels.sim.user_id')" />
                </el-form-item>
                <el-form-item :label="$t('channels.sim.conversation_id')">
                  <el-input v-model="simForms[ch.id].conversationId" :placeholder="$t('channels.sim.conversation_id')" />
                </el-form-item>
                <el-form-item :label="$t('channels.sim.text')">
                  <el-input v-model="simForms[ch.id].text" type="textarea" :rows="2" :placeholder="$t('channels.sim.text_ph')" />
                </el-form-item>
              </el-form>
              <div class="cv-sim-actions">
                <el-button size="small" type="primary" :loading="simForms[ch.id].busy" :disabled="!simForms[ch.id].text.trim()" @click="runSimulate(ch.id)">
                  {{ $t('channels.sim.send') }}
                </el-button>
                <el-checkbox v-model="simForms[ch.id].forward" size="small">{{ $t('channels.sim.forward') }}</el-checkbox>
                <span v-if="simForms[ch.id].elapsedMs != null" class="cv-hint">{{ $t('channels.sim.elapsed', { ms: simForms[ch.id].elapsedMs }) }}</span>
              </div>
              <div v-if="simForms[ch.id].error" class="cv-msg">{{ simForms[ch.id].error }}</div>
              <div v-if="simForms[ch.id].replies.length" class="cv-sim-replies">
                <div v-for="(r, i) in simForms[ch.id].replies" :key="i" class="cv-sim-reply">{{ r }}</div>
              </div>
            </div>
          </el-tab-pane>
        </el-tabs>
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
.cv-channel-card { gap: 0; }
.cv-tabs :deep(.el-tabs__header) { margin-bottom: 8px; }
.cv-row { display: flex; align-items: center; gap: 8px; }
.cv-label { color: var(--tx4); font-size: 12px; }
.cv-tag { margin-left: 4px; }
.cv-hint { color: var(--tx4); font-size: 12px; line-height: 1.5; }
.cv-add { align-self: flex-start; }
.cv-pick-row { display: flex; align-items: center; gap: 6px; width: 100%; max-width: 420px; }
.cv-pick-row .el-select { flex: 1; min-width: 0; }
.cv-agent-select { width: 260px; max-width: 100%; }
.cv-sim { margin-top: 12px; padding-top: 10px; border-top: 1px dashed var(--bd); display: flex; flex-direction: column; gap: 6px; }
.cv-sim-actions { display: flex; align-items: center; gap: 8px; }
.cv-sim-replies { background: var(--bg3); border: 1px solid var(--bd); border-radius: 6px; padding: 8px; display: flex; flex-direction: column; gap: 6px; }
.cv-sim-reply { white-space: pre-wrap; word-break: break-word; font-size: 12px; color: var(--tx1); }
.cv-logs { max-height: 220px; overflow: auto; font-family: ui-monospace, Consolas, monospace; font-size: 12px; color: var(--tx2); display: flex; flex-direction: column; gap: 4px; }
.cv-log { display: flex; gap: 6px; word-break: break-all; }
.cv-log-time { color: var(--tx4); }
.cv-log-ch { color: var(--ac2); }
</style>
