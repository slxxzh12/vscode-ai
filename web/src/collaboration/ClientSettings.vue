<script setup lang="ts">
import { computed, nextTick, onBeforeUnmount, onMounted, ref, watch } from 'vue';
import { t } from '../i18n';
import { useCollab } from './useCollab';
import { pendingWorkflowList, clearWorkflowList } from '../uiIntents';
import { requestSchedulerOpen } from '../scheduler/schedulerIntent';

interface PendingWorkflowTask {
  id: string;
  name?: string;
  content?: string;
  workflowIds?: string[];
  workflows?: { id: string; label?: string }[];
  createdAt?: number;
}
interface ReceivedWorkflowTask extends PendingWorkflowTask {
  groupId?: string;
  targets?: { machineId?: string; status?: string; local?: boolean; error?: string | null }[];
  schedulerJobs?: { schedulerTaskId?: string; jobId?: string; workflowId?: string; status?: string }[];
}

const emit = defineEmits<{ (e: 'changed'): void }>();
const collab = useCollab();

const addOpen = ref(false);
const joinInput = ref('');
const joinErr = ref('');
const joinResult = ref<{ username: string; employeeId: string; serverName: string; serverAddress: string } | null>(null);
const joinedGroup = computed(() => {
  const snap = collab.state.value;
  if (!snap) return null;
  const me = snap.identity?.machineId || '';
  const list = (snap.groups || []).filter((g) => g.hubId && g.hubId !== me);
  return list.find((g) => (g.members || []).some((m) => m && m.machineId === me)) || null;
});
const joinedServerName = computed(() => {
  const g = joinedGroup.value;
  if (!g) return '';
  const hub = (g.members || []).find((m) => m.machineId === g.hubId);
  return String(g.serverName || hub?.username || hub?.employeeId || g.name || '').trim();
});
const myJoinedMember = computed(() => {
  const g = joinedGroup.value;
  if (!g) return null;
  const me = collab.state.value?.identity?.machineId || '';
  return (g.members || []).find((m) => m && m.machineId === me) || null;
});
const myJwtEmployeeId = computed(() => {
  const m = myJoinedMember.value;
  const id = collab.state.value?.identity;
  return String(m?.authEmployeeId || m?.employeeId || id?.employeeId || '').trim();
});
const myJwtName = computed(() => {
  const m = myJoinedMember.value;
  const id = collab.state.value?.identity;
  return String(m?.authName || m?.name || m?.authUsername || m?.username || id?.name || id?.username || '').trim();
});
const hubHostInput = ref('');
const hubPortInput = ref('');
const hubAddrSaving = ref(false);
const hubAddrMsg = ref('');
const hubAddrErr = ref('');
function syncHubAddress() {
  const g = joinedGroup.value;
  if (!g) { hubHostInput.value = ''; hubPortInput.value = ''; return; }
  const hub = (g.members || []).find((m) => m.machineId === g.hubId);
  hubHostInput.value = String(hub?.host || '').trim();
  const port = Number(hub?.port) || 0;
  hubPortInput.value = port ? String(port) : '';
}
watch(() => joinedGroup.value?.id || '', () => { hubAddrMsg.value = ''; hubAddrErr.value = ''; syncHubAddress(); }, { immediate: true });
async function saveHubAddress() {
  const g = joinedGroup.value;
  if (!g || hubAddrSaving.value) return;
  const host = hubHostInput.value.trim();
  const port = Number(hubPortInput.value);
  hubAddrErr.value = ''; hubAddrMsg.value = '';
  if (!host || !Number.isInteger(port) || port < 1 || port > 65535) {
    hubAddrErr.value = t('master_mode.hub_address_invalid');
    return;
  }
  hubAddrSaving.value = true;
  try {
    const r = await collab.updateHubAddress(g.id, host, port);
    if (r.code !== 'joined') {
      const code = String(r.code || 'unreachable');
      const key = `master_mode.hub_address_err.${code}`;
      const text = t(key);
      hubAddrErr.value = text === key ? t('collab.join_link.failed', { code }) : text;
      return;
    }
    await loadHubStatus();
    hubAddrMsg.value = t('master_mode.hub_address_saved');
    emit('changed');
  } catch (e) {
    hubAddrErr.value = t('master_mode.hub_address_failed', { msg: (e as Error)?.message || String(e) });
  } finally { hubAddrSaving.value = false; }
}
const hubOnline = ref(false);
async function loadHubStatus() {
  const g = joinedGroup.value;
  if (!g) { hubOnline.value = false; return; }
  try {
    const r = await fetch(`/api/collab/hub-status?groupId=${encodeURIComponent(g.id || '')}`)
      .then((x) => (x.ok ? x.json() : {})) as { online?: boolean };
    hubOnline.value = !!r.online;
  } catch { hubOnline.value = false; }
}
const autoRun = ref(false);
const autoRunBusy = ref(false);
const autoRunMsg = ref('');
const autoRunErr = ref('');
const askAutoOpen = ref(false);
const askAutoChecked = ref(false);

