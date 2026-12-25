<script setup lang="ts">
import { computed, onBeforeUnmount, onMounted, nextTick, ref, watch } from 'vue';
import * as echarts from 'echarts/core';
import { LineChart } from 'echarts/charts';
import { GridComponent, TooltipComponent, LegendComponent } from 'echarts/components';
import { CanvasRenderer } from 'echarts/renderers';
import { t } from '../i18n';
import { useTheme } from '../theme';
import { ElMessageBox } from 'element-plus';
import ReportExportDialog from '../report/ReportExportDialog.vue';
import { buildTokenReport, TOKEN_REPORT_NAME } from '../report/tokenReport';
import MemberUsageTable from './MemberUsageTable.vue';
import WorkStatusList from './WorkStatusList.vue';
import ClientSettings from './ClientSettings.vue';
import type { CollabApi } from './useCollab';
import type { CollabUsage, CollabSessionRow, CollabGroup } from './types';

echarts.use([LineChart, GridComponent, TooltipComponent, LegendComponent, CanvasRenderer]);

const props = defineProps<{ collab: CollabApi }>();

interface RemoteState { enabled: boolean; expiresAt?: number; address?: string | null; host?: string; port?: number; users?: number; needRestart?: boolean; local?: boolean }
interface StatUser { userId: string; userName: string; messages: number; chars: number; sessions: number; firstTs: number; lastTs: number }
interface StatSession { userId: string; userName: string; projectId: string; sessionId: string; tabName: string; messages: number; chars: number; firstTs: number; lastTs: number }
interface StatMonth { userId: string; userName: string; month: string; messages: number; chars: number }
interface StatDay { userId: string; userName: string; day: string; messages: number; chars: number }
interface StatVoidSessionDay { userId: string; userName: string; day: string; sessionId: string; tabName: string; projectId: string; messages: number; chars: number }
interface StatAuthUser { id?: string; employeeId: string; username?: string; name?: string; online?: boolean; lastSeenAt?: number }
interface Stats { totals: { messages: number; chars: number; sessions: number; users: number }; users: StatUser[]; sessions: StatSession[]; months: StatMonth[]; days: StatDay[]; voidSessionDays: StatVoidSessionDay[]; authUsers?: StatAuthUser[] }

const EMPTY: Stats = { totals: { messages: 0, chars: 0, sessions: 0, users: 0 }, users: [], sessions: [], months: [], days: [], voidSessionDays: [], authUsers: [] };
const { isDark } = useTheme();
const state = ref<RemoteState>({ enabled: false });
const stats = ref<Stats>(EMPTY);

