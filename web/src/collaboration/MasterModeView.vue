<script setup lang="ts">
import { computed, onBeforeUnmount, onMounted, ref } from 'vue';
import { ElMessageBox } from 'element-plus';
import { t } from '../i18n';
import { copyText } from '../clipboard';
import { useCollab } from './useCollab';
import WorkflowPublishTasks from './WorkflowPublishTasks.vue';
import ClientSettings from './ClientSettings.vue';

interface RemoteState {
  enabled: boolean;
  name?: string;
  expiresAt?: number;
  maxHours?: number;
  host?: string;
  port?: number;
  local?: boolean;
  address?: string | null;
  users?: number;
  webEnabled?: boolean;
  accessToken?: string;
  needRestart?: boolean;
}

const emit = defineEmits<{ (e: 'server-mode-change', enabled: boolean): void }>();
const collab = useCollab();
function onClientChanged() { void collab.refresh().catch(() => {}); }
const remote = ref<RemoteState>({ enabled: false });
const remoteMsg = ref('');
const remoteErr = ref('');
const busy = ref(false);
const serverMode = ref<RemoteState>({ enabled: false });
const serverModeMsg = ref('');
const serverModeErr = ref('');
const serverBusy = ref(false);
const serverNameInput = ref('');
const serverNameMsg = ref('');
const serverNameErr = ref('');
const serverNameSaving = ref(false);
const restarting = ref(false);
const nowTs = ref(Date.now());
let stateTimer: ReturnType<typeof setInterval> | null = null;
let expiring = false;

function fmtTime(ms: number): string {
  if (!ms) return '-';
  try { return new Date(ms).toLocaleString(); } catch { return '-'; }
}
const remainingMs = computed(() => {
  const exp = Number(remote.value.expiresAt) || 0;
  if (!remote.value.enabled || exp <= 0) return 0;
  return Math.max(0, exp - nowTs.value);
});
const countdownText = computed(() => {
  const total = Math.ceil(remainingMs.value / 1000);
  const h = Math.floor(total / 3600);
  const m = Math.floor((total % 3600) / 60);
  const s = total % 60;
  const pad = (n: number) => String(n).padStart(2, '0');
  return `${pad(h)}:${pad(m)}:${pad(s)}`;
});

const remoteAllowWebChecked = ref(false);
const remoteTokenCopied = ref(false);
let tokenCopyTimer: ReturnType<typeof setTimeout> | null = null;
async function loadRemote() {
  try {
    remote.value = (await fetch('/api/remote/state').then((r) => r.json())) || { enabled: false };
    if (!remote.value.enabled) remoteAllowWebChecked.value = false;
  } catch { /* ignore */ }
}
async function loadServerMode() {
  try {
    serverMode.value = (await fetch('/api/server-mode/state').then((r) => r.json())) || { enabled: false };
    if (!serverNameInput.value && serverMode.value.name) serverNameInput.value = serverMode.value.name;
    emit('server-mode-change', !!serverMode.value.enabled);
  } catch { /* ignore */ }
}
async function saveServerName() {
  if (serverNameSaving.value) return;
  serverNameSaving.value = true; serverNameErr.value = ''; serverNameMsg.value = '';
  try {
    const r = await fetch('/api/server-mode/name', {
      method: 'POST', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ name: serverNameInput.value.trim() }),
    }).then((x) => x.json());
    const name = String(r?.name || serverNameInput.value.trim());
    serverMode.value = { ...serverMode.value, name };
    serverNameInput.value = name;
    serverNameMsg.value = t('master_mode.server_name_saved');
    try { await collab.refresh(); } catch { /* ignore */ }
    setTimeout(() => { serverNameMsg.value = ''; }, 1500);
  } catch (e) { serverNameErr.value = t('master_mode.server_name_failed', { msg: (e as Error)?.message || String(e) }); }
  finally { serverNameSaving.value = false; }
}
async function enableServerMode() {
  serverBusy.value = true; serverModeErr.value = ''; serverModeMsg.value = '';
  try {
    const r = await fetch('/api/server-mode/enable', { method: 'POST' }).then((x) => x.json());
    serverMode.value = {
      ...serverMode.value,
      enabled: !!r.enabled,
      name: r.name || serverMode.value.name,
      host: r.host || serverMode.value.host, port: r.port || serverMode.value.port,
      address: r.address || serverMode.value.address, needRestart: !!r.needRestart,
    };
    if (serverMode.value.name && !serverNameInput.value) serverNameInput.value = serverMode.value.name;
    serverModeMsg.value = t('master_mode.server_enabled_msg');
    emit('server-mode-change', !!serverMode.value.enabled);
    try { await collab.refresh(); } catch { /* ignore */ }
  } catch (e) { serverModeErr.value = t('remote.failed', { msg: (e as Error)?.message || String(e) }); }
  finally { serverBusy.value = false; }
}
async function disableServerMode() {
  try {
    await ElMessageBox.confirm(t('master_mode.server_close_warn'), t('master_mode.server_switch'), {
      type: 'warning', confirmButtonText: t('common.ok'), cancelButtonText: t('common.cancel'),
    });
  } catch { return; }
  serverBusy.value = true; serverModeErr.value = ''; serverModeMsg.value = '';
  try {
    const r = await fetch('/api/server-mode/disable', { method: 'POST' }).then((x) => x.json());
    serverMode.value = { ...serverMode.value, enabled: false, needRestart: !!r.needRestart };
    serverModeMsg.value = t('master_mode.server_disabled_msg');
    emit('server-mode-change', false);
    try { await collab.refresh(); } catch { /* ignore */ }
  } catch (e) { serverModeErr.value = t('remote.failed', { msg: (e as Error)?.message || String(e) }); }
  finally { serverBusy.value = false; }
}
function onServerModeSwitch(v: boolean | string | number) {
  if (v) void enableServerMode();
  else void disableServerMode();
}

