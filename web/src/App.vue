<script setup lang="ts">
import { ref, onMounted, onBeforeUnmount, computed, watch, nextTick } from 'vue';
import { useTerminal } from './useTerminal';
import { useProjects } from './useProjects';
import { useCenter } from './useCenter';
import { useMessageHistory } from './useMessageHistory';
import TerminalView from './components/TerminalView.vue';
import HistoryList from './components/HistoryList.vue';
import HistorySearchView from './history-search/HistorySearchView.vue';
import ToolSidebar from './components/ToolSidebar.vue';
import { MINI_TOOLS, type ToolId } from './tools/catalog';
import CodeStats from './components/CodeStats.vue';
import type { ProjectInfo } from '@devflow/shared';
import { S2C } from '@devflow/shared';
import { useTheme } from './theme';
import { useI18n } from './i18n';
import { elementLocale } from './element-locale';
import { ElConfigProvider } from 'element-plus';
import { useServerQuit } from './useServerQuit';
import { parseAgentParam, parseOpenParam, parseSessionParam, parseVoidAgent, parseVoidProject } from './deeplink';
import ProxyHubView from './components/ProxyHubView.vue';
import { useLocalSources } from './local/useLocalSources';
import { useLocalDrop, type LocalDropPayload } from './local/useLocalDrop';
import { MAX_DROP_FILES } from './local/localHandles';
import LocalDropOverlay from './local/LocalDropOverlay.vue';
import LocalSidebar from './local/LocalSidebar.vue';
import { useVersion } from './useVersion';
import { useUpgrade, refreshUpgrade, upgradeBadgeText, upgradeOpenTarget } from './useUpgrade';
import { upgradeAsked } from './upgradePrefs';
import { useSelfUpgrade, upgradeStatusText } from './useSelfUpgrade';
import UpgradeDialog from './components/UpgradeDialog.vue';
import UpgradeSplash from './components/UpgradeSplash.vue';
import VoidLogo from './components/VoidLogo.vue';
import SkillsInstallDialog from './components/SkillsInstallDialog.vue';
import OpencodeInstallDialog from './components/OpencodeInstallDialog.vue';
import { useSkillsInstall } from './useSkillsInstall';
import { useOpencodeInstall } from './useOpencodeInstall';
import { useSessionProjects } from './sessionProjects';
import { fetchWindowState, planRestore, saveWindowState, flushWindowState, toSavedTabs, type HistoryTab, type Rail, type AllStyle } from './windowState';
import { filterMessages, filterSessionsByProject, sessionOfActiveTab, resolveProject } from './msgFilter';
import { openRestoredSession } from './sessionRestore';
import { useLedgerSessions } from './ledgerSessions';
import { pickRecentSessions, type RecentSession } from './recentSessions';
import type { SessionExtra } from './sessionTree';
import { allowedRestoreIds, loadRecentTabs, loadRestoreTabs, pushRecentTab, saveRecentTabs } from './restorePrefs';
import { pendingToolTab, clearPendingToolTab, pendingProxyTab, requestProxyTab, activeProxyTab, requestStartAgentNamed, pendingAgentRun, requestAgentPrompt, requestAgentDraft, requestAgentWorkflow, pendingSettingsTab, clearPendingSettingsTab, requestWorkflowList } from './uiIntents';
import { parseSchedulerPromptFromSearch, requestSchedulerPrompt, SCHEDULER_PROMPT_PARAMS, parseSchedulerEditFromSearch, requestSchedulerEdit, SCHEDULER_EDIT_PARAMS, pendingSchedulerOpen, requestSchedulerOpen, parseSchedulerOpenFromSearch, SCHEDULER_OPEN_PARAMS } from './scheduler/schedulerIntent';
import { CollabS2C } from '@devflow/shared/collab';
import WorkflowAutoRunDialog from './collaboration/WorkflowAutoRunDialog.vue';
import WorkflowPendingNotice from './collaboration/WorkflowPendingNotice.vue';
interface AutoRunJob { workflowId?: string; schedulerTaskId?: string; jobId?: string }
interface AutoRunNotice { taskId?: string; name?: string; workflows?: { id: string; label?: string }[]; jobs?: AutoRunJob[] }
interface PendingWorkflowItem { id?: string; name?: string; content?: string; workflows?: { id: string; label?: string }[] }
interface PendingWorkflowNotice { tasks: PendingWorkflowItem[]; total?: number; daily?: boolean }
import { useNavicatWorkbench } from './tools/navicat/useNavicatWorkbench';
import { shouldOpenInNavicat } from './tools/navicat/sqliteFile';
import { startClientHeartbeat } from './remoteHeartbeat';

const appRef = ref<HTMLDivElement | null>(null);
const termViewRef = ref<InstanceType<typeof TerminalView> | null>(null);

const terminal = useTerminal({});
const center = useCenter();

// —— 拖入本地文件/文件夹：挂载本地来源并开页签 ——
const local = useLocalSources();
function onLocalDrop(p: LocalDropPayload) {
  rail.value = 'explorer';
  if (p.dirHandles.length) {
    const folder = p.dirHandles[0];
    local.mountFolder(folder);
    center.openLocalRoot(folder.name);
    if (p.dirHandles.length > 1) alert(t('local.extra_folders'));
  }
  if (p.fileHandles.length) {
    const { keys, truncated } = local.addFiles(p.fileHandles.map((h) => ({ name: h.name, handle: h, file: null })));
    keys.forEach((key, i) => center.openLocalFile(key, p.fileHandles[i].name));
    if (truncated > 0) alert(t('local.too_many_files', { max: MAX_DROP_FILES }));
  } else if (!p.dirHandles.length && p.files.length) {
    // 非 Chromium 降级：只读打开文件
    const { keys, truncated } = local.addFiles(p.files.map((f) => ({ name: f.name, handle: null, file: f })));
    keys.forEach((key, i) => center.openLocalFile(key, p.files[i].name));
    if (truncated > 0) alert(t('local.too_many_files', { max: MAX_DROP_FILES }));
  }
}
const { dragging: localDragging } = useLocalDrop(onLocalDrop);
const activeLocalRoot = computed(() => center.active.value?.kind === 'local' && center.active.value.id === 'l:root' && !!local.root.value);
// 活动页签是工具时：左侧面板显示该工具的固定树（否则显示历史列表）
const activeToolTab = computed(() => (center.active.value?.kind === 'tool' ? center.active.value : null));
const activeTool = computed(() => activeToolTab.value?.tool as ToolId | undefined);
const projectsApi = useProjects();
const { version: appVersion, loadVersion } = useVersion();
const { upgrade: upgradeInfo, loadUpgrade, clearUpgrade } = useUpgrade();
const {
  status: selfUpgradeStatus, busy: selfUpgradeBusy, error: selfUpgradeError, splash: selfUpgradeSplash, startSelfUpgrade, dismissUpgradeSplash, resumeSelfUpgradeTracking,
} = useSelfUpgrade();
const selfUpgradeProgress = computed(() => (selfUpgradeError.value ? '' : upgradeStatusText(selfUpgradeStatus.value)));
const selfUpgradeErr = computed(() => (selfUpgradeError.value ? t('upgrade.upgrade_failed', { msg: selfUpgradeError.value }) : ''));
const selfUpgradeActive = computed(() => !!selfUpgradeBusy.value || ['downloading', 'extracting', 'restarting', 'waiting'].includes(String(selfUpgradeStatus.value?.state || '')));
const selfUpgradePercent = computed(() => {
  const s = selfUpgradeStatus.value;
  if (s?.state === 'extracting' || s?.state === 'restarting') return 100;
  const pct = Number(s?.percent || 0);
  return Number.isFinite(pct) ? Math.max(0, Math.min(100, Math.round(pct))) : 0;
});
const SELF_UPG_RING_C = 2 * Math.PI * 9;
const selfUpgradeDash = computed(() => SELF_UPG_RING_C * (1 - selfUpgradePercent.value / 100));
const selfUpgradeIndeterminate = computed(() => ['extracting', 'restarting', 'waiting'].includes(String(selfUpgradeStatus.value?.state || '')));
const showUpgrade = ref(false);
const { status: skillsStatus, installing: skillsInstalling, loadSkillsStatus, installMissingSkills } = useSkillsInstall();
const showSkillsInstall = ref(false);
const skillsDialogTargets = computed(() => (skillsStatus.value?.targets || []).filter((t) => t.missing.length > 0));
const { status: opencodeStatus, installing: opencodeInstalling, fetchOpencodeStatus, startOpencodeInstall } = useOpencodeInstall();
const showOpencodeInstall = ref(false);
const opencodeNeedApiKey = ref(false);
const AGENT_SETUP_REMINDED_KEY = 'devflow-agent-setup-reminded';
let opencodePoll: ReturnType<typeof setInterval> | null = null;
function stopOpencodePoll() {
  if (opencodePoll) clearInterval(opencodePoll);
  opencodePoll = null;
}
function startOpencodePoll() {
  stopOpencodePoll();
  opencodePoll = setInterval(() => { void refreshOpencodeStatus(); }, 800);
}
function agentSetupReminded(): boolean {
  try { return localStorage.getItem(AGENT_SETUP_REMINDED_KEY) === '1'; } catch { return false; }
}
function markAgentSetupReminded() {
  try { localStorage.setItem(AGENT_SETUP_REMINDED_KEY, '1'); } catch { /* ignore */ }
}
async function hasAnyLlmKey(): Promise<boolean> {
  try {
    const r = await fetch('/api/llm-admin/status').then((x) => x.json());
    const providers = Array.isArray(r?.providers) ? r.providers : [];
    return providers.some((p: any) => p && p.hasKey);
  } catch { return true; }                          // 查询失败不误报缺 key
}
async function ensureDefaultOpencodeAgent() {
  try {
    await fetch('/api/agents/default', {
      method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ id: 'opencode' }),
    });
  } catch { /* 引导失败不阻塞 */ }
}
async function refreshOpencodeStatus() {
  const s = await fetchOpencodeStatus();
  if (!s || s.download.state !== 'downloading') stopOpencodePoll();
}
async function checkOpencodeInstall() {
  const s = await fetchOpencodeStatus();
  if (!s || !s.supported) return;
  if (s.anyInstalled) return;                        // 本机已有任一默认 Agent：不提示、不自动安装
  const reminded = agentSetupReminded();
  if (s.download.state === 'downloading') {
    if (!reminded) {
      opencodeNeedApiKey.value = !(await hasAnyLlmKey());
      showOpencodeInstall.value = true;
    }
    startOpencodePoll();
    return;
  }
  void ensureDefaultOpencodeAgent();
  if (s.download.state !== 'done') await installOpencodeNow();
  if (!reminded) {
    opencodeNeedApiKey.value = !(await hasAnyLlmKey());
    showOpencodeInstall.value = true;
  }
}
async function installOpencodeNow() {
  const s = await startOpencodeInstall();
  if (s?.download.state === 'downloading') startOpencodePoll();
}
function closeOpencodeInstall() {
  markAgentSetupReminded();
  showOpencodeInstall.value = false;
}
function openLlmFromOpencode() {
  markAgentSetupReminded();
  showOpencodeInstall.value = false;
  requestProxyTab('llm');
}
async function maybeSkillsPopup() {
  if (showOpencodeInstall.value) return;
  const s = await loadSkillsStatus('', true);
  if (s && s.startupPrompt && s.missing > 0) showSkillsInstall.value = true;
}
async function installSkillsNow() {
  const r = await installMissingSkills();
  if (r) showSkillsInstall.value = false;
}
const UPGRADE_POPUP_KEY = 'devflow-upgrade-popup-at';
const UPGRADE_SKIP_KEY = 'devflow-upgrade-skip';
let upgradeTimer: ReturnType<typeof setInterval> | null = null;
let clientHeartbeat: ReturnType<typeof startClientHeartbeat> | null = null;
function openUpgrade() {
  void refreshUpgrade(true);                          // 手动打开强制刷新（不受自动检查开关限制）
  showUpgrade.value = true;
}
function upgradeGo() {
  void refreshUpgrade(true);
  const u = upgradeOpenTarget(upgradeInfo.value);     // releases 页面，始终最新，不固定版本
  window.open(u, '_blank');
  markUpgradePopup();
  showUpgrade.value = false;
}
function upgradeStart() {
  markUpgradePopup();
  showUpgrade.value = false;
  void startSelfUpgrade();
}
function markUpgradePopup() { try { localStorage.setItem(UPGRADE_POPUP_KEY, String(Date.now())); } catch { /* ignore */ } }
function upgradeSnooze() { markUpgradePopup(); showUpgrade.value = false; }
function upgradeClose() { markUpgradePopup(); showUpgrade.value = false; }
function upgradeSkip() { try { localStorage.setItem(UPGRADE_SKIP_KEY, upgradeInfo.value?.latest || ''); } catch { /* ignore */ } showUpgrade.value = false; }
const { theme, toggle } = useTheme();
const { locale, setLocale, t } = useI18n();
function toggleLang() { setLocale(locale.value === 'en' ? 'zh-CN' : 'en'); }
// 关机：与设置页「退出」同一流程——先确认，后端先结束所有 Agent/opencode 再退出服务
const { quitting: shutdownQuitting, quitAll: shutdownAll } = useServerQuit();
// 目录颜色：按项目根目录自动分配并持久化；不同目录优先用不同颜色，用户可改
const DIR_COLORS_STORE = 'devflow-dir-colors';
const COLOR_VALUE: Record<string, string> = {
  red: '#7f1d1d', yellow: '#6b4e0f', blue: '#1e3a8a', green: '#14532d', purple: '#4c1d95',
  teal: '#134e4a', orange: '#7c2d12', pink: '#831843', cyan: '#164e63', lime: '#365314', brown: '#451a03', slate: '#334155',
};
const COLOR_IDS = Object.keys(COLOR_VALUE);
const colorOptions = COLOR_IDS.map((id) => ({ id, key: `top.color.${id}` }));
function hexRgb(hex: string): [number, number, number] {
  const n = parseInt(hex.replace('#', ''), 16);
  return [(n >> 16) & 255, (n >> 8) & 255, n & 255];
}
// 加权 RGB 色差（redmean），用于挑与已有目录颜色差异最大的颜色
function colorDistance(a: string, b: string): number {
  const [r1, g1, b1] = hexRgb(a);
  const [r2, g2, b2] = hexRgb(b);
  const rm = (r1 + r2) / 2;
  const dr = r1 - r2;
  const dg = g1 - g2;
  const db = b1 - b2;
  return Math.sqrt((2 + rm / 256) * dr * dr + 4 * dg * dg + (2 + (255 - rm) / 256) * db * db);
}
function dirColorKey(root: string): string {
  const s = String(root || '').replace(/\\/g, '/').replace(/\/+$/, '');
  return /^[a-zA-Z]:/.test(s) ? s.toLowerCase() : s;
}
function loadDirColors(): Record<string, string> {
  try {
    const raw = localStorage.getItem(DIR_COLORS_STORE);
    const o: unknown = raw ? JSON.parse(raw) : {};
    if (!o || typeof o !== 'object' || Array.isArray(o)) return {};
    const out: Record<string, string> = {};
    for (const [k, v] of Object.entries(o as Record<string, unknown>)) {
      if (typeof v === 'string' && v in COLOR_VALUE) out[k] = v;
    }
    return out;
  } catch { return {}; }
}
const dirColors = ref<Record<string, string>>(loadDirColors());
function saveDirColors() {
  try { localStorage.setItem(DIR_COLORS_STORE, JSON.stringify(dirColors.value)); } catch { /* ignore */ }
}
function assignDirColor(root: string): string {
  const key = dirColorKey(root);
  if (!key) return '';
  const existing = dirColors.value[key];
  if (existing && existing in COLOR_VALUE) return existing;
  const used = new Set(Object.values(dirColors.value));
  // 前三个目录固定先用红、黄、绿，之后在空闲颜色里挑与已用颜色差异最大的
  const firstFree = ['red', 'yellow', 'green'].find((id) => !used.has(id));
  let id = firstFree || '';
  if (!id) {
    const free = COLOR_IDS.filter((c) => !used.has(c));
    const pool = free.length ? free : COLOR_IDS;
    let best = -1;
    for (const cand of pool) {
      const minDist = used.size
        ? Math.min(...[...used].map((u) => colorDistance(COLOR_VALUE[cand], COLOR_VALUE[u])))
        : 0;
      if (minDist > best) { best = minDist; id = cand; }
    }
  }
  dirColors.value = { ...dirColors.value, [key]: id };
  saveDirColors();
  return id;
}
const currentDirColorId = ref('');
const currentDirColor = computed(() => COLOR_VALUE[currentDirColorId.value] || '');
function onDirColorChange(e: Event) {
  const id = (e.target as HTMLSelectElement).value;
  const root = currentProjectInfo.value?.root || '';
  if (!root || !(id in COLOR_VALUE)) return;
  dirColors.value = { ...dirColors.value, [dirColorKey(root)]: id };
  saveDirColors();
  currentDirColorId.value = id;
}
const projects = ref<ProjectInfo[]>([]);
const currentProject = ref<string | null>(null);
const gitBranch = ref('');
const gitBranches = ref<string[]>([]);
const branchSelRef = ref<HTMLSelectElement | null>(null);
const projMenuOpen = ref(false);
const rail = ref<'explorer' | 'stat' | 'proxy'>('explorer');
// 工具页签意图：切到 explorer 并打开对应工具页签（磁贴 / 活动栏图标触发）
watch(pendingToolTab, (id) => {
  if (!id) return;
  rail.value = 'explorer';
  center.openTool(id);
  clearPendingToolTab();
  pushToolHash(id);
}, { immediate: true });
// 合并后的代理页：子页签状态由 activeProxyTab 持有并与 URL hash 同步
watch(pendingProxyTab, (tab) => {
  if (!tab) return;
  activeProxyTab.value = tab;
  rail.value = 'proxy';
}, { immediate: true });
// 磁盘清理磁贴等入口：直接打开设置弹窗的「清理」页签
watch(pendingSettingsTab, (tab) => {
  if (!tab) return;
  clearPendingSettingsTab();
  openAgentSettings(false, tab);
}, { immediate: true });
// 新窗口（新标签/新浏览器窗口）与刷新的区分：sessionStorage 每标签独立，刷新保留、新开为空 → 左侧默认「消息」子页
const NEW_WINDOW = (() => {
  try {
    const k = 'devflow-window-booted';
    if (sessionStorage.getItem(k)) return false;
    sessionStorage.setItem(k, '1');
    return true;
  } catch { return false; }
})();
const historyTab = ref<HistoryTab>('tree');
const messageSearchOpen = ref(false);
const messageSearchTab = ref<'sessions' | 'messages'>('messages');
type StatTab = 'code' | 'docs' | 'docstats' | 'scheduler' | 'channels';
const statTab = ref<StatTab>('scheduler');

