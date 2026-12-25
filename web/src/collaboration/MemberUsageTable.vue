<script setup lang="ts">
import { computed, ref } from 'vue';
import { t } from '../i18n';
import { fmtNum, fmtTime, isOnline, machineLabel, machineFullLabel, mergeMachines } from './usagePeers';
import type { MachineRow } from './usagePeers';
import type { CollabApi } from './useCollab';
import { EMPTY_SNAPSHOT } from './types';
import type { CollabUsage, CollabGroup } from './types';
import { toCsv, downloadZip, zipStamp } from '../csv';
import UsageProbeDialog from './UsageProbeDialog.vue';

interface MemberAuthUser { id?: string; employeeId?: string; username?: string; name?: string; online?: boolean; lastSeenAt?: number }
type MemberRow = MachineRow & { authUsername?: string; mergedIds?: string[]; mergedOnline?: boolean };
const props = defineProps<{
  collab: CollabApi;
  peers: Record<string, CollabUsage>;
  group?: CollabGroup | null;
  online?: Record<string, boolean>;
  serverInfo?: { id?: string; name?: string; host?: string; port?: number; hostname?: string; version?: string; agent?: string } | null;
  authUsers?: MemberAuthUser[] | null;
}>();
const snap = computed(() => props.collab.state.value ?? EMPTY_SNAPSHOT);
const activeGroup = computed(() => {
  if (props.group) return props.group;
  const s = snap.value;
  const meId = s.identity?.machineId || '';
  const groups = s.groups || [];
  // 客户端以「已加入的 Server 群」为准（可能还存在本机旧群，不能只看 groups[0]）
  const joined = meId
    ? groups.find((g) => g && g.hubId && g.hubId !== meId && (g.members || []).some((m) => m && m.machineId === meId))
    : null;
  if (joined) return joined;
  const owned = meId ? groups.find((g) => g && g.hubId === meId) : null;
  if (owned) return owned;
  if (s.group) return s.group;
  return groups[0] || null;
});
const hubId = computed(() => activeGroup.value?.hubId || '');
const me = computed(() => snap.value.identity.machineId);
const norm = (v?: unknown) => String(v || '').trim().toLowerCase();
function matchAuthUser(row: MachineRow, list: MemberAuthUser[]): MemberAuthUser | null {
  const eid = norm(row.employeeId);
  const uname = norm(row.username);
  if (eid) {
    const byEid = list.find((u) => norm(u.employeeId) === eid || norm(u.id) === eid);
    if (byEid) return byEid;
  }
  if (uname) {
    return list.find((u) => norm(u.username) === uname || norm(u.employeeId) === uname || norm(u.name) === uname) || null;
  }
  return null;
}
function memberUserKey(r: MemberRow, au: MemberAuthUser | null): string {
  if (au) {
    const k = norm(au.id || au.employeeId || au.username || au.name);
    if (k) return `auth:${k}`;
  }
  const eid = norm(r.employeeId);
  if (eid) return `emp:${eid}`;
  const uname = norm(r.username);
  if (uname) return `name:${uname}`;
  return `mid:${String(r.machineId || '')}`;
}
// 机器列表与 token 用量统一以 Server 返回的快照（peers）为准，Server 与各 Client 展示一致；
// 传入用户授权清单时仅展示授权用户，并以授权里的用户名/工号对齐显示。
// 同一个工号/用户可能有多条机器记录（多台机器或重连换了 machineId）：
// 只展示一行，后面的（上报时间更晚的）覆盖前面的。
const rows = computed<MemberRow[]>(() => {
  const base = mergeMachines(props.peers, []).map((r) => ({ ...r, inGroup: true }));
  const authList = Array.isArray(props.authUsers) ? props.authUsers : null;
  const out = new Map<string, MemberRow>();
  for (const r of base) {
    const au = authList ? matchAuthUser(r, authList) : null;
    if (authList && !au) continue;
    let row: MemberRow = { ...r };
    if (au) {
      const username = String(au.username || r.username || '').trim();
      const employeeId = String(au.employeeId || r.employeeId || '').trim();
      row = { ...row, username, employeeId, authUsername: username };
    }
    const key = memberUserKey(row, au);
    const prev = out.get(key);
    if (!prev) {
      out.set(key, { ...row, mergedIds: [row.machineId], mergedOnline: rowOnline(row) });
      continue;
    }
    const ids = [...(prev.mergedIds || [prev.machineId]), row.machineId];
    const online = !!prev.mergedOnline || rowOnline(row);
    const newer = (Number(row.receivedAt) || 0) >= (Number(prev.receivedAt) || 0) ? row : prev;
    out.set(key, { ...newer, mergedIds: ids, mergedOnline: online });
  }
  return [...out.values()];
});
// 服务器身份变化后（换 IP/端口会重建 machineId 与群记录），客户端可能仍留着旧群；
// 快照里的 server.id 才是当前 Server 的真实身份，在线判定与群主标记都以它为准。
const serverId = computed(() => String(props.serverInfo?.id || '').trim());
const effectiveHubId = computed(() => serverId.value || hubId.value);
const hubMember = computed(() => {
  const g = activeGroup.value;
  if (!g) return null;
  const id = effectiveHubId.value || g.hubId;
  return (g.members || []).find((m) => m.machineId === id) || null;
});
const hubRow = computed(() => {
  const id = effectiveHubId.value;
  return id ? (rows.value.find((r) => r.machineId === id) || null) : null;
});
function rowOnline(row: MemberRow): boolean {
  if (typeof row?.mergedOnline === 'boolean') return row.mergedOnline;
  const mid = String(row?.machineId || '');
  if (mid && props.online && Object.prototype.hasOwnProperty.call(props.online, mid)) return !!props.online[mid];
  const authList = Array.isArray(props.authUsers) ? props.authUsers : null;
  if (authList) {
    const au = matchAuthUser(row, authList);
    if (au?.online) return true;
  }
  return isOnline(row?.receivedAt);
}
function isLoopbackIp(ip: unknown): boolean {
  const s = String(ip || '').trim().replace(/^::ffff:/i, '');
  return !s || s === '::1' || s === '::' || s === '0.0.0.0' || s === 'localhost' || /^127\./.test(s);
}
function rowHost(row: MachineRow): string {
  const mid = String(row.machineId || '').trim()
    .replace(/^\[([^\]]+)\]:\d+$/, '$1')
    .replace(/^([^:]+):\d+$/, '$1');
  const list = [row.remoteIp, row.host, mid].map((x) => String(x || '').trim()).filter(Boolean);
  return list.find((ip) => !isLoopbackIp(ip)) || list[0] || '';
}
function rowPort(row: MachineRow): number {
  const fromReport = Number(row.port) || 0;
  if (fromReport) return fromReport;
  const m = String(row.machineId || '').trim().match(/:(\d+)$/);
  return m ? Number(m[1]) || 0 : 0;
}
function rowIp(row: MachineRow): string {
  return rowHost(row) || '-';
}
function rowAddr(row: MachineRow): string {
  const host = rowHost(row);
  if (!host) return '-';
  const port = rowPort(row);
  return port ? `${host}:${port}` : host;
}
const serverOnline = computed(() => {
  const ids = [effectiveHubId.value, hubId.value].filter(Boolean);
  if (!ids.length) return false;
  if (props.online) {
    for (const id of ids) {
      if (Object.prototype.hasOwnProperty.call(props.online, id)) return !!props.online[id];
    }
  }
  if (ids.includes(me.value)) return true;
  return ids.some((id) => isOnline((rows.value.find((r) => r.machineId === id) || null)?.receivedAt));
});
const serverName = computed(() => {
  const info = props.serverInfo;
  const fromServer = String((info && info.name) || '').trim();
  if (fromServer) return fromServer;
  const g = activeGroup.value;
  if (!g) return '';
  const hub = hubMember.value;
  const row = hubRow.value;
  const user = hub?.username || row?.username || hub?.employeeId || row?.employeeId || '';
  return String(g.serverName || user || g.name || '').trim();
});
const serverHostname = computed(() => {
  const info = props.serverInfo;
  const fromInfo = String((info && info.hostname) || '').trim();
  if (fromInfo) return fromInfo;
  return String((hubMember.value as { hostname?: string } | null)?.hostname || '').trim();
});
const serverVersion = computed(() => {
  const info = props.serverInfo;
  const fromInfo = String((info && info.version) || '').trim();
  if (fromInfo) return fromInfo;
  return String((hubMember.value as { version?: string } | null)?.version || '').trim();
});
const serverAgent = computed(() => {
  const info = props.serverInfo;
  const fromInfo = String((info && info.agent) || '').trim();
  if (fromInfo) return fromInfo;
  return String(hubRow.value?.agent || '').trim();
});
const serverAddress = computed(() => {
  const info = props.serverInfo;
  if (info) {
    const h = String(info.host || '').trim();
    const p = Number(info.port) || 0;
    if (h && p) return `${h}:${p}`;
  }
  const hub = hubMember.value || hubRow.value;
  const host = String(hub?.host || '').trim();
  const port = Number(hub?.port) || 0;
  return host && port ? `${host}:${port}` : '';
});
function displayName(row: MachineRow): string {
  if (row.machineId === effectiveHubId.value && serverName.value) return serverName.value;
  return machineLabel(row);
}
function rowMeta(row: MachineRow): string {
  const primary = displayName(row);
  const parts: string[] = [];
  const uname = String(row.username || '').trim();
  const eid = String(row.employeeId || '').trim();
  if (uname && uname !== primary) parts.push(uname);
  if (eid && eid !== primary && eid !== uname) parts.push(eid);
  return parts.join(' / ');
}
const emit = defineEmits<{ (e: 'removed'): void }>();
const isHub = computed(() => !!effectiveHubId.value && effectiveHubId.value === me.value);
const cleanMode = ref(false);
const selected = ref<string[]>([]);
const cleaning = ref(false);
function toggleClean() { cleanMode.value = !cleanMode.value; selected.value = []; }
function rowMachineIds(row: MemberRow): string[] {
  return row.mergedIds && row.mergedIds.length ? row.mergedIds : [row.machineId];
}
function onSelectionChange(sel: MemberRow[]) { selected.value = sel.flatMap((r) => rowMachineIds(r)); }
function selectable(row: MemberRow) { return rowMachineIds(row).some((id) => id !== me.value); }
async function confirmClean() {
  const g = activeGroup.value;
  const ids = selected.value.slice();
  if (!g || !ids.length) return;
  if (!confirm(t('collab.member.clean_confirm', { count: String(ids.length) }))) return;
  const memberIds = ids.filter((id) => (g.members || []).some((m) => m.machineId === id));
  cleaning.value = true;
  try {
    if (memberIds.length) await props.collab.removeMembers(g.id, memberIds);
    await props.collab.removeUsagePeers(g.id, ids);
    await props.collab.refresh();
    emit('removed');
    cleanMode.value = false;
    selected.value = [];
  } catch (e) {
    alert(t('collab.member.clean_failed', { msg: (e as Error)?.message || String(e) }));
  } finally {
    cleaning.value = false;
  }
}
defineExpose({ onSelectionChange, confirmClean });