// 时间筛选：最近一个月 / 半年 / 一年。本机数据（会话/消息/字符/每日/每月）按范围重算，
// 顶部「各 Agent」输入/输出等为上报快照（无按天增量，无法按范围重算，保持全量）。
type RangeKey = 'all' | '1m' | '6m' | '1y';
const RANGE_DAYS: Record<RangeKey, number> = { all: 36500, '1m': 30, '6m': 180, '1y': 365 };
const range = ref<RangeKey>('all');
const rangeDays = computed(() => RANGE_DAYS[range.value]);
function dayKeyOf(d: Date) {
  const p = (n: number) => String(n).padStart(2, '0');
  return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())}`;
}
const cutoff = computed(() => {
  const d = new Date();
  if (range.value === 'all') { d.setTime(0); return d; }
  d.setHours(0, 0, 0, 0);
  d.setDate(d.getDate() - rangeDays.value + 1);
  return d;
});
const startDayStr = computed(() => range.value === 'all' ? '0000-00-00' : dayKeyOf(cutoff.value));
const startMonthStr = computed(() => range.value === 'all' ? '0000-00' : startDayStr.value.slice(0, 7));
const startTs = computed(() => range.value === 'all' ? 0 : cutoff.value.getTime());
// 范围内本机每日记录
const localDays = computed(() => stats.value.days.filter((d) => !!d.day && d.day >= startDayStr.value));
// 范围内本机合计（消息/字符/会话）
const localTotals = computed(() => {
  let messages = 0;
  let chars = 0;
  for (const d of localDays.value) { messages += Number(d.messages) || 0; chars += Number(d.chars) || 0; }
  const sessions = stats.value.sessions.filter((s) => (Number(s.lastTs) || 0) >= startTs.value).length;
  return { messages, chars, sessions };
});

interface TokenRow {
  machineId: string; name: string; input: number; output: number; cacheRead: number; cacheWrite: number;
  messages: number; chatMessages: number; at: number;
}
const usagePeers = ref<Record<string, CollabUsage>>({});
const usageOnline = ref<Record<string, boolean>>({});
const usageServer = ref<{ id?: string; name?: string; host?: string; port?: number; agent?: string } | null>(null);
const usageAuthUsers = ref<StatAuthUser[] | null>(null);
const serverModeState = ref<{ enabled: boolean; name?: string; host?: string; port?: number; address?: string }>({ enabled: false });

// 已登录/加入的服务器列表：加入了多台服务器时可分别切换查看各自的 token 统计
interface TokenServer { id: string; groupId: string; name: string; host: string; port: number; own: boolean }
const serverNames = ref<Record<string, string>>({});
const servers = computed<TokenServer[]>(() => {
  const s = props.collab.state.value;
  const me = String(s?.identity?.machineId || '');
  const groups = (s?.groups || []) as CollabGroup[];
  const out: TokenServer[] = [];
  const seen = new Set<string>();
  const add = (g: CollabGroup, own: boolean) => {
    if (!g || !g.hubId) return;
    const id = String(g.hubId);
    if (!id || seen.has(id)) return;
    const hub = (g.members || []).find((m) => m && m.machineId === id) || null;
    seen.add(id);
    out.push({
      id, own,
      groupId: String(g.id || id),
      name: String(serverNames.value[id] || g.serverName || hub?.username || hub?.employeeId || g.name || id),
      host: String(hub?.host || ''),
      port: Number(hub?.port) || 0,
    });
  };
  for (const g of groups) {
    if (g && g.hubId && g.hubId !== me && (g.members || []).some((m) => m && m.machineId === me)) add(g, false);
  }
  const owned = me ? groups.find((g) => g && g.hubId === me) : null;
  if (owned) add(owned, true);
  // 开启了 Server 模式但本机群组尚未出现在快照里时，也默认展示自己的 Server
  if (serverModeState.value.enabled && !out.some((x) => x.own)) {
    const sm = serverModeState.value;
    const host = String(sm.address || '').trim()
      || (sm.host && sm.host !== '0.0.0.0' ? String(sm.host) : '')
      || (typeof location !== 'undefined' ? location.hostname : '');
    const port = Number(sm.port) || 0;
    const id = me || (host && port ? `${host}:${port}` : '');
    if (id) out.push({ id, own: true, groupId: id, name: String(sm.name || id), host, port });
  }
  return out;
});
const selectedServerId = ref('');
watch(servers, (list) => {
  if (!list.length) return;
  if (!list.some((x) => x.id === selectedServerId.value)) selectedServerId.value = list[0].id;
}, { immediate: true });
const selectedServer = computed(() => servers.value.find((x) => x.id === selectedServerId.value) || null);
const selectedServerGroup = computed<CollabGroup | null>(() => {
  const s = props.collab.state.value;
  const id = selectedServerId.value;
  if (!s || !id) return null;
  return ((s.groups || []) as CollabGroup[]).find((g) => g && g.hubId === id) || null;
});
const selectedServerAddress = computed(() => {
  const info = usageServer.value;
  const sameInfo = info && String(info.id || '') === String(selectedServerId.value || '');
  const sel = selectedServer.value;
  const host = String((sameInfo ? info?.host : '') || sel?.host || '').trim();
  const port = Number((sameInfo ? info?.port : 0) || sel?.port || 0);
  if (host && port) return `${host}:${port}`;
  if (state.value.address) return String(state.value.address);
  if (state.value.host && state.value.port) return `${state.value.host}:${state.value.port}`;
  return '';
});
const selectedServerLabel = computed(() => {
  const info = usageServer.value;
  const sameInfo = info && String(info.id || '') === String(selectedServerId.value || '');
  return String((sameInfo ? info?.name : '') || selectedServer.value?.name || '').trim();
});
const memberAuthUsers = computed<StatAuthUser[] | null>(() => {
  if (Array.isArray(usageAuthUsers.value)) return usageAuthUsers.value;
  if (!selectedServerId.value || selectedServer.value?.own) return stats.value.authUsers || [];
  return null;
});
function memberProfileOf(mid: string): { username?: string; employeeId?: string } | null {
  const s = props.collab.state.value;
  for (const g of (s?.groups || []) as CollabGroup[]) {
    const m = (g?.members || []).find((x) => x && x.machineId === mid);
    if (m) return m as { username?: string; employeeId?: string };
  }
  return null;
}
function peerDisplayName(mid: string, peer?: CollabUsage): string {
  const member = memberProfileOf(mid);
  const eid = String(peer?.employeeId || member?.employeeId || '').trim();
  if (eid) return eid;
  return String(peer?.username || member?.username || mid || '').trim();
}
const usageRows = computed<TokenRow[]>(() => Object.values(usagePeers.value).map((p) => ({
  machineId: String(p.machineId || ''),
  name: peerDisplayName(String(p.machineId || ''), p),
  input: Number(p.input) || 0,
  output: Number(p.output) || 0,
  cacheRead: Number(p.cacheRead) || 0,
  cacheWrite: Number(p.cacheWrite) || 0,
  messages: Number(p.messages) || 0,
  chatMessages: Number(p.chatMessages) || 0,
  at: Number(p.receivedAt) || 0,
})).sort((a, b) => b.messages - a.messages || b.input - a.input));
const usageTotals = computed(() => usageRows.value.reduce((acc, r) => ({
  input: acc.input + r.input,
  output: acc.output + r.output,
  cacheRead: acc.cacheRead + r.cacheRead,
  cacheWrite: acc.cacheWrite + r.cacheWrite,
  messages: acc.messages + r.messages,
  chatMessages: acc.chatMessages + r.chatMessages,
}), { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, messages: 0, chatMessages: 0 }));
const loading = ref(false);
const err = ref('');
const reportOpen = ref(false);
type DailyMap = Record<string, Record<string, Record<string, number> | undefined> | undefined>;
const localDaily = ref<DailyMap | null>(null);
const remoteDaily = ref<DailyMap | null>(null);
const usageDaily = computed<DailyMap>(() => remoteDaily.value ?? localDaily.value ?? {});
const statsSource = ref<'all' | 'opencode' | 'void'>('all');
const workStatusRef = ref<{ load?: () => Promise<void> } | null>(null);

async function loadPeers() {
  try {
    const sid = selectedServerId.value;
    const url = '/api/usage/peers?fresh=1&days=' + rangeDays.value + (sid ? `&masterId=${encodeURIComponent(sid)}` : '');
    const up = await fetch(url)
      .then((x) => (x.ok ? x.json() : { peers: {} }))
      .catch(() => ({ peers: {} })) as { peers?: Record<string, CollabUsage>; online?: Record<string, boolean>; server?: { id?: string; name?: string; host?: string; port?: number; hostname?: string; version?: string; agent?: string } | null; daily?: DailyMap; authUsers?: StatAuthUser[] };
    usagePeers.value = (up && up.peers) || {};
    usageOnline.value = (up && up.online && typeof up.online === 'object') ? up.online : {};
    usageServer.value = (up && up.server && typeof up.server === 'object') ? up.server : null;
    remoteDaily.value = (up && up.daily && typeof up.daily === 'object') ? up.daily : null;
    const upAuth = up ? (up as { authUsers?: StatAuthUser[] }).authUsers : undefined;
    usageAuthUsers.value = Array.isArray(upAuth) ? upAuth : null;
    const srv = usageServer.value;
    // Server 换 IP/端口后身份（machineId）会变，客户端若还留着旧群会按旧 hubId 展示导致误判离线；
    // 快照带回来的 server.id 是当前 Server 身份，存在对应新群时自动切到它。
    const stateNow = props.collab.state.value;
    const meNow = String(stateNow?.identity?.machineId || '');
    if (srv?.id && sid && String(srv.id) !== String(sid)) {
      const target = ((stateNow?.groups || []) as CollabGroup[]).find((g) => g && g.hubId === srv.id
        && (g.hubId === meNow || (g.members || []).some((m) => m && m.machineId === meNow)));
      if (target) {
        selectedServerId.value = String(srv.id);
        return;
      }
    }
    // 快照缺在线信息（旧版 Server 或拉取失败回退）时，用与 Client 设置相同的探测接口补服务器状态
    const groupId = selectedServerGroup.value?.id || '';
    const hubKey = String(srv?.id || selectedServerGroup.value?.hubId || sid || '');
    const hasHubOnline = !!hubKey && Object.prototype.hasOwnProperty.call(usageOnline.value, hubKey);
    if (!hasHubOnline && groupId && hubKey && hubKey !== meNow) {
      try {
        const hs = await fetch(`/api/collab/hub-status?groupId=${encodeURIComponent(groupId)}`)
          .then((x) => (x.ok ? x.json() : null))
          .catch(() => null) as { online?: boolean } | null;
        if (hs && hs.online === true) usageOnline.value = { ...usageOnline.value, [hubKey]: true };
      } catch { /* ignore */ }
    }
    const key = srv?.id || sid;
    const name = String(srv?.name || '').trim();
    if (key && name && serverNames.value[key] !== name) {
      serverNames.value = { ...serverNames.value, [key]: name };
    }
  } catch {
    usagePeers.value = {};
    usageOnline.value = {};
    usageServer.value = null;
    remoteDaily.value = null;
    usageAuthUsers.value = null;
  }
}
watch(selectedServerId, () => { void loadPeers(); });
async function load() {
  loading.value = true; err.value = '';
  try {
    const [st, ss, sm] = await Promise.all([
      fetch('/api/remote/state').then((x) => x.json()),
      fetch('/api/master/stats').then((x) => x.json()),
      fetch('/api/server-mode/state').then((x) => (x.ok ? x.json() : { enabled: false })).catch(() => ({ enabled: false })),
      loadPeers(),
    ]);
    state.value = st || { enabled: false };
    serverModeState.value = sm || { enabled: false };
    stats.value = ss.stats || EMPTY;
    await Promise.all([loadDaily(), workStatusRef.value?.load?.()]);
  } catch (e) { err.value = t('master.failed', { msg: (e as Error)?.message || String(e) }); }
  finally { loading.value = false; }
}

// OpenCode agent 每日用量（机器·天，/api/usage/daily）本机兜底；选中服务器可达时用快照里的全量 daily
async function loadDaily() {
  try {
    const r = await fetch('/api/usage/daily?days=' + rangeDays.value).then((x) => (x.ok ? x.json() : { daily: {} })).catch(() => ({ daily: {} }));
    localDaily.value = (r && r.daily) || {};
  } catch { localDaily.value = {}; }
  await nextTick();
  drawMergeChart();
}

function fmtTime(ts: number) {
  if (!ts) return '';
  try { return new Date(ts).toLocaleString(); } catch { return ''; }
}
function fmtNum(v: number | null | undefined) {
  const n = Number(v);
  return Number.isFinite(n) ? n.toLocaleString() : '0';
}
function authUserOf(userId = '', userName = ''): StatAuthUser | null {
  const list = stats.value.authUsers || [];
  const id = String(userId || '').trim();
  const name = String(userName || '').trim().toLowerCase();
  const key = (v?: string) => String(v || '').trim().toLowerCase();
  if (id && !id.startsWith('auth:')) {
    const byId = list.find((u) => (u.id && u.id === id) || (u.employeeId && key(u.employeeId) === key(id)));
    if (byId) return byId;
  }
  if (name) {
    return list.find((u) => (u.username && key(u.username) === name) || (u.name && key(u.name) === name) || (u.employeeId && key(u.employeeId) === name)) || null;
  }
  return null;
}
function authUserOnline(u: { userId?: string; userName?: string }): boolean {
  const lists = [stats.value.authUsers || [], usageAuthUsers.value || []];
  const eid = String(u.userName || '').trim().toLowerCase();
  const id = String(u.userId || '').trim();
  for (const list of lists) {
    const found = list.find((x) => (eid && (String(x.employeeId || '').trim().toLowerCase() === eid || String(x.username || '').trim().toLowerCase() === eid))
      || (id && (x.id === id || String(x.employeeId || '').trim().toLowerCase() === id.toLowerCase())));
    if (found?.online) return true;
  }
  return false;
}
function authDisplayName(userId = '', userName = ''): string {
  const raw = String(userName || '').trim();
  const u = authUserOf(userId, raw);
  if (u && u.employeeId) return u.employeeId;
  return raw;
}
function nameOf(userId: string, fallback = '') {
  if (!userId || userId.startsWith('auth:')) return authDisplayName(userId, fallback) || fallback || userId || t('master.host_user');
  const u = stats.value.users.find((x) => x.userId === userId);
  const name = authDisplayName(userId, u?.userName || fallback);
  return name || fallback || t('master.host_user');
}
function sessionLabel(s: StatSession) {
  return s.tabName || s.sessionId || t('master.unbound_session');
}
function projectLabel(projectId: string) { return projectId || t('master.unbound_project'); }

// 会话汇总里的会话都是本机会话；有 sessionId 时可点击跳回首页并恢复该会话。
function openSession(s: StatSession) {
  if (!s.sessionId) return;
  window.dispatchEvent(new CustomEvent('df-open-session', {
    detail: { sessionId: s.sessionId, name: s.tabName || undefined },
  }));
}

// 会话汇总 = 本机会话（可点击恢复）+ 各 slave 上报的会话（带机器名，可按机器地址打开）。
interface SessionView extends StatSession { machine: string; machineId: string; local: boolean; url: string; }
const ownMachineId = computed(() => props.collab.state.value?.identity.machineId || '');
function sessionUrl(sessionId: string, host = '', port = 0, local = false): string {
  if (!sessionId) return '';
  const q = `?sessionid=${encodeURIComponent(sessionId)}`;
  if (local) {
    // 本机会话固定用 127.0.0.1：用户在任意入口打开时，点击都能在本机恢复。
    const proto = window.location.protocol === 'https:' ? 'https:' : 'http:';
    return `${proto}//127.0.0.1${window.location.port ? ':' + window.location.port : ''}/${q}`;
  }
  if (!host || !port) return '';
  return `http://${host}:${port}/${q}`;
}
const allSessions = computed<SessionView[]>(() => {
  const own = ownMachineId.value;
  const rows: SessionView[] = [];
  for (const s of stats.value.sessions) {
    rows.push({ ...s, machineId: own, machine: t('master.this_machine'), local: true, url: sessionUrl(s.sessionId, '', 0, true) });
  }
  for (const [mid, peer] of Object.entries(usagePeers.value)) {
    if (!mid || mid === own) continue;
    const label = peerDisplayName(mid, peer);
    const host = String(peer.host || '');
    const port = Number(peer.port) || 0;
    for (const r of (peer.sessionRows || [])) {
      if (!r.sessionId) continue;
      rows.push({
        userId: r.userId || '', userName: r.userName || label,
        projectId: r.projectId || '', sessionId: r.sessionId, tabName: r.tabName || '',
        messages: Number(r.messages) || 0, chars: Number(r.chars) || 0,
        firstTs: 0, lastTs: Number(r.lastTs) || 0,
        machineId: mid, machine: label, local: false,
        url: sessionUrl(r.sessionId, host, port, false),
      });
    }
  }
  rows.sort((a, b) => b.lastTs - a.lastTs);
  return rows;
});