const pendingTasks = ref<PendingWorkflowTask[]>([]);
const receivedTasks = ref<ReceivedWorkflowTask[]>([]);
const pendingBusy = ref('');
const pendingAction = ref<'' | 'reject' | 'run'>('');
const pendingErr = ref('');
const pendingHighlight = ref(false);
const pendingSectionRef = ref<HTMLElement | null>(null);

async function loadPendingTasks() {
  try {
    const [r, tRes] = await Promise.all([
      fetch('/api/collab/workflows/pending').then((x) => (x.ok ? x.json() : { tasks: [] })).catch(() => ({ tasks: [] })),
      fetch('/api/collab/workflows/tasks').then((x) => (x.ok ? x.json() : { tasks: [] })).catch(() => ({ tasks: [] })),
    ]);
    pendingTasks.value = Array.isArray(r && r.tasks) ? r.tasks : [];
    receivedTasks.value = Array.isArray(tRes && tRes.tasks) ? tRes.tasks : [];
  } catch { pendingTasks.value = []; receivedTasks.value = []; }
}
function localTargetOf(task: ReceivedWorkflowTask) {
  const list = Array.isArray(task.targets) ? task.targets : [];
  const me = String(collab.state.value?.identity?.machineId || '');
  return list.find((tg) => tg && tg.local === true)
    || (me ? list.find((tg) => tg && tg.machineId === me) : null)
    || null;
}
const visibleReceivedTasks = computed(() => {
  const gid = joinedGroup.value?.id || '';
  return receivedTasks.value
    .filter((task) => {
      if (!task || !task.id) return false;
      if (gid && task.groupId && task.groupId !== gid) return false;
      return !!localTargetOf(task);
    })
    .slice()
    .sort((a, b) => (Number(b.createdAt) || 0) - (Number(a.createdAt) || 0))
    .slice(0, 20);
});
function receivedTaskStatus(task: ReceivedWorkflowTask): string {
  return String(localTargetOf(task)?.status || 'pending');
}
function receivedTaskStatusText(task: ReceivedWorkflowTask): string {
  const key = `wfpub.status_${receivedTaskStatus(task)}`;
  const text = t(key);
  return text === key ? receivedTaskStatus(task) : text;
}
function pickSchedulerJob(task: ReceivedWorkflowTask) {
  const list = Array.isArray(task.schedulerJobs) ? task.schedulerJobs.filter((j) => j && j.schedulerTaskId) : [];
  if (!list.length) return null;
  return list.find((j) => j.status === 'running') || list.find((j) => j.status === 'failed') || list[0];
}
function openReceivedTask(task: ReceivedWorkflowTask) {
  const job = pickSchedulerJob(task);
  if (!job) return;
  requestSchedulerOpen({ taskId: job.schedulerTaskId || '', jobId: job.jobId || '', selectOnly: true });
}
async function rejectPendingTask(task: PendingWorkflowTask) {
  const id = String(task.id || '');
  if (!id || pendingBusy.value) return;
  pendingBusy.value = id;
  pendingAction.value = 'reject';
  pendingErr.value = '';
  try {
    const res = await fetch(`/api/collab/workflows/pending/${encodeURIComponent(id)}/reject`, { method: 'POST' });
    const data = await res.json().catch(() => ({}));
    if (!res.ok) throw new Error(String((data as any)?.error || `HTTP ${res.status}`));
    await loadPendingTasks();
  } catch (e) {
    pendingErr.value = t('wfpend.reject_failed', { msg: (e as Error)?.message || String(e) });
  } finally { pendingBusy.value = ''; pendingAction.value = ''; }
}
async function runPendingTask(task: PendingWorkflowTask) {
  const id = String(task.id || '');
  if (!id || pendingBusy.value) return;
  pendingBusy.value = id;
  pendingAction.value = 'run';
  pendingErr.value = '';
  try {
    const res = await fetch(`/api/collab/workflows/pending/${encodeURIComponent(id)}/run`, { method: 'POST' });
    const data = await res.json().catch(() => ({}));
    if (!res.ok) throw new Error(String((data as any)?.error || `HTTP ${res.status}`));
    await loadPendingTasks();
  } catch (e) {
    pendingErr.value = t('wfpend.run_failed', { msg: (e as Error)?.message || String(e) });
  } finally { pendingBusy.value = ''; pendingAction.value = ''; }
}
function pendingWorkflowLabel(task: PendingWorkflowTask): string {
  const names = (task.workflows || []).map((w) => w.label || w.id).filter(Boolean);
  return names.length ? names.join(', ') : (task.name || '-');
}
function pendingWorkflowTitle(task: PendingWorkflowTask): string {
  return String(task.content || '').trim() || pendingWorkflowLabel(task);
}
function fmtPendingTime(ms?: number): string {
  if (!ms) return '-';
  try { return new Date(ms).toLocaleString(); } catch { return '-'; }
}
function highlightPendingList() {
  pendingHighlight.value = true;
  nextTick(() => {
    try { pendingSectionRef.value?.scrollIntoView({ behavior: 'smooth', block: 'center' }); } catch { /* ignore */ }
  });
  setTimeout(() => { pendingHighlight.value = false; }, 2500);
}