function rowClassName({ row }: { row: MachineRow }): string {
  const cls = [];
  if (row.machineId === effectiveHubId.value) cls.push('master-row');
  if (row.machineId === me.value) cls.push('probe-row');
  return cls.join(' ');
}

// 只有自己那台能看采集原文（原文只存在本机）
const probeOpen = ref(false);
const probeLabel = ref('');
function onRowClick(row: MachineRow) {
  if (row.machineId !== me.value) return;
  probeLabel.value = machineFullLabel(row);
  probeOpen.value = true;
}

const num = (v?: number) => fmtNum(v);
// 黑洞（本应用）消息总数 / 字符总数：所有机器合计，展示在表格下方
const totalVoidMessages = computed(() => rows.value.reduce((s, r) => s + (Number(r.voidMessages) || 0), 0));
const totalVoidChars = computed(() => rows.value.reduce((s, r) => s + (Number(r.voidChars) || 0), 0));
const NUMERIC = new Set(['messages', 'chatMessages', 'voidMessages', 'voidChars', 'input', 'output', 'cacheRead', 'cacheWrite']);
// 合计行：数值列求和，机器名列显示「合计」。
function summaryMethod({ columns, data }: { columns: any[]; data: MachineRow[] }) {
  return columns.map((col: any) => {
    if (col.type === 'selection') return '';
    if (!col.property) return t('master.col_total');
    if (!NUMERIC.has(col.property)) return '';
    const sum = data.reduce((acc, r) => acc + (Number((r as any)[col.property]) || 0), 0);
    return num(sum);
  });
}