// 会话汇总按时间范围过滤（按最后活跃时间）
const filteredSessions = computed(() => allSessions.value.filter((s) => (Number(s.lastTs) || 0) >= startTs.value));

// 会话趋势：按授权用户工号聚合每日活跃会话数（去重同一会话在同一天内只计一次）
function dayKeyOfTs(ts: number): string {
  const n = Number(ts) || 0;
  if (n <= 0) return '';
  const d = new Date(n);
  return Number.isFinite(d.getTime()) ? dayKeyOf(d) : '';
}
function sessionUserLabel(userId = '', userName = ''): string {
  const mapped = authDisplayName(userId, userName);
  return mapped || String(userId || '').trim() || t('master.host_user');
}
const sessionDayMap = computed(() => {
  const map = new Map<string, { day: string; user: string; messages: number }>();
  const add = (day: string, userId: string, userName: string, sessionId: string, tabName: string, projectId: string, messages = 0) => {
    if (!/^\d{4}-\d{2}-\d{2}$/.test(day) || day < startDayStr.value) return;
    const user = sessionUserLabel(userId, userName);
    const sess = String(sessionId || '').trim() || String(tabName || '').trim() || String(projectId || '').trim() || '-';
    const key = `${day}\u0000${user}\u0000${sess}`;
    if (!map.has(key)) map.set(key, { day, user, messages: 0 });
    const rec = map.get(key)!;
    rec.messages += Math.max(0, Number(messages) || 0);
  };
  const localDays = Array.isArray(stats.value.voidSessionDays) ? stats.value.voidSessionDays : [];
  if (localDays.length) {
    for (const r of localDays) add(String(r.day || ''), String(r.userId || ''), String(r.userName || ''), String(r.sessionId || ''), String(r.tabName || ''), String(r.projectId || ''), Number(r.messages) || 0);
  } else {
    for (const s of stats.value.sessions || []) add(dayKeyOfTs(Number(s.lastTs) || 0), String(s.userId || ''), String(s.userName || ''), String(s.sessionId || ''), String(s.tabName || ''), String(s.projectId || ''), Number(s.messages) || 0);
  }
  const own = ownMachineId.value;
  for (const [mid, peer] of Object.entries(usagePeers.value)) {
    if (!mid || mid === own) continue;
    const peerDays = Array.isArray(peer.voidSessionDays) ? peer.voidSessionDays : [];
    if (peerDays.length) {
      for (const r of peerDays) add(String(r.day || ''), String(r.userId || ''), String(r.userName || ''), String(r.sessionId || ''), String(r.tabName || ''), String(r.projectId || ''), Number(r.messages) || 0);
    } else {
      const label = peerDisplayName(mid, peer);
      for (const r of peer.sessionRows || []) add(dayKeyOfTs(Number(r.lastTs) || 0), String(r.userId || ''), String(r.userName || label), String(r.sessionId || ''), String(r.tabName || ''), String(r.projectId || ''), Number(r.messages) || 0);
    }
  }
  return map;
});
const sessionDailyMessageRows = computed(() => {
  const byDay = new Map<string, number>();
  for (const rec of sessionDayMap.value.values()) byDay.set(rec.day, (byDay.get(rec.day) || 0) + (Number(rec.messages) || 0));
  return [...byDay.entries()]
    .filter(([, messages]) => messages > 0)
    .map(([day, messages]) => ({ day, messages }))
    .sort((a, b) => b.day.localeCompare(a.day));
});
const sessionDailyMessageTotal = computed(() => sessionDailyMessageRows.value.reduce((sum, r) => sum + r.messages, 0));
const sessionDailyMessageSeries = computed(() => {
  const days = [...new Set([...sessionDayMap.value.values()].map((x) => x.day))].sort();
  const idx = new Map(days.map((d, i) => [d, i]));
  const byUser = new Map<string, number[]>();
  const totals = days.map(() => 0);
  for (const rec of sessionDayMap.value.values()) {
    const i = idx.get(rec.day);
    if (i == null) continue;
    const n = Number(rec.messages) || 0;
    totals[i] += n;
    let arr = byUser.get(rec.user);
    if (!arr) { arr = days.map(() => 0); byUser.set(rec.user, arr); }
    arr[i] += n;
  }
  const users = [...byUser.entries()]
    .map(([name, data]) => ({ name, total: data.reduce((a, b) => a + b, 0), data }))
    .sort((a, b) => b.total - a.total || a.name.localeCompare(b.name))
    .slice(0, 10)
    .map(({ name, data }) => ({ name, type: 'line' as const, smooth: true, symbolSize: 4, data }));
  return {
    days,
    series: [{ name: t('usage.messages'), type: 'line' as const, smooth: true, symbolSize: 5, data: totals }, ...users],
  };
});
const sessionChartDays = computed(() => [...new Set([...sessionDayMap.value.values()].map((x) => x.day))].sort());
const sessionChartSeries = computed(() => {
  const days = sessionChartDays.value;
  const idx = new Map(days.map((d, i) => [d, i]));
  const byUser = new Map<string, number[]>();
  for (const rec of sessionDayMap.value.values()) {
    let arr = byUser.get(rec.user);
    if (!arr) { arr = days.map(() => 0); byUser.set(rec.user, arr); }
    const i = idx.get(rec.day);
    if (i != null) arr[i] += 1;
  }
  return [...byUser.entries()]
    .map(([name, data]) => ({ name, total: data.reduce((a, b) => a + b, 0), data }))
    .sort((a, b) => b.total - a.total || a.name.localeCompare(b.name))
    .slice(0, 10)
    .map(({ name, data }) => ({ name, type: 'line' as const, smooth: true, symbolSize: 4, data }));
});