async function loadAutoRun() {
  try {
    const r = await fetch('/api/collab/workflow-auto-run').then((x) => x.json());
    autoRun.value = !!r.enabled;
  } catch { /* ignore */ }
}
async function saveAutoRun(enabled: boolean) {
  autoRunBusy.value = true; autoRunErr.value = ''; autoRunMsg.value = '';
  try {
    const r = await fetch('/api/collab/workflow-auto-run', {
      method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ enabled }),
    }).then((x) => x.json());
    if (r.error) throw new Error(r.error);
    autoRun.value = !!r.enabled;
    autoRunMsg.value = t('master_mode.auto_workflow_saved');
    void loadPendingTasks();
    setTimeout(() => { autoRunMsg.value = ''; }, 1500);
  } catch (e) {
    autoRunErr.value = t('master_mode.auto_workflow_failed', { msg: (e as Error)?.message || String(e) });
    autoRun.value = !enabled;
  } finally { autoRunBusy.value = false; }
}
function onAutoRunToggle(e: Event) {
  const checked = (e.target as HTMLInputElement).checked;
  void saveAutoRun(checked);
}
async function confirmAskAutoRun() {
  await saveAutoRun(askAutoChecked.value);
  if (!autoRunErr.value) askAutoOpen.value = false;
}