const exporting = ref(false);
async function exportCsv() {
  if (!rows.value.length) return;
  exporting.value = true;
  try {
    const header = [t('usage.machine'), t('usage.agent'), t('usage.hostname'), t('usage.address'), t('usage.version'), t('usage.ip'), t('usage.host'), t('usage.port'), t('usage.sessions'), t('usage.messages'), t('usage.chat_messages'), t('usage.void_messages'), t('usage.void_chars'), t('usage.input'), t('usage.output'), t('usage.cache_read'), t('usage.cache_write'), t('usage.cost'), t('usage.last_report')];
    const data = rows.value.map((r) => [
      machineLabel(r), r.agent || '', r.hostname || '', rowAddr(r), r.version || '', rowIp(r), r.host || '', r.port || '', r.sessions ?? '', r.messages ?? '', r.chatMessages ?? '', r.voidMessages ?? '', r.voidChars ?? '', r.input ?? '', r.output ?? '', r.cacheRead ?? '', r.cacheWrite ?? '', r.totalCost ?? '', fmtTime(r.receivedAt),
    ]);
    await downloadZip(`group-members-${zipStamp()}.zip`, [{ name: 'group-members.csv', content: toCsv(header, data) }]);
  } catch (e) {
    alert(t('collab.member.export_failed', { msg: (e as Error)?.message || String(e) }));
  } finally {
    exporting.value = false;
  }
}
</script>

