<script setup lang="ts">
import { ref, computed, onMounted, onBeforeUnmount, watch } from 'vue';
import { ElMessageBox, ElDialog } from 'element-plus';
import { EMPTY_SNAPSHOT } from './types';
import type { CollabApi } from './useCollab';
import GroupChatView from './GroupChatView.vue';
import ConfirmDialog from '../components/ConfirmDialog.vue';
import CodeEditor from '../components/CodeEditor.vue';
import { t } from '../i18n';

const props = defineProps<{ collab: CollabApi; leftOnly?: boolean }>();
const snap = computed(() => props.collab.state.value ?? EMPTY_SNAPSHOT);
const groups = computed(() => snap.value.groups || []);
const activeId = ref<string | null>(null);
const mine = computed(() => groups.value.find((g) => g.hubId === snap.value.identity.machineId) || null);
const group = computed(() => groups.value.find((g) => g.id === activeId.value) || mine.value || groups.value[0] || null);
watch(groups, (gs) => {
  if (!gs.find((g) => g.id === activeId.value)) activeId.value = (mine.value || gs[0] || null)?.id ?? null;
}, { immediate: true });
const me = computed(() => snap.value.identity?.machineId);

// —— 我的工号（身份展示 = 工号@IP:端口）；默认填入当前机器登录用户名 ——
const myEmployeeId = ref(snap.value.identity.employeeId || snap.value.identity.username || '');
watch(() => snap.value.identity.employeeId, (v) => { myEmployeeId.value = v || snap.value.identity.username || ''; });
const idMsg = ref('');
async function saveEmployeeId() {
  idMsg.value = '';
  try {
    await props.collab.updateIdentity(snap.value.identity.host, snap.value.identity.port, myEmployeeId.value.trim());
    idMsg.value = t('common.save');
    setTimeout(() => { idMsg.value = ''; }, 1500);
  } catch (e) { idMsg.value = String((e as Error).message || e); }
}
// 首次拿到身份且工号为空时，自动填入登录用户名并保存一次
watch(() => snap.value.identity.machineId, async (mid) => {
  const id = snap.value.identity;
  if (mid && !id.employeeId && id.username) {
    myEmployeeId.value = id.username;
    await saveEmployeeId();
  }
}, { immediate: true });

// —— 远程访问（自设置迁入）——
const remoteLink = ref('');
const remotePassword = ref('');
const remoteUsername = ref('');
const remoteMsg = ref('');
const remoteState = ref<{ enabled: boolean; expiresAt: number | null; address?: string | null; needRestart?: boolean; host?: string; locked?: boolean; local?: boolean }>({ enabled: false, expiresAt: null });

async function loadInvite() {
  remoteMsg.value = '';
  try {
    const r = await fetch('/api/remote/reveal').then((x) => x.json());
    if (!r.enabled) return;
    remoteLink.value = r.link || '';
    remotePassword.value = r.password || '';
    remoteUsername.value = r.username || '';
  } catch (e) { remoteMsg.value = t('remote.failed', { msg: (e as Error)?.message || String(e) }); }
}
async function loadRemote() {
  try { remoteState.value = await fetch('/api/remote/state').then((r) => r.json()); } catch { /* ignore */ }
  if (remoteState.value.enabled) await loadInvite();
}
async function genRemote() {
  remoteMsg.value = '';
  try {
    const r = await fetch('/api/remote/invite', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({}) }).then((x) => x.json());
    remoteLink.value = r.link || '';
    remotePassword.value = r.password || '';
    remoteUsername.value = r.username || '';
    remoteState.value = { ...remoteState.value, enabled: !!r.enabled, expiresAt: r.expiresAt || null, address: r.address, needRestart: !!r.needRestart };
    try { await props.collab.refresh(); } catch { /* ignore */ }
    if (r.needRestart) {
      ElMessageBox.alert(t('remote.need_restart'), t('remote.restart_title'), { type: 'warning', confirmButtonText: t('common.ok') }).catch(() => { /* ignore */ });
    }
  } catch (e) { remoteMsg.value = t('remote.failed', { msg: (e as Error)?.message || String(e) }); }
}
const closeConfirmOpen = ref(false);
function revokeRemote() { closeConfirmOpen.value = true; }
async function doRevokeRemote() {
  closeConfirmOpen.value = false;
  try {
    const r = await fetch('/api/remote/revoke', { method: 'POST' }).then((x) => x.json());
    remoteLink.value = ''; remotePassword.value = ''; remoteUsername.value = '';
    remoteState.value = { ...remoteState.value, enabled: false, expiresAt: null, needRestart: !!r.needRestart };
    try { await props.collab.refresh(); } catch { /* ignore */ }
  } catch { /* ignore */ }
}
async function copy(v: string) {
  try { await navigator.clipboard.writeText(v); remoteMsg.value = t('remote.copied'); setTimeout(() => { remoteMsg.value = ''; }, 1500); } catch { /* ignore */ }
}