// —— URL hash 锚点：页签可刷新直达（#rail 或 #rail/sub）——
const RAILS = ['explorer', 'stat', 'proxy'];
const TOOL_IDS = MINI_TOOLS.map((m) => m.id);
const SIDE_TABS = ['messages', 'files', 'tree'];
const MSGSEARCH_HASH = '#msgsearch';
function parseHashSegs(): string[] {
  try { return decodeURIComponent(window.location.hash.replace(/^#/, '')).split('/').filter(Boolean); }
  catch { return []; }
}
function hashRailOf(): string | null {
  const r = (window.location.hash || '').replace(/^#\/?/, '').split('/')[0];
  if (r === 'jobs' || r === 'scheduler') return 'stat';
  return r && RAILS.includes(r) ? r : null;
}
function isSideTab(v: string | undefined): v is HistoryTab {
  return !!v && (SIDE_TABS as string[]).includes(v);
}
function hashHistoryTabOf(): HistoryTab | null {
  const [r, sub] = parseHashSegs();
  return (r === 'explorer' || r === 'history') && isSideTab(sub) ? sub : null;
}
function hashToolOf(): ToolId | null {
  const [r, sub] = parseHashSegs();
  return r === 'tools' && sub && (TOOL_IDS as string[]).includes(sub) ? (sub as ToolId) : null;
}
function applyHash() {
  const [r, sub] = parseHashSegs();
  if (r === 'msgsearch') {
    messageSearchOpen.value = true;
    return;
  }
  messageSearchOpen.value = false;
  const historyAlias = r === 'history';
  if (r === 'tools') {
    const tool = hashToolOf();
    if (tool === 'nginx') { rail.value = 'proxy'; requestProxyTab('nginx'); return; }
    rail.value = 'explorer';
    if (tool) center.openTool(tool);
    return;
  }
  // 后退/前进到普通目录视图时，若当前仍停在工具页签，关掉它让界面跟随 URL
  if ((r === 'explorer' || historyAlias) && center.active.value?.kind === 'tool') {
    center.closeById(center.active.value.id);
  }
  if (r === 'proxy') {
    rail.value = 'proxy';
    if (sub === 'nginx' || sub === 'static' || sub === 'llm' || sub === 'master' || sub === 'auth' || sub === 'ai') {
      requestProxyTab(sub);
    }
    return;
  }
  // 兼容旧活动栏深链：#ai → 代理页的 AI 子页签
  if (r === 'ai') {
    rail.value = 'proxy';
    requestProxyTab('ai');
    return;
  }
  // 兼容旧协作深链：#contacts/group、#contacts/master → 代理页的 Agent集群 页签
  if (r === 'contacts') {
    rail.value = 'proxy';
    requestProxyTab('master');
    return;
  }
  // 定时任务作为「代码统计」内的顶级页签：兼容旧 #scheduler / #jobs 深链
  if (r === 'scheduler' || r === 'jobs') {
    rail.value = 'stat';
    statTab.value = 'scheduler';
    return;
  }
  if (!r || (!RAILS.includes(r) && !historyAlias)) return;
  if (r === 'stat' && (sub === 'token' || sub === 'group' || sub === 'master')) {
    rail.value = 'proxy';
    requestProxyTab('master');
    return;
  }
  rail.value = (historyAlias ? 'explorer' : r) as typeof rail.value;
  if ((r === 'explorer' || historyAlias) && isSideTab(sub)) historyTab.value = sub;
  // 代码统计内部子页统一落到顶层「代码统计」
  if (r === 'stat') statTab.value = (sub === 'docs' || sub === 'docstats' || sub === 'code' || sub === 'scheduler' || sub === 'channels' ? sub : 'scheduler');
}
function currentHash() {
  if (messageSearchOpen.value) return MSGSEARCH_HASH;
  if (rail.value === 'explorer') {
    const a = center.active.value;
    if (a?.kind === 'tool' && a.tool) return `#tools/${a.tool}`;
    return `#explorer/${historyTab.value}`;
  }
  if (rail.value === 'stat') return `#stat/${statTab.value}`;
  if (rail.value === 'proxy') return `#proxy/${activeProxyTab.value}`;
  return `#${rail.value}`;
}
function syncHash() {
  const next = currentHash();
  if (window.location.hash !== next) {
    window.history.replaceState({}, '', window.location.pathname + window.location.search + next);
  }
}
// 打开工具页签时新增一条历史记录（而非替换当前记录），使浏览器「后退」能回到打开工具前的视图，
// 而不是把当前记录覆盖成工具地址后无路可退。
function pushToolHash(id: string) {
  const next = `#tools/${id}`;
  if (window.location.hash !== next) {
    window.history.pushState({}, '', window.location.pathname + window.location.search + next);
  }
}
watch([rail, historyTab, statTab, activeProxyTab, () => center.activeId.value, messageSearchOpen], syncHash);
watch(pendingSchedulerOpen, (v) => {
  if (!v) return;
  rail.value = 'stat';
  statTab.value = 'scheduler';
});
// 离开「定时任务」页时清掉任务队列的深链筛选参数，避免刷新后又跳回队列。
watch([rail, statTab], ([r, s]) => {
  if (r === 'stat' && s === 'scheduler') return;
  try {
    const u = new URL(window.location.href);
    let dirty = false;
    for (const k of SCHEDULER_OPEN_PARAMS) {
      if (u.searchParams.has(k)) { u.searchParams.delete(k); dirty = true; }
    }
    if (dirty) window.history.replaceState({}, '', `${u.pathname}${u.search}${u.hash}`);
  } catch { /* ignore */ }
});
const workflowAutoRunNotices = ref<AutoRunNotice[]>([]);
const workflowAutoRunNotice = computed(() => workflowAutoRunNotices.value[0] || null);
function onWorkflowAutoRun(payload: any) {
  if (!payload || !Array.isArray(payload.jobs) || !payload.jobs.length) return;
  workflowAutoRunNotices.value.push({
    taskId: String(payload.taskId || ''),
    name: String(payload.name || ''),
    workflows: Array.isArray(payload.workflows) ? payload.workflows : [],
    jobs: payload.jobs,
  });
}
function openWorkflowAutoRunJob(job: AutoRunJob) {
  requestSchedulerOpen({ taskId: job.schedulerTaskId || '', jobId: job.jobId || '', selectOnly: true });
  workflowAutoRunNotices.value.shift();
}
function closeWorkflowAutoRun() {
  workflowAutoRunNotices.value.shift();
}
const WF_REMIND_DATE_KEY = 'devflow-wf-reminded-date';
const workflowPendingNotice = ref<PendingWorkflowNotice | null>(null);
let workflowDailyTimer: ReturnType<typeof setTimeout> | null = null;
function todayKey(): string {
  const d = new Date();
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
}
function showWorkflowPendingNotice(tasks: PendingWorkflowItem[], total: number, daily: boolean) {
  if (!tasks.length) return;
  workflowPendingNotice.value = { tasks, total: total || tasks.length, daily };
}
function onWorkflowPrompt(payload: any) {
  const tasks = Array.isArray(payload?.tasks) ? payload.tasks : [];
  if (!tasks.length) return;
  showWorkflowPendingNotice(tasks, Number(payload?.total) || tasks.length, false);
}
async function maybeShowWorkflowDailyReminder() {
  try {
    const [auto, pending] = await Promise.all([
      fetch('/api/collab/workflow-auto-run').then((x) => (x.ok ? x.json() : {})).catch(() => ({})),
      fetch('/api/collab/workflows/pending').then((x) => (x.ok ? x.json() : {})).catch(() => ({})),
    ]) as [{ enabled?: boolean }, { tasks?: PendingWorkflowItem[] }];
    if (auto && auto.enabled) return;
    const tasks = Array.isArray(pending?.tasks) ? pending.tasks : [];
    if (!tasks.length) return;
    const today = todayKey();
    let last = '';
    try { last = localStorage.getItem(WF_REMIND_DATE_KEY) || ''; } catch { /* ignore */ }
    if (last === today) return;
    try { localStorage.setItem(WF_REMIND_DATE_KEY, today); } catch { /* ignore */ }
    showWorkflowPendingNotice(tasks, tasks.length, true);
  } catch { /* ignore */ }
}
function scheduleWorkflowDailyReminder() {
  if (workflowDailyTimer) clearTimeout(workflowDailyTimer);
  const now = new Date();
  const next = new Date(now.getFullYear(), now.getMonth(), now.getDate() + 1, 0, 0, 5);
  const delay = Math.max(1000, next.getTime() - now.getTime());
  workflowDailyTimer = setTimeout(() => {
    void maybeShowWorkflowDailyReminder();
    scheduleWorkflowDailyReminder();
  }, delay);
}
function openWorkflowPendingList() {
  workflowPendingNotice.value = null;
  rail.value = 'proxy';
  requestProxyTab('master');
  requestWorkflowList();
}
function closeWorkflowPendingNotice() {
  workflowPendingNotice.value = null;
}
const msgHistory = useMessageHistory();

// —— 窗口状态：上次页签/激活页签/左侧栏位/消息筛选 ——
const msgFilter = ref(false);                 // 默认「全部会话」
const msgAllStyle = ref<AllStyle>('flat');   // 「全部会话」的展示样式：flat=平铺（默认），tree=分会话
const { map: sessionProjectMap, load: loadSessionProjects } = useSessionProjects();
const { sessions: ledgerSessions, load: loadLedgerSessions } = useLedgerSessions();
// 历史面板「全部会话」的会话来源：账本（含已关闭）∪ 运行中；历史消息里的会话由 sessionTree 合并
const sessionExtras = computed<SessionExtra[]>(() => {
  const byId = new Map<string, SessionExtra>();
  for (const s of ledgerSessions.value) byId.set(s.id, { id: s.id, name: s.name, updatedAt: s.updatedAt, kind: s.kind, createdAt: s.createdAt, cwd: s.cwd, cwdExists: s.cwdExists });
  for (const s of terminal.state.sessions) if (!byId.has(s.id)) byId.set(s.id, { id: s.id, name: s.name, kind: s.kind, createdAt: s.createdAt, cwd: s.cwd });
  return [...byId.values()];
});
// 会话自定义页签名（由 TerminalView 改名时写入）：覆盖「全部会话」树的节点标签
const sessionNames = computed(() => msgHistory.names.value);
const recentSessions = computed<RecentSession[]>(() => pickRecentSessions(
  ledgerSessions.value,
  terminal.state.sessions,
  24,
  { names: sessionNames.value, messages: msgHistory.messages.value },
));
let windowRestored = false;             // 闸门：恢复完成前不写盘（避免空状态覆盖存档）
let deepLinkOpened = false;             // ?open= 深链已打开文件：优先于存档的 activeTab
let bootTabOrder: string[] = [];        // 存档的页签顺序，等会话/文件页签都就位后重排一次
let sessionListLoaded = false;
let tabOrderApplied = false;
let unsubSessionList: (() => void) | null = null;
let unsubWorkflowAutoRun: (() => void) | null = null;
let unsubWorkflowPrompt: (() => void) | null = null;
function maybeApplyTabOrder() {
  if (tabOrderApplied || !windowRestored || !sessionListLoaded) return;
  tabOrderApplied = true;
  // 会话页签由 TerminalView 的 sessions watcher（flush: pre）异步创建，等它跑完再重排
  void nextTick(() => center.applyTabOrder(bootTabOrder));
}
// —— 刷新后只恢复最近点击的 N 个页签（会话+文件合计，默认 8，可在设置面板改）——
// 同步读 localStorage，保证会话页签的可见集合在 TerminalView 首次收到 SESSION_LIST 前就定好。
let recentTabs = loadRecentTabs();
const bootAllowed = allowedRestoreIds(recentTabs, loadRestoreTabs());
const bootSessionIds = bootAllowed
  ? [...bootAllowed].filter((id) => id.startsWith('s:')).map((id) => id.slice(2))
  : null;                                // null = 无历史，不限制（保持旧行为）
// 启动恢复：直接按「最近点击」恢复会话页签，不再区分当前工作目录
const visibleSessionIds = computed(() => bootSessionIds);
const liveProjectBySession = computed(() => {
  const out: Record<string, string | null> = {};
  for (const s of terminal.state.sessions) out[s.id] = s.projectId ?? null;
  return out;
});
const liveSessionIds = computed(() => terminal.state.sessions.filter((s) => s.state === 'running').map((s) => s.id));
// 会话来源（含已关闭的账本会话）：「全部会话」跨所有目录展示全部；仅「仅当前会话」时才按当前目录过滤
// （此时左树不渲染会话列表，仅保持语义一致）。
const historySessionExtras = computed(() => filterSessionsByProject(
  sessionExtras.value,
  msgFilter.value ? currentProject.value : null,
  liveProjectBySession.value,
  sessionProjectMap.value,
));
function setWorkflowUrlParams(workflowPath?: string, sid?: string) {
  try {
    const u = new URL(window.location.href);
    if (workflowPath) {
      u.searchParams.set('workflowPath', workflowPath);
      if (sid) u.searchParams.set('workflowSession', sid); else u.searchParams.delete('workflowSession');
    } else {
      u.searchParams.delete('workflowPath');
      u.searchParams.delete('workflowSession');
    }
    window.history.replaceState({}, '', u.pathname + u.search + u.hash);
    window.dispatchEvent(new CustomEvent('df-workflow-context'));
  } catch { /* ignore */ }
}
async function openHistorySession(sid: string, name?: string, agent?: string, workflowPath?: string): Promise<{ id: string } | null> {
  setWorkflowUrlParams(workflowPath, sid);
  // 会话已作为中心页签打开：只选中该页签，不再向服务端 RESTORE（避免重复重建/回放终端）。
  if (center.hasSession(sid)) {
    center.activateSession(sid);
    terminal.switchTo(sid);   // 同步终端输出到该会话，否则只高亮页签、终端仍停在旧会话
    return { id: sid };
  }
  return openRestoredSession(sid, {
    restore: (id) => terminal.restoreSession(id, { name, agent }),
    activate: (id) => center.activateSession(id),
    error: () => terminal.state.error,
    onFailed: (reason) => alert(t('hist.tree.restore_failed', { reason })),
    onFreshAgent: () => alert(t('hist.tree.fresh_agent')),
    onRecreated: () => alert(t('hist.tree.recreated')),
  });
}
// 左侧「全部会话」编辑：先恢复/打开该会话，成功后再复用 TerminalView 的页签改名弹框，
// 这样页签名与 Agent 内对话名能一起改（未打开的会话无法向 Agent 同步 /rename）。
async function editHistorySession(sid: string) {
  const opened = await openHistorySession(sid);
  if (!opened) return;                                  // 恢复失败已提示，不再打开编辑
  termViewRef.value?.editSession(opened.id);
}
// 定时任务「打开运行会话」：把运行中的 agent 会话作为主区内容打开；
// 历史会话（如失败作业记录的 agent 会话 id）则按 sessionid 在新页签中恢复。
function openLiveSession(sid: string, agent?: string, workflowPath?: string) {
  rail.value = 'explorer';
  const s = terminal.state.sessions.find((x) => x.id === sid);
  if (s) {
    setWorkflowUrlParams(workflowPath, sid);
    center.ensureSession(s.id, s.name || s.id, s.state || 'running', s.projectId ?? null);
    center.activateSession(sid);
    terminal.switchTo(sid);
    return;
  }
  void openHistorySession(sid, undefined, agent, workflowPath);
}
// 欢迎页「最近会话」点击：运行中直接切过去，已关闭按账本恢复打开。
function openRecentSession(s: RecentSession) {
  const live = terminal.state.sessions.find((x) => x.id === s.id);
  if (live) {
    openLiveSession(live.id, live.agentId || s.agentId || undefined);
    return;
  }
  rail.value = 'explorer';
  void openHistorySession(s.id, s.name, s.agentId || undefined);
}
// 欢迎页「最近会话 → 加载更多」：直接打开全屏历史页面的「所有会话」页签
function openAllSessions() {
  openMessageSearch('sessions');
}
function openMessageSearch(tab: 'sessions' | 'messages' = 'messages') {
  messageSearchTab.value = tab;
  rail.value = 'explorer';
  if (window.location.hash !== MSGSEARCH_HASH) {
    window.history.pushState({}, '', window.location.pathname + window.location.search + MSGSEARCH_HASH);
  }
  messageSearchOpen.value = true;
}
function closeMessageSearch() {
  messageSearchOpen.value = false;
}
function onSearchOpenMessage(text: string, sessionId?: string, tabName?: string) {
  closeMessageSearch();
  onOpenMessage(text, sessionId, tabName);
}
function onSearchOpenSession(sessionId: string, name?: string) {
  const sid = String(sessionId || '').trim();
  if (!sid) return;
  closeMessageSearch();
  const live = terminal.state.sessions.find((x) => x.id === sid);
  if (live) {
    openLiveSession(live.id, live.agentId || undefined);
    return;
  }
  rail.value = 'explorer';
  void openHistorySession(sid, name);
}
function onSearchEditSession(sessionId: string, name?: string) {
  closeMessageSearch();
  rail.value = 'explorer';
  void editHistorySession(sessionId);
}
// 会话集合变化（新建/退出/关闭）后刷新账本，保证「全部会话」能列出已关闭会话
watch(() => terminal.state.sessions.map((s) => s.id).join(','), () => { void loadLedgerSessions(true); });
const activeSessionTab = computed(() => sessionOfActiveTab(center.active.value));
const activeSessionId = computed(() => terminal.state.activeSessionId || activeSessionTab.value?.sessionId || '');
const visibleMessages = computed(() => filterMessages({
  messages: msgHistory.messages.value,
  filterOn: msgFilter.value,
  sessionId: activeSessionTab.value?.sessionId ?? null,
  tabName: activeSessionTab.value?.tabName ?? null,
  projectId: currentProject.value,
  liveProjectBySession: liveProjectBySession.value,
  map: sessionProjectMap.value,
}));
function messageInCurrentContext(m: { sessionId?: string }) {
  const sid = activeSessionId.value;
  if (sid && m.sessionId === sid) return true;
  if (!currentProject.value) return false;
  return resolveProject(m as Parameters<typeof resolveProject>[0], liveProjectBySession.value, sessionProjectMap.value) === currentProject.value;
}
const currentContextHasMessages = computed(() => msgHistory.messages.value.some(messageInCurrentContext));
let bootSideStateRestored = false;
let bootSideDataReady = false;
let bootSideResolved = false;
function maybeResolveBootSideTab() {
  if (bootSideResolved || !bootSideStateRestored || !bootSideDataReady) return;
  bootSideResolved = true;
  if (hashHistoryTabOf()) return;
  // 进入时：只有聊天记录为空才默认展示「目录」，其余情况展示「消息」
  historyTab.value = msgHistory.messages.value.length ? 'messages' : 'tree';
}
let lastSeenMessage = msgHistory.messages.value[0] || null;
let messageSwitchReady = false;
let firstUserMessageHandled = false;
watch(() => msgHistory.messages.value[0], (first) => {
  if (!messageSwitchReady || !first || first === lastSeenMessage) return;
  lastSeenMessage = first;
  if (firstUserMessageHandled) return;
  firstUserMessageHandled = true;
  // 只在用户第一次发消息时把左侧从「目录」自动切到「消息」页签；之后发送不再自动切换
  if (rail.value !== 'explorer' || historyTab.value !== 'tree') return;
  historyTab.value = 'messages';
});
function currentWindowState() {
  return {
    rail: rail.value as Rail,
    historyTab: historyTab.value as HistoryTab,
    msgFilter: msgFilter.value,
    msgAllStyle: msgAllStyle.value,
    tabs: toSavedTabs(center.tabs.value),
    tabOrder: center.tabs.value.map((t) => t.id),
    activeTab: center.activeId.value,
  };
}
async function restoreWindowState(projectsReady: Promise<void>) {
  await projectsReady;
  const ws = await fetchWindowState();
  const plan = planRestore(ws, {
    projectIds: projects.value.map((p) => p.id),
    hashRail: hashRailOf(),
    hashHistoryTab: hashHistoryTabOf(),
    deepLinkOpened,
    newWindow: NEW_WINDOW,
  });
  if (plan.rail && RAILS.includes(plan.rail)) rail.value = plan.rail;
  if (plan.historyTab) historyTab.value = plan.historyTab;
  if (typeof plan.msgFilter === 'boolean') msgFilter.value = plan.msgFilter;
  if (plan.msgAllStyle) msgAllStyle.value = plan.msgAllStyle;
  bootTabOrder = plan.tabOrder ?? [];
  const pid = currentProject.value;
  const tabs = (bootAllowed ? plan.tabs.filter((t) => bootAllowed.has(`f:${t.projectId}|${t.path}`)) : plan.tabs)
    .filter((t) => !pid || t.projectId === pid);
  const opened = tabs.map((t) => `f:${t.projectId}|${t.path}`);
  // 恢复出来的文件页签只挂到页签栏，不抢占激活（否则会把深链/用户已打开的文件顶掉）
  for (const t of tabs) center.openFile(t.projectId, t.path, t.label, false);
  if (center.activeId.value) {
    // 深链或用户在恢复期间已经打开了页面：保留当前激活项
  } else if (plan.activeFileTab && opened.includes(plan.activeFileTab)) {
    center.setActive(plan.activeFileTab);
  } else {
    // 没有更优先的激活项：回到当前会话页签；会话列表未到时置空，交给会话激活逻辑
    const sid = terminal.state.activeSessionId;
    const tab = sid
      ? center.tabs.value.find((t) => t.id === `s:${sid}`)
      : center.tabs.value.find((t) => t.kind === 'session');
    center.setActive(tab?.id ?? null);
  }
  windowRestored = true;
  bootSideStateRestored = true;
  maybeResolveBootSideTab();
  maybeApplyTabOrder();
  // 深链 #tools/<id> 优先于存档的激活页签
  const tool = hashToolOf();
  if (tool === 'nginx') { rail.value = 'proxy'; requestProxyTab('nginx'); }
  else if (tool) { rail.value = 'explorer'; center.openTool(tool); }
}
watch(
  [() => center.tabs.value.map((t) => `${t.id}|${t.label}`).join(','), center.activeId, rail, historyTab, msgFilter, msgAllStyle],
  () => { if (windowRestored) saveWindowState(currentWindowState()); },
);
// 记录最近点击的页签顺序（会话+文件合并），刷新时据此只恢复最近 N 个
watch(center.activeId, (id) => {
  if (!windowRestored || !id) return;
  recentTabs = pushRecentTab(recentTabs, id);
  saveRecentTabs(recentTabs);
});
function persistWindowState() { if (windowRestored) void flushWindowState(currentWindowState()); }
// 首启设置框只自动弹一次
const SETTINGS_AUTO_KEY = 'devflow-settings-autoshown';
function onOpenHistory(e: Event) {
  const d = (e as CustomEvent).detail || {};
  rail.value = 'explorer';
  historyTab.value = d.tab === 'messages' ? 'messages' : 'files';
}
// 会话汇总/其它页点击某会话：跳回首页并恢复（本机会话）
function onOpenSession(e: Event) {
  const d = (e as CustomEvent).detail || {};
  const sid = String(d.sessionId || '');
  if (!sid) return;
  rail.value = 'explorer';
  void openHistorySession(sid, d.name ? String(d.name) : undefined, d.agent ? String(d.agent) : undefined, d.workflowPath ? String(d.workflowPath) : undefined);
}
async function onOpenFolder(e: Event) {
  const d = (e as CustomEvent).detail || {};
  const path = String(d.path || '').trim();
  if (!path) return;
  try {
    const { proj } = await addFolderOrFocus(path);
    if (!proj?.id) return;
    selectProject(proj.id);
    rail.value = 'explorer';
    historyTab.value = 'tree';
    await nextTick();
    window.dispatchEvent(new CustomEvent('df-refresh-tree'));
  } catch (err) {
    alert(t('top.add_failed', { msg: (err as Error)?.message || String(err) }));
  }
}
function fillComposer(text: string, sessionId?: string) {
  window.dispatchEvent(new CustomEvent('df-fill-composer', { detail: { text, sessionId } }));
}
// 点历史消息：消息所属会话未打开时先问是否恢复，恢复/切换后再把文字填进该会话输入框。
// 同一会话拒绝恢复后记住选择，后续点击不再反复确认；无论是否恢复，都把消息文字回填输入框。
const declinedRestoreSessions = new Set<string>();
function onOpenMessage(text: string, sessionId?: string, tabName?: string) {
  rail.value = 'explorer';
  if (!sessionId) { fillComposer(text); return; }
  if (center.hasSession(sessionId)) {
    center.activateSession(sessionId);
    terminal.switchTo(sessionId);
    void nextTick(() => fillComposer(text, sessionId));
    return;
  }
  if (activeSessionId.value === sessionId) {
    fillComposer(text, sessionId);
    return;
  }
  if (declinedRestoreSessions.has(sessionId)) {
    fillComposer(text);
    return;
  }
  const name = tabName || sessionId;
  if (!window.confirm(t('hist.msg.restore_confirm', { name }))) {
    declinedRestoreSessions.add(sessionId);
    fillComposer(text);
    return;
  }
  void openHistorySession(sessionId, tabName).then((opened) => {
    if (!opened) { fillComposer(text); return; }          // 恢复失败已提示，仍回填当前输入框
    void nextTick(() => fillComposer(text, sessionId));
  });
}
const detailToken = ref(0);
const detailPath = ref('');
function onDetailFile(projectId: string, path: string) {
  const q = path.replace(/\\/g, '/');
  const i = q.lastIndexOf('/');
  const name = i >= 0 ? q.slice(i + 1) : q;
  pushFileHistory(projectId, q);
  center.openFile(projectId, path, name);
  detailPath.value = q;
  detailToken.value++;
}
const locateToken = ref(0);
const locatePath = ref('');
const locateLine = ref(0);
const locateQuery = ref('');
const locateCaseSensitive = ref(false);
function onOpenFileAt(projectId: string, path: string, _name: string, line?: number, query?: string, caseSensitive?: boolean) {
  openFile(projectId, path);
  locatePath.value = path.replace(/\\/g, '/');
  locateLine.value = line || 0;
  locateQuery.value = query || '';
  locateCaseSensitive.value = !!caseSensitive;
  locateToken.value++;
}

// —— 打开文件历史（按节点公钥指纹隔离存储，同机多实例不串）——
interface FileRec { projectId: string; path: string; ts: number; }
function loadHistoryArr(raw: string | null): FileRec[] {
  try {
    const a = JSON.parse(raw || '[]');
    return Array.isArray(a) ? a.filter((x) => x && typeof x.projectId === 'string' && typeof x.path === 'string' && typeof x.ts === 'number') : [];
  } catch { return []; }
}
let fileHistKey = 'devflow-file-history';
const fileHistory = ref<FileRec[]>([]);
let fhTimer: ReturnType<typeof setTimeout> | null = null;
function persistFileHistory() {
  if (fhTimer) { clearTimeout(fhTimer); fhTimer = null; }
  try { localStorage.setItem(fileHistKey, JSON.stringify(fileHistory.value.slice(0, 200))); } catch { /* ignore */ }
}
// 内存优先：改动先落内存，随后防抖写盘（新增/删除/清空都走这里）
function schedulePersistFileHistory() {
  if (fhTimer) clearTimeout(fhTimer);
  fhTimer = setTimeout(() => { fhTimer = null; persistFileHistory(); }, 800);
}
async function initFileHistory() {
  try {
    const snap = await fetch('/api/collab/snapshot').then((r) => r.json()).catch(() => null);
    const pem: string = snap?.identity?.publicKey || '';
    let fp = 'none';
    if (pem) {
      try {
        const buf = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(pem));
        fp = Array.from(new Uint8Array(buf)).slice(0, 8).map((b) => b.toString(16).padStart(2, '0')).join('');
      } catch { fp = 'none'; }
    }
    fileHistKey = `devflow-file-history-${fp}`;
    fileHistory.value = loadHistoryArr(localStorage.getItem(fileHistKey));
  } catch { /* keep empty */ }
}
function pushFileHistory(projectId: string, path: string) {
  const q = path.replace(/\\/g, '/');
  const arr = fileHistory.value.filter((r) => !(r.projectId === projectId && r.path === q));
  arr.unshift({ projectId, path: q, ts: Date.now() });
  fileHistory.value = arr.slice(0, 200);
  schedulePersistFileHistory();
}
function removeFileHistory(projectId: string, path: string) {
  fileHistory.value = fileHistory.value.filter((r) => !(r.projectId === projectId && r.path === path));
  schedulePersistFileHistory();
}
function clearFileHistory() { fileHistory.value = []; schedulePersistFileHistory(); }
const historyItems = computed(() => fileHistory.value.map((r) => {
  const i = r.path.lastIndexOf('/');
  const name = i >= 0 ? r.path.slice(i + 1) : r.path;
  const projName = projects.value.find((p) => p.id === r.projectId)?.name || r.projectId;
  return { ...r, name, projName };
}));
function openFromHistory(it: FileRec & { name: string; projName: string }) {
  if (it.projectId) { currentProject.value = it.projectId; touchRecent(it.projectId); }
  pushFileHistory(it.projectId, it.path);
  center.openFile(it.projectId, it.path, it.name);
}

const currentProjectInfo = computed(() => projects.value.find((p) => p.id === currentProject.value) || null);
// 当前项目文件夹名（取 root 的最后一段），新建 Agent 会话时作为默认会话名
const projectFolderName = computed(() => {
  const root = (currentProjectInfo.value?.root || '').replace(/[\\/]+$/, '');
  const base = root.split(/[\\/]/).pop() || '';
  return base || currentProjectInfo.value?.name || '';
});
// 把当前选中项目根通知服务端：用量 stats 采集从该目录向上找 .git 执行，找不到回退用户主目录
watch(currentProjectInfo, (info) => {
  const root = info?.root || '';
  currentDirColorId.value = root ? assignDirColor(root) : '';
  try { void fetch('/api/usage/cwd', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ root }) }); } catch { /* ignore */ }
}, { immediate: true });
// 顶栏项目下拉里展示当前目录的 git 分支（本地 + 远端），点击即可切换
async function loadGitBranches() {
  const id = currentProject.value || '';
  if (!id || !currentProjectInfo.value?.root) { gitBranch.value = ''; gitBranches.value = []; return; }
  const r = await projectsApi.branches(id).catch(() => ({ current: '', branches: [] }));
  if ((currentProject.value || '') !== id) return;
  gitBranch.value = r.current;
  gitBranches.value = r.branches;
}
watch(currentProjectInfo, () => {
  gitBranch.value = '';
  gitBranches.value = [];
  void loadGitBranches();
}, { immediate: true });
// 每次打开目录下拉都刷新一次，避免外部 git 操作后列表过期
watch(projMenuOpen, (open) => { if (open) void loadGitBranches(); });
// 切换分支：乐观更新，失败回滚并提示（工作区有改动时 git 会拒绝）
async function selectGitBranch(branch: string): Promise<boolean> {
  const pid = currentProject.value || '';
  const prev = gitBranch.value;
  if (!pid || !branch || branch === prev) return true;
  gitBranch.value = branch;
  const r = await projectsApi.checkout(pid, branch);
  if (r.ok) {
    window.dispatchEvent(new CustomEvent('df-refresh-tree'));
    void loadGitBranches();
    return true;
  }
  gitBranch.value = prev;
  await nextTick();
  if (branchSelRef.value) branchSelRef.value.value = prev;
  alert(t('top.branch_switch_failed', { msg: r.message || r.error || '' }));
  return false;
}
async function pickBranchFromMenu(branch: string) {
  if (await selectGitBranch(branch)) projMenuOpen.value = false;
}
const displayPath = computed(() => {
  const root = currentProjectInfo.value?.root || '';
  if (!root) return '';
  const base = root.replace(/\\/g, '/').replace(/\/+$/, '');
  const af = center.active.value && center.active.value.kind === 'file' ? center.active.value.path : null;
  if (!af) return base;
  return base + '/' + af.replace(/\\/g, '/').replace(/^\/+/, '');
});
// 点击顶栏路径：在系统文件管理器打开对应目录（文件则定位到其所在目录）
let revealDisplayAt = 0;
async function revealDisplayPath() {
  const now = Date.now();
  if (now - revealDisplayAt < 600) return;
  revealDisplayAt = now;
  const pid = currentProject.value;
  if (!pid) return;
  const a = center.active.value;
  const rel = a && a.kind === 'file' && a.projectId === pid ? (a.path || '') : '';
  try { await projectsApi.reveal(pid, rel); } catch { /* ignore */ }
}
// 发送按钮等强调色跟随当前目录颜色（无颜色时回退到主题主色）
watch(currentDirColor, (v) => {
  try {
    if (v) document.documentElement.style.setProperty('--window-ac', v);
    else document.documentElement.style.removeProperty('--window-ac');
  } catch { /* ignore */ }
}, { immediate: true });