<template>
  <div class="mwrap">
    <div class="mtool">
      <span v-if="cleanMode" class="selhint">{{ $t('collab.member.clean_select') }}</span>
      <template v-if="cleanMode">
        <button class="mini" :disabled="cleaning || !selected.length" @click="confirmClean">
          {{ $t('collab.member.clean_delete') }} ({{ selected.length }})
        </button>
        <button class="mini" :disabled="cleaning" @click="toggleClean">{{ $t('common.cancel') }}</button>
      </template>
      <button v-else-if="isHub" class="mini" :disabled="!rows.length" @click="toggleClean">
        {{ $t('collab.member.clean') }}
      </button>
      <button class="mini" :disabled="exporting || !rows.length" @click="exportCsv">
        {{ $t('collab.member.export') }}
      </button>
    </div>
    <div v-if="activeGroup" class="srvbar">
      <span class="srvtag">{{ $t('usage.server_side') }}</span>
      <span class="dot" :class="{ on: serverOnline }" :title="serverOnline ? $t('usage.online') : $t('usage.offline')" />
      <span class="srvname">{{ serverName || '-' }}</span>
      <span v-if="serverHostname" class="srvagent" :title="$t('usage.hostname')">{{ $t('usage.hostname') }}: {{ serverHostname }}</span>
      <span v-if="serverVersion" class="srvagent" :title="$t('usage.version')">{{ $t('usage.version') }}: {{ serverVersion }}</span>
      <span class="srvagent" :title="$t('usage.agent')">{{ $t('usage.agent') }}: {{ serverAgent || '-' }}</span>
      <span class="srvstate">{{ serverOnline ? $t('usage.online') : $t('usage.offline') }}</span>
      <span class="kl">{{ $t('master_mode.server_address') }}</span>
      <code class="srvaddr">{{ serverAddress || '-' }}</code>
      <span v-if="effectiveHubId === me" class="mebadge">{{ $t('collab.member.me') }}</span>
    </div>
    <el-table
      :data="rows"
      size="small"
      class="utable"
      :default-sort="{ prop: 'messages', order: 'descending' }"
      :row-class-name="rowClassName"
      :empty-text="t('collab.member.empty')"
      :show-summary="rows.length > 0"
      :summary-method="summaryMethod"
      @row-click="onRowClick"
      @selection-change="onSelectionChange"
    >
      <el-table-column v-if="cleanMode" type="selection" :selectable="selectable" width="40" />
      <el-table-column :label="$t('usage.machine')" sortable :sort-by="(r: any) => machineLabel(r)" min-width="190">
        <template #default="{ row }">
          <div class="mcell">
            <span class="dot" :class="{ on: rowOnline(row) }" :title="rowOnline(row) ? $t('usage.online') : $t('usage.offline')" />
            <span v-if="row.machineId === effectiveHubId" class="crown">👑 {{ $t('collab.member.master') }}</span>
            <span v-if="row.machineId === me" class="mebadge">{{ $t('collab.member.me') }}</span>
            <span class="mname" :class="{ probe: row.machineId === me }" :title="row.machineId === me ? $t('usage.probe.hint') : machineFullLabel(row)">{{ displayName(row) }}</span>
            <span v-if="rowMeta(row)" class="mid">{{ rowMeta(row) }}</span>
            <span v-if="row.source === 'image'" class="imgsrc" :title="$t('usage.source.image')">🖼</span>
            <span v-if="!row.inGroup" class="tag">{{ $t('usage.not_in_group') }}</span>
          </div>
        </template>
      </el-table-column>
      <el-table-column :label="$t('collab.member.username')" min-width="120">
        <template #default="{ row }">{{ row.authUsername || row.username || '-' }}</template>
      </el-table-column>
      <el-table-column :label="$t('usage.agent')" min-width="96">
        <template #default="{ row }">{{ row.agent || '-' }}</template>
      </el-table-column>
      <el-table-column :label="$t('usage.hostname')" min-width="130">
        <template #default="{ row }"><span :title="row.hostname || ''">{{ row.hostname || '-' }}</span></template>
      </el-table-column>
      <el-table-column :label="$t('usage.address')" sortable :sort-by="(r: any) => rowAddr(r)" min-width="150">
        <template #default="{ row }">
          <span class="ipval" :title="row.host && row.remoteIp && row.host !== row.remoteIp ? `${row.remoteIp} / ${row.host}${rowPort(row) ? ':' + rowPort(row) : ''}` : rowAddr(row)">{{ rowAddr(row) }}</span>
        </template>
      </el-table-column>
      <el-table-column :label="$t('usage.version')" min-width="120">
        <template #default="{ row }"><span :title="row.version || ''">{{ row.version || '-' }}</span></template>
      </el-table-column>
      <el-table-column prop="messages" :label="$t('usage.messages')" sortable width="80" align="right">
        <template #default="{ row }">{{ num(row.messages) }}</template>
      </el-table-column>
      <el-table-column prop="chatMessages" :label="$t('usage.chat_messages')" sortable width="96" align="right">
        <template #default="{ row }">{{ num(row.chatMessages) }}</template>
      </el-table-column>
      <el-table-column prop="voidMessages" :label="$t('usage.void_messages')" sortable width="96" align="right">
        <template #default="{ row }">{{ num(row.voidMessages) }}</template>
      </el-table-column>
      <el-table-column prop="voidChars" :label="$t('usage.void_chars')" sortable width="96" align="right">
        <template #default="{ row }">{{ num(row.voidChars) }}</template>
      </el-table-column>
      <el-table-column prop="input" :label="$t('usage.input')" sortable width="64" align="right">
        <template #default="{ row }">{{ num(row.input) }}</template>
      </el-table-column>
      <el-table-column prop="output" :label="$t('usage.output')" sortable width="64" align="right">
        <template #default="{ row }">{{ num(row.output) }}</template>
      </el-table-column>
      <el-table-column prop="cacheRead" :label="$t('usage.cache_read')" sortable width="80" align="right">
        <template #default="{ row }">{{ num(row.cacheRead) }}</template>
      </el-table-column>
      <el-table-column prop="cacheWrite" :label="$t('usage.cache_write')" sortable width="80" align="right">
        <template #default="{ row }">{{ num(row.cacheWrite) }}</template>
      </el-table-column>
      <el-table-column prop="receivedAt" :label="$t('usage.last_report')" sortable min-width="140" align="right">
        <template #default="{ row }">{{ fmtTime(row.receivedAt) }}</template>
      </el-table-column>
    </el-table>
    <div v-if="rows.length" class="msum">
      <span>{{ $t('usage.total_void_messages') }}：{{ num(totalVoidMessages) }}</span>
      <span>{{ $t('usage.total_void_chars') }}：{{ num(totalVoidChars) }}</span>
    </div>
    <UsageProbeDialog :open="probeOpen" :label="probeLabel" @close="probeOpen = false" />
  </div>
