<script setup lang="ts">
import { computed, onBeforeUnmount, onMounted, ref, watch } from 'vue';
import { ElMessage, ElMessageBox } from 'element-plus';
import { t } from '../i18n';
import { copyText } from '../clipboard';
import { toCsv, zipStamp } from '../csv';
import Pager from '../components/Pager.vue';
import { useAuth, type AuthToken, type AuthUser } from './useAuth';
import { useAuthUsers } from './useAuthUsers';

const props = defineProps<{ embedded?: boolean; inviteBase?: string; serverModeEnabled?: boolean | null }>();

const api = useAuth();
const { users, loading, migratedNotice, load } = useAuthUsers();
const serverModeOn = ref(props.serverModeEnabled === true);
const serverModeKnown = ref(typeof props.serverModeEnabled === 'boolean');
async function loadServerMode() {
  try {
    const r = await fetch('/api/server-mode/state').then((x) => x.json());
    serverModeOn.value = !!r?.enabled;
  } catch { /* ignore */ } finally {
    serverModeKnown.value = true;
  }
}
watch(() => props.serverModeEnabled, (v) => {
  if (typeof v !== 'boolean') return;
  serverModeOn.value = v;
  serverModeKnown.value = true;
});
function requireServerMode(): boolean {
  if (serverModeOn.value) return true;
  ElMessage.warning(t('auth.server_mode_required'));
  return false;
}
const q = ref('');
const page = ref(1);
const pageSize = ref(50);
const sortProp = ref('lastActiveAt');
const sortOrder = ref<'descending' | 'ascending'>('descending');

const formOpen = ref(false);
const editingId = ref('');
const saving = ref(false);
const form = ref({
  employeeId: '',
  name: '',
  enabled: true,
  expiresAt: defaultDateStr(),
  groups: [] as string[],
});
const groupOptions = ref<string[]>([]);
const defaultGroup = ref(t('auth.groups.default'));
const newGroup = ref('');
const groupAdding = ref(false);

function sameGroup(a: string, b: string): boolean {
  return String(a || '').toLowerCase() === String(b || '').toLowerCase();
}
function isDefaultGroup(name: string): boolean {
  return sameGroup(name, defaultGroup.value);
}
function ensureDefaultGroup(list: string[]): string[] {
  const def = defaultGroup.value || t('auth.groups.default');
  const out: string[] = [];
  const seen = new Set<string>();
  for (const raw of [def, ...(Array.isArray(list) ? list : [])]) {
    const g = String(raw || '').trim();
    if (!g || seen.has(g.toLowerCase())) continue;
    seen.add(g.toLowerCase());
    out.push(g);
  }
  return out;
}
async function loadGroups() {
  let res: { groups?: string[]; defaultGroup?: string } | null = null;
  try { res = await api.listGroups(); } catch { res = null; }
  const def = String(res?.defaultGroup || '').trim() || t('auth.groups.default');
  defaultGroup.value = def;
  groupOptions.value = ensureDefaultGroup(Array.isArray(res?.groups) ? res!.groups : []);
}
async function addGroupHandler() {
  if (!requireServerMode()) return;
  const name = newGroup.value.trim();
  if (!name) return;
  const existing = groupOptions.value.find((g) => sameGroup(g, name));
  if (existing) {
    if (!form.value.groups.some((g) => sameGroup(g, existing))) form.value.groups.push(existing);
    newGroup.value = '';
    return;
  }
  groupAdding.value = true;
  try {
    const res = await api.addGroup(name);
    const def = String(res.defaultGroup || '').trim();
    if (def) defaultGroup.value = def;
    groupOptions.value = Array.isArray(res.groups)
      ? ensureDefaultGroup(res.groups)
      : ensureDefaultGroup([...groupOptions.value, res.group || name]);
    const added = res.group || name;
    if (!form.value.groups.some((g) => sameGroup(g, added))) form.value.groups.push(added);
    newGroup.value = '';
  } catch (e: any) {
    ElMessage.error(errText(e));
  } finally {
    groupAdding.value = false;
  }
}

const tokenOpen = ref(false);
const tokenTitle = ref('');
const tokenValue = ref('');
const tokenCopied = ref(false);
const inviteCopied = ref(false);
const inviteLinkValue = computed(() => {
  const base = String(props.inviteBase || '').replace(/\/+$/, '');
  if (!base || !tokenValue.value) return '';
  return `${base}/?access=${encodeURIComponent(tokenValue.value)}`;
});