const RECENT_KEY = 'devflow-recent-projects';
const RECENT_MAX = 100;
interface RecentRec { id: string; ts: number; }
function loadRecents(): RecentRec[] {
  try {
    const a = JSON.parse(localStorage.getItem(RECENT_KEY) || '[]');
    return Array.isArray(a) ? a.filter((x) => x && typeof x.id === 'string' && typeof x.ts === 'number') : [];
  } catch { return []; }
}
function saveRecents(a: RecentRec[]) { try { localStorage.setItem(RECENT_KEY, JSON.stringify(a.slice(0, RECENT_MAX))); } catch { /* ignore */ } }
const recents = ref<RecentRec[]>(loadRecents());
function touchRecent(id: string) {
  const a = recents.value.filter((x) => x.id !== id);
  a.unshift({ id, ts: Date.now() });
  recents.value = a.slice(0, RECENT_MAX);
  saveRecents(a);
}
function fmtRecent(ts: number): string {
  const d = new Date(ts);
  const now = new Date();
  const pad = (n: number) => String(n).padStart(2, '0');
  const hm = `${pad(d.getHours())}:${pad(d.getMinutes())}`;
  const sameDay = d.toDateString() === now.toDateString();
  const thisYear = d.getFullYear() === now.getFullYear();
  if (sameDay) return t('time.today', { hm });
  if (thisYear) return `${pad(d.getMonth() + 1)}-${pad(d.getDate())} ${hm}`;
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
}
interface OrderedItem { project: ProjectInfo; ts: number | null; }
const orderedProjects = computed<OrderedItem[]>(() => {
  const byId = new Map(projects.value.map((p) => [p.id, p]));
  const recent = recents.value
    .filter((r) => byId.has(r.id))
    .sort((a, b) => b.ts - a.ts)
    .map((r): OrderedItem => ({ project: byId.get(r.id)!, ts: r.ts }));
  const rest = projects.value.filter((p) => !recents.value.some((r) => r.id === p.id)).map((p): OrderedItem => ({ project: p, ts: null }));
  return recent.concat(rest).slice(0, RECENT_MAX);
});
const activeFilePath = computed(() => {
  const a = center.active.value;
  return a && a.kind === 'file' && a.projectId === currentProject.value ? (a.path ?? null) : null;
});