</template>

<style scoped>
.mcell { display: flex; align-items: center; min-width: 0; }
.srvbar { flex: none; display: flex; align-items: center; gap: 8px; flex-wrap: wrap; padding: 6px 10px; border-top: 1px solid var(--bd); border-bottom: 1px solid var(--bd); background: var(--bg2); font-size: 12px; color: var(--tx2); }
.srvbar .dot { margin-right: 0; }
.srvtag { font-weight: 700; color: var(--tx1); }
.srvname { font-weight: 700; color: var(--tx1); }
.srvagent { color: var(--tx3); }
.srvstate { color: var(--tx4); }
.srvbar .kl { color: var(--tx4); }
.srvaddr { background: var(--bg4); border: 1px solid var(--bd); border-radius: 4px; padding: 1px 6px; font-family: ui-monospace, Consolas, monospace; font-size: 12px; word-break: break-all; }
.dot { flex: none; display: inline-block; width: 8px; height: 8px; border-radius: 50%; background: var(--tx6); margin-right: 6px; }
.dot.on { background: #2ecc71; box-shadow: 0 0 0 0 rgba(46, 204, 113, .6); animation: dot-breath 1.6s ease-in-out infinite; }
@keyframes dot-breath {
  0% { opacity: .65; box-shadow: 0 0 0 0 rgba(46, 204, 113, .55); }
  50% { opacity: 1; box-shadow: 0 0 0 6px rgba(46, 204, 113, 0); }
  100% { opacity: .65; box-shadow: 0 0 0 0 rgba(46, 204, 113, 0); }
}
.mname { color: var(--tx1); min-width: 0; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.mname.probe { cursor: pointer; text-decoration: underline dotted; }
.mid { flex: none; margin-left: 6px; color: var(--tx4); font-size: 11px; white-space: nowrap; }
.imgsrc { flex: none; margin-left: 6px; font-size: 12px; line-height: 1; }
.utable :deep(tr.probe-row) { cursor: pointer; }
.tag { flex: none; margin-left: 8px; padding: 0 6px; border: 1px solid var(--bd); border-radius: 4px; color: var(--tx6); font-size: 11px; white-space: nowrap; }
.crown { flex: none; margin-right: 6px; padding: 0 6px; border-radius: 4px; background: var(--warn); color: #fff; font-size: 11px; font-weight: 700; line-height: 18px; white-space: nowrap; }
.mebadge { flex: none; margin-right: 6px; padding: 0 6px; border-radius: 4px; background: var(--ac); color: var(--onac); font-size: 11px; font-weight: 700; line-height: 18px; white-space: nowrap; }
.mwrap { display: flex; flex-direction: column; min-height: 0; }
.msum { flex: none; display: flex; gap: 18px; padding: 6px 10px; border-top: 1px solid var(--bd); color: var(--tx3); font-size: 12px; }
.msum span { white-space: nowrap; }
.mtool { flex: none; display: flex; justify-content: flex-end; padding: 4px 8px; }
.mtool .mini { background: none; border: 1px solid var(--bd); color: var(--tx2); border-radius: 4px; padding: 2px 8px; cursor: pointer; font-size: 11px; font-family: inherit; }
.mtool .mini:disabled { opacity: 0.5; cursor: default; }
.selhint { color: var(--tx6); font-size: 11px; margin-right: auto; }
.utable { width: 100%; flex: 1; min-height: 0; }
.utable :deep(.cell) { white-space: nowrap; word-break: normal; }
.utable :deep(tr.master-row) td.el-table__cell { background: color-mix(in srgb, var(--warn) 14%, transparent); }
.utable :deep(tr.master-row) td.el-table__cell:first-child { box-shadow: inset 3px 0 0 var(--warn); }
</style>
