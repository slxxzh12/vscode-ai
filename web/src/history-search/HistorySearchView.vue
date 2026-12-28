<script setup lang="ts">
import { computed, nextTick, onBeforeUnmount, onMounted, ref, watch } from 'vue';
import type { HistoryMessage } from '../useMessageHistory';
import { moveDateToEnd, normalizeSessionLabel, sessionDisplayLabel } from '../sessionName';
import { buildSessionTree } from '../sessionTree';
import { t } from '../i18n';
import { filterHistoryMessages, highlightText, sortMessagesByTimeDesc, tokenizeQuery, type HighlightSeg } from './historySearch';
import { splitPathForEllipsis } from '../pathEllipsis';

export type HistorySearchTab = 'sessions' | 'messages';

export interface HistorySearchSession {
  id: string;
  name?: string;
  cwd?: string;
  cwdExists?: boolean;
  kind?: string;
  createdAt?: number;
  updatedAt?: number;
}

const props = withDefaults(defineProps<{
  messages?: HistoryMessage[];
  sessions?: HistorySearchSession[];
  sessionNames?: Record<string, string>;
  liveSessionIds?: string[];
  tab?: HistorySearchTab;
}>(), {
  messages: () => [],
  sessions: () => [],
  sessionNames: () => ({}),
  liveSessionIds: () => [],
  tab: 'messages',
});

const emit = defineEmits<{
  (e: 'close'): void;
  (e: 'open-message', text: string, sessionId?: string, tabName?: string): void;
  (e: 'open-session', sessionId: string, name?: string): void;
  (e: 'edit-session', sessionId: string, name?: string): void;
  (e: 'update:tab', tab: HistorySearchTab): void;
}>();

const activeTab = computed({
  get: () => props.tab,
  set: (v: string | number) => emit('update:tab', v as HistorySearchTab),
});

const liveSet = computed(() => new Set(props.liveSessionIds || []));
function isLiveSession(sessionId?: string | null): boolean {
  return !!sessionId && liveSet.value.has(sessionId);
}

const querySessions = ref('');
const queryMessages = ref('');
const cwdFilter = ref('');
const searchRef = ref<{ focus?: () => void } | null>(null);

const sessionById = computed(() => {
  const map = new Map<string, HistorySearchSession>();
  for (const s of props.sessions || []) if (s && s.id) map.set(s.id, s);
  return map;
});

function sessionLabel(m: HistoryMessage): string {
  const sid = m.sessionId || '';
  if (!sid) return m.tabName || '';
  const custom = String(props.sessionNames[sid] || '').trim();
  if (custom) return custom;
  const fromMsg = String(m.tabName || '').trim();
  if (fromMsg) return moveDateToEnd(normalizeSessionLabel(fromMsg));
  const name = String(sessionById.value.get(sid)?.name || '').trim();
  return name || sid;
}
function sessionCwd(m: HistoryMessage): string {
  return (m.sessionId && sessionById.value.get(m.sessionId)?.cwd) || '';
}

const cwdOptions = computed(() => {
  const set = new Set<string>();
  for (const s of props.sessions || []) { const c = String(s?.cwd || '').trim(); if (c) set.add(c); }
  for (const m of props.messages || []) { const c = sessionCwd(m).trim(); if (c) set.add(c); }
  return [...set].sort((a, b) => a.localeCompare(b));
});

