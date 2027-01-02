<script setup lang="ts">
import { onMounted, onBeforeUnmount, ref, watch, computed, nextTick, defineAsyncComponent } from 'vue';
import { Terminal } from '@xterm/xterm';
import '@xterm/xterm/css/xterm.css';
import { FitAddon } from '@xterm/addon-fit';
import { WebglAddon } from '@xterm/addon-webgl';
import { C2S, S2C } from '@devflow/shared';
import { promptStepId } from '@devflow/shared/workflow-group';
import { pickRestoredWorkflowId, stepStatusMapFromJobState, workflowPathParamMatches, type WorkflowJobRunState } from './workflowJobState';
import type { useTerminal, SessionSummary } from '../useTerminal';
import type { useCenter } from '../useCenter';
import { ElMessageBox } from 'element-plus';
import { useServerQuit } from '../useServerQuit';
import { useLocalSources } from '../local/useLocalSources';
import { localRootDocSource, localFileDocSource } from '../local/localDocSource';
import type { DocSource } from '../tools/doc/docSource';
import { useTheme } from '../theme';
import { nodeFp } from '../nodeKey';
import { useMessageHistory } from '../useMessageHistory';
import { t, locale } from '../i18n';
import { useVersion } from '../useVersion';
import { useSkillsInstall } from '../useSkillsInstall';
import { clearUpgrade, loadUpgradeConfig, saveUpgradeConfig } from '../useUpgrade';
import { autoCheckUpgrade, setAutoCheckUpgrade, upgradeAsked, setUpgradeAsked } from '../upgradePrefs';
import { openUpdateCheck } from '../useUpdateCheck';
import { canRestart, restartHintKey, planConfirm, type PortRuntimeState } from './portRestart';
import { getFileAssoc, setFileAssoc } from '../fileAssoc';
import { buildChips, appendText, type Chip } from '../phaseChips';
import { usePromptCollect } from '../prompts/usePromptCollect';
import { pipelineScrollTarget } from './pipelineScroll';
import { isAdvanceArrowClickable } from './pipelineArrow';
import PromptCollectAddon from '../prompts/PromptCollectAddon.vue';
import { useEnglishComposer } from '../useEnglishComposer';
import { getComposerDraft, setComposerDraft, getLastComposerSid, setLastComposerSid } from '../composerDrafts';
import { moveDateToEnd, withDateSuffix } from '../sessionName';
import { pickFolderPath } from '../pickFolder';
import { pickRestoredAgent, restoredAgentIds, latestMessageBySession } from '../sessionRestore';
import { needsSelectedAgentSession, needsAgentStart, canReuseAgentSession, isRetiredAgent, resolveAgentSelection } from '../agentTarget';
import { copyText } from '../clipboard';
import { findPaneGutter, joinCopyRows, rowSpansForCopy, selectionRowSpans, type PaneGutter } from '../terminalPaneSelection';
import { oscColorReply, termTheme } from '../terminalTheme';
import { MAX_RESTORE_TABS, restoreTabs, setRestoreTabs } from '../restorePrefs';
import { setTabDescription } from './tabDescriptions';
import type { RecentSession } from '../recentSessions';
import { pendingStartAgent, clearPendingStartAgent, pendingStartAgentName, clearPendingStartAgentName, requestToolTab, requestProxyTab, pendingRun, clearPendingRun, pendingAgentPrompt, clearPendingAgentPrompt, pendingAgentDraft, clearPendingAgentDraft, pendingAgentWorkflow, clearPendingAgentWorkflow, pendingWorkflowRun, clearPendingWorkflowRun, requestWorkflowRun } from '../uiIntents';
import type { ToolId } from '../tools/catalog';

const FilePreview = defineAsyncComponent(() => import('./FilePreview.vue'));
const DocViewer = defineAsyncComponent(() => import('./DocViewer.vue'));
const ActiveAgentsTable = defineAsyncComponent(() => import('./ActiveAgentsTable.vue'));
const ToolDocPane = defineAsyncComponent(() => import('../tools/doc/ToolDocPane.vue'));
const PostmanTool = defineAsyncComponent(() => import('../tools/postman/PostmanTool.vue'));
const NavicatTool = defineAsyncComponent(() => import('../tools/navicat/NavicatTool.vue'));
const NginxTool = defineAsyncComponent(() => import('../tools/nginx/NginxTool.vue'));
const TextToolBody = defineAsyncComponent(() => import('../tools/text/TextToolBody.vue'));
const Base64Tool = defineAsyncComponent(() => import('../tools/base64/Base64Tool.vue'));
const AgentCleanup = defineAsyncComponent(() => import('../tools/disk-clean/AgentCleanup.vue'));
const DiskCleanTool = defineAsyncComponent(() => import('../tools/disk-clean/DiskCleanTool.vue'));
const AiRunView = defineAsyncComponent(() => import('../ai-run/AiRunView.vue'));
const WorkflowEditor = defineAsyncComponent(() => import('./WorkflowEditor.vue'));
const TabRenameDialog = defineAsyncComponent(() => import('./TabRenameDialog.vue'));
const WelcomeView = defineAsyncComponent(() => import('./WelcomeView.vue'));

const props = defineProps<{
  terminal: ReturnType<typeof useTerminal>;
  center: ReturnType<typeof useCenter>;
  projectId: string | null;
  detailToken?: number;
  detailPath?: string;
  locateToken?: number;
  locatePath?: string;
  locateLine?: number;
  locateQuery?: string;
  locateCaseSensitive?: boolean;
  visibleSessionIds?: string[] | null;   // 非 null 时只自动建这些会话的页签（刷新恢复最近 N 个）
  projectFolderName?: string;            // 当前项目文件夹名：新建 Agent 时的默认会话名
  projectRoot?: string;                  // 当前项目根目录：新建 Agent 弹框展示所在文件夹
  recentSessions?: RecentSession[];      // 欢迎页右侧「最近会话」
}>();
const emit = defineEmits<{ (e: 'open-session', session: RecentSession): void; (e: 'open-all-sessions'): void; (e: 'open-message-search'): void }>();
const { theme, isDark } = useTheme();

const hostRef = ref<HTMLDivElement | null>(null);
let term: Terminal | null = null;
let fit: FitAddon | null = null;
let webgl: WebglAddon | null = null;
let resizeObserver: ResizeObserver | null = null;
let repaintTimer: ReturnType<typeof setTimeout> | null = null;
let repaintRaf = 0;
let outputRepaintTimer: ReturnType<typeof setTimeout> | null = null;
let dataSub: { dispose(): void } | null = null;
let selSub: { dispose(): void } | null = null;
let unsubList: (() => void) | null = null;
let unsubCfg: (() => void) | null = null;
let autoTried = false;
const copiedSel = ref(false);
let copySelTimer: ReturnType<typeof setTimeout> | null = null;
let autoCopyTimer: ReturnType<typeof setTimeout> | null = null;
let lastAutoCopiedText = '';
let hostEl: HTMLDivElement | null = null;
let selPressCleanup: (() => void) | null = null;
let rightClickSelection = '';
let selOverlayEl: HTMLDivElement | null = null;
let selOverlaySubs: { dispose(): void }[] = [];
let oscSubs: { dispose(): void }[] = [];

const activeFile = computed(() => (props.center.active.value?.kind === 'file' ? props.center.active.value : null));
const activeTool = computed(() => (props.center.active.value?.kind === 'tool' ? props.center.active.value : null));
const activeRun = computed(() => (props.center.active.value?.kind === 'run' ? props.center.active.value : null));
const activeRunId = computed(() => (activeRun.value?.id.startsWith('r:') ? activeRun.value.id.slice(2) : ''));
watch(pendingRun, (v) => {
  if (!v) return;
  props.center.openRun(v.runId, v.label);
  clearPendingRun();
}, { immediate: true });
// 本地来源页签（拖入文件/文件夹）
const local = useLocalSources();
const activeLocal = computed(() => (props.center.active.value?.kind === 'local' ? props.center.active.value : null));
const localIsRoot = computed(() => activeLocal.value?.id === 'l:root');
const localRootSource = localRootDocSource();
const localLeafName = computed(() => {
  const p = local.activePath.value;
  const i = p.lastIndexOf('/');
  return i >= 0 ? p.slice(i + 1) : p;
});
const localFileEntry = computed(() => {
  const id = activeLocal.value?.id || '';
  if (!id.startsWith('l:f:')) return null;
  return local.files.value.get(id.slice(4)) || null;
});
const localFileSource = computed<DocSource | null>(() => {
  const e = localFileEntry.value;
  return e ? localFileDocSource(e.key) : null;
});

// Markdown 相对链接：项目文件开新页签；本地根目录切当前文件；单文件需先选所在文件夹
function onProjectLink(rel: string) {
  const f = activeFile.value;
  if (!f?.projectId) return;
  props.center.openFile(f.projectId, rel, rel.split('/').pop() || rel);
}
async function onLocalLink(rel: string) {
  if (!activeLocal.value) return;
  if (localIsRoot.value) { local.activePath.value = rel; return; }
  const pick = (window as unknown as { showDirectoryPicker?: (o?: { mode?: string }) => Promise<FileSystemDirectoryHandle> }).showDirectoryPicker;
  if (typeof pick !== 'function') { alert(t('local.drag_folder_for_links')); return; }
  try {
    await ElMessageBox.confirm(t('local.link_folder_reason'), t('local.link_folder_title'), {
      type: 'info',
      confirmButtonText: t('local.pick_folder'),
      cancelButtonText: t('common.cancel'),
    });
  } catch { return; }
  try {
    const handle = await pick.call(window, { mode: 'read' });
    local.mountFolder(handle);
    props.center.openLocalRoot(handle.name);
    local.activePath.value = rel;
  } catch (e: any) {
    if (e?.name === 'AbortError') return; // 用户取消
    alert(t('local.pick_folder_failed', { msg: e?.message || e }));
  }
}
// 文档型工具（notepad/yaml/markdown）在主区用 DocViewer 展示
const activeDocTool = computed(() => {
  const x = activeTool.value?.tool;
  return x === 'notepad' || x === 'yaml' || x === 'markdown' || x === 'js' ? x : null;
});
const activeToolName = computed(() => activeTool.value?.tool ?? '');
const isSessionView = computed(() => props.center.activeKind.value === 'session');
// 页签标签：工具页签按当前语言显示
function tabDisplayLabel(tab: { kind: string; tool?: string; label: string }) {
  return tab.kind === 'tool' && tab.tool ? t(`tools.${tab.tool}`) : tab.label;
}
// 仅 Agent 会话显示工作流相关板块（终端 cmd/shell 等不显示）
const agentSids = ref<Set<string>>(new Set());
let agentSidsKey = 'devflow-agent-sids-none';
function persistAgentSids() { try { localStorage.setItem(agentSidsKey, JSON.stringify([...agentSids.value])); } catch { /* ignore */ } }
function markAgent(sid: string) { const s = new Set(agentSids.value); s.add(sid); agentSids.value = s; persistAgentSids(); }
function loadAgentSids() {
  try {
    const a = JSON.parse(localStorage.getItem(agentSidsKey) || '[]');
    agentSids.value = new Set(Array.isArray(a) ? a.filter((x) => typeof x === 'string') : []);
  } catch { /* ignore */ }
}
// Agent 会话判定：kind 为 agent，或带 agentId（恢复的会话可能只留 agentId）
function isAgentSession(session: { kind?: string; agentId?: string | null } | null | undefined): boolean {
  return !!session && (session.kind === 'agent' || !!session.agentId);
}
const activeIsAgent = computed(() => {
  const sid = props.terminal.state.activeSessionId;
  if (!sid) return false;
  const session = props.terminal.state.sessions.find((s) => s.id === sid) || null;
  // 桌面端优先看本地标记；未标记的（从历史面板打开、刷新后漏标记等）按会话自身 kind/agentId 兜底
  return agentSids.value.has(sid) || isAgentSession(session);
});
const composerCollapsed = computed(() => composerMin.value);

function sessionState(id: string) {
  return props.terminal.state.sessions.find((s) => s.id === id)?.state || 'running';
}
function sessionLabel(id: string) {
  return props.terminal.state.sessions.find((s) => s.id === id)?.name || id;
}
function sessionProjectId(id: string): string | null {
  return props.terminal.state.sessions.find((s) => s.id === id)?.projectId ?? null;
}

// —— 页签重命名（双击会话页签改名；按节点公钥指纹隔离持久化）——
const tabNames = ref<Record<string, string>>({});
let tabNamesKey = 'devflow-tab-names-none';
function loadTabNames() {
  try {
    const a = JSON.parse(localStorage.getItem(tabNamesKey) || '{}');
    tabNames.value = (a && typeof a === 'object' && !Array.isArray(a)) ? a : {};
  } catch { tabNames.value = {}; }
}
function persistTabNames() { try { localStorage.setItem(tabNamesKey, JSON.stringify(tabNames.value)); } catch { /* ignore */ } }
// 页签显示名：自定义名优先，否则回退到默认（Agent 会话 / 服务端会话名）
function tabLabel(id: string) {
  const custom = (tabNames.value[id] || '').trim();
  if (custom) return moveDateToEnd(custom);
  return id === agentSid.value ? `◈ ${currentAgent.value.name}` : sessionLabel(id);
}
// —— 页签双击弹框：页签名 + 详细描述（描述仅提示展示，随会话持久化）——
const tabDescs = ref<Record<string, string>>({});
let tabDescsKey = 'devflow-tab-descs-none';
function loadTabDescs() {
  try {
    const a = JSON.parse(localStorage.getItem(tabDescsKey) || '{}');
    tabDescs.value = (a && typeof a === 'object' && !Array.isArray(a)) ? a : {};
  } catch { tabDescs.value = {}; }
}
function persistTabDescs() { try { localStorage.setItem(tabDescsKey, JSON.stringify(tabDescs.value)); } catch { /* ignore */ } }

const dialogSid = ref<string | null>(null);
const dialogName = ref('');
const dialogDesc = ref('');
const dialogPlaceholder = ref('');
function openDialogForSid(sid: string) {
  dialogSid.value = sid;
  dialogName.value = (tabNames.value[sid] || '').trim();
  dialogDesc.value = tabDescs.value[sid] || '';
  dialogPlaceholder.value = tabLabel(sid);   // 无自定义名时即默认显示名
}
function openTabDialog(tabId: string) {
  if (!tabId.startsWith('s:')) return;   // 仅会话页签
  openDialogForSid(tabId.slice(2));
}
// 左侧「全部会话」的编辑按钮：对已关闭的会话也允许打开同一个改名弹框
function editSession(sid: string) {
  if (!sid) return;
  openDialogForSid(sid);
}
defineExpose({ editSession });
function onTabDialogCancel() { dialogSid.value = null; }
function onTabDialogConfirm(payload: { name: string; description: string }) {
  const sid = dialogSid.value;
  if (!sid) return;
  dialogSid.value = null;
  const name = payload.name.trim();
  const next = { ...tabNames.value };
  if (name) next[sid] = name; else delete next[sid];
  tabNames.value = next;
  persistTabNames();
  // 页签改名：仅当该会话已打开页签时更新，避免给已关闭会话凭空建页签
  if (props.center.tabs.value.some((t) => t.id === `s:${sid}`)) {
    props.center.ensureSession(sid, tabLabel(sid), sessionState(sid), sessionProjectId(sid));
  }
  msgHistory.renameTab(sid, tabLabel(sid));   // 同步更新历史消息里记录的页签名
  tabDescs.value = setTabDescription(tabDescs.value, sid, payload.description);
  persistTabDescs();
}

// composer 上当前会话的详细描述（双击可就地编辑，保存后随会话持久化）
const activeTabDesc = computed(() => {
  const sid = props.terminal.state.activeSessionId;
  return sid ? (tabDescs.value[sid] || '') : '';
});

const editingDesc = ref(false);
const descDraft = ref('');
const descInputEl = ref<HTMLInputElement | null>(null);
let descEditSid: string | null = null;   // 编辑期间锁定会话，避免切换会话后写错对象
function startEditDesc() {
  const sid = props.terminal.state.activeSessionId;
  if (!sid) return;
  descEditSid = sid;
  descDraft.value = tabDescs.value[sid] || '';
  editingDesc.value = true;
  void nextTick(() => { descInputEl.value?.focus(); descInputEl.value?.select(); });
}
function commitDesc() {
  if (!editingDesc.value) return;
  const sid = descEditSid;
  editingDesc.value = false;
  descEditSid = null;
  if (!sid) return;
  tabDescs.value = setTabDescription(tabDescs.value, sid, descDraft.value);
  persistTabDescs();
}
function cancelDesc() {
  editingDesc.value = false;
  descEditSid = null;
}