const SIDE_KEY = 'devflow-side-width';
function initialSideW(): number {
  try { const v = Number(localStorage.getItem(SIDE_KEY)); if (v >= 140 && v <= 700) return v; } catch { /* ignore */ }
  return 240;
}
const sideW = ref<number>(initialSideW());
const dragging = ref(false);
let dragStartX = 0;
let dragStartW = 0;
function onDividerDown(e: MouseEvent) {
  dragStartX = e.clientX;
  dragStartW = sideW.value;
  dragging.value = true;
  document.body.classList.add('dragging-side');
  document.addEventListener('mousemove', onDividerMove);
  document.addEventListener('mouseup', onDividerUp);
}
function onDividerMove(e: MouseEvent) {
  const w = clamp(dragStartW + (e.clientX - dragStartX), 140, 700);
  sideW.value = Math.round(w);
}
function onDividerUp() {
  dragging.value = false;
  document.body.classList.remove('dragging-side');
  document.removeEventListener('mousemove', onDividerMove);
  document.removeEventListener('mouseup', onDividerUp);
  try { localStorage.setItem(SIDE_KEY, String(sideW.value)); } catch { /* ignore */ }
  // 通知终端：左右布局稳定了，重新 fit 并整屏重绘，消除拖动分隔条后的残影/错位
  window.dispatchEvent(new Event('df-layout-settled'));
}
function clamp(v: number, a: number, b: number) { return Math.max(a, Math.min(b, v)); }