const inviteHost = computed(() => {
  const r = serverMode.value;
  if (r.address) return r.address;
  if (r.host && r.host !== '0.0.0.0') return r.host;
  if (remote.value.address) return remote.value.address;
  if (remote.value.host && remote.value.host !== '0.0.0.0') return remote.value.host;
  try { return location.hostname || '127.0.0.1'; } catch { return '127.0.0.1'; }
});
const invitePort = computed(() => {
  const s = Number(serverMode.value.port) || 0;
  if (s) return s;
  const p = Number(remote.value.port) || 0;
  if (p) return p;
  try { return location.port || 22222; } catch { return 22222; }
});
const inviteBase = computed(() => `http://${inviteHost.value}:${invitePort.value}`);
const linkHint = computed(() => `${inviteBase.value}/`);
const noUsers = computed(() => !!remote.value.enabled && !Number(remote.value.users || 0));
const isHub = computed(() => {
  const snap = collab.state.value;
  const groups = Array.isArray(snap?.groups) ? snap.groups : [];
  const me = String(snap?.identity?.machineId || '');
  if (!groups.length) return true;
  return groups.some((g) => g && g.hubId === me);
});

const remoteConfirmOpen = ref(false);
const remoteConfirmText = ref('');
const remoteConfirmErr = ref('');
const remotePhraseCopied = ref(false);
const remoteConfirmPhrase = computed(() => t('remote.confirm_phrase'));
const remoteTtlHours = ref(0.5);
const remoteTtlOptions = computed(() => [
  { value: 0.5, label: t('remote.ttl_30m') },
  { value: 1, label: t('remote.ttl_1h') },
  { value: 2, label: t('remote.ttl_2h') },
  { value: 4, label: t('remote.ttl_4h') },
]);
function openRemoteConfirm() {
  remoteConfirmText.value = '';
  remoteConfirmErr.value = '';
  remotePhraseCopied.value = false;
  remoteTtlHours.value = 0.5;
  remoteConfirmOpen.value = true;
}
async function copyRemotePhrase() {
  try {
    await copyText(remoteConfirmPhrase.value);
    remotePhraseCopied.value = true;
  } catch { /* ignore */ }
}
async function confirmEnableRemote() {
  if (remoteConfirmText.value.trim() !== remoteConfirmPhrase.value) {
    remoteConfirmErr.value = t('remote.confirm_mismatch');
    return;
  }
  remoteConfirmOpen.value = false;
  await enableRemote();
}
async function enableRemote() {
  busy.value = true; remoteErr.value = ''; remoteMsg.value = '';
  try {
    const r = await fetch('/api/remote/enable', {
      method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ hours: remoteTtlHours.value }),
    }).then((x) => x.json());
    remote.value = {
      ...remote.value,
      enabled: !!r.enabled, expiresAt: r.expiresAt || 0, maxHours: r.maxHours || 4,
      webEnabled: !!r.webEnabled, accessToken: r.accessToken || '',
      host: r.host || remote.value.host, port: r.port || remote.value.port,
      address: r.address || remote.value.address, needRestart: !!r.needRestart,
    };
    remoteAllowWebChecked.value = false;
    nowTs.value = Date.now();
    remoteMsg.value = t('master_mode.enabled_msg');
    try { await collab.refresh(); } catch { /* ignore */ }
  } catch (e) { remoteErr.value = t('remote.failed', { msg: (e as Error)?.message || String(e) }); }
  finally { busy.value = false; }
}
async function disableRemote() {
  try {
    await ElMessageBox.confirm(t('collab.remote.close_warn'), t('master_mode.disable'), {
      type: 'warning', confirmButtonText: t('common.ok'), cancelButtonText: t('common.cancel'),
    });
  } catch { return; }
  busy.value = true; remoteErr.value = ''; remoteMsg.value = '';
  try {
    const r = await fetch('/api/remote/disable', { method: 'POST' }).then((x) => x.json());
    remote.value = { ...remote.value, enabled: false, webEnabled: false, accessToken: '', needRestart: !!r.needRestart };
    remoteMsg.value = t('master_mode.disabled_msg');
    try { await collab.refresh(); } catch { /* ignore */ }
  } catch (e) { remoteErr.value = t('remote.failed', { msg: (e as Error)?.message || String(e) }); }
  finally { busy.value = false; }
}
async function setRemoteWeb(enabled: boolean) {
  busy.value = true; remoteErr.value = ''; remoteMsg.value = '';
  try {
    const r = await fetch('/api/remote/web', {
      method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ enabled }),
    }).then((x) => x.json());
    if (!r || r.error) throw new Error(String((r && r.error) || 'failed'));
    remote.value = { ...remote.value, webEnabled: !!r.webEnabled, accessToken: r.accessToken || remote.value.accessToken || '' };
    if (enabled) remoteAllowWebChecked.value = false;
    remoteMsg.value = enabled ? t('master_mode.web_enabled_msg') : t('master_mode.web_disabled_msg');
  } catch (e) { remoteErr.value = t('remote.failed', { msg: (e as Error)?.message || String(e) }); }
  finally { busy.value = false; }
}
function allowRemoteWeb() {
  if (!remote.value.enabled || !remoteAllowWebChecked.value) return;
  void setRemoteWeb(true);
}
function disableRemoteWeb() { void setRemoteWeb(false); }
async function copyRemoteToken() {
  if (!remote.value.accessToken) return;
  try {
    await copyText(remote.value.accessToken);
    remoteTokenCopied.value = true;
    if (tokenCopyTimer) clearTimeout(tokenCopyTimer);
    tokenCopyTimer = setTimeout(() => { remoteTokenCopied.value = false; }, 1500);
  } catch { /* ignore */ }
}

