<script setup lang="ts">
import { computed, nextTick, onMounted, onUnmounted, ref, watch } from 'vue';
import { ElMessage } from 'element-plus';
import { locale, t } from '../i18n';
import { useChannels, type ChannelMessageItem } from './useChannels';
import { pickFolderPath } from '../pickFolder';
import { renderRemoteMarkdown } from '../markdown';

const JS_SKILL_PATH = '.opencode/skills/void_js_channel/SKILL.md';
const QUEUE_SKILL_PATH = '.opencode/skills/void_queue_task/SKILL.md';
const MAIL_SKILL_PATH = '.opencode/skills/send_mail/SKILL.md';

const api = useChannels();
const form = ref<any>(null);
const activeChannelId = ref('');
const messageFilterChannel = ref('');
const messageFilterAll = ref(false);
const jsSkillOpen = ref(false);
const jsSkillLoading = ref(false);
const jsSkillContent = ref('');
const jsSkillError = ref('');
const agents = ref<{ id: string; name?: string }[]>([]);
const projects = ref<{ id: string; name: string; root: string }[]>([]);
const simForms = ref<Record<string, any>>({});
const configJsonTexts = ref<Record<string, string>>({});
const ifaceResults = ref<Record<string, any>>({});
const ifaceBusy = ref<Record<string, boolean>>({});
const busy = ref(false);
const msg = ref('');
let msgTimer: any = null;

const status = computed(() => api.config.value?.status);
const MAIL_CHANNEL_IDS = new Set(['email', 'outlook']);
const MAIL_PROVIDERS = [
  { id: 'qq', labelKey: 'channels.mail.qq' },
  { id: '163', labelKey: 'channels.mail.163' },
  { id: '126', labelKey: 'channels.mail.126' },
];
const mailTab = ref('qq');
let mailTabInit = false;
const imChannels = computed(() => (form.value?.channels || []).filter((ch: any) => !MAIL_CHANNEL_IDS.has(String(ch?.id || '').toLowerCase())));
const mailChannel = computed(() => (form.value?.channels || []).find((ch: any) => String(ch?.id || '').toLowerCase() === 'email') || null);
function mailProviderOf(ch: any): string {
  const explicit = String(ch?.config?.provider || '').toLowerCase();
  if (MAIL_PROVIDERS.some((p) => p.id === explicit)) return explicit;
  for (const p of MAIL_PROVIDERS) if (String(ch?.config?.[`${p.id}Mailbox`] || '').trim()) return p.id;
  const mb = String(ch?.config?.mailbox || '').toLowerCase();
  if (/@(163|yeah)\.(com|net)$/.test(mb)) return '163';
  if (/@126\.com$/.test(mb)) return '126';
  return 'qq';
}
function mailAuthPlaceholder(ch: any, provider: string): string {
  return ch?.secretsSet?.[`${provider}AuthCode`] ? t('channels.secret_keep_ph') : '';
}
function setDefaultMailProvider(ch: any, provider: string) {
  if (!ch?.config) return;
  ch.config.provider = provider;
}
const messages = computed<ChannelMessageItem[]>(() => api.messages.value || []);
const instanceInfo = computed(() => {
  const c = api.config.value;
  if (!c || !c.port) return '';
  return t('channels.instance_info', { port: c.port, version: c.version || '-' });
});
function renderMd(text: string): string {
  return renderRemoteMarkdown(String(text ?? ''));
}
const chatEls = new Map<string, HTMLElement>();
function setChatEl(id: string, el: any) {
  if (el instanceof HTMLElement) chatEls.set(id, el);
  else chatEls.delete(id);
}
async function scrollChatToBottom(id: string) {
  await nextTick();
  const el = chatEls.get(id);
  if (el) el.scrollTop = el.scrollHeight;
}
function clearChat(id: string) {
  const sim = ensureSimForm(id);
  if (!sim) return;
  sim.chat = [];
  sim.error = '';
  sim.elapsedMs = null;
}
function onSimKey(e: KeyboardEvent, id: string) {
  if (e.key !== 'Enter' || e.shiftKey) return;
  e.preventDefault();
  void runSimulate(id);
}

function pad2(n: number) { return String(n).padStart(2, '0'); }
function formatTime(ts: number): string {
  const v = Number(ts) || 0;
  if (!v) return '-';
  const d = new Date(v);
  return `${d.getFullYear()}-${pad2(d.getMonth() + 1)}-${pad2(d.getDate())} ${pad2(d.getHours())}:${pad2(d.getMinutes())}:${pad2(d.getSeconds())}`;
}
function msgStatusTag(s: string) {
  const key = `channels.messages.status.${String(s || 'pending')}`;
  if (s === 'done') return { text: t(key), type: 'success' as const };
  if (s === 'failed') return { text: t(key), type: 'danger' as const };
  if (s === 'running') return { text: t(key), type: 'warning' as const };
  return { text: t(key), type: 'info' as const };
}
function conversationText(row: ChannelMessageItem): string {
  const name = String(row.conversationName || '').trim();
  const cid = String(row.conversationId || '').trim();
  if (name && cid && name !== cid) return `${row.userId || '-'} / ${name} (${cid})`;
  return `${row.userId || '-'} / ${name || cid || '-'}`;
}
function sessionHref(sessionId: string): string {
  const sid = String(sessionId || '').trim();
  if (!sid) return '';
  const base = `${window.location.pathname || '/'}`;
  return `${base}?sessionid=${encodeURIComponent(sid)}`;
}
function openSession(sessionId: string) {
  const sid = String(sessionId || '').trim();
  if (!sid) return;
  window.dispatchEvent(new CustomEvent('df-open-session', { detail: { sessionId: sid } }));
}
async function toggleJsSkill() {
  if (jsSkillOpen.value) { jsSkillOpen.value = false; return; }
  jsSkillOpen.value = true;
  jsSkillLoading.value = true;
  jsSkillError.value = '';
  try {
    const r = await api.jsSkill();
    jsSkillContent.value = String(r?.content || '');
  } catch (e: any) {
    jsSkillError.value = String(e?.message || e);
  } finally {
    jsSkillLoading.value = false;
  }
}

