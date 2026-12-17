<script setup lang="ts">
import { computed, ref, watch } from 'vue';
import type { HistoryMessage } from '../useMessageHistory';
import { t } from '../i18n';
import { buildSessionTree, type SessionNode, type SessionExtra } from '../sessionTree';
import TreeView from './TreeView.vue';
import { projectTreeSource } from '../tree/projectTreeSource';
import { moveDateToEnd, sessionDisplayLabel } from '../sessionName';
import PromptCollectAddon from '../prompts/PromptCollectAddon.vue';

export interface HistoryEntry { projectId: string; path: string; name: string; projName: string; ts: number; }
export type SideTab = 'files' | 'messages' | 'tree';
const props = withDefaults(defineProps<{
  items: HistoryEntry[]; tab: SideTab; messages: HistoryMessage[];
  filter?: boolean; liveSessionIds?: string[]; sessions?: SessionExtra[];
  projectId?: string | null; projectRoot?: string; activePath?: string | null;
  sessionNames?: Record<string, string>;
  allStyle?: 'flat' | 'tree';
}>(), {
  filter: true,
  liveSessionIds: () => [],
  sessions: () => [],
  projectId: null,
  projectRoot: '',
  activePath: null,
  sessionNames: () => ({}),
  allStyle: 'flat',
});
const emit = defineEmits<{
  (e: 'update:tab', tab: SideTab): void;
  (e: 'update:filter', v: boolean): void;
  (e: 'update:all-style', v: 'flat' | 'tree'): void;
  (e: 'open', it: HistoryEntry): void;
  (e: 'remove', projectId: string, path: string): void;
  (e: 'clear'): void;
  (e: 'open-message', text: string, sessionId?: string, tabName?: string): void;
  (e: 'remove-message', msg: HistoryMessage): void;
  (e: 'open-session', sessionId: string, name: string): void;
  (e: 'edit-session', sessionId: string, name: string): void;
  (e: 'open-file', projectId: string, path: string, name: string): void;
  (e: 'detail-file', projectId: string, path: string, name: string): void;
  (e: 'open-file-at', projectId: string, path: string, name: string, line?: number, query?: string, caseSensitive?: boolean): void;
}>();

// 目录页签的数据源：项目文件树（统一 TreeView）
const treeSource = computed(() => projectTreeSource({
  projectId: props.projectId || '',
  onOpenFile: (pid, p, name) => emit('open-file', pid, p, name),
  onDetailFile: (pid, p, name) => emit('detail-file', pid, p, name),
  onOpenFileAt: (pid, p, name, line, query, caseSensitive) => emit('open-file-at', pid, p, name, line, query, caseSensitive),
}));

// 页签交给 Element Plus 的 el-tabs 渲染，切页签仍由父组件持有的 tab 决定
const activeTab = computed({
  get: () => props.tab,
  set: (v: string | number) => emit('update:tab', v as SideTab),
});

// 每次最多展示 50 条，滚动到底部或点「更多」再加载下一批
const PAGE = 50;
const fileLimit = ref(PAGE);
const msgLimit = ref(PAGE);
const treeLimit = ref(PAGE);
const query = ref('');
watch(() => props.tab, () => { fileLimit.value = PAGE; msgLimit.value = PAGE; treeLimit.value = PAGE; });
watch(query, () => { fileLimit.value = PAGE; msgLimit.value = PAGE; treeLimit.value = PAGE; });

// 全部会话的展示样式：tree=会话树；其余（含 filter=true）走平铺
const treeView = computed(() => !props.filter && props.allStyle === 'tree');
watch(() => props.allStyle, () => { msgLimit.value = PAGE; treeLimit.value = PAGE; });

function match(text: string, q: string) { return text.toLowerCase().includes(q); }
function segments(text: string): { text: string; hit: boolean }[] {
  const q = query.value.trim();
  if (!text || !q) return [{ text, hit: false }];
  const hay = text.toLowerCase();
  const needle = q.toLowerCase();
  const out: { text: string; hit: boolean }[] = [];
  let from = 0;
  for (;;) {
    const i = hay.indexOf(needle, from);
    if (i < 0) break;
    if (i > from) out.push({ text: text.slice(from, i), hit: false });
    out.push({ text: text.slice(i, i + needle.length), hit: true });
    from = i + needle.length;
  }
  if (from < text.length) out.push({ text: text.slice(from), hit: false });
  return out.length ? out : [{ text, hit: false }];
}