async function loadProjects() {
  try { projects.value = await projectsApi.list(); } catch { projects.value = []; }
  if (!currentProject.value && projects.value.length) {
    const byId = new Set(projects.value.map((p) => p.id));
    const recent = recents.value.slice().sort((a, b) => b.ts - a.ts).find((r) => byId.has(r.id));
    currentProject.value = recent ? recent.id : projects.value[0].id;
    touchRecent(currentProject.value);
  } else if (!projects.value.length && !noProjectPrompted.value && !pendingAgentChoice.value) {
    noProjectPrompted.value = true;
    openAddFolder();
  }
  void projectsApi.setCurrent(currentProject.value || '');
}
function selectProject(id: string) {
  currentProject.value = id;
  if (id) touchRecent(id);
  void projectsApi.setCurrent(id || '');
}
// 敏感信息扫描 → 用提示词启动 Agent：确保目录是项目、选中它、跳到首页，再交给 TerminalView 新开 Agent
function sameProjectRoot(a: string, b: string): boolean {
  const n = (s: string) => String(s || '').replace(/\\/g, '/').replace(/\/+$/, '').toLowerCase();
  return !!a && n(a) === n(b);
}
function findProjectByRoot(root: string): ProjectInfo | null {
  return projects.value.find((p) => sameProjectRoot(p.root, root)) || null;
}