// —— 授权用户（远程网页访问账号），与「开启 master」同框放在下方 ——
interface RemoteUser { id: string; username: string; token: string; enabled: boolean; expiresAt: number; createdAt: number; updatedAt: number; lastLoginAt: number }
const users = ref<RemoteUser[]>([]);
const newUserName = ref('');
const newUserHours = ref(1);
const addOpen = ref(false);
const addMsg = ref('');
const userMsg = ref('');
function fmtExpiry(expiresAt: number): string {
  if (!expiresAt) return t('master.forever');
  try { return new Date(expiresAt).toLocaleString(); } catch { return ''; }
}
function userExpired(u: RemoteUser): boolean { return !!u.expiresAt && Date.now() >= u.expiresAt; }
const USER_ERR: Record<string, string> = {
  'bad-username': 'remote.err_bad_username',
  'bad-token': 'remote.err_bad_token',
  'duplicate-username': 'remote.err_duplicate_username',
  'duplicate-token': 'remote.err_duplicate_token',
};
function userErr(code: string) { return USER_ERR[code] ? t(USER_ERR[code]) : code; }
async function loadUsers() {
  try { const r = await fetch('/api/remote/users').then((x) => x.json()); users.value = Array.isArray(r.items) ? r.items : []; } catch { /* ignore */ }
}
function openAddUser() {
  addMsg.value = '';
  newUserName.value = '';
  addOpen.value = true;
}
async function addUser() {
  addMsg.value = '';
  try {
    const hours = Math.min(24, Math.max(1, Math.round(Number(newUserHours.value) || 1)));
    const r = await fetch('/api/remote/users', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ username: newUserName.value, hours }) }).then((x) => x.json());
    if (r.error) { addMsg.value = userErr(r.error); return; }
    newUserName.value = '';
    addOpen.value = false;
    await loadUsers();
  } catch (e) { addMsg.value = t('remote.failed', { msg: (e as Error)?.message || String(e) }); }
}
async function toggleUser(u: RemoteUser) {
  userMsg.value = '';
  try {
    const r = await fetch(`/api/remote/users?id=${encodeURIComponent(u.id)}`, { method: 'PATCH', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ enabled: !u.enabled }) }).then((x) => x.json());
    if (r.error) { userMsg.value = userErr(r.error); return; }
    await loadUsers();
  } catch (e) { userMsg.value = t('remote.failed', { msg: (e as Error)?.message || String(e) }); }
}
async function delUser(u: RemoteUser) {
  try { await ElMessageBox.confirm(t('remote.user_delete_confirm', { name: u.username }), t('remote.users_title'), { type: 'warning' }); } catch { return; }
  userMsg.value = '';
  try {
    const r = await fetch(`/api/remote/users?id=${encodeURIComponent(u.id)}`, { method: 'DELETE' }).then((x) => x.json());
    if (!r.ok) { userMsg.value = userErr(r.error || 'not-found'); return; }
    await loadUsers();
  } catch (e) { userMsg.value = t('remote.failed', { msg: (e as Error)?.message || String(e) }); }
}