// 读当前活动会话 xterm 的可见屏（含滚动解析后的纯文本），用于判断 Agent TUI 现在处于什么状态。
function viewportLines(): string[] {
  const b = term?.buffer.active;
  const rows = term?.rows || 0;
  if (!b || !rows) return [];
  const out: string[] = [];
  for (let i = 0; i < rows; i += 1) {
    const line = b.getLine(b.viewportY + i);
    out.push(line ? line.translateToString(true) : '');
  }
  return out;
}
// —— 固定 Agent 首标签：交互式 Agent（列表可配置）+ 工作流（跑 opencode 自定义命令）——
interface AgentDef { id: string; name: string; cmd: string; resume?: string; launchArgs?: string; autoFlag?: string; }
// Agent 设置列表按名称字母序（同 id 兜底），加载/新增后排序一次，编辑时不跳动
function sortAgents(list: AgentDef[]): AgentDef[] {
  return list.slice().sort((a, b) => {
    const byName = (a.name || a.id).localeCompare(b.name || b.id, undefined, { sensitivity: 'base', numeric: true });
    return byName || a.id.localeCompare(b.id);
  });
}
// 仅作接口不可达时的最小兜底；正式列表来自 config/devflow.xml（GET /api/agents）
const DEFAULT_AGENTS: AgentDef[] = [{ id: 'opencode', name: 'OpenCode', cmd: 'opencode' }];
const agentSid = ref<string | null>(null);
const agentProjectId = ref<string | null>(null);   // 固定 Agent 会话创建时所用的项目（用于切换项目后重建）
const defaultAgents = ref<AgentDef[]>(DEFAULT_AGENTS.map((a) => ({ ...a })));
const defaultAgentId = ref('opencode');
const agents = ref<AgentDef[]>(DEFAULT_AGENTS.map((a) => ({ ...a })));
const agentId = ref('opencode');
async function loadAgents(preserveSelection = false) {
  try {
    const r = await fetch('/api/agents').then((x) => x.json());
    const list = Array.isArray(r?.agents)
      ? r.agents.filter((a: any) => a && typeof a.id === 'string' && typeof a.cmd === 'string' && !isRetiredAgent(a.id))
      : [];
    if (!list.length) return;
    defaultAgents.value = sortAgents(list.map((a: any) => ({
      id: a.id, name: a.name || a.id, cmd: a.cmd,
      ...(typeof a.resume === 'string' && a.resume ? { resume: a.resume } : {}),
      ...(typeof a.launchArgs === 'string' && a.launchArgs ? { launchArgs: a.launchArgs } : {}),
      ...(typeof a.autoFlag === 'string' && a.autoFlag ? { autoFlag: a.autoFlag } : {}),
    })));
    defaultAgentId.value = (typeof r.default === 'string' && defaultAgents.value.some((a) => a.id === r.default))
      ? r.default : defaultAgents.value[0].id;
    agents.value = defaultAgents.value.map((a) => ({ ...a }));
    agentId.value = resolveAgentSelection(agentId.value, agents.value.map((a) => a.id), defaultAgentId.value, preserveSelection);
    syncSelectedAgentFromActive();
  } catch { /* 加载失败时保持默认 */ }
}
// 当前已接管/恢复的会话才是选中 Agent 的事实来源：避免 loadAgents/loadCfg 的默认值把它覆盖回默认 Agent，
// 导致刷新/首次启动后第一次输入误判为“换了 Agent”而重新启动 CLI。
function syncSelectedAgentFromActive() {
  const sid = props.terminal.state.activeSessionId;
  const s = sid ? props.terminal.state.sessions.find((x) => x.id === sid) : null;
  if (!s || !(s.kind === 'agent' || s.agentId)) return;
  const aid = String(s.agentId || '');
  if (aid && agents.value.some((a) => a.id === aid)) agentId.value = aid;
}
const currentAgent = computed(() => agents.value.find((a) => a.id === agentId.value) || agents.value[0] || { id: '', name: '-', cmd: 'opencode' });
function agentDefForSession(session: { agentId?: string | null } | null | undefined): AgentDef | null {
  const aid = String(session?.agentId || '');
  if (!aid) return null;
  return agents.value.find((a) => a.id === aid) || null;
}
const agentCmd = computed(() => currentAgent.value.cmd || 'opencode');
const wfKind = ref<string>('dev');
const promptCollect = usePromptCollect();
const agentStarted = ref(false);
const agentCliReady = ref(false);   // agent CLI 是否已在固定会话里启动
let agentLaunching = false;         // 启动命令注入中，避免重复注入
let agentGen = 0;                   // 启动代际：切换项目重建会话后，作废旧会话遗留的延时注入
const agentAtStart = ref('opencode');   // 启动固定会话时所用的 agent id
// 关于页只给发布目录，不指向具体版本的压缩包
const RELEASES_URL = 'https://gitee.com/slxxzh12/vscode-ai/releases';
const MOBILE_RELEASES_URL = 'https://gitee.com/slxxzh12/vscode-ai-mobile/releases';
const settingsOpen = ref(false);
const editorOpen = ref(false);
const settingsTab = ref<'general' | 'active' | 'cleanup' | 'about'>('general');
// 活动 Agent：只列出当前仍 running 的 agent 会话，供设置页查看并一键清理
const activeAgents = computed(() => props.terminal.state.sessions.filter((s) => s.kind === 'agent' && s.state === 'running'));
const clearingAgents = ref(false);
const memoryBySession = ref<Record<string, { bytes?: number; processes?: number }>>({});
let memoryTimer: ReturnType<typeof setInterval> | null = null;
async function loadAgentMemory() {
  try {
    const res = await fetch('/api/sessions/memory');
    if (!res.ok) return;
    const r = await res.json();
    memoryBySession.value = r?.memory || {};
  } catch { /* ignore */ }
}
function stopMemoryPolling() {
  if (memoryTimer) { clearInterval(memoryTimer); memoryTimer = null; }
}
function startMemoryPolling() {
  stopMemoryPolling();
  void loadAgentMemory();
  memoryTimer = setInterval(() => { void loadAgentMemory(); }, 5000);
}
// 超过这个数量时弹出提示；同一浏览器 4 小时内最多弹一次，避免频繁打扰
const OVERLOAD_LIMIT = 10;
const OVERLOAD_COOLDOWN_MS = 4 * 60 * 60 * 1000;
const OVERLOAD_LAST_KEY = 'devflow-active-overload-last';
const overloadOpen = ref(false);
function overloadLastShown() {
  try { return Number(localStorage.getItem(OVERLOAD_LAST_KEY)) || 0; } catch { return 0; }
}
watch(() => activeAgents.value.length, (n) => {
  if (n > OVERLOAD_LIMIT) {
    if (Date.now() - overloadLastShown() >= OVERLOAD_COOLDOWN_MS) {
      try { localStorage.setItem(OVERLOAD_LAST_KEY, String(Date.now())); } catch { /* ignore */ }
      overloadOpen.value = true;
    }
  } else {
    overloadOpen.value = false;   // 数量降下来只关弹窗，不重置 4 小时冷却
  }
});
watch([settingsOpen, settingsTab, overloadOpen], ([open, tab, overload]) => {
  if ((open && tab === 'active') || overload) startMemoryPolling();
  else stopMemoryPolling();
});
watch([settingsOpen, settingsTab], ([open, tab]) => {
  if (open && tab === 'about') void fetchUpgradeDir();
});
function closeOverload() {
  overloadOpen.value = false;
}
function endActiveAgent(s: SessionSummary) { props.terminal.killSession(s.id); }
// 活动 Agent 列表点击：关掉弹层，切到该会话页签并同步终端输出
function openActiveAgent(s: SessionSummary) {
  if (!s || !s.id) return;
  settingsOpen.value = false;
  overloadOpen.value = false;
  props.center.ensureSession(s.id, tabLabel(s.id), s.state || 'running', s.projectId ?? null);
  props.center.activateSession(s.id, s.projectId ?? null);
  props.terminal.switchTo(s.id);
}
async function clearActiveAgents() {
  if (!activeAgents.value.length) return;
  try {
    await ElMessageBox.confirm(
      t('term.active_clear_confirm', { count: activeAgents.value.length }),
      t('term.active_clear_title'),
      { type: 'warning', confirmButtonText: t('term.active_clear_all'), cancelButtonText: t('common.cancel') },
    );
  } catch { return; }
  clearingAgents.value = true;
  const ids = activeAgents.value.map((s) => s.id);
  for (const id of ids) props.terminal.killSession(id);
  clearingAgents.value = false;
}
// 退出：与右上角关机共用同一流程（先确认，后端先结束所有 Agent/opencode 再退出服务）
const { quitting, quitAll } = useServerQuit();
const firstRunHint = ref(false);
const startupHint = ref(false);
const agentSecRef = ref<HTMLElement | null>(null);
const upgradeSecRef = ref<HTMLElement | null>(null);
// 刷新后恢复的页签数（设置面板即时生效，存 localStorage）
const restoreTabsCount = ref(restoreTabs.value);
function saveRestoreTabsCount() { restoreTabsCount.value = setRestoreTabs(restoreTabsCount.value); }
// 默认 skills：设置面板一键安装（只补缺失，不覆盖已存在）
const { status: skillsStatus, installing: skillsInstalling, loadSkillsStatus, installMissingSkills } = useSkillsInstall();
const skillsMsg = ref('');
const skillsDetected = computed(() => skillsStatus.value?.targets || []);
const skillsMissingTargets = computed(() => skillsDetected.value.filter((t) => t.missing.length > 0));
async function installSkillsFromSettings() {
  skillsMsg.value = '';
  const r = await installMissingSkills();
  if (!r) { skillsMsg.value = t('skills.install_failed', { msg: t('skills.install_request_failed') }); return; }
  skillsMsg.value = r.installed ? t('skills.install_done', { count: r.installed }) : t('skills.install_none');
}
const { version: appVersion, appDir } = useVersion();
let revealAppDirAt = 0;
async function revealAppDir() {
  if (!appDir.value) return;
  const now = Date.now();
  if (now - revealAppDirAt < 600) return;
  revealAppDirAt = now;
  try { await fetch('/api/app-dir/reveal', { method: 'POST' }); } catch { /* ignore */ }
}
const upgradeLocalDir = ref('');
const upgradeDirSaving = ref(false);
const upgradeDirErr = ref('');
async function fetchUpgradeDir() {
  upgradeLocalDir.value = await loadUpgradeConfig();
}
async function saveUpgradeLocalDir() {
  if (upgradeDirSaving.value) return;
  upgradeDirSaving.value = true;
  upgradeDirErr.value = '';
  const r = await saveUpgradeConfig(upgradeLocalDir.value);
  upgradeDirSaving.value = false;
  if (!r.ok) {
    upgradeDirErr.value = r.error === 'invalid-dir' ? t('upgrade.err_bad_dir') : String(r.message || r.error || t('upgrade.failed'));
    return;
  }
  upgradeLocalDir.value = r.dir || '';
  await openUpdateCheck();
}
async function browseUpgradeLocalDir() {
  try {
    const picked = await pickFolderPath('/api/projects/pick');
    if (!picked) return;
    upgradeLocalDir.value = picked;
    await saveUpgradeLocalDir();
  } catch (e: any) {
    upgradeDirErr.value = String(e?.message || e);
  }
}
const serverPort = ref<number | null>(null);
const loadedPort = ref<number | null>(null);
const portMsg = ref('');
const portState = ref<PortRuntimeState>({});
const restartMsg = ref('');
const restarting = ref(false);
const startupAvailable = ref(false);
const hideServerBg = ref(true);
const startupMsg = ref('');
async function applySystemIntegration() {
  try {
    await fetch('/api/void/install', { method: 'POST' });
  } catch { /* 注册 PATH 失败不阻断确定 */ }
  try {
    const st = await getFileAssoc();
    if (!st?.available) return;
    const selected = (st.extensions || []).filter((x) => x.enabled).map((x) => x.ext);
    await setFileAssoc(true, selected);
  } catch { /* 关联失败不阻断确定 */ }
}
async function loadStartupPrefs() {
  try {
    const res = await fetch('/api/startup/prefs');
    if (!res.ok) return;
    const r = await res.json();
    startupAvailable.value = !!r?.available;
    hideServerBg.value = r?.hide !== false;
  } catch { /* ignore */ }
}
function onToggleAutoUpgrade(v: boolean) {
  setAutoCheckUpgrade(v);
  if (v) void openUpdateCheck({ onlyIfUpdate: true });
  else clearUpgrade();
}
// 设置面板关闭即视为用户已确认当前勾选状态；确认前不发起任何检测请求。
function confirmUpgradeChoice() {
  setUpgradeAsked(true);
  if (autoCheckUpgrade.value) void openUpdateCheck({ onlyIfUpdate: true });
  else clearUpgrade();
}
async function setHideServerBg(v: boolean) {
  hideServerBg.value = v;
  startupMsg.value = '';
  try {
    const res = await fetch('/api/startup/prefs', {
      method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ hide: v }),
    });
    if (!res.ok) throw new Error(`HTTP ${res.status}`);
    const r = await res.json();
    hideServerBg.value = r?.hide !== false;
  } catch (e: any) {
    startupMsg.value = t('term.startup_save_failed', { msg: String(e?.message || e) });
  }
}
async function loadSettings() {
  try {
    const r = await fetch('/api/settings').then((x) => x.json());
    serverPort.value = r?.settings?.port ?? r?.currentPort ?? null;
    loadedPort.value = serverPort.value;
    portState.value = { restartable: r?.restartable, portSource: r?.portSource };
  } catch { /* ignore */ }
}
function persistPort(p: number) {
  return fetch('/api/settings', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ port: p }) })
    .then((res) => { if (!res.ok) throw new Error(`HTTP ${res.status}`); });
}
// 右下角「确定」：保存当前设置并立即生效（端口变了就重启后端并重载页面）
async function confirmSettings() {
  portMsg.value = '';
  const startup = startupHint.value || firstRunHint.value;
  if (startup) await applySystemIntegration();
  const plan = planConfirm({ port: Number(serverPort.value), loadedPort: loadedPort.value, state: portState.value });
  if (plan.action === 'blocked') { portMsg.value = t(plan.hintKey); return; }
  if (plan.action === 'close') { settingsOpen.value = false; return; }
  try {
    await persistPort(plan.port);
  } catch (e: any) {
    portMsg.value = t('term.save_failed', { msg: e?.message || e });
    return;
  }
  settingsOpen.value = false;
  await restartBackend();
  if (restartMsg.value) { settingsOpen.value = true; portMsg.value = restartMsg.value; }
}
async function restartBackend() {
  restartMsg.value = '';
  restarting.value = true;
  try {
    const res = await fetch('/api/server/restart', { method: 'POST' });
    const data = await res.json().catch(() => ({}));
    if (!res.ok) throw new Error(data.message || data.error || `HTTP ${res.status}`);
    restartMsg.value = t('term.port_restarting');
    const deadline = Date.now() + 30000;
    for (;;) {
      if (Date.now() > deadline) throw new Error(t('term.port_restarting'));
      await new Promise((r) => setTimeout(r, 500));
      try {
        const v = await fetch('/api/version', { cache: 'no-store' });
        if (v.ok) { location.reload(); return; }
      } catch { /* 服务重启中，继续等 */ }
    }
  } catch (e: any) {
    restartMsg.value = t('term.port_restart_failed', { msg: e?.message || e });
  } finally { restarting.value = false; }
}
function onOpenSettings(e: Event) {
  const detail = (e as CustomEvent).detail || {};
  const firstRun = !!detail.firstRun;
  settingsOpen.value = true;
  if (detail.tab === 'general' || detail.tab === 'active' || detail.tab === 'cleanup' || detail.tab === 'about') {
    settingsTab.value = detail.tab;
  }
  loadSettings();
  firstRunHint.value = firstRun;
  startupHint.value = !!detail.startup;
  // 首次启动先让用户在设置里看到「自动检查升级」勾选框（默认勾选），确认后才联网。
  if (firstRun || !upgradeAsked.value) {
    nextTick(() => (!upgradeAsked.value ? upgradeSecRef.value : agentSecRef.value)?.scrollIntoView({ block: 'start' }));
  }
}

// 新建会话：手动输入会话名（Agent 必填、默认空），选择要执行的命令后点「确定」创建；不自动生成名字、不自动创建
const newOpen = ref(false);
const newAgentOnly = ref(false);   // 从「新建 Agent」进入：默认创建固定 Agent 会话，也保留 cmd 开终端
const newSelected = ref('cmd');
const lastNewAgentId = ref('');   // 新建弹框里上次选的（持久化），下次默认勾选它
const newName = ref('');
const newNameEl = ref<HTMLInputElement | null>(null);
const newNameError = ref('');
const newCwd = ref('');
const newChoices = computed(() => [
  { id: 'cmd', label: t('term.new_cmd'), cmd: '' },
  ...agents.value.map((a) => ({ id: a.id, label: a.name, cmd: a.cmd })),
]);
function pickNew(id: string) {
  newSelected.value = id;
  lastNewAgentId.value = id;
  saveCfg();
}
// 新建会话弹框内用上下方向键切换要执行的命令/Agent（循环选择）
function moveNew(delta: number) {
  const list = newChoices.value;
  if (!list.length) return;
  const idx = list.findIndex((c) => c.id === newSelected.value);
  const next = idx < 0 ? 0 : (idx + delta + list.length) % list.length;
  pickNew(list[next].id);
}
// 弹框打开后把光标定位到会话名输入框：等 DOM 渲染完再聚焦，并用下一帧/短暂延迟兜底（防止被终端等抢焦点）
async function focusNewName() {
  await nextTick();
  const el = newNameEl.value;
  if (!el) return;
  try { el.focus({ preventScroll: true }); } catch { el.focus(); }
  const again = () => { if (newOpen.value && document.activeElement !== newNameEl.value) newNameEl.value?.focus(); };
  if (typeof requestAnimationFrame === 'function') requestAnimationFrame(() => requestAnimationFrame(again));
  setTimeout(again, 60);
}
function openNew() {
  newAgentOnly.value = false;
  const ids = newChoices.value.map((c) => c.id);
  const pref = ids.includes(lastNewAgentId.value) ? lastNewAgentId.value : (ids.includes(agentId.value) ? agentId.value : (ids[0] || 'cmd'));
  newSelected.value = pref;
  newName.value = '';
  newNameError.value = '';
  newCwd.value = props.projectRoot || '';
  newOpen.value = true;
  void focusNewName();
}
function openNewAgent() {
  newAgentOnly.value = true;
  const ids = newChoices.value.map((c) => c.id);
  newSelected.value = ids.includes(lastNewAgentId.value) ? lastNewAgentId.value : (ids.includes(agentId.value) ? agentId.value : (ids[0] || ''));
  newName.value = '';
  newNameError.value = '';
  newCwd.value = props.projectRoot || '';
  newOpen.value = true;
  void focusNewName();
}
async function pickNewCwd() {
  try {
    const picked = await pickFolderPath('/api/projects/pick');
    if (picked) newCwd.value = picked;
  } catch (e) {
    alert((e as Error).message || String(e));
  }
}
watch(newName, () => { if (newNameError.value) newNameError.value = ''; });
// 回车/点「确定」后先弹确认框：红色提示新窗口的工作目录，3 秒倒计时后自动进入；回车立即进入，Esc/取消回退
interface PendingCreate { agentOnly: boolean; c: any; isAgent: boolean; finalName: string; cwd?: string }
const newConfirmOpen = ref(false);
const newConfirmCwd = ref('');
const newConfirmCountdown = ref(3);
const newConfirmEl = ref<HTMLElement | null>(null);
let newConfirmTimer: ReturnType<typeof setInterval> | null = null;
let pendingCreate: PendingCreate | null = null;
function stopNewConfirmTimer() {
  if (newConfirmTimer !== null) { clearInterval(newConfirmTimer); newConfirmTimer = null; }
}
function openNewConfirm(p: PendingCreate) {
  stopNewConfirmTimer();
  pendingCreate = p;
  newConfirmCwd.value = String(p.cwd || props.projectRoot || '').trim();
  newConfirmCountdown.value = 3;
  newConfirmOpen.value = true;
  newConfirmTimer = setInterval(() => {
    newConfirmCountdown.value -= 1;
    if (newConfirmCountdown.value <= 0) void confirmNewConfirm();
  }, 1000);
  void nextTick(() => {
    newConfirmEl.value?.focus();
    setTimeout(() => { if (newConfirmOpen.value) newConfirmEl.value?.focus(); }, 60);
  });
}
function cancelNewConfirm() {
  stopNewConfirmTimer();
  newConfirmOpen.value = false;
  pendingCreate = null;
  void nextTick(() => focusNewName());
}
async function confirmNewConfirm() {
  if (!newConfirmOpen.value) return;
  stopNewConfirmTimer();
  const p = pendingCreate;
  newConfirmOpen.value = false;
  pendingCreate = null;
  if (p) await doCreateNew(p);
}
function closeNew() {
  stopNewConfirmTimer();
  newConfirmOpen.value = false;
  pendingCreate = null;
  newOpen.value = false;
}
// 创建会话失败（服务端 reject）时的提示：项目目录不存在给专门文案，其余带原始错误
function createErrorText(e: unknown): string {
  const err = e as { code?: string; message?: string } | null;
  if (err?.code === 'cwd-missing') {
    const path = (err.message || '').replace(/^working directory does not exist:\s*/i, '') || (props.projectId || '');
    return t('term.create_cwd_missing', { path });
  }
  return t('term.create_failed', { msg: err?.message || String(e) });
}
function createNew(id: string) {
  const c = newChoices.value.find((x) => x.id === id) || newChoices.value[0];
  // 「cmd」是 shell，其余都是 Agent；Agent 会话名必填（手动输入）
  const isAgent = !!(c && c.id !== 'cmd');
  const name = newName.value.trim();
  if (isAgent && !name) {
    newNameError.value = t('term.name_required');
    void focusNewName();
    return;
  }
  // 「新建 Agent」的会话名固定在最前面拼当天日期（YYYYMMDD_名字）；普通新建会话不加
  const finalName = newAgentOnly.value && isAgent ? withDateSuffix(name) : name;
  const cwd = newCwd.value.trim() || undefined;
  openNewConfirm({ agentOnly: newAgentOnly.value, c, isAgent, finalName, cwd });
}
async function doCreateNew(p: PendingCreate) {
  const { c, isAgent, finalName, cwd } = p;
  newOpen.value = false;
  newName.value = '';
  // 从「新建 Agent」进入：走固定 Agent 会话创建，只带会话名做本地关联；选 cmd 则开终端
  if (p.agentOnly && c && c.id !== 'cmd') {
    if (c && agents.value.some((a) => a.id === c.id)) { agentId.value = c.id; saveCfg(); }
    await startAgent(true, finalName, cwd || '');
    return;
  }
  let s: SessionSummary;
  try {
    s = await props.terminal.createSession({
      projectId: props.projectId, cwd, cols: 80, rows: 24,
      kind: isAgent ? 'agent' : 'shell', agentId: isAgent ? c.id : null, agentCmd: isAgent ? (c.cmd || null) : null,
    });
  } catch (e) {
    alert(createErrorText(e));
    return;
  }
  if (isAgent) markAgent(s.id);
  const label = isAgent ? `◈ ${c.label}` : c.label;
  props.center.ensureSession(s.id, finalName || label, s.state || 'running', s.projectId ?? null);
  if (finalName) {
    const next = { ...tabNames.value };
    next[s.id] = finalName;
    tabNames.value = next;
    persistTabNames();
    msgHistory.renameTab(s.id, finalName);
  }
  props.terminal.switchTo(s.id);
  if (c.cmd) setTimeout(() => {
    // Claude 系服务端会在 summary 里给 launchCommand（带 --session-id）；其余回落原始 cmd
    props.terminal.input(s.launchCommand || `${c.cmd}`);
    setTimeout(() => props.terminal.input('\r'), 200);
  }, 1200);
}
let cfgKey = 'devflow-agent-cfg-none';
let cfgLoaded = false;
function loadCfg() {
  try {
    const raw = localStorage.getItem(cfgKey);
    if (!raw) return;
    const c = JSON.parse(raw);
    if (Array.isArray(c.agents) && c.agents.length) {
      const ok = c.agents.filter((a: any) => a && typeof a.id === 'string' && typeof a.cmd === 'string' && !isRetiredAgent(a.id));
      if (ok.length) {
        const merged: AgentDef[] = ok.map((a: any) => ({
          id: a.id, name: a.name || a.id, cmd: a.cmd,
          ...(typeof a.resume === 'string' && a.resume ? { resume: a.resume } : {}),
          ...(typeof a.launchArgs === 'string' && a.launchArgs ? { launchArgs: a.launchArgs } : {}),
        }));
        const ids = new Set(merged.map((a) => a.id));
        for (const d of defaultAgents.value) if (!ids.has(d.id)) merged.push({ ...d });   // 配置里新增的 Agent 始终保留
        for (const m of merged) {
          const d = defaultAgents.value.find((x) => x.id === m.id);
          if (d) {
            if (!m.resume && d.resume) m.resume = d.resume;
            if (!m.launchArgs && d.launchArgs) m.launchArgs = d.launchArgs;
            if (d.autoFlag) m.autoFlag = d.autoFlag;
          }
        }
        agents.value = sortAgents(merged);
      }
    }
    if (typeof c.agentId === 'string' && agents.value.some((a) => a.id === c.agentId)) agentId.value = c.agentId;
    else if (c.engine === 'opencode' || c.engine === 'claudecode' || c.engine === 'claude') agentId.value = c.engine === 'claudecode' ? 'claude' : c.engine;   // 兼容旧配置
    if (typeof c.newAgentId === 'string') lastNewAgentId.value = c.newAgentId;
    if (typeof c.wf === 'string') wfKind.value = c.wf;
  } catch { /* ignore */ }
}
function saveCfg() {
  if (!cfgLoaded) return;   // 避免加载前用默认值覆盖
  try { localStorage.setItem(cfgKey, JSON.stringify({ agentId: agentId.value, newAgentId: lastNewAgentId.value, agents: agents.value, wf: wfKind.value })); } catch { /* ignore */ }
}
function resetCfg() {
  agents.value = defaultAgents.value.map((a) => ({ ...a }));
  agentId.value = defaultAgentId.value;
  wfKind.value = 'dev';
}
function addAgent() {
  agents.value = sortAgents([
    ...agents.value,
    { id: `agent-${Date.now().toString(36)}`, name: t('term.new_agent_name'), cmd: '', launchArgs: '' },
  ]);
}
// 实际启动命令预览：优先用户填写的启动参数，其次服务端检测到的兼容参数
function launchPreview(a: AgentDef) {
  const cmd = String(a.cmd || '').trim();
  const custom = String(a.launchArgs || '').trim();
  const flag = custom || String(a.autoFlag || '').trim();
  if (!cmd) return '';
  const already = /\s(?:--auto|--dangerously-skip-permissions)(\s|$)/.test(cmd);
  return `${cmd}${!already && flag ? ` ${flag}` : ''}`;
}
// 把 Agent 列表（名称/启动命令/启动参数）保存到活动配置 devflow.xml
let saveAgentsTimer: ReturnType<typeof setTimeout> | null = null;
async function saveAgentsToServer() {
  try {
    const body = {
      agents: agents.value.map((a) => ({ id: a.id, name: a.name, cmd: a.cmd, launchArgs: a.launchArgs || '' })),
    };
    const res = await fetch('/api/agents', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(body),
    });
    if (!res.ok) return;
    const r = await res.json();
    if (Array.isArray(r?.agents)) {
      const byId = new Map<string, any>(r.agents.map((x: any) => [String(x.id), x]));
      for (const a of agents.value) {
        const s = byId.get(a.id);
        if (s) a.autoFlag = String(s.autoFlag || '');
      }
    }
  } catch { /* 保存失败时保留本地配置 */ }
}
function scheduleSaveAgents() {
  if (!cfgLoaded) return;
  if (saveAgentsTimer) clearTimeout(saveAgentsTimer);
  saveAgentsTimer = setTimeout(() => { saveAgentsTimer = null; void saveAgentsToServer(); }, 500);
}
function removeAgent(id: string) {
  if (agents.value.length <= 1) return;
  agents.value = agents.value.filter((a) => a.id !== id);
  if (agentId.value === id) agentId.value = agents.value[0].id;
}