interface ClientMonthUser { userId: string; userName: string; messages: number; chars: number }
interface ClientMonthCell { messages: number; chars: number; users: ClientMonthUser[] }
interface ClientMonthRow { machineId: string; name: string; isSelf: boolean; months: Record<string, ClientMonthCell> }

function addClientMonthCell(out: Record<string, ClientMonthCell>, month: string, userId: string, userName: string, messages: number, chars: number) {
  if (!/^\d{4}-\d{2}$/.test(month)) return;
  if (!messages && !chars) return;
  if (!out[month]) out[month] = { messages: 0, chars: 0, users: [] };
  const cell = out[month];
  cell.messages += messages;
  cell.chars += chars;
  const key = userId || userName;
  let u = cell.users.find((x) => (x.userId || x.userName) === key);
  if (!u) {
    u = { userId, userName, messages: 0, chars: 0 };
    cell.users.push(u);
  }
  if (!u.userName && userName) u.userName = userName;
  u.messages += messages;
  u.chars += chars;
}
function finalizeClientMonth(out: Record<string, ClientMonthCell>) {
  for (const cell of Object.values(out)) cell.users.sort((a, b) => b.messages - a.messages || b.chars - a.chars);
  return out;
}
function peerMonthly(p: CollabUsage): Record<string, ClientMonthCell> {
  const out: Record<string, ClientMonthCell> = {};
  const months = Array.isArray(p.voidMonths) ? p.voidMonths : [];
  if (months.length) {
    for (const r of months) {
      addClientMonthCell(out, String(r?.month || ''), String(r?.userId || ''), String(r?.userName || ''), Number(r?.messages) || 0, Number(r?.chars) || 0);
    }
  } else {
    // 旧版 Client 没有 voidMonths：用每日×用户明细按天兜底汇总到月
    for (const r of p.voidSessionDays || []) {
      addClientMonthCell(out, String(r?.day || '').slice(0, 7), String(r?.userId || ''), String(r?.userName || ''), Number(r?.messages) || 0, Number(r?.chars) || 0);
    }
  }
  return finalizeClientMonth(out);
}
const clientRows = computed<ClientMonthRow[]>(() => {
  const own = ownMachineId.value;
  const group = selectedServerGroup.value;
  const members = (group?.members || []) as Array<{ machineId?: string; username?: string; employeeId?: string }>;
  const memberIds = new Set(members.map((m) => String(m?.machineId || '')).filter(Boolean));
  const selfMonths: Record<string, ClientMonthCell> = {};
  for (const r of stats.value.months) {
    addClientMonthCell(selfMonths, String(r?.month || ''), String(r?.userId || ''), String(r?.userName || ''), Number(r?.messages) || 0, Number(r?.chars) || 0);
  }
  const rows: ClientMonthRow[] = [{
    machineId: own || '__self__',
    name: t('master.this_machine'),
    isSelf: true,
    months: finalizeClientMonth(selfMonths),
  }];
  for (const [mid, peer] of Object.entries(usagePeers.value)) {
    if (!mid || mid === own) continue;
    // 只展示当前服务器/群的成员（含离线但有数据的）；未选到群时退回展示全部已上报机器
    if (memberIds.size && !memberIds.has(mid)) continue;
    const name = peerDisplayName(mid, peer);
    rows.push({ machineId: mid, name, isSelf: false, months: peerMonthly(peer || ({} as CollabUsage)) });
  }
  rows.sort((a, b) => (a.isSelf === b.isSelf ? a.name.localeCompare(b.name) : a.isSelf ? -1 : 1));
  return rows;
});

const monthList = computed(() => {
  const set = new Set<string>();
  for (const m of stats.value.months) if (m.month && m.month >= startMonthStr.value) set.add(m.month);
  for (const row of clientRows.value) {
    for (const mk of Object.keys(row.months)) if (mk >= startMonthStr.value) set.add(mk);
  }
  return [...set].sort().reverse().slice(0, 12);
});
const monthMap = computed(() => {
  const m = new Map<string, StatMonth>();
  for (const x of stats.value.months) m.set(`${x.userId}|${x.month}`, x);
  return m;
});
function monthCell(userId: string, month: string) { return monthMap.value.get(`${userId}|${month}`); }
const monthlyUsers = computed(() => {
  const ids = new Set(stats.value.months
    .filter((m) => m.month && m.month >= startMonthStr.value && (Number(m.messages) > 0 || Number(m.chars) > 0))
    .map((m) => m.userId));
  const rows: StatUser[] = stats.value.users.filter((u) => ids.has(u.userId)).map((u) => ({ ...u, userName: authDisplayName(u.userId, u.userName) }));
  const seen = new Set(rows.map((u) => `${u.userId}\u0000${u.userName}`));
  const hasUser = (au: StatAuthUser) => rows.some((u) => {
    if (au.id && (u.userId === au.id || authUserOf(u.userId, u.userName)?.id === au.id)) return true;
    if (au.employeeId && u.userName === au.employeeId) return true;
    return false;
  });
  for (const au of stats.value.authUsers || []) {
    if (!au.employeeId || hasUser(au)) continue;
    const key = `auth:${au.id || au.employeeId}\u0000${au.employeeId}`;
    if (seen.has(key)) continue;
    seen.add(key);
    rows.push({ userId: `auth:${au.id || au.employeeId}`, userName: au.employeeId, messages: 0, chars: 0, sessions: 0, firstTs: 0, lastTs: 0 });
  }
  return rows;
});