// —— 加入（粘贴开启方链接）——
const joinInput = ref('');
const joinErr = ref('');
async function join() {
  joinErr.value = '';
  try {
    const u = new URL(joinInput.value.trim());
    const token = u.searchParams.get('access') || '';
    const port = Number(u.port || (u.protocol === 'https:' ? 443 : 80));
    if (!token || !u.hostname || !port) throw new Error(t('collab.join_link.invalid'));
    const r = await props.collab.join(u.hostname, port, token);
    if (r.code !== 'joined') throw new Error(t('collab.join_link.failed', { code: r.code }));
    await props.collab.refresh();
    joinInput.value = '';
  } catch (e) { joinErr.value = (e as Error).message || String(e); }
}

// —— downloads 目录（默认开放的共享目录，实时列出）——
// 用量统计：成员表与趋势图共用
const restarting = ref(false);
async function restartBackend() {
  restarting.value = true;
  remoteMsg.value = '';
  try {
    const res = await fetch('/api/server/restart', { method: 'POST' });
    const data = await res.json().catch(() => ({}));
    if (!res.ok) throw new Error(data.message || data.error || `HTTP ${res.status}`);
    remoteMsg.value = t('term.port_restarting');
    const deadline = Date.now() + 30000;
    for (;;) {
      if (Date.now() > deadline) throw new Error(t('term.port_restarting'));
      await new Promise((r) => setTimeout(r, 500));
      try {
        if ((await fetch('/api/version', { cache: 'no-store' })).ok) { location.reload(); return; }
      } catch { /* ignore */ }
    }
  } catch (e) { remoteMsg.value = t('term.port_restart_failed', { msg: (e as Error).message || String(e) }); }
  finally { restarting.value = false; }
}
const editAnnounce = ref(false);
const announceText = ref('');
const announceMsg = ref('');
watch(() => group.value?.announcement, (v) => { announceText.value = v || ''; }, { immediate: true });
async function saveAnnounce() {
  announceMsg.value = '';
  try {
    await props.collab.setAnnouncement(announceText.value.trim());
    announceMsg.value = t('usage.saved');
    editAnnounce.value = false;
    setTimeout(() => { announceMsg.value = ''; }, 1500);
  } catch (e) { announceMsg.value = String((e as Error).message || e); }
}

const isMaster = computed(() => !!group.value && group.value.hubId === me.value);
let inviteTimer: ReturnType<typeof setInterval> | null = null;
onMounted(async () => {
  await loadRemote();
  void loadUsers();
  inviteTimer = setInterval(() => { if (remoteState.value.enabled) void loadInvite(); }, 60000);
});
onBeforeUnmount(() => { if (inviteTimer) { clearInterval(inviteTimer); inviteTimer = null; } });
</script>

