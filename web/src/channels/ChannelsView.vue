<script setup lang="ts">
import { computed, nextTick, onMounted, onUnmounted, ref, watch } from 'vue';
import { ElMessage } from 'element-plus';
import { locale, t } from '../i18n';
import { useChannels, type ChannelMessageItem } from './useChannels';
import { pickFolderPath } from '../pickFolder';
import { renderRemoteMarkdown } from '../markdown';
import { requestSchedulerOpen } from '../scheduler/schedulerIntent';
import { copyText } from '../clipboard';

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
const SECRET_MASK = '******';
const secretEditing = ref<Record<string, boolean>>({});

const status = computed(() => api.config.value?.status);
const MAIL_CHANNEL_IDS = new Set(['email', 'outlook']);
const MAIL_PROVIDERS = [
  { id: 'welink', labelKey: 'channels.mail.welink_tab' },
  { id: 'qq', labelKey: 'channels.mail.qq' },
  { id: '163', labelKey: 'channels.mail.163' },
  { id: '126', labelKey: 'channels.mail.126' },
  { id: 'js', labelKey: 'channels.mail.js_email' },
];
const mailTab = ref('welink');
let mailTabInit = false;
const imChannels = computed(() => (form.value?.channels || []).filter((ch: any) => !MAIL_CHANNEL_IDS.has(String(ch?.id || '').toLowerCase())));
const mailChannel = computed(() => (form.value?.channels || []).find((ch: any) => String(ch?.id || '').toLowerCase() === 'email') || null);
function mailProviderOf(ch: any): string {
  const explicit = String(ch?.config?.provider || '').toLowerCase();
  if (explicit && explicit !== 'js' && explicit !== 'welink' && MAIL_PROVIDERS.some((p) => p.id === explicit)) return explicit;
  for (const p of MAIL_PROVIDERS) {
    if (p.id === 'js' || p.id === 'welink') continue;
    if (String(ch?.config?.[`${p.id}Mailbox`] || '').trim()) return p.id;
  }
  const mb = String(ch?.config?.mailbox || '').toLowerCase();
  if (/@(163|yeah)\.(com|net)$/.test(mb)) return '163';
  if (/@126\.com$/.test(mb)) return '126';
  return 'qq';
}
function mailAuthPlaceholder(ch: any, provider: string): string {
  return ch?.secretsSet?.[`${provider}AuthCode`] ? t('channels.secret_keep_ph') : '';
}
function isMailFlagOn(v: any): boolean {
  return v === true || v === 1 || v === 'true' || v === '1';
}
function mailActiveMethod(ch: any): string {
  const cfg = ch?.config || {};
  if (isMailFlagOn(cfg.jsEmail)) return 'js';
  if (String(cfg.sendVia || '').toLowerCase() === 'welink') return 'welink';
  return mailProviderOf(ch);
}
function setDefaultMailProvider(ch: any, provider: string) {
  if (!ch?.config) return;
  ch.config.jsEmail = false;
  ch.config.sendVia = 'smtp';
  ch.config.provider = provider;
}
function setMailSendVia(ch: any, via: string) {
  if (!ch?.config) return;
  ch.config.jsEmail = false;
  ch.config.sendVia = via === 'welink' ? 'welink' : 'smtp';
  if (ch.config.sendVia === 'welink') {
    ch.enabled = true;
    if (!ch.config.welinkCliPath) {
      const wl = (form.value?.channels || []).find((c: any) => String(c?.id || '').toLowerCase() === 'welink');
      ch.config.welinkCliPath = String(wl?.config?.cliPath || 'welink-cli');
    }
  }
}
function selectMailTab(ch: any, id: string) {
  mailTab.value = id;
  if (!ch?.config) return;
  if (id === 'welink') setMailSendVia(ch, 'welink');
  else if (id === 'js') ch.config.jsEmail = true;
  else if (id === 'qq' || id === '163' || id === '126') setDefaultMailProvider(ch, id);
}
function secretEditKey(chId: string, fieldKey: string): string {
  return `${String(chId || '')}:${String(fieldKey || '')}`;
}
function isSecretEditing(chId: string, fieldKey: string): boolean {
  return !!secretEditing.value[secretEditKey(chId, fieldKey)];
}
function setSecretEditing(chId: string, fieldKey: string, editing: boolean) {
  const key = secretEditKey(chId, fieldKey);
  if (editing) {
    secretEditing.value = { ...secretEditing.value, [key]: true };
    return;
  }
  if (!secretEditing.value[key]) return;
  const next = { ...secretEditing.value };
  delete next[key];
  secretEditing.value = next;
}
function selectSecretInput(e: any) {
  const el = (e?.target || e?.srcElement || null) as HTMLInputElement | null;
  if (!el || typeof el.select !== 'function') return;
  const select = () => { try { el.select(); } catch { /* ignore */ } };
  select();
  void nextTick(select);
}
function isSecretMaskValue(v: any): boolean {
  return String(v ?? '') === SECRET_MASK;
}
function secretInputType(ch: any, field: any): string {
  if (!field?.secret) return 'text';
  const masked = isSecretMaskValue(ch?.config?.[field.key]);
  return masked && !isSecretEditing(ch?.id, field?.key) ? 'text' : 'password';
}
function secretShowPassword(ch: any, field: any): boolean {
  if (!field?.secret) return false;
  const masked = isSecretMaskValue(ch?.config?.[field.key]);
  return !(masked && !isSecretEditing(ch?.id, field?.key));
}
function onSecretFocus(ch: any, field: any, e: any) {
  if (!field?.secret || !isSecretMaskValue(ch?.config?.[field?.key])) return;
  setSecretEditing(ch?.id, field.key, true);
  selectSecretInput(e);
}
function onSecretBlur(ch: any, field: any) {
  if (!field?.secret) return;
  const val = ch?.config?.[field.key];
  if (ch?.secretsSet?.[field.key] && (String(val ?? '') === '' || isSecretMaskValue(val))) {
    if (ch.config) ch.config[field.key] = SECRET_MASK;
  }
  setSecretEditing(ch?.id, field?.key, false);
}
function mailAuthValue(ch: any, provider: string): string {
  return String(ch?.config?.[`${provider}AuthCode`] ?? '');
}
function mailAuthInputType(ch: any, provider: string): string {
  const key = `${provider}AuthCode`;
  const masked = mailAuthValue(ch, provider) === SECRET_MASK;
  return masked && !isSecretEditing(ch?.id, key) ? 'text' : 'password';
}
function mailAuthShowPassword(ch: any, provider: string): boolean {
  const key = `${provider}AuthCode`;
  const masked = mailAuthValue(ch, provider) === SECRET_MASK;
  return !(masked && !isSecretEditing(ch?.id, key));
}
function onMailAuthFocus(ch: any, provider: string, e: any) {
  const key = `${provider}AuthCode`;
  if (!isSecretMaskValue(ch?.config?.[key])) return;
  setSecretEditing(ch?.id, key, true);
  selectSecretInput(e);
}
function onMailAuthBlur(ch: any, provider: string) {
  const key = `${provider}AuthCode`;
  const val = ch?.config?.[key];
  if (ch?.secretsSet?.[key] && (String(val ?? '') === '' || isSecretMaskValue(val))) {
    if (ch.config) ch.config[key] = SECRET_MASK;
  }
  setSecretEditing(ch?.id, key, false);
}
const messages = computed<ChannelMessageItem[]>(() => api.messages.value || []);
const messagePage = ref(1);
const messagePageSize = ref(20);
const messagePageCount = computed(() => Math.max(1, Math.ceil(messages.value.length / Math.max(1, Number(messagePageSize.value) || 20))));
const pagedMessages = computed<ChannelMessageItem[]>(() => {
  const size = Math.max(1, Number(messagePageSize.value) || 20);
  const maxPage = Math.max(1, Math.ceil(messages.value.length / size));
  const page = Math.min(Math.max(1, Number(messagePage.value) || 1), maxPage);
  const start = (page - 1) * size;
  return messages.value.slice(start, start + size);
});
function onMessageSizeChange() { messagePage.value = 1; }
watch(messages, () => {
  if (messagePage.value > messagePageCount.value) messagePage.value = messagePageCount.value;
});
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
function simChatStorageKey(id: string): string {
  return `df.channels.simChat.${String(id || '')}`;
}
function loadSimChat(id: string): any[] {
  try {
    const raw = localStorage.getItem(simChatStorageKey(id));
    if (!raw) return [];
    const arr = JSON.parse(raw);
    if (!Array.isArray(arr)) return [];
    return arr
      .filter((m: any) => m && typeof m === 'object' && (m.role === 'user' || m.role === 'assistant') && typeof m.text === 'string')
      .map((m: any) => ({ ...m, sending: false }))
      .slice(-200);
  } catch { return []; }
}
function saveSimChat(id: string, chat: any[]) {
  try {
    const keep = (Array.isArray(chat) ? chat : []).slice(-200).map((m: any) => ({
      id: String(m.id || ''),
      role: m.role === 'user' ? 'user' : 'assistant',
      text: String(m.text || '').slice(0, 8000),
      ...(m.status ? { status: m.status } : {}),
      ...(m.elapsedMs != null ? { elapsedMs: m.elapsedMs } : {}),
      ts: Number(m.ts) || 0,
      ...(m.failed ? { failed: true } : {}),
      ...(m.sent ? { sent: true } : {}),
      ...(m.sendError ? { sendError: String(m.sendError) } : {}),
    }));
    localStorage.setItem(simChatStorageKey(id), JSON.stringify(keep));
  } catch { /* ignore */ }
}
function persistChat(id: string) {
  const sim = ensureSimForm(id);
  if (sim) saveSimChat(id, sim.chat);
}
function clearChat(id: string) {
  const sim = ensureSimForm(id);
  if (!sim) return;
  sim.chat = [];
  sim.error = '';
  sim.elapsedMs = null;
  try { localStorage.removeItem(simChatStorageKey(id)); } catch { /* ignore */ }
}
function onSimKey(e: KeyboardEvent, id: string) {
  if (e.key !== 'Enter' || e.isComposing || e.keyCode === 229) return;
  // Enter 直接发送；Shift+Enter 换行（兼容原 Ctrl/Cmd+Enter 发送）
  if (e.shiftKey) return;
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
function openSession(sessionId: string, workflowPath = '') {
  const sid = String(sessionId || '').trim();
  if (!sid) return;
  const wf = String(workflowPath || '').trim();
  window.dispatchEvent(new CustomEvent('df-open-session', { detail: { sessionId: sid, ...(wf ? { workflowPath: wf } : {}) } }));
}

async function startNewSession(id: string) {
  const ch = String(id || '').trim();
  if (!ch) return;
  const sim = ensureSimForm(ch);
  if (!sim) return;
  const conversationId = ch === 'js' ? String(sim.conversationId || '').trim() : simTargetId(ch);
  const agentId = ch === 'js' ? '' : groupSettingValue(ch, 'agentId');
  try {
    if (conversationId) await api.clearSession({ channel: ch, conversationId, ...(agentId ? { agentId } : {}) });
  } catch (e: any) {
    sim.error = String(e?.message || e);
    return;
  }
  if (ch === 'js') {
    clearChat(ch);
  } else {
    sim.sessionId = '';
    sim.error = '';
    sim.elapsedMs = null;
    sim.pending = null;
    sim.localErrors = [];
    sim.resolvedResends = {};
  }
  ElMessage.success(t('channels.sim.new_session_done'));
  await Promise.allSettled([api.load(), refreshMessages()]);
  void scrollChatToBottom(ch);
}

const jsTasks = ref<any[]>([]);
const jsTasksLoading = ref(false);
const jsTaskPrompt = ref('');
const jsTaskWorkDir = ref('');
const jsTaskName = ref('');
const jsTaskSubmitting = ref(false);
const jsTaskError = ref('');
const jsTaskHint = ref('');
async function loadJsTasks() {
  jsTasksLoading.value = true;
  try {
    const r = await api.jsTasks();
    jsTasks.value = Array.isArray(r?.tasks) ? r.tasks : [];
  } catch { jsTasks.value = []; }
  finally { jsTasksLoading.value = false; }
}
function jsTaskWorkDirOptions(current: string) {
  const cur = String(current || '').trim();
  const list = projects.value.map((p) => ({ value: p.root, label: dirBaseName(p.root), title: p.root }));
  if (cur && !list.some((x) => x.value === cur)) list.unshift({ value: cur, label: dirBaseName(cur), title: cur });
  return list;
}
async function pickJsTaskWorkDir() {
  try {
    const p = await pickFolderPath('/api/projects/pick');
    if (p) jsTaskWorkDir.value = p;
  } catch (e: any) { jsTaskError.value = String(e?.message || e); }
}
async function addJsTask() {
  const prompt = String(jsTaskPrompt.value || '').trim();
  if (!prompt || jsTaskSubmitting.value) return;
  jsTaskSubmitting.value = true;
  jsTaskError.value = '';
  jsTaskHint.value = '';
  try {
    const r = await api.jsTaskCreate({
      prompt,
      workDir: String(jsTaskWorkDir.value || '').trim(),
      name: String(jsTaskName.value || '').trim() || undefined,
    });
    if (r?.status !== 'ok') throw new Error(String(r?.reply || 'failed'));
    jsTaskHint.value = String(r.reply || t('channels.js.task_created', { name: r.task?.name || '', id: r.task?.id || '' }));
    jsTaskPrompt.value = '';
    jsTaskName.value = '';
    await loadJsTasks();
  } catch (e: any) {
    jsTaskError.value = t('channels.js_task.failed', { msg: String(e?.message || e) });
  } finally { jsTaskSubmitting.value = false; }
}
function openJsTask(row: any) {
  if (!row) return;
  const taskId = String(row.id || '').trim();
  const jobId = String(row.lastJobId || '').trim();
  if (!taskId && !jobId) return;
  requestSchedulerOpen({ ...(taskId ? { taskId } : {}), ...(jobId ? { jobId } : {}) });
}
function jsTaskStatusKey(row: any): string {
  const map: Record<number, string> = {
    0: 'jobs.status.queued',
    1: 'jobs.status.success',
    2: 'jobs.status.failed',
    3: 'jobs.status.running',
    4: 'jobs.status.pending',
  };
  return map[Number(row?.lastJobStatus)] || '';
}
function jsTaskStatusType(row: any): 'info' | 'success' | 'danger' | 'warning' {
  const s = Number(row?.lastJobStatus);
  if (s === 1) return 'success';
  if (s === 2) return 'danger';
  if (s === 3) return 'warning';
  return 'info';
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
  try { await api.loadMessages(messageFilterChannel.value || '', 500); } catch { /* ignore */ }
  try { syncSelectedGroups(); } catch { /* ignore */ }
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
      conversationId: chId === 'js' ? `sim-${chId}-conv` : '',
      text: '',
      autoSend: true,
      busy: false,
      error: '',
      replies: [] as string[],
      chat: loadSimChat(chId) as { id: string; role: 'user' | 'assistant'; text: string; status?: 'ok' | 'failed'; elapsedMs?: number; ts: number; sending?: boolean; sent?: boolean; sendError?: string }[],
      pending: null as { convId: string; question: string; ts: number } | null,
      sendStates: {} as Record<string, { sending?: boolean; sent?: boolean; error?: string }>,
      localErrors: [] as { id: string; convId: string; question?: string; text: string; ts: number }[],
      resolvedResends: {} as Record<string, boolean>,
      sessionId: '',
      elapsedMs: null as number | null,
    };
  }
  return simForms.value[chId];
}

