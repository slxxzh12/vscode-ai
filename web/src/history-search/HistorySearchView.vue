<script setup lang="ts">
import { computed, nextTick, onBeforeUnmount, onMounted, ref, watch } from 'vue';
import type { HistoryMessage } from '../useMessageHistory';
import { moveDateToEnd } from '../sessionName';
import { t } from '../i18n';
import { filterHistoryMessages, highlightText, type HighlightSeg } from './historySearch';

export interface HistorySearchSession {
  id: string;
  name?: string;
  cwd?: string;
}

const props = withDefaults(defineProps<{
  messages?: HistoryMessage[];
  sessions?: HistorySearchSession[];
  sessionNames?: Record<string, string>;
  liveSessionIds?: string[];
}>(), {
  messages: () => [],
  sessions: () => [],
  sessionNames: () => ({}),
  liveSessionIds: () => [],
});

const liveSet = computed(() => new Set(props.liveSessionIds || []));
function isLiveSession(sessionId?: string | null): boolean {
  return !!sessionId && liveSet.value.has(sessionId);
}

const emit = defineEmits<{
  (e: 'close'): void;
  (e: 'open-message', text: string, sessionId?: string, tabName?: string): void;
}>();

const query = ref('');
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
  if (fromMsg) return moveDateToEnd(fromMsg);
  const name = String(sessionById.value.get(sid)?.name || '').trim();
  return name || sid;
}
function sessionCwd(m: HistoryMessage): string {
  return (m.sessionId && sessionById.value.get(m.sessionId)?.cwd) || '';
}