function ensureAgentOrder() {
  if (!agentSid.value) return;
  const arr = props.center.tabs.value;
  const i = arr.findIndex((t) => t.id === `s:${agentSid.value}`);
  if (i <= 0) return;
  const [tab] = arr.splice(i, 1);
  arr.unshift(tab);
  props.center.tabs.value = [...arr];
}
function agentActive() {
  return !!agentSid.value && props.terminal.state.sessions.some((s) => s.id === agentSid.value && s.state === 'running');
}
async function startAgent(forceNew = false, name = '', cwd = '') {
  const reusable = props.terminal.state.sessions.find((s) => s.id === agentSid.value) || null;
  if (reusable && agentActive() && canReuseAgentSession(reusable, agentId.value, props.projectId, forceNew)) {
    props.terminal.switchTo(reusable.id);
    return;
  }
  const gen = ++agentGen;
  const pid = props.projectId;
  let s: SessionSummary;
  try {
    s = await props.terminal.createSession({
      projectId: pid, cwd: cwd.trim() || undefined, cols: 80, rows: 24,
      kind: 'agent', agentId: agentId.value, agentCmd: agentCmd.value,
    });
  } catch (e) {
    if (gen === agentGen) alert(createErrorText(e));   // 重建代际已过期则静默丢弃
    return;
  }
  if (gen !== agentGen) return;   // 期间已再次切换项目/重建：丢弃本次结果
  agentSid.value = s.id;
  agentProjectId.value = pid;
  markAgent(s.id);
  agentStarted.value = true;
  agentCliReady.value = false;
  agentLaunching = false;
  agentAtStart.value = agentId.value;
  // 会话名只做本地关联（页签/历史消息），不再调用 opencode 的 /rename 改内部会话名
  const display = name.trim() || `◈ ${currentAgent.value.name}`;
  props.center.ensureSession(s.id, display, s.state || 'running', s.projectId ?? null);
  if (name.trim()) {
    const next = { ...tabNames.value };
    next[s.id] = name.trim();
    tabNames.value = next;
    persistTabNames();
    msgHistory.renameTab(s.id, name.trim());
  }
  ensureAgentOrder();
  props.terminal.switchTo(s.id);
  if (props.projectId !== pid) { void restartAgentForProject(); return; }   // 创建期间项目已切换：再来一次
  setTimeout(() => launchAgentCmd(gen), 1200);
}
function launchAgentCmd(gen = agentGen) {
  if (gen !== agentGen) return;
  if (!agentSid.value || !agentActive()) return;
  if (agentCliReady.value || agentLaunching) return;   // 已就绪/正在启动：绝不重复注入启动命令
  agentLaunching = true;
  props.terminal.switchTo(agentSid.value);
  // Claude 系走服务端给的 launchCommand（带 --session-id），其余回落 agent cmd
  const sess = props.terminal.state.sessions.find((x) => x.id === agentSid.value);
  const cmd = sess?.launchCommand || agentCmd.value;
  // 先输入命令，稍后单独发回车（避免部分环境下 \r 未触发提交）
  props.terminal.input(cmd);
  setTimeout(() => {
    agentLaunching = false;
    if (gen !== agentGen) return;
    if (!agentSid.value || !agentActive()) return;
    props.terminal.input('\r');
    agentCliReady.value = true;
  }, 200);
}
// 顶栏切换项目 → 固定 Agent 会话以新项目根为 cwd 重建（相当于“重新加载”）
async function restartAgentForProject() {
  const old = agentSid.value;
  if (!old || !agentActive()) return;
  props.terminal.killSession(old);
  if (agentSid.value === old) agentSid.value = null;
  agentCliReady.value = false;
  agentLaunching = false;
  agentStarted.value = false;
  await new Promise((r) => setTimeout(r, 400));
  await startAgent();
}
watch(() => props.projectId, (nid, oid) => {
  if (nid === oid) return;
  // 作用域切到新目录：隐藏异目录会话页签（进程保留），并纠正活动页签
  props.center.scopeProjectId.value = nid ?? null;
  const visible = props.center.visibleTabs.value;
  if (!visible.some((t) => t.id === props.center.activeId.value)) {
    const pref = visible.find((t) => t.kind === 'session' && t.id === `s:${agentSid.value}`) || visible[0] || null;
    if (pref) {
      props.center.setActive(pref.id);
      if (pref.kind === 'session') props.terminal.switchTo(pref.id.slice(2));
    } else {
      props.center.setActive(null);
      props.terminal.setOutput(null);
    }
  }
  // 切换项目目录：不自动重启/重建固定 Agent 会话（由用户手动开启）
});
// —— 固定首页页签：左侧第一个页签不可关闭，激活它（无活动页签）时显示欢迎页 ——
const showWelcome = computed(() => !props.center.active.value);
function onHomeTabClick() {
  props.center.setActive(null);
}
function onWelcomeNewAgent() {
  if (!props.projectId) { window.dispatchEvent(new CustomEvent('df-add-folder')); return; }
  openNewAgent();   // 显式「新建 Agent」：弹框输入会话名（默认当前文件夹名），不复用已有会话
}
function onWelcomeAddDirectory() {
  window.dispatchEvent(new CustomEvent('df-add-folder-direct'));
}
function onWelcomeOpenTool(id: ToolId) {
  if (id === 'nginx') { requestProxyTab('nginx'); return; }
  if (id === 'disk-clean') { settingsTab.value = 'cleanup'; settingsOpen.value = true; loadSettings(); return; }
  requestToolTab(id);
}
watch(pendingStartAgent, () => {
  if (!pendingStartAgent.value) return;
  clearPendingStartAgent();
  onWelcomeNewAgent();
}, { immediate: true });
watch(pendingStartAgentName, async () => {
  const name = pendingStartAgentName.value;
  if (!name) return;
  clearPendingStartAgentName();
  if (!props.projectId) return;
  await nextTick();
  await startAgent(true, name);
}, { immediate: true });
// 敏感信息扫描 → 新开 Agent 并把提示词发进去
const queuedAgentPrompt = ref('');
function flushQueuedAgentPrompt() {
  if (!queuedAgentPrompt.value || !agentSid.value || !agentActive()) return;
  const text = queuedAgentPrompt.value;
  queuedAgentPrompt.value = '';
  setTimeout(() => { if (agentSid.value && agentActive()) sendAgentText(text); }, 400);
}
watch(pendingAgentPrompt, async (v) => {
  if (!v) return;
  clearPendingAgentPrompt();
  queuedAgentPrompt.value = v;
  await nextTick();
  await startAgent(true);
});
const queuedAgentDraft = ref('');
function flushQueuedAgentDraft() {
  if (!queuedAgentDraft.value || !agentSid.value) return;
  const text = queuedAgentDraft.value;
  queuedAgentDraft.value = '';
  const sid = props.terminal.state.activeSessionId || agentSid.value;
  composerText.value = text;
  if (sid) {
    setComposerDraft(sid, text);
    setLastComposerSid(sid);
  }
}
watch(pendingAgentDraft, async (v) => {
  if (!v) return;
  clearPendingAgentDraft();
  settingsOpen.value = false;
  queuedAgentDraft.value = v;
  await nextTick();
  await startAgent(true);
});
watch(pendingAgentWorkflow, async (v) => {
  if (!v) return;
  clearPendingAgentWorkflow();
  settingsOpen.value = false;
  await nextTick();
  await startAgent(true);
  const sid = agentSid.value;
  if (!sid) return;
  try {
    const r = await fetch('/api/workflows-temp', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ sessionId: sid, lang: locale.value }),
    }).then((x) => x.json()) as { ok?: boolean; workflowId?: string; dir?: string };
    if (!r?.ok || !r.workflowId) return;
    await loadWorkflows();
    wfKind.value = r.workflowId;
    const first = curWf.value.stages[0];
    if (first) activeStage.value = first.id;
    requestWorkflowRun({ sessionId: sid, workflowId: r.workflowId, workflowPath: r.dir || '' });
  } catch { /* ignore */ }
});
watch(agentCliReady, (ready) => {
  if (!ready) return;
  flushQueuedAgentPrompt();
  flushQueuedAgentDraft();
});
function sendTerminalLine(text: string, sid: string | null = null) {
  const send = (data: string) => (sid ? props.terminal.input(data, sid) : props.terminal.input(data));
  const stillActive = () => !!sid || !!props.terminal.state.activeSessionId;
  send(text);
  setTimeout(() => { if (stillActive()) send('\r'); }, 150);
}
function sendAgentText(text: string) {
  if (!agentSid.value || !agentActive()) return;
  sendTerminalLine(text, props.terminal.state.activeSessionId || null);
}
// 工作流定义来自 config/workflow.xml（GET /api/workflows-xml）；下面为兜底
interface StageDef { id: string; label: string; prompts: string[]; group?: string; }
interface WfDef { id: string; label: string; stages: StageDef[]; temp?: boolean; extra?: boolean; dir?: string; }
function buildFallbackWf(): WfDef[] {
  return [
    {
      id: 'dev', label: t('termwf.dev.title'),
      stages: [
        { id: 'env-check', label: t('termwf.envcheck.label'), group: t('termwf.group.requirement'), prompts: [t('termwf.envcheck.prompt')] },
        { id: 'design', label: t('termwf.design.label'), group: t('termwf.group.requirement'), prompts: [t('termwf.design.prompt1'), t('termwf.design.prompt2')] },
        { id: 'design-review', label: t('termwf.design_review.label'), group: t('termwf.group.requirement'), prompts: [t('termwf.design_review.prompt')] },
        { id: 'code', label: t('termwf.code.label'), group: t('termwf.group.delivery'), prompts: [t('termwf.code.prompt')] },
        { id: 'optimize', label: t('termwf.optimize.label'), group: t('termwf.group.delivery'), prompts: [t('termwf.optimize.prompt')] },
        { id: 'test', label: t('termwf.test.label'), group: t('termwf.group.delivery'), prompts: [t('termwf.test.prompt')] },
        { id: 'push-merge', label: t('termwf.push.label'), group: t('termwf.group.delivery'), prompts: [t('termwf.push.prompt')] },
        { id: 'package', label: t('termwf.package.label'), group: t('termwf.group.ops'), prompts: [t('termwf.package.prompt')] },
        { id: 'push-release', label: t('termwf.pushRelease.label'), group: t('termwf.group.ops'), prompts: [t('termwf.pushRelease.prompt')] },
        { id: 'deploy', label: t('termwf.deploy.label'), group: t('termwf.group.ops'), prompts: [t('termwf.deploy.prompt')] },
        { id: 'troubleshoot', label: t('termwf.troubleshoot.label'), group: t('termwf.group.ops'), prompts: [t('termwf.troubleshoot.prompt')] },
      ],
    },
    { id: 'test', label: t('termwf.testflow.title'), stages: [{ id: 'scope', label: t('termwf.testflow.scope'), prompts: [t('termwf.testflow.prompt')] }] },
    { id: 'doc', label: t('termwf.docflow.title'), stages: [{ id: 'scan', label: t('termwf.docflow.scan'), prompts: [t('termwf.docflow.prompt')] }] },
  ];
}
const wfDefs = ref<WfDef[]>(buildFallbackWf());
const {
  translateMode,
  source: composerText,
  translated: translatedText,
  translating,
  autoSend,
  countdown,
  load: loadComposerPrefs,
  toggleTranslate,
  translateNow,
  sendAction,
  onLeftEnter,
  clear,
} = useEnglishComposer({
  getActiveSessionId: () => props.terminal.state.activeSessionId,
  send: (text, sid) => sendPromptTo(text, sid),
  recordHistory: (text, sid) => { void msgHistory.push(text, sid ? { sessionId: sid, tabName: tabLabel(sid) } : {}); },
  onSent: () => notePromptSent(),
});
// 提示词草稿按会话恢复：切换页签/会话、切换活动栏再回来都不丢
let draftSid: string | null = props.terminal.state.activeSessionId;
composerText.value = getComposerDraft(draftSid);
if (draftSid) setLastComposerSid(draftSid);
watch(composerText, (v) => { setComposerDraft(draftSid, v); });
watch(() => props.terminal.state.activeSessionId, (id, oldId) => {
  setComposerDraft(oldId ?? null, composerText.value);
  draftSid = id;
  if (id) setLastComposerSid(id);
  composerText.value = getComposerDraft(id);
});

function fillPrompt(text: string) { composerText.value = text; }

const msgHistory = useMessageHistory();
function onFillComposer(e: Event) {
  const detail = (e as CustomEvent).detail || {};
  const text = detail.text;
  if (typeof text !== 'string') return;
  const sid = typeof detail.sessionId === 'string' && detail.sessionId ? detail.sessionId : '';
  if (!sid) { composerText.value = text; return; }
  // 指定会话：先写进该会话草稿（切过去时由草稿 watcher 载入），当前就是该会话再同步到输入框
  setComposerDraft(sid, text);
  if (sid === props.terminal.state.activeSessionId) composerText.value = text;
}

// 选文件：把路径（带引号）插到输入框，由所用 Agent 自行读取/识别
function insertComposerPath(p: string) {
  composerText.value = appendText(composerText.value, `"${p}"`);
}
async function pickFileForPrompt() {
  try {
    const res = await fetch('/api/file/pick-path', { method: 'POST' });
    const j: any = await res.json().catch(() => ({}));
    if (j.error) { alert(j.error === 'unsupported' ? t('sched.pick_unsupported') : t('sched.pick_failed', { msg: j.message || j.error })); return; }
    if (j.cancelled || !j.path) return;
    insertComposerPath(j.path);
  } catch (e) { alert(t('sched.pick_failed', { msg: (e as Error).message || String(e) })); }
}

// 粘贴图片：把剪贴板图片交给后端落成临时文件，再把路径插到输入框。
function fileToDataUrl(file: File): Promise<string> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(String(reader.result || ''));
    reader.onerror = () => reject(reader.error || new Error('read failed'));
    reader.readAsDataURL(file);
  });
}
async function onComposerPaste(e: ClipboardEvent) {
  const items = e.clipboardData ? Array.from(e.clipboardData.items || []) : [];
  const imgItem = items.find((it) => it.kind === 'file' && it.type.startsWith('image/'));
  if (!imgItem) return;   // 无图片则保留默认文本粘贴
  e.preventDefault();
  const file = imgItem.getAsFile();
  if (!file) return;
  try {
    const dataUrl = await fileToDataUrl(file);
    const res = await fetch('/api/file/paste-image', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ dataUrl }),
    });
    const j: any = await res.json().catch(() => ({}));
    if (!res.ok || !j.path) throw new Error(j.message || j.error || `HTTP ${res.status}`);
    insertComposerPath(j.path);
  } catch (err) {
    alert(t('term.paste_image_failed', { msg: (err as Error).message || String(err) }));
  }
}

// —— 英文翻译模式的翻译/倒计时/自动发送逻辑见 useEnglishComposer ——

// 底部框高度（可上下拖动）+ 最小化
const COMPOSER_H_KEY = 'devflow-composer-h';
const composerH = ref(240);
const composerMin = ref(true);   // 桌面默认收起
function loadComposerH() {
  try {
    const h = Number(localStorage.getItem(COMPOSER_H_KEY));
    if (h >= 120 && h <= 900) composerH.value = h;
  } catch { /* ignore */ }
}
function saveComposerH() { try { localStorage.setItem(COMPOSER_H_KEY, String(Math.round(composerH.value))); } catch { /* ignore */ } }
function onComposerDragDown(e: MouseEvent) {
  if (composerCollapsed.value) return;
  e.preventDefault();
  const startY = e.clientY;
  const startH = composerH.value;
  const move = (ev: MouseEvent) => {
    const max = Math.max(200, window.innerHeight * 0.7);
    composerH.value = Math.min(max, Math.max(120, startH + (startY - ev.clientY)));
  };
  const up = () => { document.removeEventListener('mousemove', move); document.removeEventListener('mouseup', up); saveComposerH(); };
  document.addEventListener('mousemove', move);
  document.addEventListener('mouseup', up);
}
// 切到任意会话页签都展开输入框（Agent 与非 Agent 会话均可输入）；无会话时保持最小化；用户仍可手动折叠/展开
watch(() => props.terminal.state.activeSessionId, (id) => { if (id) composerMin.value = false; }, { immediate: true });