function isSimulatedConversation(x: any): boolean {
  if (!x || typeof x !== 'object') return false;
  if (x.simulated === true) return true;
  return String(x.conversationId || '').startsWith('sim-');
}

function defaultSimConversationId(channelId: string): string {
  return `sim-${channelId}-conv`;
}

function channelGroupList(channelId: string): { id: string; name: string; activity: number }[] {
  const cfg = api.config.value;
  const map = new Map<string, { id: string; name: string; activity: number }>();
  const put = (idRaw: any, nameRaw: any, activity: number) => {
    const id = String(idRaw || '').trim();
    if (!id) return;
    const prev = map.get(id);
    const nm = String(nameRaw || '').trim();
    map.set(id, {
      id,
      name: nm || prev?.name || id,
      activity: Math.max(Number(activity) || 0, prev?.activity || 0),
    });
  };
  for (const s of ((cfg?.conversationSessions || []) as any[])) {
    if (s.channel !== channelId || !s.conversationId) continue;
    if (isSimulatedConversation(s)) continue;
    put(s.conversationId, s.name, Number(s.updatedAt) || 0);
  }
  for (const m of (api.messages.value || [])) {
    if (m.channel !== channelId || !m.conversationId) continue;
    if (isSimulatedConversation(m)) continue;
    put(m.conversationId, m.conversationName, Number(m.receivedAt) || 0);
  }
  for (const c of (cfg?.conversations || [])) {
    if (c.channel !== channelId || !c.conversationId) continue;
    if (isSimulatedConversation(c)) continue;
    put(c.conversationId, '', 0);
  }
  const sim = ensureSimForm(channelId);
  const cur = String(sim?.conversationId || '').trim();
  if (cur && !map.has(cur)) put(cur, cur, 0);
  const list = [...map.values()].sort((a, b) => (b.activity - a.activity) || a.id.localeCompare(b.id));
  if (!list.length) {
    list.push({ id: defaultSimConversationId(channelId), name: t('channels.sim.local_group'), activity: 0 });
  }
  return list;
}

function maybeAutoSelectGroup(channelId: string) {
  if (channelId === 'js') return;
  const sim = ensureSimForm(channelId);
  if (!sim) return;
  const cur = String(sim.conversationId || '').trim();
  const groups = channelGroupList(channelId);
  const def = defaultSimConversationId(channelId);
  const realGroups = groups.filter((g) => !isSimulatedConversation({ conversationId: g.id }));
  if (!cur) {
    sim.conversationId = (realGroups[0] || groups[0])?.id || '';
    return;
  }
  if (cur === def && realGroups.length) {
    const hasCur = (api.messages.value || []).some((m: any) => m.channel === channelId && String(m.conversationId || '') === cur);
    if (!hasCur) sim.conversationId = realGroups[0].id;
  }
}

function syncSelectedGroups() {
  const ids = activeChannelId.value ? [activeChannelId.value] : Object.keys(simForms.value || {});
  for (const id of ids) {
    if (id === 'js') continue;
    maybeAutoSelectGroup(id);
    const sim = ensureSimForm(id);
    const rec = sim ? findLatestMessage(id, simTargetId(id)) : null;
    if (sim && rec && rec.sessionId) sim.sessionId = String(rec.sessionId);
  }
}