// 添加目录时若目录已在项目列表中（服务端返回 already added），不告警，直接切换到该目录。
async function addFolderOrFocus(pathStr: string): Promise<{ proj: ProjectInfo | null; existed: boolean }> {
  try {
    const proj = await projectsApi.add(pathStr);
    await loadProjects();
    return { proj, existed: false };
  } catch (e) {
    if (((e as Error)?.message || String(e)) === 'already added') {
      const existing = findProjectByRoot(pathStr);
      if (existing) return { proj: existing, existed: true };
    }
    throw e;
  }
}
watch(pendingAgentRun, async (v) => {
  if (!v) return;
  pendingAgentRun.value = null;
  try {
    let proj = projects.value.find((p) => sameProjectRoot(p.root, v.dir));
    if (!proj) { proj = await projectsApi.add(v.dir); await loadProjects(); }
    if (!proj) return;
    selectProject(proj.id);
    rail.value = 'explorer';
    await nextTick();
    if (v.workflow) requestAgentWorkflow(v.prompt || '1');
    else if (v.draft) requestAgentDraft(v.prompt);
    else requestAgentPrompt(v.prompt);
  } catch (e) {
    alert(t('top.add_folder_failed', { msg: (e as Error).message || String(e) }));
  }
}, { immediate: true });
async function removeProjectById(id: string) {
  const proj = projects.value.find((p) => p.id === id);
  if (!proj) return;
  if (!window.confirm(t('top.remove_folder_confirm', { name: proj.name }))) return;
  try {
    await projectsApi.remove(id);
    const remaining = projects.value.filter((p) => p.id !== id);
    projects.value = remaining;
    const kept = recents.value.filter((r) => r.id !== id);
    recents.value = kept;
    saveRecents(kept);
    if (currentProject.value === id) {
      const byId = new Set(remaining.map((p) => p.id));
      const next = kept.slice().sort((a, b) => b.ts - a.ts).find((r) => byId.has(r.id));
      currentProject.value = next ? next.id : (remaining[0]?.id || null);
      if (currentProject.value) touchRecent(currentProject.value);
      void projectsApi.setCurrent(currentProject.value || '');
    }
  } catch (e) { alert(t('top.remove_folder_failed', { msg: (e as Error).message || String(e) })); }
}
async function resolveProjectByRoot(root: string): Promise<ProjectInfo | null> {
  let proj = findProjectByRoot(root);
  if (proj) return proj;
  try { proj = await projectsApi.add(root); }
  catch (e) {
    if (((e as Error)?.message || String(e)) !== 'already added') throw e;
  }
  await loadProjects();
  return findProjectByRoot(root) || proj;
}
async function onAgentWorkspace(e: Event) {
  const detail = ((e as CustomEvent).detail || {}) as { path?: string; run?: () => Promise<void> | void };
  const path = String(detail.path || '').trim();
  if (!path || typeof detail.run !== 'function') return;
  try {
    const proj = await resolveProjectByRoot(path);
    if (!proj?.id) return;
    selectProject(proj.id);
    rail.value = 'explorer';
    historyTab.value = 'tree';
    await nextTick();
    window.dispatchEvent(new CustomEvent('df-refresh-tree'));
    await detail.run();
  } catch (err) {
    alert(t('top.add_folder_failed', { msg: (err as Error)?.message || String(err) }));
  }
}
const addOpen = ref(false);
const addPath = ref('');
const noProjectPrompted = ref(false);
const pendingAgentChoice = ref(false);
async function checkFirstRunAgentChoice() {
  try {
    const r = await fetch('/api/agents').then((x) => x.json());
    const list = Array.isArray(r?.agents) ? r.agents : [];
    if (!r?.chosen && list.length >= 2) pendingAgentChoice.value = true;
  } catch { /* 引导失败不阻塞 */ }
}
const pendingFileAssoc = ref(false);
async function checkFirstRunFileAssoc() {
  try {
    const r = await fetch('/api/file-assoc').then((x) => x.json());
    if (r?.available && !r?.prompted) pendingFileAssoc.value = true;
  } catch { /* 探测失败不阻塞 */ }
}
function onSettingsClosed() {
  if (pendingAgentChoice.value && !projects.value.length && !noProjectPrompted.value) {
    noProjectPrompted.value = true;
    openAddFolder();
  }
}
function openAddFolder() { addPath.value = ''; addOpen.value = true; }
async function chooseFolder() {
  try {
    const r = await projectsApi.pickFolder();
    if (r.error) { alert(r.error === 'unsupported' ? t('top.pick_unsupported') : t('top.add_failed', { msg: r.message || r.error })); return; }
    if (r.path) addPath.value = r.path;
  } catch (e) { alert(t('top.add_failed', { msg: (e as Error).message || String(e) })); }
}
async function addFolderDirect() {
  try {
    const r = await projectsApi.pickFolder();
    if (r.error) { alert(r.error === 'unsupported' ? t('top.pick_unsupported') : t('top.add_failed', { msg: r.message || r.error })); return; }
    if (!r.path) return;
    const { proj } = await addFolderOrFocus(r.path);
    if (proj?.id) selectProject(proj.id);
    if (proj?.id) {
      rail.value = 'explorer';
      historyTab.value = 'tree';
      await nextTick();
      window.dispatchEvent(new CustomEvent('df-refresh-tree'));
    }
  } catch (e) { alert(t('top.add_failed', { msg: (e as Error).message || String(e) })); }
}
async function confirmAddFolder() {
  const p = addPath.value.trim();
  if (!p) return;
  try {
    const { proj } = await addFolderOrFocus(p);
    if (proj?.id) selectProject(proj.id);
    addOpen.value = false;
    if (proj?.id) {
      rail.value = 'explorer';
      historyTab.value = 'tree';                  // 左侧切到「目录」页签（FileTree）
      await nextTick();                           // 等 currentProject 传导到 TerminalView 的 projectId
      window.dispatchEvent(new CustomEvent('df-refresh-tree'));   // 添加目录后左侧目录树自动刷新
    }
  } catch (e) { alert(t('top.add_failed', { msg: (e as Error).message || String(e) })); }
}
function openFile(projectId: string, path: string) {
  const q = path.replace(/\\/g, '/');
  const i = q.lastIndexOf('/');
  const name = i >= 0 ? q.slice(i + 1) : q;   // 文件名一律由 path 推导，避免上游传错标签
  void openFileAsync(projectId, path, q, name);
}
async function openFileAsync(projectId: string, path: string, q: string, name: string) {
  try {
    const meta = await projectsApi.fileMeta(projectId, path);
    if (meta && !meta.isDir && meta.abs && shouldOpenInNavicat(name, meta.sqlite === true)) {
      await useNavicatWorkbench().openSqliteFile(meta.abs, name);
      rail.value = 'explorer';
      center.openTool('navicat');
      return;
    }
  } catch { /* 探测失败：按普通文件打开 */ }
  pushFileHistory(projectId, q);
  center.openFile(projectId, path, name);
}
async function processOpenParam() {
  const p = parseOpenParam(window.location.search);
  if (!p) return;
  try {
    const r = await projectsApi.openPath(p);
    await loadProjects();
    if (r.project?.id) selectProject(r.project.id);
    deepLinkOpened = true;
    openFile(r.project.id, r.rel);
    const u = new URL(window.location.href);
    u.searchParams.delete('open');
    window.history.replaceState({}, '', u.pathname + u.search + u.hash);
  } catch (e) {
    alert(t('open.failed', { msg: (e as Error)?.message || String(e) }));
  }
}
async function processVoidProject() {
  const id = parseVoidProject(window.location.search);
  if (!id) return;
  const createAgent = parseVoidAgent(window.location.search);
  const u = new URL(window.location.href);
  u.searchParams.delete('voidProject');
  u.searchParams.delete('voidAgent');
  window.history.replaceState({}, '', u.pathname + u.search + u.hash);
  if (!projects.value.some((p) => p.id === id)) await loadProjects();
  if (!projects.value.some((p) => p.id === id)) return;
  selectProject(id);
  rail.value = 'explorer';
  window.location.hash = '#explorer/tree';
  await nextTick();
  if (createAgent) requestStartAgentNamed(t('term.void_temp_agent'));
}
// 会话恢复深链：?sessionid=<会话ID>[&agent=<agentId>]，打开后直接恢复并激活该会话；
// 传 agent 时 sessionid 是外部 agent 会话 ID（如 ses_xxx），由服务端按 agent 类型续接。
async function processSessionParam() {
  const sid = parseSessionParam(window.location.search);
  if (!sid) return;
  const agent = parseAgentParam(window.location.search) || undefined;
  const workflowPath = String(new URLSearchParams(window.location.search).get('workflowPath') || '').trim();
  const u = new URL(window.location.href);
  u.searchParams.delete('sessionid');
  u.searchParams.delete('sessionId');
  u.searchParams.delete('agent');
  u.searchParams.delete('agentId');
  window.history.replaceState({}, '', u.pathname + u.search + u.hash);
  rail.value = 'explorer';
  await openHistorySession(sid, undefined, agent, workflowPath || undefined);
}
function openAgentSettings(firstRun = false, tab: 'general' | 'active' | 'cleanup' | 'about' | null = null, startup = false) {
  // 设置弹窗在 TerminalView 内，仅在「目录/历史」视图挂载；其他页（通讯录/统计/定时任务）需先切回目录
  if (rail.value !== 'explorer') { rail.value = 'explorer'; }
  setTimeout(() => window.dispatchEvent(new CustomEvent('df-open-agent-settings', { detail: { firstRun, tab, startup } })), 120);
}
onMounted(async () => {
  loadVersion();
  applyHash();
  const editIntent = parseSchedulerEditFromSearch(window.location.search);
  const promptIntent = editIntent ? null : parseSchedulerPromptFromSearch(window.location.search);
  if (editIntent || promptIntent) {
    rail.value = 'stat';
    statTab.value = 'scheduler';
    if (editIntent) requestSchedulerEdit(editIntent);
    else if (promptIntent) requestSchedulerPrompt(promptIntent.prompt, promptIntent.run, promptIntent.hideInput);
    syncHash();
    const u = new URL(window.location.href);
    for (const k of SCHEDULER_EDIT_PARAMS) u.searchParams.delete(k);
    for (const k of SCHEDULER_PROMPT_PARAMS) u.searchParams.delete(k);
    window.history.replaceState({}, '', u.pathname + u.search + u.hash);
  }
  const openIntent = parseSchedulerOpenFromSearch(window.location.search);
  if (openIntent) {
    rail.value = 'stat';
    statTab.value = 'scheduler';
    requestSchedulerOpen(openIntent);
    syncHash();
  }
  initFileHistory();
  // 目录（项目）列表优先加载：首次运行检查里有 PowerShell 探测（file-assoc 约 800ms），
  // 不能放在项目列表前面，否则启动后顶栏目录下拉要等校验完才出现。
  const projectsReady = loadProjects();
  const firstRunReady = (async () => {
    await checkOpencodeInstall();
    if (!showOpencodeInstall.value) {
      void loadUpgrade();
      void maybeSkillsPopup();
    }
    await checkFirstRunAgentChoice();
    await checkFirstRunFileAssoc();
  })().catch(() => { /* 首次运行检查失败不阻塞界面 */ });
  void restoreWindowState(projectsReady).finally(async () => {
    await firstRunReady;
    void processVoidProject();
    let shown = false;
    try { shown = localStorage.getItem(SETTINGS_AUTO_KEY) === '1'; } catch { /* ignore */ }
    const needFirstRun = !shown && (pendingAgentChoice.value || pendingFileAssoc.value);
    // 未确认「自动检查升级」前一定要弹一次设置面板，用户确认后才允许联网检测。
    const needUpgradeAsk = !upgradeAsked.value;
    if (!showOpencodeInstall.value && (needUpgradeAsk || needFirstRun)) {
      try { localStorage.setItem(SETTINGS_AUTO_KEY, '1'); } catch { /* ignore */ }
      openAgentSettings(needFirstRun, null, true);
    }
  });
  const sessionProjectsReady = loadSessionProjects();
  void loadLedgerSessions();
  processOpenParam();
  const historyReady = msgHistory.load();
  void Promise.allSettled([sessionProjectsReady, historyReady]).then(() => {
    lastSeenMessage = msgHistory.messages.value[0] || null;
    firstUserMessageHandled = msgHistory.messages.value.length > 0;
    messageSwitchReady = true;
    bootSideDataReady = true;
    maybeResolveBootSideTab();
  });
  syncHash();
  window.addEventListener('hashchange', applyHash);
  window.addEventListener('df-open-history', onOpenHistory);
  window.addEventListener('df-open-session', onOpenSession);
  window.addEventListener('df-open-folder', onOpenFolder);
  window.addEventListener('df-settings-closed', onSettingsClosed);
  window.addEventListener('df-add-folder', openAddFolder);
  window.addEventListener('df-add-folder-direct', addFolderDirect);
  window.addEventListener('df-agent-workspace', onAgentWorkspace);
  window.addEventListener('beforeunload', persistFileHistory);
  window.addEventListener('beforeunload', persistWindowState);
  unsubSessionList = terminal.on(S2C.SESSION_LIST, () => {
    sessionListLoaded = true;
    maybeApplyTabOrder();
  });
  unsubWorkflowAutoRun = terminal.on(CollabS2C.COLLAB_WORKFLOW_AUTORUN, onWorkflowAutoRun);
  unsubWorkflowPrompt = terminal.on(CollabS2C.COLLAB_WORKFLOW_PROMPT, onWorkflowPrompt);
  setTimeout(() => { void maybeShowWorkflowDailyReminder(); scheduleWorkflowDailyReminder(); }, 3000);
  terminal.connect();
  void processSessionParam();
  clientHeartbeat = startClientHeartbeat();
  clientHeartbeat.start();
  upgradeTimer = setInterval(() => { void refreshUpgrade(); }, 30 * 60 * 1000);
  void resumeSelfUpgradeTracking();
});
onBeforeUnmount(() => {
  if (upgradeTimer) { clearInterval(upgradeTimer); upgradeTimer = null; }
  if (clientHeartbeat) { clientHeartbeat.stop(); clientHeartbeat = null; }
  stopOpencodePoll();
  window.removeEventListener('hashchange', applyHash);
  window.removeEventListener('df-open-history', onOpenHistory);
  window.removeEventListener('df-open-session', onOpenSession);
  window.removeEventListener('df-open-folder', onOpenFolder);
  window.removeEventListener('df-settings-closed', onSettingsClosed);
  window.removeEventListener('df-add-folder', openAddFolder);
  window.removeEventListener('df-add-folder-direct', addFolderDirect);
  window.removeEventListener('df-agent-workspace', onAgentWorkspace);
  window.removeEventListener('beforeunload', persistFileHistory);
  window.removeEventListener('beforeunload', persistWindowState);
  unsubSessionList?.();
  unsubSessionList = null;
  unsubWorkflowAutoRun?.();
  unsubWorkflowAutoRun = null;
  unsubWorkflowPrompt?.();
  unsubWorkflowPrompt = null;
  if (workflowDailyTimer) { clearTimeout(workflowDailyTimer); workflowDailyTimer = null; }
});
</script>