const curWf = computed<WfDef>(() => wfDefs.value.find((w) => w.id === wfKind.value) || wfDefs.value[0] || { id: '', label: '', stages: [] });
const STAGES = computed(() => curWf.value.stages);
const stageGroups = computed(() => {
  const out: { name: string; stages: StageDef[] }[] = [];
  for (const s of STAGES.value) {
    const name = s.group || '';
    const last = out[out.length - 1];
    if (!last || last.name !== name) out.push({ name, stages: [s] });
    else last.stages.push(s);
  }
  return out;
});
const activeStage = ref('');
// 把当前工作流/高亮阶段上报给提示词收藏（供历史面板与 chips 的「+」快速追加）
watch([wfKind, activeStage, () => props.terminal.state.activeSessionId], () => {
  promptCollect.setCurrent(wfKind.value, activeStage.value, props.terminal.state.activeSessionId || '');
}, { immediate: true });
const chips = computed<Chip[]>(() => {
  const st = curWf.value.stages.find((s) => s.id === activeStage.value) || curWf.value.stages[0];
  // 阶段提示（替换型）+ 固定附加项 1/2/3/4/5（追加型），见 phaseChips.ts
  return buildChips(st?.prompts);
});
const stageChips = computed(() => chips.value.filter((c) => !c.append));   // 工作流阶段提示（左侧，可被挤/滚动）
const activeStageId = computed(() => activeStageDef()?.id || '');
function chipPromptIndex(c: Chip): number {
  const st = activeStageDef();
  if (!st) return -1;
  return (st.prompts || []).findIndex((p) => String(p).trim() === c.text);
}
const extraChips = computed(() => chips.value.filter((c) => c.append));    // 固定附加项 1/2/3/4/5（右侧，固定位置）
// 扁平工作流（每个文件=一个提示词）：隐藏中间「阶段/文件名」层，把所有提示词直接作为 chips 展示。
const isFlat = computed(() => STAGES.value.length > 0 && STAGES.value.every((s) => !s.group && (s.prompts || []).length <= 1));
interface FlatChip { text: string; stageId: string; promptIndex: number }
const flatChips = computed<FlatChip[]>(() => {
  const out: FlatChip[] = [];
  for (const s of STAGES.value) (s.prompts || []).forEach((p, i) => { if (String(p).trim()) out.push({ text: p, stageId: s.id, promptIndex: i }); });
  return out;
});
function onFlatChipClick(c: FlatChip) {
  activeStage.value = c.stageId;   // 让提示词收藏/运行状态定位到该提示词所在阶段
  composerText.value = c.text;
}
function flatChipStepId(c: FlatChip): string { return promptStepId(c.stageId, c.promptIndex); }
function flatChipStatus(c: FlatChip): string { const id = flatChipStepId(c); return id ? (wfStepStatus.value.get(id) || '') : ''; }
function flatChipRetryable(c: FlatChip): boolean { const s = flatChipStatus(c); return !!wfRun.value && (s === 'error' || s === 'done'); }
// 箭头「推进到下一步」：仅当前运行步骤右侧、下一步未打勾的那个箭头可点（R6）。
// 按下标前先按 stepId 解析到 run.steps，避免空提示词导致 chips/steps 下标错位。
function flatChipStepIndex(c: FlatChip): number {
  const r = wfRun.value;
  if (!r) return -1;
  const id = flatChipStepId(c);
  return (r.steps || []).findIndex((s) => s.id === id);
}
function pipeArrowClickable(c: FlatChip): boolean {
  return isAdvanceArrowClickable(wfRun.value, flatChipStepIndex(c));
}
function advanceStep(c: FlatChip) {
  const r = wfRun.value;
  if (!r || !pipeArrowClickable(c)) return;
  props.terminal.send(C2S.WF_NEXT, { runId: r.runId });
}
// —— 分组自动执行：run 状态与回退 ——
interface WfRunStep { id: string; stageId: string; status: string; deliveryStatus?: string; }
interface WfRunSnap {
  runId: string; workflowId: string; workflowName?: string; groupName: string; status: string;
  currentIndex: number; steps: WfRunStep[]; sessionId?: string; updatedAt?: number; errorMessage?: string | null;
}
// 运行快照按会话保存：切到别的页签再切回来，进度/状态仍在
interface WfRunEntry { run: WfRunSnap | null; anchor: string; }
const wfRuns = ref<Record<string, WfRunEntry>>({});
const wfStarting = ref<Record<string, number>>({});
const wfActiveSid = computed(() => props.terminal.state.activeSessionId || '');
const wfRun = computed<WfRunSnap | null>(() => wfRuns.value[wfActiveSid.value]?.run || null);
const wfAnchor = computed<string>(() => wfRuns.value[wfActiveSid.value]?.anchor || '');
function wfSetRun(sessionId: string | null | undefined, run: WfRunSnap | null, anchor?: string) {
  const sid = sessionId || '';
  if (!sid) return;
  const prev = wfRuns.value[sid];
  wfRuns.value = { ...wfRuns.value, [sid]: { run, anchor: anchor !== undefined ? anchor : (prev?.anchor || '') } };
}
// 标记会话正在发起新运行：期间忽略轮询/持久化快照，等 WS 的 WF_STARTED/WF_STATUS 带来新进度。
function markWfStarting(sid: string | null | undefined) {
  const id = sid || '';
  if (!id) return;
  wfStarting.value = { ...wfStarting.value, [id]: Date.now() };
  setTimeout(() => {
    if (!wfStarting.value[id]) return;
    const next = { ...wfStarting.value };
    delete next[id];
    wfStarting.value = next;
  }, 8000);
}
function clearWfStarting(sid: string | null | undefined) {
  const id = sid || '';
  if (!id || !(id in wfStarting.value)) return;
  const next = { ...wfStarting.value };
  delete next[id];
  wfStarting.value = next;
}
// 应用持久化/轮询得到的运行快照：新运行启动中忽略；同会话以 updatedAt 较新者为准，避免旧快照覆盖实时 WS 进度。
function wfApplyPersistedRun(sessionId: string | null | undefined, run: WfRunSnap | null) {
  const sid = sessionId || '';
  if (!sid || !run) return;
  if (wfStarting.value[sid]) return;
  const prev = wfRuns.value[sid]?.run || null;
  const inAt = Number(run.updatedAt) || 0;
  const prevAt = Number(prev?.updatedAt) || 0;
  if (prev && inAt && prevAt && inAt < prevAt) return;
  wfSetRun(sid, run);
}
function wfClearSession(sessionId: string | null | undefined) {
  const sid = sessionId || '';
  if (!sid || !(sid in wfRuns.value)) return;
  const next = { ...wfRuns.value };
  delete next[sid];
  wfRuns.value = next;
}
function wfClearByRunId(runId: string) {
  for (const [sid, e] of Object.entries(wfRuns.value)) {
    if (e.run?.runId === runId) { wfClearSession(sid); return; }
  }
}
const pipelineEl = ref<HTMLElement | null>(null);
const wfJobStates = ref<Record<string, WorkflowJobRunState>>({});
const wfStepStatus = computed(() => {
  const m = new Map<string, string>();
  const runSteps = wfRun.value?.steps || [];
  for (const s of runSteps) m.set(s.id, s.status);
  if (!runSteps.length) {
    const st = wfJobStates.value[curWf.value.id] || null;
    if (st) for (const [id, status] of stepStatusMapFromJobState(curWf.value, st)) m.set(id, status);
  }
  return m;
});
function wfOnLiveRun(run: WfRunSnap | null, clearStarting = false) {
  if (!run) return;
  const sid = run.sessionId || '';
  if (sid && clearStarting) clearWfStarting(sid);
  const prev = sid ? (wfRuns.value[sid]?.run || null) : null;
  const inAt = Number(run.updatedAt) || 0;
  const prevAt = Number(prev?.updatedAt) || 0;
  if (sid && prev && inAt && prevAt && inAt < prevAt) return;
  wfSetRun(sid, run);
}
const wfUnsubs: Array<() => void> = [
  props.terminal.on(S2C.WF_STARTED, (m: any) => { wfOnLiveRun(m?.run ?? null, true); }),
  props.terminal.on(S2C.WF_STATUS, (m: any) => { wfOnLiveRun(m?.run ?? null, true); }),
  props.terminal.on(S2C.WF_FINISHED, (m: any) => { wfClearByRunId(String(m?.runId || '')); }),
];
function groupRunning(anchor: string): boolean { return wfAnchor.value === anchor && wfRun.value?.status === 'running'; }
function startGroupRun(anchor: string) {
  const sid = props.terminal.state.activeSessionId;
  if (!sid || !activeIsAgent.value) return;
  markWfStarting(sid);
  wfSetRun(sid, null, anchor);
  props.terminal.send(C2S.WF_RUN, { workflowId: wfKind.value, groupAnchor: anchor, sessionId: sid });
}
function stopGroupRun() {
  if (wfRun.value) props.terminal.send(C2S.WF_ABORT, { runId: wfRun.value.runId });
  clearWfStarting(props.terminal.state.activeSessionId);
  wfClearSession(props.terminal.state.activeSessionId);
}
// 整条工作流执行：从第一个提示词跑到最后一个，每步完成自动下一步（服务端 GroupRun 判定）
const wfAllRunning = computed(() => {
  const r = wfRun.value;
  return !!r && r.status === 'running' && r.workflowId === wfKind.value && r.sessionId === props.terminal.state.activeSessionId;
});
function startWorkflowRun() {
  const sid = props.terminal.state.activeSessionId;
  if (!sid || !activeIsAgent.value) return;
  markWfStarting(sid);
  wfClearSession(sid);
  const first = curWf.value.stages[0];
  if (first) activeStage.value = first.id;   // 每次都从第一个提示词开始
  props.terminal.send(C2S.WF_RUN, { workflowId: wfKind.value, all: true, sessionId: sid });
}
function stopWorkflowRun() {
  if (wfRun.value) props.terminal.send(C2S.WF_ABORT, { runId: wfRun.value.runId });
  clearWfStarting(props.terminal.state.activeSessionId);
  wfClearSession(props.terminal.state.activeSessionId);
}
// 从任务队列点击会话（新建 agent 或无会话）后：等工作流目录加载好与 agent 启动完成，再自动开始跑工作流。
let pendingWfRunTimer: ReturnType<typeof setTimeout> | null = null;
let pendingWfRunKey = '';
function pendingWorkflowTarget(req: { sessionId: string; workflowId: string; workflowPath: string } | null): WfDef | null {
  if (!req) return null;
  const wantId = String(req.workflowId || '').trim();
  const pathBase = workflowBaseName(req.workflowPath || '');
  if (wantId) {
    const hit = wfDefs.value.find((w) => w.id === wantId);
    if (hit) return hit;
  }
  if (pathBase) {
    const hit = wfDefs.value.find((w) => w.id === pathBase || w.label === pathBase.replace(/^\d+_/, ''));
    if (hit) return hit;
  }
  return wfDefs.value.find((w) => w.temp) || null;
}
function maybeStartPendingWorkflowRun() {
  const req = pendingWorkflowRun.value;
  if (!req) return;
  const activeSid = props.terminal.state.activeSessionId || '';
  if (!activeSid || !activeIsAgent.value) return;
  if (req.sessionId && activeSid !== req.sessionId) return;
  const sess = props.terminal.state.sessions.find((s) => s.id === activeSid);
  if (!sess || sess.state !== 'running') return;
  const target = pendingWorkflowTarget(req);
  if (!target) return;   // 等工作流定义加载
  if (wfKind.value !== target.id) wfKind.value = target.id;
  if (wfRun.value && wfRun.value.status === 'running') return;
  if (agentSid.value === activeSid && agentCliReady.value) {
    clearPendingWorkflowRun();
    startWorkflowRun();
    return;
  }
  // 服务端恢复/新建的会话会在约 1.5s 后注入 agent 启动命令：等一会再发送工作流首个提示词
  const key = `${activeSid}|${target.id}`;
  if (pendingWfRunKey === key) return;
  pendingWfRunKey = key;
  if (pendingWfRunTimer) clearTimeout(pendingWfRunTimer);
  pendingWfRunTimer = setTimeout(() => {
    pendingWfRunTimer = null;
    pendingWfRunKey = '';
    const cur = pendingWorkflowRun.value;
    if (!cur) return;
    const sid = props.terminal.state.activeSessionId || '';
    if (!sid || !activeIsAgent.value) return;
    if (cur.sessionId && sid !== cur.sessionId) return;
    const tgt = pendingWorkflowTarget(cur);
    if (!tgt) return;
    if (wfKind.value !== tgt.id) wfKind.value = tgt.id;
    const next = props.terminal.state.sessions.find((s) => s.id === sid);
    if (!next || next.state !== 'running') return;
    clearPendingWorkflowRun();
    startWorkflowRun();
  }, 2800);
}
watch(
  [pendingWorkflowRun, () => props.terminal.state.activeSessionId, agentCliReady, () => wfDefs.value.length, () => wfRun.value?.status || ''],
  () => { void nextTick(maybeStartPendingWorkflowRun); },
  { immediate: true },
);
// 清理状态：清空当前会话的工作流执行进度并恢复到原始状态（若仍在运行，先中止）
function clearWorkflowRun() {
  const sid = props.terminal.state.activeSessionId;
  if (!sid) return;
  if (wfRun.value && wfRun.value.status === 'running') {
    props.terminal.send(C2S.WF_ABORT, { runId: wfRun.value.runId });
  }
  clearWfStarting(sid);
  wfClearSession(sid);
  void fetch(`/api/workflow-run-state?sessionId=${encodeURIComponent(sid)}`, { method: 'DELETE' }).catch(() => { /* ignore */ });
  // 各步骤状态来自运行快照，清除后即恢复“等待”；同时把高亮阶段复位到第一步
  const first = curWf.value.stages[0];
  if (first) activeStage.value = first.id;
}
// 执行完成后在「执行」按钮旁提供「清除格式」按钮（见模板 clearfmt），清除执行状态。
// 执行中：高亮阶段跟随当前运行步骤，让下方节点/提示条跟着进度前进
watch(() => wfRun.value, (r) => {
  if (!r || r.workflowId !== wfKind.value) return;
  const cur = (r.steps || [])[r.currentIndex];
  if (cur && cur.stageId) activeStage.value = cur.stageId;
});
// 执行推进时把当前运行节点横向滚动居中（仅扁平流水线；只随 currentIndex 变化触发，不劫持手动点击）
watch(() => wfRun.value?.currentIndex, async () => {
  const r = wfRun.value;
  await nextTick();
  const box = pipelineEl.value;
  if (!r || !box) return;
  const step = (r.steps || [])[r.currentIndex];
  if (!step) return;
  let node: HTMLElement | null = null;
  for (const el of Array.from(box.querySelectorAll<HTMLElement>('[data-step]'))) {
    if (el.dataset.step === step.id) { node = el; break; }
  }
  if (!node) return;
  const target = pipelineScrollTarget(node.offsetLeft, box.clientWidth, node.offsetWidth, box.scrollWidth);
  const reduce = typeof matchMedia === 'function' && matchMedia('(prefers-reduced-motion: reduce)').matches;
  box.scrollTo({ left: target, behavior: reduce ? 'auto' : 'smooth' });
});
function rollbackStep(stepId: string) {
  if (stepId && wfRun.value) props.terminal.send(C2S.WF_ROLLBACK, { runId: wfRun.value.runId, stepId });
}
function activeStageDef() { return curWf.value.stages.find((s) => s.id === activeStage.value) || curWf.value.stages[0] || null; }
function chipStepId(c: Chip): string {
  const st = activeStageDef();
  if (!st) return '';
  const idx = (st.prompts || []).findIndex((p) => String(p).trim() === c.text);
  return idx >= 0 ? promptStepId(st.id, idx) : '';
}
function chipStatus(c: Chip): string { const id = chipStepId(c); return id ? (wfStepStatus.value.get(id) || '') : ''; }
function chipRetryable(c: Chip): boolean { const s = chipStatus(c); return !!wfRun.value && (s === 'error' || s === 'done'); }
function stageStatus(s: StageDef): string {
  const list = (s.prompts || []).map((_, i) => wfStepStatus.value.get(promptStepId(s.id, i)) || '');
  if (!list.length) return '';
  if (list.includes('running')) return 'running';
  if (list.includes('error')) return 'error';
  if (list.every((x) => x === 'done')) return 'done';
  return '';
}
function stageIcon(st: string): string { return st === 'running' ? '▶' : st === 'done' ? '✓' : st === 'error' ? '✕' : ''; }
watch(() => props.terminal.state.activeSessionId, () => {
  void loadWorkflows();   // 切会话后按新会话 cwd 重新加载（含 .opencode/workflows 与当前会话临时工作流）
});

// 替换型 chip 整段填入输入框；追加型 chip（编号）点击即直接发送
function onChipClick(c: Chip) {
  if (!c.append) {
    composerText.value = c.text;
    return;
  }
  composerText.value = appendText(composerText.value, c.text);
  void submitComposer();
}
function chipText(s: string) {
  const first = String(s || '').split(/\r?\n/).find((line) => line.trim()) || '';
  const t = first.replace(/\s+/g, ' ').trim();
  return t.length > 40 ? t.slice(0, 40) + '…' : t;
}
function pickStage(s: StageDef) {
  activeStage.value = s.id;
  if (s.prompts.length) composerText.value = s.prompts[0];   // 阶段首句填入输入框
}
// 清空提示词：两栏一起清、取消倒计时，并去掉阶段高亮
function clearPrompt() {
  clear();
  activeStage.value = '';
}
const promptsRoot = computed(() => String(curWf.value.dir || '').trim());
async function openPromptsRoot() {
  if (!curWf.value.id) return;
  try {
    await fetch('/api/workflows-reveal', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        workflowId: curWf.value.id,
        workflowLabel: curWf.value.label,
        sessionId: props.terminal.state.activeSessionId || '',
        ...(props.projectId ? { projectId: props.projectId } : {}),
        ...(workflowPathFromUrl() ? { workflowPath: workflowPathFromUrl() } : {}),
      }),
    });
  } catch { /* ignore */ }
}
const wfRefreshing = ref(false);
async function reloadWorkflowsFromFiles() {
  if (wfRefreshing.value) return;
  wfRefreshing.value = true;
  try { await loadWorkflows(); } finally { wfRefreshing.value = false; }
}
function workflowPathFromUrl(): string {
  try {
    const u = new URL(window.location.href);
    const p = String(u.searchParams.get('workflowPath') || '').trim();
    if (!p) return '';
    const ws = String(u.searchParams.get('workflowSession') || '').trim();
    const active = props.terminal.state.activeSessionId || '';
    const activeSess = active ? props.terminal.state.sessions.find((s) => s.id === active) : null;
    if (!workflowPathParamMatches(ws, active, [activeSess?.agentSessionId, agentSid.value])) return '';
    return p;
  } catch { return ''; }
}
function workflowBaseName(p: string): string {
  return String(p || '').trim().replace(/[\\/]+$/, '').split(/[\\/]/).pop() || '';
}
async function loadWorkflows() {
  try {
    const sid = props.terminal.state.activeSessionId;
    const q = [`lang=${encodeURIComponent(locale.value)}`];
    if (sid) q.unshift(`sessionId=${encodeURIComponent(sid)}`);
    if (props.projectId) q.push(`projectId=${encodeURIComponent(props.projectId)}`);
    const wfPath = workflowPathFromUrl();
    if (wfPath) q.push(`workflowPath=${encodeURIComponent(wfPath)}`);
    const url = `/api/workflows-xml?${q.join('&')}`;
    const r = await fetch(url).then((x) => x.json());
    if (Array.isArray(r?.workflows)) {
      wfDefs.value = r.workflows;
      const pathBase = workflowBaseName(wfPath);
      const runState = r.runState && typeof r.runState === 'object' ? (r.runState as WorkflowJobRunState) : null;
      const states: Record<string, WorkflowJobRunState> = {};
      if (runState) {
        if (runState.workflowId) states[runState.workflowId] = runState;
        if (pathBase) states[pathBase] = runState;
      }
      wfJobStates.value = states;
      // 刷新/切回会话时还原最近一次工作流运行进度（运行中/暂停/失败都能接上）
      const persisted = r.runSnapshot && typeof r.runSnapshot === 'object' ? (r.runSnapshot as WfRunSnap) : null;
      if (sid && persisted && (!persisted.sessionId || persisted.sessionId === sid)) {
        wfApplyPersistedRun(sid, persisted);
      }
      const runWfId = String(persisted?.workflowId || (runState as any)?.workflowId || '').trim();
      const picked = pickRestoredWorkflowId(r.workflows, {
        runWorkflowId: runWfId,
        workflowPathBase: pathBase,
        currentId: String(wfKind.value || ''),
      });
      if (picked) wfKind.value = picked as any;
    } else {
      wfDefs.value = buildFallbackWf();
      wfJobStates.value = {};
    }
  } catch { wfDefs.value = buildFallbackWf(); }
  // 默认选中当前工作流首阶段，展示其常用语
  const first = curWf.value.stages[0];
  if (first) activeStage.value = first.id;
  void nextTick(maybeStartPendingWorkflowRun);
}
watch(locale, () => { void loadWorkflows(); });
watch(() => props.projectId, () => { void loadWorkflows(); });
function onWorkflowContext() { void loadWorkflows(); }
// 轮询当前会话的工作流进度：定时/任务队列工作流无 WS 推送，靠该接口同步第几步；
// 同时把刷新/重连/重跑后的持久化进度对齐到页面，agent 关闭后服务端标记的失败也会同步过来。
let wfPollTimer: ReturnType<typeof setInterval> | null = null;
let wfSyncing = false;
async function syncWorkflowRunState() {
  if (wfSyncing) return;
  const sid = props.terminal.state.activeSessionId;
  if (!sid || !activeIsAgent.value) return;
  wfSyncing = true;
  try {
    const wfPath = workflowPathFromUrl();
    const q = [`sessionId=${encodeURIComponent(sid)}`];
    if (wfPath) q.push(`workflowPath=${encodeURIComponent(wfPath)}`);
    const r = await fetch(`/api/workflow-run-state?${q.join('&')}`).then((x) => x.json());
    if (r && r.runState && typeof r.runState === 'object') {
      const rs = r.runState as WorkflowJobRunState;
      const pathBase = workflowBaseName(wfPath);
      const states: Record<string, WorkflowJobRunState> = {};
      if (rs.workflowId) states[rs.workflowId] = rs;
      if (pathBase) states[pathBase] = rs;
      wfJobStates.value = { ...wfJobStates.value, ...states };
    }
    if (r && r.runSnapshot && typeof r.runSnapshot === 'object') {
      const snap = r.runSnapshot as WfRunSnap;
      if (!snap.sessionId || snap.sessionId === sid) wfApplyPersistedRun(sid, snap);
    }
  } catch { /* ignore */ } finally {
    wfSyncing = false;
  }
}
const wfAdding = ref(false);
async function addWorkflowDir() {
  if (wfAdding.value) return;
  wfAdding.value = true;
  try {
    const pick = await fetch('/api/projects/pick', { method: 'POST' }).then((x) => x.json()).catch(() => ({})) as { path?: string; cancelled?: boolean; error?: string; message?: string };
    if (pick?.error) { alert(t('wfe.add_failed', { msg: String(pick.message || pick.error) })); return; }
    if (pick?.cancelled || !pick?.path) return;
    const r = await fetch('/api/workflows-extra-dirs', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ dir: String(pick.path) }),
    }).then((x) => x.json()).catch(() => ({ error: 'failed' })) as { ok?: boolean; error?: string; dirs?: string[] };
    if (r?.error) { alert(t('wfe.add_failed', { msg: String(r.error) })); return; }
    await loadWorkflows();
    const added = wfDefs.value.find((w) => w.extra);
    if (added) wfKind.value = added.id;
  } finally { wfAdding.value = false; }
}
async function sendToAgent(text: string) {
  const t = text.trim();
  if (!t) return;
  if (agentSid.value && agentActive()) {
    props.terminal.switchTo(agentSid.value);
    // 注意：这里绝不能再次注入 Agent 启动命令（否则会把 opencode 之类的命令敲进输入框）。
    // CLI 尚在启动中时，多等一会儿再写入用户内容。
    setTimeout(() => sendAgentText(t), agentCliReady.value ? 150 : 2200);
    return;
  }
  await startAgent();
  setTimeout(() => sendAgentText(t), 4400);
}
// 接管已有/已恢复的 Agent 会话：同步所选 Agent，并标记 CLI 已就绪，
// 避免刷新后第一次输入因 agentId 不一致而重新 startAgent 注入启动命令。
function bindAdoptedAgent(s: SessionSummary) {
  agentSid.value = s.id;
  agentProjectId.value = s.projectId ?? null;
  const aid = s.agentId || agentId.value;
  agentAtStart.value = aid;
  if (aid && aid !== agentId.value) agentId.value = aid;
  agentStarted.value = true;
  agentCliReady.value = true;
  markAgent(s.id);
}
// 刷新后会话列表已到但尚未自动选中时，按刷新前使用的会话/恢复会话/已有 Agent 会话接管为当前活动会话；
// 避免用户抢先输入时因为没有 activeSessionId 而误新开一个 Agent。
function adoptSessionFromList(sessions: SessionSummary[], allowHistoryPick = true): SessionSummary | null {
  if (!sessions.length) return null;
  const lastSid = getLastComposerSid();
  const last = lastSid ? sessions.find((s) => s.id === lastSid) : null;
  if (last) {
    if (agentSids.value.has(last.id) || isAgentSession(last)) bindAdoptedAgent(last);
    props.terminal.switchTo(last.id);
    return activeSession();
  }
  const adopted = allowHistoryPick
    ? pickRestoredAgent(sessions, latestMessageBySession(msgHistory.messages.value))
    : null;
  if (adopted) {
    for (const id of restoredAgentIds(sessions)) markAgent(id);
    bindAdoptedAgent(adopted);
    props.terminal.switchTo(adopted.id);
    return activeSession();
  }
  const existing = sessions.find((s) => agentSids.value.has(s.id));
  if (existing) {
    bindAdoptedAgent(existing);                         // 重新挂载后绑定回固定 Agent 会话
    props.terminal.switchTo(existing.id);               // 复用已存在的 Agent 会话（项目不同也不自动重建）
    return activeSession();
  }
  return null;
}
// 把输入框内容直接打进「当前上面显示的会话」（opencode / claudecode / cmd 等一律适配）
function sendToActive(text: string) {
  const t = text.trim();
  if (!t) return;
  const sid = props.terminal.state.activeSessionId;
  if (!sid) { sendToAgent(t); return; }   // 没有选中会话：启动 Agent 会话再发送
  sendTerminalLine(t, sid);
}
// 定向发送：sid 明确时直接写入该会话，不受当前活动标签影响；无 sid 时沿用 sendToActive
function sendPromptTo(text: string, sid: string | null) {
  if (!sid) { sendToActive(text); return; }
  sendTerminalLine(text, sid);
}
function compactContext() {
  resetAutoCompact();
  sendToActive('/compact');   // opencode TUI 的上下文压缩命令
}
// 暂停任务：向当前 Agent 会话连发 ESC 打断当前执行（TUI 用 ESC 中止，不依赖 /undo）
function pauseTask() {
  const sid = props.terminal.state.activeSessionId;
  if (!sid || !activeIsAgent.value) return;
  [0, 150, 300].forEach((delay) => {
    setTimeout(() => {
      if (props.terminal.state.activeSessionId !== sid) return;
      props.terminal.input('\x1b', sid);
    }, delay);
  });
}
// 清空上下文：给当前会话发 /clear（opencode 里是 /new 的别名，清空当前会话上下文并开始新会话）
function endTask() {
  resetAutoCompact();
  sendToActive('/clear');
  refreshTerminalView();
}
// /clear 后 TUI 会整屏重画，稍后强制重绘并重新 fit 一次，消除残影/错位（保留已有输出）
function refreshTerminalView() {
  setTimeout(() => {
    if (!term) return;
    manualRefresh();
  }, 400);
}

// —— 自动压缩上下文：默认开启；用户发送超过 30 次后，空闲 10 分钟无接续则自动 /compact ——
const AUTO_COMPACT_SENDS = 30;
const AUTO_COMPACT_IDLE_MS = 10 * 60 * 1000;
const AUTO_COMPACT_KEY = 'devflow-auto-compact';
const sendCount = ref(0);
let autoCompactTimer: ReturnType<typeof setTimeout> | null = null;
function loadAutoCompact(): boolean {
  try { return localStorage.getItem(AUTO_COMPACT_KEY) !== '0'; } catch { return true; }
}
const autoCompactOn = ref(loadAutoCompact());
function setAutoCompact(v: boolean) {
  autoCompactOn.value = v;
  try { localStorage.setItem(AUTO_COMPACT_KEY, v ? '1' : '0'); } catch { /* ignore */ }
  if (!v) resetAutoCompact();
}
function resetAutoCompact() {
  sendCount.value = 0;
  if (autoCompactTimer) { clearTimeout(autoCompactTimer); autoCompactTimer = null; }
}
function notePromptSent() {
  if (!autoCompactOn.value) return;
  sendCount.value += 1;
  if (autoCompactTimer) clearTimeout(autoCompactTimer);
  autoCompactTimer = setTimeout(() => {
    autoCompactTimer = null;
    if (!autoCompactOn.value || !activeIsAgent.value) return;
    if (sendCount.value <= AUTO_COMPACT_SENDS) return;
    compactContext();
  }, AUTO_COMPACT_IDLE_MS);
}
function activeSession(): SessionSummary | null {
  const sid = props.terminal.state.activeSessionId;
  if (!sid) return null;
  return props.terminal.state.sessions.find((s) => s.id === sid) || null;
}
const activeCwd = computed(() => {
  const s = activeSession();
  return (s && s.cwd) || props.projectRoot || '';
});
function normCwd(p: string): string {
  return String(p || '').replace(/\\/g, '/').replace(/\/+$/, '').toLowerCase();
}
function switchToActiveCwd() {
  const path = String(activeCwd.value || '').trim();
  if (!path) return;
  if (normCwd(path) === normCwd(props.projectRoot || '')) return;
  window.dispatchEvent(new CustomEvent('df-open-folder', { detail: { path } }));
}