async function refreshMessages() {
  try { await api.loadMessages(messageFilterChannel.value || '', 200); } catch { /* ignore */ }
}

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
      chat: [] as { id: string; role: 'user' | 'assistant'; text: string; status?: 'ok' | 'failed'; elapsedMs?: number; ts: number }[],
      sessionId: '',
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
  sim.sessionId = '';
  sim.elapsedMs = null;
  sim.text = '';
  const userId = String(sim.userId || '').trim();
  const conversationId = String(sim.conversationId || '').trim();
  const t0 = Date.now();
  sim.chat.push({ id: `u-${t0}`, role: 'user', text, ts: t0 });
  void scrollChatToBottom(id);
  try {
    if (id === 'js') {
      const r = await api.jsMessage({ text, userId, conversationId });
      const reply = String(r?.reply ?? '');
      const status = r?.status === 'ok' ? 'ok' : 'failed';
      sim.replies = [reply];
      sim.chat.push({ id: `a-${Date.now()}`, role: 'assistant', text: reply, status, elapsedMs: Date.now() - t0, ts: Date.now() });
    } else {
      const r = await api.simulate({ channel: id, userId, conversationId, text, forward: sim.forward !== false });
      sim.replies = Array.isArray(r?.replies) ? r.replies.map((x: any) => String(x?.text ?? x)) : [];
      sim.sessionId = String(r?.sessionId || '');
      sim.elapsedMs = Number(r?.elapsedMs) || 0;
      sim.chat.push({
        id: `a-${Date.now()}`, role: 'assistant',
        text: sim.replies.join('\n') || t('channels.bot.reply_empty'),
        status: 'ok', elapsedMs: sim.elapsedMs, ts: Date.now(),
      });
    }
    void refreshMessages();
  } catch (e: any) {
    sim.error = String(e?.message || e);
    sim.chat.push({ id: `e-${Date.now()}`, role: 'assistant', text: sim.error, status: 'failed', elapsedMs: Date.now() - t0, ts: Date.now() });
  } finally {
    sim.busy = false;
    void scrollChatToBottom(id);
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
  const mail = (form.value?.channels || []).find((ch: any) => String(ch?.id || '').toLowerCase() === 'email');
  if (mail) {
    const prov = mailProviderOf(mail);
    mail.config.provider = prov;
    const legacyHas = !!mail.secretsSet?.authCode;
    const legacyProv = String(mail.config.legacyProvider || '').toLowerCase();
    if (legacyHas && !mail.config[`${prov}AuthCode`] && (!legacyProv || legacyProv === prov)) {
      if (!mail.config.legacyProvider) mail.config.legacyProvider = prov;
      if (!mail.secretsSet[`${prov}AuthCode`]) mail.secretsSet[`${prov}AuthCode`] = true;
    }
    if (!mail.config[`${prov}Mailbox`] && mail.config.mailbox) mail.config[`${prov}Mailbox`] = String(mail.config.mailbox);
    for (const p of MAIL_PROVIDERS) {
      if (mail.config[`${p.id}Mailbox`] == null) mail.config[`${p.id}Mailbox`] = '';
      if (mail.config[`${p.id}AuthCode`] == null) mail.config[`${p.id}AuthCode`] = '';
      if (mail.secretsSet[`${p.id}AuthCode`] == null) mail.secretsSet[`${p.id}AuthCode`] = false;
    }
    if (!mailTabInit || !MAIL_PROVIDERS.some((p) => p.id === mailTab.value)) { mailTab.value = prov; mailTabInit = true; }
  }
  for (const ch of c.channels || []) {
    const sim = ensureSimForm(ch.id);
    if (!sim) continue;
    const bound = (c.conversations || []).find((x) => x.channel === ch.id && x.conversationId)
      || (c.conversationSessions || []).find((s) => s.channel === ch.id && s.conversationId);
    if (bound && (!sim.conversationId || String(sim.conversationId).startsWith(`sim-${ch.id}`))) {
      sim.conversationId = bound.conversationId;
    }
  }
  const texts: Record<string, string> = {};
  for (const ch of c.channels || []) {
    if (!ch.configJson) continue;
    try { texts[ch.id] = JSON.stringify(ch.config || {}, null, 2); } catch { texts[ch.id] = '{}'; }
  }
  configJsonTexts.value = texts;
  const ids = (c.channels || []).map((ch) => ch.id).filter((id) => !MAIL_CHANNEL_IDS.has(String(id || '').toLowerCase()));
  if (!activeChannelId.value || !ids.includes(activeChannelId.value)) activeChannelId.value = ids[0] || '';
}