<template>
  <ElConfigProvider :locale="elementLocale">
  <div class="app" ref="appRef">
    <header class="top" :class="{ colored: !!currentDirColor }" :style="currentDirColor ? { background: currentDirColor } : undefined">
      <div class="top-left">
        <span class="logo" :title="$t('brand.title')">
          <VoidLogo class="logo-icon" />
        </span>
        <button class="addproj" :class="{ attention: !currentProject }" :title="$t('top.add_folder')" :aria-label="$t('top.add_workspace')" @click="openAddFolder">
          <svg class="addproj-ico" viewBox="0 0 24 24" width="18" height="18" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
            <path d="M3 7a2 2 0 0 1 2-2h4l2 2h8a2 2 0 0 1 2 2v8a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2z" />
            <path d="M12 11v6M9 14h6" />
          </svg>
          <span class="addproj-label">{{ $t('top.add_folder') }}</span>
        </button>
        <div v-if="orderedProjects.length" class="proj-block">
          <el-popover v-model:visible="projMenuOpen" placement="bottom-start" trigger="click" :width="340" popper-class="proj-pop">
            <template #reference>
              <button class="proj-trigger" :title="currentProjectInfo?.root || ''">
                <span class="proj-trigger-name" :class="{ missing: currentProjectInfo?.exists === false }">{{ currentProjectInfo?.name || '' }}</span>
                <span class="proj-caret">▾</span>
              </button>
            </template>
            <div class="proj-list">
              <div
                v-for="it in orderedProjects"
                :key="it.project.id"
                class="proj-item"
                :class="{ on: it.project.id === currentProject, missing: it.project.exists === false }"
                @click="selectProject(it.project.id); projMenuOpen = false"
              >
                <span class="proj-item-name">{{ it.project.name }}</span>
                <span v-if="it.project.exists === false" class="proj-item-missing">{{ $t('top.dir_missing') }}</span>
                <span v-if="it.ts" class="proj-item-ts">{{ fmtRecent(it.ts) }}</span>
                <button class="proj-item-del" :title="$t('top.remove_folder')" @click.stop="removeProjectById(it.project.id)">×</button>
              </div>
            </div>
            <div class="proj-branches">
              <div class="proj-branches-head">
                <span>{{ $t('top.git_branches') }}</span>
                <span v-if="gitBranch" class="proj-branches-cur">{{ gitBranch }}</span>
              </div>
              <div v-if="gitBranches.length" class="proj-branches-list">
                <div
                  v-for="b in gitBranches"
                  :key="b"
                  class="proj-item"
                  :class="{ on: b === gitBranch }"
                  :title="b"
                  @click="pickBranchFromMenu(b)"
                >
                  <span class="proj-item-name">{{ b }}</span>
                </div>
              </div>
              <div v-else class="proj-branches-empty">{{ $t('top.no_branches') }}</div>
            </div>
          </el-popover>
        </div>
        <span v-if="displayPath" class="projpath" :title="displayPath + '\n' + $t('top.path_open_dir')" @click="revealDisplayPath" @dblclick="revealDisplayPath">{{ displayPath }}</span>
      </div>
      <div class="top-center">
        <span class="brand-center" :class="{ upgrading: selfUpgradeActive }">
          <span>{{ $t('brand.title') }}</span>
          <span v-if="selfUpgradeActive" class="brand-upg" :title="selfUpgradeProgress || $t('upgrade.upgrading')" role="status" aria-live="polite">
            <svg class="brand-upg-icon" :class="{ spin: selfUpgradeIndeterminate }" viewBox="0 0 24 24" aria-hidden="true">
              <circle class="bupg-track" cx="12" cy="12" r="9" />
              <circle class="bupg-bar" cx="12" cy="12" r="9" :stroke-dasharray="SELF_UPG_RING_C" :stroke-dashoffset="selfUpgradeDash" />
              <path class="bupg-arrow" d="M12 7.5v7m0 0-2.8-2.8M12 14.5l2.8-2.8" />
            </svg>
            <span class="brand-upg-pct">{{ selfUpgradePercent }}%</span>
          </span>
        </span>
        <span v-if="appVersion" class="app-ver">{{ appVersion }}</span>
        <button
          v-if="upgradeInfo?.hasUpdate"
          class="center-upg-badge"
          :title="upgradeBadgeText(upgradeInfo, $t('upgrade.new')) || $t('upgrade.new')"
          @click="openUpgrade"
        >↑ {{ upgradeInfo.latest }}</button>
      </div>
      <div class="top-right">
        <span v-if="terminal.state.status === 'reconnecting'" class="net">{{ $t('app.reconnecting') }}</span>
        <select v-if="currentProjectInfo" :value="currentDirColorId" class="color-sel" :title="$t('top.color.title')" @change="onDirColorChange">
          <option v-for="c in colorOptions" :key="c.id" :value="c.id">{{ $t(c.key) }}</option>
        </select>
        <button class="lang-btn" :title="$t('lang.switch')" @click="toggleLang">{{ locale === 'en' ? $t('lang.zh_short') : $t('lang.en_short') }}</button>
        <button class="theme-btn" :title="theme === 'dark' ? $t('app.theme.to_light') : $t('app.theme.to_dark')" @click="toggle">{{ theme === 'dark' ? '☀' : '🌙' }}</button>
        <button class="theme-btn power-btn" :class="{ quitting: shutdownQuitting }" :disabled="shutdownQuitting" :title="shutdownQuitting ? $t('term.quitting') : $t('app.shutdown')" :aria-label="$t('app.shutdown')" @click="shutdownAll">
          <svg class="power-ico" :class="{ spin: shutdownQuitting }" viewBox="0 0 24 24" width="14" height="14" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M12 3v9" /><path d="M18.36 6.64a9 9 0 1 1-12.73 0" /></svg>
        </button>
      </div>
    </header>

    <div class="main">
      <aside class="activity">
        <button class="a-btn" :class="{ on: rail === 'explorer' }" :title="$t('nav.explorer')" @click="rail = 'explorer'">▤</button>
        <button class="a-btn" :class="{ on: rail === 'stat' }" :title="$t('nav.stat')" @click="rail = 'stat'">📅</button>
        <button class="a-btn" :class="{ on: rail === 'proxy' }" :title="$t('nav.proxy')" @click="rail = 'proxy'">🔀</button>
        <button class="a-btn gearbot" :title="$t('nav.settings')" @click="openAgentSettings()">⚙</button>
      </aside>
      <template v-if="rail === 'stat'">
        <section class="center">
          <CodeStats :project-root="currentProjectInfo?.root || ''" :terminal="terminal" :project-id="currentProject" :on-open-session="openLiveSession" v-model:tab="statTab" />
        </section>
      </template>
      <template v-else-if="rail === 'proxy'">
        <section class="center">
          <ProxyHubView />
        </section>
      </template>
      <template v-else>
        <aside class="side" :style="{ width: sideW + 'px' }">
          <ToolSidebar v-if="activeTool" :tool="activeTool" />
          <LocalSidebar v-else-if="activeLocalRoot" />
          <HistoryList v-else :items="historyItems" :tab="historyTab" :messages="visibleMessages" :filter="msgFilter" :all-style="msgAllStyle"
            :live-session-ids="liveSessionIds" :sessions="historySessionExtras" :session-names="sessionNames" :project-id="currentProject" :project-root="currentProjectInfo?.root || ''" :active-path="activeFilePath"
            @update:tab="historyTab = $event" @open="openFromHistory" @remove="(pid, p) => removeFileHistory(pid, p)"
            @clear="clearFileHistory" @open-message="onOpenMessage" @remove-message="(m) => msgHistory.remove(m)"
            @update:filter="msgFilter = $event" @update:all-style="msgAllStyle = $event" @open-session="openHistorySession" @edit-session="editHistorySession"
            @open-file="openFile" @detail-file="onDetailFile" @open-file-at="onOpenFileAt" />
        </aside>
        <div class="divider" :class="{ on: dragging }" @mousedown.prevent="onDividerDown" />
        <section class="center">
          <TerminalView ref="termViewRef" :terminal="terminal" :center="center" :project-id="currentProject" :project-folder-name="projectFolderName" :project-root="currentProjectInfo?.root || ''" :detail-token="detailToken" :detail-path="detailPath" :visible-session-ids="visibleSessionIds" :locate-token="locateToken" :locate-path="locatePath" :locate-line="locateLine" :locate-query="locateQuery" :locate-case-sensitive="locateCaseSensitive" :recent-sessions="recentSessions" @open-session="openRecentSession" @open-all-sessions="openAllSessions" @open-message-search="openMessageSearch" />
        </section>
      </template>
    </div>

    <HistorySearchView v-if="messageSearchOpen" :messages="msgHistory.messages.value" :sessions="sessionExtras" :session-names="sessionNames" :live-session-ids="liveSessionIds" :tab="messageSearchTab"
      @update:tab="messageSearchTab = $event" @close="closeMessageSearch" @open-message="onSearchOpenMessage" @open-session="onSearchOpenSession" @edit-session="onSearchEditSession" />

    <div v-if="addOpen" class="joinmask" @click.self="addOpen = false">
      <div class="addcard">
        <div class="addtitle">{{ $t('top.add_folder') }}</div>
        <div v-if="!projects.length" class="addhint">{{ $t('top.first_project_hint') }}</div>
        <div class="addrow2">
          <input v-model="addPath" :placeholder="$t('top.folder_path')" @keyup.enter="confirmAddFolder" />
          <button class="addchoose" @click="chooseFolder">{{ $t('top.choose') }}</button>
        </div>
        <div class="addacts">
          <button class="ghost" @click="addOpen = false">{{ $t('common.cancel') }}</button>
          <button class="ok" @click="confirmAddFolder">{{ $t('common.ok') }}</button>
        </div>
      </div>
    </div>
    <LocalDropOverlay v-if="localDragging" />
    <UpgradeSplash
      v-if="selfUpgradeSplash"
      :status="selfUpgradeStatus"
      :error="selfUpgradeErr"
      :version="String(selfUpgradeStatus?.version || upgradeInfo?.latest || '')"
      @close="dismissUpgradeSplash"
    />
    <UpgradeDialog
      :open="showUpgrade"
      :current="appVersion"
      :latest="upgradeInfo?.latest || ''"
      :download-url="upgradeInfo?.downloadUrl || ''"
      :can-upgrade="upgradeInfo?.canUpgrade !== false"
      :upgrade-tip="upgradeInfo?.upgradeMessage || ''"
      :upgrading="selfUpgradeBusy"
      :status-text="selfUpgradeProgress"
      :error="selfUpgradeErr"
      @go="upgradeGo"
      @upgrade="upgradeStart"
      @snooze="upgradeSnooze"
      @close="upgradeClose"
      @skip="upgradeSkip"
    />
    <SkillsInstallDialog :open="showSkillsInstall" :targets="skillsDialogTargets" :installing="skillsInstalling" @install="installSkillsNow" @close="showSkillsInstall = false" />
    <OpencodeInstallDialog :open="showOpencodeInstall" :status="opencodeStatus" :installing="opencodeInstalling" :need-api-key="opencodeNeedApiKey" @install="installOpencodeNow" @open-llm="openLlmFromOpencode" @close="closeOpencodeInstall" />
    <WorkflowAutoRunDialog v-if="workflowAutoRunNotice" :notice="workflowAutoRunNotice" @open="openWorkflowAutoRunJob" @close="closeWorkflowAutoRun" />
    <WorkflowPendingNotice v-if="workflowPendingNotice" :notice="workflowPendingNotice" @view="openWorkflowPendingList" @close="closeWorkflowPendingNotice" />
  </div>
  </ElConfigProvider>