// 非翻译模式：回车直接把输入框内容送入当前会话
async function submitComposer() {
  const text = composerText.value.trim() || 'ok';
  composerText.value = '';
  // 刷新后 activeSessionId 可能尚未恢复：先接管已有会话，再决定是否发送；
  // 不能因为刷新瞬间没有活动会话就新开一个 Agent。
  let active = activeSession();
  if (!props.terminal.state.activeSessionId) {
    active = adoptSessionFromList(props.terminal.state.sessions, true) || activeSession();
    const remembered = getLastComposerSid();
    if (!active && !props.terminal.state.sessions.length && remembered && props.terminal.state.status !== 'closed') {
      try {
        // 刷新后 WS 可能还在连接/会话列表未到：等列表回来再接管刷新前的会话，
        // 不能因为瞬间没有 activeSessionId 就新开 Agent（CLI 会重新进入）。
        const list = await Promise.race([
          props.terminal.listSessions(),
          new Promise<SessionSummary[]>((resolve) => setTimeout(() => resolve(props.terminal.state.sessions), 3000)),
        ]);
        active = adoptSessionFromList(list, true) || activeSession();
      } catch { /* ignore */ }
    }
  }
  if (needsAgentStart(active, agentSid.value, agentId.value)) {
    await startAgent();
    const target = activeSession();
    if (!target || needsSelectedAgentSession(target, agentId.value)) return;
    void msgHistory.push(text, { sessionId: target.id, tabName: tabLabel(target.id) });
    sendToAgent(text);
    notePromptSent();
    return;
  }
  const sid = active?.id ?? props.terminal.state.activeSessionId;
  void msgHistory.push(text, sid ? { sessionId: sid, tabName: tabLabel(sid) } : {});
  sendToActive(text);
  notePromptSent();
}
function onComposerKey(e: KeyboardEvent) {
  if (e.key !== 'Enter' || e.shiftKey) return;
  e.preventDefault();
  if (translateMode.value) void onLeftEnter();
  else void submitComposer();
}
function onOutKey(e: KeyboardEvent) {
  if (e.key !== 'Enter' || e.shiftKey) return;
  e.preventDefault();
  void sendAction();
}
function onSendClick() {
  if (translateMode.value) void sendAction();
  else void submitComposer();
}
function selectWf(id: string) {
  wfKind.value = id;
  const first = curWf.value.stages[0];
  // 仅切换工作流并更新下方提示词，不替换输入框内容、不触发 Agent；
  // 输入框只在点选具体提示词（chip/阶段）时才替换。
  if (first) activeStage.value = first.id;
}

function init() {
  if (!hostRef.value || term) return;
  term = new Terminal({
    cursorBlink: true, fontSize: 13, fontFamily: 'Consolas, "Courier New", monospace',
    macOptionClickForcesSelection: true,
    // 终端固定深色：CLI/TUI 基本以深色终端为前提，避免浅色界面下出现黑白背景混杂
    theme: termTheme(true),
  });
  fit = new FitAddon();
  term.loadAddon(fit);
  term.open(hostRef.value);
  for (const code of [10, 11, 12]) {
    oscSubs.push(term.parser.registerOscHandler(code, (data: string) => {
      const reply = oscColorReply(code, data, true);
      if (!reply) return false;
      props.terminal.input(reply);
      return true;
    }));
  }
  hostEl = hostRef.value;
  hostEl.addEventListener('mousedown', onHostMouseDownCapture, true);
  hostEl.addEventListener('contextmenu', onHostContextMenu);
  term.attachCustomKeyEventHandler((e: KeyboardEvent) => {
    if (e.type !== 'keydown') return true;
    const key = String(e.key || '').toLowerCase();
    const copyKey = (e.ctrlKey || e.metaKey) && !e.altKey && !e.shiftKey && key === 'c';
    if (copyKey && term?.hasSelection()) {
      e.preventDefault();
      void copySel();
      return false;
    }
    return true;
  });
  fit.fit();
  // 优先 WebGL 渲染器（DOM 渲染器在大块重画/改尺寸后会残留旧行）；不可用或上下文丢失时退回 DOM。
  try {
    webgl = new WebglAddon();
    webgl.onContextLoss(() => {
      webgl?.dispose();
      webgl = null;
      scheduleRepaint(0);
    });
    term.loadAddon(webgl);
  } catch {
    webgl = null;
  }
  resizeObserver = new ResizeObserver(() => {
    requestAnimationFrame(() => onResize());
  });
  resizeObserver.observe(hostRef.value!);
  dataSub = term.onData((d: string) => {
    props.terminal.input(d);
  });
  selSub = term.onSelectionChange(onTermSelectionChange);
  selOverlaySubs.push(term.onScroll(() => updateSelectionOverlay()));
  selOverlaySubs.push(term.onResize(() => updateSelectionOverlay()));
  window.addEventListener('mouseup', onSelectionMouseUp);
  props.terminal.bindIO({
    output: (d) => { term?.write(d, () => scheduleOutputRepaint()); },
    // REPLAY 是服务端序列化的完整屏幕快照：先退出备用屏幕并清空滚动区/屏幕再写入，
    // 避免旧会话（可能停留在备用屏幕）残留或把新画面写进错误的缓冲区。
    replay: (d) => {
      if (!term) return;
      term.write('\x1b[?1049l\x1b[3J');
      term.write(d);
      requestAnimationFrame(() => { onResize(); scheduleRepaint(60); });
    },
  });
  // 中心区用 v-if 切换（如从任务队列/定时任务返回终端）会重建终端并重新绑定 IO；
  // 切走期间已发过的 START/REPLAY 会丢失，重新绑定后必须再请求一次当前会话回放。
  const mountSid = props.terminal.state.activeSessionId;
  if (mountSid && props.terminal.state.status === 'open') props.terminal.switchTo(mountSid);
  watch(() => props.terminal.state.status, (s) => {
    if (s === 'reconnecting') term?.write('\x1b[33m' + t('term.disconnected') + '\x1b[0m\r\n');
  });
  const dims = () => { const d = fit?.proposeDimensions(); return { cols: d?.cols || 80, rows: d?.rows || 24 }; };
  unsubList = props.terminal.on(S2C.SESSION_LIST, () => {
    if (autoTried || props.terminal.state.activeSessionId) return;
    autoTried = true;
    // 优先立即回到刷新前正在使用的会话（不依赖历史消息加载，避免用户抢先输入时误新开 Agent）
    if (adoptSessionFromList(props.terminal.state.sessions, false)) return;
    // 其余情况先确保历史消息加载完，用「最后一条用户消息」判断用户刚在哪个窗口聊天，
    // 避免多个恢复会话时按创建时间/日志输出误选到另一个窗口。
    void msgHistory.load().then(() => {
      if (props.terminal.state.activeSessionId) return;
      adoptSessionFromList(props.terminal.state.sessions, true);
    });
  });
  unsubCfg = props.terminal.on(S2C.CONFIG_CHANGED, async () => {
    // 配置热更新（含本机刚「设为默认」触发的 fs.watch 广播）：保留当前选择，不能被在读的旧默认值覆盖。
    await loadAgents(true);
    loadWorkflows();
    loadSettings();
  });
}

// 刷新恢复：只给「最近点击的 N 个」会话自动建页签；其余会话仍由历史面板按需打开。
// 服务端本次启动恢复出来的会话（restored）不受最近页签与工作目录限制，直接建页签。
// null = 无历史，不限制。当前活动会话始终建页签（新建/历史打开时由 activeSessionId watcher 兜底）。
const visibleSessionSet = computed(() => (props.visibleSessionIds == null ? null : new Set(props.visibleSessionIds)));
// 会话列表 → 统一页签栏同步（保证顺序：会话在前，文件在后）
const knownSessions = ref<string[]>([]);
watch(() => props.terminal.state.sessions.map((s) => s.id), (ids) => {
  const visible = visibleSessionSet.value;
  const active = props.terminal.state.activeSessionId;
  const restored = new Set(props.terminal.state.sessions.filter((s) => s.restored).map((s) => s.id));
  const background = new Set(props.terminal.state.sessions.filter((s) => s.background).map((s) => s.id));
  for (const id of ids) {
    if (visible && !visible.has(id) && id !== active && !restored.has(id) && !background.has(id)) continue;
    props.center.ensureSession(id, tabLabel(id), sessionState(id), sessionProjectId(id));
  }
  for (const old of knownSessions.value) if (!ids.includes(old)) props.center.removeSession(old);
  knownSessions.value = ids;
  ensureAgentOrder();
}, { immediate: true });

// 页签自定义名加载/变更后，刷新已存在会话页签的显示名（覆盖加载时序差异）
watch(tabNames, () => {
  const visible = visibleSessionSet.value;
  const active = props.terminal.state.activeSessionId;
  for (const s of props.terminal.state.sessions) {
    if (visible && !visible.has(s.id) && s.id !== active) continue;
    props.center.ensureSession(s.id, tabLabel(s.id), s.state || 'running', s.projectId ?? null);
  }
}, { deep: true });

// 激活会话变化 → 中心激活对应会话页签（新建/切换/历史打开时回到终端视图）
// 先 ensureSession 保证被 visibleSessionIds 过滤掉的会话也能拿到正确标题的页签
watch(() => props.terminal.state.activeSessionId, (id) => {
  resetAutoCompact();
  if (id) {
    props.center.ensureSession(id, tabLabel(id), sessionState(id), sessionProjectId(id));
    props.center.activateSession(id, sessionProjectId(id));
  }
});
// 从文件视图切回终端时重排尺寸
watch(isSessionView, (v) => { if (v) requestAnimationFrame(() => onResize()); });

function onResize() {
  if (!term || !fit) return;
  const host = hostRef.value;
  // 页签切到文件/工具时宿主 display:none（v-show），此时 fit 会量出 0 尺寸；
  // 跳过 resize/repaint，避免 PTY 被压成极小尺寸后重排，切回时再按真实尺寸重排。
  if (host && (host.clientWidth === 0 || host.clientHeight === 0)) return;
  fit.fit();
  const d = fit.proposeDimensions();
  if (d) props.terminal.resize(d.cols, d.rows);
  scheduleRepaint();
}
// 输出后的兜底重绘：DOM 渲染器连续输出时会留旧行，按 ~150ms 节流整屏 refresh；
// 终端不在前台（文件/工具页签）时不刷，切回由 isSessionView watcher 触发。
function scheduleOutputRepaint() {
  if (outputRepaintTimer) return;
  outputRepaintTimer = setTimeout(() => {
    outputRepaintTimer = null;
    if (!term || !isSessionView.value) return;
    term.refresh(0, term.rows - 1);
  }, 150);
}
// xterm 的 DOM 渲染器在大块重画/改尺寸后会残留旧行；而 fit 在行列数不变时不会触发重绘。
// 这里在尺寸变化（含拖动左右分隔条）、切换会话回放后，layout 稳定（双 rAF）后强制整屏 refresh 一次，消除残影。
function scheduleRepaint(delay = 80) {
  if (repaintTimer) { clearTimeout(repaintTimer); repaintTimer = null; }
  if (repaintRaf) { cancelAnimationFrame(repaintRaf); repaintRaf = 0; }
  repaintTimer = setTimeout(() => {
    repaintTimer = null;
    repaintRaf = requestAnimationFrame(() => {
      repaintRaf = requestAnimationFrame(() => {
        repaintRaf = 0;
        if (term) term.refresh(0, term.rows - 1);
      });
    });
  }, delay);
}
// 手动兜底刷新：重新 fit 到当前尺寸并整屏重绘（右上角「↻」按钮 / 快捷键 / 布局稳定后调用）
function manualRefresh() {
  onResize();
  scheduleRepaint(0);
}
// 快捷键 Ctrl+Alt+R：手动整屏重绘当前终端（不影响会话内容）
function onRefreshKey(e: KeyboardEvent) {
  if (e.ctrlKey && e.altKey && !e.shiftKey && e.key.toLowerCase() === 'r') {
    e.preventDefault();
    manualRefresh();
  }
}
// 选区高亮改为自绘（按左右分栏逐行截断），原生选区背景设透明避免整行横跨到右侧提示栏。
const SELECTION_COLOR_DARK = '#c9a22799';

const IS_MAC = /Mac/i.test(navigator.platform || navigator.userAgent);

type ReplayMouseOptions = { forceSelect?: boolean; buttons?: number; detail?: number };

function replayMouseEvent(type: 'mousedown' | 'mouseup' | 'mousemove', src: MouseEvent, target: EventTarget, opts: ReplayMouseOptions = {}) {
  target.dispatchEvent(new MouseEvent(type, {
    bubbles: true, cancelable: true, view: window,
    clientX: src.clientX, clientY: src.clientY,
    screenX: src.screenX, screenY: src.screenY,
    button: src.button, buttons: opts.buttons ?? 0, detail: opts.detail ?? src.detail,
    shiftKey: opts.forceSelect ? !IS_MAC : src.shiftKey,
    altKey: opts.forceSelect ? IS_MAC : src.altKey,
    ctrlKey: src.ctrlKey, metaKey: src.metaKey,
  }));
}

function startForcedSelection(down: MouseEvent, moveEvent: MouseEvent, xtermEl: HTMLElement) {
  replayMouseEvent('mousedown', down, xtermEl, { forceSelect: true, buttons: 1, detail: 1 });
  replayMouseEvent('mousemove', moveEvent, document, { buttons: 1, detail: 1 });
}

function onHostMouseDownCapture(e: MouseEvent) {
  if (e.button === 2) { rightClickSelection = selectionTextForCopy(); return; }
  if (!e.isTrusted || e.button !== 0) return;
  if (e.shiftKey || e.ctrlKey || e.altKey || e.metaKey) return;
  if (!term?.element || !term.element.contains(e.target as Node)) return;
  if (!term.element.classList.contains('enable-mouse-events')) return;
  const xtermEl = term.element;
  const down = e;
  const startX = e.clientX;
  const startY = e.clientY;
  let selecting = false;
  e.preventDefault();
  e.stopPropagation();
  term.focus();
  selPressCleanup?.();
  const cleanup = () => {
    window.removeEventListener('mousemove', move, true);
    window.removeEventListener('mouseup', up, true);
    window.removeEventListener('blur', cleanup);
    if (selPressCleanup === cleanup) selPressCleanup = null;
  };
  const move = (ev: MouseEvent) => {
    if (ev.buttons === 0) { cleanup(); return; }
    if (selecting || ev.buttons !== 1) return;
    if (Math.abs(ev.clientX - startX) <= 4 && Math.abs(ev.clientY - startY) <= 4) return;
    selecting = true;
    startForcedSelection(down, ev, xtermEl);
  };
  const up = (ev: MouseEvent) => {
    cleanup();
    if (selecting) return;
    replayMouseEvent('mousedown', down, xtermEl, { buttons: 1 });
    replayMouseEvent('mouseup', ev, xtermEl, { buttons: 0 });
  };
  if (down.detail >= 2) {
    selecting = true;
    replayMouseEvent('mousedown', down, xtermEl, { forceSelect: true, buttons: 1 });
  }
  selPressCleanup = cleanup;
  window.addEventListener('mousemove', move, true);
  window.addEventListener('mouseup', up, true);
  window.addEventListener('blur', cleanup);
}

function detectPaneGutterForScreen(): PaneGutter | null {
  if (!term) return null;
  const buffer = term.buffer.active;
  const cols = term.cols;
  const rows: boolean[][] = [];
  for (let r = 0; r < term.rows; r++) {
    const line = buffer.getLine(buffer.viewportY + r);
    const row = new Array<boolean>(cols).fill(false);
    if (line) {
      for (let c = 0; c < cols; c++) {
        const cell = line.getCell(c);
        if (!cell) continue;
        const width = cell.getWidth();
        const chars = cell.getChars();
        if (width === 0 || (chars !== '' && chars !== ' ' && chars !== '\u00a0')) row[c] = true;
      }
    }
    rows.push(row);
  }
  return findPaneGutter(cols, rows);
}

function currentSelectionRange(): { start: { x: number; y: number }; end: { x: number; y: number } } | null {
  const model = (term as any)?._core?._selectionService?._model as {
    finalSelectionStart?: [number, number];
    finalSelectionEnd?: [number, number];
  } | undefined;
  const s = model?.finalSelectionStart;
  const e = model?.finalSelectionEnd;
  if (s && e) return { start: { x: s[0], y: s[1] }, end: { x: e[0], y: e[1] } };
  try {
    const pos = term?.getSelectionPosition();
    return pos ? { start: pos.start, end: pos.end } : null;
  } catch {
    return null;
  }
}

function ensureSelectionOverlay(): HTMLDivElement | null {
  if (selOverlayEl && selOverlayEl.isConnected) return selOverlayEl;
  if (!term?.element) return null;
  const screen = term.element.querySelector('.xterm-screen') as HTMLElement | null;
  if (!screen) return null;
  const el = selOverlayEl || document.createElement('div');
  el.className = 'term-sel-overlay';
  el.style.position = 'absolute';
  el.style.left = '0';
  el.style.top = '0';
  el.style.right = '0';
  el.style.bottom = '0';
  el.style.pointerEvents = 'none';
  el.style.zIndex = '4';
  screen.appendChild(el);
  selOverlayEl = el;
  return el;
}

function updateSelectionOverlay() {
  if (!term) return;
  const overlay = ensureSelectionOverlay();
  if (!overlay) return;
  const pos = term.hasSelection() ? currentSelectionRange() : null;
  if (!pos) { overlay.replaceChildren(); return; }
  const right = overlay.parentElement;
  if (!right) return;
  const cols = term.cols;
  const rows = term.rows;
  const cellW = right.clientWidth / cols;
  const cellH = right.clientHeight / rows;
  if (!(cellW > 0) || !(cellH > 0)) return;
  const gutter = detectPaneGutterForScreen();
  const spans = selectionRowSpans(pos, gutter, cols);
  const viewportY = term.buffer.active.viewportY;
  const color = SELECTION_COLOR_DARK;
  const frag = document.createDocumentFragment();
  for (const span of spans) {
    const row = span.row - viewportY;
    if (row < 0 || row >= rows) continue;
    const width = (span.to - span.from) * cellW;
    if (width <= 0) continue;
    const d = document.createElement('div');
    d.style.position = 'absolute';
    d.style.left = `${span.from * cellW}px`;
    d.style.top = `${row * cellH}px`;
    d.style.width = `${width}px`;
    d.style.height = `${cellH}px`;
    d.style.background = color;
    frag.appendChild(d);
  }
  overlay.replaceChildren(frag);
}

function selectionTextForCopy(): string {
  if (!term) return '';
  const fallback = term.getSelection();
  if (!fallback) return '';
  const eol = /Win/i.test(navigator.platform || navigator.userAgent) ? '\r\n' : '\n';
  const pos = currentSelectionRange();
  const gutter = pos ? detectPaneGutterForScreen() : null;
  if (!pos || !gutter) {
    return joinCopyRows(fallback.split(/\r?\n/).map((text) => ({ text })), eol);
  }
  const buffer = term.buffer.active;
  const spans = rowSpansForCopy(pos, gutter);
  const rows = spans.map((span) => {
    const line = buffer.getLine(span.row);
    return { text: line ? line.translateToString(true, span.from, span.to) : '', isWrapped: !!line?.isWrapped };
  });
  return joinCopyRows(rows, eol);
}

function showCopiedHint() {
  copiedSel.value = true;
  if (copySelTimer) clearTimeout(copySelTimer);
  copySelTimer = setTimeout(() => {
    copiedSel.value = false;
    copySelTimer = null;
  }, 1500);
}

async function copySelection(text: string): Promise<boolean> {
  if (!text) return false;
  const ok = await copyText(text);
  if (ok) showCopiedHint();
  return ok;
}

function clearAutoCopy() {
  if (autoCopyTimer) {
    clearTimeout(autoCopyTimer);
    autoCopyTimer = null;
  }
}

function flushAutoCopy() {
  clearAutoCopy();
  const text = selectionTextForCopy();
  if (!text.trim() || text === lastAutoCopiedText) return;
  lastAutoCopiedText = text;
  void copySelection(text).then((ok) => {
    if (!ok && lastAutoCopiedText === text) lastAutoCopiedText = '';
  });
}

function onTermSelectionChange() {
  updateSelectionOverlay();
  const text = selectionTextForCopy();
  if (!text.trim()) {
    lastAutoCopiedText = '';
    clearAutoCopy();
    return;
  }
  if (text === lastAutoCopiedText) return;
  clearAutoCopy();
  autoCopyTimer = setTimeout(() => {
    autoCopyTimer = null;
    flushAutoCopy();
  }, 160);
}

function onSelectionMouseUp() {
  updateSelectionOverlay();
  flushAutoCopy();
}

function onHostContextMenu(e: MouseEvent) {
  e.preventDefault();
  const text = term?.getSelection() ? selectionTextForCopy() : rightClickSelection;
  rightClickSelection = '';
  if (!text) return;
  lastAutoCopiedText = text;
  void copySelection(text);
}