function ymd(d: Date): string {
  const p = (n: number) => String(n).padStart(2, '0');
  return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())}`;
}
function defaultDateStr(): string {
  const d = new Date();
  d.setFullYear(d.getFullYear() + 1);
  return ymd(d);
}
function expToDateStr(exp: number): string {
  return exp > 0 ? ymd(new Date(exp * 1000)) : '';
}
function dateToExpiresAt(value: string): number {
  if (!value) return 0;
  const [y, m, d] = value.split('-').map(Number);
  if (!y) return 0;
  return new Date(y, (m || 1) - 1, d || 1, 23, 59, 59, 999).getTime();
}
function isExpired(u: AuthUser): boolean {
  return Number(u.exp) > 0 && Date.now() >= Number(u.exp) * 1000;
}
function fmtTime(ms: number): string {
  return ms > 0 ? new Date(ms).toLocaleString() : '-';
}
function fmtShortTime(ms: number): string {
  if (!(ms > 0)) return '-';
  const d = new Date(ms);
  const p = (n: number) => String(n).padStart(2, '0');
  return `${p(d.getMonth() + 1)}-${p(d.getDate())} ${p(d.getHours())}:${p(d.getMinutes())}`;
}
function addrText(u: AuthUser): string {
  const host = String(u.host || '').trim();
  const port = Number(u.port) || 0;
  if (!host) return '';
  if (!port) return host;
  const h = host.includes(':') && !host.startsWith('[') ? `[${host}]` : host;
  return `${h}:${port}`;
}
function hostPrimary(u: AuthUser): string {
  return String(u.hostname || '').trim() || addrText(u) || '-';
}
function hostSecondary(u: AuthUser): string {
  const parts: string[] = [];
  if (String(u.hostname || '').trim()) {
    const addr = addrText(u);
    if (addr) parts.push(addr);
  }
  const ver = String(u.version || '').trim();
  if (ver) parts.push(ver);
  return parts.join(' · ');
}
function fmtExp(exp: number): string {
  return exp > 0 ? new Date(exp * 1000).toLocaleString() : t('auth.never_expire');
}
function lastActiveAtOf(u: AuthUser): number {
  return Math.max(Number(u.lastSeenAt) || 0, Number(u.lastLoginAt) || 0, Number(u.lastRunAt) || 0);
}
function statusText(u: AuthUser): string {
  if (u.revoked) return t('auth.status.revoked');
  if (isExpired(u)) return t('auth.status.expired');
  if (!u.enabled) return t('auth.status.disabled');
  return t('auth.status.enabled');
}
function errText(e: any): string {
  const m = String((e && e.message) || e || '');
  const k = `auth.error.${m}`;
  const v = t(k);
  return v === k ? m : v;
}

function sortCompare(a: any, b: any, prop: string): number {
  if (prop === 'lastActiveAt' || prop === 'lastLoginAt' || prop === 'exp') return (Number(a[prop]) || 0) - (Number(b[prop]) || 0);
  if (prop === 'uses') return ((Number(a.uses) || 0) - (Number(b.uses) || 0)) || ((Number(a.lastRunAt) || 0) - (Number(b.lastRunAt) || 0));
  if (prop === '_online') return (a.online ? 1 : 0) - (b.online ? 1 : 0);
  if (prop === 'employeeId') return String(a.employeeId || '').localeCompare(String(b.employeeId || ''), undefined, { numeric: true });
  return String(a[prop] || '').localeCompare(String(b[prop] || ''), 'zh-CN', { numeric: true });
}
const filtered = computed(() => {
  const kw = q.value.trim().toLowerCase();
  const base = !kw
    ? users.value.slice()
    : users.value.filter((u) => [u.employeeId, u.username, u.name]
      .filter(Boolean)
      .some((v) => String(v).toLowerCase().includes(kw)));
  const dir = sortOrder.value === 'ascending' ? 1 : -1;
  const prop = sortProp.value || 'lastActiveAt';
  return base
    .map((u) => ({
      ...u,
      lastActiveAt: lastActiveAtOf(u),
      _address: addrText(u),
      _user: u.name || u.username || '',
      _groups: (u.groups || []).join(', '),
      _status: statusText(u),
    }))
    .sort((a, b) => dir * sortCompare(a, b, prop)
      || String(a.employeeId || '').localeCompare(String(b.employeeId || '')));
});
const paged = computed(() => {
  const start = (page.value - 1) * pageSize.value;
  return filtered.value.slice(start, start + pageSize.value);
});
watch(q, () => { page.value = 1; });
function onSortChange({ prop, order }: { prop?: string | null; order?: string | null }) {
  sortProp.value = String(prop || 'lastActiveAt');
  sortOrder.value = order === 'ascending' ? 'ascending' : 'descending';
  page.value = 1;
}
function onPageSizeChange(size: number) {
  pageSize.value = Number(size) || 50;
  page.value = 1;
}

async function reload() {
  try {
    await load();
    if (page.value > 1 && (page.value - 1) * pageSize.value >= filtered.value.length) page.value = 1;
  } catch (e: any) {
    ElMessage.error(errText(e));
  }
}

function exportUsers() {
  const list = filtered.value;
  if (!list.length) {
    ElMessage.warning(t('auth.export_empty'));
    return;
  }
  const header = [
    t('auth.col.employee_id'), t('auth.col.user'), t('auth.col.hostname'), t('auth.col.address'),
    t('auth.col.version'), t('auth.col.groups'), t('auth.col.status'), t('auth.col.online'),
    t('auth.col.last_active'), t('auth.col.last_login'), t('auth.col.expires'), t('auth.col.uses'),
  ];
  const rows = list.map((u) => [
    u.employeeId, u.name || u.username || '', u.hostname || '', addrText(u),
    u.version || '', (u.groups || []).join('; '), statusText(u), u.online ? t('auth.online') : t('auth.offline'),
    fmtTime(lastActiveAtOf(u)), fmtTime(u.lastLoginAt), fmtExp(u.exp), `${u.uses} / ${fmtTime(u.lastRunAt)}`,
  ]);
  const blob = new Blob([toCsv(header, rows)], { type: 'text/csv;charset=utf-8' });
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = `auth-users-${zipStamp()}.csv`;
  document.body.appendChild(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}
let onlineTimer: ReturnType<typeof setInterval> | null = null;
onMounted(() => {
  void reload();
  void loadServerMode();
  onlineTimer = setInterval(() => { void load().catch(() => { /* ignore */ }); }, 30000);
});
onBeforeUnmount(() => {
  if (onlineTimer) clearInterval(onlineTimer);
  onlineTimer = null;
});

async function openAdd() {
  if (!requireServerMode()) return;
  await loadGroups();
  editingId.value = '';
  form.value = { employeeId: '', name: '', enabled: true, expiresAt: defaultDateStr(), groups: ensureDefaultGroup([]) };
  newGroup.value = '';
  formOpen.value = true;
}
async function openEdit(row: AuthUser) {
  if (!requireServerMode()) return;
  await loadGroups();
  editingId.value = row.id;
  const groups = ensureDefaultGroup(Array.isArray(row.groups) ? [...row.groups] : []);
  groupOptions.value = ensureDefaultGroup([...groupOptions.value, ...groups]);
  form.value = {
    employeeId: row.employeeId,
    name: row.name || row.username || '',
    enabled: row.enabled,
    expiresAt: expToDateStr(row.exp) || defaultDateStr(),
    groups,
  };
  newGroup.value = '';
  formOpen.value = true;
}
function showToken(title: string, jwt: string) {
  tokenTitle.value = title;
  tokenValue.value = jwt;
  tokenCopied.value = false;
  inviteCopied.value = false;
  tokenOpen.value = true;
}
async function copyCurrentToken() {
  if (!tokenValue.value) return;
  await copyText(tokenValue.value);
  tokenCopied.value = true;
  ElMessage.success(t('auth.token.copied'));
}
async function copyInviteLink() {
  if (!inviteLinkValue.value) return;
  await copyText(inviteLinkValue.value);
  inviteCopied.value = true;
  ElMessage.success(t('auth.invite_link.copied'));
}

async function submitForm() {
  if (!requireServerMode()) return;
  const f = form.value;
  const employeeId = f.employeeId.trim();
  if (!employeeId) {
    ElMessage.warning(t('auth.form.required_employee'));
    return;
  }
  saving.value = true;
  try {
    const expiresAt = dateToExpiresAt(f.expiresAt);
    const displayName = f.name.trim();
    const groups = ensureDefaultGroup(f.groups);
    if (editingId.value) {
      await api.update(editingId.value, {
        username: displayName,
        name: displayName,
        enabled: f.enabled,
        expiresAt,
        groups,
      });
      ElMessage.success(t('auth.updated'));
      formOpen.value = false;
      await reload();
    } else {
      const res = await api.create({
        employeeId,
        username: displayName || undefined,
        name: displayName || undefined,
        enabled: f.enabled,
        expiresAt,
        groups,
      });
      formOpen.value = false;
      ElMessage.success(t('auth.created'));
      await reload();
      if (res.token?.jwt) showToken(t('auth.token.title'), res.token.jwt);
    }
  } catch (e: any) {
    ElMessage.error(errText(e));
  } finally {
    saving.value = false;
  }
}

const extendOpen = ref(false);
const extendRow = ref<AuthUser | null>(null);
const extendMonths = ref(6);
const extendAddToken = ref(true);
const extendBusy = ref(false);
const extendMonthsOptions = [6, 12, 24, 36];
function extendTargetDate(row: AuthUser, months: number): Date {
  const base = Math.max(Date.now(), Number(row.exp) * 1000 || 0);
  const d = new Date(base);
  d.setMonth(d.getMonth() + months);
  return d;
}
const extendPreviewDate = computed(() => (extendRow.value ? extendTargetDate(extendRow.value, extendMonths.value).toLocaleString() : ''));
function openExtend(row: AuthUser) {
  if (!requireServerMode()) return;
  extendRow.value = row;
  extendMonths.value = 6;
  extendAddToken.value = true;
  extendOpen.value = true;
}
async function confirmExtend() {
  const row = extendRow.value;
  if (!row) return;
  extendBusy.value = true;
  try {
    const expiresAt = extendTargetDate(row, extendMonths.value).getTime();
    await api.update(row.id, { expiresAt });
    if (extendAddToken.value) {
      const res = await api.reissue(row.id, { expiresAt, revokeOld: false });
      if (res.token?.jwt) showToken(`${row.employeeId} · ${t('auth.token.title')}`, res.token.jwt);
    }
    ElMessage.success(t('auth.extended', { n: extendMonths.value }));
    extendOpen.value = false;
    await reload();
  } catch (e: any) {
    ElMessage.error(errText(e));
  } finally {
    extendBusy.value = false;
  }
}

async function toggleEnabled(row: AuthUser, value: boolean) {
  if (!requireServerMode()) return;
  try {
    await api.update(row.id, { enabled: value });
    await reload();
  } catch (e: any) {
    ElMessage.error(errText(e));
  }
}

async function toggleRevoke(row: AuthUser) {
  if (!requireServerMode()) return;
  const revoked = !row.revoked;
  try {
    await ElMessageBox.confirm(
      revoked ? t('auth.revoke_confirm') : t('auth.restore_confirm'),
      row.employeeId,
      { type: 'warning' },
    );
  } catch { return; }
  try {
    await api.revoke(row.id, revoked);
    ElMessage.success(revoked ? t('auth.action.revoke') : t('auth.action.restore'));
    await reload();
  } catch (e: any) {
    ElMessage.error(errText(e));
  }
}

async function viewToken(row: AuthUser, title = '') {
  if (!requireServerMode()) return;
  try {
    const res = await api.tokens(row.id);
    const active = (res.tokens || []).find((x: AuthToken) => !x.revoked);
    if (!active?.jwt) {
      ElMessage.warning(t('auth.no_token'));
      return;
    }
    showToken(title || `${row.employeeId} · ${t('auth.token.title')}`, active.jwt);
  } catch (e: any) {
    ElMessage.error(errText(e));
  }
}
async function viewInvite(row: AuthUser) {
  return viewToken(row, `${row.employeeId} · ${t('auth.invite_link.title')}`);
}
async function remove(row: AuthUser) {
  if (!requireServerMode()) return;
  try {
    await ElMessageBox.confirm(t('auth.delete_confirm'), row.employeeId, { type: 'warning' });
  } catch { return; }
  try {
    await api.remove(row.id);
    ElMessage.success(t('auth.deleted'));
    await reload();
  } catch (e: any) {
    ElMessage.error(errText(e));
  }
}

async function rotateSecret() {
  if (!requireServerMode()) return;
  try {
    await ElMessageBox.confirm(t('auth.rotate_confirm_msg'), t('auth.rotate_confirm_title'), { type: 'warning' });
  } catch { return; }
  try {
    const res = await api.rotateSecret(true);
    ElMessage.success(t('auth.rotate_done', { n: (res.reissued || []).length }));
    await reload();
  } catch (e: any) {
    ElMessage.error(errText(e));
  }
}

const secretOpen = ref(false);
const secretInput = ref('');
const secretBusy = ref(false);

function openSetSecret() {
  if (!requireServerMode()) return;
  secretInput.value = '';
  secretOpen.value = true;
}

async function submitSecret() {
  if (!requireServerMode()) return;
  const value = secretInput.value.trim();
  if (value && value.length < 24) {
    ElMessage.warning(t('auth.secret_too_short'));
    return;
  }
  try {
    await ElMessageBox.confirm(t('auth.secret_confirm_msg'), t('auth.set_secret_title'), { type: 'warning' });
  } catch { return; }
  secretBusy.value = true;
  try {
    const res = await api.setSecret(value, true);
    ElMessage.success(t('auth.secret_saved', { n: (res.reissued || []).length }));
    secretOpen.value = false;
    await reload();
  } catch (e: any) {
    ElMessage.error(errText(e));
  } finally {
    secretBusy.value = false;
  }
}
</script>

<template>
  <div class="authview" :class="{ embedded }">
    <el-alert
      v-if="migratedNotice"
      type="warning"
      show-icon
      :closable="true"
      :title="$t('auth.migrated_notice')"
      class="notice"
      @close="migratedNotice = false"
    />

    <el-alert
      v-if="serverModeKnown && !serverModeOn"
      type="warning"
      show-icon
      :closable="false"
      :title="$t('auth.server_mode_required')"
      class="notice"
      data-section="auth-server-mode-required"
    />

    <div class="toolbar">
      <div class="title">{{ $t('auth.title') }}</div>
      <div class="tools">
        <el-input
          v-model="q"
          :placeholder="$t('auth.search_ph')"
          clearable
          size="small"
          class="search"
        />
        <el-button size="small" :loading="loading" data-action="refresh-auth-users" @click="reload">{{ $t('auth.refresh') }}</el-button>
        <el-button size="small" data-action="export-auth-users" @click="exportUsers">
          {{ $t('auth.export') }}
        </el-button>
        <el-button size="small" type="primary" data-action="add-auth-user" @click="openAdd">
          {{ $t('auth.add') }}
        </el-button>
        <el-button size="small" data-action="set-secret" @click="openSetSecret">
          {{ $t('auth.set_secret') }}
        </el-button>
        <el-button size="small" type="danger" data-action="rotate-secret" @click="rotateSecret">
          {{ $t('auth.rotate_secret') }}
        </el-button>
      </div>
    </div>

    <div class="tablewrap">
      <el-table
        v-loading="loading"
        :data="paged"
        size="small"
        :empty-text="$t('auth.empty')"
        height="100%"
        :default-sort="{ prop: 'lastActiveAt', order: 'descending' }"
        @sort-change="onSortChange"
      >
        <el-table-column :label="$t('auth.col.employee_id')" prop="employeeId" width="92" sortable="custom">
          <template #default="{ row }">
            <span class="empid">{{ row.employeeId }}</span>
          </template>
        </el-table-column>
        <el-table-column :label="$t('auth.col.host')" prop="hostname" min-width="132" sortable="custom">
          <template #default="{ row }">
            <div class="hostcell">
              <span class="hostname">{{ hostPrimary(row) }}</span>
              <span v-if="hostSecondary(row)" class="hostmeta">{{ hostSecondary(row) }}</span>
            </div>
          </template>
        </el-table-column>
        <el-table-column :label="$t('auth.col.user')" prop="_user" width="72" show-overflow-tooltip sortable="custom">
          <template #default="{ row }">
            <span>{{ row.name || row.username || '-' }}</span>
          </template>
        </el-table-column>
        <el-table-column :label="$t('auth.col.groups')" prop="_groups" min-width="72" sortable="custom">
          <template #default="{ row }">
            <template v-if="(row.groups || []).length">
              <el-tag v-for="g in row.groups" :key="g" size="small" class="grptag">{{ g }}</el-tag>
            </template>
            <span v-else class="muted">-</span>
          </template>
        </el-table-column>
        <el-table-column :label="$t('auth.col.status')" prop="_status" width="78" sortable="custom">
          <template #default="{ row }">
            <el-tag v-if="row.revoked" type="danger" size="small">{{ $t('auth.status.revoked') }}</el-tag>
            <el-tag v-else-if="isExpired(row)" type="warning" size="small">{{ $t('auth.status.expired') }}</el-tag>
            <el-tag v-else-if="!row.enabled" type="info" size="small">{{ $t('auth.status.disabled') }}</el-tag>
            <el-tag v-else type="success" size="small">{{ $t('auth.status.enabled') }}</el-tag>
          </template>
        </el-table-column>
        <el-table-column :label="$t('auth.col.online')" prop="_online" width="70" sortable="custom">
          <template #default="{ row }">
            <span class="online-cell" :title="row.lastSeenAt ? fmtTime(row.lastSeenAt) : ''">
              <span class="online-dot" :class="{ on: !!row.online }" />
              <span>{{ row.online ? $t('auth.online') : $t('auth.offline') }}</span>
            </span>
          </template>
        </el-table-column>
        <el-table-column :label="$t('auth.col.last_active')" prop="lastActiveAt" width="106" sortable="custom">
          <template #default="{ row }">
            <span :title="fmtTime(row.lastActiveAt)">{{ fmtShortTime(row.lastActiveAt) }}</span>
          </template>
        </el-table-column>
        <el-table-column :label="$t('auth.col.expires')" prop="exp" width="106" sortable="custom">
          <template #default="{ row }">
            <el-tooltip :content="fmtExp(row.exp)" placement="top">
              <span :class="{ dim: isExpired(row) }">{{ row.exp > 0 ? fmtShortTime(row.exp * 1000) : fmtExp(row.exp) }}</span>
            </el-tooltip>
          </template>
        </el-table-column>
        <el-table-column :label="$t('auth.col.last_login')" prop="lastLoginAt" width="106" sortable="custom">
          <template #default="{ row }">
            <span class="muted" :title="fmtTime(row.lastLoginAt)">{{ fmtShortTime(row.lastLoginAt) }}</span>
          </template>
        </el-table-column>
        <el-table-column :label="$t('auth.col.uses')" prop="uses" width="96" align="center" sortable="custom">
          <template #default="{ row }">
            <span>{{ row.uses }}</span>
            <span class="muted" :title="fmtTime(row.lastRunAt)"> / {{ fmtShortTime(row.lastRunAt) }}</span>
          </template>
        </el-table-column>
        <el-table-column :label="$t('auth.col.actions')" width="320" fixed="right">
          <template #default="{ row }">
            <div class="actions">
              <el-button link size="small" type="primary" data-action="edit-auth-user" @click="openEdit(row)">
                {{ $t('auth.action.edit') }}
              </el-button>
              <el-button v-if="row.exp > 0" link size="small" type="primary" data-action="extend-auth-user" @click="openExtend(row)">
                {{ $t('auth.action.extend') }}
              </el-button>
              <el-switch
                :model-value="row.enabled"
                size="small"
                @change="(v: any) => toggleEnabled(row, !!v)"
              />
              <el-button link size="small" :type="row.revoked ? 'success' : 'warning'" data-action="revoke-auth-user" @click="toggleRevoke(row)">
                {{ row.revoked ? $t('auth.action.restore') : $t('auth.action.revoke') }}
              </el-button>
              <el-button link size="small" type="primary" data-action="copy-auth-token" @click="viewToken(row)">
                {{ $t('auth.action.copy_token') }}
              </el-button>
              <el-button v-if="inviteBase" link size="small" type="primary" data-action="copy-auth-invite" @click="viewInvite(row)">
                {{ $t('auth.action.copy_invite') }}
              </el-button>
              <el-button link size="small" type="danger" data-action="delete-auth-user" @click="remove(row)">
                {{ $t('auth.action.delete') }}
              </el-button>
            </div>
          </template>
        </el-table-column>
      </el-table>
    </div>

    <Pager
      :total="filtered.length"
      :page="page"
      :page-size="pageSize"
      :page-sizes="[50, 100, 200, 1000]"
      @update:page="page = $event"
      @update:page-size="onPageSizeChange"
    />

    <el-dialog
      v-model="formOpen"
      :title="editingId ? $t('auth.dialog.edit_title') : $t('auth.dialog.add_title')"
      width="460px"
      class="authdialog"
    >
      <el-form label-position="top">
        <el-form-item :label="$t('auth.form.employee_id')" required>
          <el-input v-model="form.employeeId" :disabled="!!editingId" data-field="employee-id" />
        </el-form-item>
        <el-form-item :label="$t('auth.form.name_plain')">
          <el-input v-model="form.name" data-field="name" />
        </el-form-item>
        <el-form-item :label="$t('auth.form.groups')">
          <div class="groupseditor" data-field="groups">
            <div v-if="groupOptions.length" class="groupchecks">
              <el-checkbox-group v-model="form.groups">
                <el-checkbox
                  v-for="g in groupOptions"
                  :key="g"
                  :value="g"
                  :disabled="isDefaultGroup(g)"
                >{{ g }}</el-checkbox>
              </el-checkbox-group>
            </div>
            <span v-else class="muted">{{ $t('auth.form.groups_empty') }}</span>
            <div class="groupadd">
              <el-input
                v-model="newGroup"
                size="small"
                :placeholder="$t('auth.form.groups_add_ph')"
                data-field="new-group"
                @keyup.enter="addGroupHandler"
              />
              <el-button
                size="small"
                type="primary"
                :loading="groupAdding"
                data-action="add-group"
                @click="addGroupHandler"
              >{{ $t('auth.form.groups_add') }}</el-button>
            </div>
          </div>
        </el-form-item>
        <template v-if="editingId">
          <el-form-item :label="$t('auth.form.enabled')">
            <el-switch v-model="form.enabled" data-field="enabled" />
          </el-form-item>
          <el-form-item :label="$t('auth.form.expires')">
            <el-date-picker
              v-model="form.expiresAt"
              type="date"
              value-format="YYYY-MM-DD"
              style="width: 100%"
              data-field="expires"
            />
          </el-form-item>
        </template>
      </el-form>
      <template #footer>
        <el-button size="small" @click="formOpen = false">{{ $t('common.cancel') }}</el-button>
        <el-button size="small" type="primary" :loading="saving" data-action="submit-auth-user" @click="submitForm">
          {{ $t('common.ok') }}
        </el-button>
      </template>
    </el-dialog>

    <el-dialog v-model="secretOpen" :title="$t('auth.set_secret_title')" width="520px" class="authdialog">
      <div class="token-hint">{{ $t('auth.secret_hint') }}</div>
      <el-form label-position="top">
        <el-form-item :label="$t('auth.secret_input_label')">
          <el-input
            v-model="secretInput"
            type="password"
            show-password
            :placeholder="$t('auth.secret_placeholder')"
            data-field="jwt-secret-input"
          />
        </el-form-item>
      </el-form>
      <template #footer>
        <el-button size="small" @click="secretOpen = false">{{ $t('common.cancel') }}</el-button>
        <el-button size="small" type="primary" :loading="secretBusy" data-action="submit-jwt-secret" @click="submitSecret">
          {{ $t('common.ok') }}
        </el-button>
      </template>
    </el-dialog>

    <el-dialog v-model="extendOpen" :title="$t('auth.extend_dialog.title')" width="420px" class="authdialog">
      <div v-if="extendRow" class="token-hint">{{ extendRow.employeeId }} · {{ extendRow.name || extendRow.username || '-' }}</div>
      <el-form label-position="top">
        <el-form-item :label="$t('auth.extend_dialog.months')">
          <el-radio-group v-model="extendMonths" data-field="extend-months">
            <el-radio-button v-for="m in extendMonthsOptions" :key="m" :value="m">
              {{ $t('auth.extend_dialog.months_option', { n: m }) }}
            </el-radio-button>
          </el-radio-group>
        </el-form-item>
        <el-form-item>
          <el-checkbox v-model="extendAddToken" data-field="extend-add-token">{{ $t('auth.extend_dialog.add_token') }}</el-checkbox>
        </el-form-item>
        <div class="token-hint">{{ $t('auth.extend_dialog.preview', { date: extendPreviewDate }) }}</div>
      </el-form>
      <template #footer>
        <el-button size="small" @click="extendOpen = false">{{ $t('common.cancel') }}</el-button>
        <el-button size="small" type="primary" :loading="extendBusy" data-action="submit-extend" @click="confirmExtend">
          {{ $t('common.ok') }}
        </el-button>
      </template>
    </el-dialog>

    <el-dialog v-model="tokenOpen" :title="tokenTitle" width="560px" class="authdialog">
      <div class="token-hint">{{ $t('auth.token.hint') }}</div>
      <el-input v-model="tokenValue" type="textarea" :rows="3" readonly class="tokenbox" data-field="token-value" />
      <template v-if="inviteLinkValue">
        <div class="token-hint invite-hint">{{ $t('auth.invite_link.hint') }}</div>
        <el-input v-model="inviteLinkValue" type="textarea" :rows="2" readonly class="tokenbox" data-field="invite-link-value" />
      </template>
      <template #footer>
        <el-button size="small" type="primary" data-action="copy-token-value" @click="copyCurrentToken">
          {{ tokenCopied ? $t('auth.token.copied') : $t('auth.token.copy') }}
        </el-button>
        <el-button v-if="inviteLinkValue" size="small" type="primary" data-action="copy-invite-link" @click="copyInviteLink">
          {{ inviteCopied ? $t('auth.invite_link.copied') : $t('auth.invite_link.copy') }}
        </el-button>
        <el-button size="small" @click="tokenOpen = false">{{ $t('auth.token.close') }}</el-button>
      </template>
    </el-dialog>
  </div>
</template>

<style scoped>
.authview { height: 100%; min-height: 0; display: flex; flex-direction: column; gap: 8px; padding: 8px 10px; box-sizing: border-box; }
.authview.embedded { height: auto; padding: 0; }
.authview.embedded .tablewrap { height: 320px; flex: none; }
.notice { flex: none; }
.toolbar { display: flex; align-items: center; gap: 10px; flex-wrap: wrap; flex: none; }
.title { font-weight: 700; font-size: 16px; color: var(--tx1); flex: 1; min-width: 120px; }
.tools { display: flex; align-items: center; gap: 8px; flex-wrap: wrap; }
.search { width: 220px; }
.tablewrap { flex: 1; min-height: 0; }
.muted { color: var(--tx4); font-size: 12px; }
.empcell { display: flex; flex-direction: column; gap: 2px; line-height: 1.35; }
.empid { color: var(--tx1); }
.hostcell { display: flex; flex-direction: column; gap: 1px; line-height: 1.3; min-width: 0; }
.hostname { color: var(--tx1); font-size: 12px; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.hostmeta { color: var(--tx4); font-size: 11px; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.grptag { margin: 1px 4px 1px 0; }
.online-cell { display: inline-flex; align-items: center; gap: 6px; }
.online-dot { width: 8px; height: 8px; border-radius: 50%; background: var(--tx6); opacity: .55; }
.online-dot.on { background: #2ecc71; opacity: 1; box-shadow: 0 0 0 3px rgba(46, 204, 113, .16); }
.dim { color: var(--tx4); }
.actions { display: flex; align-items: center; gap: 4px; flex-wrap: wrap; }
.actions :deep(.el-button) { padding: 0; margin-left: 0; height: 20px; font-size: 12px; }
.actions :deep(.el-switch) { height: 18px; }
.pager { flex: none; display: flex; justify-content: flex-end; }
.token-hint { color: var(--tx4); font-size: 12px; margin-bottom: 8px; line-height: 1.6; }
.invite-hint { margin-top: 12px; }
.tokenbox :deep(textarea) { font-family: ui-monospace, Consolas, monospace; font-size: 12px; }
.authdialog { max-width: 92vw; }
.groupseditor { width: 100%; display: flex; flex-direction: column; gap: 8px; }
.groupchecks { max-height: 160px; overflow: auto; }
.groupadd { display: flex; align-items: center; gap: 6px; }
</style>