function openAddClient() {
  joinErr.value = '';
  addOpen.value = true;
}
async function join() {
  joinErr.value = '';
  try {
    const u = new URL(joinInput.value.trim());
    const token = u.searchParams.get('access') || '';
    const port = Number(u.port || (u.protocol === 'https:' ? 443 : 80));
    if (!token || !u.hostname || !port) throw new Error(t('collab.join_link.invalid'));
    const r = await collab.join(u.hostname, port, token);
    if (r.code !== 'joined') throw new Error(t('collab.join_link.failed', { code: r.code }));
    await collab.refresh();
    void loadHubStatus();
    const snap = collab.state.value;
    const hub = r.group && Array.isArray(r.group.members)
      ? r.group.members.find((m) => m.machineId === r.group!.hubId)
      : null;
    const joinUserName = String(r.user?.username || snap?.identity?.username || '').trim();
    const joinEmployeeId = String(r.user?.employeeId || snap?.identity?.employeeId || '').trim();
    const joinServerName = String(r.serverName || r.group?.serverName || hub?.username || '').trim();
    joinResult.value = {
      username: joinUserName,
      employeeId: joinEmployeeId,
      serverName: joinServerName,
      serverAddress: `${u.hostname}:${port}`,
    };
    joinInput.value = '';
    addOpen.value = false;
    askAutoChecked.value = false;
    askAutoOpen.value = true;
    emit('changed');
  } catch (e) { joinErr.value = (e as Error).message || String(e); }
}

let hubTimer: ReturnType<typeof setInterval> | null = null;
let pendingTimer: ReturnType<typeof setInterval> | null = null;
watch(pendingWorkflowList, (v) => {
  if (!v) return;
  clearWorkflowList();
  highlightPendingList();
}, { immediate: true });
onMounted(() => {
  void loadAutoRun();
  void loadPendingTasks();
  collab.refresh().then(() => loadHubStatus()).catch(() => {});
  hubTimer = setInterval(() => { void loadHubStatus(); }, 10000);
  pendingTimer = setInterval(() => { void loadPendingTasks(); }, 10000);
});
onBeforeUnmount(() => {
  if (hubTimer) { clearInterval(hubTimer); hubTimer = null; }
  if (pendingTimer) { clearInterval(pendingTimer); pendingTimer = null; }
});
defineExpose({ openAddClient });
</script>