</template>

<style scoped>
.app { display: flex; flex-direction: column; height: 100%; position: relative; }
.upg-badge { background: var(--warn); color: #fff; border: none; border-radius: 8px; padding: 1px 8px; font-size: 11px; font-weight: 700; cursor: pointer; display: inline-flex; align-items: center; gap: 4px; }
.upg-badge:hover { filter: brightness(1.08); }
.upg-badge.busy { padding: 2px 8px; }
.upg-badge.busy .upg-dl { animation: upg-dl-bounce .9s ease-in-out infinite; }
@keyframes upg-dl-bounce {
  0%, 100% { transform: translateY(-2px); opacity: .55; }
  50% { transform: translateY(2px); opacity: 1; }
}
.top { display: grid; grid-template-columns: minmax(0, 1fr) auto minmax(0, 1fr); align-items: center; gap: 12px; min-height: 42px; padding: 0 12px; background: var(--bg1); border-bottom: 1px solid var(--bd); flex: none; }
.top-left { display: flex; align-items: center; gap: 10px; min-width: 0; }
.top-right { display: flex; align-items: center; gap: 8px; justify-content: flex-end; }
.top-center { display: flex; align-items: center; gap: 8px; white-space: nowrap; }
.brand-center { color: #fff; font-weight: 700; font-size: 13px; text-shadow: 0 1px 2px rgba(0,0,0,.35); display: inline-flex; align-items: center; gap: 6px; }
.brand-upg { display: inline-flex; align-items: center; gap: 4px; padding: 1px 6px; border-radius: 10px; background: rgba(255,255,255,.16); color: #fff; font-size: 11px; font-weight: 600; font-variant-numeric: tabular-nums; }
.brand-upg-icon { width: 16px; height: 16px; flex: none; overflow: visible; }
.brand-upg-icon.spin { animation: bupg-spin 1s linear infinite; }
@keyframes bupg-spin { to { transform: rotate(360deg); } }
.bupg-track { fill: none; stroke: rgba(255,255,255,.28); stroke-width: 2.4; }
.bupg-bar { fill: none; stroke: #7dd3fc; stroke-width: 2.4; stroke-linecap: round; transition: stroke-dashoffset .35s ease; }
.brand-upg-icon.spin .bupg-bar { stroke-dasharray: 16 40 !important; stroke-dashoffset: 0 !important; }
.bupg-arrow { fill: none; stroke: #fff; stroke-width: 1.8; stroke-linecap: round; stroke-linejoin: round; }
.top-center .app-ver { color: rgba(255,255,255,.88); }
.logo { display: flex; align-items: center; gap: 6px; color: var(--ac3); flex: none; }
.logo-icon { width: 22px; height: 22px; display: block; }
.center-upg-badge { background: var(--warn); color: #fff; border: none; border-radius: 8px; padding: 1px 8px; font-size: 11px; font-weight: 700; cursor: pointer; display: inline-flex; align-items: center; gap: 4px; font-family: ui-monospace, Consolas, monospace; white-space: nowrap; }
.center-upg-badge:hover { filter: brightness(1.08); }
.app-ver { color: var(--tx3); font-size: 12px; font-family: ui-monospace, Consolas, monospace; white-space: nowrap; }
.addproj { display: inline-flex; align-items: center; justify-content: center; gap: 6px; height: 32px; padding: 0 12px 0 9px; flex: none; background: linear-gradient(135deg, #ff7a00, #ffa21a); color: #fff; border: 1px solid #ffb347; border-radius: 8px; cursor: pointer; line-height: 1; white-space: nowrap; font-size: 13px; font-weight: 700; box-shadow: 0 2px 10px rgba(255, 122, 0, .45); transition: filter .15s, transform .15s, box-shadow .15s; }
.addproj-ico { display: block; flex: none; }
.addproj-label { display: inline-block; }
.addproj:hover { filter: brightness(1.1); transform: translateY(-1px); box-shadow: 0 3px 14px rgba(255, 122, 0, .6); }
.addproj.attention { animation: addproj-pulse 1.8s ease-in-out infinite; }
@keyframes addproj-pulse {
  0%, 100% { box-shadow: 0 2px 8px rgba(255, 122, 0, .35); }
  50% { box-shadow: 0 2px 16px 4px rgba(255, 122, 0, .7); }
}
.projpath { color: var(--tx5); font-size: 11px; font-family: ui-monospace, Consolas, monospace; flex: 1 1 auto; min-width: 0; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; line-height: 1.35; cursor: pointer; padding: 6px 0; }
.projpath:hover { color: var(--tx2); }
.proj-block { display: flex; flex-direction: column; gap: 1px; min-width: 0; flex: none; }
.proj-trigger { display: inline-flex; align-items: center; gap: 6px; max-width: 240px; background: var(--bg4); color: var(--tx); border: 1px solid var(--bd); border-radius: 4px; padding: 3px 8px; cursor: pointer; font-size: 13px; line-height: 1.2; }
.proj-trigger:hover { border-color: var(--ac2); }
.proj-trigger-name { min-width: 0; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.proj-caret { color: var(--tx4); font-size: 10px; flex: none; }
.proj-list { display: flex; flex-direction: column; gap: 2px; max-height: 320px; overflow: auto; }
.proj-item { display: flex; align-items: center; gap: 8px; padding: 6px 8px; border-radius: 6px; cursor: pointer; color: var(--tx2); }
.proj-item:hover { background: var(--bg4); }
.proj-item.on { color: var(--ac2); }
.proj-item.missing .proj-item-name, .proj-trigger-name.missing { text-decoration: line-through; }
.proj-item-name { flex: 1; min-width: 0; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.proj-item-missing { flex: none; color: var(--err, #e5534b); font-size: 11px; border: 1px solid var(--err, #e5534b); border-radius: 3px; padding: 0 4px; line-height: 1.5; white-space: nowrap; }
.proj-item-ts { flex: none; color: var(--tx4); font-size: 11px; }
.proj-item-del { flex: none; border: none; background: none; color: var(--tx4); cursor: pointer; font-size: 14px; line-height: 1; padding: 0 2px; }
.proj-item-del:hover { color: var(--danger, #d9534f); }
.proj-branches { margin-top: 6px; padding-top: 6px; border-top: 1px solid var(--bd); }
.proj-branches-head { display: flex; align-items: center; gap: 8px; padding: 2px 8px 6px; color: var(--tx4); font-size: 11px; text-transform: uppercase; }
.proj-branches-cur { margin-left: auto; color: var(--ac2); text-transform: none; font-family: ui-monospace, Consolas, monospace; }
.proj-branches-list { display: flex; flex-direction: column; gap: 2px; max-height: 200px; overflow: auto; }
.proj-branches-empty { padding: 2px 8px 6px; color: var(--tx5); font-size: 12px; }
.spacer { flex: 1; }
.theme-btn { background: var(--bg5); color: var(--tx); border: 1px solid var(--bd); border-radius: 4px; padding: 3px 9px; cursor: pointer; font-size: 14px; line-height: 1; }
.theme-btn:hover { border-color: var(--ac2); }
.power-btn { display: inline-flex; align-items: center; justify-content: center; }
.power-btn:hover { border-color: var(--err); color: var(--err); }
.power-btn:disabled { cursor: progress; opacity: .7; }
.power-btn.quitting { border-color: var(--err); color: var(--err); }
.power-ico.spin { animation: power-spin 1s linear infinite; }
@keyframes power-spin { to { transform: rotate(360deg); } }
.lang-btn { background: var(--bg5); color: var(--tx); border: 1px solid var(--bd); border-radius: 4px; padding: 3px 8px; cursor: pointer; font-size: 12px; line-height: 1; }
.lang-btn:hover { border-color: var(--ac2); }
.color-sel { background: var(--bg5); color: var(--tx); border: 1px solid var(--bd); border-radius: 4px; padding: 2px 6px; font-size: 12px; line-height: 1; }
.top.colored .logo, .top.colored .projpath, .top.colored .net { color: #fff; }
.top.colored .lang-btn, .top.colored .theme-btn { background: rgba(255,255,255,.16); color: #fff; border-color: rgba(255,255,255,.45); }
.top.colored .addproj { background: linear-gradient(135deg, #ff7a00, #ffa21a); color: #fff; border-color: #ffb347; }
.top.colored .color-sel { background: var(--bg1); color: var(--tx); border-color: rgba(255,255,255,.45); }
.top.colored .color-sel option { color: #111; background: #fff; }
.net { color: var(--warn); font-size: 12px; }
.main { flex: 1; display: flex; min-height: 0; }
.activity { width: 40px; background: var(--bg6); border-right: 1px solid var(--bd); display: flex; flex-direction: column; align-items: center; padding-top: 6px; gap: 2px; flex: none; }
.a-btn { background: none; border: none; color: var(--tx6); font-size: 17px; width: 34px; height: 30px; cursor: pointer; border-left: 2px solid transparent; }
.a-btn.on { color: var(--tx1); border-left-color: var(--ac); }
.a-btn.gearbot { margin-top: auto; margin-bottom: 8px; }
.side { width: 240px; background: var(--bg1); border-right: 1px solid var(--bd); overflow: auto; flex: none; }
.divider { width: 5px; flex: none; cursor: col-resize; background: transparent; margin: 0 -2px; z-index: 5; }
.divider:hover, .divider.on { background: var(--ac); opacity: .55; }
.center { flex: 1; min-width: 0; }
body.dragging-side { cursor: col-resize; user-select: none; }
.joinmask { position: fixed; inset: 0; background: rgba(0,0,0,.5); display: flex; align-items: center; justify-content: center; z-index: 100; }
.addcard { width: 420px; max-width: 92vw; background: var(--bg1); border: 1px solid var(--bd); border-radius: 8px; padding: 16px; box-shadow: 0 16px 48px rgba(0,0,0,.5); }
.addtitle { color: var(--tx1); font-weight: 700; margin-bottom: 10px; }
.addhint { color: var(--tx5); font-size: 12px; margin: -4px 0 10px; }
.addrow2 { display: flex; gap: 8px; }
.addrow2 input { flex: 1; min-width: 0; background: var(--bg4); border: 1px solid var(--bd); color: var(--tx); border-radius: 4px; padding: 6px 8px; box-sizing: border-box; }
.addchoose { background: var(--bg5); color: var(--tx); border: 1px solid var(--bd); border-radius: 4px; padding: 6px 12px; cursor: pointer; white-space: nowrap; }
.addchoose:hover { border-color: var(--ac2); }
.addacts { display: flex; justify-content: flex-end; gap: 8px; margin-top: 14px; }
.addacts .ghost { background: none; border: 1px solid var(--bd); color: var(--tx2); border-radius: 4px; padding: 4px 14px; cursor: pointer; }
.addacts .ok { background: var(--ac); color: var(--onac); border: none; border-radius: 4px; padding: 4px 16px; cursor: pointer; }
</style>