function simTargetId(channelId: string): string {
  if (channelId === 'js') return String(ensureSimForm(channelId)?.conversationId || '').trim();
  const sim = ensureSimForm(channelId);
  const cur = String(sim?.conversationId || '').trim();
  if (cur) return cur;
  const groups = channelGroupList(channelId);
  return groups[0]?.id || '';
}

function targetLabel(channelId: string): string {
  const id = simTargetId(channelId);
  if (!id) return '';
  const hit = channelGroupList(channelId).find((g) => g.id === id);
  return (hit && hit.name) || id;
}

function onGroupChange(channelId: string, value: any) {
  selectGroup(channelId, String(value ?? ''));
}

function selectGroup(channelId: string, convId: string) {
  const sim = ensureSimForm(channelId);
  if (!sim) return;
  const next = String(convId || '').trim();
  if (String(sim.conversationId || '') === next) return;
  sim.conversationId = next;
  sim.error = '';
  sim.elapsedMs = null;
  const rec = findLatestMessage(channelId, next);
  sim.sessionId = rec ? String(rec.sessionId || '') : '';
  void scrollChatToBottom(channelId);
}

function sendErrorText(e: any): string {
  const raw = String((e && e.message) || e || '');
  if (raw === 'local-only') return t('channels.sim.send_err_local');
  if (raw === 'channel-not-running') return t('channels.sim.send_err_not_running');
  if (raw === 'conversation-required') return t('channels.sim.no_target');
  if (raw === 'text-required') return t('channels.sim.error_required');
  return raw || t('channels.sim.send_failed');
}

function findLatestMessage(channelId: string, convId: string, question = '') {
  const list = (api.messages.value || [])
    .filter((m: any) => m.channel === channelId
      && String(m.conversationId || '') === String(convId || '')
      && (!question || String(m.question || '') === question))
    .slice()
    .sort((a: any, b: any) => (Number(b.receivedAt) || 0) - (Number(a.receivedAt) || 0));
  return list[0] || null;
}

function simSendState(channelId: string, convId: string, msgId: string) {
  const sim = ensureSimForm(channelId);
  if (!sim) return {};
  if (!sim.sendStates) sim.sendStates = {};
  const key = `${convId}::${msgId}`;
  if (!sim.sendStates[key]) sim.sendStates[key] = {};
  return sim.sendStates[key] as { sending?: boolean; sent?: boolean; error?: string };
}

async function sendAnswerToGroup(channelId: string, messageId: string, text: string) {
  const sim = ensureSimForm(channelId);
  if (!sim) return;
  const conversationId = simTargetId(channelId);
  const st = simSendState(channelId, conversationId, messageId);
  if (st.sending) return;
  if (!conversationId) {
    st.sent = false;
    st.error = t('channels.sim.no_target');
    return;
  }
  st.sending = true;
  st.error = '';
  try {
    await api.sendMessage({
      channel: channelId,
      conversationId,
      userId: String(sim.userId || '').trim() || undefined,
      text: String(text || ''),
    });
    st.sent = true;
  } catch (e: any) {
    st.sent = false;
    st.error = sendErrorText(e);
  } finally {
    st.sending = false;
  }
}

function simChatItems(channelId: string): any[] {
  const sim = ensureSimForm(channelId);
  if (!sim) return [];
  if (channelId === 'js') {
    const out = (sim.chat || []).map((m: any) => (m?.role === 'user' ? { ...m, resendKey: m.id } : m));
    if (sim.busy) out.push({ id: `pending-js`, role: 'assistant', text: t('channels.sim.pending'), pending: true, ts: Date.now() });
    return out;
  }
  const convId = simTargetId(channelId);
  const list = (api.messages.value || [])
    .filter((m: any) => m.channel === channelId && String(m.conversationId || '') === String(convId || ''))
    .slice()
    .sort((a: any, b: any) => (Number(a.receivedAt) || 0) - (Number(b.receivedAt) || 0));
  const out: any[] = [];
  const resolved = sim.resolvedResends || {};
  for (const m of list) {
    const resendKey = `${convId}::${m.id}`;
    const failed = m.status === 'failed' && !resolved[resendKey];
    out.push({ id: `${m.id}:q`, role: 'user', text: String(m.question || ''), ts: Number(m.receivedAt) || 0, failed, resendKey });
    const status = m.status === 'failed' ? 'failed' : (m.status === 'done' ? 'ok' : 'pending');
    const ans = String(m.answer || '');
    if (status === 'pending') {
      out.push({ id: `${m.id}:p`, role: 'assistant', text: t('channels.sim.pending'), pending: true, ts: Number(m.receivedAt) || 0 });
    } else {
      const elapsedMs = Number(m.repliedAt) && Number(m.receivedAt) ? Math.max(0, Number(m.repliedAt) - Number(m.receivedAt)) : null;
      const st = simSendState(channelId, convId, m.id);
      out.push({
        id: `${m.id}:a`, role: 'assistant', msgId: m.id,
        text: ans || (status === 'failed' ? t('channels.sim.status_failed') : t('channels.bot.reply_empty')),
        status, elapsedMs, ts: Number(m.repliedAt) || Number(m.receivedAt) || 0,
        sessionId: String(m.sessionId || ''),
        sent: st.sent === true, sending: st.sending === true, sendError: String(st.error || ''),
      });
    }
  }
  for (const err of (sim.localErrors || [])) {
    if (String(err.convId || '') !== String(convId || '')) continue;
    if (err.question) {
      const resendKey = `${convId}::${err.id}`;
      out.push({ id: `${err.id}:q`, role: 'user', text: err.question, ts: err.ts, failed: !resolved[resendKey], resendKey });
    }
    out.push({ id: err.id, role: 'assistant', text: err.text, status: 'failed', ts: err.ts });
  }
  if (sim.pending && String(sim.pending.convId || '') === String(convId || '')) {
    out.push({ id: `pending-q-${sim.pending.ts}`, role: 'user', text: sim.pending.question, ts: sim.pending.ts, optimistic: true });
    out.push({ id: `pending-a-${sim.pending.ts}`, role: 'assistant', text: t('channels.sim.pending'), pending: true, ts: sim.pending.ts });
  }
  return out;
}

async function resendQuestion(channelId: string, text: string, resendKey = '') {
  const sim = ensureSimForm(channelId);
  if (!sim || sim.busy) return;
  const question = String(text || '').trim();
  if (!question) return;
  sim.text = question;
  const ok = await runSimulate(channelId);
  if (!ok) return;
  if (channelId === 'js') {
    const item = (sim.chat || []).find((m: any) => m && m.id === resendKey);
    if (item) {
      item.failed = false;
      persistChat(channelId);
    }
  } else if (resendKey) {
    if (!sim.resolvedResends) sim.resolvedResends = {};
    sim.resolvedResends[resendKey] = true;
  }
}

async function runSimulate(id: string) {
  const sim = ensureSimForm(id);
  if (!sim || sim.busy) return false;
  const text = String(sim.text || '').trim();
  if (!text) { sim.error = t('channels.sim.error_required'); return false; }
  const userId = String(sim.userId || '').trim();
  const conversationId = id === 'js' ? String(sim.conversationId || '').trim() : simTargetId(id);
  const t0 = Date.now();
  sim.busy = true;
  sim.error = '';
  sim.replies = [];
  sim.sessionId = '';
  sim.elapsedMs = null;
  sim.text = '';
  let ok = false;
  if (id === 'js') {
    sim.chat.push({ id: `u-${t0}`, role: 'user', text, ts: t0 });
    persistChat(id);
  } else {
    sim.pending = { convId: conversationId, question: text, ts: t0 };
  }
  void scrollChatToBottom(id);
  try {
    if (id === 'js') {
      const r = await api.jsMessage({ text, userId, conversationId });
      const reply = String(r?.reply ?? '');
      const status = r?.status === 'ok' ? 'ok' : 'failed';
      sim.replies = [reply];
      const userItem = (sim.chat || []).find((m: any) => m && m.id === `u-${t0}`);
      if (userItem) userItem.failed = status === 'failed';
      sim.chat.push({ id: `a-${Date.now()}`, role: 'assistant', text: reply, status, elapsedMs: Date.now() - t0, ts: Date.now() });
      persistChat(id);
      ok = status === 'ok';
    } else {
      const r = await api.simulate({ channel: id, userId, conversationId, text, forward: false });
      sim.replies = Array.isArray(r?.replies) ? r.replies.map((x: any) => String(x?.text ?? x)) : [];
      sim.sessionId = String(r?.sessionId || '');
      sim.elapsedMs = Number(r?.elapsedMs) || 0;
      sim.pending = null;
      await refreshMessages();
      const rec = findLatestMessage(id, conversationId, text);
      ok = !(rec && rec.status === 'failed');
      const answer = sim.replies.join('\n');
      if (sim.autoSend && answer.trim()) {
        if (rec) await sendAnswerToGroup(id, rec.id, answer);
        else {
          try {
            await api.sendMessage({ channel: id, conversationId, userId: userId || undefined, text: answer });
          } catch (e: any) {
            if (!sim.localErrors) sim.localErrors = [];
            sim.localErrors.push({ id: `auto-e-${Date.now()}`, convId: conversationId, text: sendErrorText(e), ts: Date.now() });
          }
        }
      }
    }
  } catch (e: any) {
    sim.error = String(e?.message || e);
    ok = false;
    if (id === 'js') {
      const userItem = (sim.chat || []).find((m: any) => m && m.id === `u-${t0}`);
      if (userItem) userItem.failed = true;
      sim.chat.push({ id: `e-${Date.now()}`, role: 'assistant', text: sim.error, status: 'failed', elapsedMs: Date.now() - t0, ts: Date.now() });
      persistChat(id);
    } else {
      if (!sim.localErrors) sim.localErrors = [];
      sim.localErrors.push({ id: `e-${Date.now()}`, convId: conversationId, question: text, text: sim.error, ts: Date.now() });
    }
  } finally {
    sim.busy = false;
    sim.pending = null;
    if (id === 'js') persistChat(id);
    void scrollChatToBottom(id);
  }
  return ok;
}