// Client × 月份：点击某格展开该 Client 该月的分用户明细
const expandedCell = ref('');
function cellKey(machineId: string, month: string) { return `${machineId}|${month}`; }
function toggleClientCell(row: ClientMonthRow, month: string) {
  if (!row.months[month]) return;
  const key = cellKey(row.machineId, month);
  expandedCell.value = expandedCell.value === key ? '' : key;
}
function expandedMonthOf(row: ClientMonthRow): string {
  if (!expandedCell.value.startsWith(`${row.machineId}|`)) return '';
  const month = expandedCell.value.slice(row.machineId.length + 1);
  return row.months[month] ? month : '';
}
function clientUserLabel(u: ClientMonthUser, row: ClientMonthRow): string {
  const mapped = authDisplayName(u.userId, u.userName);
  return mapped || (u.userId ? u.userId : (row.isSelf ? t('master.host_user') : row.name));
}

// 合并（按天）：OpenCode agent 用量（全量 daily，机器·天）+ 黑洞本应用输入（本机 days + 各成员 voidSessionDays）
const ocDailyByDay = computed(() => {
  const m = new Map<string, { messages: number; chatMessages: number }>();
  for (const days of Object.values(usageDaily.value || {})) {
    for (const [day, rec] of Object.entries(days || {})) {
      if (!day || day < startDayStr.value) continue;
      const e = m.get(day) || { messages: 0, chatMessages: 0 };
      e.messages += Number(rec?.messages) || 0;
      e.chatMessages += Number(rec?.chatMessages) || 0;
      m.set(day, e);
    }
  }
  return m;
});
const voidDailyByDay = computed(() => {
  const m = new Map<string, { messages: number; chars: number }>();
  const add = (day: string, messages: number, chars: number) => {
    if (!day || day < startDayStr.value) return;
    if (!messages && !chars) return;
    const e = m.get(day) || { messages: 0, chars: 0 };
    e.messages += messages;
    e.chars += chars;
    m.set(day, e);
  };
  const localDays = stats.value.days || [];
  if (localDays.length) {
    for (const d of localDays) add(String(d.day || ''), Number(d.messages) || 0, Number(d.chars) || 0);
  } else {
    for (const r of stats.value.voidSessionDays || []) add(String(r.day || ''), Number(r.messages) || 0, Number(r.chars) || 0);
  }
  const own = ownMachineId.value;
  for (const [mid, peer] of Object.entries(usagePeers.value)) {
    if (!mid || mid === own) continue;
    for (const r of peer.voidSessionDays || []) add(String(r.day || ''), Number(r.messages) || 0, Number(r.chars) || 0);
  }
  return m;
});
interface MergeRow { day: string; ocMessages: number; ocChat: number; voidMessages: number; voidChars: number }
const mergedRows = computed<MergeRow[]>(() => {
  const days = new Set<string>([...ocDailyByDay.value.keys(), ...voidDailyByDay.value.keys()]);
  const rows: MergeRow[] = [];
  for (const day of days) {
    const o = ocDailyByDay.value.get(day);
    const v = voidDailyByDay.value.get(day);
    rows.push({ day, ocMessages: o?.messages || 0, ocChat: o?.chatMessages || 0, voidMessages: v?.messages || 0, voidChars: v?.chars || 0 });
  }
  rows.sort((a, b) => b.day.localeCompare(a.day));
  return rows;
});
const mergeTotals = computed(() => mergedRows.value.reduce((acc, r) => ({
  ocMessages: acc.ocMessages + r.ocMessages,
  ocChat: acc.ocChat + r.ocChat,
  voidMessages: acc.voidMessages + r.voidMessages,
  voidChars: acc.voidChars + r.voidChars,
}), { ocMessages: 0, ocChat: 0, voidMessages: 0, voidChars: 0 }));
const showOcCols = computed(() => statsSource.value !== 'void');
const showVoidCols = computed(() => statsSource.value !== 'opencode');

const sessionChartEl = ref<HTMLElement | null>(null);
let sessionChart: echarts.ECharts | null = null;
function drawSessionChart() {
  if (!sessionChartEl.value) return;
  if (!sessionChart) sessionChart = echarts.init(sessionChartEl.value, isDark.value ? 'dark' : null);
  const axis = isDark.value ? '#8b96a5' : '#6b7280';
  const split = isDark.value ? '#2a323e' : '#e5e7eb';
  sessionChart.setOption({
    grid: { left: 46, right: 16, top: 28, bottom: 24 },
    tooltip: { trigger: 'axis' },
    legend: { type: 'scroll', right: 0, top: 0, textStyle: { color: axis, fontSize: 11 } },
    xAxis: { type: 'category', data: sessionChartDays.value, axisLabel: { color: axis, fontSize: 10 }, axisLine: { lineStyle: { color: split } } },
    yAxis: { type: 'value', minInterval: 1, axisLabel: { color: axis, fontSize: 10 }, splitLine: { lineStyle: { color: split } } },
    series: sessionChartSeries.value,
  }, true);
  sessionChart.resize();
}
const dailyMsgChartEl = ref<HTMLElement | null>(null);
let dailyMsgChart: echarts.ECharts | null = null;
function drawDailyMsgChart() {
  if (!dailyMsgChartEl.value) return;
  if (!dailyMsgChart) dailyMsgChart = echarts.init(dailyMsgChartEl.value, isDark.value ? 'dark' : null);
  const axis = isDark.value ? '#8b96a5' : '#6b7280';
  const split = isDark.value ? '#2a323e' : '#e5e7eb';
  const chart = sessionDailyMessageSeries.value;
  dailyMsgChart.setOption({
    grid: { left: 46, right: 16, top: 28, bottom: 24 },
    tooltip: { trigger: 'axis' },
    legend: { type: 'scroll', right: 0, top: 0, textStyle: { color: axis, fontSize: 11 } },
    xAxis: { type: 'category', data: chart.days, axisLabel: { color: axis, fontSize: 10 }, axisLine: { lineStyle: { color: split } } },
    yAxis: { type: 'value', minInterval: 1, axisLabel: { color: axis, fontSize: 10 }, splitLine: { lineStyle: { color: split } } },
    series: chart.series,
  }, true);
  dailyMsgChart.resize();
}