async function copySel() {
  const text = selectionTextForCopy();
  if (!text) return;
  lastAutoCopiedText = text;
  const ok = await copySelection(text);
  if (!ok) lastAutoCopiedText = '';
}
function onTabClick(id: string) {
  const t = props.center.tabs.value.find((x) => x.id === id);
  if (!t) return;
  if (t.kind === 'session' && t.id.startsWith('s:')) {
    const sid = t.id.slice(2);
    props.center.activateSession(sid, sessionProjectId(sid));  // 直接激活中心页签（避免 activeSessionId 未变导致 watcher 不触发）
    props.terminal.switchTo(sid);
  } else {
    props.center.activateFileTab(id);
  }
}
function onTabClose(id: string, ev: Event) {
  ev.stopPropagation();
  const tab = props.center.tabs.value.find((x) => x.id === id);
  if (!tab) return;
  if (tab.kind === 'session' && tab.id.startsWith('s:')) {
    const sid = tab.id.slice(2);
    props.terminal.killSession(sid);   // 关闭会话需确认弹窗
  } else {
    props.center.closeById(id);
  }
}
const tabMenu = ref<{ x: number; y: number; tabId: string } | null>(null);
function onTabContextMenu(e: MouseEvent, tabId: string) {
  e.preventDefault();
  e.stopPropagation();
  const x = Math.min(Math.max(4, e.clientX), Math.max(4, window.innerWidth - 180));
  const y = Math.min(Math.max(4, e.clientY), Math.max(4, window.innerHeight - 48));
  tabMenu.value = { x, y, tabId };
}
function closeTabMenu() { tabMenu.value = null; }
function closeOtherTabs() {
  const menu = tabMenu.value;
  tabMenu.value = null;
  if (!menu) return;
  const keep = menu.tabId;
  const others = props.center.tabs.value.filter((t) => t.id !== keep);
  for (const tab of others) {
    if (tab.kind === 'session' && tab.id.startsWith('s:')) {
      const sid = tab.id.slice(2);
      props.terminal.killSession(sid);
      props.center.removeSession(sid);
    } else {
      props.center.closeById(tab.id);
    }
  }
  const kept = props.center.tabs.value.find((t) => t.id === keep);
  if (kept) onTabClick(keep);
}

watch([agentId, agents, wfKind], saveCfg, { deep: true });
// Agent 名称/启动命令/启动参数变化时同步保存到活动配置 devflow.xml（不含检测结果 autoFlag，避免回环）
watch(
  () => agents.value.map((a) => `${a.id}|${a.name}|${a.cmd}|${a.launchArgs || ''}`).join('\n'),
  () => scheduleSaveAgents(),
);

watch(settingsOpen, (open, was) => {
  if (open) void loadSkillsStatus();
  if (was && !open) {
    // 关闭设置面板时确认勾选状态：勾选才联网，之后不再反复确认。
    if (!upgradeAsked.value) confirmUpgradeChoice();
    firstRunHint.value = false;
    startupHint.value = false;
    window.dispatchEvent(new Event('df-settings-closed'));
  }
});
async function setDefaultAgent(id: string) {
  const prev = agentId.value;
  agentId.value = id;                    // 本机当前项目即时生效
  try {
    const res = await fetch('/api/agents/default', {
      method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ id }),
    });
    if (!res.ok) throw new Error(`HTTP ${res.status}`);
    defaultAgentId.value = id;
    firstRunHint.value = false;
  } catch (e: any) {
    agentId.value = prev;                // 写服务端失败：回到原来的选择，避免界面显示未生效的默认
    alert(t('term.agent_set_default_failed', { msg: e?.message || e }));
  }
}

onMounted(async () => {
  props.center.scopeProjectId.value = props.projectId ?? null;
  init();
  window.addEventListener('resize', onResize);
  window.addEventListener('df-layout-settled', manualRefresh);
  window.addEventListener('keydown', onRefreshKey);
  window.addEventListener('df-open-agent-settings', onOpenSettings);
  window.addEventListener('df-fill-composer', onFillComposer);
  window.addEventListener('df-workflow-context', onWorkflowContext);
  const fp = await nodeFp();
  cfgKey = `devflow-agent-cfg-${fp}`;
  agentSidsKey = `devflow-agent-sids-${fp}`;
  tabNamesKey = `devflow-tab-names-${fp}`;
  tabDescsKey = `devflow-tab-descs-${fp}`;
  loadAgentSids();
  void loadComposerPrefs();
  void loadStartupPrefs();
  void fetchUpgradeDir();
  loadTabNames();
  msgHistory.setNames(tabNames.value);   // 回灌会话自定义名，供左侧「全部会话」树展示
  loadTabDescs();
  await loadAgents();
  loadCfg();           // 已保存的选择优先覆盖 API 默认
  syncSelectedAgentFromActive();
  cfgLoaded = true;
  loadWorkflows();
  loadComposerH();
  wfPollTimer = setInterval(() => { void syncWorkflowRunState(); }, 3000);
});
onBeforeUnmount(() => {
  stopNewConfirmTimer();
  setComposerDraft(draftSid, composerText.value);
  window.removeEventListener('resize', onResize);
  window.removeEventListener('df-layout-settled', manualRefresh);
  window.removeEventListener('keydown', onRefreshKey);
  resizeObserver?.disconnect();
  resizeObserver = null;
  window.removeEventListener('df-open-agent-settings', onOpenSettings);
  window.removeEventListener('df-fill-composer', onFillComposer);
  window.removeEventListener('df-workflow-context', onWorkflowContext);
  if (autoCompactTimer) { clearTimeout(autoCompactTimer); autoCompactTimer = null; }
  if (wfPollTimer) { clearInterval(wfPollTimer); wfPollTimer = null; }
  stopMemoryPolling();
  if (copySelTimer) { clearTimeout(copySelTimer); copySelTimer = null; }
  if (autoCopyTimer) { clearTimeout(autoCopyTimer); autoCopyTimer = null; }
  window.removeEventListener('mouseup', onSelectionMouseUp);
  if (repaintTimer) { clearTimeout(repaintTimer); repaintTimer = null; }
  if (repaintRaf) { cancelAnimationFrame(repaintRaf); repaintRaf = 0; }
  if (outputRepaintTimer) { clearTimeout(outputRepaintTimer); outputRepaintTimer = null; }
  for (const u of wfUnsubs) u();
  unsubList?.();
  unsubCfg?.();
  selPressCleanup?.();
  selPressCleanup = null;
  hostEl?.removeEventListener('mousedown', onHostMouseDownCapture, true);
  hostEl?.removeEventListener('contextmenu', onHostContextMenu);
  hostEl = null;
  selSub?.dispose();
  selSub = null;
  for (const s of selOverlaySubs) s.dispose();
  selOverlaySubs = [];
  for (const s of oscSubs) s.dispose();
  oscSubs = [];
  selOverlayEl?.remove();
  selOverlayEl = null;
  dataSub?.dispose();
  webgl?.dispose();
  webgl = null;
  term?.dispose();
  term = null;
});
</script>

<template>
  <div class="center-wrap">

    <div v-if="newConfirmOpen" class="setmask setmask-top" @click.self="cancelNewConfirm">
      <div ref="newConfirmEl" class="newmodal newconfirm" tabindex="-1" @keydown.enter.prevent.stop="confirmNewConfirm" @keydown.esc.prevent.stop="cancelNewConfirm">
        <header class="seth"><span>{{ $t('term.new_confirm_cwd_title') }}</span></header>
        <div class="newconfirm-body">
          <div class="newconfirm-label">{{ $t('term.new_confirm_cwd_label') }}</div>
          <div class="newconfirm-cwd">{{ newConfirmCwd || '—' }}</div>
          <div class="newconfirm-count">{{ $t('term.new_confirm_cwd_countdown', { n: newConfirmCountdown }) }}</div>
        </div>
        <div class="newconfirm-foot">
          <button type="button" class="newconfirm-cancel" @click="cancelNewConfirm">{{ $t('term.new_confirm_cancel') }}</button>
          <button type="button" class="newok newconfirm-ok" @click="confirmNewConfirm">{{ $t('term.new_confirm_enter') }}</button>
        </div>
      </div>
    </div>
    <div v-if="newOpen" class="setmask" @click.self="closeNew">
      <div class="newmodal" @keydown.up.prevent="moveNew(-1)" @keydown.down.prevent="moveNew(1)">
        <header class="seth"><span>{{ newAgentOnly ? $t('welcome.new_agent') : $t('term.new_session') }}</span><button class="setx" @click="closeNew">×</button></header>
        <div class="newlist">
          <button v-for="c in newChoices" :key="c.id" class="newitem" :class="{ on: newSelected === c.id }" @click="pickNew(c.id)">
            <span class="ni-label">{{ c.label }}</span>
            <span class="ni-cmd">{{ c.cmd || $t('term.default_shell') }}</span>
          </button>
        </div>
        <div class="newdir">
          <span class="newdir-label">{{ $t('term.cwd_label') }}</span>
          <div class="newdir-row">
            <input v-model="newCwd" class="newdir-input" :title="newCwd" :placeholder="$t('term.cwd_label')" />
            <button type="button" class="newdir-pick" @click="pickNewCwd">{{ $t('top.choose') }}</button>
          </div>
        </div>
        <div class="newname">
          <div class="newname-row">
            <input ref="newNameEl" v-model="newName" class="newname-input" autofocus :placeholder="$t('term.new_task_name')" @keyup.enter="createNew(newSelected)" />
          </div>
          <div v-if="newNameError" class="newname-err">{{ newNameError }}</div>
          <div v-else class="newname-hint">{{ $t('term.new_task_name_hint') }}</div>
        </div>
        <div class="newfoot">
          <button type="button" class="newok" @click="createNew(newSelected)">{{ $t('term.new_confirm') }}</button>
        </div>
      </div>
    </div>
    <div v-if="settingsOpen" class="setmask" @click.self="settingsOpen = false">
      <div class="setmodal">
        <header class="seth">
          <span>{{ $t('term.settings') }}</span>
          <button class="setx" @click="settingsOpen = false">×</button>
        </header>
        <div class="setmain">
          <nav class="setnav">
            <button type="button" :class="{ on: settingsTab === 'general' }" @click="settingsTab = 'general'">{{ $t('term.settings') }}</button>
            <button type="button" :class="{ on: settingsTab === 'active' }" @click="settingsTab = 'active'">{{ $t('term.active_tab') }}<template v-if="activeAgents.length"> ({{ activeAgents.length }})</template></button>
            <button type="button" :class="{ on: settingsTab === 'cleanup' }" @click="settingsTab = 'cleanup'">{{ $t('term.cleanup_tab') }}</button>
            <button type="button" :class="{ on: settingsTab === 'about' }" @click="settingsTab = 'about'">{{ $t('term.about.tab') }}</button>
          </nav>
          <div class="setbody">
          <template v-if="settingsTab === 'general'">
          <div ref="agentSecRef" class="setsec">
            <div class="settitle">{{ $t('term.agent_list') }} <button class="ghostcfg" @click="addAgent">{{ $t('term.add') }}</button></div>
            <div v-if="firstRunHint" class="cfghint warn">{{ $t('term.agent_first_run_hint') }}</div>
            <div v-for="a in agents" :key="a.id" class="agentcfg">
              <div class="agentrow">
                <input v-model="a.name" class="ainput aname" :placeholder="$t('term.name')" />
                <input v-model="a.cmd" class="ainput acmd" :placeholder="$t('term.agent_cmd_placeholder')" />
                <button class="ghostcfg setbtn" :class="{ on: a.id === defaultAgentId }" :disabled="a.id === defaultAgentId" @click="setDefaultAgent(a.id)">{{ a.id === defaultAgentId ? $t('term.is_default') : $t('term.set_default') }}</button>
                <button class="ghostcfg delbtn" :disabled="agents.length <= 1" @click="removeAgent(a.id)">{{ $t('term.delete') }}</button>
              </div>
              <div class="agentrow agentargsrow">
                <input v-model="a.launchArgs" class="ainput aargs" :placeholder="a.autoFlag || $t('term.agent_launch_args_auto')" :title="$t('term.agent_launch_args_hint')" />
                <span class="agentpreview" :title="$t('term.agent_launch_preview', { cmd: launchPreview(a) })">{{ $t('term.agent_launch_preview', { cmd: launchPreview(a) || '—' }) }}</span>
              </div>
            </div>
            <div class="cfghint">{{ $t('term.agent_hint') }}</div>
            <div class="cfghint">{{ $t('term.agent_launch_args_hint') }}</div>
          </div>
          <div class="setsec">
            <div class="settitle">{{ $t('term.service') }}</div>
            <div class="cfgrow"><span>{{ $t('term.port') }}</span><input v-model.number="serverPort" type="number" min="1" max="65535" placeholder="22222" @keyup.enter="confirmSettings" /><button class="ghostcfg" :disabled="!canRestart(portState) || restarting" @click="restartBackend">{{ $t('term.port_restart') }}</button></div>
            <div v-if="!canRestart(portState)" class="cfghint">{{ $t(restartHintKey(portState)) }}</div>
            <div v-if="portMsg" class="cfghint warn">{{ portMsg }}</div>
            <div v-if="restartMsg" class="cfghint warn">{{ restartMsg }}</div>
            <div class="cfghint">{{ $t('term.service_hint') }}</div>
          </div>
          <div ref="upgradeSecRef" class="setsec">
            <div class="settitle">{{ $t('term.startup_bg') }}</div>
            <div class="chkrow-group">
              <label v-if="startupAvailable" class="chkrow">
                <input type="checkbox" :checked="hideServerBg" @change="setHideServerBg(($event.target as HTMLInputElement).checked)" />
                <span>{{ $t('term.startup_hide_label') }}</span>
              </label>
              <label class="chkrow">
                <input type="checkbox" :checked="autoCheckUpgrade" @change="onToggleAutoUpgrade(($event.target as HTMLInputElement).checked)" />
                <span>{{ $t('term.upgrade_auto') }}</span>
              </label>
            </div>
            <div v-if="startupAvailable" class="cfghint">{{ $t('term.startup_hide_hint') }}</div>
            <div class="cfghint">{{ $t('term.upgrade_auto_hint') }}</div>
            <div v-if="startupMsg" class="cfghint warn">{{ startupMsg }}</div>
          </div>
          <div class="setsec">
            <div class="settitle">{{ $t('term.auto_compact') }}</div>
            <label class="chkrow">
              <input type="checkbox" :checked="autoCompactOn" @change="setAutoCompact(($event.target as HTMLInputElement).checked)" />
              <span>{{ $t('term.auto_compact_hint') }}</span>
            </label>
          </div>
          <div class="setsec">
            <div class="settitle">{{ $t('term.restore_tabs') }}</div>
            <div class="cfgrow">
              <span>{{ $t('term.restore_tabs_label') }}</span>
              <input v-model.number="restoreTabsCount" type="number" min="1" :max="MAX_RESTORE_TABS" @change="saveRestoreTabsCount" />
            </div>
            <div class="cfghint">{{ $t('term.restore_tabs_hint') }}</div>
          </div>
          <div class="setsec">
            <div class="settitle">
              {{ $t('skills.settings_title') }}
              <button class="ghostcfg" :disabled="skillsInstalling" @click="installSkillsFromSettings">
                {{ skillsInstalling ? $t('skills.installing') : $t('skills.settings_install') }}
              </button>
            </div>
            <div v-if="!skillsDetected.length" class="cfghint">{{ $t('skills.no_targets') }}</div>
            <div v-else-if="!skillsMissingTargets.length" class="cfghint">{{ $t('skills.install_none') }}</div>
            <div v-else class="cfgrow">
              <span v-for="st in skillsMissingTargets" :key="st.id" class="cfghint">
                {{ $t('skills.target_summary', { name: st.label, count: st.missing.length }) }}
              </span>
            </div>
            <div class="cfghint">{{ $t('skills.settings_hint') }}</div>
            <div v-if="skillsMsg" class="cfghint">{{ skillsMsg }}</div>
          </div>
          </template>
          <template v-else-if="settingsTab === 'active'">
            <div class="setsec">
              <ActiveAgentsTable
                :sessions="activeAgents"
                :memory-by-session="memoryBySession"
                :clearing="clearingAgents"
                @open="openActiveAgent"
                @end="endActiveAgent"
                @cleanup="clearActiveAgents"
              />
            </div>
            <div class="setsec quitsec">
              <div class="quitinfo">
                <div class="quittitle">{{ $t('term.quit_title') }}</div>
                <div class="cfghint">{{ $t('term.quit_hint') }}</div>
              </div>
              <el-button class="quitbtn" type="danger" size="large" :loading="quitting" @click="quitAll">
                {{ quitting ? $t('term.quitting') : $t('term.quit_btn') }}
              </el-button>
            </div>
          </template>
          <template v-else-if="settingsTab === 'cleanup'">
            <div class="cleanwrap">
              <AgentCleanup />
              <div class="clean-block"><DiskCleanTool /></div>
            </div>
          </template>
          <template v-else>
            <div class="setsec">
              <div class="aboutrow"><span class="aboutk">{{ $t('term.about.program_path') }}</span><span class="aboutv link" :title="appDir ? appDir + '\n' + $t('top.path_open_dir') : ''" @click="revealAppDir">{{ appDir || '-' }}</span></div>
              <div class="aboutrow"><span class="aboutk">{{ $t('term.about.version') }}</span><span class="aboutv">{{ appVersion || '-' }}</span></div>
              <div class="aboutrow"><span class="aboutk">{{ $t('term.about.author') }}</span><span class="aboutval">Samuel Tsang</span></div>
              <div class="aboutrow"><span class="aboutk">{{ $t('term.about.software') }}</span><span class="aboutv">{{ $t('term.about.name_value') }}</span></div>
              <div class="aboutrow"><span class="aboutk">{{ $t('term.about.download') }}</span><a class="aboutv link" :href="RELEASES_URL" target="_blank" rel="noopener">{{ $t('term.about.download_desktop') }}</a></div>
              <div class="aboutrow"><span class="aboutk"></span><a class="aboutv link" :href="MOBILE_RELEASES_URL" target="_blank" rel="noopener">{{ $t('term.about.download_mobile') }}</a></div>
            </div>
            <div class="setsec">
              <div class="settitle">{{ $t('upgrade.check') }}</div>
              <div class="aboutrow"><span class="aboutk">{{ $t('upgrade.current') }}</span><span class="aboutv">{{ appVersion || '-' }}</span></div>
              <div class="aboutrow upgdirrow">
                <span class="aboutk">{{ $t('upgrade.local_dir') }}</span>
                <input v-model="upgradeLocalDir" class="ainput upgdirinput" :placeholder="$t('upgrade.local_dir_placeholder')" @keyup.enter="saveUpgradeLocalDir" />
                <button class="upgbtn" :disabled="upgradeDirSaving" @click="browseUpgradeLocalDir">{{ $t('upgrade.browse') }}</button>
                <button class="upgbtn" :disabled="upgradeDirSaving" @click="saveUpgradeLocalDir">{{ upgradeDirSaving ? $t('upgrade.saving') : $t('upgrade.save') }}</button>
              </div>
              <div class="cfghint">{{ $t('upgrade.local_dir_hint') }}</div>
              <div v-if="upgradeDirErr" class="cfghint warn">{{ upgradeDirErr }}</div>
              <div class="aboutrow"><span class="aboutk">{{ $t('upgrade.check_new_version') }}</span><a class="aboutv link" :href="RELEASES_URL" target="_blank" rel="noopener">{{ RELEASES_URL }}</a></div>
              <div class="aboutrow upgcheckrow">
                <button class="upgcheckbtn" @click="openUpdateCheck()">{{ $t('upgrade.check_now') }}</button>
              </div>
            </div>
            <div class="setsec">
              <div class="settitle">{{ $t('term.about.contacts') }}</div>
              <div class="aboutrow"><span class="aboutk">QQ</span><span class="aboutv">914300336</span></div>
              <div class="aboutrow wechat">
                <span class="aboutk">{{ $t('term.about.wechat') }}</span>
                <span class="aboutcol">
                  <span class="aboutv">yes8sir</span>
                  <a class="wxqrlink" href="/wechat.png" target="_blank" rel="noopener" :title="$t('term.about.wechat_qr')">
                    <img class="wxqr" src="/wechat.png" :alt="$t('term.about.wechat_qr')" />
                  </a>
                </span>
              </div>
              <div class="aboutrow"><span class="aboutk">{{ $t('term.about.email') }}</span><a class="aboutv link" href="mailto:samuel.tsang@outlook.com">samuel.tsang@outlook.com</a></div>
            </div>
            <div class="setsec">
              <div class="settitle">{{ $t('term.about.license') }}</div>
              <div class="aboutrow"><span class="aboutk">{{ $t('term.about.feedback') }}</span><a class="aboutv link" href="https://gitee.com/slxxzh12/vscode-ai/issues" target="_blank" rel="noopener">https://gitee.com/slxxzh12/vscode-ai/issues</a></div>
              <pre class="license">{{ $t('term.about.mit') }}</pre>
              <div class="licnote">{{ $t('term.about.note') }}</div>
            </div>
          </template>
          </div>
        </div>
        <footer class="setf">
          <button class="ghostcfg" @click="resetCfg">{{ $t('term.restore_default') }}</button>
          <button class="ago" @click="confirmSettings" :disabled="restarting">{{ restarting ? $t('term.port_restarting') : $t('term.done') }}</button>
        </footer>
      </div>
    </div>
    <el-dialog v-model="overloadOpen" :title="$t('term.active_overload_title')" width="820px" append-to-body @close="closeOverload">
      <div class="cfghint warn">{{ $t('term.active_overload_warning', { count: activeAgents.length }) }}</div>
      <ActiveAgentsTable
        :sessions="activeAgents"
        :memory-by-session="memoryBySession"
        :clearing="clearingAgents"
        @open="openActiveAgent"
                @end="endActiveAgent"
        @cleanup="clearActiveAgents"
      />
      <template #footer>
        <el-button @click="closeOverload">{{ $t('term.active_overload_later') }}</el-button>
      </template>
    </el-dialog>
    <TabRenameDialog v-if="dialogSid"
      :name="dialogName" :description="dialogDesc" :placeholder="dialogPlaceholder"
      @confirm="onTabDialogConfirm" @cancel="onTabDialogCancel" />
    <div class="tabstrip">
      <div class="tab home" :class="{ active: !center.activeId.value }" :title="$t('welcome.home_tab')" @click="onHomeTabClick">
        <span class="file-ic">⌂</span>
        <span class="nm">{{ $t('welcome.home_tab') }}</span>
      </div>
      <div v-for="t in center.visibleTabs.value" :key="t.id" class="tab"
        :class="{ active: center.activeId.value === t.id }" @click="onTabClick(t.id)"
        @contextmenu.prevent="onTabContextMenu($event, t.id)"
        @dblclick="t.kind === 'session' && openTabDialog(t.id)">
        <span v-if="t.kind === 'session'" :class="['dot', sessionState(t.id.slice(2))]" />
        <span v-else-if="t.kind === 'run'" class="file-ic">▶</span>
        <span v-else class="file-ic">▤</span>
        <span class="nm" :title="t.kind === 'file' ? t.path : (tabDisplayLabel(t) + ' — ' + $t('term.tab_rename'))">{{ tabDisplayLabel(t) }}</span>
        <span class="x" @click="onTabClose(t.id, $event)" @dblclick.stop>×</span>
      </div>
      <button class="new" @click="openNew">{{ $t('term.new_session_btn') }}</button>
      <span v-if="terminal.state.status === 'reconnecting'" class="net">{{ $t('app.reconnecting') }}</span>
    </div>
    <div v-if="tabMenu" class="tabmenu-mask" @click="closeTabMenu" @contextmenu.prevent="closeTabMenu">
      <div class="tabmenu" :style="{ left: tabMenu.x + 'px', top: tabMenu.y + 'px' }" @click.stop>
        <button type="button" class="tabmenu-item" data-action="close-other-tabs" @click="closeOtherTabs">{{ $t('term.close_other_tabs') }}</button>
      </div>
    </div>

    <div v-if="showWelcome" class="welcome-layer">
      <WelcomeView :sessions="recentSessions || []" @new-agent="onWelcomeNewAgent" @add-directory="onWelcomeAddDirectory" @open-tool="onWelcomeOpenTool" @open-session="emit('open-session', $event)" @open-all-sessions="emit('open-all-sessions')" @open-message-search="emit('open-message-search')" />
    </div>

    <div v-show="isSessionView" class="term-wrap">
      <div v-if="activeCwd" class="term-cwd">
        <span class="term-cwd-label" :title="$t('term.cwd_switch')" @click="switchToActiveCwd">{{ $t('term.cwd_label') }}</span>
        <span class="term-cwd-path" :title="activeCwd + '\n' + $t('term.cwd_switch')" @click="switchToActiveCwd">{{ activeCwd }}</span>
      </div>
      <div class="term-stage">
        <div class="term-layer" ref="hostRef" />
        <div v-if="copiedSel" class="copytip" role="status" aria-live="polite">{{ $t('term.copied') }}</div>
        <button class="refreshfloat" :title="$t('term.refresh_view')" @mousedown.stop @click="manualRefresh">↻</button>
      </div>
    </div>
    <div v-show="props.center.activeKind.value === 'file'" class="file-layer">
      <FilePreview v-if="activeFile && activeFile.projectId && activeFile.path"
        :key="activeFile.id" :project-id="activeFile.projectId" :path="activeFile.path" :name="activeFile.label"
        :detail-token="detailToken" :detail-path="detailPath"
        :locate-token="locateToken" :locate-path="locatePath" :locate-line="locateLine"
        :locate-query="locateQuery" :locate-case-sensitive="locateCaseSensitive"
        @open-link="onProjectLink" />
    </div>
    <div v-show="props.center.activeKind.value === 'run'" class="run-layer">
      <AiRunView v-if="activeRunId" :key="activeRunId" :run-id="activeRunId" api-root="/api/ai-site" :show-back="false" />
    </div>
    <div v-show="!!activeTool" class="tool-layer">
      <ToolDocPane v-if="activeDocTool" :key="activeDocTool" :tool="activeDocTool" />
      <TextToolBody v-else-if="activeToolName === 'translate'" />
      <Base64Tool v-else-if="activeToolName === 'base64'" />
      <PostmanTool v-else-if="activeToolName === 'postman'" />
      <NavicatTool v-else-if="activeToolName === 'navicat'" />
      <NginxTool v-else-if="activeToolName === 'nginx'" />
    </div>
    <div v-show="!!activeLocal" class="local-layer">
      <template v-if="localIsRoot">
        <DocViewer
          v-if="local.activePath.value"
          :source="localRootSource"
          :path="local.activePath.value"
          :name="localLeafName"
          intercept-links
          @open-link="onLocalLink"
        />
        <div v-else class="local-empty">{{ $t('local.empty') }}</div>
      </template>
      <DocViewer
        v-else-if="localFileSource && localFileEntry"
        :key="localFileEntry.key"
        :source="localFileSource"
        :path="localFileEntry.name"
        :name="localFileEntry.name"
        intercept-links
        @open-link="onLocalLink"
      />
    </div>

    <div v-if="isSessionView" class="composer" :class="{ light: !isDark, min: composerCollapsed }" :style="{ height: (composerCollapsed ? 40 : composerH) + 'px' }">
      <div class="cbar" @mousedown="onComposerDragDown">
        <div v-if="activeIsAgent" class="wfbtns" @mousedown.stop>
          <button v-for="w in wfDefs" :key="w.id" class="wfbtn" :class="{ on: wfKind === w.id }" @click="selectWf(w.id)">{{ w.label }}</button>
        </div>
        <button v-if="activeIsAgent" class="wfbtn edit" :title="$t('wfe.add_title')" :disabled="wfAdding" @mousedown.stop @click="addWorkflowDir"><svg class="ico" viewBox="0 0 24 24" width="12" height="12" aria-hidden="true"><path fill="currentColor" d="M19 13h-6v6h-2v-6H5v-2h6V5h2v6h6v2z"/></svg>{{ $t('wfe.add') }}</button>
        <button v-if="activeIsAgent && wfDefs.length" class="wfbtn edit wfreload" :class="{ busy: wfRefreshing }" :disabled="wfRefreshing" :title="$t('wfe.refresh_from_files_hint')" @mousedown.stop @click="reloadWorkflowsFromFiles"><svg class="ico" viewBox="0 0 24 24" width="12" height="12" aria-hidden="true"><path fill="currentColor" d="M17.65 6.35A7.95 7.95 0 0 0 12 4a8 8 0 1 0 7.73 10h-2.08A6 6 0 1 1 12 6c1.66 0 3.14.69 4.22 1.78L13 11h7V4l-2.35 2.35z"/></svg>{{ $t('wfe.refresh_from_files') }}</button>
        <button v-if="activeIsAgent && wfDefs.length && promptsRoot" class="wfbtn wfpath" :title="promptsRoot + ' — ' + $t('wfe.open_prompts_hint')" @mousedown.stop @click="openPromptsRoot"><svg class="ico" viewBox="0 0 24 24" width="12" height="12" aria-hidden="true"><path fill="currentColor" d="M10 4H4a2 2 0 0 0-2 2v12a2 2 0 0 0 2 2h16a2 2 0 0 0 2-2V8a2 2 0 0 0-2-2h-8l-2-2z"/></svg><span class="wfp">{{ promptsRoot }}</span></button>
        <button class="cmin" :title="composerCollapsed ? $t('term.composer_expand') : $t('term.composer_min')" @mousedown.stop @click="composerMin = !composerMin">{{ composerCollapsed ? '❐' : '—' }}</button>
      </div>
      <template v-if="!composerCollapsed">
        <div v-if="activeIsAgent && !isFlat && stageGroups.length" class="flowbar">
          <template v-for="(g, gi) in stageGroups" :key="gi">
            <div class="fgroup">
              <button
                class="gplay"
                :class="{ stop: groupRunning(g.stages[0].id) }"
                :title="groupRunning(g.stages[0].id) ? $t('wf.group.stop') : $t('wf.group.run')"
                @mousedown.stop
                @click.stop="groupRunning(g.stages[0].id) ? stopGroupRun() : startGroupRun(g.stages[0].id)"
              >{{ groupRunning(g.stages[0].id) ? '■' : '▶' }}</button>
              <span v-if="g.name" class="fglabel">{{ g.name }}</span>
              <template v-for="(s, i) in g.stages" :key="s.id">
                <button class="stage" :class="{ on: activeStage === s.id, running: stageStatus(s) === 'running', done: stageStatus(s) === 'done', error: stageStatus(s) === 'error' }" @click="pickStage(s)">{{ s.label }}<span v-if="stageStatus(s)" class="stic" :class="stageStatus(s)">{{ stageIcon(stageStatus(s)) }}</span></button>
                <span v-if="i < g.stages.length - 1" class="flowline" />
              </template>
            </div>
            <span v-if="gi < stageGroups.length - 1" class="fgap" />
          </template>
        </div>
        <div v-if="activeIsAgent && (isFlat ? flatChips.length : chips.length)" class="chipbar" :title="$t('term.phase_hints')">
          <span class="chips-label">{{ $t('term.prompts') }}</span>
          <button
            v-if="wfDefs.length"
            class="wfbtn wfrun"
            :class="{ stop: wfAllRunning, running: wfAllRunning }"
            :title="wfAllRunning ? $t('term.wfrun.stop') : $t('term.wfrun.run')"
            @mousedown.stop
            @click="wfAllRunning ? stopWorkflowRun() : startWorkflowRun()"
          >{{ wfAllRunning ? '■' : '▶' }} {{ wfAllRunning ? $t('term.wfrun.stop') : $t('term.wfrun.run') }}</button>
          <button
            v-if="wfRun && !wfAllRunning"
            class="wfbtn clearfmt"
            :title="$t('term.clear_format')"
            @mousedown.stop
            @click="clearWorkflowRun"
          >{{ $t('term.clear_format') }}</button>
          <div class="chipstage">
            <template v-if="isFlat">
              <div class="pipeline" ref="pipelineEl">
                <template v-for="(c, i) in flatChips" :key="i">
                  <span class="pipenode" :class="flatChipStatus(c) || 'waiting'" :data-step="flatChipStepId(c)">
                    <button
                      class="chip pchip"
                      :class="[{ on: composerText === c.text }, flatChipStatus(c)]"
                      :title="c.text"
                      @click="onFlatChipClick(c)"
                    >
                      <span class="pnum">{{ i + 1 }}</span>
                      <span class="ptext">{{ chipText(c.text) }}</span>
                      <span v-if="stageIcon(flatChipStatus(c))" class="stic">{{ stageIcon(flatChipStatus(c)) }}</span>
                    </button>
                    <button v-if="flatChipRetryable(c)" class="rback" :title="$t('wf.step.rollback')" @mousedown.stop @click.stop="rollbackStep(flatChipStepId(c))">↺</button>
                    <PromptCollectAddon
                      :text="c.text"
                      editable
                      :workflow-id="curWf.id"
                      :stage-id="c.stageId"
                      :prompt-index="c.promptIndex"
                      @edited="loadWorkflows"
                    />
                  </span>
                  <button
                    v-if="i < flatChips.length - 1"
                    type="button"
                    class="pipearrow"
                    :class="{ lit: flatChipStatus(c) === 'done', clickable: pipeArrowClickable(c) }"
                    :disabled="!pipeArrowClickable(c)"
                    :title="pipeArrowClickable(c) ? $t('term.pipeline.advance') : ''"
                    @mousedown.stop
                    @click.stop="advanceStep(c)"
                  >→</button>
                </template>
              </div>
            </template>
            <template v-else>
              <span v-for="(c, i) in stageChips" :key="i" class="chipwrap">
                <button
                  class="chip"
                  :class="[{ on: composerText === c.text }, chipStatus(c)]"
                  :title="c.text"
                  @click="onChipClick(c)"
                ><span class="cdot" />{{ chipText(c.text) }}<span v-if="stageIcon(chipStatus(c))" class="stic">{{ stageIcon(chipStatus(c)) }}</span></button>
                <button v-if="chipRetryable(c)" class="rback" :title="$t('wf.step.rollback')" @mousedown.stop @click.stop="rollbackStep(chipStepId(c))">↺</button>
                <PromptCollectAddon
                  :text="c.text"
                  editable
                  :workflow-id="curWf.id"
                  :stage-id="activeStageId"
                  :prompt-index="chipPromptIndex(c)"
                  @edited="loadWorkflows"
                />
              </span>
            </template>
          </div>
          <div class="chipextra">
            <button
              v-for="(c, i) in extraChips"
              :key="i"
              class="chip"
              :title="c.text"
              @click="onChipClick(c)"
            ><span class="cdot" />{{ chipText(c.text) }}</button>
          </div>
        </div>
        <div class="cwrap">
          <div class="cinputwrap">
            <textarea
              v-model="composerText"
              class="cinput"
              :placeholder="$t('term.composer_placeholder')"
              @keydown="onComposerKey"
              @paste="onComposerPaste"
            />
            <div class="ctools">
              <input v-if="editingDesc" ref="descInputEl" v-model="descDraft" class="cdsc cdsc-edit"
                :placeholder="$t('term.tab_dialog_desc_ph')" @keydown.enter.prevent="commitDesc"
                @keydown.esc.prevent="cancelDesc" @blur="commitDesc" @mousedown.stop />
              <span v-else-if="activeTabDesc" class="cdsc" :title="activeTabDesc + ' — ' + $t('term.tab_desc_edit')"
                @dblclick.stop="startEditDesc" @mousedown.stop>{{ activeTabDesc }}</span>
              <button class="cbtn" :title="$t('term.pick_file')" @mousedown.stop @click="pickFileForPrompt">{{ $t('term.pick_file') }}</button>
              <button class="cbtn" :disabled="!composerText && !translatedText && !activeStage" :title="$t('term.clear_prompt')" @mousedown.stop @click="clearPrompt">{{ $t('term.clear_prompt') }}</button>
              <button v-if="translateMode" class="cbtn" :disabled="translating || !composerText.trim()" :title="$t('term.translate')" @mousedown.stop @click="translateNow">{{ translating ? $t('term.translating') : $t('term.translate') }}</button>
              <button class="cbtn" :class="{ on: translateMode }" :title="$t('term.translate_toggle')" @mousedown.stop @click="toggleTranslate">{{ $t('term.translate_toggle') }}</button>
            </div>
          </div>
          <div v-if="translateMode" class="cinputwrap">
            <textarea
              v-model="translatedText"
              class="cinput out"
              :placeholder="$t('term.translated_ph')"
              @keydown="onOutKey"
            />
            <div class="cauto">
              <label :title="$t('term.auto_send_hint')">
                <input type="checkbox" v-model="autoSend" />{{ $t('term.auto_send') }}
              </label>
              <span v-if="countdown !== null" class="cnt">{{ $t('term.auto_send_countdown', { n: countdown }) }}</span>
            </div>
            <div v-if="countdown !== null" class="cprog" :style="{ width: ((countdown ?? 0) / 3) * 100 + '%' }" />
          </div>
          <div v-if="activeIsAgent" class="cagentacts">
            <button class="cact compact" :title="$t('term.compact_hint')" @click="compactContext">{{ $t('term.compact') }}</button>
            <button class="cact cancel" :title="$t('term.pause_hint')" @click="pauseTask">{{ $t('term.cancel_exec') }}</button>
            <button class="cact endtask" :title="$t('term.end_task_hint')" @click="endTask">{{ $t('term.end_task') }}</button>
          </div>
          <button class="csend" @click="onSendClick">{{ countdown !== null ? $t('term.send_countdown', { n: countdown }) : $t('common.send') }}</button>
        </div>
      </template>
    </div>
  </div>
  <WorkflowEditor v-if="editorOpen" :session-id="terminal.state.activeSessionId || ''" :project-id="projectId" @close="editorOpen = false" @saved="loadWorkflows" />