function pad(n: number): string { return String(n).padStart(2, '0'); }
function fmtTime(ts: number): string {
  if (!ts) return '';
  const d = new Date(ts);
  if (Number.isNaN(d.getTime())) return '';
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())} ${pad(d.getHours())}:${pad(d.getMinutes())}`;
}
function shortCwd(p: string): string {
  const parts = String(p || '').replace(/\\/g, '/').split('/').filter(Boolean);
  if (!parts.length) return '';
  return parts.length > 2 ? `…/${parts.slice(-2).join('/')}` : parts.join('/');
}

interface MessageRow {
  msg: HistoryMessage;
  segs: HighlightSeg[];
  label: string;
  cwd: string;
}

const FALLBACK_PAGE_SIZE = 50;
const ROW_H = 40;
const HEADER_H = 42;
const page = ref(1);
const tableWrap = ref<HTMLElement | null>(null);
const fitRows = ref(0);
const pageSize = computed(() => fitRows.value || FALLBACK_PAGE_SIZE);
function measureRows() {
  const h = tableWrap.value?.clientHeight || 0;
  if (h <= 0) { fitRows.value = 0; return; }
  fitRows.value = Math.max(1, Math.floor((h - HEADER_H - 2) / ROW_H));
}
let resizeObserver: ResizeObserver | null = null;

const filtered = computed(() => filterHistoryMessages(props.messages || [], query.value));
const rows = computed<MessageRow[]>(() => filtered.value.map((m) => ({
  msg: m,
  segs: highlightText(m.text, query.value),
  label: sessionLabel(m),
  cwd: sessionCwd(m),
})));
const pagedRows = computed(() => {
  const start = (page.value - 1) * pageSize.value;
  return rows.value.slice(start, start + pageSize.value);
});
const summary = computed(() => {
  const total = (props.messages || []).length;
  const matched = filtered.value.length;
  return query.value.trim()
    ? t('msgsearch.summary_match', { total, matched })
    : t('msgsearch.summary_all', { total });
});

watch(query, () => { page.value = 1; });
watch(() => props.messages, () => { page.value = 1; });
watch(pageSize, () => {
  const maxPage = Math.max(1, Math.ceil(rows.value.length / pageSize.value));
  if (page.value > maxPage) page.value = maxPage;
});
watch(() => rows.value.length, (n) => {
  const maxPage = Math.max(1, Math.ceil(n / pageSize.value));
  if (page.value > maxPage) page.value = maxPage;
});

function openMessage(m: HistoryMessage) {
  if (m.sessionId) emit('open-message', m.text, m.sessionId, m.tabName || '');
  else emit('open-message', m.text);
}
function onRowClick(row: MessageRow) {
  openMessage(row.msg);
}
function onKeydown(e: KeyboardEvent) {
  if (e.key === 'Escape') emit('close');
}

function onResize() { measureRows(); }
onMounted(() => {
  window.addEventListener('keydown', onKeydown);
  window.addEventListener('resize', onResize);
  void nextTick(() => {
    searchRef.value?.focus?.();
    measureRows();
    if (typeof ResizeObserver !== 'undefined' && tableWrap.value) {
      resizeObserver = new ResizeObserver(() => measureRows());
      resizeObserver.observe(tableWrap.value);
    }
  });
});
onBeforeUnmount(() => {
  window.removeEventListener('keydown', onKeydown);
  window.removeEventListener('resize', onResize);
  resizeObserver?.disconnect();
  resizeObserver = null;
});
</script>

<template>
  <div class="hs-page">
    <header class="hs-head">
      <button class="hs-back" @click="emit('close')">← {{ $t('msgsearch.back') }}</button>
      <div class="hs-title">{{ $t('msgsearch.title') }}</div>
    </header>
    <div class="hs-body">
      <el-input
        ref="searchRef"
        v-model="query"
        class="hs-search"
        size="large"
        clearable
        :placeholder="$t('msgsearch.placeholder')"
      />
      <div class="hs-summary">
        <span>{{ summary }}</span>
        <span class="hs-hint">{{ $t('msgsearch.open_hint') }}</span>
      </div>
      <div v-if="!(messages || []).length" class="hs-empty">{{ $t('msgsearch.empty') }}</div>
      <div v-else-if="!rows.length" class="hs-empty">{{ $t('msgsearch.no_match') }}</div>
      <template v-else>
        <div ref="tableWrap" class="hs-table-wrap">
          <el-table
            :data="pagedRows"
            row-key="msg"
            stripe
            border
            size="small"
            height="100%"
            class="hs-table"
            @row-click="onRowClick"
          >
            <el-table-column :label="$t('msgsearch.col_text')" min-width="280">
              <template #default="{ row }">
                <span class="hs-text" :title="row.msg.text">
                  <span v-for="(s, si) in row.segs" :key="si" :class="{ hlm: s.hit }">{{ s.text }}</span>
                </span>
              </template>
            </el-table-column>
            <el-table-column :label="$t('msgsearch.col_session')" width="180" show-overflow-tooltip>
              <template #default="{ row }">
                <span class="hs-session">
                  <span class="hs-dot" :class="{ on: isLiveSession(row.msg.sessionId) }" :title="isLiveSession(row.msg.sessionId) ? $t('hist.live.running') : $t('hist.live.idle')" :aria-label="isLiveSession(row.msg.sessionId) ? $t('hist.live.running') : $t('hist.live.idle')" />
                  <span class="hs-session-name">{{ row.label }}</span>
                </span>
              </template>
            </el-table-column>
            <el-table-column :label="$t('msgsearch.col_cwd')" min-width="140" show-overflow-tooltip>
              <template #default="{ row }">
                <span v-if="row.cwd" class="hs-cwd" :title="row.cwd">{{ shortCwd(row.cwd) }}</span>
              </template>
            </el-table-column>
            <el-table-column :label="$t('msgsearch.col_time')" width="140">
              <template #default="{ row }"><span class="hs-time">{{ fmtTime(row.msg.ts) }}</span></template>
            </el-table-column>
          </el-table>
        </div>
        <div class="hs-pager">
          <el-pagination
            v-model:current-page="page"
            :page-size="pageSize"
            :total="rows.length"
            layout="total, prev, pager, next"
            size="small"
            background
          />
        </div>
      </template>
    </div>
  </div>
</template>

<style scoped>
.hs-page { position: fixed; inset: 0; z-index: 200; display: flex; flex-direction: column; overflow: hidden; background: radial-gradient(circle at 50% 0%, color-mix(in srgb, var(--ac) 8%, transparent), transparent 55%), var(--bg1); color: var(--tx); font-family: "Segoe UI", "Microsoft YaHei", "PingFang SC", "Hiragino Sans GB", system-ui, sans-serif; }
.hs-head { flex: none; display: flex; align-items: center; gap: 12px; padding: 12px 20px; }
.hs-back { background: transparent; border: 1px solid var(--bd); border-radius: 8px; color: var(--tx2); padding: 5px 12px; font-size: 13px; cursor: pointer; font-family: inherit; }
.hs-back:hover { border-color: var(--ac2); color: var(--ac2); }
.hs-title { color: var(--tx1); font-size: 16px; font-weight: 600; }
.hs-body { flex: 1; min-height: 0; display: flex; flex-direction: column; align-items: stretch; padding: 8px 16px 0; overflow: hidden; }
.hs-search { width: 100%; }
.hs-search :deep(.el-input__wrapper) { padding: 10px 16px; border-radius: 14px; background: var(--bg2); box-shadow: 0 0 0 1px var(--bd) inset; }
.hs-search :deep(.el-input__wrapper.is-focus) { box-shadow: 0 0 0 1px var(--ac2) inset; }
.hs-search :deep(.el-input__inner) { font-size: 18px; height: 32px; line-height: 32px; color: var(--tx1); }
.hs-summary { width: 100%; display: flex; align-items: center; justify-content: space-between; gap: 12px; color: var(--tx4); font-size: 12px; padding: 10px 4px 8px; flex: none; }
.hs-hint { color: var(--tx5); }
.hs-empty { color: var(--tx5); font-size: 13px; padding: 40px 12px; text-align: center; }
.hs-table-wrap { flex: 1; min-height: 0; width: 100%; overflow: hidden; }
.hs-table { width: 100%; }
.hs-table :deep(.el-table__row) { cursor: pointer; height: 40px; }
.hs-table :deep(.el-table__body td.el-table__cell) { height: 40px; padding: 4px 0; color: var(--tx1); }
.hs-table :deep(.el-table__header th.el-table__cell) { height: 38px; padding: 4px 0; color: var(--tx3); font-weight: 600; }
.hs-table :deep(.el-scrollbar__bar) { display: none; }
.hs-text { font-size: 13px; line-height: 1.5; white-space: nowrap; overflow: hidden; text-overflow: ellipsis; display: block; }
.hs-session { display: inline-flex; align-items: center; gap: 6px; max-width: 100%; color: var(--ac2); font-size: 12px; }
.hs-dot { flex: none; width: 8px; height: 8px; border-radius: 50%; background: var(--tx6); opacity: .5; }
.hs-dot.on { background: var(--ok); opacity: 1; box-shadow: 0 0 0 3px color-mix(in srgb, var(--ok) 25%, transparent); animation: hs-live-blink 1.2s ease-in-out infinite; }
@keyframes hs-live-blink { 0%, 100% { opacity: 1; transform: scale(1); } 50% { opacity: .35; transform: scale(.85); } }
.hs-session-name { min-width: 0; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.hs-cwd { color: var(--tx3); font-size: 12px; white-space: nowrap; font-family: ui-monospace, SFMono-Regular, Consolas, monospace; }
.hs-time { color: var(--tx4); font-size: 12px; white-space: nowrap; font-variant-numeric: tabular-nums; font-family: Consolas, monospace; }
.hs-pager { flex: none; width: 100%; display: flex; justify-content: flex-end; padding: 8px 0 12px; }
.hlm { background: color-mix(in srgb, var(--ac) 40%, transparent); border-radius: 2px; }
@media (max-width: 640px) {
  .hs-body { padding: 8px 8px 0; }
  .hs-summary { flex-direction: column; align-items: flex-start; gap: 2px; }
}
</style>