function onRemoteSwitch(v: boolean | string | number) {
  if (v) openRemoteConfirm();
  else void disableRemote();
}

const restartingErr = ref('');
async function restartBackend() {
  restarting.value = true; restartingErr.value = '';
  try {
    const res = await fetch('/api/server/restart', { method: 'POST' });
    const data = await res.json().catch(() => ({}));
    if (!res.ok) throw new Error(data.message || data.error || `HTTP ${res.status}`);
    const deadline = Date.now() + 30000;
    for (;;) {
      if (Date.now() > deadline) throw new Error(t('term.port_restarting'));
      await new Promise((r) => setTimeout(r, 500));
      try {
        if ((await fetch('/api/version', { cache: 'no-store' })).ok) { location.reload(); return; }
      } catch { /* ignore */ }
    }
  } catch (e) { restartingErr.value = t('term.port_restart_failed', { msg: (e as Error).message || String(e) }); }
  finally { restarting.value = false; }
}

const wfTasksRef = ref<{ load?: () => Promise<void> } | null>(null);
const wfDialogOpen = ref(false);
const wfUploading = ref(false);
const wfUploadErr = ref('');
const wfUploadMsg = ref('');
const wfContent = ref('');
const wfZipFile = ref<File | null>(null);
const wfZipName = ref('');
const wfFileInput = ref<HTMLInputElement | null>(null);
const wfTargetGroups = ref<string[]>([]);
const wfTargetIds = ref<string[]>([]);
const wfExpiresAt = ref('');
const wfAuthGroups = computed(() => {
  const list = collab.state.value?.authGroups;
  return Array.isArray(list) ? list : [];
});
const wfMembers = computed(() => {
  const snap = collab.state.value;
  const me = String(snap?.identity?.machineId || '');
  const owned = (snap?.groups || []).find((g) => g && g.hubId === me) || null;
  return (owned?.members || []).filter((m) => m && m.machineId !== me);
});
function wfMemberLabel(m: { username?: string; employeeId?: string; machineId: string }): string {
  const name = String(m.username || '').trim();
  const emp = String(m.employeeId || '').trim();
  return emp && name ? `${emp} (${name})` : (emp || name || m.machineId);
}
function openWorkflowDialog() {
  wfUploadErr.value = '';
  wfUploadMsg.value = '';
  wfTargetGroups.value = [];
  wfTargetIds.value = [];
  wfExpiresAt.value = '';
  wfDialogOpen.value = true;
}
function closeWorkflowDialog() {
  if (wfUploading.value) return;
  wfDialogOpen.value = false;
}
function pickWorkflowZip() { wfFileInput.value?.click(); }
function isZipFileName(name: string): boolean { return /\.zip$/i.test(String(name || '').trim()); }
function wfErrorText(code: string, fallback: string): string {
  const map: Record<string, string> = {
    'empty-content': 'wfpub.content_required',
    'empty-zip': 'wfpub.zip_required',
    'not-zip': 'wfpub.zip_only',
  };
  return map[code] ? t(map[code]) : (code || fallback);
}
function onWorkflowFileChange(e: Event) {
  const input = e.target as HTMLInputElement;
  const file = input.files && input.files[0];
  input.value = '';
  if (!file) return;
  wfUploadErr.value = '';
  wfUploadMsg.value = '';
  if (!isZipFileName(file.name)) {
    wfZipFile.value = null;
    wfZipName.value = '';
    wfUploadErr.value = t('wfpub.zip_only');
    return;
  }
  wfZipFile.value = file;
  wfZipName.value = file.name;
}
async function publishWorkflow() {
  if (wfUploading.value) return;
  wfUploadErr.value = ''; wfUploadMsg.value = '';
  const content = wfContent.value.trim();
  if (!content) { wfUploadErr.value = t('wfpub.content_required'); return; }
  const file = wfZipFile.value;
  if (!file) { wfUploadErr.value = t('wfpub.zip_required'); return; }
  if (!isZipFileName(file.name)) { wfUploadErr.value = t('wfpub.zip_only'); return; }
  wfUploading.value = true;
  try {
    const form = new FormData();
    form.append('name', file.name);
    form.append('content', content);
    if (wfTargetGroups.value.length) form.append('toGroups', JSON.stringify(wfTargetGroups.value));
    if (wfTargetIds.value.length) form.append('toIds', JSON.stringify(wfTargetIds.value));
    if (wfExpiresAt.value) form.append('expiresAt', wfExpiresAt.value);
    form.append('file', file, file.name);
    const res = await fetch('/api/collab/workflows/publish', { method: 'POST', body: form });
    let data: any = {};
    try { data = await res.json(); } catch { data = {}; }
    if (!res.ok) throw new Error(wfErrorText(String(data.error || ''), data.message || `HTTP ${res.status}`));
    const n = Array.isArray(data?.task?.workflowIds) ? data.task.workflowIds.length : 0;
    wfUploadMsg.value = t('wfpub.published', { name: file.name, n });
    wfContent.value = '';
    wfZipFile.value = null;
    wfZipName.value = '';
    wfTargetGroups.value = [];
    wfTargetIds.value = [];
    wfExpiresAt.value = '';
    wfDialogOpen.value = false;
    await wfTasksRef.value?.load?.();
  } catch (e2) {
    wfUploadErr.value = t('wfpub.failed', { msg: (e2 as Error)?.message || String(e2) });
  } finally { wfUploading.value = false; }
}