</template>

<style scoped>
.center-wrap { display: flex; flex-direction: column; height: 100%; background: var(--bg3); position: relative; }
.agentbar { display: flex; align-items: center; gap: 8px; padding: 0 10px; height: 30px; background: var(--bg1); border-bottom: 1px solid var(--bd2); flex: none; position: relative; }
.alab { color: var(--tx3); font-size: 11px; }
.asel { background: var(--bg4); color: var(--tx); border: 1px solid var(--bd); border-radius: 4px; padding: 1px 6px; font-size: 12px; }
.ago { background: var(--ac); color: var(--onac); border: none; border-radius: 4px; padding: 2px 12px; cursor: pointer; font-size: 12px; font-weight: 600; }
.acfg { background: none; border: 1px solid var(--bd); color: var(--tx2); border-radius: 4px; padding: 1px 8px; cursor: pointer; font-size: 12px; }
.ahint { margin-left: auto; color: var(--tx6); font-size: 11px; }
.composer { position: relative; display: flex; flex-direction: column; gap: 6px; padding: 0 10px 10px; background: var(--bg2); border-top: 1px solid var(--bd2); flex: none; overflow: hidden; box-sizing: border-box; }
.composer.min { padding-bottom: 6px; }
.cbar { flex: none; display: flex; align-items: center; gap: 8px; height: 26px; cursor: row-resize; user-select: none; }
.cbar button, .cbar select { cursor: pointer; }
.clabel { color: var(--tx3); font-size: 11px; }
.cstart { padding: 2px 14px; }
.cbar .gear { margin-left: 4px; }
.cbar .asel { height: 20px; padding: 0 6px; }
.ctools { position: absolute; top: 6px; right: 8px; z-index: 2; display: flex; gap: 6px; }
.ctools .cdsc { flex: 0 1 auto; min-width: 0; max-width: 320px; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; background: color-mix(in srgb, var(--warn2) 16%, transparent); border: 1px solid color-mix(in srgb, var(--warn2) 60%, transparent); color: var(--warn2); border-radius: 6px; padding: 1px 8px; line-height: 18px; font-size: 11px; cursor: text; }
.ctools .cdsc-edit { width: 220px; max-width: 40vw; outline: none; }
.ctools .cdsc-edit:focus { border-color: var(--ac2); box-shadow: 0 0 0 2px color-mix(in srgb, var(--ac2) 22%, transparent); }
.cbtn { background: var(--bg4); border: 1px solid var(--bd); color: var(--tx3); border-radius: 6px; padding: 1px 8px; line-height: 18px; cursor: pointer; font-size: 11px; }
.cbtn:hover:not(:disabled) { border-color: var(--ac2); color: var(--ac2); }
.cbtn:disabled { opacity: .55; cursor: default; }
.cbtn.on { border-color: var(--ac); color: var(--ac2); }
.cmin { margin-left: auto; background: none; border: 1px solid transparent; color: var(--tx2); border-radius: 4px; width: 28px; height: 20px; display: inline-flex; align-items: center; justify-content: center; cursor: pointer; font-size: 13px; }
.cmin:hover { background: color-mix(in srgb, var(--tx1) 14%, transparent); color: var(--tx1); }
.cinput.out { padding-right: 14px; padding-top: 30px; }
.cauto { position: absolute; top: 6px; right: 10px; z-index: 2; display: flex; align-items: center; gap: 10px; font-size: 11px; color: var(--tx3); }
.cauto label { display: inline-flex; align-items: center; gap: 4px; cursor: pointer; }
.cauto input { margin: 0; cursor: pointer; }
.cauto .cnt { color: var(--ac2); }
.cprog { position: absolute; left: 10px; bottom: 4px; height: 2px; background: var(--ac2); border-radius: 2px; transition: width .95s linear; pointer-events: none; }
.wfbtns { display: flex; gap: 0; flex: none; align-items: stretch; border-bottom: 2px solid transparent; }
.wfbtn { background: none; border: none; border-bottom: 2px solid transparent; color: var(--tx3); padding: 2px 12px 3px; cursor: pointer; font-size: 11px; }
.wfbtn:hover { color: var(--tx1); }
.wfbtn.on { color: var(--ac2); border-bottom-color: var(--ac2); font-weight: 700; }
.wfbtn.edit { display: inline-flex; align-items: center; gap: 4px; padding: 2px 9px; color: var(--warn2); border: 1px solid color-mix(in srgb, var(--warn2) 60%, transparent); background: color-mix(in srgb, var(--warn2) 12%, transparent); border-radius: 4px; }
.wfbtn.edit:hover { border-color: var(--warn2); background: color-mix(in srgb, var(--warn2) 22%, transparent); }
.wfbtn.edit .ico { flex: none; }
.wfbtn.wfreload { color: var(--ac2); border-color: color-mix(in srgb, var(--ac2) 60%, transparent); background: color-mix(in srgb, var(--ac2) 12%, transparent); }
.wfbtn.wfreload:hover:not(:disabled) { border-color: var(--ac2); background: color-mix(in srgb, var(--ac2) 22%, transparent); }
.wfbtn.wfreload:disabled { opacity: .6; cursor: default; }
.wfbtn.wfreload.busy .ico { animation: wfspin .8s linear infinite; }
@keyframes wfspin { to { transform: rotate(360deg); } }
.wfbtn.wfpath { display: inline-flex; align-items: center; gap: 4px; max-width: 300px; padding: 2px 8px; border: 1px solid var(--bd); border-radius: 4px; color: var(--tx3); }
.wfbtn.wfpath:hover { color: var(--tx1); border-color: var(--ac2); }
.wfbtn.wfpath .ico { flex: none; }
.wfbtn.wfpath .wfp { overflow: hidden; text-overflow: ellipsis; white-space: nowrap; min-width: 0; }
.flowbar { display: flex; align-items: center; gap: 0; flex: none; flex-wrap: wrap; }
.fgroup { display: flex; align-items: center; gap: 0; border: 1px dashed color-mix(in srgb, var(--tx1) 45%, transparent); border-radius: 12px; padding: 2px 8px 2px 6px; margin: 2px 0; background: color-mix(in srgb, var(--ac) 3%, transparent); }
.fglabel { font-size: 10px; color: var(--tx4); margin-right: 6px; padding: 0 4px; border-right: 1px solid color-mix(in srgb, var(--tx1) 40%, transparent); white-space: nowrap; }
.fgap { width: 14px; flex: none; }
.stage { background: none; border: 1px solid var(--bd); color: var(--tx2); border-radius: 14px; padding: 3px 12px; cursor: pointer; font-size: 12px; }
.stage:hover { border-color: var(--ac2); color: var(--ac2); }
.stage.on { background: var(--ac); border-color: var(--ac); color: var(--onac); }
.flowline { flex: 1; height: 2px; min-width: 10px; background: linear-gradient(90deg, var(--ac2), var(--bd3)); margin: 0 4px; border-radius: 2px; }
.cwrap { position: relative; display: flex; align-items: stretch; gap: 8px; flex: 1; min-height: 0; }
.cinputwrap { position: relative; flex: 1; min-width: 0; display: flex; }
.chipbar { display: flex; align-items: flex-start; gap: 6px; flex: none; }
.chipstage { display: flex; flex-wrap: wrap; align-items: flex-start; gap: 6px; flex: 1; min-width: 0; max-height: 84px; overflow-y: auto; }
.chipextra { display: flex; flex-wrap: wrap; align-items: flex-start; gap: 6px; flex: none; }
.chipextra .chip { padding: 3px 12px; gap: 4px; min-width: 34px; font-size: 13px; line-height: 18px; justify-content: center; }
.chipextra .cdot { width: 5px; height: 5px; margin-top: 6px; }
.chips-label { color: var(--tx3); font-size: 11px; font-weight: 700; flex: none; margin-right: 2px; line-height: 20px; }
.chip { display: inline-flex; align-items: flex-start; gap: 5px; background: none; border: 1px solid var(--bd); color: var(--tx2); border-radius: 12px; padding: 2px 10px; cursor: pointer; font-size: 11px; line-height: 16px; text-align: left; white-space: normal; max-width: 100%; }
.chip:hover { border-color: var(--ac2); color: var(--ac2); }
.chip.on { background: var(--ac); border-color: var(--ac); color: var(--onac); }
.cdot { width: 5px; height: 5px; margin-top: 5px; border-radius: 50%; background: var(--ac2); flex: none; }
.chip.on .cdot { background: var(--onac); }
.cinput { flex: 1; min-width: 0; height: 100%; background: var(--bg4); border: 1px solid var(--bd); color: var(--tx); border-radius: 10px; padding: 30px 180px 10px 14px; font-size: 13px; line-height: 1.6; outline: none; resize: none; font-family: inherit; }
.cinput:focus { border-color: var(--ac2); box-shadow: 0 0 0 2px color-mix(in srgb, var(--ac2) 22%, transparent); }
.cinput::placeholder { color: var(--tx3); }
.csend { background: var(--window-ac, var(--ac)); color: var(--onac); border: none; border-radius: 8px; padding: 0 16px; cursor: pointer; font-size: 13px; font-weight: 600; flex: none; min-width: 96px; }
.cagentacts { display: flex; flex-direction: column; gap: 4px; flex: none; min-width: 68px; }
.cact { flex: 1; min-height: 0; background: none; border: 1px solid var(--bd); color: var(--tx2); border-radius: 8px; padding: 0 8px; cursor: pointer; font-size: 11px; font-weight: 600; }
.cact.compact { flex: 50; border-color: var(--ok); color: var(--ok); }
.cact.compact:hover { background: color-mix(in srgb, var(--ok) 18%, transparent); }
.cact.cancel { flex: 30; border-color: var(--err); color: var(--err); }
.cact.cancel:hover { background: color-mix(in srgb, var(--err) 18%, transparent); }
.cact.endtask { flex: 20; border-color: var(--warn2); color: var(--warn2); }
.cact.endtask:hover { background: color-mix(in srgb, var(--warn2) 18%, transparent); }
.cfgpop { position: absolute; top: calc(100% + 4px); left: 10px; z-index: 60; width: 280px; background: var(--bg1); border: 1px solid var(--bd); border-radius: 6px; box-shadow: 0 8px 26px rgba(0,0,0,.35); padding: 8px 10px; display: flex; flex-direction: column; gap: 6px; }
.cfgrow { display: flex; align-items: center; gap: 8px; font-size: 12px; color: var(--tx2); }
.cfgrow span { width: 62px; flex: none; }
.cfgrow input { flex: 1; min-width: 0; background: var(--bg4); border: 1px solid var(--bd); color: var(--tx); border-radius: 4px; padding: 3px 6px; font-family: Consolas, monospace; font-size: 12px; }
.cfgacts { display: flex; align-items: center; gap: 10px; margin-top: 2px; }
.ghostcfg { background: none; border: 1px solid var(--bd); color: var(--tx2); border-radius: 4px; padding: 2px 10px; cursor: pointer; font-size: 12px; }
.ghostcfg:disabled { opacity: .6; cursor: default; }
.ghostcfg.on:disabled { opacity: 1; background: var(--ac); color: var(--onac); border-color: var(--ac); }
.closecfg { color: var(--tx3); font-size: 12px; cursor: pointer; }
.chkrow { display: flex; align-items: flex-start; gap: 8px; color: var(--tx2); font-size: 12px; line-height: 1.6; }
.chkrow-group { display: flex; align-items: flex-start; gap: 22px; flex-wrap: wrap; }
.chkrow input { margin-top: 2px; cursor: pointer; }
.cfghint { color: var(--tx6); font-size: 11px; }
.cfghint.warn { color: var(--warn2); }
.cfgrow .cfghint { width: auto; flex: 1 1 auto; min-width: 0; white-space: normal; overflow-wrap: anywhere; }