function syncForm() {
  const c = api.config.value;
  if (!c) return;
  secretEditing.value = {};
  const configured = (c.conversations || []).map((x) => ({ ...x, agentId: x.agentId || '', observed: false }));
  const seen = new Set(configured.map((x) => `${x.channel}:${x.conversationId}`));
  const observed = (c.conversationSessions || [])
    .filter((s) => s.channel && s.conversationId && !seen.has(`${s.channel}:${s.conversationId}`))
    .map((s) => ({ channel: s.channel, conversationId: s.conversationId, workDir: '', agentId: '', observed: true }));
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
    if (!mailTabInit || !MAIL_PROVIDERS.some((p) => p.id === mailTab.value)) {
      mailTab.value = mailActiveMethod(mail);
      mailTabInit = true;
    }
  }
  for (const ch of form.value.channels || []) {
    for (const field of ch.fields || []) {
      if (field.secret && ch.secretsSet?.[field.key]) ch.config[field.key] = SECRET_MASK;
    }
  }
  for (const ch of c.channels || []) {
    ensureSimForm(ch.id);
    if (String(ch.id) !== 'js') {
      maybeAutoSelectGroup(String(ch.id));
      const sim = ensureSimForm(ch.id);
      const rec = sim ? findLatestMessage(String(ch.id), simTargetId(String(ch.id))) : null;
      if (sim && rec && rec.sessionId) sim.sessionId = String(rec.sessionId);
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
  void nextTick(() => {
    for (const ch of c.channels || []) void scrollChatToBottom(ch.id);
  });
}

onMounted(async () => {
  try { await Promise.all([api.load(), loadAgents(), loadProjects(), refreshMessages(), loadJsTasks()]); syncForm(); } catch (e: any) { msg.value = String(e?.message || e); }
  msgTimer = setInterval(() => { void refreshMessages(); void api.loadStatus(); }, 5000);
});
onUnmounted(() => {
  if (msgTimer) { clearInterval(msgTimer); msgTimer = null; }
  stopLoginPoll();
});
let welinkAuthChecked = false;
watch(activeChannelId, (id) => {
  if (!messageFilterAll.value) messageFilterChannel.value = id || '';
  else void refreshMessages();
  messagePage.value = 1;
  if (id) void scrollChatToBottom(id);
  if (id === 'welink' && !welinkAuthChecked) {
    welinkAuthChecked = true;
    void checkWelinkLogin(true);
  }
});
watch(messageFilterChannel, (v) => {
  messageFilterAll.value = !v;
  messagePage.value = 1;
  void refreshMessages();
});

function findConversationRow(channelId: string, convId: string) {
  if (!form.value) return null;
  const cid = String(convId || '').trim();
  if (!cid) return null;
  return (form.value.conversations || []).find((row: any) => row.channel === channelId && row.conversationId === cid) || null;
}

function ensureConversationRow(channelId: string, convId: string) {
  if (!form.value) return null;
  const cid = String(convId || '').trim();
  if (!cid) return null;
  let row = findConversationRow(channelId, cid);
  if (!row) {
    row = { channel: channelId, conversationId: cid, workDir: '', agentId: '', observed: false };
    form.value.conversations.push(row);
  }
  return row;
}

function currentGroupSession(channelId: string): any {
  const convId = simTargetId(channelId);
  if (!convId) return null;
  const cfg = api.config.value;
  const selectedAgent = groupSettingValue(channelId, 'agentId');
  const allAgents = ((cfg?.agentSessions || []) as any[])
    .filter((s) => s && s.channel === channelId && String(s.conversationId || '') === String(convId) && s.sessionId);
  let rec: any = null;
  if (selectedAgent) rec = allAgents.find((s) => String(s.agentId || '') === selectedAgent) || null;
  if (!rec) {
    const active = ((cfg?.conversationSessions || []) as any[])
      .find((s) => s.channel === channelId && String(s.conversationId || '') === String(convId) && s.sessionId);
    if (active && (!selectedAgent || String(active.agentId || '') === selectedAgent)) rec = active;
  }
  if (!rec && allAgents.length) {
    const sorted = allAgents.slice().sort((a, b) => (Number(b.updatedAt) || 0) - (Number(a.updatedAt) || 0));
    rec = selectedAgent ? (sorted.find((s) => String(s.agentId || '') === selectedAgent) || null) : sorted[0];
  }
  if (!rec) {
    const msg = findLatestMessage(channelId, convId);
    if (msg && msg.sessionId) rec = { sessionId: msg.sessionId, agentId: msg.agentId || '', workflowPaths: [] };
  }
  return rec;
}

function groupSettingValue(channelId: string, field: 'agentId' | 'workDir'): string {
  const row = findConversationRow(channelId, simTargetId(channelId));
  return String((row && row[field]) || '');
}

function setGroupSetting(channelId: string, field: 'agentId' | 'workDir', value: any) {
  const row = ensureConversationRow(channelId, simTargetId(channelId));
  if (!row) return;
  row[field] = String(value ?? '').trim();
}

async function pickGroupWorkDir(channelId: string) {
  try {
    const p = await pickFolderPath('/api/projects/pick');
    if (!p) return;
    setGroupSetting(channelId, 'workDir', p);
  } catch (e: any) { msg.value = String(e?.message || e); }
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
          if (s && !isSecretMaskValue(s)) cfgObj[field.key] = s;
        } else {
          cfgObj[field.key] = typeof val === 'string' ? val.trim() : val;
        }
      }
      if (String(ch.id || '').toLowerCase() === 'email' && ch.config) {
        cfgObj.sendVia = String(ch.config.sendVia || '').toLowerCase() === 'welink' ? 'welink' : 'smtp';
        cfgObj.jsEmail = isMailFlagOn(ch.config.jsEmail);
        cfgObj.welinkCliPath = typeof ch.config.welinkCliPath === 'string' ? ch.config.welinkCliPath.trim() : '';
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
      agentId: String(row.agentId || '').trim(),
    })).filter((row: any) => row.channel && row.conversationId && !/^sim-/.test(row.conversationId) && (row.workDir || row.agentId));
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
function channelLoginState(id: string): any {
  const s = (status.value as any)?.channels?.[id];
  if (!s) return null;
  if (s.auth === 'logged_in' && !s.loginPending && !s.loginQr && !s.loginUrl) return null;
  if (!s.loginPending && !s.loginQr && !s.loginText && !s.loginUrl && s.auth !== 'need_login' && s.auth !== 'error') return null;
  return s;
}