<template>
  <section class="cs">
    <div v-if="joinedGroup" class="cs-jwt-id" data-section="client-jwt-identity">
      <span class="cs-jwt-label">{{ $t('auth.col.employee_id') }}</span>
      <span class="cs-jwt-val">{{ myJwtEmployeeId || '-' }}</span>
      <span class="cs-jwt-label">{{ $t('auth.col.user') }}</span>
      <span class="cs-jwt-val">{{ myJwtName || '-' }}</span>
    </div>
    <div class="cs-head">
      <div class="cs-title">
        <h4>{{ $t('master_mode.client_settings_title') }}</h4>
        <span v-if="joinedGroup" class="cs-srv">
          <span class="online-breath" :class="{ on: hubOnline }" />
          <span>{{ joinedServerName || '-' }}</span>
        </span>
      </div>
      <button class="mvbtn primary add-client-big" data-action="add-client" @click="openAddClient">{{ $t('master_mode.add_client') }}</button>
    </div>

    <section class="card">
      <div class="ch">
        <span>{{ $t('master_mode.auto_workflow_title') }}</span>
        <span class="badge" :class="{ ok: autoRun }">{{ autoRun ? $t('master_mode.on') : $t('master_mode.off') }}</span>
      </div>
      <div class="hint">{{ $t('master_mode.auto_workflow_hint') }}</div>
      <label class="autochk">
        <input type="checkbox" :checked="autoRun" :disabled="autoRunBusy" @change="onAutoRunToggle" />
        <span>{{ $t('master_mode.auto_workflow_label') }}</span>
      </label>
      <div v-if="autoRunMsg" class="authmsg">{{ autoRunMsg }}</div>
      <div v-if="autoRunErr" class="err">{{ autoRunErr }}</div>
    </section>

    <section
      v-if="joinedGroup"
      ref="pendingSectionRef"
      class="card pending-card"
      :class="{ highlight: pendingHighlight }"
      data-section="server-workflow-pending"
    >
      <div class="ch">
        <span>{{ $t('wfpend.title') }}</span>
        <span class="badge" :class="{ warn: pendingTasks.length > 0 }">{{ pendingTasks.length + visibleReceivedTasks.length }}</span>
      </div>
      <div class="hint">{{ autoRun ? $t('wfpend.hint_auto') : $t('wfpend.hint') }}</div>
      <template v-if="!autoRun">
        <div v-if="!pendingTasks.length" class="hint">{{ $t('wfpend.empty') }}</div>
        <div v-else class="pend-list">
          <div v-for="task in pendingTasks" :key="task.id" class="pend-item" data-action="pending-workflow-item">
            <div class="pend-main">
              <div class="pend-title" :title="pendingWorkflowTitle(task)">{{ pendingWorkflowTitle(task) }}</div>
              <div class="pend-meta">
                <span>{{ pendingWorkflowLabel(task) }}</span>
                <span>{{ fmtPendingTime(task.createdAt) }}</span>
              </div>
            </div>
            <div class="pend-actions">
              <button
                class="mvbtn primary"
                data-action="run-pending-workflow"
                :disabled="pendingBusy === task.id"
                @click="runPendingTask(task)"
              >{{ pendingBusy === task.id && pendingAction === 'run' ? $t('wfpend.running') : $t('wfpend.run') }}</button>
              <button
                class="mvbtn reject-btn"
                data-action="reject-pending-workflow"
                :disabled="pendingBusy === task.id"
                @click="rejectPendingTask(task)"
              >{{ pendingBusy === task.id && pendingAction === 'reject' ? $t('wfpend.rejecting') : $t('wfpend.reject') }}</button>
            </div>
          </div>
        </div>
      </template>
      <div class="pend-sub">{{ $t('wfpend.received_title') }}</div>
      <div v-if="!visibleReceivedTasks.length" class="hint">{{ $t('wfpend.received_empty') }}</div>
      <div v-else class="pend-list">
        <div v-for="task in visibleReceivedTasks" :key="`recv-${task.id}`" class="pend-item" data-action="received-workflow-item">
          <div class="pend-main">
            <div class="pend-title" :title="pendingWorkflowTitle(task)">{{ pendingWorkflowTitle(task) }}</div>
            <div class="pend-meta">
              <span>{{ pendingWorkflowLabel(task) }}</span>
              <span>{{ fmtPendingTime(task.createdAt) }}</span>
              <span class="recv-status" :class="receivedTaskStatus(task)">{{ receivedTaskStatusText(task) }}</span>
            </div>
          </div>
          <div class="pend-actions">
            <button
              v-if="pickSchedulerJob(task)"
              class="mvbtn"
              data-action="open-received-workflow"
              @click="openReceivedTask(task)"
            >{{ $t('wfpend.open_job') }}</button>
          </div>
        </div>
      </div>
      <div v-if="pendingErr" class="err">{{ pendingErr }}</div>
    </section>

    <section v-if="joinedGroup" class="card">
      <div class="ch">{{ $t('master_mode.connected_server') }}</div>
      <div class="kv">
        <span class="kl">{{ $t('master_mode.server_name') }}</span>
        <span class="srvname">
          <span v-if="hubOnline" class="online-breath on" :title="$t('usage.online')" />
          <span>{{ joinedServerName || '-' }}</span>
        </span>
      </div>
      <div class="kv">
        <span class="kl">{{ $t('master_mode.server_address') }}</span>
        <input v-model="hubHostInput" class="addrinput" :placeholder="'192.168.x.x'" @keyup.enter="saveHubAddress" />
        <span class="colon">:</span>
        <input v-model="hubPortInput" class="portinput" type="number" min="1" max="65535" placeholder="22222" @keyup.enter="saveHubAddress" />
        <button class="mvbtn" :disabled="hubAddrSaving" @click="saveHubAddress">{{ $t('master_mode.hub_address_save') }}</button>
      </div>
      <div class="hint">{{ $t('master_mode.hub_address_hint') }}</div>
      <div v-if="hubAddrMsg" class="authmsg">{{ hubAddrMsg }}</div>
      <div v-if="hubAddrErr" class="err">{{ hubAddrErr }}</div>
    </section>

    <el-dialog
      v-model="addOpen"
      :title="$t('master_mode.client_config_title')"
      width="560px"
      :close-on-click-modal="false"
      :close-on-press-escape="true"
      append-to-body
    >
      <div class="cs-dialog">
        <div class="hint">{{ $t('master_mode.join_link_hint') }}</div>
        <div class="wffield">
          <span class="wflabel">{{ $t('master_mode.remote_invite_link') }}</span>
          <input v-model="joinInput" class="joininput" :placeholder="$t('collab.join_link.placeholder')" @keyup.enter="join" />
        </div>
        <div class="hint">{{ $t('master_mode.join_hint') }}</div>
        <div v-if="joinErr" class="err">{{ joinErr }}</div>
        <div v-if="joinResult" class="joinok">
          <div class="joinok-title">{{ $t('collab.join_link.success') }}</div>
          <div class="kv">
            <span class="kl">{{ $t('collab.join_link.username') }}</span>
            <span>{{ joinResult.username || '-' }}</span>
          </div>
          <div class="kv">
            <span class="kl">{{ $t('collab.join_link.employee_id') }}</span>
            <span>{{ joinResult.employeeId || '-' }}</span>
          </div>
          <div class="kv">
            <span class="kl">{{ $t('master_mode.server_name') }}</span>
            <span>{{ joinResult.serverName || '-' }}</span>
          </div>
          <div class="kv">
            <span class="kl">{{ $t('master_mode.server_address') }}</span>
            <code>{{ joinResult.serverAddress || '-' }}</code>
          </div>
        </div>
      </div>
      <template #footer>
        <div class="row modalrow">
          <button class="mvbtn" @click="addOpen = false">{{ $t('common.cancel') }}</button>
          <button class="mvbtn primary add-client-big" data-action="add-client-join" @click="join">{{ $t('collab.join_link.join') }}</button>
        </div>
      </template>
    </el-dialog>

    <div v-if="askAutoOpen" class="modalmask">
      <div class="modaldlg">
        <template v-if="joinResult">
          <div class="modalttl">{{ $t('collab.join_link.success') }}</div>
          <div class="joinok">
            <div class="kv">
              <span class="kl">{{ $t('collab.join_link.username') }}</span>
              <span>{{ joinResult.username || '-' }}</span>
            </div>
            <div class="kv">
              <span class="kl">{{ $t('collab.join_link.employee_id') }}</span>
              <span>{{ joinResult.employeeId || '-' }}</span>
            </div>
            <div class="kv">
              <span class="kl">{{ $t('master_mode.server_name') }}</span>
              <span>{{ joinResult.serverName || '-' }}</span>
            </div>
            <div class="kv">
              <span class="kl">{{ $t('master_mode.server_address') }}</span>
              <code>{{ joinResult.serverAddress || '-' }}</code>
            </div>
          </div>
        </template>
        <div class="modalttl">{{ $t('master_mode.auto_workflow_ask_title') }}</div>
        <div class="hint">{{ $t('master_mode.auto_workflow_ask_desc') }}</div>
        <label class="autochk">
          <input v-model="askAutoChecked" type="checkbox" />
          <span>{{ $t('master_mode.auto_workflow_label') }}</span>
        </label>
        <div class="row modalrow">
          <button class="mvbtn primary" :disabled="autoRunBusy" @click="confirmAskAutoRun">{{ $t('common.ok') }}</button>
          <button class="mvbtn" :disabled="autoRunBusy" @click="askAutoOpen = false">{{ $t('master_mode.auto_workflow_later') }}</button>
        </div>
        <div v-if="autoRunErr" class="err">{{ autoRunErr }}</div>
      </div>
    </div>
  </section>
