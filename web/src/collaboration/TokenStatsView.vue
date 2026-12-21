<script setup lang="ts">
import { computed, onBeforeUnmount, onMounted, nextTick, ref, watch } from 'vue';
import * as echarts from 'echarts/core';
import { LineChart } from 'echarts/charts';
import { GridComponent, TooltipComponent, LegendComponent } from 'echarts/components';
import { CanvasRenderer } from 'echarts/renderers';
import { t } from '../i18n';
import { useTheme } from '../theme';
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
interface Stats { totals: { messages: number; chars: number; sessions: number; users: number }; users: StatUser[]; sessions: StatSession[]; months: StatMonth[]; days: StatDay[]; voidSessionDays: StatVoidSessionDay[] }

const EMPTY: Stats = { totals: { messages: 0, chars: 0, sessions: 0, users: 0 }, users: [], sessions: [], months: [], days: [], voidSessionDays: [] };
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
const usageServer = ref<{ id?: string; name?: string; host?: string; port?: number } | null>(null);
const serverModeState = ref<{ enabled: boolean; name?: string; host?: string; port?: number; address?: string }>({ enabled: false });

// 已登录/加入的服务器列表：加入了多台服务器时可分别切换查看各自的 token 统计
interface TokenServer { id: string; name: string; host: string; port: number; own: boolean }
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
    if (id) out.push({ id, own: true, name: String(sm.name || id), host, port });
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
const activeTab = ref<'overview' | 'members' | 'monthly' | 'sessions' | 'work'>('overview');
const usageRows = computed<TokenRow[]>(() => Object.values(usagePeers.value).map((p) => ({
  machineId: String(p.machineId || ''),
  name: p.username || p.employeeId || p.machineId || '',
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
const usageDaily = ref<Record<string, Record<string, Record<string, number> | undefined> | undefined> | null>(null);
const statsSource = ref<'all' | 'opencode' | 'void'>('all');
const workStatusRef = ref<{ load?: () => Promise<void> } | null>(null);

async function loadPeers() {
  try {
    const sid = selectedServerId.value;
    const url = '/api/usage/peers?fresh=1' + (sid ? `&masterId=${encodeURIComponent(sid)}` : '');
    const up = await fetch(url)
      .then((x) => (x.ok ? x.json() : { peers: {} }))
      .catch(() => ({ peers: {} })) as { peers?: Record<string, CollabUsage>; online?: Record<string, boolean>; server?: { id?: string; name?: string; host?: string; port?: number } | null };
    usagePeers.value = (up && up.peers) || {};
    usageOnline.value = (up && up.online && typeof up.online === 'object') ? up.online : {};
    usageServer.value = (up && up.server && typeof up.server === 'object') ? up.server : null;
    const srv = usageServer.value;
    const key = srv?.id || sid;
    const name = String(srv?.name || '').trim();
    if (key && name && serverNames.value[key] !== name) {
      serverNames.value = { ...serverNames.value, [key]: name };
    }
  } catch {
    usagePeers.value = {};
    usageOnline.value = {};
    usageServer.value = null;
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

// OpenCode agent 每日用量（机器·天，/api/usage/daily），用于与黑洞按天合并
async function loadDaily() {
  try {
    const r = await fetch('/api/usage/daily?days=' + rangeDays.value).then((x) => (x.ok ? x.json() : { daily: {} })).catch(() => ({ daily: {} }));
    usageDaily.value = (r && r.daily) || {};
  } catch { usageDaily.value = {}; }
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
function nameOf(userId: string, fallback = '') {
  if (!userId) return fallback || t('master.host_user');
  const u = stats.value.users.find((x) => x.userId === userId);
  return u?.userName || fallback || userId;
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
    const label = peer.username || peer.employeeId || mid;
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

// 每日×会话输入明细（黑洞口径）：本机 stats + 各成员 peer 合并，跟随时间范围筛选。
interface VoidSessionRow {
  key: string; day: string; machineId: string; machine: string;
  userId: string; userName: string; sessionId: string; tabName: string; projectId: string;
  messages: number; chars: number;
}
const voidSessionRows = computed<VoidSessionRow[]>(() => {
  const own = ownMachineId.value;
  const rows: VoidSessionRow[] = [];
  const push = (r: Partial<StatVoidSessionDay>, machineId: string, machine: string) => {
    if (!r || !r.day) return;
    const day = r.day;
    const sessionId = String(r.sessionId || '');
    const tabName = String(r.tabName || '');
    const userId = String(r.userId || '');
    const messages = Number(r.messages) || 0;
    const chars = Number(r.chars) || 0;
    if (!messages && !chars) return;
    rows.push({
      key: `${machineId}|${userId}|${sessionId}|${tabName}|${day}`,
      day, machineId, machine,
      userId, userName: String(r.userName || ''),
      sessionId, tabName, projectId: String(r.projectId || ''),
      messages, chars,
    });
  };
  for (const r of stats.value.voidSessionDays || []) push(r, own, t('master.this_machine'));
  for (const [mid, peer] of Object.entries(usagePeers.value)) {
    if (!mid || mid === own) continue;
    const label = peer.username || peer.employeeId || mid;
    for (const r of peer.voidSessionDays || []) push(r, mid, label);
  }
  return rows
    .filter((r) => r.day >= startDayStr.value)
    .sort((a, b) => b.day.localeCompare(a.day) || b.messages - a.messages || a.machine.localeCompare(b.machine));
});

const monthList = computed(() => {
  const set = new Set(stats.value.months.filter((m) => m.month && m.month >= startMonthStr.value).map((m) => m.month));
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
  return stats.value.users.filter((u) => ids.has(u.userId));
});

// 合并（按天）：OpenCode agent 用量（/api/usage/daily，机器·天）+ 黑洞本应用输入（voidSessionRows）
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
  for (const r of voidSessionRows.value) {
    if (!r.day) continue;
    const e = m.get(r.day) || { messages: 0, chars: 0 };
    e.messages += r.messages;
    e.chars += r.chars;
    m.set(r.day, e);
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
function onResize() { mergeChart?.resize(); }
onBeforeUnmount(() => {
  if (peersTimer) { clearInterval(peersTimer); peersTimer = null; }
  window.removeEventListener('resize', onResize);
  mergeChart?.dispose(); mergeChart = null;
});
watch(statsSource, async () => { await nextTick(); drawMergeChart(); });
watch(isDark, async () => { await nextTick(); drawMergeChart(); });
watch(range, () => { void loadDaily(); });
watch(activeTab, async (tab) => { if (tab === 'overview') { await nextTick(); drawMergeChart(); } });

async function onClientChanged() {
  try { await props.collab.refresh(); } catch { /* ignore */ }
  await load();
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
    <div v-if="!state.enabled" class="mverr">{{ $t('master.need_master') }}</div>

    <ClientSettings @changed="onClientChanged" />

    <div v-if="servers.length" class="srv-tabs">
      <button
        v-for="s in servers"
        :key="s.id"
        class="srv-tab"
        :class="{ on: s.id === selectedServerId }"
        :title="s.name + (s.host && s.port ? ` · ${s.host}:${s.port}` : '')"
        @click="selectedServerId = s.id"
      >
        <span class="srv-tab-name">{{ s.name }}</span>
        <span v-if="s.host && s.port" class="srv-tab-addr">{{ s.host }}:{{ s.port }}</span>
        <span v-if="s.own" class="srv-tab-own">{{ $t('collab.member.me') }}</span>
      </button>
    </div>

    <div v-if="selectedServerAddress" class="srv-head">
      <span class="srv-head-label">{{ $t('master_mode.server_address') }}</span>
      <code class="srv-head-addr">{{ selectedServerAddress }}</code>
      <span v-if="selectedServerLabel" class="srv-head-name">{{ selectedServerLabel }}</span>
    </div>

    <el-tabs v-model="activeTab" class="token-tabs">
      <el-tab-pane :label="$t('master.tab_overview')" name="overview">
        <div class="tab-pane">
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
        </div>
      </el-tab-pane>

      <el-tab-pane :label="$t('master.member_usage_title')" name="members">
        <div class="tab-pane">
    <section class="box">
      <h4>{{ $t('master.member_usage_title') }}</h4>
      <div class="hint">{{ $t('master.member_usage_hint') }}</div>
      <MemberUsageTable :collab="collab" :peers="usagePeers" :online="usageOnline" :server-info="usageServer" :group="selectedServerGroup" />
    </section>
        </div>
      </el-tab-pane>

      <el-tab-pane :label="$t('master.monthly_title')" name="monthly">
        <div class="tab-pane">
    <section class="box">
      <h4>{{ $t('master.monthly_title') }}</h4>
      <div class="hint">{{ $t('master.monthly_hint') }}</div>
      <div v-if="!monthList.length" class="hint">{{ $t('master.no_months') }}</div>
      <div v-else class="scroll">
        <table class="tbl">
          <thead><tr><th>{{ $t('master.col_user') }}</th><th v-for="m in monthList" :key="m">{{ m }}</th></tr></thead>
          <tbody>
            <tr v-for="u in monthlyUsers" :key="u.userId">
              <td>{{ nameOf(u.userId, u.userName) }}</td>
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
    </section>
        </div>
      </el-tab-pane>

      <el-tab-pane :label="$t('master.sessions_title')" name="sessions">
        <div class="tab-pane">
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
              <td>{{ nameOf(s.userId, s.userName) }}</td>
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
      </el-tab-pane>

      <el-tab-pane :label="$t('work_status.title')" name="work">
        <div class="tab-pane">
          <WorkStatusList ref="workStatusRef" />
        </div>
      </el-tab-pane>
    </el-tabs>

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
.srv-tab-name { font-weight: 600; }
.srv-tab-addr { font-family: ui-monospace, Consolas, monospace; font-size: 11px; opacity: .75; }
.srv-tab-own { font-size: 10px; padding: 0 5px; border-radius: 4px; background: color-mix(in srgb, currentColor 18%, transparent); }
.srv-head { display: flex; align-items: center; gap: 8px; flex-wrap: wrap; padding: 6px 10px; border: 1px solid var(--bd); border-radius: 8px; background: var(--bg2); font-size: 12px; color: var(--tx2); }
.srv-head-label { color: var(--tx4); }
.srv-head-addr { background: var(--bg4); border: 1px solid var(--bd); border-radius: 4px; padding: 2px 8px; font-family: ui-monospace, Consolas, monospace; font-size: 13px; color: var(--tx1); word-break: break-all; }
.srv-head-name { font-weight: 600; color: var(--tx1); }
.token-tabs { flex: none; display: flex; flex-direction: column; }
.token-tabs :deep(.el-tabs__header) { margin: 0 0 10px; }
.token-tabs :deep(.el-tabs__content) { overflow: visible; }
.tab-pane { display: flex; flex-direction: column; gap: 12px; }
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
.sub { color: var(--tx4); }
.tbl tr.totalrow td { font-weight: 600; color: var(--tx1); border-top: 1px solid var(--bd); background: var(--bg4); }
.tbl tr.clickable { cursor: pointer; }
.tbl tr.clickable:hover td { background: var(--bg4); }
.tbl td.slink { color: var(--ac2); text-decoration: underline dotted; }
.tbl td.surl { max-width: 300px; overflow: hidden; text-overflow: ellipsis; }
.tbl td.surl a { color: var(--ac2); text-decoration: underline dotted; }
.tbl td.remmachine { color: var(--tx3); }
</style>