onMounted(() => {
  void loadRemote();
  void loadServerMode();
  collab.refresh().catch(() => {});
  stateTimer = setInterval(() => {
    if (!remote.value.enabled) return;
    const exp = Number(remote.value.expiresAt) || 0;
    const now = Date.now();
    nowTs.value = now;
    if (exp > 0 && exp <= now && !expiring) {
      expiring = true;
      void loadRemote().finally(() => { expiring = false; });
    }
  }, 1000);
});
onBeforeUnmount(() => {
  if (stateTimer) { clearInterval(stateTimer); stateTimer = null; }
  if (tokenCopyTimer) { clearTimeout(tokenCopyTimer); tokenCopyTimer = null; }
});
</script>

<template>
  <div class="mm">
    <h3>{{ $t('master_mode.title') }}</h3>

    <div class="boxes">
    <fieldset class="groupbox serverbox">
      <legend>{{ $t('master_mode.server_settings_title') }}</legend>
      <section class="card">
        <div class="ch">
          <span>{{ $t('master_mode.server_mode_title') }}</span>
          <span class="badge" :class="{ ok: serverMode.enabled }">
            {{ serverMode.enabled ? $t('master_mode.on') : $t('master_mode.off') }}
          </span>
        </div>
        <div class="hint">{{ $t('master_mode.server_mode_hint') }}</div>
        <div class="row">
          <span class="kl">{{ $t('master_mode.server_switch') }}</span>
          <el-switch :model-value="serverMode.enabled" :disabled="serverBusy" :loading="serverBusy" @change="onServerModeSwitch" />
          <span v-if="serverModeMsg" class="authmsg">{{ serverModeMsg }}</span>
        </div>
        <div class="row">
          <span class="kl">{{ $t('master_mode.server_name') }}</span>
          <input v-model="serverNameInput" class="nameinput" :placeholder="$t('master_mode.server_name_ph')" @keyup.enter="saveServerName" />
          <button class="mvbtn" :disabled="serverNameSaving" @click="saveServerName">{{ $t('master_mode.server_name_save') }}</button>
          <span v-if="serverNameMsg" class="authmsg">{{ serverNameMsg }}</span>
        </div>
        <div v-if="serverNameErr" class="err">{{ serverNameErr }}</div>
        <div v-if="serverMode.needRestart" class="warn">
          {{ $t('remote.need_restart') }}
          <button class="mini" :disabled="restarting" @click="restartBackend">{{ restarting ? $t('term.port_restarting') : $t('term.port_restart') }}</button>
        </div>
        <div v-if="serverModeErr" class="err">{{ serverModeErr }}</div>
        <div v-if="restartingErr" class="err">{{ restartingErr }}</div>
      </section>

      <section class="card">
        <div class="ch">
          <span>{{ $t('master_mode.access_title') }}</span>
          <span class="badge" :class="{ ok: remote.enabled }">
            {{ remote.enabled ? $t('master_mode.on') : $t('master_mode.off') }}
          </span>
        </div>
        <div class="hint">{{ $t('master_mode.access_hint') }}</div>
        <div class="hint">{{ $t('master_mode.ttl_hint') }}</div>
        <div class="row">
          <span class="kl">{{ $t('master_mode.remote_switch') }}</span>
          <el-switch :model-value="remote.enabled" :disabled="busy" :loading="busy" @change="onRemoteSwitch" />
          <span v-if="remoteMsg" class="authmsg">{{ remoteMsg }}</span>
        </div>
        <template v-if="remote.enabled">
          <div v-if="remote.expiresAt" class="kv">
            <span class="kl">{{ $t('master_mode.expires') }}</span>
            <span>{{ $t('master_mode.expires_at', { time: fmtTime(Number(remote.expiresAt)) }) }}</span>
          </div>
          <div v-if="remote.expiresAt" class="kv">
            <span class="kl">{{ $t('master_mode.countdown') }}</span>
            <span class="countdown">{{ countdownText }}</span>
          </div>
          <div class="kv">
            <span class="kl">{{ $t('master_mode.user_access_title') }}</span>
            <a class="accessurl" :href="linkHint" target="_blank" rel="noopener" data-field="remote-access-url">{{ linkHint }}</a>
          </div>
          <div class="kv">
            <span class="kl">{{ $t('master_mode.access_token') }}</span>
            <code class="tokenval" data-field="remote-access-token">{{ remote.accessToken || '-' }}</code>
            <button class="mini" data-action="copy-remote-token" @click="copyRemoteToken">{{ remoteTokenCopied ? $t('master_mode.copied') : $t('master_mode.copy_token') }}</button>
          </div>
          <div class="kv">
            <span class="kl">{{ $t('master_mode.web_allow_title') }}</span>
            <span class="badge" :class="{ ok: remote.webEnabled }" data-field="remote-web-status">{{ remote.webEnabled ? $t('master_mode.web_allowed') : $t('master_mode.web_not_allowed') }}</span>
          </div>
          <template v-if="remote.webEnabled">
            <div class="hint">{{ $t('master_mode.web_enabled_msg') }}</div>
            <div class="row">
              <button class="mini" data-action="disable-remote-web" :disabled="busy" @click="disableRemoteWeb">{{ $t('master_mode.web_disable_btn') }}</button>
            </div>
          </template>
          <template v-else>
            <div class="hint">{{ $t('master_mode.web_allow_hint') }}</div>
            <div class="row">
              <el-checkbox v-model="remoteAllowWebChecked" :disabled="busy" data-field="remote-web-checkbox">{{ $t('master_mode.web_allow_checkbox') }}</el-checkbox>
              <el-button size="small" type="primary" :disabled="busy || !remoteAllowWebChecked" data-action="allow-remote-web" @click="allowRemoteWeb">{{ $t('master_mode.web_allow_btn') }}</el-button>
            </div>
          </template>
        </template>
        <div v-if="noUsers" class="warn">{{ $t('master_mode.no_users') }}</div>
        <div v-if="remote.needRestart" class="warn">
          {{ $t('remote.need_restart') }}
          <button class="mini" :disabled="restarting" @click="restartBackend">{{ restarting ? $t('term.port_restarting') : $t('term.port_restart') }}</button>
        </div>
        <div v-if="remoteErr" class="err">{{ remoteErr }}</div>
      </section>

      <el-dialog v-model="remoteConfirmOpen" :title="$t('remote.warn_title')" width="520px" append-to-body data-dialog="remote-enable-confirm">
        <div class="rcwarn">{{ $t('remote.warn_body') }}</div>
        <div class="rcphrase">
          <span>{{ $t('remote.ttl') }}</span>
          <el-select v-model="remoteTtlHours" size="small" style="width: 150px" data-field="remote-ttl-select">
            <el-option v-for="o in remoteTtlOptions" :key="o.value" :label="o.label" :value="o.value" />
          </el-select>
        </div>
        <div class="rcphrase">
          <span>{{ $t('remote.confirm_hint') }}</span>
          <code data-field="remote-confirm-phrase">{{ remoteConfirmPhrase }}</code>
          <button class="mini" type="button" data-action="copy-remote-confirm-phrase" @click="copyRemotePhrase">{{ remotePhraseCopied ? $t('remote.copy_phrase_done') : $t('remote.copy_phrase') }}</button>
        </div>
        <el-input
          v-model="remoteConfirmText"
          data-field="remote-confirm-input"
          :placeholder="$t('remote.confirm_placeholder')"
          @keyup.enter="confirmEnableRemote"
        />
        <div v-if="remoteConfirmErr" class="err">{{ remoteConfirmErr }}</div>
        <template #footer>
          <el-button size="small" @click="remoteConfirmOpen = false">{{ $t('common.cancel') }}</el-button>
          <el-button
            size="small"
            type="danger"
            data-action="confirm-enable-remote"
            :disabled="remoteConfirmText.trim() !== remoteConfirmPhrase"
            @click="confirmEnableRemote"
          >{{ $t('master_mode.enable') }}</el-button>
        </template>
      </el-dialog>

      <section v-if="isHub" class="card">
        <div class="wfpub-title">{{ $t('wfpub.publish_title') }}</div>
        <div class="wfpub-hint">{{ $t('wfpub.publish_hint') }}</div>
        <div class="row">
          <button class="mvbtn primary" @click="openWorkflowDialog">{{ $t('wfpub.upload') }}</button>
          <span v-if="wfUploadMsg" class="authmsg">{{ wfUploadMsg }}</span>
        </div>
      </section>
      <div v-else class="wfpub-hint">{{ $t('wfpub.hub_only') }}</div>

      <WorkflowPublishTasks v-if="isHub" ref="wfTasksRef" />
    </fieldset>
    <fieldset class="groupbox clientbox">
      <ClientSettings @changed="onClientChanged" />
    </fieldset>
    </div>

    <el-dialog
      v-model="wfDialogOpen"
      :title="$t('wfpub.publish_title')"
      width="560px"
      :close-on-click-modal="false"
      :close-on-press-escape="!wfUploading"
      :show-close="!wfUploading"
    >
      <div class="wfdialog">
        <div class="hint">{{ $t('wfpub.publish_hint') }}</div>
        <div class="wffield">
          <span class="wflabel"><span class="req" aria-hidden="true">*</span>{{ $t('wfpub.content_label') }}</span>
          <el-input v-model="wfContent" type="textarea" :rows="4" :placeholder="$t('wfpub.content_ph')" />
        </div>
        <div class="wffield">
          <span class="wflabel"><span class="req" aria-hidden="true">*</span>{{ $t('wfpub.zip_label') }}</span>
          <div class="row">
            <input ref="wfFileInput" class="wffile" type="file" accept=".zip,application/zip" @change="onWorkflowFileChange" />
            <button class="mvbtn" :disabled="wfUploading" @click="pickWorkflowZip">{{ $t('wfpub.pick_zip') }}</button>
            <span class="wfzip">{{ wfZipName || $t('wfpub.no_zip') }}</span>
          </div>
        </div>
        <div class="wffield">
          <span class="wflabel">{{ $t('wfpub.target_groups') }}</span>
          <el-select v-model="wfTargetGroups" multiple filterable clearable collapse-tags style="width: 100%" :placeholder="$t('wfpub.target_none')">
            <el-option v-for="g in wfAuthGroups" :key="g" :label="g" :value="g" />
          </el-select>
        </div>
        <div class="wffield">
          <span class="wflabel">{{ $t('wfpub.target_people') }}</span>
          <el-select v-model="wfTargetIds" multiple filterable clearable collapse-tags style="width: 100%" :placeholder="$t('wfpub.target_none')">
            <el-option v-for="m in wfMembers" :key="m.machineId" :label="wfMemberLabel(m)" :value="m.machineId" />
          </el-select>
        </div>
        <div class="wffield">
          <span class="wflabel">{{ $t('wfpub.expires') }}</span>
          <el-date-picker v-model="wfExpiresAt" type="datetime" value-format="YYYY-MM-DD HH:mm:ss" clearable style="width: 100%" :placeholder="$t('wfpub.expires_ph')" />
        </div>
        <div class="hint">{{ $t('wfpub.target_hint') }}</div>
        <div v-if="wfUploadErr" class="err">{{ wfUploadErr }}</div>
      </div>
      <template #footer>
        <div class="wffooter">
          <button class="mvbtn" :disabled="wfUploading" @click="closeWorkflowDialog">{{ $t('common.cancel') }}</button>
          <button class="mvbtn primary" :disabled="wfUploading" @click="publishWorkflow">
            {{ wfUploading ? $t('wfpub.uploading') : $t('wfpub.confirm') }}
          </button>
        </div>
      </template>
    </el-dialog>
  </div>