// 合并趋势折线图（黑洞消息等）：按来源页签展示 消息 条数趋势
const mergeChartEl = ref<HTMLElement | null>(null);
let mergeChart: echarts.ECharts | null = null;
const chartRows = computed(() => [...mergedRows.value].slice().sort((a, b) => a.day.localeCompare(b.day)));
function mergeSeries() {
  const rows = chartRows.value;
  const series: Array<{ name: string; type: 'line'; smooth: boolean; symbolSize: number; data: number[] }> = [];
  if (statsSource.value !== 'void') series.push({ name: t('usage.messages'), type: 'line', smooth: true, symbolSize: 4, data: rows.map((r) => r.ocMessages) });
  if (statsSource.value === 'opencode') series.push({ name: t('usage.chat_messages'), type: 'line', smooth: true, symbolSize: 4, data: rows.map((r) => r.ocChat) });
  if (statsSource.value !== 'opencode') series.push({ name: t('usage.void_messages'), type: 'line', smooth: true, symbolSize: 4, data: rows.map((r) => r.voidMessages) });
  return series;
}
function drawMergeChart() {
  if (!mergeChartEl.value) return;
  if (!mergeChart) mergeChart = echarts.init(mergeChartEl.value, isDark.value ? 'dark' : null);
  const axis = isDark.value ? '#8b96a5' : '#6b7280';
  const split = isDark.value ? '#2a323e' : '#e5e7eb';
  mergeChart.setOption({
    grid: { left: 46, right: 16, top: 28, bottom: 24 },
    tooltip: { trigger: 'axis' },
    legend: { type: 'scroll', right: 0, top: 0, textStyle: { color: axis, fontSize: 11 } },
    xAxis: { type: 'category', data: chartRows.value.map((r) => r.day), axisLabel: { color: axis, fontSize: 10 }, axisLine: { lineStyle: { color: split } } },
    yAxis: { type: 'value', axisLabel: { color: axis, fontSize: 10 }, splitLine: { lineStyle: { color: split } } },
    series: mergeSeries(),
  }, true);
  mergeChart.resize();
}

let peersTimer: ReturnType<typeof setInterval> | null = null;
onMounted(async () => {
  await load();
  window.addEventListener('resize', onResize);
  peersTimer = setInterval(() => { void loadPeers(); }, 30000);
});
function onResize() { mergeChart?.resize(); sessionChart?.resize(); dailyMsgChart?.resize(); }
onBeforeUnmount(() => {
  if (peersTimer) { clearInterval(peersTimer); peersTimer = null; }
  window.removeEventListener('resize', onResize);
  mergeChart?.dispose(); mergeChart = null;
  sessionChart?.dispose(); sessionChart = null;
  dailyMsgChart?.dispose(); dailyMsgChart = null;
});
watch(statsSource, async () => { await nextTick(); drawMergeChart(); });
watch(isDark, async () => { await nextTick(); drawMergeChart(); drawSessionChart(); drawDailyMsgChart(); });
watch(mergedRows, async () => { await nextTick(); drawMergeChart(); });
watch(sessionChartSeries, async () => { await nextTick(); drawSessionChart(); });
watch(sessionDailyMessageSeries, async () => { await nextTick(); drawDailyMsgChart(); });
watch(range, () => { void loadPeers(); void loadDaily(); });

async function onClientChanged() {
  try { await props.collab.refresh(); } catch { /* ignore */ }
  await load();
}
async function leaveServer(s: TokenServer) {
  if (!s || s.own || !s.groupId) return;
  try {
    await ElMessageBox.confirm(
      t('master_mode.leave_server_confirm', { name: s.name }),
      t('master_mode.leave_server'),
      { type: 'warning', confirmButtonText: t('common.ok'), cancelButtonText: t('common.cancel') },
    );
  } catch { return; }
  try {
    await props.collab.leaveGroup(s.groupId);
    if (selectedServerId.value === s.id) selectedServerId.value = '';
    await onClientChanged();
  } catch (e) {
    alert(t('master_mode.leave_server_failed', { msg: (e as Error)?.message || String(e) }));
  }
}

function buildReport(): string {
  return buildTokenReport({
    enabled: state.value.enabled,
    address: state.value.address || '',
    usageRows: usageRows.value,
    usageTotals: usageTotals.value,
    sessions: stats.value.sessions,
    months: stats.value.months,
    nameOf,
  });
}
</script>