const sortedItems = computed(() => [...props.items].sort((a, b) => b.ts - a.ts));
const filteredItems = computed(() => {
  const q = query.value.trim().toLowerCase();
  if (!q) return sortedItems.value;
  return sortedItems.value.filter((it) => match(it.name, q) || match(it.path, q) || match(it.projName, q));
});
const filteredMessages = computed(() => {
  const q = query.value.trim().toLowerCase();
  if (!q) return props.messages;
  return props.messages.filter((m) => match(m.text, q) || (!!m.tabName && match(m.tabName, q)));
});

const shownItems = computed(() => filteredItems.value.slice(0, fileLimit.value));
const shownMessages = computed(() => filteredMessages.value.slice(0, msgLimit.value));
const hasMore = computed(() => {
  if (props.tab === 'files') return fileLimit.value < filteredItems.value.length;
  if (treeView.value) return treeLimit.value < treeNodes.value.length;
  return msgLimit.value < filteredMessages.value.length;
});
const searching = computed(() => query.value.trim().length > 0);
const noMatch = computed(() => {
  if (!searching.value) return false;
  if (props.tab === 'files') return props.items.length > 0 && filteredItems.value.length === 0;
  if (treeView.value) return (props.messages.length > 0 || props.sessions.length > 0) && treeNodes.value.length === 0;
  return props.messages.length > 0 && filteredMessages.value.length === 0;
});

function onScroll(e: Event) {
  const el = e.target as HTMLElement;
  if (el.scrollTop + el.clientHeight < el.scrollHeight - 40) return;
  loadMore();
}
function loadMore() {
  if (props.tab === 'files') {
    if (fileLimit.value < filteredItems.value.length) fileLimit.value += PAGE;
  } else if (treeView.value) {
    if (treeLimit.value < treeNodes.value.length) treeLimit.value += PAGE;
  } else if (msgLimit.value < filteredMessages.value.length) {
    msgLimit.value += PAGE;
  }
}