</template>

<style scoped>
.mm { flex: 1; min-width: 0; display: flex; flex-direction: column; gap: 12px; height: 100%; overflow: auto; padding: 14px; box-sizing: border-box; }
.mm h3 { margin: 0; font-size: 16px; color: var(--tx1); }
.card { border: 1px solid var(--bd); border-radius: 8px; padding: 12px 14px; background: var(--bg2); display: flex; flex-direction: column; gap: 8px; }
.boxes { display: flex; gap: 12px; align-items: flex-start; }
.groupbox { flex: 1 1 0; margin: 0; padding: 12px 14px; border: 1px solid var(--bd); border-radius: 8px; min-width: 0; display: flex; flex-direction: column; gap: 12px; }
.serverbox { flex: 7 1 0; }
.clientbox { flex: 3 1 0; }
.groupbox > legend { padding: 0 6px; font-size: 13px; font-weight: 700; color: var(--tx1); }
.groupbox > .card { border: none; padding: 0; background: transparent; }
.groupbox > .wpt { border: none; padding: 0; background: transparent; }
.ch { display: flex; align-items: center; gap: 8px; font-weight: 700; color: var(--tx1); }
.wfpub-title { font-size: 16px; font-weight: 700; line-height: 1.4; color: var(--tx1); }
.wfpub-hint { font-size: 13px; line-height: 1.6; color: var(--tx1); }
.badge { font-size: 11px; font-weight: 400; border: 1px solid var(--bd); border-radius: 999px; padding: 1px 8px; color: var(--tx4); }
.badge.ok { color: var(--ac2); border-color: var(--ac2); }
.hint { color: var(--tx4); font-size: 12px; line-height: 1.6; }
.row { display: flex; align-items: center; gap: 8px; flex-wrap: wrap; }
.mvbtn { background: var(--bg4); border: 1px solid var(--bd); color: var(--tx2); border-radius: 4px; padding: 5px 12px; cursor: pointer; font-size: 12px; }
.mvbtn:hover { border-color: var(--ac2); color: var(--ac2); }
.mvbtn.primary { background: var(--ac); border-color: var(--ac); color: var(--onac); }
.mvbtn.danger { color: var(--err); border-color: var(--err); }
.mini { background: none; border: 1px solid var(--bd); color: var(--tx2); border-radius: 4px; padding: 2px 8px; cursor: pointer; font-size: 11px; font-family: inherit; }
.kv { display: flex; align-items: center; gap: 8px; font-size: 12px; color: var(--tx2); flex-wrap: wrap; }
.srvname { display: inline-flex; align-items: center; gap: 6px; }
.online-breath { display: inline-block; width: 8px; height: 8px; border-radius: 50%; background: #2ecc71; box-shadow: 0 0 0 0 rgba(46, 204, 113, .6); animation: srv-breath 1.6s ease-in-out infinite; }
@keyframes srv-breath {
  0% { opacity: .65; box-shadow: 0 0 0 0 rgba(46, 204, 113, .55); }
  50% { opacity: 1; box-shadow: 0 0 0 6px rgba(46, 204, 113, 0); }
  100% { opacity: .65; box-shadow: 0 0 0 0 rgba(46, 204, 113, 0); }
}
.kl { color: var(--tx4); }
.kv code { background: var(--bg4); border: 1px solid var(--bd); border-radius: 4px; padding: 2px 6px; font-family: ui-monospace, Consolas, monospace; font-size: 12px; word-break: break-all; }
.countdown { font-family: ui-monospace, Consolas, monospace; font-weight: 700; color: var(--ac2); }
.joininput { flex: 1; min-width: 220px; background: var(--bg4); border: 1px solid var(--bd); color: var(--tx); border-radius: 4px; padding: 6px 8px; box-sizing: border-box; }
.addrinput { width: 150px; background: var(--bg4); border: 1px solid var(--bd); color: var(--tx); border-radius: 4px; padding: 3px 6px; box-sizing: border-box; }
.portinput { width: 80px; background: var(--bg4); border: 1px solid var(--bd); color: var(--tx); border-radius: 4px; padding: 3px 6px; box-sizing: border-box; }
.colon { color: var(--tx4); }
.nameinput { flex: 1; min-width: 160px; background: var(--bg4); border: 1px solid var(--bd); color: var(--tx); border-radius: 4px; padding: 5px 8px; box-sizing: border-box; }
.authmsg { color: var(--ac2); font-size: 12px; }
.joinok { display: flex; flex-direction: column; gap: 4px; margin-top: 6px; padding: 8px 10px; border: 1px solid color-mix(in srgb, var(--ac2) 45%, var(--bd)); border-radius: 6px; background: color-mix(in srgb, var(--ac2) 8%, transparent); }
.joinok-title { font-weight: 700; color: var(--ac2); font-size: 13px; }
.wffield { display: flex; flex-direction: column; gap: 4px; }
.wflabel { font-size: 12px; color: var(--tx4); }
.req { color: var(--err); margin-right: 4px; font-weight: 700; }
.wfzip { font-size: 12px; color: var(--tx4); word-break: break-all; }
.wfdialog { display: flex; flex-direction: column; gap: 10px; }
.wffooter { display: flex; justify-content: flex-end; gap: 8px; }
.wffile { display: none; }
.autochk { display: inline-flex; align-items: center; gap: 6px; font-size: 13px; color: var(--tx1); cursor: pointer; }
.autochk input { cursor: pointer; }
.modalmask { position: fixed; inset: 0; background: rgba(0, 0, 0, .45); display: flex; align-items: center; justify-content: center; z-index: 3000; }
.modaldlg { width: min(460px, calc(100vw - 32px)); background: var(--bg1); border: 1px solid var(--bd); border-radius: 10px; padding: 18px; display: flex; flex-direction: column; gap: 10px; box-shadow: 0 12px 40px rgba(0, 0, 0, .35); }
.modalttl { font-size: 15px; font-weight: 700; color: var(--tx1); }
.modalrow { justify-content: flex-end; margin-top: 4px; }
.err { color: var(--err); font-size: 12px; }
.warn { color: #e0a800; font-size: 12px; }
.rcwarn { color: #e0a800; font-size: 13px; line-height: 1.6; margin-bottom: 10px; }
.rcphrase { display: flex; align-items: center; gap: 8px; flex-wrap: wrap; margin-bottom: 10px; font-size: 12px; color: var(--tx2); }
.rcphrase code { background: var(--bg1); border: 1px solid var(--bd); border-radius: 4px; padding: 3px 6px; color: var(--tx1); }
.accessurl { color: var(--ac2); font-size: 12px; text-decoration: none; overflow-wrap: anywhere; }
.accessurl:hover { text-decoration: underline; }
.tokenval { max-width: 100%; overflow-wrap: anywhere; font-family: ui-monospace, Consolas, monospace; font-size: 11px; background: var(--bg1); border: 1px solid var(--bd); border-radius: 4px; padding: 3px 6px; color: var(--tx2); }
</style>