onMounted(async () => {
  try { await Promise.all([api.load(), loadAgents(), loadProjects(), refreshMessages()]); syncForm(); } catch (e: any) { msg.value = String(e?.message || e); }
  msgTimer = setInterval(() => { void refreshMessages(); void api.loadStatus(); }, 5000);
});
onUnmounted(() => { if (msgTimer) { clearInterval(msgTimer); msgTimer = null; } });
watch(activeChannelId, (id) => {
  if (!messageFilterAll.value) messageFilterChannel.value = id || '';
  else void refreshMessages();
});
watch(messageFilterChannel, (v) => {
  messageFilterAll.value = !v;
  void refreshMessages();
});

function channelConversations(channelId: string) {
  return (form.value?.conversations || []).filter((row: any) => row.channel === channelId);
}

function addConversationRow(channelId: string) {
  if (!form.value) return;
  form.value.conversations.push({ channel: channelId, conversationId: '', workDir: '', observed: false });
}

function removeConversationRow(row: any) {
  if (!form.value) return;
  const i = form.value.conversations.indexOf(row);
  if (i >= 0) form.value.conversations.splice(i, 1);
}

function dirBaseName(p: string): string {
  const s = String(p || '').replace(/[\\/]+$/, '');
  return s.split(/[\\/]/).pop() || s;
}
function workDirOptions(current: string) {
  const cur = String(current || '').trim();
  const list = projects.value.map((p) => ({ value: p.root, label: dirBaseName(p.root), title: p.root }));
  if (cur && !list.some((x) => x.value === cur)) {
    list.unshift({ value: cur, label: dirBaseName(cur), title: cur });
  }
  return list;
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
function channelTabState(id: string): '' | 'running' | 'error' {
  const s = (status.value as any)?.channels?.[id];
  if (!s) return '';
  if (s.error) return 'error';
  if (s.running) return 'running';
  if (s.enabled && s.implemented !== false) return 'running';
  return '';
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
function onChannelFieldChange(ch: any, field: any) {
  // 切换服务商时清掉自定义主机/端口覆盖，避免沿用上一个服务商的默认值
  if (!field || field.key !== 'provider' || !ch || !ch.config) return;
  for (const k of ['smtpHost', 'smtpPort', 'imapHost', 'imapPort']) {
    if (k in ch.config) ch.config[k] = '';
  }
}
function channelTestConfig(ch: any): Record<string, any> {
  const out: Record<string, any> = {};
  for (const field of ch.fields || []) {
    const val = ch.config ? ch.config[field.key] : '';
    if (field.secret) {
      const s = String(val ?? '');
      if (s) out[field.key] = s;
    } else {
      out[field.key] = typeof val === 'string' ? val.trim() : val;
    }
  }
  return out;
}
async function runInterfaceTest(ch: any) {
  const id = String(ch?.id || '');
  if (!id || ifaceBusy.value[id]) return;
  ifaceBusy.value = { ...ifaceBusy.value, [id]: true };
  try {
    const r = await api.testInterface({ channel: id, config: channelTestConfig(ch) });
    ifaceResults.value = { ...ifaceResults.value, [id]: r };
  } catch (e: any) {
    ifaceResults.value = { ...ifaceResults.value, [id]: { ok: false, code: 'error', error: String(e?.message || e) } };
  } finally {
    ifaceBusy.value = { ...ifaceBusy.value, [id]: false };
  }
}
function ifaceErrorText(r: any): string {
  const code = String(r?.code || '');
  if (code === 'missing_config') return t('channels.iface_test.err_missing');
  if (code === 'unsupported') return t('channels.iface_test.err_unsupported');
  const raw = String(r?.error || '');
  return raw ? t('channels.iface_test.err_generic', { msg: raw }) : '';
}
function ifaceCheckText(c: any): string {
  const name = String(c?.name || '');
  if (c?.ok) {
    return name === 'get'
      ? t('channels.iface_test.get_ok', { count: Number(c?.count) || 0 })
      : t('channels.iface_test.send_ok');
  }
  const err = String(c?.error || '');
  if (err === 'missing_url') return t('channels.iface_test.err_missing');
  if (err.startsWith('http_')) return t('channels.iface_test.err_http', { status: err.slice(5) });
  if (err === 'invalid_json') return t('channels.iface_test.err_json');
  if (err === 'invalid_shape') return t('channels.iface_test.err_shape');
  if (err === 'invalid_messages') return t('channels.iface_test.err_messages', { count: Number(c?.invalid) || 0 });
  return err ? t('channels.iface_test.err_generic', { msg: err }) : '';
}
</script>

<template>
  <div class="channels-view">
    <div class="cv-head">
      <div class="cv-title">{{ $t('channels.title') }}<span v-if="instanceInfo" class="cv-instance">{{ instanceInfo }}</span></div>
      <div class="cv-actions">
        <el-button size="small" :loading="busy" @click="doAction('reload')">{{ $t('channels.reload') }}</el-button>
        <el-button size="small" :loading="busy" @click="doAction('start')">{{ $t('channels.start') }}</el-button>
        <el-button size="small" :loading="busy" @click="doAction('stop')">{{ $t('channels.stop') }}</el-button>
        <el-button size="small" type="primary" :loading="busy" @click="saveAll">{{ $t('common.save') }}</el-button>
      </div>
    </div>
    <div v-if="msg" class="cv-msg">{{ msg }}</div>
    <div class="cv-hint cv-skill-hint">{{ $t('channels.skill_paths_hint', { jsSkill: JS_SKILL_PATH, queueSkill: QUEUE_SKILL_PATH, mailSkill: MAIL_SKILL_PATH }) }}</div>
    <div class="cv-body">
      <section v-if="form" class="cv-card">
        <div class="cv-card-title">{{ $t('channels.workdir.title') }}</div>
        <el-form label-position="top" size="small">
          <el-form-item :label="$t('channels.workdir.label')">
            <div class="cv-pick-row">
              <el-select
                v-model="form.workDir"
                filterable
                allow-create
                default-first-option
                clearable
                :placeholder="$t('channels.workdir.placeholder')"
                :title="form.workDir"
              >
                <el-option v-for="p in workDirOptions(form.workDir)" :key="`${p.value}|${p.label}`" :label="p.label" :value="p.value" :title="p.title" />
              </el-select>
              <el-button size="small" @click="pickWorkDir()">{{ $t('channels.workdir.browse') }}</el-button>
            </div>
          </el-form-item>
          <el-form-item :label="$t('channels.default_agent.label')">
            <el-select
              v-model="form.defaultAgent"
              class="cv-agent-select"
              clearable
              filterable
              :placeholder="$t('channels.default_agent.placeholder')"
            >
              <el-option v-for="a in agents" :key="a.id" :label="a.name || a.id" :value="a.id" />
            </el-select>
          </el-form-item>
        </el-form>
      </section>
      <section v-if="imChannels.length" class="cv-card cv-channel-card">
        <el-tabs v-model="activeChannelId" class="cv-tabs">
          <el-tab-pane v-for="ch in imChannels" :key="ch.id" :name="ch.id">
            <template #label>
              <span class="cv-tab-label" :title="statusTag(status?.channels?.[ch.id]).text">
                <span v-if="channelTabState(ch.id)" class="cv-tab-dot" :class="channelTabState(ch.id)"></span>
                <span>{{ pickText(ch.title, ch.titleKey) || ch.id }}</span>
              </span>
            </template>
            <div class="cv-row">
              <span class="cv-label">{{ $t('channels.enabled') }}</span>
              <el-switch v-model="ch.enabled" />
              <el-tag size="small" :type="statusTag(status?.channels?.[ch.id]).type" class="cv-tag">{{ statusTag(status?.channels?.[ch.id]).text }}</el-tag>
            </div>
            <el-form label-position="top" size="small">
              <el-form-item v-for="field in (ch.fields || [])" :key="field.key" :label="pickText(field.label, field.labelKey)">
                <el-select
                  v-if="field.options && field.options.length"
                  v-model="ch.config[field.key]"
                  class="cv-field-select"
                  :data-field="field.dataField || undefined"
                  :placeholder="fieldPlaceholder(ch, field)"
                  @change="onChannelFieldChange(ch, field)"
                >
                  <el-option
                    v-for="opt in field.options"
                    :key="opt.value"
                    :label="pickText(opt.label) || opt.value"
                    :value="opt.value"
                  />
                </el-select>
                <el-input
                  v-else
                  v-model="ch.config[field.key]"
                  :type="field.secret ? 'password' : 'text'"
                  :show-password="!!field.secret"
                  :data-field="field.dataField || undefined"
                  :placeholder="fieldPlaceholder(ch, field)"
                />
                <pre v-if="field.example" class="cv-field-example">{{ pickText(field.example) }}</pre>
              </el-form-item>
              <el-form-item v-if="ch.configJson" :label="pickText(ch.configJsonLabel, ch.configJsonLabelKey)">
                <el-input v-model="configJsonTexts[ch.id]" type="textarea" :rows="3" :data-field="`${ch.id}-config`" />
              </el-form-item>
            </el-form>
            <div class="cv-hint" v-if="ch.id === 'js'">{{ $t('channels.sim.js_hint') }}</div>
            <div class="cv-hint" :class="{ 'cv-mono-hint': String(pickText(ch.hint, ch.hintKey)).includes('\n') }" v-else-if="ch.hint || ch.hintKey">{{ pickText(ch.hint, ch.hintKey) }}</div>
            <div v-if="ch.id === 'js'" class="cv-js-skill">
              <div>
                <el-button size="small" :loading="jsSkillLoading" @click="toggleJsSkill">
                  {{ jsSkillOpen ? $t('channels.js.skill_hide') : $t('channels.js.skill_show') }}
                </el-button>
              </div>
              <div v-if="jsSkillOpen" class="cv-js-skill-body">
                <div class="cv-hint cv-skill-hint">{{ JS_SKILL_PATH }}</div>
                <div v-if="jsSkillError" class="cv-msg">{{ jsSkillError }}</div>
                <div v-else class="cv-md" v-html="renderMd(jsSkillContent)"></div>
              </div>
            </div>
            <div class="cv-hint" v-if="ch.meta?.envOverride">{{ $t('channels.env_override') }}</div>
            <div v-if="ch.hasTest" class="cv-iface-test">
              <div class="cv-card-head">
                <div class="cv-card-title">{{ $t('channels.iface_test.title') }}</div>
                <el-button size="small" :loading="!!ifaceBusy[ch.id]" @click="runInterfaceTest(ch)">{{ $t('channels.iface_test.run') }}</el-button>
              </div>
              <div class="cv-hint">{{ $t('channels.iface_test.hint') }}</div>
              <div v-if="ifaceResults[ch.id]" class="cv-iface-result">
                <div class="cv-iface-row">
                  <el-tag size="small" :type="ifaceResults[ch.id].ok ? 'success' : 'danger'">{{ ifaceResults[ch.id].ok ? $t('channels.iface_test.pass') : $t('channels.iface_test.fail') }}</el-tag>
                  <span class="cv-hint">{{ ifaceErrorText(ifaceResults[ch.id]) }}</span>
                </div>
                <div v-for="c in (ifaceResults[ch.id].checks || [])" :key="c.name" class="cv-iface-row">
                  <el-tag size="small" :type="c.ok ? 'success' : 'danger'">{{ c.ok ? $t('channels.iface_test.ok') : $t('channels.iface_test.bad') }}</el-tag>
                  <span>{{ c.name === 'get' ? $t('channels.iface_test.get') : $t('channels.iface_test.send') }}</span>
                  <span class="cv-hint">{{ ifaceCheckText(c) }}</span>
                </div>
              </div>
            </div>
            <div v-if="ch.id !== 'js'" class="cv-conv-block">
              <div class="cv-card-title">{{ $t('channels.conversations.title') }}</div>
              <div class="cv-hint">{{ $t('channels.conversations.hint') }}</div>
              <el-table :data="channelConversations(ch.id)" size="small" border max-height="260">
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
                        <el-option v-for="p in workDirOptions(row.workDir)" :key="`${p.value}|${p.label}`" :label="p.label" :value="p.value" :title="p.title" />
                      </el-select>
                      <el-button size="small" @click="pickWorkDir(row)">{{ $t('channels.workdir.browse') }}</el-button>
                    </div>
                  </template>
                </el-table-column>
                <el-table-column width="90">
                  <template #default="{ row }">
                    <el-button size="small" link type="danger" @click="removeConversationRow(row)">{{ $t('channels.conversations.remove') }}</el-button>
                  </template>
                </el-table-column>
                <template #empty>
                  <div class="cv-hint">{{ $t('channels.conversations.empty') }}</div>
                </template>
              </el-table>
              <el-button class="cv-add" size="small" @click="addConversationRow(ch.id)">{{ $t('channels.conversations.add') }}</el-button>
            </div>
            <div v-if="simForms[ch.id]" class="cv-sim">
              <div class="cv-card-head">
                <div class="cv-card-title">{{ $t('channels.sim.chat_title') }}</div>
                <el-button size="small" link @click="clearChat(ch.id)">{{ $t('channels.sim.clear') }}</el-button>
              </div>
              <div v-if="ch.id !== 'js'" class="cv-hint">{{ $t('channels.sim.hint') }}</div>
              <div class="cv-chat" :ref="(el) => setChatEl(ch.id, el)">
                <div v-for="m in simForms[ch.id].chat" :key="m.id" class="cv-chat-row" :class="m.role">
                  <div class="cv-bubble">
                    <div v-if="m.role === 'assistant'" class="cv-bubble-meta">
                      <el-tag v-if="m.status" size="small" :type="m.status === 'ok' ? 'success' : 'danger'">
                        {{ m.status === 'ok' ? $t('channels.sim.status_ok') : $t('channels.sim.status_failed') }}
                      </el-tag>
                      <span v-if="m.elapsedMs != null" class="cv-hint">{{ $t('channels.sim.elapsed', { ms: m.elapsedMs }) }}</span>
                    </div>
                    <div v-if="m.role === 'assistant'" class="cv-md" v-html="renderMd(m.text)"></div>
                    <div v-else class="cv-bubble-text">{{ m.text }}</div>
                  </div>
                </div>
                <div v-if="simForms[ch.id].busy" class="cv-chat-row assistant">
                  <div class="cv-bubble cv-bubble-pending">{{ $t('channels.sim.pending') }}</div>
                </div>
                <div v-if="!simForms[ch.id].chat.length && !simForms[ch.id].busy" class="cv-hint">{{ $t('channels.sim.chat_empty') }}</div>
              </div>
              <el-collapse v-if="ch.id === 'js'" class="cv-sim-advanced">
                <el-collapse-item :title="$t('channels.sim.advanced')" name="advanced">
                  <div class="cv-sim-params">
                    <el-input v-model="simForms[ch.id].userId" size="small" :placeholder="$t('channels.sim.user_id')" />
                    <el-input v-model="simForms[ch.id].conversationId" size="small" :placeholder="$t('channels.sim.conversation_id')" />
                  </div>
                </el-collapse-item>
              </el-collapse>
              <div v-else class="cv-sim-params">
                <div class="cv-sim-param">
                  <div class="cv-hint">{{ $t('channels.sim.user_id') }}</div>
                  <el-input v-model="simForms[ch.id].userId" size="small" :placeholder="$t('channels.sim.user_id_ph')" />
                </div>
                <div class="cv-sim-param">
                  <div class="cv-hint">{{ $t('channels.sim.conversation_id') }}</div>
                  <el-input v-model="simForms[ch.id].conversationId" size="small" :placeholder="$t('channels.sim.conversation_id_ph')" />
                </div>
              </div>
              <div class="cv-chat-input">
                <el-input v-model="simForms[ch.id].text" type="textarea" :rows="2" :placeholder="$t('channels.sim.text_ph')" @keydown="onSimKey($event, ch.id)" />
                <el-button size="small" type="primary" :loading="simForms[ch.id].busy" :disabled="!simForms[ch.id].text.trim()" @click="runSimulate(ch.id)">
                  {{ $t('channels.sim.send') }}
                </el-button>
              </div>
              <div class="cv-sim-actions">
                <el-checkbox v-if="ch.id !== 'js'" v-model="simForms[ch.id].forward" size="small">{{ $t('channels.sim.forward') }}</el-checkbox>
                <span v-if="simForms[ch.id].elapsedMs != null" class="cv-hint">{{ $t('channels.sim.elapsed', { ms: simForms[ch.id].elapsedMs }) }}</span>
              </div>
              <div v-if="simForms[ch.id].error" class="cv-msg">{{ simForms[ch.id].error }}</div>
              <div v-if="simForms[ch.id].sessionId" class="cv-hint cv-sim-session">
                <span>{{ $t('channels.messages.col.session') }}:</span>
                <a
                  class="cv-session-link"
                  :href="sessionHref(simForms[ch.id].sessionId)"
                  :title="sessionHref(simForms[ch.id].sessionId)"
                  target="_blank"
                  rel="noopener"
                  @click.prevent="openSession(simForms[ch.id].sessionId)"
                >{{ simForms[ch.id].sessionId }}</a>
              </div>
            </div>
          </el-tab-pane>
        </el-tabs>
      </section>

      <section v-if="mailChannel" class="cv-card cv-mail-card">
        <div class="cv-card-title">{{ $t('channels.rich_mail.title') }}</div>
        <div class="cv-hint">{{ $t('channels.rich_mail.hint') }}</div>
        <div class="cv-row">
          <span class="cv-label">{{ $t('channels.enabled') }}</span>
          <el-switch v-model="mailChannel.enabled" />
          <el-tag size="small" :type="statusTag(status?.channels?.[mailChannel.id]).type" class="cv-tag">{{ statusTag(status?.channels?.[mailChannel.id]).text }}</el-tag>
        </div>
        <div class="cv-mail-tabs">
          <button
            v-for="p in MAIL_PROVIDERS"
            :key="p.id"
            type="button"
            class="cv-mail-tab"
            :class="{ on: mailTab === p.id }"
            :data-mail-tab="p.id"
            @click="mailTab = p.id"
          >{{ $t(p.labelKey) }}</button>
        </div>
        <div v-for="p in MAIL_PROVIDERS" :key="p.id" v-show="mailTab === p.id" class="cv-mail-pane">
          <div class="cv-row cv-mail-default-row">
            <label class="cv-mail-default">
              <input
                type="radio"
                name="df-mail-default-provider"
                :value="p.id"
                :checked="mailChannel.config.provider === p.id"
                @change="setDefaultMailProvider(mailChannel, p.id)"
              />
              <span>{{ $t('channels.mail.default') }}</span>
            </label>
            <el-tag v-if="mailChannel.config.provider === p.id" size="small" type="success">{{ $t('channels.mail.default_badge') }}</el-tag>
          </div>
          <el-form label-position="top" size="small">
            <el-form-item :label="$t('channels.mail.mailbox')">
              <el-input
                v-model="mailChannel.config[`${p.id}Mailbox`]"
                :data-field="`email-${p.id}-mailbox`"
                :placeholder="`you@${p.id === 'qq' ? 'qq.com' : p.id + '.com'}`"
              />
            </el-form-item>
            <el-form-item :label="$t('channels.mail.auth_code')">
              <el-input
                v-model="mailChannel.config[`${p.id}AuthCode`]"
                type="password"
                show-password
                :data-field="`email-${p.id}-auth-code`"
                :placeholder="mailAuthPlaceholder(mailChannel, p.id)"
              />
            </el-form-item>
          </el-form>
        </div>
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

      <section class="cv-card">
        <div class="cv-card-head">
          <div class="cv-card-title">{{ $t('channels.messages.title') }}</div>
          <div class="cv-msg-actions">
            <span class="cv-label">{{ $t('channels.messages.filter_channel') }}</span>
            <el-select v-model="messageFilterChannel" size="small" clearable class="cv-msg-filter-select">
              <el-option :label="$t('channels.messages.filter_all')" value="" />
              <el-option v-for="ch in (form?.channels || [])" :key="ch.id" :label="pickText(ch.title, ch.titleKey) || ch.id" :value="ch.id" />
            </el-select>
            <el-button size="small" @click="refreshMessages">{{ $t('channels.messages.refresh') }}</el-button>
          </div>
        </div>
        <el-table :data="messages" size="small" border stripe max-height="420" class="cv-msg-table">
          <el-table-column :label="$t('channels.messages.col.channel')" width="110">
            <template #default="{ row }">
              <span>{{ row.channel }}</span>
              <el-tag v-if="row.simulated" size="small" type="warning" class="cv-sim-tag">{{ $t('channels.messages.sim_tag') }}</el-tag>
            </template>
          </el-table-column>
          <el-table-column :label="$t('channels.messages.col.status')" width="86">
            <template #default="{ row }">
              <el-tag size="small" :type="msgStatusTag(row.status).type">{{ msgStatusTag(row.status).text }}</el-tag>
            </template>
          </el-table-column>
          <el-table-column :label="$t('channels.messages.col.from')" min-width="200">
            <template #default="{ row }">
              <div class="cv-msg-cell" :title="conversationText(row)">{{ conversationText(row) }}</div>
            </template>
          </el-table-column>
          <el-table-column :label="$t('channels.messages.col.question')" min-width="260">
            <template #default="{ row }">
              <div class="cv-msg-cell" :title="row.question">{{ row.question }}</div>
            </template>
          </el-table-column>
          <el-table-column :label="$t('channels.messages.col.answer')" min-width="320">
            <template #default="{ row }">
              <div class="cv-msg-cell" :title="row.answer">{{ row.answer }}</div>
            </template>
          </el-table-column>
          <el-table-column :label="$t('channels.messages.col.received')" width="165">
            <template #default="{ row }">{{ formatTime(row.receivedAt) }}</template>
          </el-table-column>
          <el-table-column :label="$t('channels.messages.col.replied')" width="165">
            <template #default="{ row }">{{ formatTime(row.repliedAt) }}</template>
          </el-table-column>
          <el-table-column :label="$t('channels.messages.col.session')" min-width="200">
            <template #default="{ row }">
              <a
                v-if="row.sessionId"
                class="cv-session-link"
                :href="sessionHref(row.sessionId)"
                :title="sessionHref(row.sessionId)"
                target="_blank"
                rel="noopener"
                @click.prevent="openSession(row.sessionId)"
              >{{ row.sessionId }}</a>
              <span v-else class="cv-hint">{{ $t('channels.messages.session_none') }}</span>
            </template>
          </el-table-column>
          <template #empty>
            <div class="cv-hint">{{ $t('channels.messages.empty') }}</div>
          </template>
        </el-table>
      </section>
    </div>
  </div>
</template>

<style scoped>
.channels-view { height: 100%; overflow: auto; padding: 10px 14px 24px; box-sizing: border-box; display: flex; flex-direction: column; gap: 10px; }
.cv-head { display: flex; align-items: center; justify-content: space-between; gap: 10px; }
.cv-title { font-size: 14px; font-weight: 700; color: var(--tx1); }
.cv-instance { margin-left: 8px; font-size: 12px; font-weight: 400; color: var(--tx4); font-family: ui-monospace, Consolas, monospace; }
.cv-actions { display: flex; gap: 6px; flex-wrap: wrap; }
.cv-msg { color: var(--err); font-size: 12px; }
.cv-body { display: flex; flex-direction: column; gap: 12px; }
.cv-card { border: 1px solid var(--bd); border-radius: 8px; padding: 10px 12px; background: var(--bg2); display: flex; flex-direction: column; gap: 8px; }
.cv-card-title { font-weight: 700; color: var(--tx1); font-size: 13px; }
.cv-card-head { display: flex; align-items: center; justify-content: space-between; gap: 8px; }
.cv-msg-actions { display: flex; align-items: center; gap: 8px; }
.cv-msg-filter-select { width: 160px; }
.cv-msg-table :deep(.el-table__cell) { vertical-align: top; }
.cv-msg-cell { white-space: pre-wrap; word-break: break-word; line-height: 1.45; max-height: 140px; overflow: auto; }
.cv-session-link { color: var(--ac2); font-family: ui-monospace, Consolas, monospace; font-size: 12px; text-decoration: underline; word-break: break-all; }
.cv-sim-tag { margin-left: 4px; }
.cv-sim-session { display: flex; align-items: center; gap: 6px; }
.cv-channel-card { gap: 0; }
.cv-tabs :deep(.el-tabs__header) { margin-bottom: 8px; }
.cv-tab-label { display: inline-flex; align-items: center; gap: 6px; font-weight: 600; }
.cv-tab-dot { width: 8px; height: 8px; border-radius: 50%; background: var(--bd); flex: none; }
.cv-tab-dot.running { background: #22c55e; animation: cv-breathe 1.8s ease-in-out infinite; }
.cv-tab-dot.error { background: #ef4444; }
@keyframes cv-breathe {
  0%, 100% { transform: scale(0.85); opacity: 0.6; box-shadow: 0 0 0 0 rgba(34, 197, 94, 0.45); }
  50% { transform: scale(1.2); opacity: 1; box-shadow: 0 0 6px 2px rgba(34, 197, 94, 0.55); }
}
.cv-row { display: flex; align-items: center; gap: 8px; }
.cv-label { color: var(--tx4); font-size: 12px; }
.cv-tag { margin-left: 4px; }
.cv-hint { color: var(--tx4); font-size: 12px; line-height: 1.5; white-space: pre-wrap; }
.cv-mono-hint { font-family: ui-monospace, Consolas, monospace; word-break: break-all; }
.cv-js-skill { margin: 6px 0; display: flex; flex-direction: column; gap: 6px; }
.cv-js-skill-body { border: 1px solid var(--bd); border-radius: 6px; padding: 8px; background: var(--bg3); display: flex; flex-direction: column; gap: 6px; }
.cv-field-example { margin: 6px 0 0; padding: 6px 8px; background: var(--bg3); border: 1px solid var(--bd); border-radius: 6px; font-family: ui-monospace, Consolas, monospace; font-size: 12px; line-height: 1.5; white-space: pre-wrap; word-break: break-word; color: var(--tx2); }
.cv-field-select { width: 100%; max-width: 420px; }
.cv-add { align-self: flex-start; }
.cv-iface-test { margin-top: 12px; padding-top: 10px; border-top: 1px dashed var(--bd); display: flex; flex-direction: column; gap: 6px; }
.cv-iface-result { display: flex; flex-direction: column; gap: 4px; }
.cv-iface-row { display: flex; align-items: center; gap: 8px; flex-wrap: wrap; font-size: 12px; }
.cv-conv-block { margin-top: 12px; padding-top: 10px; border-top: 1px dashed var(--bd); display: flex; flex-direction: column; gap: 6px; }
.cv-pick-row { display: flex; align-items: center; gap: 6px; width: 100%; max-width: 420px; }
.cv-pick-row .el-select { flex: 1; min-width: 0; }
.cv-agent-select { width: 260px; max-width: 100%; }
.cv-sim { margin-top: 12px; padding-top: 10px; border-top: 1px dashed var(--bd); display: flex; flex-direction: column; gap: 6px; }
.cv-sim-actions { display: flex; align-items: center; gap: 8px; }
.cv-chat { display: flex; flex-direction: column; gap: 8px; max-height: 380px; overflow: auto; padding: 8px; background: var(--bg3); border: 1px solid var(--bd); border-radius: 6px; }
.cv-chat-row { display: flex; }
.cv-chat-row.user { justify-content: flex-end; }
.cv-bubble { max-width: 86%; border-radius: 10px; padding: 7px 10px; border: 1px solid var(--bd); background: var(--bg2); font-size: 12px; line-height: 1.55; word-break: break-word; }
.cv-chat-row.user .cv-bubble { background: var(--ac2); color: #fff; border-color: transparent; }
.cv-bubble-text { white-space: pre-wrap; }
.cv-bubble-meta { display: flex; align-items: center; gap: 6px; margin-bottom: 4px; }
.cv-bubble-pending { color: var(--tx4); }
.cv-sim-advanced { border: none; }
.cv-sim-advanced :deep(.el-collapse-item__header) { height: 28px; line-height: 28px; font-size: 12px; color: var(--tx4); }
.cv-sim-advanced :deep(.el-collapse-item__wrap) { border-bottom: none; }
.cv-sim-params { display: flex; gap: 8px; flex-wrap: wrap; }
.cv-sim-params .el-input { width: 220px; max-width: 100%; }
.cv-sim-param { display: flex; flex-direction: column; gap: 2px; flex: 0 1 220px; min-width: 0; }
.cv-sim-param .el-input { width: 100%; }
.cv-chat-input { display: flex; gap: 8px; align-items: flex-end; }
.cv-chat-input .el-textarea { flex: 1; min-width: 0; }
.cv-md { font-size: 12px; line-height: 1.6; color: var(--tx1); word-break: break-word; }
.cv-md :deep(p) { margin: 4px 0; }
.cv-md :deep(pre) { background: var(--bg4); border: 1px solid var(--bd); border-radius: 6px; padding: 8px; overflow: auto; }
.cv-md :deep(code) { font-family: ui-monospace, Consolas, monospace; font-size: 12px; }
.cv-md :deep(table) { border-collapse: collapse; }
.cv-md :deep(th), .cv-md :deep(td) { border: 1px solid var(--bd); padding: 4px 6px; }
.cv-md :deep(ul), .cv-md :deep(ol) { padding-left: 18px; margin: 4px 0; }
.cv-md :deep(h1), .cv-md :deep(h2), .cv-md :deep(h3), .cv-md :deep(h4) { font-size: 13px; margin: 8px 0 4px; }
.cv-md :deep(a) { color: var(--ac2); }
.cv-skill-hint { font-family: ui-monospace, Consolas, monospace; word-break: break-all; }
.cv-logs { max-height: 220px; overflow: auto; font-family: ui-monospace, Consolas, monospace; font-size: 12px; color: var(--tx2); display: flex; flex-direction: column; gap: 4px; }
.cv-log { display: flex; gap: 6px; word-break: break-all; }
.cv-log-time { color: var(--tx4); }
.cv-log-ch { color: var(--ac2); }
.cv-mail-tabs { display: flex; gap: 6px; border-bottom: 1px solid var(--bd); padding-bottom: 8px; }
.cv-mail-tab { background: var(--bg4); color: var(--tx3); border: 1px solid var(--bd); border-radius: 4px; padding: 5px 12px; font-size: 13px; cursor: pointer; }
.cv-mail-tab.on { background: var(--ac); border-color: var(--ac); color: var(--onac); font-weight: 600; }
.cv-mail-tab:hover:not(.on) { border-color: var(--ac2); color: var(--ac2); }
.cv-mail-pane { display: flex; flex-direction: column; gap: 8px; padding-top: 6px; }
.cv-mail-default-row { gap: 8px; }
.cv-mail-default { display: inline-flex; align-items: center; gap: 6px; font-size: 12px; color: var(--tx2); cursor: pointer; }
</style>