const loginDialogOpen = ref(false);
const loginChecking = ref(false);
let loginPollTimer: any = null;
const welinkChannel = computed(() => (form.value?.channels || []).find((c: any) => String(c?.id || '').toLowerCase() === 'welink') || null);
const welinkLogin = computed<any>(() => (status.value as any)?.channels?.welink || null);
const welinkCli = computed(() => String(
  welinkLogin.value?.loginCli || welinkChannel.value?.config?.cliPath || welinkChannel.value?.config?.cli_path || 'welink-cli',
).trim() || 'welink-cli');
const welinkLoginKey = computed(() => {
  const s = welinkLogin.value;
  if (!s) return '';
  return [s.auth || '', s.loginPending ? '1' : '0', s.loginQr ? 'qr' : '', s.loginUrl ? 'url' : ''].join('|');
});
function loginCmdFor(cli?: string): string {
  const bin = String(cli || welinkCli.value || 'welink-cli').trim() || 'welink-cli';
  return `${bin} auth login`;
}
async function copyLoginCmd(cli?: string) {
  try {
    await copyText(loginCmdFor(cli));
    ElMessage.success(t('channels.login.copied'));
  } catch { /* ignore */ }
}
async function refreshWelinkAuth(launch = false) {
  const ch = welinkChannel.value;
  if (!ch) return null;
  try {
    const r = await api.channelAuth({ channel: 'welink', config: channelTestConfig(ch), launch });
    await api.loadStatus();
    return r;
  } catch { return null; }
}
async function checkWelinkLogin(launch = true) {
  if (loginChecking.value) return;
  if (!welinkChannel.value) return;
  loginChecking.value = true;
  try {
    const r = await refreshWelinkAuth(launch);
    if (r && r.status === 'need_login') loginDialogOpen.value = true;
    else if (r && r.status === 'error' && r.error) msg.value = t('channels.login.check_failed', { msg: r.error });
  } finally {
    loginChecking.value = false;
  }
}
function startLoginPoll() {
  if (loginPollTimer) return;
  loginPollTimer = setInterval(() => { void refreshWelinkAuth(false); }, 2500);
}
function stopLoginPoll() {
  if (loginPollTimer) { clearInterval(loginPollTimer); loginPollTimer = null; }
}
watch(welinkLoginKey, (key, old) => {
  if (!key) return;
  const s = welinkLogin.value;
  if (!s) return;
  if (s.auth === 'logged_in' && !s.loginPending && !s.loginQr && !s.loginUrl) {
    loginDialogOpen.value = false;
    return;
  }
  const need = s.auth === 'need_login' || !!s.loginPending || !!s.loginQr || !!s.loginUrl;
  if (need && key !== old) loginDialogOpen.value = true;
});
watch(loginDialogOpen, (open) => {
  if (open) startLoginPoll();
  else stopLoginPoll();
});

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
      if (s && !isSecretMaskValue(s)) out[field.key] = s;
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
    const needLogin = (Array.isArray(r?.checks) && r.checks.some((c: any) => String(c?.error || '') === 'need_login'))
      || String((r as any)?.error || '') === 'need_login';
    if (needLogin) {
      loginDialogOpen.value = true;
      await api.loadStatus().catch(() => {});
    }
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
  if (err === 'need_login') return t('channels.iface_test.err_login');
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
                  :type="secretInputType(ch, field)"
                  :show-password="secretShowPassword(ch, field)"
                  :data-field="field.dataField || undefined"
                  :placeholder="fieldPlaceholder(ch, field)"
                  @focus="onSecretFocus(ch, field, $event)"
                  @blur="onSecretBlur(ch, field)"
                />
                <pre v-if="field.example" class="cv-field-example">{{ pickText(field.example) }}</pre>
              </el-form-item>
              <el-form-item v-if="ch.configJson" :label="pickText(ch.configJsonLabel, ch.configJsonLabelKey)">
                <el-input v-model="configJsonTexts[ch.id]" type="textarea" :rows="3" :data-field="`${ch.id}-config`" />
              </el-form-item>
            </el-form>
            <div class="cv-hint" v-if="ch.id === 'js'">{{ $t('channels.sim.js_hint') }}</div>
            <div class="cv-hint" :class="{ 'cv-mono-hint': String(pickText(ch.hint, ch.hintKey)).includes('\n') }" v-else-if="ch.hint || ch.hintKey">{{ pickText(ch.hint, ch.hintKey) }}</div>
            <div v-if="channelLoginState(ch.id)" class="cv-login-box">
              <div class="cv-card-title">{{ $t('channels.login.title') }}</div>
              <div class="cv-hint">{{ $t('channels.login.hint', { cli: channelLoginState(ch.id).loginCli || 'welink-cli' }) }}</div>
              <pre v-if="channelLoginState(ch.id).loginQr" class="cv-login-qr">{{ channelLoginState(ch.id).loginQr }}</pre>
              <pre v-else-if="channelLoginState(ch.id).loginText" class="cv-login-text">{{ channelLoginState(ch.id).loginText }}</pre>
              <div v-else class="cv-hint">{{ channelLoginState(ch.id).loginPending ? $t('channels.login.waiting_qr') : $t('channels.login.not_logged_in') }}</div>
              <div v-if="channelLoginState(ch.id).loginUrl" class="cv-login-url">
                <a :href="channelLoginState(ch.id).loginUrl" target="_blank" rel="noopener">{{ $t('channels.login.open_url') }}</a>
              </div>
              <div class="cv-login-cmd">
                <code>{{ loginCmdFor(channelLoginState(ch.id).loginCli) }}</code>
                <el-button size="small" @click="copyLoginCmd(channelLoginState(ch.id).loginCli)">{{ $t('channels.login.copy_cmd') }}</el-button>
              </div>
              <div v-if="channelLoginState(ch.id).loginError" class="cv-hint">{{ channelLoginState(ch.id).loginError }}</div>
            </div>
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
            <div v-if="ch.id === 'js'" class="cv-js-tasks">
              <div class="cv-card-head">
                <div class="cv-card-title">{{ $t('channels.js_task.title') }}</div>
                <el-button size="small" :loading="jsTasksLoading" @click="loadJsTasks">{{ $t('channels.js_task.refresh') }}</el-button>
              </div>
              <div class="cv-hint">{{ $t('channels.js_task.hint') }}</div>
              <div class="cv-hint cv-mono-hint">{{ $t('channels.js_task.api_hint') }}</div>
              <div class="cv-js-task-form">
                <div class="cv-js-task-field">
                  <div class="cv-hint">{{ $t('channels.js_task.workdir') }}</div>
                  <div class="cv-pick-row">
                    <el-select
                      v-model="jsTaskWorkDir"
                      size="small"
                      filterable
                      allow-create
                      default-first-option
                      clearable
                      :placeholder="$t('channels.js_task.workdir_ph')"
                    >
                      <el-option v-for="p in jsTaskWorkDirOptions(jsTaskWorkDir)" :key="`${p.value}|${p.label}`" :label="p.label" :value="p.value" :title="p.title" />
                    </el-select>
                    <el-button size="small" @click="pickJsTaskWorkDir">{{ $t('channels.workdir.browse') }}</el-button>
                  </div>
                </div>
                <div class="cv-js-task-field">
                  <div class="cv-hint">{{ $t('channels.js_task.name') }}</div>
                  <el-input v-model="jsTaskName" size="small" :placeholder="$t('channels.js_task.name_ph')" />
                </div>
                <div class="cv-js-task-field">
                  <div class="cv-hint">{{ $t('channels.js_task.prompt') }}</div>
                  <el-input
                    v-model="jsTaskPrompt"
                    type="textarea"
                    :rows="3"
                    resize="vertical"
                    :placeholder="$t('channels.js_task.prompt_ph')"
                  />
                </div>
                <div class="cv-js-task-actions">
                  <el-button
                    size="small"
                    type="primary"
                    :loading="jsTaskSubmitting"
                    :disabled="!jsTaskPrompt.trim()"
                    @click="addJsTask"
                  >{{ jsTaskSubmitting ? $t('channels.js_task.adding') : $t('channels.js_task.add') }}</el-button>
                </div>
              </div>
              <div v-if="jsTaskHint" class="cv-hint">{{ jsTaskHint }}</div>
              <div v-if="jsTaskError" class="cv-msg">{{ jsTaskError }}</div>
              <el-table v-if="jsTasks.length" :data="jsTasks" size="small" border class="cv-js-task-table">
                <el-table-column :label="$t('channels.js_task.col_name')" min-width="180">
                  <template #default="{ row }">
                    <div class="cv-js-task-name">{{ row.name || row.id }}</div>
                    <el-tag size="small" type="info">{{ row.source === 'js' ? $t('channels.js_task.source_js') : $t('channels.js_task.source_other') }}</el-tag>
                  </template>
                </el-table-column>
                <el-table-column :label="$t('channels.js_task.col_workdir')" min-width="160">
                  <template #default="{ row }"><span :title="row.cwd || ''">{{ row.cwd || '-' }}</span></template>
                </el-table-column>
                <el-table-column :label="$t('channels.js_task.col_status')" width="90">
                  <template #default="{ row }">
                    <el-tag v-if="jsTaskStatusKey(row)" size="small" :type="jsTaskStatusType(row)">{{ $t(jsTaskStatusKey(row)) }}</el-tag>
                    <span v-else>-</span>
                  </template>
                </el-table-column>
                <el-table-column :label="$t('channels.js_task.col_time')" width="150">
                  <template #default="{ row }">{{ formatTime(row.lastJobTime || row.createdAt) }}</template>
                </el-table-column>
                <el-table-column width="90">
                  <template #default="{ row }">
                    <el-button size="small" link type="primary" @click="openJsTask(row)">{{ $t('channels.js_task.enter') }}</el-button>
                  </template>
                </el-table-column>
              </el-table>
              <div v-else class="cv-hint">{{ $t('channels.js_task.empty') }}</div>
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
            <div v-if="simForms[ch.id]" class="cv-sim">
              <div class="cv-card-head">
                <div class="cv-card-title">{{ $t('channels.sim.chat_title') }}</div>
                <el-button v-if="ch.id === 'js'" size="small" link @click="clearChat(ch.id)">{{ $t('channels.sim.clear') }}</el-button>
              </div>
              <div v-if="ch.id !== 'js'" class="cv-hint">{{ $t('channels.sim.hint') }}</div>
              <el-tabs
                v-if="ch.id !== 'js'"
                class="cv-group-tabs"
                :model-value="simForms[ch.id].conversationId"
                @update:model-value="onGroupChange(ch.id, $event)"
              >
                <el-tab-pane v-for="g in channelGroupList(ch.id)" :key="g.id" :name="g.id">
                  <template #label>
                    <span class="cv-group-tab-label" :title="g.id">{{ g.name }}</span>
                  </template>
                </el-tab-pane>
              </el-tabs>
              <div v-if="ch.id !== 'js'" class="cv-group-session">
                <span class="cv-label">{{ $t('channels.sim.current_session') }}</span>
                <template v-if="currentGroupSession(ch.id)">
                  <a
                    class="cv-session-link"
                    :href="sessionHref(currentGroupSession(ch.id).sessionId)"
                    :title="currentGroupSession(ch.id).sessionId"
                    target="_blank"
                    rel="noopener"
                    @click.prevent="openSession(currentGroupSession(ch.id).sessionId, (currentGroupSession(ch.id).workflowPaths || []).slice(-1)[0] || '')"
                  >{{ currentGroupSession(ch.id).sessionId }}</a>
                  <el-tag v-if="currentGroupSession(ch.id).agentId" size="small" type="info">{{ currentGroupSession(ch.id).agentId }}</el-tag>
                </template>
                <span v-else class="cv-hint">{{ $t('channels.sim.session_none') }}</span>
                <el-button size="small" class="cv-new-session-btn" @click="startNewSession(ch.id)">{{ $t('channels.sim.new_session') }}</el-button>
              </div>
              <div v-if="ch.id !== 'js' && (currentGroupSession(ch.id)?.workflowPaths || []).length" class="cv-workflow-paths">
                <span class="cv-label">{{ $t('channels.sim.workflow_paths') }}</span>
                <a
                  v-for="p in currentGroupSession(ch.id).workflowPaths"
                  :key="p"
                  class="cv-session-link cv-workflow-path"
                  :href="sessionHref(currentGroupSession(ch.id).sessionId)"
                  :title="p"
                  target="_blank"
                  rel="noopener"
                  @click.prevent="openSession(currentGroupSession(ch.id).sessionId, p)"
                >{{ p }}</a>
              </div>
              <div v-if="ch.id === 'js'" class="cv-group-session">
                <span class="cv-label">{{ $t('channels.sim.current_session') }}</span>
                <template v-if="simForms[ch.id].sessionId || currentGroupSession(ch.id)?.sessionId">
                  <a
                    class="cv-session-link"
                    :href="sessionHref(simForms[ch.id].sessionId || currentGroupSession(ch.id)?.sessionId)"
                    :title="simForms[ch.id].sessionId || currentGroupSession(ch.id)?.sessionId"
                    target="_blank"
                    rel="noopener"
                    @click.prevent="openSession(simForms[ch.id].sessionId || currentGroupSession(ch.id)?.sessionId)"
                  >{{ simForms[ch.id].sessionId || currentGroupSession(ch.id)?.sessionId }}</a>
                </template>
                <span v-else class="cv-hint">{{ $t('channels.sim.session_none') }}</span>
                <el-button size="small" class="cv-new-session-btn" @click="startNewSession(ch.id)">{{ $t('channels.sim.new_session') }}</el-button>
              </div>
              <div v-if="ch.id === 'js' && form" class="cv-group-settings">
                <div class="cv-group-settings-head">
                  <span class="cv-card-title">{{ $t('channels.workdir.title') }}</span>
                  <el-button size="small" type="primary" :loading="busy" class="cv-group-save" @click="saveAll">{{ $t('common.save') }}</el-button>
                </div>
                <div class="cv-group-settings-grid">
                  <div class="cv-group-setting">
                    <div class="cv-hint">{{ $t('channels.default_agent.label') }}</div>
                    <el-select
                      v-model="form.defaultAgent"
                      size="small"
                      clearable
                      filterable
                      class="cv-group-setting-select"
                      :placeholder="$t('channels.default_agent.placeholder')"
                    >
                      <el-option v-for="a in agents" :key="a.id" :label="a.name || a.id" :value="a.id" />
                    </el-select>
                  </div>
                  <div class="cv-group-setting cv-group-setting-wide">
                    <div class="cv-hint">{{ $t('channels.workdir.label') }}</div>
                    <div class="cv-pick-row" :title="form.workDir">
                      <el-select
                        v-model="form.workDir"
                        size="small"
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
                  </div>
                </div>
              </div>
              <div v-if="ch.id !== 'js'" class="cv-group-settings">
                <div class="cv-group-settings-head">
                  <span class="cv-card-title">{{ $t('channels.sim.group_settings') }}</span>
                  <span class="cv-hint cv-group-id" :title="simTargetId(ch.id)">{{ simTargetId(ch.id) }}</span>
                  <el-button size="small" type="primary" :loading="busy" class="cv-group-save" @click="saveAll">{{ $t('common.save') }}</el-button>
                </div>
                <div class="cv-group-settings-grid">
                  <div class="cv-group-setting">
                    <div class="cv-hint">{{ $t('channels.sim.group_agent') }}</div>
                    <el-select
                      :model-value="groupSettingValue(ch.id, 'agentId')"
                      size="small"
                      clearable
                      filterable
                      class="cv-group-setting-select"
                      :placeholder="$t('channels.sim.group_agent_ph')"
                      @update:model-value="setGroupSetting(ch.id, 'agentId', $event)"
                    >
                      <el-option v-for="a in agents" :key="a.id" :label="a.name || a.id" :value="a.id" />
                    </el-select>
                  </div>
                  <div class="cv-group-setting cv-group-setting-wide">
                    <div class="cv-hint">{{ $t('channels.sim.group_workdir') }}</div>
                    <div class="cv-pick-row" :title="groupSettingValue(ch.id, 'workDir')">
                      <el-select
                        :model-value="groupSettingValue(ch.id, 'workDir')"
                        size="small"
                        filterable
                        allow-create
                        default-first-option
                        clearable
                        :placeholder="$t('channels.sim.group_workdir_ph')"
                        @update:model-value="setGroupSetting(ch.id, 'workDir', $event)"
                      >
                        <el-option v-for="p in workDirOptions(groupSettingValue(ch.id, 'workDir'))" :key="`${p.value}|${p.label}`" :label="p.label" :value="p.value" :title="p.title" />
                      </el-select>
                      <el-button size="small" @click="pickGroupWorkDir(ch.id)">{{ $t('channels.workdir.browse') }}</el-button>
                    </div>
                  </div>
                </div>
              </div>
              <el-collapse class="cv-sim-advanced">
                <el-collapse-item :title="$t('channels.sim.advanced')" name="advanced">
                  <div class="cv-sim-params">
                    <div class="cv-sim-param">
                      <div class="cv-hint">{{ $t('channels.sim.user_id') }}</div>
                      <el-input v-model="simForms[ch.id].userId" size="small" :placeholder="$t('channels.sim.user_id_ph')" />
                    </div>
                    <div class="cv-sim-param">
                      <div class="cv-hint">{{ ch.id === 'js' ? $t('channels.sim.conversation_id') : $t('channels.sim.conversation_id_override') }}</div>
                      <el-input
                        v-model="simForms[ch.id].conversationId"
                        size="small"
                        :placeholder="ch.id === 'js' ? $t('channels.sim.conversation_id_ph') : $t('channels.sim.conversation_id_override_ph')"
                        @change="ch.id !== 'js' && ensureConversationRow(ch.id, simForms[ch.id].conversationId)"
                      />
                    </div>
                  </div>
                </el-collapse-item>
              </el-collapse>
              <div class="cv-chat" :ref="(el) => setChatEl(ch.id, el)">
                <div v-for="m in simChatItems(ch.id)" :key="m.id" class="cv-chat-row" :class="m.role">
                  <button
                    v-if="m.role === 'assistant'"
                    type="button"
                    class="cv-avatar cv-avatar-bot"
                    :class="{ clickable: !!m.sessionId }"
                    :disabled="!m.sessionId"
                    :title="m.sessionId ? $t('channels.sim.open_session') : ''"
                    :aria-label="m.sessionId ? $t('channels.sim.open_session') : ''"
                    @click="m.sessionId && openSession(m.sessionId, (m.workflowPaths || []).slice(-1)[0] || '')"
                  >
                    <svg viewBox="0 0 24 24" width="15" height="15" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round">
                      <rect x="4" y="8" width="16" height="11" rx="3" />
                      <path d="M12 8V5.5" />
                      <circle cx="12" cy="4" r="1.2" fill="currentColor" stroke="none" />
                      <circle cx="9" cy="13.5" r="1.1" fill="currentColor" stroke="none" />
                      <circle cx="15" cy="13.5" r="1.1" fill="currentColor" stroke="none" />
                      <path d="M9.6 16.4h4.8" />
                    </svg>
                  </button>
                  <div v-if="m.role === 'user' && m.failed" class="cv-user-actions">
                    <el-button
                      circle
                      size="small"
                      class="cv-resend-btn"
                      :disabled="simForms[ch.id].busy"
                      :title="$t('channels.sim.resend')"
                      @click="resendQuestion(ch.id, m.text, m.resendKey)"
                    >
                      <svg class="cv-resend-icon" viewBox="0 0 24 24" width="15" height="15" fill="currentColor" aria-hidden="true">
                        <path d="M12 5V1L7 6l5 5V7c3.31 0 6 2.69 6 6s-2.69 6-6 6-6-2.69-6-6H4c0 4.42 3.58 8 8 8s8-3.58 8-8-3.58-8-8-8z" />
                      </svg>
                    </el-button>
                  </div>
                  <div class="cv-bubble">
                    <template v-if="m.pending">
                      <div class="cv-bubble-pending">{{ m.text }}</div>
                    </template>
                    <template v-else>
                      <div v-if="m.role === 'assistant'" class="cv-bubble-meta">
                        <el-tag v-if="m.status" size="small" :type="m.status === 'ok' ? 'success' : 'danger'">
                          {{ m.status === 'ok' ? $t('channels.sim.status_ok') : $t('channels.sim.status_failed') }}
                        </el-tag>
                        <span v-if="m.elapsedMs != null" class="cv-hint">{{ $t('channels.sim.elapsed', { ms: m.elapsedMs }) }}</span>
                        <span v-if="m.sessionId" class="cv-hint">{{ $t('channels.messages.col.session') }}:</span>
                        <a
                          v-if="m.sessionId"
                          class="cv-session-link"
                          :href="sessionHref(m.sessionId)"
                          :title="m.sessionId"
                          target="_blank"
                          rel="noopener"
                          @click.prevent="openSession(m.sessionId)"
                        >{{ m.sessionId }}</a>
                      </div>
                      <div v-if="m.role === 'assistant'" class="cv-md" v-html="renderMd(m.text)"></div>
                      <div v-else class="cv-bubble-text">{{ m.text }}</div>
                      <div v-if="m.role === 'assistant' && ch.id !== 'js' && m.status === 'ok' && String(m.text || '').trim()" class="cv-bubble-send">
                        <el-tag v-if="m.sent" size="small" type="success">{{ $t('channels.sim.sent') }}</el-tag>
                        <el-button v-else size="small" type="primary" plain :loading="!!m.sending" @click="sendAnswerToGroup(ch.id, m.msgId, m.text)">
                          {{ $t('channels.sim.send_to_group') }}
                        </el-button>
                        <span v-if="m.sendError" class="cv-hint cv-send-error">{{ m.sendError }}</span>
                      </div>
                    </template>
                  </div>
                  <span v-if="m.role === 'user'" class="cv-avatar cv-avatar-user" aria-hidden="true">
                    <svg viewBox="0 0 24 24" width="15" height="15" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round">
                      <rect x="7" y="2.5" width="10" height="19" rx="2.5" />
                      <path d="M10.5 5h3" />
                      <circle cx="12" cy="18" r="1" fill="currentColor" stroke="none" />
                    </svg>
                  </span>
                </div>
                <div v-if="!simChatItems(ch.id).length" class="cv-hint">{{ $t('channels.sim.chat_empty') }}</div>
              </div>
              <div class="cv-sim-compose">
                <el-input
                  v-model="simForms[ch.id].text"
                  type="textarea"
                  :rows="5"
                  resize="vertical"
                  class="cv-sim-textarea"
                  :placeholder="$t('channels.sim.text_ph')"
                  @keydown="onSimKey($event, ch.id)"
                />
                <div class="cv-sim-toolbar">
                  <span class="cv-hint">{{ $t('channels.sim.send_hint') }}</span>
                  <div class="cv-sim-toolbar-right">
                    <el-checkbox v-if="ch.id !== 'js'" v-model="simForms[ch.id].autoSend" size="small">{{ $t('channels.sim.auto_send') }}</el-checkbox>
                    <span v-if="simForms[ch.id].elapsedMs != null" class="cv-hint">{{ $t('channels.sim.elapsed', { ms: simForms[ch.id].elapsedMs }) }}</span>
                    <el-button size="small" type="primary" :loading="simForms[ch.id].busy" :disabled="!simForms[ch.id].text.trim()" @click="runSimulate(ch.id)">
                      {{ $t('channels.sim.send') }}
                    </el-button>
                  </div>
                </div>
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
        <div class="cv-mail-box">
          <el-tabs
            v-model="mailTab"
            class="cv-mail-tabs"
            @tab-change="(name: any) => selectMailTab(mailChannel, String(name))"
          >
            <el-tab-pane v-for="p in MAIL_PROVIDERS" :key="p.id" :label="$t(p.labelKey)" :name="p.id">
              <div class="cv-mail-pane">
                <template v-if="p.id === 'js'">
                  <div class="cv-row">
                    <span class="cv-label">{{ $t('channels.mail.js_email_enable') }}</span>
                    <el-switch v-model="mailChannel.config.jsEmail" :data-field="'email-js-email'" />
                    <el-tag v-if="mailActiveMethod(mailChannel) === 'js'" size="small" type="success">{{ $t('channels.mail.default_badge') }}</el-tag>
                  </div>
                  <div class="cv-hint">{{ $t('channels.mail.js_email_hint') }}</div>
                </template>
                <template v-else-if="p.id === 'welink'">
                  <div class="cv-row cv-mail-default-row">
                    <label class="cv-mail-default">
                      <input
                        type="radio"
                        name="df-mail-default-provider"
                        value="welink"
                        :checked="mailActiveMethod(mailChannel) === 'welink'"
                        @change="selectMailTab(mailChannel, 'welink')"
                      />
                      <span>{{ $t('channels.mail.default') }}</span>
                    </label>
                    <el-tag v-if="mailActiveMethod(mailChannel) === 'welink'" size="small" type="success">{{ $t('channels.mail.default_badge') }}</el-tag>
                  </div>
                  <div class="cv-row">
                    <span class="cv-label">{{ $t('channels.mail.welink_cli_path') }}</span>
                    <el-input
                      v-model="mailChannel.config.welinkCliPath"
                      size="small"
                      :data-field="'email-welink-cli-path'"
                      placeholder="welink-cli"
                    />
                  </div>
                  <div class="cv-hint">{{ $t('channels.mail.welink_hint') }}</div>
                </template>
                <template v-else>
                  <div class="cv-row cv-mail-default-row">
                    <label class="cv-mail-default">
                      <input
                        type="radio"
                        name="df-mail-default-provider"
                        :value="p.id"
                        :checked="mailActiveMethod(mailChannel) === p.id"
                        @change="setDefaultMailProvider(mailChannel, p.id)"
                      />
                      <span>{{ $t('channels.mail.default') }}</span>
                    </label>
                    <el-tag v-if="mailActiveMethod(mailChannel) === p.id" size="small" type="success">{{ $t('channels.mail.default_badge') }}</el-tag>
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
                        :type="mailAuthInputType(mailChannel, p.id)"
                        :show-password="mailAuthShowPassword(mailChannel, p.id)"
                        :data-field="`email-${p.id}-auth-code`"
                        :placeholder="mailAuthPlaceholder(mailChannel, p.id)"
                        @focus="onMailAuthFocus(mailChannel, p.id, $event)"
                        @blur="onMailAuthBlur(mailChannel, p.id)"
                      />
                    </el-form-item>
                  </el-form>
                </template>
              </div>
            </el-tab-pane>
          </el-tabs>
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
        <el-table :data="pagedMessages" row-key="id" size="small" border stripe max-height="560" class="cv-msg-table">
          <el-table-column :label="$t('channels.messages.col.channel')" width="180">
            <template #default="{ row }">
              <div class="cv-msg-channel">
                <div>
                  <span>{{ row.channel }}</span>
                  <el-tag v-if="row.simulated" size="small" type="warning" class="cv-sim-tag">{{ $t('channels.messages.sim_tag') }}</el-tag>
                </div>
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
              </div>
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
          <el-table-column :label="$t('channels.messages.col.received')" width="138">
            <template #default="{ row }"><div class="cv-msg-time">{{ formatTime(row.receivedAt) }}</div></template>
          </el-table-column>
          <el-table-column :label="$t('channels.messages.col.replied')" width="138">
            <template #default="{ row }"><div class="cv-msg-time">{{ formatTime(row.repliedAt) }}</div></template>
          </el-table-column>
          <template #empty>
            <div class="cv-hint">{{ $t('channels.messages.empty') }}</div>
          </template>
        </el-table>
        <div class="cv-msg-pager">
          <el-pagination
            v-model:current-page="messagePage"
            v-model:page-size="messagePageSize"
            :total="messages.length"
            :page-sizes="[10, 20, 50, 100]"
            layout="total, sizes, prev, pager, next, jumper"
            small
            background
            @size-change="onMessageSizeChange"
          />
        </div>
      </section>
    </div>
    <el-dialog
      v-model="loginDialogOpen"
      :title="$t('channels.login.title')"
      width="580px"
      append-to-body
      class="cv-login-dialog"
    >
      <div class="cv-login-dialog-body">
        <div class="cv-hint">{{ $t('channels.login.hint', { cli: welinkCli }) }}</div>
        <div v-if="welinkLogin?.auth === 'need_login' || welinkLogin?.auth === 'error'" class="cv-hint cv-login-status">
          {{ welinkLogin?.auth === 'error' && welinkLogin?.loginError ? $t('channels.login.check_failed', { msg: welinkLogin.loginError }) : $t('channels.login.not_logged_in') }}
        </div>
        <pre v-if="welinkLogin?.loginQr" class="cv-login-qr cv-login-qr-dialog">{{ welinkLogin.loginQr }}</pre>
        <pre v-else-if="welinkLogin?.loginText" class="cv-login-text">{{ welinkLogin.loginText }}</pre>
        <div v-else class="cv-hint">{{ welinkLogin?.loginPending ? $t('channels.login.waiting_qr') : $t('channels.login.not_logged_in') }}</div>
        <div v-if="welinkLogin?.loginUrl" class="cv-login-url">
          <a :href="welinkLogin.loginUrl" target="_blank" rel="noopener">{{ $t('channels.login.open_url') }}</a>
        </div>
        <div class="cv-login-manual">
          <div class="cv-hint">{{ $t('channels.login.manual_hint', { cli: welinkCli }) }}</div>
          <div class="cv-login-cmd">
            <code>{{ loginCmdFor(welinkCli) }}</code>
            <el-button size="small" @click="copyLoginCmd(welinkCli)">{{ $t('channels.login.copy_cmd') }}</el-button>
          </div>
        </div>
        <div v-if="welinkLogin?.loginError" class="cv-hint">{{ welinkLogin.loginError }}</div>
      </div>
      <template #footer>
        <el-button :loading="loginChecking" @click="checkWelinkLogin(true)">{{ $t('channels.login.recheck') }}</el-button>
        <el-button type="primary" @click="loginDialogOpen = false">{{ $t('channels.login.close') }}</el-button>
      </template>
    </el-dialog>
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
.cv-msg-table { font-size: 12px; }
.cv-msg-table :deep(.el-table__cell) { vertical-align: top; font-size: 12px; }
.cv-msg-table :deep(th.el-table__cell) { font-size: 12px; }
.cv-msg-channel { display: flex; flex-direction: column; gap: 2px; align-items: flex-start; }
.cv-msg-time { font-size: 11px; line-height: 1.45; white-space: nowrap; }
.cv-msg-pager { display: flex; justify-content: flex-end; padding-top: 8px; }
.cv-msg-pager :deep(.el-pagination) { font-size: 12px; }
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
.cv-js-tasks { margin-top: 12px; padding-top: 10px; border-top: 1px dashed var(--bd); display: flex; flex-direction: column; gap: 6px; }
.cv-js-task-form { display: flex; flex-direction: column; gap: 8px; padding: 8px; border: 1px solid var(--bd); border-radius: 6px; background: var(--bg3); }
.cv-js-task-field { display: flex; flex-direction: column; gap: 4px; }
.cv-js-task-actions { display: flex; justify-content: flex-end; }
.cv-js-task-table { font-size: 12px; }
.cv-js-task-name { font-weight: 600; color: var(--tx1); word-break: break-word; margin-bottom: 2px; }
.cv-field-example { margin: 6px 0 0; padding: 6px 8px; background: var(--bg3); border: 1px solid var(--bd); border-radius: 6px; font-family: ui-monospace, Consolas, monospace; font-size: 12px; line-height: 1.5; white-space: pre-wrap; word-break: break-word; color: var(--tx2); }
.cv-field-select { width: 100%; max-width: 420px; }
.cv-add { align-self: flex-start; }
.cv-iface-test { margin-top: 12px; padding-top: 10px; border-top: 1px dashed var(--bd); display: flex; flex-direction: column; gap: 6px; }
.cv-login-box { margin-top: 10px; padding: 10px; border: 1px solid var(--bd); border-radius: 6px; display: flex; flex-direction: column; gap: 6px; align-items: flex-start; }
.cv-login-qr { margin: 0; padding: 10px; background: #fff; color: #000; font-family: ui-monospace, Consolas, monospace; font-size: 10px; line-height: 1; white-space: pre; overflow: auto; max-width: 100%; border-radius: 4px; }
.cv-login-text { margin: 0; padding: 8px; background: var(--bg4, var(--bg5)); color: var(--tx2); font-family: ui-monospace, Consolas, monospace; font-size: 12px; white-space: pre-wrap; word-break: break-all; max-width: 100%; max-height: 220px; overflow: auto; border-radius: 4px; }
.cv-login-url a { color: var(--ac2); word-break: break-all; }
.cv-login-cmd { display: flex; align-items: center; gap: 8px; flex-wrap: wrap; }
.cv-login-cmd code { padding: 3px 8px; border-radius: 4px; background: var(--bg4, var(--bg5)); color: var(--tx2); font-family: ui-monospace, Consolas, monospace; font-size: 12px; }
.cv-login-dialog-body { display: flex; flex-direction: column; gap: 8px; }
.cv-login-qr-dialog { font-size: 12px; line-height: 1; }
.cv-login-manual { margin-top: 4px; padding-top: 8px; border-top: 1px dashed var(--bd); display: flex; flex-direction: column; gap: 6px; }
.cv-iface-result { display: flex; flex-direction: column; gap: 4px; }
.cv-iface-row { display: flex; align-items: center; gap: 8px; flex-wrap: wrap; font-size: 12px; }
.cv-conv-block { margin-top: 12px; padding-top: 10px; border-top: 1px dashed var(--bd); display: flex; flex-direction: column; gap: 6px; }
.cv-pick-row { display: flex; align-items: center; gap: 6px; width: 100%; max-width: 420px; }
.cv-pick-row .el-select { flex: 1; min-width: 0; }
.cv-agent-select { width: 260px; max-width: 100%; }
.cv-sim { margin-top: 12px; padding-top: 10px; border-top: 1px dashed var(--bd); display: flex; flex-direction: column; gap: 6px; }
.cv-sim-target { display: flex; align-items: center; gap: 6px; flex-wrap: wrap; }
.cv-target-tag { max-width: 100%; overflow: hidden; text-overflow: ellipsis; }
.cv-group-tabs { margin-top: 2px; }
.cv-group-tabs :deep(.el-tabs__header) { margin-bottom: 6px; }
.cv-group-tabs :deep(.el-tabs__content) { display: none; }
.cv-group-tabs :deep(.el-tabs__item) { height: 30px; line-height: 30px; font-size: 12px; }
.cv-group-tab-label { display: inline-block; max-width: 200px; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; vertical-align: bottom; }
.cv-group-session { display: flex; align-items: center; gap: 8px; flex-wrap: wrap; padding: 6px 8px; border: 1px solid var(--bd); border-radius: 6px; background: var(--bg3); }
.cv-workflow-paths { display: flex; align-items: center; gap: 8px; flex-wrap: wrap; padding: 6px 8px; border: 1px dashed var(--bd); border-radius: 6px; }
.cv-workflow-path { word-break: break-all; }
.cv-group-settings { display: flex; flex-direction: column; gap: 6px; padding: 8px; border: 1px solid var(--bd); border-radius: 6px; background: var(--bg3); }
.cv-group-settings-head { display: flex; align-items: center; gap: 8px; flex-wrap: wrap; }
.cv-group-save { margin-left: auto; }
.cv-group-id { font-family: ui-monospace, Consolas, monospace; word-break: break-all; }
.cv-group-settings-grid { display: flex; gap: 10px; flex-wrap: wrap; }
.cv-group-setting { display: flex; flex-direction: column; gap: 2px; min-width: 180px; flex: 0 1 220px; }
.cv-group-setting-wide { flex: 1 1 320px; }
.cv-group-setting-select { width: 100%; }
.cv-group-setting .cv-pick-row { max-width: none; width: 100%; }
.cv-bubble-send { display: flex; align-items: center; gap: 6px; flex-wrap: wrap; margin-top: 6px; padding-top: 6px; border-top: 1px dashed var(--bd); }
.cv-send-error { color: var(--err); }
.cv-sim-compose { display: flex; flex-direction: column; gap: 6px; font-size: 12px; }
.cv-sim-textarea :deep(.el-textarea__inner) { min-height: 104px !important; font-size: 12px; line-height: 1.55; }
.cv-sim-toolbar { display: flex; align-items: center; justify-content: space-between; gap: 8px; flex-wrap: wrap; font-size: 12px; }
.cv-sim-toolbar :deep(.el-checkbox__label) { font-size: 12px; }
.cv-sim-toolbar :deep(.el-button) { font-size: 12px; }
.cv-sim-toolbar-right { display: flex; align-items: center; gap: 8px; flex-wrap: wrap; margin-left: auto; }
.cv-sim-actions { display: flex; align-items: center; gap: 8px; }
.cv-chat { display: flex; flex-direction: column; gap: 8px; height: 420px; max-height: 60vh; min-height: 240px; overflow: auto; padding: 8px; background: var(--bg3); border: 1px solid var(--bd); border-radius: 6px; }
.cv-chat > :first-child { margin-top: auto; }
.cv-chat-row { display: flex; flex: none; align-items: flex-start; gap: 6px; }
.cv-chat-row.user { justify-content: flex-end; align-items: center; gap: 6px; }
.cv-avatar { width: 26px; height: 26px; flex: none; border-radius: 50%; display: inline-flex; align-items: center; justify-content: center; border: 1px solid var(--bd); background: var(--bg2); padding: 0; }
.cv-avatar.clickable { cursor: pointer; }
.cv-avatar.clickable:hover { border-color: var(--ac2); color: var(--ac2); }
.cv-avatar svg { display: block; }
.cv-avatar-bot { color: var(--ac2); border-color: color-mix(in srgb, var(--ac2) 40%, transparent); background: color-mix(in srgb, var(--ac2) 14%, transparent); }
.cv-avatar-user { color: var(--warn); border-color: color-mix(in srgb, var(--warn) 40%, transparent); background: color-mix(in srgb, var(--warn) 14%, transparent); }
.cv-user-actions { display: inline-flex; align-items: center; }
.cv-resend-btn { width: 22px; height: 22px; padding: 0; border: none; background: transparent; flex: none; color: #ef4444; }
.cv-resend-btn :deep(span) { display: inline-flex; align-items: center; justify-content: center; }
.cv-resend-btn:hover { color: #dc2626; }
.cv-resend-icon { display: block; color: #ef4444; fill: currentColor; }
.cv-bubble { max-width: 72%; border-radius: 10px; padding: 7px 10px; border: 1px solid var(--bd); background: var(--bg2); font-size: 12px; line-height: 1.55; word-break: break-word; }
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
.cv-mail-box { border: 1.5px solid #409eff; border-radius: 8px; padding: 6px 12px 10px; background: rgba(64, 158, 255, .05); }
.cv-mail-tabs :deep(.el-tabs__header) { margin-bottom: 8px; }
.cv-mail-pane { display: flex; flex-direction: column; gap: 8px; }
.cv-mail-default-row { gap: 8px; }
.cv-mail-default { display: inline-flex; align-items: center; gap: 6px; font-size: 12px; color: var(--tx2); cursor: pointer; }
</style>