<template>
  <div class="cw">
    <aside class="cw-left">
      <div class="sec">
        <h4>{{ $t('collab.identity.title') }}</h4>
        <div class="addrow">
          <span class="idlbl">{{ $t('collab.identity.employee') }}</span>
          <input v-model="myEmployeeId" :placeholder="$t('collab.identity.employee')" @keyup.enter="saveEmployeeId" />
          <button @click="saveEmployeeId">{{ $t('common.save') }}</button>
        </div>
        <div class="cfghint">{{ $t('collab.identity.hint') }}</div>
        <div v-if="idMsg" class="cfghint">{{ idMsg }}</div>
      </div>


      <div class="sec boxed">
        <h4>{{ $t('collab.remote.title') }}</h4>
        <div v-if="remoteState.local !== false" class="addrow">
          <button class="gen" :class="remoteState.enabled ? 'stop' : 'start'" @click="remoteState.enabled ? revokeRemote() : genRemote()">
            {{ remoteState.enabled ? '⏹ ' + $t('collab.remote.disable') : '▶ ' + $t('collab.remote.enable') }}
          </button>
        </div>
        <template v-if="remoteState.local !== false && remoteState.enabled && (remotePassword || remoteLink)">
          <div class="invitecard">
            <div class="cfghint">{{ $t('remote.invite_hint') }}</div>
            <div v-if="remoteUsername" class="cfghint">{{ $t('remote.username_hint') }}</div>
            <div v-if="remoteUsername" class="linkrow big">
              <input :value="remoteUsername" readonly />
            </div>
            <div v-if="remoteLink" class="linkrow big">
              <input :value="remoteLink" readonly @focus="($event.target as HTMLInputElement).select()" />
              <button class="copybtn" @click="copy(remoteLink)">{{ $t('remote.copy_invite') }}</button>
            </div>
            <div v-if="remotePassword" class="cfghint">{{ $t('remote.password_hint') }}</div>
            <div v-if="remotePassword" class="linkrow big">
              <input :value="remotePassword" readonly />
              <button class="copybtn" @click="copy(remotePassword)">{{ $t('remote.copy_password') }}</button>
            </div>
          </div>
        </template>
        <div v-if="remoteState.local !== false" class="cfghint">{{ $t('remote.forgot_hint') }}</div>
        <div v-else class="cfghint">{{ $t('remote.remote_hint') }}</div>
        <div v-if="remoteState.needRestart" class="err">
          {{ $t('remote.need_restart') }}
          <button class="mini" :disabled="restarting" @click="restartBackend">{{ restarting ? $t('term.port_restarting') : $t('term.port_restart') }}</button>
        </div>
        <div v-if="remoteMsg" class="cfghint">{{ remoteMsg }}</div>

        <div class="allow">
          <h4>{{ $t('remote.users_title') }}</h4>
          <div class="cfghint">{{ $t('remote.users_hint') }}</div>
          <div v-if="!users.length" class="empty">{{ $t('master.users_empty') }}</div>
          <div v-for="u in users" :key="u.id" class="urow">
            <div class="uline">
              <span class="uname">{{ u.username }}</span>
              <span class="ustat" :class="{ off: !u.enabled }">{{ u.enabled ? $t('remote.user_enabled') : $t('remote.user_disabled') }}</span>
              <span class="uexp" :class="{ off: userExpired(u) }">{{ userExpired(u) ? $t('remote.user_expired') : $t('remote.user_expires', { time: fmtExpiry(u.expiresAt) }) }}</span>
              <button class="mini del" @click="delUser(u)">×</button>
            </div>
            <div class="uline">
              <span class="ulabel">{{ $t('remote.user_login_password') }}</span>
              <input class="utoken" :value="u.token" readonly @focus="($event.target as HTMLInputElement).select()" />
              <button class="mini" @click="copy(u.token)">{{ $t('remote.copy') }}</button>
              <button class="mini" @click="toggleUser(u)">{{ u.enabled ? $t('remote.user_disable') : $t('remote.user_enable') }}</button>
            </div>
          </div>
          <div class="addrow">
            <button class="mini" @click="openAddUser">＋ {{ $t('remote.add_user') }}</button>
          </div>
          <div v-if="userMsg" class="cfghint">{{ userMsg }}</div>
        </div>

        <ElDialog v-model="addOpen" :title="$t('remote.add_user')" width="380px" append-to-body>
          <div class="addform">
            <label class="addlbl">{{ $t('remote.username') }}</label>
            <input v-model="newUserName" :placeholder="$t('remote.username')" class="addinput" @keyup.enter="addUser" />
            <label class="addlbl">{{ $t('remote.users_hours') }}</label>
            <input v-model.number="newUserHours" type="number" min="1" max="24" class="addinput" />
            <div class="cfghint">{{ $t('remote.users_hours_hint') }}</div>
            <div v-if="addMsg" class="err">{{ addMsg }}</div>
          </div>
          <template #footer>
            <button class="mini" @click="addOpen = false">{{ $t('common.cancel') }}</button>
            <button class="mini primary" @click="addUser">{{ $t('common.ok') }}</button>
          </template>
        </ElDialog>

      </div>

      <div class="sec">
        <h4>{{ $t('collab.join_link.title') }}</h4>
        <div class="addrow">
          <input v-model="joinInput" :placeholder="$t('collab.join_link.placeholder')" @keyup.enter="join" />
          <button :title="$t('collab.join_link.join')" @click="join">{{ $t('collab.join_link.join') }}</button>
        </div>
        <div v-if="joinErr" class="err">{{ joinErr }}</div>
      </div>

      <div class="sec">
        <h4>{{ $t('collab.groups.all') }}</h4>
        <div v-if="!groups.length" class="empty">{{ $t('collab.groups.empty') }}</div>
        <button v-for="g in groups" :key="g.id" class="gitem" :class="{ on: group?.id === g.id }" @click="activeId = g.id">
          {{ g.name }}
        </button>
      </div>

    </aside>

    <section v-if="!leftOnly" class="cw-right">
      <div class="chat-col">
        <header class="gtop">
          <span class="tname">💬 {{ group ? group.name : $t('collab.placeholder_short') }}</span>
        </header>
        <GroupChatView v-if="group" :collab="collab" :group-id="group.id" />
        <div v-else class="placeholder"><div class="ph">{{ $t('collab.placeholder') }}</div></div>
      </div>

      <aside class="cw-members">
        <section class="mpanel announce">
          <h4 class="mtitle">
            {{ $t('collab.announce.title') }}
            <button v-if="isMaster" class="mini" @click="editAnnounce = !editAnnounce">
              {{ editAnnounce ? $t('common.cancel') : $t('collab.announce.edit') }}
            </button>
          </h4>
          <CodeEditor v-if="isMaster && editAnnounce" v-model="announceText" class="ata" :placeholder="$t('collab.announce.placeholder')" />
          <div v-if="isMaster && editAnnounce" class="abox">
            <button class="mini primary" @click="saveAnnounce">{{ $t('collab.announce.save') }}</button>
            <span v-if="announceMsg" class="ahint">{{ announceMsg }}</span>
          </div>
          <div v-else class="abody">{{ (group?.announcement || '').trim() || $t('collab.announce.empty') }}</div>
        </section>

        <div class="members-head">{{ $t('collab.member.title', { count: (group?.members || []).length }) }}</div>
        <div class="members-list">
          <div v-for="m in group?.members || []" :key="m.machineId" class="member-row">
            <span class="mname">{{ m.employeeId || m.username }}</span>
            <span class="maddr">{{ m.host }}:{{ m.port }}</span>
          </div>
        </div>
      </aside>
    </section>
  </div>


  <ConfirmDialog
    :open="closeConfirmOpen"
    :title="$t('collab.remote.disable')"
    :message="$t('collab.remote.close_warn')"
    :confirm-text="$t('common.ok')"
    :cancel-text="$t('common.cancel')"
    type="warning"
    @confirm="doRevokeRemote"
    @cancel="closeConfirmOpen = false"
  />