function pad(n: number): string { return String(n).padStart(2, '0'); }
function fmtTime(ts: number): string {
  if (!ts) return '';
  const d = new Date(ts);
  if (Number.isNaN(d.getTime())) return '';
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())} ${pad(d.getHours())}:${pad(d.getMinutes())}`;
}

interface MessageRow {
  msg: HistoryMessage;
  segs: HighlightSeg[];
  label: string;
  cwd: string;
  cwdHead: string;
  cwdTail: string;
}

const PAGE_SIZE = 100;

// —— 所有历史消息 ——
const pageMessages = ref(1);
const pageSessions = ref(1);
const orderedMessages = computed(() => sortMessagesByTimeDesc(props.messages || []));
const filteredMessages = computed(() => {
  const byCwd = cwdFilter.value
    ? orderedMessages.value.filter((m) => sessionCwd(m) === cwdFilter.value)
    : orderedMessages.value;
  return filterHistoryMessages(byCwd, queryMessages.value);
});
const messageRows = computed<MessageRow[]>(() => filteredMessages.value.map((m) => {
  const cwd = sessionCwd(m);
  const parts = splitPathForEllipsis(cwd);
  return {
    msg: m,
    segs: highlightText(m.text, queryMessages.value),
    label: sessionLabel(m),
    cwd,
    cwdHead: parts.head,
    cwdTail: parts.tail,
  };
}));
const pagedMessageRows = computed(() => {
  const start = (pageMessages.value - 1) * PAGE_SIZE;
  return messageRows.value.slice(start, start + PAGE_SIZE);
});
const summaryMessages = computed(() => {
  const total = (props.messages || []).length;
  const matched = filteredMessages.value.length;
  return (queryMessages.value.trim() || cwdFilter.value)
    ? t('msgsearch.summary_match', { total, matched })
    : t('msgsearch.summary_all', { total });
});

watch(queryMessages, () => { pageMessages.value = 1; });
watch(cwdFilter, () => { pageMessages.value = 1; pageSessions.value = 1; });
watch(cwdOptions, (opts) => { if (cwdFilter.value && !opts.includes(cwdFilter.value)) cwdFilter.value = ''; });
watch(() => props.messages, () => { pageMessages.value = 1; });
watch(() => messageRows.value.length, (n) => {
  const maxPage = Math.max(1, Math.ceil(n / PAGE_SIZE));
  if (pageMessages.value > maxPage) pageMessages.value = maxPage;
});

function openMessage(m: HistoryMessage) {
  if (m.sessionId) emit('open-message', m.text, m.sessionId, m.tabName || '');
  else emit('open-message', m.text);
}
function onRowClick(row: MessageRow) {
  openMessage(row.msg);
}

// —— 所有会话 ——
interface SessionBase {
  key: string;
  id: string;
  name: string;
  cwd: string;
  cwdHead: string;
  cwdTail: string;
  cwdExists?: boolean;
  live: boolean;
  ts: number;
}
interface SessionRow extends SessionBase {
  segs: HighlightSeg[];
}

const allSessions = computed<SessionBase[]>(() => {
  const names = props.sessionNames || {};
  const extras = sessionById.value;
  const nodes = buildSessionTree(props.messages || [], t('hist.tree.unknown'), props.sessions || []);
  const out: SessionBase[] = [];
  for (const n of nodes) {
    const custom = n.sessionId ? String(names[n.sessionId] || '').trim() : '';
    const ex = n.sessionId ? extras.get(n.sessionId) : null;
    const label = sessionDisplayLabel(custom || n.label, ex);
    const cwd = ex?.cwd || '';
    const parts = splitPathForEllipsis(cwd);
    out.push({
      key: n.key,
      id: n.sessionId || '',
      name: label,
      cwd,
      cwdHead: parts.head,
      cwdTail: parts.tail,
      cwdExists: ex?.cwdExists,
      live: isLiveSession(n.sessionId),
      ts: n.sortTs || ex?.updatedAt || 0,
    });
  }
  return out;
});
const filteredSessions = computed(() => {
  const byCwd = cwdFilter.value ? allSessions.value.filter((s) => s.cwd === cwdFilter.value) : allSessions.value;
  const tokens = tokenizeQuery(querySessions.value);
  if (!tokens.length) return byCwd;
  return byCwd.filter((s) => {
    const hay = `${s.name}\n${s.cwd}\n${s.id}`.toLowerCase();
    return tokens.every((tok) => hay.includes(tok));
  });
});
const sessionRows = computed<SessionRow[]>(() => filteredSessions.value.map((s) => ({
  ...s,
  segs: highlightText(s.name, querySessions.value),
})));
const pagedSessionRows = computed(() => {
  const start = (pageSessions.value - 1) * PAGE_SIZE;
  return sessionRows.value.slice(start, start + PAGE_SIZE);
});
const summarySessions = computed(() => {
  const total = allSessions.value.length;
  const matched = filteredSessions.value.length;
  return (querySessions.value.trim() || cwdFilter.value)
    ? t('msgsearch.summary_sessions_match', { total, matched })
    : t('msgsearch.summary_sessions_all', { total });
});

watch(querySessions, () => { pageSessions.value = 1; });
watch(() => props.sessions, () => { pageSessions.value = 1; });
watch(() => sessionRows.value.length, (n) => {
  const maxPage = Math.max(1, Math.ceil(n / PAGE_SIZE));
  if (pageSessions.value > maxPage) pageSessions.value = maxPage;
});

function openSession(row: SessionRow) {
  if (row.id) emit('open-session', row.id, row.name);
}
function editSession(row: SessionRow) {
  if (row.id) emit('edit-session', row.id, row.name);
}

function focusSearch() {
  void nextTick(() => { searchRef.value?.focus?.(); });
}
watch(activeTab, focusSearch);

function onKeydown(e: KeyboardEvent) {
  if (e.key === 'Escape') emit('close');
}

onMounted(() => {
  window.addEventListener('keydown', onKeydown);
  focusSearch();
});
onBeforeUnmount(() => {
  window.removeEventListener('keydown', onKeydown);
});
</script>

<template>
  <div class="hs-page">
    <header class="hs-head">
      <el-button class="hs-back" plain round @click="emit('close')">← {{ $t('msgsearch.back') }}</el-button>
      <div class="hs-title">{{ $t('msgsearch.title') }}</div>
    </header>
    <div class="hs-tabs">
      <el-tabs v-model="activeTab">
        <el-tab-pane :label="$t('msgsearch.tab.sessions')" name="sessions" />
        <el-tab-pane :label="$t('msgsearch.tab.messages')" name="messages" />
      </el-tabs>
    </div>
    <div class="hs-body">
      <template v-if="activeTab === 'sessions'">
        <el-input
          ref="searchRef"
          v-model="querySessions"
          class="hs-search"
          size="large"
          clearable
          :placeholder="$t('msgsearch.placeholder_sessions')"
        />
        <div class="hs-filterbar">
          <el-select v-model="cwdFilter" class="hs-cwd-filter" clearable filterable :placeholder="$t('msgsearch.cwd_all')" :aria-label="$t('msgsearch.cwd_filter')">
            <el-option v-for="c in cwdOptions" :key="c" :label="c" :value="c" />
          </el-select>
        </div>
        <div class="hs-summary">
          <span>{{ summarySessions }}</span>
          <span class="hs-hint">{{ $t('msgsearch.open_hint_sessions') }}</span>
        </div>
        <div v-if="!allSessions.length" class="hs-empty">{{ $t('msgsearch.empty_sessions') }}</div>
        <div v-else-if="!sessionRows.length" class="hs-empty">{{ $t('msgsearch.no_match_sessions') }}</div>
        <template v-else>
          <div class="hs-card">
            <el-table
              :data="pagedSessionRows"
              row-key="key"
              stripe
              border
              size="small"
              height="100%"
              class="hs-table hs-sessions-table"
              @row-click="openSession"
            >
              <el-table-column :label="$t('msgsearch.col_session_name')" min-width="260">
                <template #default="{ row }">
                  <span class="hs-session">
                    <span class="hs-dot" :class="{ on: row.live }" :title="row.live ? $t('hist.live.running') : $t('hist.live.idle')" :aria-label="row.live ? $t('hist.live.running') : $t('hist.live.idle')" />
                    <span class="hs-session-name"><span v-for="(s, si) in row.segs" :key="si" :class="{ hlm: s.hit }">{{ s.text }}</span></span>
                  </span>
                </template>
              </el-table-column>
              <el-table-column :label="$t('msgsearch.col_status')" width="112">
                <template #default="{ row }">
                  <el-tag :type="row.live ? 'success' : 'info'" size="small" effect="light" round>
                    {{ row.live ? $t('msgsearch.status_running') : $t('msgsearch.status_idle') }}
                  </el-tag>
                </template>
              </el-table-column>
              <el-table-column :label="$t('msgsearch.col_cwd')" min-width="200" show-overflow-tooltip>
                <template #default="{ row }">
                  <span v-if="row.cwd" class="hs-cwd" :class="{ 'cwd-missing': row.cwdExists === false }" :title="row.cwd">
                    <span class="hs-cwd-head">{{ row.cwdHead }}</span><span class="hs-cwd-tail">{{ row.cwdTail }}</span>
                  </span>
                </template>
              </el-table-column>
              <el-table-column :label="$t('msgsearch.col_time')" width="150">
                <template #default="{ row }"><span class="hs-time">{{ fmtTime(row.ts) }}</span></template>
              </el-table-column>
              <el-table-column :label="$t('msgsearch.col_action')" width="128" align="right">
                <template #default="{ row }">
                  <template v-if="row.id">
                    <el-button link type="primary" size="small" @click.stop="openSession(row)">{{ $t('hist.tree.open') }}</el-button>
                    <el-button link size="small" class="hs-action-edit" @click.stop="editSession(row)">{{ $t('hist.tree.edit') }}</el-button>
                  </template>
                </template>
              </el-table-column>
            </el-table>
          </div>
          <div class="hs-pager">
            <el-pagination
              v-model:current-page="pageSessions"
              :page-size="PAGE_SIZE"
              :total="sessionRows.length"
              layout="total, prev, pager, next"
              size="small"
              background
            />
          </div>
        </template>
      </template>
      <template v-else>
        <el-input
          ref="searchRef"
          v-model="queryMessages"
          class="hs-search"
          size="large"
          clearable
          :placeholder="$t('msgsearch.placeholder')"
        />
        <div class="hs-filterbar">
          <el-select v-model="cwdFilter" class="hs-cwd-filter" clearable filterable :placeholder="$t('msgsearch.cwd_all')" :aria-label="$t('msgsearch.cwd_filter')">
            <el-option v-for="c in cwdOptions" :key="c" :label="c" :value="c" />
          </el-select>
        </div>
        <div class="hs-summary">
          <span>{{ summaryMessages }}</span>
          <span class="hs-hint">{{ $t('msgsearch.open_hint') }}</span>
        </div>
        <div v-if="!(messages || []).length" class="hs-empty">{{ $t('msgsearch.empty') }}</div>
        <div v-else-if="!messageRows.length" class="hs-empty">{{ $t('msgsearch.no_match') }}</div>
        <template v-else>
          <div class="hs-card">
            <el-table
              :data="pagedMessageRows"
              row-key="msg"
              stripe
              border
              size="small"
              height="100%"
              class="hs-table"
              @row-click="onRowClick"
            >
              <el-table-column :label="$t('msgsearch.col_text')" min-width="300">
                <template #default="{ row }">
                  <span class="hs-text" :title="row.msg.text">
                    <span v-for="(s, si) in row.segs" :key="si" :class="{ hlm: s.hit }">{{ s.text }}</span>
                  </span>
                </template>
              </el-table-column>
              <el-table-column :label="$t('msgsearch.col_session')" width="190" show-overflow-tooltip>
                <template #default="{ row }">
                  <span class="hs-session">
                    <span class="hs-dot" :class="{ on: isLiveSession(row.msg.sessionId) }" :title="isLiveSession(row.msg.sessionId) ? $t('hist.live.running') : $t('hist.live.idle')" :aria-label="isLiveSession(row.msg.sessionId) ? $t('hist.live.running') : $t('hist.live.idle')" />
                    <span class="hs-session-name">{{ row.label }}</span>
                  </span>
                </template>
              </el-table-column>
              <el-table-column :label="$t('msgsearch.col_cwd')" min-width="150">
                <template #default="{ row }">
                  <span v-if="row.cwd" class="hs-cwd" :title="row.cwd"><span class="hs-cwd-head">{{ row.cwdHead }}</span><span class="hs-cwd-tail">{{ row.cwdTail }}</span></span>
                </template>
              </el-table-column>
              <el-table-column :label="$t('msgsearch.col_time')" width="140">
                <template #default="{ row }"><span class="hs-time">{{ fmtTime(row.msg.ts) }}</span></template>
              </el-table-column>
            </el-table>
          </div>
          <div class="hs-pager">
            <el-pagination
              v-model:current-page="pageMessages"
              :page-size="PAGE_SIZE"
              :total="messageRows.length"
              layout="total, prev, pager, next"
              size="small"
              background
            />
          </div>
        </template>
      </template>
    </div>
  </div>
</template>

<style scoped>
.hs-page { position: fixed; inset: 0; top: 0; right: 0; bottom: 0; left: 0; z-index: 200; display: flex; flex-direction: column; overflow: hidden; background: var(--bg1); background: radial-gradient(circle at 50% 0%, color-mix(in srgb, var(--ac) 8%, transparent), transparent 55%), var(--bg1); color: var(--tx); font-family: "Segoe UI", "Microsoft YaHei", "PingFang SC", "Hiragino Sans GB", system-ui, sans-serif; }
.hs-head { flex: none; display: flex; align-items: center; gap: 12px; padding: 12px 20px 4px; }
.hs-back { font-size: 13px; }
.hs-title { color: var(--tx1); font-size: 16px; font-weight: 600; }
.hs-tabs { flex: none; padding: 0 20px; }
.hs-tabs :deep(.el-tabs__header) { margin: 0; }
.hs-tabs :deep(.el-tabs__nav-wrap::after) { height: 1px; background: var(--bd2); }
.hs-tabs :deep(.el-tabs__item) { height: 38px; line-height: 38px; padding: 0 14px; font-size: 14px; color: var(--tx3); }
.hs-tabs :deep(.el-tabs__item:hover) { color: var(--ac2); }
.hs-tabs :deep(.el-tabs__item.is-active) { color: var(--ac2); font-weight: 600; }
.hs-tabs :deep(.el-tabs__active-bar) { height: 3px; border-radius: 2px; background-color: var(--ac2); }
.hs-tabs :deep(.el-tabs__content) { display: none; }
.hs-body { flex: 1; min-height: 0; display: flex; flex-direction: column; align-items: stretch; padding: 14px 20px 0; overflow: hidden; }
.hs-search { width: 100%; }
.hs-search :deep(.el-input__wrapper) { padding: 10px 16px; border-radius: 14px; background: var(--bg2); box-shadow: 0 0 0 1px var(--bd) inset; }
.hs-search :deep(.el-input__wrapper.is-focus) { box-shadow: 0 0 0 1px var(--ac2) inset; }
.hs-search :deep(.el-input__inner) { font-size: 17px; height: 32px; line-height: 32px; color: var(--tx1); }
.hs-filterbar { flex: none; display: flex; align-items: center; gap: 8px; padding-top: 10px; }
.hs-cwd-filter { width: min(460px, 100%); }
.hs-summary { width: 100%; display: flex; align-items: center; justify-content: space-between; gap: 12px; color: var(--tx4); font-size: 12px; padding: 8px 4px 8px; flex: none; }
.hs-hint { color: var(--tx5); }
.hs-empty { color: var(--tx5); font-size: 13px; padding: 40px 12px; text-align: center; }
.hs-card { flex: 1; min-height: 0; width: 100%; border: 1px solid var(--bd2); border-radius: 12px; overflow: hidden; background: var(--bg2); box-shadow: 0 10px 28px -20px rgba(0, 0, 0, .7); }
.hs-card :deep(.el-table) { --el-table-border-color: var(--bd2); --el-table-header-bg-color: var(--bg3); --el-table-row-hover-bg-color: color-mix(in srgb, var(--ac) 10%, transparent); background: transparent; color: var(--tx1); }
.hs-card :deep(.el-table__inner-wrapper::before) { background-color: var(--bd2); }
.hs-card :deep(.el-table th.el-table__cell) { background: var(--bg3); color: var(--tx3); font-weight: 600; height: 40px; padding: 6px 0; border-bottom: 1px solid var(--bd2); }
.hs-card :deep(.el-table td.el-table__cell) { border-bottom: 1px solid var(--bd2); padding: 10px 0; color: var(--tx1); vertical-align: top; }
.hs-card :deep(.el-table__row) { cursor: pointer; height: auto; }
.hs-card :deep(.el-table--striped .el-table__body tr.el-table__row--striped td.el-table__cell) { background: color-mix(in srgb, var(--bg4) 35%, transparent); }
.hs-text { font-size: 13px; line-height: 1.65; white-space: pre-wrap; overflow-wrap: anywhere; display: block; }
.hs-session { display: inline-flex; align-items: center; gap: 6px; max-width: 100%; color: var(--tx1); font-size: 13px; }
.hs-sessions-table .hs-session { color: var(--ac2); }
.hs-dot { flex: none; width: 8px; height: 8px; border-radius: 50%; background: var(--tx6); opacity: .5; }
.hs-dot.on { background: var(--ok); opacity: 1; box-shadow: 0 0 0 3px color-mix(in srgb, var(--ok) 25%, transparent); animation: hs-live-blink 1.2s ease-in-out infinite; }
@keyframes hs-live-blink { 0%, 100% { opacity: 1; transform: scale(1); } 50% { opacity: .35; transform: scale(.85); } }
.hs-session-name { min-width: 0; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; font-weight: 500; }
.hs-cwd { display: flex; min-width: 0; max-width: 100%; color: var(--tx3); font-size: 12px; line-height: 1.6; white-space: nowrap; font-family: ui-monospace, SFMono-Regular, Consolas, monospace; }
.hs-cwd-head { flex: 0 1 auto; min-width: 0; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.hs-cwd-tail { flex: 0 0 auto; white-space: nowrap; }
.cwd-missing { text-decoration: line-through; text-decoration-thickness: 1px; opacity: .7; }
.hs-time { color: var(--tx4); font-size: 12px; white-space: nowrap; font-variant-numeric: tabular-nums; font-family: Consolas, monospace; }
.hs-action-edit { margin-left: 6px; }
.hs-pager { flex: none; width: 100%; display: flex; justify-content: flex-end; padding: 10px 0 14px; }
.hlm { background: color-mix(in srgb, var(--ac) 40%, transparent); border-radius: 2px; }
@media (max-width: 640px) {
  .hs-body { padding: 10px 8px 0; }
  .hs-summary { flex-direction: column; align-items: flex-start; gap: 2px; }
}
</style>