.acfg.gear { flex: none; }
.setmask { position: fixed; inset: 0; background: rgba(0,0,0,.45); z-index: 200; display: flex; align-items: center; justify-content: center; }
.setmodal { width: 1280px; max-width: 98vw; height: 96vh; max-height: 96vh; background: var(--bg1); border: 1px solid var(--bd); border-radius: 8px; box-shadow: 0 16px 48px rgba(0,0,0,.5); display: flex; flex-direction: column; overflow: hidden; }
.seth { display: flex; align-items: center; justify-content: space-between; padding: 10px 14px; background: var(--bg4); color: var(--tx1); font-weight: 700; flex: none; }
.setx { background: none; border: none; color: var(--tx3); font-size: 16px; cursor: pointer; }
.setmain { flex: 1; display: flex; min-height: 0; }
.setnav { width: 168px; flex: none; border-right: 1px solid var(--bd2); padding: 10px 8px; display: flex; flex-direction: column; gap: 4px; background: var(--bg2); }
.setnav button { text-align: left; background: none; border: none; color: var(--tx2); font-size: 13px; padding: 9px 12px; cursor: pointer; border-radius: 6px; white-space: nowrap; }
.setnav button:hover { color: var(--tx1); background: var(--bg3); }
.setnav button.on { background: var(--ac); color: var(--onac); }
.setbody { flex: 1; min-width: 0; padding: 14px 16px; overflow-y: auto; display: flex; flex-direction: column; gap: 16px; }
.setsec { display: flex; flex-direction: column; gap: 6px; }
.quitsec { border: 1px solid var(--err); border-radius: 8px; padding: 14px 16px; background: color-mix(in srgb, var(--err) 6%, transparent); }
.quittitle { font-size: 14px; font-weight: 700; color: var(--err); }
.quitinfo { display: flex; flex-direction: column; gap: 4px; }
.quitbtn { margin-left: auto; }
.cleanwrap { display: flex; flex-direction: column; gap: 10px; }
.clean-block { border: 1px solid var(--bd2); border-radius: 8px; overflow: auto; }
.block-gap { margin-bottom: 10px; }
.aboutval { font-size: 13px; font-weight: 400; color: var(--tx1); white-space: nowrap; word-break: keep-all; }
.aboutrow { display: flex; align-items: center; gap: 10px; font-size: 12px; }
.aboutk { color: var(--tx3); width: 74px; flex: none; }
.aboutv { color: var(--tx1); font-family: ui-monospace, Consolas, monospace; word-break: break-all; }
.aboutv.link { color: var(--ac2); text-decoration: none; cursor: pointer; }
.aboutv.link:hover { text-decoration: underline; }
.upgcheckrow { margin-top: 12px; }
.upgcheckbtn { display: inline-flex; align-items: center; gap: 6px; background: var(--ac); color: var(--onac); border: none; border-radius: 6px; padding: 10px 26px; cursor: pointer; font-size: 14px; font-weight: 700; letter-spacing: .5px; box-shadow: 0 4px 14px rgba(47, 111, 235, .35); transition: filter .15s, box-shadow .15s, transform .15s; }
.upgcheckbtn:hover { filter: brightness(1.08); box-shadow: 0 6px 18px rgba(47, 111, 235, .45); transform: translateY(-1px); }
.upgcheckbtn:active { transform: translateY(0); filter: brightness(.96); }
.upgbtn { background: none; border: 1px solid var(--bd); color: var(--tx2); border-radius: 4px; padding: 4px 12px; cursor: pointer; font-size: 12px; }
.upgbtn:hover { border-color: var(--ac); color: var(--ac); }
.upgbtn:disabled { opacity: .55; cursor: default; }
.upgdirrow { flex-wrap: wrap; }
.upgdirinput { flex: 1; min-width: 180px; }
.wxqrlink { display: inline-block; line-height: 0; }
.aboutrow.wechat { align-items: flex-start; }
.aboutcol { display: flex; flex-direction: column; gap: 6px; align-items: flex-start; min-width: 0; }
.wxqr { width: 104px; height: 104px; border: 1px solid var(--bd); border-radius: 6px; background: #fff; display: block; }
.license { margin: 0; padding: 10px 12px; background: var(--bg3); border: 1px solid var(--bd); border-radius: 6px; color: var(--tx2); font-size: 11px; line-height: 1.6; white-space: pre-wrap; word-break: break-word; max-height: 120px; overflow: auto; }
.licnote { color: var(--warn2); font-size: 12px; line-height: 1.6; }
.settitle { display: flex; align-items: center; justify-content: space-between; font-size: 12px; font-weight: 700; color: var(--tx2); }
.agentcfg { display: flex; flex-direction: column; gap: 4px; margin-bottom: 6px; }
.agentrow { display: flex; align-items: center; gap: 8px; }
.agentrow .ghostcfg { flex: none; }
.agentrow .setbtn { min-width: 76px; }
.agentrow .delbtn { min-width: 48px; }
.agentargsrow { padding-left: 118px; }
.ainput { background: var(--bg4); border: 1px solid var(--bd); color: var(--tx); border-radius: 4px; padding: 4px 8px; font-size: 12px; min-width: 0; }
.aname { width: 110px; flex: none; }
.acmd { flex: 1; font-family: Consolas, monospace; }
.aargs { width: 220px; flex: none; font-family: Consolas, monospace; }
.agentpreview { flex: 1; min-width: 0; font-size: 12px; color: var(--tx2); font-family: Consolas, monospace; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.setf { display: flex; align-items: center; justify-content: flex-end; gap: 10px; padding: 10px 14px; border-top: 1px solid var(--bd2); flex: none; }
.setmask-top { z-index: 210; }
.newmodal { width: 420px; max-width: 92vw; background: var(--bg1); border: 1px solid var(--bd); border-radius: 8px; box-shadow: 0 16px 48px rgba(0,0,0,.5); overflow: hidden; }
.newconfirm { width: 460px; outline: none; }
.newconfirm-body { padding: 14px 14px 6px; }
.newconfirm-label { color: var(--tx3); font-size: 12px; margin-bottom: 6px; }
.newconfirm-cwd { color: var(--err, #e5484d); font-size: 14px; font-weight: 700; word-break: break-all; font-family: ui-monospace, Consolas, monospace; background: color-mix(in srgb, var(--err, #e5484d) 12%, transparent); border: 1px solid color-mix(in srgb, var(--err, #e5484d) 45%, transparent); border-radius: 6px; padding: 10px 12px; }
.newconfirm-count { margin-top: 10px; color: var(--tx3); font-size: 12px; }
.newconfirm-foot { display: flex; justify-content: flex-end; gap: 10px; padding: 10px 14px 14px; }
.newconfirm-cancel { background: none; border: 1px solid var(--bd); color: var(--tx2); border-radius: 6px; padding: 8px 16px; font-size: 13px; cursor: pointer; }
.newconfirm-cancel:hover { border-color: var(--ac); color: var(--ac); }
.newconfirm-foot .newconfirm-ok { width: auto; padding: 8px 20px; }
.newlist { display: flex; flex-direction: column; padding: 8px; gap: 4px; }
.newdir { display: flex; flex-direction: column; gap: 4px; margin: 0 8px 8px; padding: 8px 10px; min-width: 0; border: 1px solid var(--bd); border-radius: 6px; }
.newdir-label { color: var(--tx3); font-size: 11px; flex: none; }
.newdir-row { display: flex; align-items: stretch; gap: 6px; min-width: 0; }
.newdir-input { flex: 1 1 auto; min-width: 0; background: var(--bg4); color: var(--tx1); border: 1px solid var(--bd); border-radius: 6px; padding: 6px 8px; font-size: 13px; font-weight: 600; font-family: ui-monospace, Consolas, monospace; outline: none; }
.newdir-input:focus { border-color: var(--ac2); }
.newdir-pick { flex: none; background: var(--bg4); border: 1px solid var(--bd); color: var(--tx2); border-radius: 6px; padding: 0 10px; font-size: 12px; cursor: pointer; white-space: nowrap; }
.newdir-pick:hover { border-color: var(--ac2); color: var(--ac2); }
.newfoot { padding: 4px 12px 12px; }
.newok { width: 100%; background: var(--ac); color: #fff; border: none; border-radius: 6px; padding: 9px 12px; font-size: 13px; cursor: pointer; }
.newok:hover { filter: brightness(1.08); }
.newitem { display: flex; align-items: center; justify-content: space-between; gap: 10px; background: none; border: 1px solid var(--bd); color: var(--tx1); border-radius: 6px; padding: 8px 12px; cursor: pointer; text-align: left; }
.newitem:hover { border-color: var(--ac2); background: color-mix(in srgb, var(--ac) 8%, transparent); }
.newitem.on { border-color: var(--ac); background: color-mix(in srgb, var(--ac) 16%, transparent); }
.newname { padding: 10px 12px 0; }
.newname-row { display: flex; gap: 8px; }
.newname-input { width: 100%; box-sizing: border-box; background: var(--bg4); color: var(--tx1); border: 1px solid var(--bd); border-radius: 6px; padding: 7px 10px; font-size: 13px; outline: none; }
.newname-row .newname-input { flex: 1 1 auto; width: auto; }
.newname-input:focus { border-color: var(--ac2); }
.genname { flex: 0 0 auto; background: var(--bg4); border: 1px solid var(--bd); color: var(--tx2); border-radius: 6px; padding: 0 10px; font-size: 12px; cursor: pointer; white-space: nowrap; }
.genname:hover { border-color: var(--ac2); color: var(--ac2); }
.newname-hint { margin-top: 6px; color: var(--tx6); font-size: 11px; }
.newname-err { margin-top: 6px; color: var(--err); font-size: 11px; }
.ni-label { font-size: 13px; font-weight: 600; }
.ni-cmd { color: var(--tx6); font-family: Consolas, monospace; font-size: 11px; }
.welcome-layer { position: absolute; inset: 32px 0 0 0; z-index: 4; }
.tabstrip { display: flex; align-items: center; gap: 2px; background: var(--bg2); border-bottom: 1px solid var(--bd); padding: 0 8px; height: 32px; overflow-x: auto; flex: none; }
.tab { display: inline-flex; align-items: center; gap: 6px; background: transparent; border: none; color: var(--tx2); padding: 0 10px; height: 100%; cursor: pointer; border-right: 1px solid var(--bd); flex: none; max-width: 220px; }
.tab.active { background: color-mix(in srgb, var(--ac) 22%, var(--bg1)); color: var(--tx1); }
.tab .nm { overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.tab .dot { width: 7px; height: 7px; border-radius: 50%; flex: none; }
.dot.running { background: var(--ok); }
.dot.exited { background: var(--tx5); }
.file-ic { color: var(--ac2); font-size: 11px; }
.tab .x { color: var(--tx3); padding: 0 3px; }
.tab .x:hover { color: var(--err); }
.tabmenu-mask { position: fixed; inset: 0; z-index: 4000; }
.tabmenu { position: fixed; min-width: 150px; background: var(--bg2); border: 1px solid var(--bd); border-radius: 6px; padding: 4px; box-shadow: 0 8px 24px rgba(0,0,0,.35); }
.tabmenu-item { display: block; width: 100%; text-align: left; background: transparent; border: none; color: var(--tx1); font-size: 12px; padding: 6px 10px; border-radius: 4px; cursor: pointer; }
.tabmenu-item:hover { background: color-mix(in srgb, var(--ac) 22%, transparent); color: var(--ac2); }
.new { background: var(--ac); border: 1px solid var(--ac); color: #fff; font-weight: 700; font-size: 12px; line-height: 1; padding: 5px 12px; border-radius: 6px; cursor: pointer; flex: none; margin-left: 6px; box-shadow: 0 0 0 2px color-mix(in srgb, var(--ac) 30%, transparent); }
.new:hover { background: var(--ac2); border-color: var(--ac2); box-shadow: 0 0 0 2px color-mix(in srgb, var(--ac2) 40%, transparent); }
.net { margin-left: auto; color: var(--warn); flex: none; }
.term-wrap { flex: 1; min-height: 0; position: relative; display: flex; flex-direction: column; }
.term-cwd { flex: none; display: flex; align-items: center; gap: 8px; padding: 4px 14px; border-bottom: 1px solid var(--bd2); background: var(--bg2); color: var(--tx3); font-size: 12px; min-width: 0; }
.term-cwd-label { flex: none; color: var(--tx4); cursor: pointer; }
.term-cwd-label:hover { color: var(--ac2); }
.term-cwd-path { min-width: 0; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; font-family: ui-monospace, SFMono-Regular, Consolas, monospace; color: var(--tx2); cursor: pointer; }
.term-cwd-path:hover { color: var(--ac2); }
.term-stage { flex: 1; min-height: 0; position: relative; display: flex; background: #0e1116; }
.term-layer { flex: 1; padding: 2px 6px; overflow: hidden; min-height: 0; }
.copytip { position: absolute; top: 8px; left: 50%; transform: translateX(-50%); z-index: 4; padding: 2px 10px; line-height: 18px; font-size: 11px; border-radius: 6px; background: color-mix(in srgb, var(--ok) 20%, var(--bg2)); border: 1px solid color-mix(in srgb, var(--ok) 60%, transparent); color: var(--tx1); pointer-events: none; }
.refreshfloat { position: absolute; top: 8px; right: 14px; z-index: 3; width: 24px; background: color-mix(in srgb, var(--bg4) 85%, transparent); border: 1px solid var(--bd); color: var(--tx3); border-radius: 6px; padding: 2px 0; line-height: 18px; font-size: 13px; text-align: center; cursor: pointer; }
.refreshfloat:hover { border-color: var(--ac2); color: var(--ac2); }
.file-layer { flex: 1; min-height: 0; overflow: hidden; }
.run-layer { flex: 1; min-height: 0; overflow: hidden; }
.tool-layer { flex: 1; min-height: 0; overflow: hidden; }
.local-layer { flex: 1; min-height: 0; overflow: hidden; }
.local-empty { height: 100%; display: flex; align-items: center; justify-content: center; color: var(--tx4); font-size: 13px; }
.fgroup .gplay { background: var(--bg4); color: var(--tx2); border: 1px solid var(--bd); border-radius: 4px; padding: 0 5px; cursor: pointer; font-size: 10px; line-height: 16px; }
.fgroup .gplay.stop { color: var(--err); border-color: var(--err); }
.stic { margin-left: 3px; font-size: 10px; }
.stic.done { color: var(--ok); }
.stic.error { color: var(--err); }
.chipwrap { display: inline-flex; align-items: center; gap: 2px; }
.chip.done { border-color: color-mix(in srgb, var(--ok) 60%, transparent); }
.chip.error { border-color: color-mix(in srgb, var(--err) 60%, transparent); }
.chip.done .cdot { background: var(--ok); }
.chip.error .cdot { background: var(--err); }
.rback { background: none; border: none; color: var(--warn2); cursor: pointer; font-size: 11px; padding: 0 2px; }
/* 整条工作流执行按钮 */
.wfbtn.wfrun { display: inline-flex; align-items: center; gap: 4px; margin-left: 4px; color: var(--ok); border: 1px solid color-mix(in srgb, var(--ok) 60%, transparent); background: color-mix(in srgb, var(--ok) 12%, transparent); border-radius: 4px; padding: 2px 9px; }
.wfbtn.wfrun:hover { border-color: var(--ok); background: color-mix(in srgb, var(--ok) 22%, transparent); }
.wfbtn.wfrun.stop { color: var(--err); border-color: color-mix(in srgb, var(--err) 60%, transparent); background: color-mix(in srgb, var(--err) 12%, transparent); }
.wfbtn.wfrun.stop:hover { border-color: var(--err); background: color-mix(in srgb, var(--err) 22%, transparent); }
.chipbar .wfrun { flex: none; align-self: center; margin-left: 0; }
/* 执行按钮旁的「⋯」更多菜单（清除执行状态等收进这里，默认不露出） */
.chipbar .wfmore { flex: none; align-self: center; }
.wfbtn.wfmore-btn { display: inline-flex; align-items: center; justify-content: center; color: var(--tx3); border: 1px solid var(--bd); background: var(--bg4); border-radius: 4px; padding: 2px 8px; line-height: 1; }
.wfbtn.wfmore-btn:hover { color: var(--tx1); border-color: var(--ac2); }
.chipbar .clearfmt { flex: none; align-self: center; }
.wfbtn.clearfmt { display: inline-flex; align-items: center; color: var(--tx3); border: 1px solid var(--bd); background: var(--bg4); border-radius: 4px; padding: 2px 9px; line-height: 1; }
.wfbtn.clearfmt:hover:not(:disabled) { color: var(--tx1); border-color: var(--ac2); }
.wfbtn.clearfmt:disabled { opacity: .5; cursor: default; }
.m-dots { display: inline-block; letter-spacing: 1px; transform: translateY(-2px); }
/* 阶段节点运行/完成状态（分组工作流） */
.stage.running { border-color: var(--ac2); animation: pipenode-pulse 1.1s ease-in-out infinite; }
.stage.done { border-color: color-mix(in srgb, var(--ok) 60%, transparent); }
.stage.error { border-color: color-mix(in srgb, var(--err) 60%, transparent); }
/* 扁平工作流：提示词流水线节点 */
.pipeline { display: flex; flex-wrap: nowrap; align-items: center; gap: 2px; width: 100%; overflow-x: auto; padding: 1px 0; }
.pipeline::-webkit-scrollbar { height: 6px; }
.pipenode { display: inline-flex; align-items: center; gap: 2px; flex: none; }
.pchip { align-items: center; gap: 6px; }
.pnum { display: inline-flex; align-items: center; justify-content: center; min-width: 16px; height: 16px; border-radius: 50%; background: var(--bg4); color: var(--tx4); font-size: 10px; flex: none; }
.pipenode.running .pnum { background: var(--ac2); color: var(--onac); }
.pipenode.done .pnum { background: var(--ok); color: #fff; }
.pipenode.error .pnum { background: var(--err); color: #fff; }
.pipearrow { flex: none; color: var(--tx6); font-size: 12px; padding: 0 2px; transition: color .2s; background: none; border: none; line-height: 1; cursor: default; }
.pipearrow.lit { color: var(--ok); }
.pipearrow.clickable { color: var(--ac2); cursor: pointer; }
.pipearrow.clickable:hover { color: var(--ac1); }
.pipenode.running .pchip { border-color: var(--ac2); animation: pipenode-pulse 1.1s ease-in-out infinite; }
.pipenode.done .pchip { border-color: color-mix(in srgb, var(--ok) 60%, transparent); }
.pipenode.error .pchip { border-color: color-mix(in srgb, var(--err) 60%, transparent); }
@keyframes pipenode-pulse { 0%,100% { box-shadow: 0 0 0 1px color-mix(in srgb, var(--ac2) 25%, transparent); } 50% { box-shadow: 0 0 0 4px color-mix(in srgb, var(--ac2) 45%, transparent); } }
</style>