</template>

<style scoped>
.cs { border: 1px solid var(--bd); border-radius: 8px; padding: 10px 12px; background: var(--bg2); display: flex; flex-direction: column; gap: 10px; }
.cs-jwt-id { display: flex; align-items: center; gap: 10px; flex-wrap: wrap; padding: 8px 12px; border: 1px solid color-mix(in srgb, var(--ac2) 45%, var(--bd)); border-radius: 6px; background: color-mix(in srgb, var(--ac2) 8%, transparent); }
.cs-jwt-label { font-size: 13px; color: var(--tx4); }
.cs-jwt-val { font-size: 16px; font-weight: 700; color: var(--tx1); }
.cs-head { display: flex; align-items: center; gap: 8px; }
.cs-title { display: flex; align-items: center; gap: 10px; flex: 1; min-width: 0; }
.cs-title h4 { margin: 0; font-size: 13px; color: var(--tx1); }
.cs-srv { display: inline-flex; align-items: center; gap: 6px; font-size: 12px; color: var(--tx2); min-width: 0; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.card { border: 1px solid var(--bd); border-radius: 8px; padding: 10px 12px; background: var(--bg1); display: flex; flex-direction: column; gap: 8px; }
.pending-card { transition: box-shadow .3s ease, border-color .3s ease; }
.pending-card.highlight { border-color: var(--ac2); box-shadow: 0 0 0 2px color-mix(in srgb, var(--ac2) 28%, transparent); }
.badge.warn { color: var(--warn); border-color: var(--warn); }
.pend-list { display: flex; flex-direction: column; gap: 6px; }
.pend-item { display: flex; align-items: center; justify-content: space-between; gap: 10px; padding: 8px 10px; border: 1px solid var(--bd); border-radius: 6px; background: var(--bg1); }
.pend-main { min-width: 0; display: flex; flex-direction: column; gap: 3px; }
.pend-actions { flex: none; display: flex; align-items: center; gap: 6px; }
.pend-title { font-size: 12px; font-weight: 600; color: var(--tx1); white-space: pre-wrap; word-break: break-word; max-height: 54px; overflow: hidden; }
.pend-meta { display: flex; gap: 10px; flex-wrap: wrap; align-items: center; font-size: 11px; color: var(--tx4); }
.pend-sub { font-size: 12px; font-weight: 700; color: var(--tx1); margin-top: 2px; }
.recv-status { font-size: 11px; border: 1px solid var(--bd); border-radius: 999px; padding: 0 6px; }
.recv-status.done { color: #4caf50; border-color: rgba(76, 175, 80, .5); }
.recv-status.failed { color: var(--err); border-color: var(--err); }
.recv-status.running { color: var(--ac2); border-color: var(--ac2); }
.recv-status.rejected { color: var(--tx4); border-style: dashed; }
.reject-btn { border-color: var(--err); color: var(--err); flex: none; }
.reject-btn:hover { border-color: var(--err); color: var(--err); filter: brightness(1.1); }
.ch { display: flex; align-items: center; gap: 8px; font-weight: 700; color: var(--tx1); }
.badge { font-size: 11px; font-weight: 400; border: 1px solid var(--bd); border-radius: 999px; padding: 1px 8px; color: var(--tx4); }
.badge.ok { color: var(--ac2); border-color: var(--ac2); }
.hint { color: var(--tx4); font-size: 12px; line-height: 1.6; }
.row { display: flex; align-items: center; gap: 8px; flex-wrap: wrap; }
.mvbtn { background: var(--bg4); border: 1px solid var(--bd); color: var(--tx2); border-radius: 4px; padding: 5px 12px; cursor: pointer; font-size: 12px; }
.mvbtn:hover { border-color: var(--ac2); color: var(--ac2); }
.mvbtn.primary { background: var(--ac); border-color: var(--ac); color: var(--onac); }
.mvbtn.primary.add-client-big { background: #e53935; border: 1px solid #c62828; color: #fff; font-weight: 700; font-size: 16px; padding: 11px 26px; border-radius: 8px; box-shadow: 0 3px 12px rgba(229, 57, 53, .38); }
.mvbtn.primary.add-client-big:hover { color: #fff; background: #d32f2f; border-color: #b71c1c; filter: none; }
.kv { display: flex; align-items: center; gap: 8px; font-size: 12px; color: var(--tx2); flex-wrap: wrap; }
.srvname { display: inline-flex; align-items: center; gap: 6px; }
.online-breath { display: inline-block; width: 8px; height: 8px; border-radius: 50%; background: var(--tx6); }
.online-breath.on { background: #2ecc71; box-shadow: 0 0 0 0 rgba(46, 204, 113, .6); animation: srv-breath 1.6s ease-in-out infinite; }
@keyframes srv-breath {
  0% { opacity: .65; box-shadow: 0 0 0 0 rgba(46, 204, 113, .55); }
  50% { opacity: 1; box-shadow: 0 0 0 6px rgba(46, 204, 113, 0); }
  100% { opacity: .65; box-shadow: 0 0 0 0 rgba(46, 204, 113, 0); }
}
.kl { color: var(--tx4); }
.kv code { background: var(--bg4); border: 1px solid var(--bd); border-radius: 4px; padding: 2px 6px; font-family: ui-monospace, Consolas, monospace; font-size: 12px; word-break: break-all; }
.wffield { display: flex; flex-direction: column; gap: 4px; }
.wflabel { font-size: 12px; color: var(--tx4); }
.joininput { flex: 1; width: 100%; min-width: 220px; background: var(--bg4); border: 1px solid var(--bd); color: var(--tx); border-radius: 4px; padding: 6px 8px; box-sizing: border-box; }
.addrinput { width: 150px; background: var(--bg4); border: 1px solid var(--bd); color: var(--tx); border-radius: 4px; padding: 3px 6px; box-sizing: border-box; }
.portinput { width: 80px; background: var(--bg4); border: 1px solid var(--bd); color: var(--tx); border-radius: 4px; padding: 3px 6px; box-sizing: border-box; }
.colon { color: var(--tx4); }
.authmsg { color: var(--ac2); font-size: 12px; }
.joinok { display: flex; flex-direction: column; gap: 4px; margin-top: 6px; padding: 8px 10px; border: 1px solid color-mix(in srgb, var(--ac2) 45%, var(--bd)); border-radius: 6px; background: color-mix(in srgb, var(--ac2) 8%, transparent); }
.joinok-title { font-weight: 700; color: var(--ac2); font-size: 13px; }
.cs-dialog { display: flex; flex-direction: column; gap: 10px; }
.autochk { display: inline-flex; align-items: center; gap: 6px; font-size: 13px; color: var(--tx1); cursor: pointer; }
.autochk input { cursor: pointer; }
.modalmask { position: fixed; inset: 0; background: rgba(0, 0, 0, .45); display: flex; align-items: center; justify-content: center; z-index: 3000; }
.modaldlg { width: min(460px, calc(100vw - 32px)); background: var(--bg1); border: 1px solid var(--bd); border-radius: 10px; padding: 18px; display: flex; flex-direction: column; gap: 10px; box-shadow: 0 12px 40px rgba(0, 0, 0, .35); }
.modalttl { font-size: 15px; font-weight: 700; color: var(--tx1); }
.modalrow { justify-content: flex-end; margin-top: 4px; }
.err { color: var(--err); font-size: 12px; }
</style>