</template>

<style scoped>
.cw { flex: 1; min-height: 0; display: flex; }
.cw-left { width: 300px; flex: none; overflow-y: auto; padding: 12px; border-right: 1px solid var(--bd); background: var(--bg1); box-sizing: border-box; }
.cw-right { flex: 1; min-width: 0; display: flex; background: var(--bg0); }
.chat-col { flex: 1; min-width: 0; display: flex; flex-direction: column; }
.gtop { flex: none; display: flex; align-items: center; gap: 10px; padding: 0 16px; height: 52px; border-bottom: 1px solid var(--bd); }
.tname { font-size: 16px; font-weight: 700; color: var(--tx1); }
.tcnt { color: var(--tx6); font-size: 13px; font-weight: 400; }
h4 { color: var(--tx2); text-transform: uppercase; font-size: 11px; margin: 14px 0 6px; }
.sec h4:first-child { margin-top: 0; }
.sec { margin-bottom: 6px; }
.sec.boxed { border: 1px solid var(--bd); border-radius: 8px; padding: 10px 12px; margin: 8px 0 10px; background: var(--bg2); }
.err { color: var(--err); font-size: 12px; margin: 4px 0; }
.empty { color: var(--tx6); padding: 6px 2px; font-size: 12px; }
.addrow { display: flex; gap: 6px; margin: 6px 0; }
.addrow input { background: var(--bg4); border: 1px solid var(--bd); color: var(--tx); border-radius: 4px; padding: 5px 8px; box-sizing: border-box; flex: 1; min-width: 0; }
.addform { display: flex; flex-direction: column; gap: 6px; }
.addlbl { font-size: 12px; color: var(--tx3); }
.addinput { background: var(--bg4); border: 1px solid var(--bd); color: var(--tx); border-radius: 4px; padding: 6px 8px; box-sizing: border-box; }
.cfgrow { display: flex; align-items: center; justify-content: space-between; gap: 8px; font-size: 12px; color: var(--tx2); margin: 6px 0; }
.cfghint { color: var(--tx6); font-size: 11px; margin: 2px 0; }
.rowline { display: flex; align-items: center; gap: 6px; padding: 4px 2px; border-bottom: 1px solid var(--bd2); font-size: 13px; color: var(--tx); }
.rowline .txt { flex: 1; min-width: 0; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.rowline .sub { color: var(--tx6); font-size: 11px; margin-left: 6px; font-family: Consolas, monospace; }
.dot { width: 8px; height: 8px; border-radius: 50%; background: var(--tx6); flex: none; }
.dot.on { background: var(--ok, #22c55e); }
.allow { margin-top: 6px; border-top: 1px solid var(--bd2); padding-top: 4px; }
button { background: var(--ac); color: var(--onac); border: none; border-radius: 4px; padding: 5px 10px; cursor: pointer; }
button.ghost { background: none; border: 1px solid var(--bd); color: var(--tx2); }
button.gen { flex: 1; background: var(--err); color: #fff; font-weight: 700; padding: 8px 10px; }
button.gen:hover { filter: brightness(1.08); }
button.gen.start { background: #2e7d32; }
button.gen.stop { background: #d32f2f; }
.idlbl { color: var(--tx2); font-size: 12px; white-space: nowrap; }
.rowline .fname { color: var(--ac2); text-decoration: none; cursor: pointer; }
.rowline .fname:hover { text-decoration: underline; }
.tag { font-size: 10px; font-weight: 400; text-transform: none; color: var(--ok, #22c55e); margin-left: 4px; }
button.del { color: var(--err); border-color: var(--bd); }
input, select { background: var(--bg4); border: 1px solid var(--bd); color: var(--tx); border-radius: 4px; padding: 5px 8px; }
.linkrow { display: flex; gap: 6px; margin: 4px 0; }
.linkrow input { flex: 1; min-width: 0; background: var(--bg4); border: 1px solid var(--bd); color: var(--tx); border-radius: 4px; padding: 4px 6px; font-size: 11px; box-sizing: border-box; }
.linkrow button { background: var(--bg5); color: var(--tx); border: 1px solid var(--bd); border-radius: 4px; padding: 4px 8px; cursor: pointer; font-size: 11px; }
.invitecard { border: 1px solid var(--ac); border-radius: 8px; padding: 10px 12px; margin: 8px 0; background: color-mix(in srgb, var(--ac) 8%, var(--bg2)); }
.urow { display: flex; flex-direction: column; gap: 4px; padding: 6px 0; border-bottom: 1px solid var(--bd2); font-size: 12px; }
.uline { display: flex; align-items: center; gap: 6px; min-width: 0; }
.ulabel { flex: none; color: var(--tx5); font-size: 11px; }
.uname { color: var(--tx1); font-weight: 600; }
.ustat { font-size: 11px; color: var(--ac2); }
.ustat.off { color: var(--tx6); }
.uexp { font-size: 11px; color: var(--tx5); }
.uexp.off { color: var(--err); }
.utoken { flex: 1; min-width: 0; background: var(--bg4); border: 1px solid var(--bd); color: var(--tx3); border-radius: 4px; padding: 3px 6px; font-size: 11px; font-family: ui-monospace, Consolas, monospace; box-sizing: border-box; }
.uhourslbl { display: flex; align-items: center; gap: 4px; flex: none; font-size: 11px; color: var(--tx5); }
.uhours { width: 58px; flex: none; }
.linkrow.big { gap: 8px; margin: 6px 0; }
.linkrow.big input { padding: 9px 12px; font-size: 14px; border-color: var(--ac2); }
.linkrow.big button.copybtn { background: var(--ac); color: var(--onac); border: none; border-radius: 6px; padding: 9px 18px; font-size: 14px; font-weight: 700; min-width: 116px; cursor: pointer; }
.linkrow.big button.copybtn:hover { filter: brightness(1.08); }
.dl { background: var(--bg5); color: var(--tx); border: 1px solid var(--bd); border-radius: 4px; padding: 4px 8px; cursor: pointer; font-size: 11px; text-decoration: none; }
.placeholder { flex: 1; display: flex; align-items: center; justify-content: center; color: var(--tx6); }
.gitem { text-align: left; background: none; border: 1px solid var(--bd); border-radius: 4px; color: var(--tx2); padding: 5px 8px; font-size: 12px; cursor: pointer; font-family: inherit; margin-bottom: 4px; width: 100%; }
.gitem.on { background: none; color: var(--tx1); border-color: var(--ac); }
.gitem .sub { color: var(--tx6); margin-left: 6px; }
.cw-members { width: 32%; min-width: 380px; max-width: 440px; flex: none; display: flex; flex-direction: column; border-left: 1px solid var(--bd); background: var(--bg1); }
.mtabs { flex: none; display: flex; gap: 6px; padding: 6px 10px; border-top: 1px solid var(--bd); }
.members-head { padding: 8px 10px; font-size: 12px; font-weight: 600; color: var(--tx2); border-top: 1px solid var(--bd); }
.members-list { flex: 1; min-height: 0; overflow: auto; padding: 0 10px 10px; }
.member-row { display: flex; justify-content: space-between; gap: 8px; padding: 4px 0; font-size: 12px; border-bottom: 1px solid var(--bd); }
.member-row .maddr { color: var(--tx5); }
.mtabs button { background: none; border: 1px solid var(--bd); color: var(--tx2); border-radius: 4px; padding: 3px 12px; font-size: 12px; cursor: pointer; font-family: inherit; }
.mtabs button.on { background: var(--ac); border-color: var(--ac); color: var(--onac); }
.mbody { flex: 1; min-height: 0; display: flex; flex-direction: column; }
.mpanel { display: flex; flex-direction: column; min-height: 0; border-bottom: 1px solid var(--bd); }
.announce { flex: none; }
.mtitle { display: flex; align-items: center; gap: 8px; margin: 0; padding: 6px 10px; font-size: 12px; font-weight: 600; color: var(--tx2); }
.mtable { flex: 1; min-height: 0; }
.abody { padding: 0 10px 10px; color: var(--tx); font-size: 12px; line-height: 1.6; white-space: pre-wrap; max-height: 96px; overflow: auto; }
.ata { margin: 0 12px; --cm-min: 84px; }
.abox { display: flex; align-items: center; gap: 8px; padding: 8px 12px 12px; }
.ahint { color: var(--tx6); font-size: 11px; }
.mini { background: none; border: 1px solid var(--bd); color: var(--tx2); border-radius: 4px; padding: 2px 8px; cursor: pointer; font-size: 11px; font-family: inherit; }
.mini.primary { background: var(--ac); border-color: var(--ac); color: var(--onac); }
details.fold > summary { cursor: pointer; color: var(--tx2); text-transform: uppercase; font-size: 11px; margin: 14px 0 6px; list-style: none; }
details.fold > summary::-webkit-details-marker { display: none; }
details.fold > summary::before { content: '▸ '; }
details.fold[open] > summary::before { content: '▾ '; }
</style>