<template>
  <div class="mv">
    <header class="mvhead">
      <h3>{{ $t('master.title') }}</h3>
      <span class="mvhint">{{ $t('master.subtitle') }}</span>
      <div class="range">
        <button class="mvbtn small" :class="{ on: range === 'all' }" @click="range = 'all'">{{ $t('master.range_all') }}</button>
        <button class="mvbtn small" :class="{ on: range === '1m' }" @click="range = '1m'">{{ $t('master.range_1m') }}</button>
        <button class="mvbtn small" :class="{ on: range === '6m' }" @click="range = '6m'">{{ $t('master.range_6m') }}</button>
        <button class="mvbtn small" :class="{ on: range === '1y' }" @click="range = '1y'">{{ $t('master.range_1y') }}</button>
      </div>
      <button class="mvbtn" :disabled="loading" @click="load">{{ loading ? $t('master.loading') : $t('master.refresh') }}</button>
      <button class="mvbtn" @click="reportOpen = true">{{ $t('report.export') }}</button>
    </header>
    <div v-if="err" class="mverr">{{ err }}</div>

    <ClientSettings @changed="onClientChanged" />

    <div v-if="servers.length" class="srv-tabs">
      <div
        v-for="s in servers"
        :key="s.id"
        class="srv-tab"
        role="button"
        tabindex="0"
        :class="{ on: s.id === selectedServerId }"
        :title="s.name + (s.host && s.port ? ` · ${s.host}:${s.port}` : '')"
        @click="selectedServerId = s.id"
        @keydown.enter="selectedServerId = s.id"
      >
        <span class="srv-tab-name">{{ s.name }}</span>
        <span v-if="s.host && s.port" class="srv-tab-addr">{{ s.host }}:{{ s.port }}</span>
        <span v-if="s.own" class="srv-tab-own">{{ $t('collab.member.me') }}</span>
        <button
          v-if="!s.own"
          class="srv-tab-x"
          type="button"
          data-action="leave-server"
          :title="$t('master_mode.leave_server')"
          @click.stop="leaveServer(s)"
        >×</button>
      </div>
    </div>

    <div v-if="selectedServerAddress" class="srv-head">
      <span class="srv-head-label">{{ $t('master_mode.server_address') }}</span>
      <code class="srv-head-addr">{{ selectedServerAddress }}</code>
      <span v-if="selectedServerLabel" class="srv-head-name">{{ selectedServerLabel }}</span>
    </div>

    <div class="stats-flat">
    <section class="cards">
      <div class="card">
        <div class="clabel">{{ $t('master.status') }}</div>
        <div class="cvalue" :class="{ ok: state.enabled }">{{ state.enabled ? $t('master.on') : $t('master.off') }}</div>
        <div class="chint">{{ state.address || '-' }}</div>
        <div v-if="state.enabled && state.expiresAt" class="chint">{{ $t('master.enabled_until', { time: fmtTime(Number(state.expiresAt)) }) }}</div>
        <div v-if="state.needRestart" class="mverr">{{ $t('master.need_restart') }}</div>
      </div>
      <div class="card"><div class="clabel">{{ $t('master.total_users') }}</div><div class="cvalue">{{ state.users || 0 }}</div></div>
      <div class="card"><div class="clabel">{{ $t('master.sessions') }}</div><div class="cvalue">{{ localTotals.sessions }}</div></div>
      <div class="card"><div class="clabel">{{ $t('master.messages') }}</div><div class="cvalue">{{ localTotals.messages }}</div></div>
      <div class="card"><div class="clabel">{{ $t('master.chars') }}</div><div class="cvalue">{{ localTotals.chars }}</div></div>
      <div class="card"><div class="clabel">{{ $t('usage.input') }}</div><div class="cvalue">{{ fmtNum(usageTotals.input) }}</div></div>
      <div class="card"><div class="clabel">{{ $t('usage.output') }}</div><div class="cvalue">{{ fmtNum(usageTotals.output) }}</div></div>
      <div class="card"><div class="clabel">{{ $t('usage.messages') }}</div><div class="cvalue">{{ fmtNum(usageTotals.messages) }}</div></div>
      <div class="card"><div class="clabel">{{ $t('usage.chat_messages') }}</div><div class="cvalue">{{ fmtNum(usageTotals.chatMessages) }}</div></div>
    </section>

    <section class="box">
      <h4>{{ $t('master.merge_stats_title') }}</h4>
      <div class="hint">{{ $t('master.merge_stats_hint') }}</div>
      <div class="metric">
        <button class="mvbtn small" :class="{ on: statsSource === 'all' }" @click="statsSource = 'all'">{{ $t('master.source_all') }}</button>
        <button class="mvbtn small" :class="{ on: statsSource === 'opencode' }" @click="statsSource = 'opencode'">{{ $t('master.source_opencode') }}</button>
        <button class="mvbtn small" :class="{ on: statsSource === 'void' }" @click="statsSource = 'void'">{{ $t('master.source_void') }}</button>
      </div>
      <div v-if="mergedRows.length" ref="mergeChartEl" class="chart" />
      <div v-if="!mergedRows.length" class="hint">{{ $t('master.no_merged_stats') }}</div>
      <div v-else class="scroll">
        <table class="tbl">
          <thead><tr>
            <th>{{ $t('master.col_day') }}</th>
            <th v-if="showOcCols">{{ $t('usage.messages') }}</th>
            <th v-if="showOcCols">{{ $t('usage.chat_messages') }}</th>
            <th v-if="showVoidCols">{{ $t('usage.void_messages') }}</th>
            <th v-if="showVoidCols">{{ $t('usage.void_chars') }}</th>
          </tr></thead>
          <tbody>
            <tr v-for="r in mergedRows" :key="r.day">
              <td>{{ r.day }}</td>
              <td v-if="showOcCols">{{ fmtNum(r.ocMessages) }}</td>
              <td v-if="showOcCols">{{ fmtNum(r.ocChat) }}</td>
              <td v-if="showVoidCols">{{ fmtNum(r.voidMessages) }}</td>
              <td v-if="showVoidCols">{{ fmtNum(r.voidChars) }}</td>
            </tr>
            <tr class="totalrow">
              <td>{{ $t('master.col_total') }}</td>
              <td v-if="showOcCols">{{ fmtNum(mergeTotals.ocMessages) }}</td>
              <td v-if="showOcCols">{{ fmtNum(mergeTotals.ocChat) }}</td>
              <td v-if="showVoidCols">{{ fmtNum(mergeTotals.voidMessages) }}</td>
              <td v-if="showVoidCols">{{ fmtNum(mergeTotals.voidChars) }}</td>
            </tr>
          </tbody>
        </table>
      </div>
    </section>

    <section class="box">
      <h4>{{ $t('master.member_usage_title') }}</h4>
      <div class="hint">{{ $t('master.member_usage_hint') }}</div>
      <MemberUsageTable :collab="collab" :peers="usagePeers" :online="usageOnline" :server-info="usageServer" :group="selectedServerGroup" :auth-users="memberAuthUsers" />
    </section>

    <WorkStatusList ref="workStatusRef" />

    <section class="box">
      <h4>{{ $t('master.monthly_title') }}</h4>
      <div class="hint">{{ $t('master.monthly_hint') }}</div>
      <div v-if="!monthList.length" class="hint">{{ $t('master.no_months') }}</div>
      <div v-else class="scroll">
        <table class="tbl">
          <thead><tr><th>{{ $t('master.col_user') }}</th><th v-for="m in monthList" :key="m">{{ m }}</th></tr></thead>
          <tbody>
            <tr v-for="u in monthlyUsers" :key="u.userId">
              <td><span v-if="authUserOnline(u)" class="auth-online-dot" :title="$t('auth.online')" />{{ nameOf(u.userId, u.userName) }}</td>
              <td v-for="m in monthList" :key="m" class="cell">
                <template v-if="monthCell(u.userId, m)">
                  <b>{{ monthCell(u.userId, m)!.messages }}</b>
                  <span class="sub">{{ monthCell(u.userId, m)!.chars }} {{ $t('master.chars') }}</span>
                </template>
                <span v-else class="sub">-</span>
              </td>
            </tr>
          </tbody>
        </table>
      </div>
      <template v-if="monthList.length">
        <h5 class="sub-title">{{ $t('master.client_monthly_title') }}</h5>
        <div class="hint">{{ $t('master.client_monthly_hint') }}</div>
        <div class="scroll">
          <table class="tbl client-tbl">
            <thead><tr>
              <th>{{ $t('master.col_client') }}</th>
              <th v-for="m in monthList" :key="m">{{ m }}</th>
            </tr></thead>
            <tbody>
              <template v-for="row in clientRows" :key="row.machineId">
                <tr>
                  <td>{{ row.name }}</td>
                  <td
                    v-for="m in monthList"
                    :key="m"
                    class="cell"
                    :class="{ clickable: !!row.months[m], on: expandedCell === cellKey(row.machineId, m) }"
                    @click="toggleClientCell(row, m)"
                  >
                    <template v-if="row.months[m]">
                      <b>{{ row.months[m].messages }}</b>
                      <span class="sub">{{ row.months[m].chars }} {{ $t('master.chars') }}</span>
                    </template>
                    <span v-else class="sub">-</span>
                  </td>
                </tr>
                <tr v-if="expandedMonthOf(row)" class="detailrow">
                  <td :colspan="monthList.length + 1">
                    <span class="detail-title">{{ row.name }} · {{ expandedMonthOf(row) }} · {{ $t('master.month_detail_title') }}</span>
                    <span v-for="u in row.months[expandedMonthOf(row)].users" :key="u.userId || u.userName" class="detail-item">
                      <b>{{ clientUserLabel(u, row) }}</b>
                      {{ u.messages }} {{ $t('master.col_messages') }} / {{ u.chars }} {{ $t('master.chars') }}
                    </span>
                  </td>
                </tr>
              </template>
            </tbody>
          </table>
        </div>
      </template>
    </section>

    <section class="box">
      <h4>{{ $t('master.sessions_chart_title') }}</h4>
      <div class="hint">{{ $t('master.sessions_chart_hint') }}</div>
      <div v-if="!sessionChartDays.length" class="hint">{{ $t('master.no_sessions') }}</div>
      <div v-else ref="sessionChartEl" class="chart" />
    </section>
    <section class="box">
      <h4>{{ $t('master.sessions_daily_messages_title') }}</h4>
      <div class="hint">{{ $t('master.sessions_daily_messages_hint') }}</div>
      <div v-if="!sessionDailyMessageRows.length" class="hint">{{ $t('master.no_sessions') }}</div>
      <div v-else ref="dailyMsgChartEl" class="chart" />
    </section>
    <section class="box">
      <h4>{{ $t('master.sessions_title') }}</h4>
      <div v-if="!filteredSessions.length" class="hint">{{ $t('master.no_sessions') }}</div>
      <div v-else class="scroll">
        <table class="tbl">
          <thead><tr>
            <th>{{ $t('usage.machine') }}</th>
            <th>{{ $t('master.col_user') }}</th>
            <th>{{ $t('master.col_session') }}</th>
            <th>{{ $t('master.col_project') }}</th>
            <th>{{ $t('master.col_session_url') }}</th>
            <th>{{ $t('master.col_messages') }}</th>
            <th>{{ $t('master.col_chars') }}</th>
            <th>{{ $t('master.col_last') }}</th>
          </tr></thead>
          <tbody>
            <tr v-for="s in filteredSessions" :key="`${s.machineId}|${s.userId}|${s.sessionId}|${s.tabName}|${s.projectId}`"
              :class="{ clickable: !!s.local && !!s.sessionId }"
              :title="s.local && s.sessionId ? $t('master.open_session_hint') : ''"
              @click="s.local && openSession(s)">
              <td :class="{ remmachine: !s.local }">{{ s.machine }}</td>
              <td><span v-if="authUserOnline(s)" class="auth-online-dot" :title="$t('auth.online')" />{{ nameOf(s.userId, s.userName) }}</td>
              <td :class="{ slink: !!s.local && !!s.sessionId }">{{ sessionLabel(s) }}</td>
              <td>{{ projectLabel(s.projectId) }}</td>
              <td class="surl">
                <a v-if="s.url" :href="s.url" target="_blank" rel="noreferrer" :title="s.url" @click.stop>{{ s.url }}</a>
                <span v-else>-</span>
              </td>
              <td>{{ s.messages }}</td>
              <td>{{ s.chars }}</td>
              <td>{{ fmtTime(s.lastTs) }}</td>
            </tr>
          </tbody>
        </table>
      </div>
    </section>
    </div>

    <ReportExportDialog
      :open="reportOpen"
      :title="$t('report.token.title')"
      :file-name="TOKEN_REPORT_NAME"
      :build="buildReport"
      @close="reportOpen = false"
    />
  </div>