function fmtDay(ts: number) {
  const d = new Date(ts); const p = (x: number) => String(x).padStart(2, '0');
  return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())}`;
}
// 下面显示的访问时间（精确到秒）
function fmtBelow(ts: number) {
  if (!ts) return '';
  const d = new Date(ts); const p = (x: number) => String(x).padStart(2, '0');
  return `${fmtDay(ts)} ${p(d.getHours())}:${p(d.getMinutes())}:${p(d.getSeconds())}`;
}
// 同一天同一背景色（按日期散列到 4 个淡色）
function dayClass(ts: number) {
  if (!ts) return '';
  const key = fmtDay(ts);
  let h = 0;
  for (let i = 0; i < key.length; i++) h = (h * 31 + key.charCodeAt(i)) >>> 0;
  return `d-${h % 4}`;
}

// 全部会话：按 session/页签名散列到不同背景色，一眼区分消息/会话归属
const SESSION_PALETTE = 8;
function sessionClass(key: string) {
  if (!key) return '';
  let h = 0;
  for (let i = 0; i < key.length; i++) h = (h * 31 + key.charCodeAt(i)) >>> 0;
  return `sc-${h % SESSION_PALETTE}`;
}
function msgSessionClass(m: HistoryMessage) { return sessionClass(m.sessionId || m.tabName || ''); }
function nodeSessionClass(n: SessionNode) { return sessionClass(n.sessionId || n.label || ''); }
// 平铺消息（当前会话 / 全部会话）也展示所属会话的工作目录（与「分会话」一致）
const cwdById = computed(() => {
  const map = new Map<string, { cwd: string; cwdExists?: boolean }>();
  for (const s of (props.sessions || [])) if (s && s.id && s.cwd) map.set(s.id, { cwd: s.cwd, cwdExists: s.cwdExists });
  return map;
});
function cwdOfMessage(m: HistoryMessage): string {
  return (m.sessionId && cwdById.value.get(m.sessionId)?.cwd) || '';
}
function cwdMissingOfMessage(m: HistoryMessage): boolean {
  return !!m.sessionId && cwdById.value.get(m.sessionId)?.cwdExists === false;
}
// 平铺视图点会话名：复用会话树的「打开」能力（已打开则激活页签，否则恢复会话）
function openMsgSession(m: HistoryMessage) { if (m.sessionId) emit('open-session', m.sessionId, m.tabName || m.sessionId); }
// 点消息行：带上所属会话，父组件据此在会话未打开时询问是否恢复；旧数据无 sessionId 时保持只传文本
function openMessage(m: HistoryMessage) {
  if (m.sessionId) emit('open-message', m.text, m.sessionId, m.tabName || '');
  else emit('open-message', m.text);
}

// 按天插入明显隔断：返回 [{sep:日期} | {item}]
type DayRow<T> = { sep: string } | { item: T };
function withDaySeps<T>(items: T[], getTs: (x: T) => number): DayRow<T>[] {
  const out: DayRow<T>[] = [];
  let last = '';
  for (const it of items) {
    const ts = getTs(it);
    const key = ts ? fmtDay(ts) : '';
    if (key && key !== last) { out.push({ sep: key }); last = key; }
    out.push({ item: it });
  }
  return out;
}
const msgRows = computed(() => withDaySeps(shownMessages.value, (m) => m.ts));
const fileRows = computed(() => withDaySeps(shownItems.value, (r) => r.ts));

// —— 全部会话：会话两级目录 ——
const liveSet = computed(() => new Set(props.liveSessionIds || []));
function isLiveSession(sessionId?: string | null): boolean {
  return !!sessionId && liveSet.value.has(sessionId);
}
// 默认收起：首次进入只展示会话标题，点开才展示里面的消息。
const expanded = ref<Set<string>>(new Set());
const isExpanded = (key: string) => expanded.value.has(key);
function toggleNode(key: string) {
  const next = new Set(expanded.value);
  if (next.has(key)) next.delete(key); else next.add(key);
  expanded.value = next;
}
function normPath(p: string): string {
  return String(p || '').replace(/\\/g, '/').replace(/\/+$/, '').toLowerCase();
}
// 会话的工作目录是否属于当前工作目录（相等或位于其下）。
function nodeInProject(n: SessionNode): boolean {
  const root = normPath(props.projectRoot);
  if (!root) return false;
  const cwd = normPath(n.cwd || '');
  if (!cwd) return false;
  return cwd === root || cwd.startsWith(root + '/');
}
// 当前工作目录的会话置顶，其余保持原顺序。
function orderByProject(list: SessionNode[]): SessionNode[] {
  if (!normPath(props.projectRoot)) return list;
  const cur: SessionNode[] = []; const rest: SessionNode[] = [];
  for (const n of list) (nodeInProject(n) ? cur : rest).push(n);
  return cur.length ? [...cur, ...rest] : list;
}
const treeNodes = computed<SessionNode[]>(() => {
  const q = query.value.trim().toLowerCase();
  const names = props.sessionNames || {};
  const extras = new Map((props.sessions || []).map((s) => [s.id, s]));
  // 全部会话跨所有目录，列出全部历史会话（不再受默认 30 个节点上限约束，搜索也能命中旧会话）。
  const all = buildSessionTree(props.messages, t('hist.tree.unknown'), props.sessions, Number.POSITIVE_INFINITY)
    .map((n) => {
      const custom = n.sessionId ? String(names[n.sessionId] || '').trim() : '';
      const base = custom || n.label;
      const ex = n.sessionId ? extras.get(n.sessionId) : null;
      const label = sessionDisplayLabel(base, ex);
      return { ...n, label, cwd: ex?.cwd || null, cwdExists: ex?.cwdExists };
    });
  if (!q) return orderByProject(all);
  const out: SessionNode[] = [];
  for (const n of all) {
    if (match(n.label, q)) { out.push(n); continue; }
    const msgs = n.messages.filter((m) => match(m.text, q));
    if (msgs.length) out.push({ ...n, messages: msgs });
  }
  return orderByProject(out);
});
// 分隔线位置：当前目录分组之后、第一个「其他目录」会话的 key（两组都存在时才有）。
const dividerKey = computed(() => {
  if (!normPath(props.projectRoot)) return '';
  let seenCurrent = false;
  for (const n of treeNodes.value) {
    if (nodeInProject(n)) seenCurrent = true;
    else if (seenCurrent) return n.key;
  }
  return '';
});
const treeTotal = computed(() => treeNodes.value.length);
// 全部会话树视图分页展示（点「更多」或滚到底部加载下一批），默认每批 50 个，最终可展示全部会话。
const treeShown = computed<SessionNode[]>(() => treeNodes.value.slice(0, treeLimit.value));
function nodeRows(n: SessionNode) { return withDaySeps(n.messages, (m) => m.ts); }
function openNode(n: SessionNode) { if (n.sessionId) emit('open-session', n.sessionId, n.label); }
function editNode(n: SessionNode) { if (n.sessionId) emit('edit-session', n.sessionId, n.label); }
function cwdBase(p: string): string {
  const s = String(p || '').replace(/[\\/]+$/, '');
  const i = Math.max(s.lastIndexOf('/'), s.lastIndexOf('\\'));
  return i >= 0 ? s.slice(i + 1) : s;
}
function cwdParent(p: string): string {
  const s = String(p || '').replace(/[\\/]+$/, '');
  const i = Math.max(s.lastIndexOf('/'), s.lastIndexOf('\\'));
  return i > 0 ? s.slice(0, i + 1) : '';
}
</script>

<template>
  <div class="hl">
    <header class="hh">
      <el-tabs v-model="activeTab" class="hltabs">
        <el-tab-pane :label="$t('hist.tab.messages')" name="messages" />
        <el-tab-pane :label="$t('hist.tab.tree')" name="tree" />
        <el-tab-pane :label="$t('hist.tab.files')" name="files" />
      </el-tabs>
    </header>
    <TreeView v-if="tab === 'tree'" class="hltree" :key="projectId || 'none'" :source="treeSource"
      :active-key="activePath || ''" />
    <template v-else>
    <div v-if="tab === 'messages'" class="filterbar" :title="$t('hist.filter.title')">
      <button class="filterbtn" :class="{ on: filter }" @click="emit('update:filter', true)">{{ $t('hist.filter.on') }}</button>
      <button class="filterbtn" :class="{ on: !filter }" @click="emit('update:filter', false)">{{ $t('hist.filter.off') }}</button>
      <template v-if="!filter">
        <span class="filtergap" />
        <button class="stylebtn" :class="{ on: allStyle === 'flat' }" :title="$t('hist.style.title')" @click="emit('update:all-style', 'flat')">{{ $t('hist.style.flat') }}</button>
        <button class="stylebtn" :class="{ on: allStyle === 'tree' }" :title="$t('hist.style.title')" @click="emit('update:all-style', 'tree')">{{ $t('hist.style.tree') }}</button>
      </template>
    </div>
    <div class="searchbar">
      <input v-model="query" class="searchinput" type="search" :placeholder="$t('hist.search')" spellcheck="false" />
      <button v-if="tab === 'files' && items.length" class="clear" :title="$t('hist.clear_files')" @click="emit('clear')">{{ $t('hist.clear') }}</button>
    </div>

    <div class="list" @scroll.passive="onScroll">
      <template v-if="tab === 'files'">
        <div v-if="items.length === 0" class="empty">{{ $t('hist.empty_files') }}</div>
        <div v-else-if="noMatch" class="empty">{{ $t('hist.no_match') }}</div>
        <template v-for="(row, i) in fileRows" :key="i">
          <div v-if="'sep' in row" class="daysep">{{ row.sep }}</div>
          <button v-else class="row" :class="dayClass(row.item.ts)" @click="emit('open', row.item)">
            <span class="ic">📄</span>
            <span class="tx">
              <span class="nm"><span v-for="(s, si) in segments(row.item.name)" :key="si" :class="{ hlm: s.hit }">{{ s.text }}</span></span>
              <span class="sub"><span v-for="(s, si) in segments(row.item.projName)" :key="'p' + si" :class="{ hlm: s.hit }">{{ s.text }}</span> · <span v-for="(s, si) in segments(row.item.path)" :key="'f' + si" :class="{ hlm: s.hit }">{{ s.text }}</span></span>
              <span v-if="row.item.ts" class="mdate">{{ fmtBelow(row.item.ts) }}</span>
            </span>
            <span class="x" :title="$t('hist.remove')" @click.stop="emit('remove', row.item.projectId, row.item.path)">×</span>
          </button>
        </template>
      </template>

      <template v-else>
        <template v-if="treeView">
          <div v-if="treeNodes.length === 0" class="empty">{{ $t('hist.empty_messages') }}</div>
          <div v-else-if="noMatch" class="empty">{{ $t('hist.no_match') }}</div>
          <template v-else>
            <template v-for="n in treeShown" :key="n.key">
              <div v-if="n.key === dividerKey" class="dirsep"><span>{{ $t('hist.tree.other_dirs') }}</span></div>
              <div class="tgroup">
                <button class="tnode" @click="toggleNode(n.key)">
                  <span class="tcaret">{{ n.messages.length ? (isExpanded(n.key) ? '▾' : '▸') : '' }}</span>
                  <svg class="tarch" :class="{ live: isLiveSession(n.sessionId) }" viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.2" aria-hidden="true">
                    <rect x="2.6" y="2.6" width="10.8" height="10.8" rx="1.6" />
                    <path d="M8 3.2v9.6M6.7 4.3h2.6M6.7 6.3h2.6M6.7 8.3h2.6M6.7 10.3h2.6" />
                  </svg>
                  <span class="tinfo">
                    <span class="ttitle">
                      <span class="tname" :class="nodeSessionClass(n)">
                        <span class="live-dot" :class="{ on: isLiveSession(n.sessionId) }" :title="isLiveSession(n.sessionId) ? $t('hist.live.running') : $t('hist.live.idle')" :aria-label="isLiveSession(n.sessionId) ? $t('hist.live.running') : $t('hist.live.idle')" />
                        <span class="tname-tx"><span v-for="(s, si) in segments(n.label)" :key="si" :class="{ hlm: s.hit }">{{ s.text }}</span></span>
                      </span>
                    </span>
                    <span v-if="n.cwd" class="tcwd" :class="{ 'cwd-missing': n.cwdExists === false }" :title="n.cwd">
                      <span class="tcwd-parent">{{ cwdParent(n.cwd) }}</span><span class="tcwd-last">{{ cwdBase(n.cwd) }}</span>
                    </span>
                  </span>
                  <span v-if="n.messages.length" class="tcount">{{ $t('hist.tree.count', { n: n.messages.length }) }}</span>
                  <span v-if="n.sessionId" class="topen" :title="$t('hist.tree.open_title')" @click.stop="openNode(n)">{{ $t('hist.tree.open') }}</span>
                  <span v-if="n.sessionId" class="tedit" :title="$t('hist.tree.edit_title')" @click.stop="editNode(n)">{{ $t('hist.tree.edit') }}</span>
                </button>
                <template v-if="isExpanded(n.key)">
                  <template v-for="(row, i) in nodeRows(n)" :key="i">
                    <div v-if="'sep' in row" class="daysep">{{ row.sep }}</div>
                    <button v-else class="mrow" :class="dayClass(row.item.ts)" :title="row.item.text" @click="openMessage(row.item)">
                      <span class="ic">💬</span>
                      <span class="mbody">
                        <span class="mtext"><span v-for="(s, si) in segments(row.item.text)" :key="si" :class="{ hlm: s.hit }">{{ s.text }}</span></span>
                        <span class="mmeta"><span v-if="row.item.ts" class="mdate">{{ fmtBelow(row.item.ts) }}</span></span>
                      </span>
                      <PromptCollectAddon class="mpc" :text="row.item.text" />
                      <span class="x" :title="$t('hist.remove_message')" @click.stop="emit('remove-message', row.item)">×</span>
                    </button>
                  </template>
                </template>
              </div>
            </template>
          </template>
        </template>
        <template v-else>
          <div v-if="messages.length === 0" class="empty">{{ $t('hist.empty_messages') }}</div>
          <div v-else-if="noMatch" class="empty">{{ $t('hist.no_match') }}</div>
          <template v-for="(row, i) in msgRows" :key="i">
            <div v-if="'sep' in row" class="daysep">{{ row.sep }}</div>
            <button v-else class="mrow" :class="dayClass(row.item.ts)" :title="row.item.text" @click="openMessage(row.item)">
              <span class="ic">💬</span>
              <span class="mbody">
                <span class="mtext"><span v-for="(s, si) in segments(row.item.text)" :key="si" :class="{ hlm: s.hit }">{{ s.text }}</span></span>
                <span class="mmeta">
                  <span v-if="row.item.tabName" class="mtab" :class="[msgSessionClass(row.item), { clickable: !!row.item.sessionId }]" :title="row.item.sessionId ? $t('hist.tree.open_title') : ''" @click.stop="openMsgSession(row.item)">
                    <span class="live-dot" :class="{ on: isLiveSession(row.item.sessionId) }" :title="isLiveSession(row.item.sessionId) ? $t('hist.live.running') : $t('hist.live.idle')" :aria-label="isLiveSession(row.item.sessionId) ? $t('hist.live.running') : $t('hist.live.idle')" />
                    <span class="mtab-tx"><span v-for="(s, si) in segments(moveDateToEnd(row.item.tabName))" :key="'t' + si" :class="{ hlm: s.hit }">{{ s.text }}</span></span>
                  </span>
                  <span v-else-if="row.item.sessionId" class="live-dot" :class="{ on: isLiveSession(row.item.sessionId) }" :title="isLiveSession(row.item.sessionId) ? $t('hist.live.running') : $t('hist.live.idle')" :aria-label="isLiveSession(row.item.sessionId) ? $t('hist.live.running') : $t('hist.live.idle')" />
                  <span v-if="row.item.ts" class="mdate">{{ fmtBelow(row.item.ts) }}</span>
                </span>
                <span v-if="cwdOfMessage(row.item)" class="mcwd" :class="{ 'cwd-missing': cwdMissingOfMessage(row.item) }" :title="cwdOfMessage(row.item)">
                  <span class="tcwd-parent">{{ cwdParent(cwdOfMessage(row.item)) }}</span><span class="tcwd-last">{{ cwdBase(cwdOfMessage(row.item)) }}</span>
                </span>
              </span>
              <PromptCollectAddon class="mpc" :text="row.item.text" />
              <span class="x" :title="$t('hist.remove_message')" @click.stop="emit('remove-message', row.item)">×</span>
            </button>
          </template>
        </template>
      </template>

      <button v-if="hasMore" class="more" @click="loadMore">{{ $t('hist.more') }}</button>
      <div v-else-if="(tab === 'files' ? filteredItems.length : (treeView ? treeTotal : filteredMessages.length)) > 0" class="foot">{{ $t('hist.foot') }}</div>
    </div>
    </template>
  </div>
</template>

<style scoped>
.hl { display: flex; flex-direction: column; height: 100%; min-height: 0; }
.hltree { flex: 1; min-height: 0; overflow-y: auto; }
.hh { display: flex; align-items: center; justify-content: space-between; padding: 6px 10px; border-bottom: 1px solid var(--bd2); flex: none; gap: 6px; }
.hltabs { flex: 1 1 auto; min-width: 0; }
.hltabs :deep(.el-tabs__header) { margin: 0; }
.hltabs :deep(.el-tabs__nav-wrap::after) { height: 1px; background: var(--bd2); }
.hltabs :deep(.el-tabs__item) { height: 26px; line-height: 26px; padding: 0 8px; font-size: 12px; color: var(--tx3); }
.hltabs :deep(.el-tabs__item.is-active) { color: var(--ac2); font-weight: 700; }
.hltabs :deep(.el-tabs__active-bar) { height: 2px; background-color: var(--ac2); }
.hltabs :deep(.el-tabs__content) { display: none; }
.clear { flex: none; background: none; border: 1px solid var(--bd); color: var(--tx3); border-radius: 4px; padding: 1px 8px; font-size: 11px; cursor: pointer; }
.filterbar { display: flex; gap: 6px; padding: 6px 10px 0; flex: none; }
.filterbtn, .stylebtn { background: none; border: 1px solid var(--bd); color: var(--tx5); border-radius: 4px; padding: 1px 8px; font-size: 11px; cursor: pointer; white-space: nowrap; }
.filterbtn:hover, .stylebtn:hover { border-color: var(--ac2); color: var(--ac2); }
.filterbtn.on, .stylebtn.on { color: var(--ac2); border-color: var(--ac2); }
.filtergap { flex: 1 1 auto; }
.searchbar { flex: none; display: flex; align-items: center; gap: 6px; padding: 6px 10px; border-bottom: 1px solid var(--bd2); }
.searchinput { flex: 1 1 auto; min-width: 0; box-sizing: border-box; background: var(--bg3); color: var(--tx1); border: 1px solid var(--bd); border-radius: 4px; padding: 4px 8px; font-size: 12px; font-family: inherit; }
.searchinput:focus { outline: none; border-color: var(--ac2); }
.list { flex: 1; min-height: 0; overflow-y: auto; }
.daysep { display: flex; align-items: center; gap: 8px; padding: 8px 10px 4px; color: var(--tx5); font-size: 11px; font-family: Consolas, monospace; user-select: none; }
.daysep::before, .daysep::after { content: ''; flex: 1; height: 1px; background: var(--bd); }
/* 分会话：当前工作目录分组与「其他目录」之间的分隔线 */
.dirsep { display: flex; align-items: center; gap: 8px; padding: 10px 10px 6px; color: var(--ac2); font-size: 11px; user-select: none; }
.dirsep::before, .dirsep::after { content: ''; flex: 1; height: 1px; background: var(--bd); }
.row { display: flex; align-items: flex-start; gap: 8px; width: 100%; background: none; border: none; text-align: left; padding: 6px 8px; cursor: pointer; }
.tx { flex: 1; min-width: 0; display: flex; flex-direction: column; gap: 2px; }
.nm { color: var(--tx1); font-size: 13px; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.sub { color: var(--tx6); font-size: 10px; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; font-family: Consolas, monospace; }
.mdate { color: var(--tx6); font-size: 10px; font-family: Consolas, monospace; }
.ic { flex: none; font-size: 15px; }
.x { color: var(--tx6); font-size: 14px; flex: none; padding: 0 2px; line-height: 1; opacity: 0; pointer-events: none; transition: opacity .12s; }
.row:hover .x, .mrow:hover .x { opacity: 1; pointer-events: auto; }
.x:hover { color: var(--err); }
.empty { color: var(--tx6); padding: 16px 12px; font-size: 12px; }
.mrow { display: flex; align-items: flex-start; gap: 8px; width: 100%; background: none; border: none; border-bottom: 1px solid var(--bd2); text-align: left; padding: 8px 10px; cursor: pointer; }
.mpc { flex: none; opacity: .55; pointer-events: auto; transition: opacity .12s; }
.mrow:hover .mpc { opacity: 1; }
.mbody { flex: 1; min-width: 0; display: flex; flex-direction: column; gap: 3px; }
.mtext { color: var(--tx1); font-size: 12px; line-height: 1.5; white-space: pre-wrap; word-break: break-word; }
.mmeta { display: flex; align-items: center; gap: 8px; min-width: 0; flex-wrap: nowrap; overflow: hidden; }
.mcwd { display: flex; min-width: 0; color: var(--tx5); font-size: 10px; line-height: 13px; font-family: ui-monospace, SFMono-Regular, Consolas, monospace; }
.cwd-missing { text-decoration: line-through; text-decoration-thickness: 1px; }
.mtab { display: inline-flex; align-items: center; gap: 4px; min-width: 0; max-width: 180px; overflow: hidden; white-space: nowrap; color: var(--sc, var(--ac2)); background: color-mix(in srgb, var(--sc, var(--ac2)) 20%, transparent); border-radius: 8px; padding: 0 8px; font-size: 10px; line-height: 16px; }
.mtab-tx { min-width: 0; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.mtab.clickable { cursor: pointer; }
.mtab.clickable:hover { text-decoration: underline; }
.more { display: block; width: 100%; background: none; border: none; cursor: pointer; color: var(--tx5); font-size: 11px; text-align: center; padding: 10px; }
.more:hover { color: var(--ac2); }
.foot { color: var(--tx6); font-size: 11px; text-align: center; padding: 10px; }
.row:hover, .mrow:hover { background: var(--bg3); }
.d-0 { background: transparent; }
.d-1 { background: color-mix(in srgb, var(--ac) 6%, transparent); }
.d-2 { background: color-mix(in srgb, var(--bg4) 70%, transparent); }
.d-3 { background: color-mix(in srgb, var(--ac2) 6%, transparent); }
/* 全部会话：session/页签名 → 不同色板（背景淡色 + 文本/描边同色） */
.sc-0 { --sc: #e57373; }
.sc-1 { --sc: #ffb74d; }
.sc-2 { --sc: #ba68c8; }
.sc-3 { --sc: #4fc3f7; }
.sc-4 { --sc: #81c784; }
.sc-5 { --sc: #f06292; }
.sc-6 { --sc: #9575cd; }
.sc-7 { --sc: #4db6ac; }
.tgroup { border-bottom: 1px solid var(--bd2); }
.tnode { display: flex; align-items: center; gap: 6px; width: 100%; background: none; border: none; text-align: left; padding: 6px 10px; cursor: pointer; }
.tnode:hover { background: var(--bg3); }
.tcaret { color: var(--tx5); font-size: 10px; width: 10px; flex: none; }
.tarch { width: 14px; height: 14px; flex: none; color: var(--tx6); }
.tarch.live { color: var(--ok); }
.live-dot { flex: none; width: 8px; height: 8px; border-radius: 50%; background: var(--tx6); opacity: .5; }
.live-dot.on { background: var(--ok); opacity: 1; box-shadow: 0 0 0 3px color-mix(in srgb, var(--ok) 25%, transparent); animation: live-blink 1.2s ease-in-out infinite; }
@keyframes live-blink { 0%, 100% { opacity: 1; transform: scale(1); } 50% { opacity: .35; transform: scale(.85); } }
.tinfo { flex: 1; min-width: 0; display: flex; flex-direction: column; gap: 1px; }
.ttitle { display: flex; align-items: center; gap: 5px; min-width: 0; flex-wrap: nowrap; }
.tname { flex: 1 1 auto; min-width: 0; display: flex; align-items: center; gap: 5px; color: var(--tx1); font-size: 12px; overflow: hidden; white-space: nowrap; border-radius: 4px; padding: 0 6px; background: color-mix(in srgb, var(--sc, transparent) 16%, transparent); }
.tname-tx { min-width: 0; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.tcwd { display: flex; min-width: 0; padding: 0 6px; color: var(--tx5); font-size: 10px; line-height: 13px; font-family: ui-monospace, SFMono-Regular, Consolas, monospace; }
.tcwd-parent { min-width: 0; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; direction: rtl; unicode-bidi: plaintext; }
.tcwd-last { flex: none; color: var(--tx4); }
.tcount { color: var(--tx6); font-size: 10px; flex: none; }
.topen, .tedit { flex: none; color: var(--tx5); border: 1px solid var(--bd); border-radius: 4px; padding: 0 8px; font-size: 11px; line-height: 16px; }
.topen:hover, .tedit:hover { color: var(--ac2); border-color: var(--ac2); }
.hlm { background: color-mix(in srgb, var(--ac) 40%, transparent); border-radius: 2px; }
</style>