</template>

<style scoped>
.mv { flex: 1; min-width: 0; display: flex; flex-direction: column; gap: 12px; height: 100%; overflow: auto; padding: 14px; box-sizing: border-box; }
.mvhead { display: flex; align-items: center; gap: 10px; }
.srv-tabs { display: flex; flex-wrap: wrap; gap: 8px; }
.srv-tab { display: inline-flex; align-items: center; gap: 6px; background: var(--bg4); border: 1px solid var(--bd); color: var(--tx2); border-radius: 6px; padding: 5px 10px; cursor: pointer; font-size: 12px; font-family: inherit; }
.srv-tab:hover { border-color: var(--ac2); color: var(--ac2); }
.srv-tab.on { background: var(--ac); border-color: var(--ac); color: var(--onac); }
.srv-tab-x { margin-left: 2px; border: none; background: transparent; color: inherit; opacity: .65; cursor: pointer; font-size: 14px; line-height: 1; padding: 0 2px; }
.srv-tab-x:hover { opacity: 1; color: var(--err); }
.srv-tab-name { font-weight: 600; }
.srv-tab-addr { font-family: ui-monospace, Consolas, monospace; font-size: 11px; opacity: .75; }
.srv-tab-own { font-size: 10px; padding: 0 5px; border-radius: 4px; background: color-mix(in srgb, currentColor 18%, transparent); }
.srv-head { display: flex; align-items: center; gap: 8px; flex-wrap: wrap; padding: 6px 10px; border: 1px solid var(--bd); border-radius: 8px; background: var(--bg2); font-size: 12px; color: var(--tx2); }
.srv-head-label { color: var(--tx4); }
.srv-head-addr { background: var(--bg4); border: 1px solid var(--bd); border-radius: 4px; padding: 2px 8px; font-family: ui-monospace, Consolas, monospace; font-size: 13px; color: var(--tx1); word-break: break-all; }
.srv-head-name { font-weight: 600; color: var(--tx1); }
.stats-flat { display: flex; flex-direction: column; gap: 12px; }
.mvhead h3 { margin: 0; font-size: 16px; color: var(--tx1); }
.mvhint { color: var(--tx4); font-size: 12px; flex: 1; }
.range { display: flex; gap: 4px; }
.mvbtn { background: var(--bg4); border: 1px solid var(--bd); color: var(--tx2); border-radius: 4px; padding: 5px 12px; cursor: pointer; font-size: 12px; }
.mvbtn:hover { border-color: var(--ac2); color: var(--ac2); }
.mvbtn.small { padding: 3px 8px; font-size: 11px; }
.mvbtn.on { background: var(--ac); border-color: var(--ac); color: var(--onac); }
.mvbtn.danger { color: var(--err); border-color: var(--err); }
.mvbtn.primary { background: var(--ac); border-color: var(--ac); color: var(--onac); font-weight: 600; }
.mvbtn.primary:hover { color: var(--onac); filter: brightness(1.08); }
.mverr { color: var(--err); font-size: 12px; }
.cards { display: grid; grid-template-columns: repeat(auto-fill, minmax(150px, 1fr)); gap: 10px; }
.card { border: 1px solid var(--bd); border-radius: 8px; padding: 10px 12px; background: var(--bg2); display: flex; flex-direction: column; gap: 4px; }
.clabel { color: var(--tx4); font-size: 12px; }
.cvalue { color: var(--tx1); font-size: 20px; font-weight: 700; }
.cvalue.ok { color: var(--ac2); }
.chint { color: var(--tx4); font-size: 11px; word-break: break-all; }
.box { border: 1px solid var(--bd); border-radius: 8px; padding: 10px 12px; background: var(--bg2); display: flex; flex-direction: column; gap: 6px; }
.box h4 { margin: 0; font-size: 13px; color: var(--tx1); }
.hint { color: var(--tx4); font-size: 12px; }
.userrow { display: flex; align-items: center; gap: 6px; padding: 4px 0; border-bottom: 1px solid var(--bd2); }
.uname { min-width: 90px; color: var(--tx1); font-weight: 600; font-size: 12px; }
.ustat { font-size: 11px; color: var(--ac2); }
.ustat.off { color: var(--tx4); }
.utoken { flex: 1; min-width: 0; background: var(--bg4); border: 1px solid var(--bd); color: var(--tx3); border-radius: 4px; padding: 3px 6px; font-size: 11px; font-family: ui-monospace, Consolas, monospace; box-sizing: border-box; }
.addrow { display: flex; gap: 6px; margin-top: 6px; }
.addrow input { flex: 1; min-width: 0; background: var(--bg4); border: 1px solid var(--bd); color: var(--tx); border-radius: 4px; padding: 5px 8px; box-sizing: border-box; }
.metric { display: flex; gap: 6px; }
.chart { height: 240px; }
.scroll { max-height: 320px; overflow: auto; }
.tbl { border-collapse: collapse; width: max-content; min-width: 100%; font-size: 12px; }
.tbl th, .tbl td { border: 1px solid var(--bd); padding: 4px 8px; text-align: left; white-space: nowrap; color: var(--tx2); }
.tbl th { position: sticky; top: 0; background: var(--bg4); color: var(--tx1); }
.cell .sub { display: block; color: var(--tx4); font-size: 10px; }
.auth-online-dot { display: inline-block; width: 7px; height: 7px; margin-right: 6px; border-radius: 50%; background: #2ecc71; vertical-align: middle; box-shadow: 0 0 0 2px rgba(46, 204, 113, .18); }
.cell.clickable { cursor: pointer; }
.cell.clickable:hover { background: var(--bg4); }
.cell.on { background: color-mix(in srgb, var(--ac) 18%, transparent); }
.detailrow td { white-space: normal; background: var(--bg3); color: var(--tx2); }
.detail-title { display: inline-block; margin-right: 10px; color: var(--tx4); font-size: 11px; }
.detail-item { display: inline-block; margin-right: 12px; color: var(--tx2); }
.sub-title { margin: 8px 0 0; font-size: 13px; color: var(--tx1); }
.sub { color: var(--tx4); }
.tbl tr.totalrow td { font-weight: 600; color: var(--tx1); border-top: 1px solid var(--bd); background: var(--bg4); }
.tbl tr.clickable { cursor: pointer; }
.tbl tr.clickable:hover td { background: var(--bg4); }
.tbl td.slink { color: var(--ac2); text-decoration: underline dotted; }
.tbl td.surl { max-width: 300px; overflow: hidden; text-overflow: ellipsis; }
.tbl td.surl a { color: var(--ac2); text-decoration: underline dotted; }
.tbl td.remmachine { color: var(--tx3); }
</style>
