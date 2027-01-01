<script setup lang="ts">
import { ref, watch, onMounted, onBeforeUnmount, computed } from 'vue';
import { nodeFp } from '../nodeKey';
import { useProjects } from '../useProjects';
import { useCodePrefs } from '../codePrefs';
import { useCodeGroups } from '../codeGroups';
import { t } from '../i18n';
import { ElMessageBox } from 'element-plus';
import { loadPipelineConfig, savePipelineConfig, startInit, getInitStatus, startDocAnalyze, applyDocAnalyze, startDocAudit, applyDocAudit, getDocAnalyzeStatus, getSolutionLatest, runSelfVerify, listPipelines, createPipeline, removePipeline, setActivePipeline, updatePipeline, scanPipelineSolutions, listRemoteServers, getRemoteEmbed, type RemoteServerInfo, type InitPhase, type InitJobResult, type DocAnalyzeDetectResult, type DocAnalyzeApplyResult, type DocAnalyzeAppliedRepo, type DocAuditReport, type DocAuditResult } from '../pipeline';
import AuditLogPanel from './AuditLogPanel.vue';
import { embedTargetValue, isEmbedMode } from '../embed';
import { detectDocDefaults, defaultDocPaths, normalizeDocRoot } from '../docDefaults';
import { pickErrorText } from '../pickFolder';
import { requestSchedulerOpen, pendingSchedulerOpen } from '../scheduler/schedulerIntent';
import SchedulerView from '../scheduler/SchedulerView.vue';
import GitStat from './GitStat.vue';
import RealCodeStat from './RealCodeStat.vue';
import SecretScan from './SecretScan.vue';
import GroupManager from './GroupManager.vue';
import DocStat from './DocStat.vue';
import AutoCommitTasks from './AutoCommitTasks.vue';
import PlanUploadCard from './PlanUploadCard.vue';
import PipelineTabs from './PipelineTabs.vue';
import ExecutorList from './ExecutorList.vue';
import ChannelsView from '../channels/ChannelsView.vue';
import type { useTerminal } from '../useTerminal';
import { DOC_SLOTS, DOC_GROUPS, createDocState, normalizeDocState, selectedDocDirs, type DocSlot, type DocState } from '../docUpdate';
import { CollabS2C } from '@devflow/shared/collab';

type ServerTab = `server:${string}`;
type StatTab = 'code' | 'docs' | 'docstats' | 'scheduler' | 'channels' | ServerTab;
type CodeTab = 'git' | 'real' | 'scan';
const props = defineProps<{
  projectRoot?: string;
  tab?: StatTab;
  hideTabs?: boolean;
  inlineDocs?: boolean;
  terminal?: ReturnType<typeof useTerminal>;
  projectId?: string | null;
  onOpenSession?: (sessionId: string, agent?: string, workflowPath?: string) => void;
}>();
const emit = defineEmits<{ (e: 'update:tab', v: StatTab): void }>();
const projectsApi = useProjects();

const { prefs, load: loadPrefs } = useCodePrefs();
const { load: loadGroups } = useCodeGroups();

const innerTab = ref<StatTab>(props.tab || 'scheduler');
const tab = computed<StatTab>({
  get: () => props.tab ?? innerTab.value,
  set: (v) => { innerTab.value = v; emit('update:tab', v); },
});
watch(() => props.tab, (v) => { if (v) innerTab.value = v; });
const codeTab = ref<CodeTab>('git');
watch(pendingSchedulerOpen, (v) => {
  if (v) tab.value = 'scheduler';
}, { immediate: true });
const remoteServers = ref<RemoteServerInfo[]>([]);
const visibleRemoteServers = computed(() => remoteServers.value.filter((s) => !!s && !!s.id && (s.ready === true || !s.error)));
function serverIdOfTab(k: string): string {
  const s = String(k || '');
  return s.startsWith('server:') ? s.slice('server:'.length) : '';
}
function serverTabId(id: string): ServerTab {
  return `server:${id}`;
}
const leftTabs = computed<StatTab[]>(() => {
  const base: StatTab[] = ['docs'];
  for (const s of visibleRemoteServers.value) base.push(serverTabId(s.id));
  base.push('scheduler', 'channels');
  return base;
});
const rightTabs: StatTab[] = ['docstats', 'code'];
function tabLabel(k: StatTab): string {
  const id = serverIdOfTab(k);
  if (id) {
    const base = t('codestat.tab.server');
    const s = visibleRemoteServers.value.find((x) => x.id === id);
    if (!s) return base;
    const addr = `${s.host}:${s.port}`;
    const name = String(s.name || '').trim();
    return name && name !== addr ? `${base} · ${name} (${addr})` : `${base} · ${addr}`;
  }
  return t('codestat.tab.' + k);
}
const isServerTab = computed(() => !!serverIdOfTab(tab.value));
const dirs = ref<string[]>(['']);
// 代码统计目录默认跟随当前工作目录；用户手动改过后仅当前会话生效，不保存
const dirsManual = ref(false);
const recents = ref<string[]>([]);
const pickIndex = ref(-1);
const pickOpen = ref(false);
const pickPath = ref('');
const pickError = ref('');
const groupOpen = ref(false);
let recentKey = 'devflow-codestat-recent';

// 「更新文档」页签：文档仓根目录 + 7 个实际目录（代码仓/知识库/方案仓/工作流/经验/技能/规则）+ 勾选，记住上次选择。
const docState = ref<DocState>(createDocState(''));
const docsGroupSlots = DOC_GROUPS[0].slots;
const opencodeGroupSlots = DOC_GROUPS[2].slots;
const codeLayout = ref<'auto' | 'subdir' | 'root'>('auto');
const codeRepoUrls = ref('');
const verifyRunning = ref(false);
const verifyError = ref('');
const verifyHint = ref('');
const verifyTaskId = ref('');
const verifyJobId = ref('');
async function startSelfVerify() {
  const verifyDir = String(docState.value.verify?.path || '').trim();
  const codeDir = String(docState.value.code?.path || '').trim();
  if (!verifyDir || !codeDir) {
    verifyError.value = t('codestat.docs.self_verify_need_dirs');
    return;
  }
  if (verifyRunning.value) return;
  verifyRunning.value = true;
  verifyError.value = '';
  verifyHint.value = '';
  verifyTaskId.value = '';
  verifyJobId.value = '';
  try {
    await persistDocState();
    const r = await runSelfVerify({ verifyDir, codeDir });
    if (r.error) throw new Error(r.error);
    if (r.taskId) verifyTaskId.value = String(r.taskId);
    if (r.jobId) verifyJobId.value = String(r.jobId);
    if (r.runError) throw new Error(r.runError);
    verifyHint.value = t('codestat.docs.self_verify_done', { job: r.jobId || '-' });
  } catch (e: any) {
    verifyError.value = t('codestat.docs.self_verify_failed', { msg: String(e?.message || e) });
  } finally {
    verifyRunning.value = false;
  }
}
function openVerifyTask() {
  if (!verifyTaskId.value && !verifyJobId.value) return;
  requestSchedulerOpen({
    selectOnly: true,
    ...(verifyTaskId.value ? { taskId: verifyTaskId.value } : {}),
    ...(verifyJobId.value ? { jobId: verifyJobId.value } : {}),
  });
}
const solutionLatestAt = ref(0);
let solutionLatestGen = 0;
let solutionLatestTimer: ReturnType<typeof setTimeout> | undefined;
function formatSolutionLatest(ms: number): string {
  if (!ms) return t('pipeline.solution_latest_none');
  const d = new Date(ms);
  const p = (n: number) => String(n).padStart(2, '0');
  return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())} ${p(d.getHours())}:${p(d.getMinutes())}:${p(d.getSeconds())}`;
}
const solutionLatestText = computed(() => formatSolutionLatest(solutionLatestAt.value));
function formatSolutionLatestDate(ms: number): string {
  if (!ms) return '';
  const d = new Date(ms);
  const p = (n: number) => String(n).padStart(2, '0');
  return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())} ${p(d.getHours())}:${p(d.getMinutes())}:${p(d.getSeconds())}`;
}
async function loadSolutionLatest() {
  const dir = String(docState.value.solution?.path || '').trim();
  const gen = ++solutionLatestGen;
  if (!dir) { solutionLatestAt.value = 0; return; }
  try {
    const r = await getSolutionLatest(dir);
    if (gen !== solutionLatestGen) return;
    solutionLatestAt.value = Number(r?.latestAt) || 0;
  } catch {
    if (gen === solutionLatestGen) solutionLatestAt.value = 0;
  }
}
watch(() => docState.value.solution?.path, () => {
  clearTimeout(solutionLatestTimer);
  solutionLatestTimer = setTimeout(() => { void loadSolutionLatest(); }, 400);
}, { flush: 'post' });
const codeFetching = ref(false);
const codeFetchHint = ref('');
const codeFetchError = ref('');
let docKey = 'devflow-codestat-doc-dirs';
let docSaveTimer: ReturnType<typeof setTimeout> | undefined;
let lastPromptedRoot = '';
const docRunning = ref(false);
const docError = ref('');
const autoDev = ref(false);
const autoMerge = ref(false);
const gateCheck = ref(false);
const watchOn = ref(false);
const watchBusy = ref(false);
const watchPending = ref(0);
const watchLastScan = ref(0);
let watchTimer: ReturnType<typeof setInterval> | undefined;
// 多流水线（多代码仓）页签：每个仓一份独立配置，同一时刻一个活动仓
const pipelines = ref<{ id: string; name: string; nameCustom?: boolean; solutionDir: string; codeDir: string; verifyDir?: string }[]>([]);
const activePipelineId = ref('');
// 目标分支（默认 master）
const baseBranch = ref('master');
const gitProvider = ref('auto');
const detectStartDate = ref('');
let lastDetectStartDate = '';
const configLoaded = ref(false);
let autoFillStartBusy = false;
// 检测开始时间为空时，自动填入方案仓最新文档时间（按日期，文本可手动修改）。
async function autoFillDetectStartFromLatest() {
  if (!configLoaded.value || autoFillStartBusy) return;
  if (String(detectStartDate.value || '').trim()) return;
  const day = formatSolutionLatestDate(solutionLatestAt.value);
  if (!day) return;
  autoFillStartBusy = true;
  detectStartDate.value = day;
  try {
    await saveDetectStartDate();
  } finally {
    autoFillStartBusy = false;
  }
}
watch([solutionLatestAt, configLoaded], () => { void autoFillDetectStartFromLatest(); });
interface DocResult { dir: string; ok: boolean; code?: string; message?: string }
const docResults = ref<DocResult[]>([]);
const docHint = ref('');
const docInitRunning = ref(false);
const docInitHint = ref('');
const initPhases = ref<InitPhase[]>([]);
const initWarnings = ref<string[]>([]);
const initErrors = ref<string[]>([]);
const initJobId = ref('');
const initTaskId = ref('');
const initUpdatedAt = ref(0);
const initBasePath = ref('');
const initAgentDialogOpen = ref(false);
const initAgentSessionId = ref('');
const initAgentId = ref('');
const initWorkflowPath = ref('');
function initSessionIdOf(res: InitJobResult | null | undefined): string {
  const fromPhase = (res?.phases || []).find((p) => p.id === 'generate' && p.sessionId)?.sessionId || '';
  return String(res?.agentSessionId || fromPhase || '').trim();
}
function openInitAgentSession() {
  const sid = initAgentSessionId.value.trim();
  if (!sid) return;
  initAgentDialogOpen.value = false;
  const wp = initWorkflowPath.value.trim();
  if (wp) props.onOpenSession?.(sid, initAgentId.value || undefined, wp);
  else props.onOpenSession?.(sid, initAgentId.value || undefined);
}
let initGen = 0;
const INIT_PHASE_IDS: InitPhase['id'][] = ['readme', 'clone', 'init', 'generate'];
function defaultInitPhases(): InitPhase[] {
  return INIT_PHASE_IDS.map((id) => ({ id, status: 'pending' }));
}
function normalizeInitPhases(list?: InitPhase[]): InitPhase[] {
  const byId = new Map((list || []).map((p) => [p.id, p]));
  return INIT_PHASE_IDS.map((id) => byId.get(id) || { id, status: 'pending' });
}
function stopInitPolling() {
  initGen += 1;
}
function sleep(ms: number) { return new Promise((resolve) => setTimeout(resolve, ms)); }
function initPhaseDetail(p: InitPhase): string {
  if (p.status === 'failed') return p.error ? String(p.error) : '';
  if (p.status === 'skipped') {
    const reason = p.reason || '';
    return reason ? t('codestat.docs.code_reason.' + reason) : '';
  }
  if (p.id === 'readme') {
    const n = Array.isArray(p.urls) ? p.urls.length : 0;
    const srcKey = ['manual', 'agent', 'regex', 'ai'].includes(String(p.source || '')) ? 'codestat.docs.init_source.' + p.source : '';
    return n ? t('codestat.docs.init_summary_readme', { count: n, source: srcKey ? t(srcKey) : '' }) : '';
  }
  if (p.id === 'clone') {
    const repos = Array.isArray(p.repos) ? p.repos : [];
    const count = (a: string) => repos.filter((r) => r.action === a).length;
    return t('codestat.docs.init_summary_clone', {
      cloned: count('cloned'), pulled: count('pulled'), exists: count('exists'), skipped: count('skipped'), failed: count('failed'),
    });
  }
  if (p.id === 'init') {
    return t('codestat.docs.init_summary_init', {
      dirs: Number(p.createdDirs) || 0,
      rules: Number(p.rules?.copied) || 0,
    });
  }
  return '';
}
function saveDocState() { void persistDocState(); }
function baseNameOfPath(p: string): string {
  const s = String(p || '').trim().replace(/[\\/]+$/, '');
  if (!s) return '';
  const segs = s.split(/[\\/]/).filter(Boolean);
  const last = segs[segs.length - 1] || '';
  return /^[A-Za-z]:$/.test(last) ? '' : last;
}
// 未手动改名时，选完目录后把流水线名字自动改成目录最后一级名称。
async function autoNamePipeline(dirPath?: string) {
  const id = activePipelineId.value;
  if (!id) return;
  const entry = pipelines.value.find((p) => p.id === id);
  if (!entry || entry.nameCustom) return;
  const dir = String(dirPath ?? '').trim()
    || String(docState.value.base.path || '').trim()
    || String(docState.value.solution.path || '').trim()
    || String(docState.value.code.path || '').trim();
  const name = baseNameOfPath(dir);
  if (!name || name === entry.name) return;
  try {
    const r = await updatePipeline(id, { name, nameCustom: false });
    const saved = r?.pipeline;
    entry.name = (saved && saved.name) || name;
    entry.nameCustom = saved ? saved.nameCustom === true : false;
  } catch { /* 保留旧名字 */ }
}
async function persistDocState() {
  try { localStorage.setItem(docKey, JSON.stringify(docState.value)); } catch { /* ignore */ }
  try {
    await fetch('/api/doc-update', {
      method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(docState.value),
    });
  } catch { /* 离线时保留本地，下次修改再同步 */ }
  // 同时把目录写回当前流水线（每仓独立配置）；文档仓重复则提示、不重复添加
  try {
    if (activePipelineId.value) {
      await updatePipeline(activePipelineId.value, {
        solutionDir: docState.value.solution?.path || '',
        codeDir: docState.value.code?.path || '',
        verifyDir: docState.value.verify?.path || '',
      });
    }
  } catch (e: any) {
    if (String(e?.message || '') === 'duplicate-dir') docHint.value = t('pipeline.duplicate_hint');
  }
}
watch(docState, () => { clearTimeout(docSaveTimer); docSaveTimer = setTimeout(saveDocState, 400); }, { deep: true });

// 开发自验证目录默认值：<文档仓>/docs/verify（文档仓根目录变化时优先用后端探测出的实际路径）。
function defaultVerifyPathFor(root: string): string {
  const normalized = normalizeDocRoot(root);
  return normalized ? defaultDocPaths(normalized).verify : '';
}
async function fillDefaultVerifyPath(root: string, { overwrite = false } = {}): Promise<boolean> {
  const current = String(docState.value.verify?.path || '').trim();
  if (current && !overwrite) return false;
  const next = defaultVerifyPathFor(root);
  if (!next || String(docState.value.verify.path || '').trim() === next) return false;
  docState.value.verify.path = next;
  return true;
}
// 选中/修改文档仓根目录后：按新根重新计算并回填下方各目录（保留已有勾选，已识别的目录自动勾选）。
async function autoFillFromBase(root: string) {
  const normalized = normalizeDocRoot(root);
  if (!normalized || normalized === lastPromptedRoot) return;
  let r;
  try { r = await detectDocDefaults(normalized, { create: false }); } catch { r = null; }
  if (r?.error) r = null;
  lastPromptedRoot = normalized;
  let filled = 0;
  for (const s of DOC_SLOTS) {
    let next = String(r?.paths?.[s] || '').trim();
    // 开发自验证目录即使后端未返回也要按默认路径填入，用户仍可手动修改。
    if (!next && s === 'verify') next = defaultDocPaths(normalized).verify;
    if (!next) continue;
    if (String(docState.value[s].path || '').trim() !== next) filled += 1;
    docState.value[s].path = next;
    if (r?.detected?.[s]) docState.value[s].selected = true;
  }
  if (filled) docHint.value = t('codestat.docs.autofill_done', { n: filled });
}

function applyInitSnapshot(s: { taskId?: string | null; lastUpdateTime?: number; result?: InitJobResult }) {
  if (s.taskId) initTaskId.value = String(s.taskId);
  const ts = Number(s.lastUpdateTime) || 0;
  if (ts) initUpdatedAt.value = ts;
  const res = s.result || {};
  if (Array.isArray(res.phases) && res.phases.length) initPhases.value = normalizeInitPhases(res.phases);
  if (Array.isArray(res.warnings)) initWarnings.value = res.warnings;
  if (Array.isArray(res.errors)) initErrors.value = res.errors;
  const wp = String(res.workflowPath || '').trim();
  if (wp) initWorkflowPath.value = wp;
  return res;
}
async function pollInitJob(jobId: string, gen: number): Promise<InitJobResult | null> {
  for (;;) {
    if (gen !== initGen) return null;
    const s = await getInitStatus({ jobId });
    const res = applyInitSnapshot(s);
    const st = Number(s.status);
    if (st !== 0 && st !== 3 && st !== 4) return res;
    await sleep(400);
  }
}
async function finalizeInit(final: InitJobResult | null, persist: boolean) {
  const phases = normalizeInitPhases(final?.phases);
  initPhases.value = phases;
  const clonePhase = phases.find((p) => p.id === 'clone');
  const codeDir = String(clonePhase?.codeDir || '').trim();
  if (codeDir) {
    docState.value.code.path = codeDir;
    docState.value.code.selected = true;
  }
  const errs = Array.isArray(final?.errors) ? final.errors : [];
  const warns = Array.isArray(final?.warnings) ? final.warnings : [];
  initErrors.value = errs;
  initWarnings.value = warns;
  await applyDetectedGitProvider(final?.gitProvider);
  docInitHint.value = errs.length ? t('codestat.docs.init_job_failed', { count: errs.length }) : t('codestat.docs.init_job_done');
  if (errs.length) docError.value = errs.join('; ');
  if (warns.length && !errs.length) codeFetchHint.value = warns.join('; ');
  const initSid = initSessionIdOf(final);
  if (initSid) {
    initAgentSessionId.value = initSid;
    initAgentId.value = String(final?.agentId || '');
  }
  const initWp = String(final?.workflowPath || '').trim();
  if (initWp) initWorkflowPath.value = initWp;
  if (!persist) return;
  await persistDocState();
  try {
    const st = await fetch('/api/doc-update').then((x) => (x.ok ? x.json() : null));
    if (st) {
      const cur = docState.value;
      const next = normalizeDocState(st, props.projectRoot || '');
      const curBase = String(cur.base.path || '').trim();
      if (curBase) { next.base.path = curBase; next.base.selected = true; }
      for (const s of DOC_SLOTS) {
        const p = String(cur[s]?.path || '').trim();
        if (p) { next[s].path = p; next[s].selected = !!cur[s].selected; }
      }
      if (codeDir) { next.code.path = codeDir; next.code.selected = true; }
      docState.value = next;
    }
  } catch { /* ignore refresh failure */ }
  if (initSid) initAgentDialogOpen.value = true;
}
function openInitTask() {
  if (!initJobId.value && !initTaskId.value) return;
  requestSchedulerOpen({
    selectOnly: true,
    ...(initTaskId.value ? { taskId: initTaskId.value } : {}),
    ...(initJobId.value ? { jobId: initJobId.value } : {}),
  });
}
// 页面刷新后按当前 base 恢复初始化进度与作业入口；运行中则继续轮询。
async function restoreInit(baseInput?: string) {
  const root = normalizeDocRoot(String(baseInput ?? docState.value.base.path ?? '').trim());
  if (!root || codeFetching.value) return;
  stopInitPolling();
  const gen = initGen;
  let s;
  try { s = await getInitStatus({ base: root }); } catch { return; }
  if (gen !== initGen || !s?.jobId) return;
  initJobId.value = String(s.jobId);
  initBasePath.value = root;
  applyInitSnapshot(s);
  if (!initPhases.value.length) initPhases.value = defaultInitPhases();
  const st = Number(s.status);
  if (st !== 0 && st !== 3 && st !== 4) {
    await finalizeInit(s.result || null, false);
    return;
  }
  codeFetching.value = true;
  docInitRunning.value = true;
  codeFetchError.value = '';
  docError.value = '';
  try {
    const final = await pollInitJob(String(s.jobId), gen);
    if (!final || gen !== initGen) return;
    await finalizeInit(final, true);
  } catch (e: any) {
    if (gen !== initGen) return;
    codeFetchError.value = t('codestat.docs.code_fetch_failed', { msg: e?.message || String(e) });
  } finally {
    if (gen === initGen) {
      codeFetching.value = false;
      docInitRunning.value = false;
    }
  }
}
// 解析界面输入：每项为代码仓 URL，URL 后可跟分支（如 `url master`）；支持换行/空格/逗号分隔多项。
function parseInitRepoInput(text: string): { url: string; branch?: string }[] {
  const tokens = String(text || '').split(/[\s,;]+/).map((s) => s.trim()).filter(Boolean);
  const out: { url: string; branch?: string }[] = [];
  let cur: { url: string; branch?: string } | null = null;
  for (const tk of tokens) {
    if (/^(https?:\/\/|git@)/i.test(tk)) {
      cur = { url: tk };
      out.push(cur);
    } else if (cur && !cur.branch) {
      cur.branch = tk;
    }
  }
  return out;
}
// 智能初始化：手动填写的代码仓地址（或读 README / AI 从文档识别）→ clone/pull 到 <base>/code → 文档目录初始化 → 初始化工作流按代码仓补足知识库与 .opencode 配置。
async function runSmartInit(baseInput?: string) {
  const raw = String(baseInput ?? docState.value.base.path ?? '').trim();
  const root = normalizeDocRoot(raw);
  if (!root) { codeFetchError.value = t('codestat.docs.defaults_need_root'); return; }
  if (root !== docState.value.base.path) docState.value.base.path = root;
  if (codeFetching.value && initBasePath.value === root && initJobId.value) return;
  try {
    const si = await getInitStatus({ base: root });
    if (si?.jobId && isActiveJobStatus(Number(si.status))) {
      docHint.value = t('codestat.docs.init_already_running');
      void restoreInit(root);
      return;
    }
  } catch { /* continue with start */ }
  stopInitPolling();
  const gen = initGen;
  codeFetching.value = true;
  docInitRunning.value = true;
  codeFetchError.value = '';
  codeFetchHint.value = '';
  docError.value = '';
  docInitHint.value = '';
  initWarnings.value = [];
  initErrors.value = [];
  initJobId.value = '';
  initTaskId.value = '';
  initUpdatedAt.value = 0;
  initWorkflowPath.value = '';
  initBasePath.value = root;
  initPhases.value = defaultInitPhases();
  let jobId = '';
  try {
    const repos = parseInitRepoInput(codeRepoUrls.value);
    const r = await startInit(root, repos);
    if (r.error) throw new Error(r.error);
    if (r.taskId) initTaskId.value = String(r.taskId);
    jobId = String(r.jobId || '');
    initJobId.value = jobId;
    if (!jobId && !r.deduped) throw new Error('no-job');
    if (r.deduped && !jobId) {
      const byBase = await getInitStatus({ base: root });
      applyInitSnapshot(byBase);
      jobId = String(byBase.jobId || '');
      initJobId.value = jobId;
      if (!jobId) throw new Error('no-job');
    }
    const final = await pollInitJob(jobId, gen);
    if (!final || gen !== initGen) return;
    await finalizeInit(final, true);
  } catch (e: any) {
    if (gen !== initGen) return;
    codeFetchError.value = t('codestat.docs.code_fetch_failed', { msg: e?.message || String(e) });
  } finally {
    if (gen === initGen) {
      codeFetching.value = false;
      docInitRunning.value = false;
    }
  }
}

// —— AI 识别目录 / 代码仓（docscan detect + apply）——
const aiAnalyzeRunning = ref(false);
const aiAnalyzeJobId = ref('');
const aiAnalyzeTaskId = ref('');
const aiAnalyzeBase = ref('');
const aiAnalyzeSessionId = ref('');
const aiAnalyzeAgentId = ref('');
const aiAnalyzeWorkflowPath = ref('');
const aiProgressOpen = ref(false);
const aiScanChecking = ref(false);
const aiRestoredPrev = ref(false);
const aiAnalyzePhase = ref<'detect' | 'apply'>('detect');
const aiAnalyzeStatus = ref(-1);
const aiAnalyzeUpdatedAt = ref(0);
const aiScanStatusText = computed(() => {
  if (aiApplyRunning.value || aiAnalyzePhase.value === 'apply') return t('codestat.docs.ai_analyze_apply_running');
  if (aiAnalyzeStatus.value === 0) return t('codestat.docs.ai_scan_queued');
  if (aiAnalyzeStatus.value === 3) return t('codestat.docs.ai_scan_running');
  if (aiAnalyzeStatus.value === 4) return t('codestat.docs.ai_scan_pending');
  return t('codestat.docs.ai_analyzing');
});
type AiSlotRow = { checked: boolean; path: string; detected: string; current: string; source: 'ai' | 'default'; differs: boolean };
type AiRepoRow = { enabled: boolean; url: string; branch: string; localPath: string; targetDir: string; name: string };
const aiDialogOpen = ref(false);
const aiSlots = ref<Record<string, AiSlotRow>>({});
const aiRepos = ref<AiRepoRow[]>([]);
const aiApplyRunning = ref(false);
const appliedSlots = ref<Record<string, string>>({});
const appliedRepos = ref<DocAnalyzeAppliedRepo[]>([]);
let aiGen = 0;
const appliedSlotRows = computed(() => Object.entries(appliedSlots.value).map(([slot, path]) => ({
  slot, label: t('codestat.docs.' + slot), path,
})));
const aiSlotRows = computed(() => DOC_SLOTS.map((slot) => ({
  slot,
  label: t('codestat.docs.' + slot),
  ...(aiSlots.value[slot] || { checked: false, path: '', detected: '', current: '', source: 'default' as const, differs: false }),
})));
const aiDiffSlots = computed(() => aiSlotRows.value.filter((r) => r.differs));
const aiHasDiff = computed(() => aiDiffSlots.value.length > 0);
function normComparePath(p: string): string {
  return String(p || '').trim().replace(/\\/g, '/').replace(/\/+$/, '').toLowerCase();
}
function closeAiDialog() { aiDialogOpen.value = false; }
function aiActionLabel(action: string): string {
  const key = 'codestat.docs.ai_analyze_action_' + action;
  const s = t(key);
  return s === key ? action : s;
}
function aiErrText(code: string): string {
  const c = String(code || '').trim();
  if (c === 'no-workflow') return t('codestat.docs.ai_analyze_err_no_workflow');
  if (c === 'agent-failed') return t('codestat.docs.ai_analyze_err_agent_failed');
  if (c === 'timeout') return t('codestat.docs.ai_analyze_err_timeout');
  if (c === 'bad-json') return t('codestat.docs.ai_analyze_err_bad_json');
  return t('codestat.docs.ai_analyze_err_generic', { msg: c });
}
async function pollDocAnalyze(jobId: string, gen: number): Promise<(DocAnalyzeDetectResult & DocAnalyzeApplyResult) | null> {
  for (;;) {
    if (gen !== aiGen) return null;
    const s = await getDocAnalyzeStatus({ jobId });
    if (gen !== aiGen) return null;
    const res = (s.result || {}) as (DocAnalyzeDetectResult & DocAnalyzeApplyResult);
    aiAnalyzeStatus.value = Number(s.status);
    if (s.lastUpdateTime) aiAnalyzeUpdatedAt.value = Number(s.lastUpdateTime);
    const sid = String(res.agentSessionId || '').trim();
    if (sid) aiAnalyzeSessionId.value = sid;
    if (res.agentId) aiAnalyzeAgentId.value = String(res.agentId);
    const wp = String((res as any).workflowPath || '').trim();
    if (wp) aiAnalyzeWorkflowPath.value = wp;
    const st = Number(s.status);
    if (st !== 0 && st !== 3 && st !== 4) return res;
    await sleep(400);
  }
}
function openAiAnalyzeSession() {
  const sid = aiAnalyzeSessionId.value.trim();
  if (!sid) return;
  const wp = aiAnalyzeWorkflowPath.value.trim();
  if (wp) props.onOpenSession?.(sid, aiAnalyzeAgentId.value || undefined, wp);
  else props.onOpenSession?.(sid, aiAnalyzeAgentId.value || undefined);
}
function closeAiProgress() { aiProgressOpen.value = false; }
function openAiTask() {
  if (!aiAnalyzeJobId.value && !aiAnalyzeTaskId.value) return;
  requestSchedulerOpen({
    selectOnly: true,
    ...(aiAnalyzeTaskId.value ? { taskId: aiAnalyzeTaskId.value } : {}),
    ...(aiAnalyzeJobId.value ? { jobId: aiAnalyzeJobId.value } : {}),
  });
}
async function enableWatchAfterAnalyze() {
  try {
    const r = await fetch('/api/pipeline/watch', {
      method: 'POST', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ enabled: true }),
    });
    const j = await r.json().catch(() => ({}));
    if (!r.ok) throw new Error(j?.error || `HTTP ${r.status}`);
    watchOn.value = !!j.running;
    watchPending.value = Number(j.pending || 0);
    watchLastScan.value = Number(j.lastScanAt || 0);
    if (j.config) {
      autoDev.value = !!j.config.autoDev; autoMerge.value = !!j.config.autoMerge;
      gateCheck.value = j.config.gateCheck === true; gitProvider.value = j.config.gitProvider || 'auto';
      detectStartDate.value = j.config.detectStartDate || '';
      lastDetectStartDate = detectStartDate.value;
    }
    docHint.value = t('codestat.docs.ai_analyze_watch_started');
  } catch (e: any) {
    docError.value = t('codestat.docs.ai_analyze_watch_failed', { msg: e?.message || String(e) });
  }
}
async function applyDefaultBlanks(root: string) {
  let paths: Record<string, string> = {};
  try {
    const r = await detectDocDefaults(root, { create: true });
    if (r && !r.error && r.paths) paths = r.paths as Record<string, string>;
  } catch { /* ignore */ }
  if (paths.base) { docState.value.base.path = paths.base; docState.value.base.selected = true; }
  for (const s of DOC_SLOTS) {
    const cur = String(docState.value[s]?.path || '').trim();
    if (s === 'verify') {
      const dv = String(paths[s] || '').trim() || defaultVerifyPathFor(root);
      if (dv) { docState.value[s].path = dv; docState.value[s].selected = true; }
      continue;
    }
    if (cur) { docState.value[s].selected = true; continue; }
    const next = String(paths[s] || '').trim();
    if (!next) continue;
    docState.value[s].path = next;
    docState.value[s].selected = true;
  }
  lastPromptedRoot = docState.value.base.path.trim();
  docHint.value = t('codestat.docs.ai_analyze_fallback_defaults');
}
function openAiConfirmDialog(result: DocAnalyzeDetectResult) {
  const rows: Record<string, AiSlotRow> = {};
  for (const s of DOC_SLOTS) {
    const current = String(docState.value[s]?.path || '').trim();
    const detected = String(result.slots?.[s] || '').trim();
    const source: 'ai' | 'default' = result.sources?.[s] === 'ai' ? 'ai' : 'default';
    const differs = !!(current && detected && normComparePath(current) !== normComparePath(detected));
    const checked = !!(detected && (!current || (differs && source === 'ai')));
    rows[s] = { checked, path: detected, detected, current, source, differs };
  }
  aiSlots.value = rows;
  aiRepos.value = (Array.isArray(result.repos) ? result.repos : [])
    .filter((r) => r && String(r.url || '').trim())
    .map((r) => ({
      enabled: true,
      url: String(r.url || ''),
      branch: String(r.branch || ''),
      localPath: String(r.localPath || ''),
      targetDir: String(r.targetDir || ''),
      name: String(r.name || ''),
    }));
  aiDialogOpen.value = true;
}
async function pollAndShowDocAnalyze(jobId: string, root: string, gen: number): Promise<{ ok: boolean; aborted: boolean }> {
  aiAnalyzeJobId.value = jobId;
  const result = await pollDocAnalyze(jobId, gen);
  if (!result || gen !== aiGen) return { ok: false, aborted: true };
  if (result.agentSessionId) aiAnalyzeSessionId.value = String(result.agentSessionId);
  if (result.agentId) aiAnalyzeAgentId.value = String(result.agentId);
  const wp = String((result as any).workflowPath || '').trim();
  if (wp) aiAnalyzeWorkflowPath.value = wp;
  aiProgressOpen.value = false;
  if (!result.ok) {
    docError.value = aiErrText(result.error || (result.errors && result.errors[0]) || 'agent-failed');
    await applyDefaultBlanks(root);
    await persistDocState();
    return { ok: false, aborted: false };
  }
  await applyDetectedGitProvider(result.gitProvider);
  openAiConfirmDialog(result);
  docHint.value = t('codestat.docs.ai_analyze_done');
  return { ok: true, aborted: false };
}
async function confirmAiDialog(replace: boolean) {
  if (aiApplyRunning.value) return;
  const root = normalizeDocRoot(aiAnalyzeBase.value || docState.value.base.path.trim());
  if (!root) { aiDialogOpen.value = false; return; }
  aiGen += 1; const gen = aiGen;
  const slotsPayload: Record<string, string> = {};
  for (const s of DOC_SLOTS) {
    const row = aiSlots.value[s];
    const current = String(docState.value[s]?.path || '').trim();
    const detected = String(row?.detected || '').trim();
    const next = replace
      ? ((row?.checked && detected) ? detected : (current || detected))
      : (current || detected);
    if (!next) continue;
    slotsPayload[s] = next;
    docState.value[s].path = next;
    docState.value[s].selected = true;
  }
  if (!String(slotsPayload.verify || '').trim()) {
    const verifyDefault = defaultVerifyPathFor(root);
    if (verifyDefault) {
      slotsPayload.verify = verifyDefault;
      docState.value.verify.path = verifyDefault;
      docState.value.verify.selected = true;
    }
  }
  appliedSlots.value = { ...slotsPayload };
  appliedRepos.value = [];
  aiDialogOpen.value = false;
  await persistDocState();
  const repos = aiRepos.value
    .filter((r) => r.enabled && r.url.trim())
    .map((r) => ({
      url: r.url.trim(),
      branch: r.branch.trim() || null,
      name: r.name || null,
      targetDir: r.targetDir.trim() || null,
      enabled: true,
    }));
  aiApplyRunning.value = true;
  aiAnalyzeRunning.value = true;
  aiRestoredPrev.value = false;
  aiAnalyzePhase.value = 'apply';
  aiAnalyzeStatus.value = -1;
  docError.value = '';
  docHint.value = '';
  let chain = false;
  try {
    const r = await applyDocAnalyze(root, repos, slotsPayload);
    if (r.error) throw new Error(r.error);
    if (r.taskId) aiAnalyzeTaskId.value = String(r.taskId);
    let jobId = String(r.jobId || '');
    if (!jobId && r.deduped) {
      const st = await getDocAnalyzeStatus({ base: root, mode: 'apply' });
      jobId = String(st.jobId || '');
      if (st.taskId) aiAnalyzeTaskId.value = String(st.taskId);
    }
    if (!jobId) throw new Error('no-job');
    aiAnalyzeJobId.value = jobId;
    const res = await pollDocAnalyze(jobId, gen) as DocAnalyzeApplyResult | null;
    if (!res || gen !== aiGen) return;
    const appliedList = Array.isArray(res.repos) ? res.repos : [];
    appliedRepos.value = appliedList;
    await applyDetectedGitProvider(res.gitProvider);
    const codePath = String(res.codePath || '').trim();
    if (codePath && !docState.value.code.path.trim()) {
      docState.value.code.path = codePath;
      docState.value.code.selected = true;
      await persistDocState();
    }
    const errs = Array.isArray(res.errors) ? res.errors : [];
    if (res.ok === false || errs.length) {
      docError.value = t('codestat.docs.ai_analyze_apply_failed') + (errs[0] || res.error ? ': ' + (errs[0] || res.error) : '');
    } else {
      docHint.value = t('codestat.docs.ai_analyze_apply_done');
    }
    const repoLines = appliedList
      .filter((x) => x && x.url)
      .map((x) => [String(x.url), String(x.branch || '').trim()].filter(Boolean).join(' '));
    if (repoLines.length) codeRepoUrls.value = repoLines.join('\n');
    else if (repos.length) codeRepoUrls.value = repos.map((x) => [x.url, String(x.branch || '').trim()].filter(Boolean).join(' ')).join('\n');
    chain = true;
  } catch (e: any) {
    if (gen === aiGen) docError.value = aiErrText(e?.message || String(e));
  } finally {
    if (gen === aiGen) { aiApplyRunning.value = false; aiAnalyzeRunning.value = false; }
  }
  if (chain && gen === aiGen) await continueDocAnalyzeChain(root, gen, true);
}
async function continueDocAnalyzeChain(root: string, gen: number, ok: boolean) {
  if (gen !== aiGen) return;
  if (ok) await enableWatchAfterAnalyze();
  await persistDocState();
  await runSmartInit(root);
  if (gen !== aiGen) return;
  await runDocAudit(root, docState.value.code.path || '');
  if (gen !== aiGen) return;
  await triggerSolutionScan();
}
function isActiveJobStatus(st: number): boolean {
  return st === 0 || st === 3 || st === 4;
}
async function activeInitOrScan(root: string): Promise<'init' | 'scan' | ''> {
  try {
    const si = await getInitStatus({ base: root });
    if (si?.jobId && isActiveJobStatus(Number(si.status))) return 'init';
  } catch { /* ignore */ }
  for (const mode of ['detect', 'apply'] as const) {
    try {
      const ss = await getDocAnalyzeStatus({ base: root, mode });
      if (ss?.jobId && isActiveJobStatus(Number(ss.status))) return 'scan';
    } catch { /* ignore */ }
  }
  return '';
}
async function runDocAnalyze() {
  const root = normalizeDocRoot(docState.value.base.path.trim());
  if (!root) { docError.value = t('codestat.docs.defaults_need_root'); return; }
  if (aiAnalyzeRunning.value || aiApplyRunning.value || docInitRunning.value || aiScanChecking.value) return;
  if (docState.value.base.path !== root) docState.value.base.path = root;
  aiScanChecking.value = true;
  let active: 'init' | 'scan' | '' = '';
  try {
    active = await activeInitOrScan(root);
  } finally {
    aiScanChecking.value = false;
  }
  if (active) {
    docHint.value = t('codestat.docs.init_already_running');
    if (active === 'init') void restoreInit(root);
    else void restoreDocAnalyze(root);
    return;
  }
  aiGen += 1; const gen = aiGen;
  aiScanChecking.value = false;
  aiRestoredPrev.value = false;
  aiAnalyzePhase.value = 'detect';
  aiAnalyzeStatus.value = -1;
  aiAnalyzeUpdatedAt.value = 0;
  aiAnalyzeRunning.value = true;
  aiProgressOpen.value = true;
  docError.value = '';
  docHint.value = '';
  aiAnalyzeBase.value = root;
  aiAnalyzeJobId.value = '';
  aiAnalyzeTaskId.value = '';
  aiAnalyzeSessionId.value = '';
  aiAnalyzeAgentId.value = '';
  aiAnalyzeWorkflowPath.value = '';
  let fallbackChain = false;
  try {
    await persistDocState();
    const r = await startDocAnalyze(root);
    if (r.error) throw new Error(r.error);
    if (r.taskId) aiAnalyzeTaskId.value = String(r.taskId);
    let jobId = String(r.jobId || '');
    if (!jobId && r.deduped) {
      const st = await getDocAnalyzeStatus({ base: root, mode: 'detect' });
      jobId = String(st.jobId || '');
      if (st.taskId) aiAnalyzeTaskId.value = String(st.taskId);
    }
    if (!jobId) throw new Error('no-job');
    await pollAndShowDocAnalyze(jobId, root, gen);
  } catch (e: any) {
    if (gen !== aiGen) return;
    aiProgressOpen.value = false;
    docError.value = aiErrText(e?.message || String(e));
    await applyDefaultBlanks(root);
    await persistDocState();
    fallbackChain = true;
  } finally {
    if (gen === aiGen) aiAnalyzeRunning.value = false;
  }
  if (fallbackChain && gen === aiGen) await continueDocAnalyzeChain(root, gen, false);
}
// 页面刷新/再次进入时：若有正在运行的目录识别扫描任务，直接恢复展示并继续轮询（不再新增任务）；
// 第一个扫描工作流结束后展示识别结果与配置差异确认，用户确认后才发起第二个初始化工作流。
async function restoreDocAnalyze(baseInput?: string) {
  const root = normalizeDocRoot(String(baseInput ?? docState.value.base.path ?? '').trim());
  if (!root || aiAnalyzeRunning.value || aiApplyRunning.value || docInitRunning.value || aiScanChecking.value) return;
  let s: any = null;
  let phase: 'detect' | 'apply' = 'detect';
  aiScanChecking.value = true;
  try {
    const sd = await getDocAnalyzeStatus({ base: root, mode: 'detect' });
    if (sd?.jobId && isActiveJobStatus(Number(sd.status))) { s = sd; phase = 'detect'; }
    else {
      const sa = await getDocAnalyzeStatus({ base: root, mode: 'apply' });
      if (sa?.jobId && isActiveJobStatus(Number(sa.status))) { s = sa; phase = 'apply'; }
    }
  } catch { s = null; } finally { aiScanChecking.value = false; }
  const jobId = String(s?.jobId || '');
  if (!jobId) return;
  aiGen += 1;
  const gen = aiGen;
  aiRestoredPrev.value = true;
  aiAnalyzePhase.value = phase;
  aiAnalyzeStatus.value = Number(s.status);
  if (s.lastUpdateTime) aiAnalyzeUpdatedAt.value = Number(s.lastUpdateTime);
  aiAnalyzeRunning.value = true;
  aiApplyRunning.value = phase === 'apply';
  aiProgressOpen.value = true;
  aiAnalyzeBase.value = root;
  aiAnalyzeJobId.value = jobId;
  aiAnalyzeTaskId.value = String(s.taskId || '');
  aiAnalyzeSessionId.value = String((s.result as any)?.agentSessionId || '');
  aiAnalyzeAgentId.value = String((s.result as any)?.agentId || '');
  aiAnalyzeWorkflowPath.value = String((s.result as any)?.workflowPath || '');
  try {
    if (phase === 'apply') {
      const res = await pollDocAnalyze(jobId, gen) as DocAnalyzeApplyResult | null;
      if (!res || gen !== aiGen) return;
      aiProgressOpen.value = false;
      appliedRepos.value = Array.isArray(res.repos) ? res.repos : [];
      const errs = Array.isArray(res.errors) ? res.errors : [];
      if (res.ok === false || errs.length) {
        docError.value = t('codestat.docs.ai_analyze_apply_failed') + (errs[0] || res.error ? ': ' + (errs[0] || res.error) : '');
      } else {
        docHint.value = t('codestat.docs.ai_analyze_apply_done');
      }
    } else {
      await pollAndShowDocAnalyze(jobId, root, gen);
    }
  } catch {
    if (gen !== aiGen) return;
    aiProgressOpen.value = false;
  } finally {
    if (gen === aiGen) { aiAnalyzeRunning.value = false; aiApplyRunning.value = false; }
  }
}

// —— 文档梳理（audit 报告 + 确认后 audit-write 写入）——
const auditRunning = ref(false);
const auditWriteRunning = ref(false);
const auditJobId = ref('');
const auditTaskId = ref('');
const auditSessionId = ref('');
const auditAgentId = ref('');
const auditWorkflowPath = ref('');
const auditError = ref('');
const auditHint = ref('');
const auditReport = ref<DocAuditReport | null>(null);
const auditWriteResult = ref<DocAuditResult | null>(null);
const auditBase = ref('');
const auditCodePath = ref('');
let auditGen = 0;
function auditErrText(code: string): string {
  const c = String(code || '').trim();
  if (c === 'no-code') return t('codestat.docs.audit_err_no_code');
  if (c === 'no-workflow') return t('codestat.docs.audit_err_no_workflow');
  if (c === 'bad-json') return t('codestat.docs.audit_err_bad_json');
  if (c === 'timeout') return t('codestat.docs.audit_err_timeout');
  if (c === 'agent-failed') return t('codestat.docs.audit_err_agent_failed');
  return t('codestat.docs.audit_err_generic', { msg: c });
}
function emptyAuditReport(): DocAuditReport {
  return { summary: '', docsIssues: [], utils: [], reuseGuidelines: [], proposedChanges: [] };
}
async function pollAudit(jobId: string, gen: number): Promise<DocAuditResult | null> {
  for (;;) {
    if (gen !== auditGen) return null;
    const s = await getDocAnalyzeStatus({ jobId });
    if (gen !== auditGen) return null;
    const res = (s.result || {}) as DocAuditResult;
    const sid = String(res.agentSessionId || '').trim();
    if (sid) auditSessionId.value = sid;
    if (res.agentId) auditAgentId.value = String(res.agentId);
    const wp = String(res.workflowPath || '').trim();
    if (wp) auditWorkflowPath.value = wp;
    const st = Number(s.status);
    if (st !== 0 && st !== 3 && st !== 4) return res;
    await sleep(400);
  }
}
function openAuditSession() {
  const sid = auditSessionId.value.trim();
  if (!sid) return;
  const wp = auditWorkflowPath.value.trim();
  if (wp) props.onOpenSession?.(sid, auditAgentId.value || undefined, wp);
  else props.onOpenSession?.(sid, auditAgentId.value || undefined);
}
function openAuditTask() {
  if (!auditJobId.value && !auditTaskId.value) return;
  requestSchedulerOpen({
    selectOnly: true,
    ...(auditTaskId.value ? { taskId: auditTaskId.value } : {}),
    ...(auditJobId.value ? { jobId: auditJobId.value } : {}),
  });
}
// 方案仓有更新（含已完成方案再次更新）时，立即触发代码生成与自验证（自验证包含在开发工作流中）。
async function triggerSolutionScan() {
  const sol = String(docState.value.solution?.path || '').trim();
  if (!sol) return;
  try {
    const r = await scanPipelineSolutions(activePipelineId.value || undefined);
    const n = Array.isArray(r?.targets) ? r.targets.length : 0;
    if (n > 0) {
      docHint.value = t('codestat.docs.solution_scan_triggered', { n });
      window.setTimeout(() => { void loadWatch(); }, 600);
    } else {
      docHint.value = t('codestat.docs.solution_scan_none');
    }
  } catch { /* 扫描失败不影响文档更新结果 */ }
}
async function runDocAudit(baseInput?: string, codePathInput?: string) {
  const root = normalizeDocRoot(String(baseInput ?? docState.value.base.path ?? '').trim());
  if (!root) { auditError.value = t('codestat.docs.defaults_need_root'); return; }
  if (auditRunning.value || auditWriteRunning.value) return;
  auditGen += 1;
  const gen = auditGen;
  auditRunning.value = true;
  auditError.value = '';
  auditHint.value = '';
  auditReport.value = null;
  auditWriteResult.value = null;
  auditJobId.value = '';
  auditTaskId.value = '';
  auditSessionId.value = '';
  auditAgentId.value = '';
  auditWorkflowPath.value = '';
  auditBase.value = root;
  auditCodePath.value = String(codePathInput || docState.value.code.path || '').trim();
  try {
    const r = await startDocAudit(root, auditCodePath.value || undefined);
    if (r.error) throw new Error(r.error);
    if (r.taskId) auditTaskId.value = String(r.taskId);
    let jobId = String(r.jobId || '');
    if (!jobId && r.deduped) {
      const st = await getDocAnalyzeStatus({ base: root, mode: 'audit' });
      jobId = String(st.jobId || '');
      if (st.taskId) auditTaskId.value = String(st.taskId);
    }
    if (!jobId) throw new Error('no-job');
    auditJobId.value = jobId;
    const result = await pollAudit(jobId, gen);
    if (!result || gen !== auditGen) return;
    if (result.agentSessionId) auditSessionId.value = String(result.agentSessionId);
    if (result.agentId) auditAgentId.value = String(result.agentId);
    if (result.ok === false || result.error) {
      auditError.value = auditErrText(result.error || 'agent-failed');
      return;
    }
    auditReport.value = result.report && typeof result.report === 'object' ? result.report : emptyAuditReport();
    if (result.codePath) auditCodePath.value = String(result.codePath);
    auditRunning.value = false;
    await confirmAuditWrite();
  } catch (e: any) {
    if (gen === auditGen) auditError.value = auditErrText(e?.message || String(e));
  } finally {
    if (gen === auditGen) auditRunning.value = false;
  }
}
async function confirmAuditWrite() {
  if (auditWriteRunning.value || !auditReport.value) return;
  const root = normalizeDocRoot(auditBase.value || docState.value.base.path || '');
  if (!root) return;
  auditGen += 1;
  const gen = auditGen;
  auditWriteRunning.value = true;
  auditError.value = '';
  auditHint.value = '';
  auditWriteResult.value = null;
  auditJobId.value = '';
  auditTaskId.value = '';
  auditSessionId.value = '';
  auditAgentId.value = '';
  auditWorkflowPath.value = '';
  try {
    const r = await applyDocAudit(root, auditReport.value, auditCodePath.value || undefined);
    if (r.error) throw new Error(r.error);
    if (r.taskId) auditTaskId.value = String(r.taskId);
    let jobId = String(r.jobId || '');
    if (!jobId && r.deduped) {
      const st = await getDocAnalyzeStatus({ base: root, mode: 'audit-write' });
      jobId = String(st.jobId || '');
      if (st.taskId) auditTaskId.value = String(st.taskId);
    }
    if (!jobId) throw new Error('no-job');
    auditJobId.value = jobId;
    const result = await pollAudit(jobId, gen);
    if (!result || gen !== auditGen) return;
    if (result.agentSessionId) auditSessionId.value = String(result.agentSessionId);
    if (result.agentId) auditAgentId.value = String(result.agentId);
    auditWriteResult.value = result;
    if (result.ok === false || result.error) {
      auditError.value = t('codestat.docs.audit_write_failed', { msg: result.error || 'failed' });
      return;
    }
    const files = Array.isArray(result.updatedFiles) ? result.updatedFiles : [];
    auditHint.value = files.length ? t('codestat.docs.audit_write_done_files', { n: files.length }) : t('codestat.docs.audit_write_done');
  } catch (e: any) {
    if (gen === auditGen) auditError.value = t('codestat.docs.audit_write_failed', { msg: String(e?.message || e) });
  } finally {
    if (gen === auditGen) auditWriteRunning.value = false;
  }
}

async function onBaseChange() {
  const root = normalizeDocRoot(docState.value.base.path);
  if (docState.value.base.path !== root) docState.value.base.path = root;
  if (!root) return;
  docState.value.base.selected = true;
  await persistDocState();
  await autoNamePipeline(root);
}

async function pickDocDir(slot: DocSlot | 'base') {
  docError.value = '';
  try {
    const r = await projectsApi.pickFolder();
    if (r.error) {
      docError.value = pickErrorText(r);
      return;
    }
    if (r.path) {
      docState.value[slot].path = slot === 'base' ? normalizeDocRoot(r.path) : r.path;
      if (slot === 'base') void onBaseChange();
      else void autoNamePipeline(r.path);
    }
  } catch (e: any) {
    docError.value = t('top.add_failed', { msg: e?.message || String(e) });
  }
}
async function loadAutoDev() {
  try {
    const cfg = await loadPipelineConfig();
    autoDev.value = cfg.autoDev;
    autoMerge.value = cfg.autoMerge;
    gateCheck.value = cfg.gateCheck === true;
    baseBranch.value = cfg.baseBranch || 'master';
    gitProvider.value = cfg.gitProvider || 'auto';
    detectStartDate.value = cfg.detectStartDate || '';
    lastDetectStartDate = detectStartDate.value;
  } catch {
    autoDev.value = false;
    autoMerge.value = false;
    gateCheck.value = false;
    gitProvider.value = 'auto';
    detectStartDate.value = '';
    lastDetectStartDate = '';
  } finally {
    configLoaded.value = true;
    void autoFillDetectStartFromLatest();
  }
}
async function saveBaseBranch() {
  const v = String(baseBranch.value || '').trim() || 'master';
  baseBranch.value = v;
  try {
    const cfg = await savePipelineConfig({ autoDev: autoDev.value, autoMerge: autoMerge.value, baseBranch: v, gitProvider: gitProvider.value, detectStartDate: detectStartDate.value });
    baseBranch.value = cfg.baseBranch || v;
    if (cfg.gitProvider) gitProvider.value = cfg.gitProvider;
    if (cfg.detectStartDate !== undefined) { detectStartDate.value = cfg.detectStartDate || ''; lastDetectStartDate = detectStartDate.value; }
  } catch {
    docError.value = t('pipeline.config_failed');
  }
}
async function saveDetectStartDate() {
  const v = String(detectStartDate.value || '').trim();
  try {
    const cfg = await savePipelineConfig({ detectStartDate: v });
    detectStartDate.value = cfg.detectStartDate || '';
    lastDetectStartDate = detectStartDate.value;
  } catch {
    detectStartDate.value = lastDetectStartDate;
    docError.value = t('pipeline.config_failed');
  }
}
async function saveGitProvider() {
  try {
    const cfg = await savePipelineConfig({ gitProvider: gitProvider.value });
    if (cfg.gitProvider) gitProvider.value = cfg.gitProvider;
  } catch {
    gitProvider.value = 'auto';
    docError.value = t('pipeline.config_failed');
  }
}
// 根据检测到的代码仓地址自动选择代码托管平台；仅在当前为自动识别（未手动指定）时生效。
async function applyDetectedGitProvider(p?: string) {
  const v = String(p || '').trim().toLowerCase();
  if (!['gitee', 'github', 'gitlab'].includes(v)) return;
  if (gitProvider.value && gitProvider.value !== 'auto') return;
  if (gitProvider.value === v) return;
  gitProvider.value = v;
  try {
    const cfg = await savePipelineConfig({ gitProvider: v });
    if (cfg.gitProvider) gitProvider.value = cfg.gitProvider;
  } catch { /* keep local selection */ }
}
async function loadWatch() {
  try {
    const r = await fetch('/api/pipeline/watch').then((x) => (x.ok ? x.json() : null));
    if (!r) return;
    watchOn.value = !!r.running;
    watchPending.value = Number(r.pending || 0);
    watchLastScan.value = Number(r.lastScanAt || 0);
  } catch { /* ignore */ }
}
async function onCodegenMonitorChange(e: Event) {
  const target = e.target as HTMLInputElement;
  await toggleWatch();
  target.checked = watchOn.value;
}
// —— 多流水线（多代码仓）页签：加载 / 新建 / 切换 / 删除 ——
async function loadPipelines(migrate = true) {
  try {
    const r = await listPipelines();
    pipelines.value = (r.pipelines || []).map((p) => ({
      id: p.id, name: p.name, nameCustom: p.nameCustom === true, solutionDir: p.solutionDir || '', codeDir: p.codeDir || '', verifyDir: p.verifyDir || '',
    }));
    activePipelineId.value = r.activeId || (pipelines.value[0]?.id || '');
    if (isEmbedMode()) {
      const target = embedTargetValue();
      if (target?.pipelineId && pipelines.value.some((p) => p.id === target.pipelineId) && target.pipelineId !== activePipelineId.value) {
        void switchPipeline(target.pipelineId);
      }
    }
    // 首次：把已有全局目录迁移进当前流水线，避免空流水线把已有配置清掉
    const act = pipelines.value.find((p) => p.id === activePipelineId.value);
    const sol = docState.value.solution?.path || '';
    const cod = docState.value.code?.path || '';
    const ver = String(docState.value.verify?.path || '').trim();
    if (migrate && act && !act.solutionDir && !act.codeDir && !act.verifyDir && (sol || cod || ver)) {
      try { await updatePipeline(act.id, { solutionDir: sol, codeDir: cod, verifyDir: ver }); act.solutionDir = sol; act.codeDir = cod; act.verifyDir = ver; } catch { /* ignore */ }
    }
  } catch { /* 忽略 */ }
}
let remoteTimer: ReturnType<typeof setInterval> | undefined;
const standaloneServerId = computed(() => serverIdOfTab(tab.value));
const activeRemoteServer = computed(() => visibleRemoteServers.value.find((s) => s.id === standaloneServerId.value) || null);
const standaloneEmbed = ref<{ url: string; token: string } | null>(null);
const standaloneError = ref('');
const standaloneFrame = ref<HTMLIFrameElement | null>(null);
let standaloneEmbedGen = 0;

async function loadRemoteServers() {
  try {
    const r = await listRemoteServers();
    remoteServers.value = Array.isArray(r?.servers) ? r.servers : [];
  } catch { /* 保留上次同步结果 */ }
}

async function loadStandaloneEmbed() {
  const id = standaloneServerId.value;
  const gen = ++standaloneEmbedGen;
  standaloneError.value = '';
  standaloneEmbed.value = null;
  if (!id) return;
  try {
    const r = await getRemoteEmbed(id);
    if (gen !== standaloneEmbedGen) return;
    if (!r?.url || !r?.token) throw new Error('embed-unavailable');
    standaloneEmbed.value = { url: r.url, token: r.token };
  } catch (e: any) {
    if (gen !== standaloneEmbedGen) return;
    standaloneError.value = t('pipeline.remote_embed.failed', { msg: String(e?.message || e) });
  }
}

function onStandaloneFrameLoad() {
  if (!standaloneEmbed.value || !standaloneFrame.value?.contentWindow) return;
  let origin = '';
  try { origin = new URL(standaloneEmbed.value.url).origin; } catch { return; }
  standaloneFrame.value.contentWindow.postMessage({ type: 'df-embed-auth', token: standaloneEmbed.value.token, target: { tab: 'docs' } }, origin);
}

watch(standaloneServerId, (id) => {
  standaloneEmbedGen += 1;
  standaloneEmbed.value = null;
  standaloneError.value = '';
  if (id) void loadStandaloneEmbed();
});
watch(visibleRemoteServers, (servers) => {
  if (standaloneServerId.value && !servers.some((s) => s.id === standaloneServerId.value)) {
    standaloneEmbedGen += 1;
    standaloneEmbed.value = null;
    standaloneError.value = '';
    tab.value = 'docs';
    return;
  }
  if (standaloneServerId.value && !standaloneEmbed.value && !standaloneError.value) void loadStandaloneEmbed();
});

async function addPipeline() {
  let name = '';
  try {
    const res = await ElMessageBox.prompt(t('pipeline.new_name_placeholder'), t('pipeline.new_title'), {
      confirmButtonText: t('common.ok'),
      cancelButtonText: t('common.cancel'),
      inputPlaceholder: t('pipeline.new_name_placeholder'),
      inputValidator: (v: string) => (String(v || '').trim() ? true : t('pipeline.new_name_required')),
    });
    name = String(res.value || '').trim();
  } catch { return; }
  if (!name) return;
  try {
    const j = await createPipeline({ name });
    await loadPipelines();
    if (j?.pipeline?.id) await switchPipeline(j.pipeline.id);
  } catch (e: any) {
    docError.value = String(e?.message || '') === 'duplicate-dir' ? t('pipeline.duplicate_hint') : t('pipeline.config_failed');
  }
}
async function renamePipeline(p: { id: string; name: string }) {
  const entry = pipelines.value.find((x) => x.id === p.id);
  if (!entry) return;
  const prevName = entry.name;
  const prevCustom = entry.nameCustom === true;
  try {
    const r = await updatePipeline(p.id, { name: p.name, nameCustom: true });
    const saved = r?.pipeline;
    entry.name = (saved && saved.name) || p.name;
    entry.nameCustom = true;
  } catch {
    entry.name = prevName;
    entry.nameCustom = prevCustom;
    docError.value = t('pipeline.config_failed');
  }
}
function applyPipelineDirs(entry?: { solutionDir?: string; codeDir?: string; verifyDir?: string }) {
  docState.value.solution.path = entry?.solutionDir || '';
  docState.value.solution.selected = !!entry?.solutionDir;
  docState.value.code.path = entry?.codeDir || '';
  docState.value.code.selected = !!entry?.codeDir;
  docState.value.verify.path = entry?.verifyDir || '';
  docState.value.verify.selected = !!entry?.verifyDir;
}
async function switchPipeline(id: string) {
  if (!id || id === activePipelineId.value) return;
  try {
    await setActivePipeline(id, { enabled: watchOn.value });
    activePipelineId.value = id;
    const entry = pipelines.value.find((p) => p.id === id);
    // 载入该仓自己的文档/代码/验证目录（空则清空，避免把上一个仓的目录串过来）
    applyPipelineDirs(entry);
    if (!String(docState.value.verify.path || '').trim() && docState.value.base.path.trim()) {
      if (await fillDefaultVerifyPath(docState.value.base.path)) await persistDocState();
    }
    await loadAutoDev();
    await loadWatch();
  } catch { docError.value = t('pipeline.config_failed'); }
}
async function removePipelineById(id: string) {
  if (!id || pipelines.value.length <= 1) return;
  const name = pipelines.value.find((p) => p.id === id)?.name || id;
  try {
    await ElMessageBox.confirm(
      t('pipeline.remove_confirm', { name }),
      t('pipeline.remove_title'),
      { type: 'warning', confirmButtonText: t('common.ok'), cancelButtonText: t('common.cancel') },
    );
  } catch { return; }   // 取消删除
  const wasActive = id === activePipelineId.value;
  try {
    await removePipeline(id);
    // 删除不走「首扫迁移」，避免把上一个仓的目录串进新的活动仓
    await loadPipelines(false);
    if (wasActive) {
      applyPipelineDirs(pipelines.value.find((p) => p.id === activePipelineId.value));
      await loadAutoDev();
      await loadWatch();
    }
  } catch { docError.value = t('pipeline.config_failed'); }
}
async function toggleWatch() {
  watchBusy.value = true;
  docError.value = '';
  try {
    const r = await fetch('/api/pipeline/watch', {
      method: 'POST', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ enabled: !watchOn.value }),
    });
    const j = await r.json().catch(() => ({}));
    if (!r.ok) throw new Error(j?.error || `HTTP ${r.status}`);
    watchOn.value = !!j.running;
    watchPending.value = Number(j.pending || 0);
    watchLastScan.value = Number(j.lastScanAt || 0);
    if (j.config) {
      autoDev.value = !!j.config.autoDev; autoMerge.value = !!j.config.autoMerge;
      gateCheck.value = j.config.gateCheck === true; gitProvider.value = j.config.gitProvider || 'auto';
      detectStartDate.value = j.config.detectStartDate || '';
      lastDetectStartDate = detectStartDate.value;
    }
    docHint.value = watchOn.value ? t('codestat.docs.watch_started') : t('codestat.docs.watch_stopped');
  } catch (e: any) {
    docError.value = t('pipeline.config_failed');
  } finally {
    watchBusy.value = false;
  }
}
async function toggleAutoDev(v: boolean) {
  try {
    const cfg = await savePipelineConfig({ autoDev: v, autoMerge: autoMerge.value });
    autoDev.value = cfg.autoDev;
    autoMerge.value = cfg.autoMerge;
    await loadWatch();
  } catch {
    autoDev.value = !v;
    docError.value = t('pipeline.config_failed');
  }
}
async function toggleAutoMerge(v: boolean) {
  try {
    const cfg = await savePipelineConfig({ autoDev: autoDev.value, autoMerge: v });
    autoDev.value = cfg.autoDev;
    autoMerge.value = cfg.autoMerge;
  } catch {
    autoMerge.value = !v;
    docError.value = t('pipeline.config_failed');
  }
}
function onAutoDevChange(e: Event) {
  void toggleAutoDev((e.target as HTMLInputElement).checked);
}
function onAutoMergeChange(e: Event) {
  void toggleAutoMerge((e.target as HTMLInputElement).checked);
}
function agentsHint(r: any): string {
  const a = r?.agents;
  if (!a?.ok) return '';
  return a.action === 'created' || a.action === 'prepended' || a.action === 'appended' ? ' · ' + t('codestat.docs.init_agents') : '';
}
async function applyDocDefaults() {
  const root = normalizeDocRoot(docState.value.base.path.trim() || docState.value.code.path.trim() || docState.value.solution.path.trim());
  if (!root) { docError.value = t('codestat.docs.defaults_need_root'); return; }
  try {
    if (docState.value.base.path.trim() !== root) docState.value.base.path = root;
    const r = await detectDocDefaults(root, { create: true });
    const paths = r.paths;
    if (paths.base) docState.value.base.path = paths.base;
    docState.value.base.selected = true;
    for (const s of DOC_SLOTS) {
      docState.value[s].path = paths[s];
      docState.value[s].selected = true;
    }
    docError.value = r.failed?.length ? t('codestat.docs.defaults_failed', { failed: r.failed.length }) : '';
    docInitHint.value = '';
    docHint.value = t('codestat.docs.defaults_done_created', { created: r.created?.length || 0 }) + agentsHint(r);
    lastPromptedRoot = docState.value.base.path.trim();
    await persistDocState();
    await autoNamePipeline(root);
  } catch (e: any) {
    docError.value = t('top.add_failed', { msg: e?.message || String(e) });
  }
}
const modeModalOpen = ref(false);
const modeChoice = ref<'sqlite' | 'mysql'>('sqlite');
const modeBusy = ref(false);
const modeError = ref('');
const modeSaved = ref(false);
const mysqlForm = ref({ host: '127.0.0.1', port: 3306, user: 'root', password: '', database: '' });
async function openModeModalIfFirst() {
  try {
    if (localStorage.getItem('devflow-pipeline-mode')) return;
  } catch { /* ignore */ }
  // 任务队列已配置好数据库连接（MySQL）时无需再提醒用户选择单机/集群模式。
  try {
    const res = await fetch('/api/scheduler/queue/config');
    if (res.ok) {
      const cfg: any = await res.json().catch(() => ({}));
      if (cfg?.backend === 'mysql' && String(cfg?.host || '').trim() && String(cfg?.database || '').trim()) {
        try { localStorage.setItem('devflow-pipeline-mode', 'mysql'); } catch { /* ignore */ }
        return;
      }
    }
  } catch { /* ignore */ }
  modeModalOpen.value = true;
}
async function confirmMode() {
  if (modeBusy.value) return;
  modeError.value = '';
  modeSaved.value = false;
  if (modeChoice.value === 'mysql' && (!mysqlForm.value.host.trim() || !mysqlForm.value.database.trim())) {
    modeError.value = t('pipeline.mode.required');
    return;
  }
  modeBusy.value = true;
  try {
    if (modeChoice.value === 'sqlite') {
      await fetch('/api/scheduler/queue/config', { method: 'PUT', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ backend: 'sqlite' }) });
    } else {
      const body = { backend: 'mysql', ...mysqlForm.value };
      const r1 = await fetch('/api/scheduler/queue/config/init', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) });
      const j1: any = await r1.json().catch(() => ({}));
      if (!r1.ok) throw new Error(j1?.message || j1?.error || 'init-failed');
      const r2 = await fetch('/api/scheduler/queue/config', { method: 'PUT', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) });
      const j2: any = await r2.json().catch(() => ({}));
      if (!r2.ok) throw new Error(j2?.error || 'save-failed');
    }
    try { localStorage.setItem('devflow-pipeline-mode', modeChoice.value); } catch { /* ignore */ }
    modeSaved.value = true;
    modeError.value = '';
  } catch (e: any) {
    modeError.value = e?.message || String(e);
  } finally {
    modeBusy.value = false;
  }
}
function closeModeModal() { modeModalOpen.value = false; }

onMounted(() => {
  void openModeModalIfFirst();
  void loadAutoDev();
  void loadPipelines();
  void loadWatch();
  watchTimer = setInterval(() => { void loadWatch(); }, 5000);
  void loadRemoteServers();
  remoteTimer = setInterval(() => { void loadRemoteServers(); }, 10000);
  if (props.terminal) {
    unsubs.push(props.terminal.on(CollabS2C.COLLAB_SYNCED, () => { void loadRemoteServers(); }));
    unsubs.push(props.terminal.on(CollabS2C.COLLAB_HEARTBEAT, () => { void loadRemoteServers(); }));
  }
});
function hasSpecifiedInitDirs(): boolean {
  return DOC_SLOTS.some((s) => s !== 'verify' && !!String(docState.value[s]?.path || '').trim());
}
const initButtonText = computed(() => (
  hasSpecifiedInitDirs() ? t('codestat.docs.init_or_update') : t('codestat.docs.init')
));
async function runInitSamples() {
  if (docInitRunning.value || docRunning.value || aiAnalyzeRunning.value || aiApplyRunning.value || aiScanChecking.value) {
    docHint.value = t('codestat.docs.init_already_running');
    return;
  }
  let base = normalizeDocRoot(docState.value.base.path);
  if (!base) base = normalizeDocRoot(docState.value.code.path.trim() || docState.value.solution.path.trim());
  if (docState.value.base.path !== base) docState.value.base.path = base;
  const hasPath = !!base || DOC_SLOTS.some((s) => docState.value[s].path.trim());
  if (!hasPath) { docError.value = t('codestat.docs.init_need'); return; }
  if (!base) { docError.value = t('codestat.docs.defaults_need_root'); return; }
  docState.value.base.selected = true;
  docHint.value = '';
  docError.value = '';
  await runDocAnalyze();
}
async function runDocUpdate() {
  const list = selectedDocDirs(docState.value);
  if (!list.length) { docError.value = t('codestat.docs.need'); return; }
  docRunning.value = true;
  docError.value = '';
  docHint.value = '';
  docResults.value = [];
  await persistDocState();   // 同步给后台定时任务使用
  try {
    const res = await fetch('/api/git/update', {
      method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ dirs: list }),
    });
    if (!res.ok) throw new Error(`HTTP ${res.status}`);
    const r = await res.json();
    docResults.value = Array.isArray(r?.results) ? r.results : [];
    const failed = docResults.value.filter((x) => !x.ok).length;
    docHint.value = t('codestat.docs.done', { count: docResults.value.length, failed });
  } catch (e: any) {
    docError.value = String(e?.message || e);
  } finally {
    docRunning.value = false;
  }
}
const unsubs: Array<() => void> = [];

onMounted(async () => {
  const fp = await nodeFp();
  recentKey = `devflow-codestat-recent-${fp}`;
  docKey = `devflow-codestat-doc-dirs-${fp}`;
  let localRaw: unknown = null;
  try { localRaw = JSON.parse(localStorage.getItem(docKey) || 'null'); } catch { localRaw = null; }
  let serverHas = false;
  try {
    const r = await fetch('/api/doc-update').then((x) => (x.ok ? x.json() : null));
    serverHas = !!(r && (DOC_SLOTS.some((s) => r[s] && typeof r[s].path === 'string' && r[s].path.trim()) || (r.base && typeof r.base.path === 'string' && r.base.path.trim())));
    docState.value = normalizeDocState(serverHas ? r : localRaw, props.projectRoot || '');
  } catch { docState.value = normalizeDocState(localRaw, props.projectRoot || ''); }
  if (!serverHas && localRaw) void persistDocState();   // 老的本机选择迁移到服务端，供定时任务使用
  const restoreBase = normalizeDocRoot(docState.value.base.path);
  if (restoreBase && props.inlineDocs) {
    if (await fillDefaultVerifyPath(restoreBase)) await persistDocState();
    void restoreInit(restoreBase);
    void restoreDocAnalyze(restoreBase);
  }
  void loadSolutionLatest();
  try {
    const a = JSON.parse(localStorage.getItem(recentKey) || '[]');
    recents.value = Array.isArray(a) ? a.filter((x) => typeof x === 'string').slice(0, 20) : [];
  } catch { recents.value = []; }
  syncDirsToProject();
  void loadPrefs();
  void loadGroups();
});

function syncDirsToProject() {
  if (dirsManual.value) return;
  if (props.projectRoot) dirs.value = [props.projectRoot];
  else if (recents.value.length) dirs.value = [recents.value[0]];
  else dirs.value = [''];
}
function markDirsManual() { dirsManual.value = true; }

watch(() => props.projectRoot, () => { syncDirsToProject(); });

onBeforeUnmount(() => { clearTimeout(docSaveTimer); clearTimeout(solutionLatestTimer); if (watchTimer) clearInterval(watchTimer); if (remoteTimer) clearInterval(remoteTimer); stopInitPolling(); unsubs.forEach((u) => u()); });

function addDir() {
  markDirsManual();
  pickIndex.value = -1;
  pickPath.value = String(props.projectRoot || '').trim() || dirs.value.map((d) => d.trim()).find(Boolean) || '';
  pickError.value = '';
  pickOpen.value = true;
}
function removeDir(i: number) {
  markDirsManual();
  const next = dirs.value.filter((_, j) => j !== i);
  dirs.value = next.length ? next : [''];
}

function chooseDir(i: number) {
  pickIndex.value = i;
  pickPath.value = dirs.value[i] || String(props.projectRoot || '').trim();
  pickError.value = '';
  pickOpen.value = true;
}

function closePick() { pickOpen.value = false; }
function confirmPick() {
  const p = pickPath.value.trim();
  const i = pickIndex.value;
  if (i < 0) {
    if (p) { markDirsManual(); dirs.value = [...new Set([...dirs.value.map((d) => d.trim()).filter(Boolean), p])]; }
  } else {
    markDirsManual();
    const next = [...dirs.value];
    next[i] = p;
    dirs.value = next;
  }
  pickOpen.value = false;
}

async function browsePick() {
  try {
    const r = await projectsApi.pickFolder();
    if (r.error) {
      pickError.value = pickErrorText(r);
      return;
    }
    if (r.path) pickPath.value = r.path;
  } catch (e: any) {
    pickError.value = t('top.add_failed', { msg: e?.message || String(e) });
  }
}

function remember(p: string) {
  const a = recents.value.filter((x) => x !== p);
  a.unshift(p);
  recents.value = a.slice(0, 20);
  try { localStorage.setItem(recentKey, JSON.stringify(recents.value)); } catch { /* ignore */ }
}
</script>

<template>
  <div class="cs">
    <div v-if="modeModalOpen" class="mode-modal-mask" data-section="pipeline-mode-modal">
      <div class="mode-modal" role="dialog" aria-modal="true">
        <div class="mode-title">{{ $t('pipeline.mode.title') }}</div>
        <div class="mode-hint">{{ $t('pipeline.mode.hint') }}</div>
        <div class="mode-cards">
          <button type="button" class="mode-card" :class="{ on: modeChoice === 'sqlite' }" @click="modeChoice = 'sqlite'">
            <span class="mode-card-title">{{ $t('pipeline.mode.single') }}</span>
            <span class="mode-card-desc">{{ $t('pipeline.mode.single_desc') }}</span>
          </button>
          <button type="button" class="mode-card" :class="{ on: modeChoice === 'mysql' }" @click="modeChoice = 'mysql'">
            <span class="mode-card-title">{{ $t('pipeline.mode.cluster') }}</span>
            <span class="mode-card-desc">{{ $t('pipeline.mode.cluster_desc') }}</span>
          </button>
        </div>
        <div v-if="modeChoice === 'mysql'" class="mode-mysql">
          <div class="mode-row"><span>{{ $t('jobs.config.host_ip') }}</span><input class="docinput" v-model="mysqlForm.host" placeholder="127.0.0.1" /></div>
          <div class="mode-row"><span>{{ $t('jobs.config.port') }}</span><input class="docinput" type="number" v-model.number="mysqlForm.port" placeholder="3306" /></div>
          <div class="mode-row"><span>{{ $t('jobs.config.user') }}</span><input class="docinput" v-model="mysqlForm.user" placeholder="root" /></div>
          <div class="mode-row"><span>{{ $t('jobs.config.password') }}</span><input class="docinput" type="password" v-model="mysqlForm.password" /></div>
          <div class="mode-row"><span>{{ $t('jobs.config.database') }}</span><input class="docinput" v-model="mysqlForm.database" placeholder="devflow" /></div>
        </div>
        <div v-if="modeError" class="docerr">{{ modeError }}</div>
        <div v-if="modeSaved" class="docdone">{{ $t('pipeline.mode.saved') }}</div>
        <div class="mode-actions">
          <button type="button" class="pick" :disabled="modeBusy" @click="confirmMode">{{ modeBusy ? $t('codestat.docs.starting') : $t('pipeline.mode.confirm') }}</button>
          <button type="button" class="pick" :disabled="modeBusy" @click="closeModeModal">{{ $t('common.close') }}</button>
        </div>
      </div>
    </div>
    <header v-if="!hideTabs" class="bar">
      <span class="ttl">{{ $t('codestat.title') }}</span>
      <nav class="topnav">
        <button v-for="k in leftTabs" :key="k" class="topbtn" :class="{ on: tab === k }" @click="tab = k">{{ tabLabel(k) }}</button>
        <span class="topnav-divider" />
        <button v-for="k in rightTabs" :key="k" class="topbtn" :class="{ on: tab === k }" @click="tab = k">{{ tabLabel(k) }}</button>
      </nav>
    </header>

    <div v-if="tab === 'code'" class="code-pane">
    <div v-if="codeTab === 'git' || codeTab === 'real' || codeTab === 'scan'" class="form">
      <div class="dirs">
        <span class="flabel">{{ $t('gitstat.repo_label') }}</span>
        <div v-for="(d, i) in dirs" :key="i" class="dirrow">
          <input class="dinput" v-model="dirs[i]" list="codestat-recents" :placeholder="$t('gitstat.repo_placeholder')" @input="markDirsManual" />
          <button class="pick" :title="$t('top.choose')" @click="chooseDir(i)">{{ $t('top.choose') }}</button>
          <button class="rm" :title="$t('gitstat.remove_dir')" @click="removeDir(i)">✕</button>
        </div>
        <div class="dirbtns">
          <button class="add" @click="addDir">{{ $t('gitstat.add_dir') }}</button>
        </div>
        <datalist id="codestat-recents"><option v-for="p in recents" :key="p" :value="p" /></datalist>
      </div>
      <div class="fltrow">
        <span class="fltlabel">{{ $t('gitstat.f.title') }}</span>
        <label class="chk"><input type="checkbox" v-model="prefs.excludeTestFiles" /><span>{{ $t('codestat.f.exclude_test_files') }}</span></label>
        <button class="add" @click="groupOpen = true">{{ $t('codestat.groups.manage') }}</button>
      </div>
      <div class="extbox">
        <label v-if="codeTab !== 'scan'" class="fld grow">
          <span>{{ $t('codestat.f.exts_label') }}</span>
          <input v-model="prefs.exts" :placeholder="$t('codestat.f.exts_placeholder')" />
        </label>
        <label class="fld grow">
          <span>{{ $t('codestat.f.exclude_dirs_label') }}</span>
          <input v-model="prefs.excludeDirs" :placeholder="$t('codestat.f.exclude_dirs_placeholder')" />
        </label>
      </div>
    </div>

    <el-tabs v-model="codeTab" class="tabs">
      <el-tab-pane :label="$t('codestat.tab.git')" name="git">
        <GitStat :dirs="dirs" :exts-text="prefs.exts" :exclude-dirs-text="prefs.excludeDirs"
          :exclude-test-files="prefs.excludeTestFiles" @ran="remember" />
      </el-tab-pane>
      <el-tab-pane :label="$t('codestat.tab.real')" name="real">
        <RealCodeStat :dirs="dirs" :exts-text="prefs.exts" :exclude-dirs-text="prefs.excludeDirs"
          :exclude-test-files="prefs.excludeTestFiles" @ran="remember" />
      </el-tab-pane>
      <el-tab-pane :label="$t('codestat.tab.scan')" name="scan">
        <SecretScan :dirs="dirs" :exclude-dirs-text="prefs.excludeDirs" @ran="remember" />
      </el-tab-pane>
    </el-tabs>
    </div>

    <section v-else-if="tab === 'docs'" class="pane" :class="inlineDocs ? 'scroll' : 'local-embed-pane'">
      <template v-if="inlineDocs">
      <div class="docgrid">
      <div class="docmain">
      <div class="docwrap">
        <PipelineTabs
          :pipelines="pipelines"
          :active-id="activePipelineId"
          @switch="switchPipeline"
          @add="addPipeline"
          @remove="removePipelineById"
          @rename="renamePipeline"
        />
        <div class="docgroup">
          <div class="docrow baserow">
            <label class="docchk"><span>{{ $t('codestat.docs.base') }}</span></label>
            <input class="docinput" v-model="docState.base.path" :placeholder="$t('codestat.docs.placeholder')" @change="onBaseChange" />
            <button class="pick" @click="pickDocDir('base')">{{ $t('top.choose') }}</button>
          </div>
          <div class="dochint">{{ $t('codestat.docs.base_hint') }}</div>
        </div>
        <div class="dochint">{{ $t('codestat.docs.hint') }}</div>
        <div class="docdefaults">
          <button class="pick" @click="applyDocDefaults">{{ $t('codestat.docs.apply_defaults') }}</button>
          <span class="dochint">{{ $t('codestat.docs.defaults_hint') }}</span>
        </div>
        <div class="docbigbtns">
          <button class="bigbtn" :class="{ running: docInitRunning || docRunning || aiAnalyzeRunning || aiApplyRunning || aiScanChecking }" :disabled="docInitRunning || docRunning || aiAnalyzeRunning || aiApplyRunning || aiScanChecking" @click="runInitSamples">
            {{ docInitRunning ? $t('codestat.docs.initializing') : (aiScanChecking ? $t('codestat.docs.ai_scan_checking') : ((aiAnalyzeRunning || aiApplyRunning) ? aiScanStatusText : initButtonText)) }}
          </button>
          <button class="bigbtn" :class="{ watching: watchOn }" :disabled="watchBusy || docInitRunning" @click="toggleWatch">
            {{ watchBusy ? $t('codestat.docs.starting') : (watchOn ? $t('codestat.docs.watch_stop') : $t('codestat.docs.watch_start')) }}
          </button>
        </div>
        <div v-if="watchOn" class="dochint">
          {{ $t('codestat.docs.watch_running') }}
          <template v-if="watchPending"> · {{ $t('codestat.docs.watch_pending', { count: watchPending }) }}</template>
          <template v-if="watchLastScan"> · {{ $t('codestat.docs.watch_last', { time: new Date(watchLastScan).toLocaleTimeString() }) }}</template>
        </div>
        <div v-if="initPhases.length || initJobId" class="initprogress" role="status" aria-live="polite">
          <div class="initprogress-title">
            <span>{{ $t('codestat.docs.init_progress') }}</span>
            <span v-if="initUpdatedAt" class="initprogress-time">{{ $t('codestat.docs.init_updated_at', { time: new Date(initUpdatedAt).toLocaleString() }) }}</span>
            <button v-if="initJobId || initTaskId" type="button" class="initprogress-link" @click="openInitTask">
              {{ $t('codestat.docs.view_task') }} →
            </button>
          </div>
          <div v-for="p in initPhases" :key="p.id" class="initphase" :class="'st-' + p.status">
            <span class="initdot" aria-hidden="true"></span>
            <span class="initphase-name">{{ $t('codestat.docs.init_phase_' + p.id) }}</span>
            <span class="initphase-st">{{ $t('codestat.docs.init_status.' + p.status) }}</span>
            <span v-if="initPhaseDetail(p)" class="initphase-detail">{{ initPhaseDetail(p) }}</span>
          </div>
        </div>
        <div v-if="aiAnalyzeRunning || aiApplyRunning || aiScanChecking || aiAnalyzeJobId || aiAnalyzeSessionId" class="initprogress" role="status" aria-live="polite">
          <div class="initprogress-title">
            <span class="ai-progress-label">
              <span v-if="aiAnalyzeRunning && !aiApplyRunning" class="ai-spinner" aria-hidden="true"></span>
              {{ aiScanChecking ? $t('codestat.docs.ai_scan_checking') : (aiAnalyzeRunning || aiApplyRunning ? aiScanStatusText : $t('codestat.docs.ai_analyze')) }}
            </span>
            <span v-if="aiRestoredPrev && (aiAnalyzeRunning || aiApplyRunning)" class="initprogress-time">{{ $t('codestat.docs.ai_scan_resumed') }}</span>
            <span v-if="aiAnalyzeUpdatedAt" class="initprogress-time">{{ $t('codestat.docs.ai_scan_updated', { time: new Date(aiAnalyzeUpdatedAt).toLocaleTimeString() }) }}</span>
            <button v-if="aiAnalyzeSessionId" type="button" class="initprogress-link ai-session-link" :title="aiAnalyzeSessionId" @click="openAiAnalyzeSession">
              {{ $t('codestat.docs.ai_analyze_session', { id: aiAnalyzeSessionId }) }}
            </button>
            <button v-if="aiAnalyzeJobId || aiAnalyzeTaskId" type="button" class="initprogress-link" @click="openAiTask">
              {{ $t('codestat.docs.view_task') }} →
            </button>
          </div>
        </div>
        <div v-if="auditRunning || auditWriteRunning || auditJobId || auditSessionId || auditTaskId" class="initprogress" role="status" aria-live="polite">
          <div class="initprogress-title">
            <span class="ai-progress-label">
              <span v-if="auditRunning || auditWriteRunning" class="ai-spinner" aria-hidden="true"></span>
              {{ auditWriteRunning ? $t('codestat.docs.audit_writing') : (auditRunning ? $t('codestat.docs.audit_running') : $t('codestat.docs.audit_title')) }}
            </span>
            <button v-if="auditSessionId" type="button" class="initprogress-link ai-session-link audit-session-link" :title="auditSessionId" @click="openAuditSession">
              {{ $t('codestat.docs.ai_analyze_session', { id: auditSessionId }) }}
            </button>
            <button v-if="auditJobId || auditTaskId" type="button" class="initprogress-link" @click="openAuditTask">
              {{ $t('codestat.docs.view_task') }} →
            </button>
          </div>
        </div>
        <div v-if="auditWriteResult?.updatedFiles?.length" class="doc-applied" role="status" aria-live="polite">
          <div class="initprogress-title"><span>{{ $t('codestat.docs.audit_write_done') }}</span></div>
          <div v-for="f in auditWriteResult.updatedFiles" :key="f" class="appliedrow">
            <span class="appliedpath" :title="f">{{ f }}</span>
          </div>
        </div>
        <div v-if="appliedSlotRows.length || appliedRepos.length || aiApplyRunning" class="doc-applied" role="status" aria-live="polite">
          <div class="initprogress-title"><span>{{ $t('codestat.docs.ai_analyze_applied') }}</span></div>
          <div v-for="r in appliedSlotRows" :key="r.slot" class="appliedrow">
            <span class="appliedlabel">{{ r.label }}</span>
            <span class="appliedpath" :title="r.path">{{ r.path }}</span>
          </div>
          <div v-if="aiApplyRunning" class="dochint">{{ $t('codestat.docs.ai_analyze_apply_running') }}</div>
          <div v-for="(r, i) in appliedRepos" :key="i" class="appliedrow">
            <span class="appliedlabel">{{ aiActionLabel(r.action) }}</span>
            <span class="appliedpath" :title="(r.path || '')">{{ (r.branch || $t('codestat.docs.ai_analyze_branch_ph')) }} · {{ r.path || '' }}</span>
            <span v-if="r.reason || r.error" class="docerr">{{ r.reason || r.error }}</span>
          </div>
        </div>
        <div v-if="docError" class="docerr">{{ docError }}</div>
        <div v-if="auditError" class="docerr">{{ auditError }}</div>
        <div v-if="docInitHint" class="docdone">{{ docInitHint }}</div>
        <div v-if="docHint" class="docdone">{{ docHint }}</div>
        <div v-if="auditHint" class="docdone audit-hint">{{ auditHint }}</div>
        <div v-if="docResults.length" class="docres">
          <div v-for="r in docResults" :key="r.dir" class="docresrow" :class="{ ok: r.ok, bad: !r.ok }">
            <span class="docstatus">{{ r.ok ? $t('codestat.docs.ok') : $t('codestat.docs.failed') }}</span>
            <span class="docdir">{{ r.dir }}</span>
            <span class="docmsg">{{ r.message || r.code || '' }}</span>
          </div>
        </div>
        <template v-if="docState.base.path.trim()">
        <div class="docgroup">
          <div class="docgroup-title">{{ $t('codestat.docs.group_docs') }}</div>
          <template v-for="s in docsGroupSlots" :key="s">
            <div class="docrow">
              <label class="docchk">
                <input type="checkbox" v-model="docState[s].selected" />
                <span>{{ $t('codestat.docs.' + s) }}</span>
              </label>
              <input class="docinput" v-model="docState[s].path" :placeholder="$t('codestat.docs.placeholder')" />
              <button class="pick" @click="pickDocDir(s)">{{ $t('top.choose') }}</button>
            </div>
            <div class="dochint slotdesc">{{ $t('codestat.docs.desc.' + s) }}</div>
            <template v-if="s === 'solution'">
              <div class="docrow branchrow">
                <label class="docchk"><span>{{ $t('pipeline.detect_start') }}</span></label>
                <input class="docinput detect-start-input" type="text" v-model="detectStartDate" :placeholder="$t('pipeline.detect_start_placeholder')" @change="saveDetectStartDate" />
              </div>
              <div class="dochint">{{ $t('pipeline.detect_start_hint') }}</div>
              <div class="dochint solutionlatest">
                {{ $t('pipeline.solution_latest') }}：{{ solutionLatestText }}
              </div>
            </template>
          </template>
        </div>
        <div class="docgroup">
          <div class="docgroup-title">{{ $t('codestat.docs.group_code') }}</div>
          <div class="docrow">
            <label class="docchk">
              <input type="checkbox" v-model="docState.code.selected" />
              <span>{{ $t('codestat.docs.code') }}</span>
            </label>
            <input class="docinput" v-model="docState.code.path" :placeholder="$t('codestat.docs.code_placeholder')" />
            <button class="pick" @click="pickDocDir('code')">{{ $t('top.choose') }}</button>
          </div>
          <div class="dochint slotdesc">{{ $t('codestat.docs.desc.code') }}</div>
          <div class="docrow coderow">
            <label class="docchk"><span>{{ $t('codestat.docs.code_layout') }}</span></label>
            <select class="docinput docselect" v-model="codeLayout" :disabled="codeFetching">
              <option value="auto">{{ $t('codestat.docs.layout_auto') }}</option>
              <option value="subdir">{{ $t('codestat.docs.layout_subdir') }}</option>
              <option value="root">{{ $t('codestat.docs.layout_root') }}</option>
            </select>
            <button class="pick" :disabled="codeFetching || docInitRunning || !docState.base.path.trim()" @click="runSmartInit(docState.base.path)">
              {{ (codeFetching || docInitRunning) ? $t('codestat.docs.code_fetching') : $t('codestat.docs.code_fetch') }}
            </button>
          </div>
          <div class="docrow repourlsrow">
            <label class="docchk"><span>{{ $t('codestat.docs.repo_urls') }}</span></label>
            <textarea
              class="docinput repourls"
              rows="2"
              v-model="codeRepoUrls"
              :placeholder="$t('codestat.docs.repo_urls_ph')"
              :disabled="codeFetching"
            ></textarea>
          </div>
          <div class="dochint">{{ $t('codestat.docs.repo_urls_hint') }}</div>
          <div class="dochint">{{ $t('codestat.docs.code_hint') }}</div>
          <div v-if="codeFetchError" class="docerr">{{ codeFetchError }}</div>
          <div v-if="codeFetchHint" class="docdone">{{ codeFetchHint }}</div>
        </div>
        <div class="docgroup">
          <div class="docgroup-title">{{ $t('codestat.docs.group_opencode') }}</div>
          <template v-for="s in opencodeGroupSlots" :key="s">
            <div class="docrow">
              <label class="docchk">
                <input type="checkbox" v-model="docState[s].selected" />
                <span>{{ $t('codestat.docs.' + s) }}</span>
              </label>
              <input class="docinput" v-model="docState[s].path" :placeholder="$t('codestat.docs.placeholder')" />
              <button class="pick" @click="pickDocDir(s)">{{ $t('top.choose') }}</button>
            </div>
            <div class="dochint slotdesc">{{ $t('codestat.docs.desc.' + s) }}</div>
          </template>
        </div>
        <div class="docgroup">
          <div class="docgroup-title">{{ $t('codestat.docs.group_verify') }}</div>
          <div class="docrow">
            <label class="docchk">
              <input type="checkbox" v-model="docState.verify.selected" />
              <span>{{ $t('codestat.docs.verify') }}</span>
            </label>
            <input class="docinput" v-model="docState.verify.path" :placeholder="$t('codestat.docs.placeholder')" />
            <button class="pick" @click="pickDocDir('verify')">{{ $t('top.choose') }}</button>
          </div>
          <div class="dochint slotdesc">{{ $t('codestat.docs.desc.verify') }}</div>
          <div class="docrow">
            <button
              type="button"
              class="pick"
              :disabled="verifyRunning || !docState.verify.path.trim() || !docState.code.path.trim()"
              @click="startSelfVerify"
            >{{ verifyRunning ? $t('codestat.docs.self_verify_running') : $t('codestat.docs.self_verify_start') }}</button>
            <button v-if="verifyTaskId || verifyJobId" type="button" class="initprogress-link" @click="openVerifyTask">
              {{ $t('codestat.docs.self_verify_view') }}
            </button>
          </div>
          <div class="dochint">{{ $t('codestat.docs.self_verify_hint') }}</div>
          <div v-if="verifyHint" class="docdone">{{ verifyHint }}</div>
          <div v-if="verifyError" class="docerr">{{ verifyError }}</div>
        </div>
        <div class="docgroup">
          <div class="docgroup-title">{{ $t('pipeline.monitors_title') }}</div>
          <div class="monitorgrid">
            <div class="monitorcard" :class="{ on: watchOn }">
              <label class="docchk autodev">
                <input type="checkbox" :checked="watchOn" :disabled="watchBusy || docInitRunning" @change="onCodegenMonitorChange" />
                <span>{{ $t('pipeline.monitor_codegen') }}</span>
              </label>
              <div class="dochint">{{ $t('pipeline.monitor_codegen_hint') }}</div>
              <div class="monitorstatus">
                <span class="monitorstate" :class="{ on: watchOn }">{{ watchOn ? $t('pipeline.monitor_running') : $t('pipeline.monitor_stopped') }}</span>
                <span v-if="watchPending"> · {{ $t('pipeline.monitor_pending', { count: watchPending }) }}</span>
                <span v-if="watchLastScan"> · {{ $t('pipeline.monitor_last_scan', { time: new Date(watchLastScan).toLocaleTimeString() }) }}</span>
              </div>
            </div>
          </div>
        </div>
        <div class="docgroup">
          <div class="docrow">
            <label class="docchk autodev">
              <input type="checkbox" :checked="autoDev" @change="onAutoDevChange" />
              <span>{{ $t('codestat.docs.auto_dev') }}</span>
            </label>
            <label class="docchk autodev" :class="{ dim: !autoDev }">
              <input type="checkbox" :checked="autoMerge" :disabled="!autoDev" @change="onAutoMergeChange" />
              <span>{{ $t('codestat.docs.auto_merge') }}</span>
            </label>
          </div>
          <div class="dochint">{{ $t('pipeline.auto_dev_hint') }}</div>
          <div v-if="autoMerge" class="dochint">{{ $t('pipeline.auto_merge_hint') }}</div>
          <div class="docrow branchrow">
            <label class="docchk"><span>{{ $t('pipeline.target_branch') }}</span></label>
            <input class="docinput" v-model="baseBranch" :placeholder="$t('pipeline.target_branch_ph')" @change="saveBaseBranch" />
          </div>
          <div class="dochint">{{ $t('pipeline.target_branch_hint') }}</div>
          <div class="docrow branchrow">
            <label class="docchk"><span>{{ $t('pipeline.git_provider') }}</span></label>
            <select class="docinput docselect" v-model="gitProvider" @change="saveGitProvider">
              <option value="auto">{{ $t('pipeline.git_provider_auto') }}</option>
              <option value="gitee">Gitee</option>
              <option value="github">GitHub</option>
              <option value="gitlab">GitLab</option>
              <option value="workflow">{{ $t('pipeline.git_provider_workflow') }}</option>
            </select>
          </div>
          <div class="dochint">{{ $t('pipeline.git_provider_hint') }}</div>
        </div>
        </template>
      </div>
      <AuditLogPanel class="docmain-audit" />
      </div>
      <aside class="docaside" :aria-label="$t('codestat.docs.auto_tasks')">
        <ExecutorList />
        <PlanUploadCard :pipeline-id="activePipelineId" />
        <AutoCommitTasks compact :pipelines="pipelines" :pipeline-id="activePipelineId" />
      </aside>
      </div>
      </template>
      <iframe
        v-else
        class="remote-embed-frame local"
        src="/embed"
        :title="$t('codestat.tab.docs')"
        referrerpolicy="no-referrer"
        allow="clipboard-read; clipboard-write"
      />
    </section>
    <section v-else-if="isServerTab" class="pane server-embed-pane">
      <div v-if="activeRemoteServer" class="server-embed-bar server-embed-info">
        <span class="server-embed-name">{{ activeRemoteServer.name || activeRemoteServer.host }}</span>
        <span class="server-embed-addr">{{ activeRemoteServer.host }}:{{ activeRemoteServer.port }}</span>
        <button type="button" class="pick" @click="loadStandaloneEmbed">{{ $t('audit.refresh') }}</button>
      </div>
      <div v-if="standaloneError" class="server-embed-bar">
        <span class="docerr">{{ standaloneError }}</span>
        <button type="button" class="pick" @click="loadStandaloneEmbed">{{ $t('audit.refresh') }}</button>
      </div>
      <iframe
        v-else-if="standaloneEmbed"
        :key="standaloneEmbed.url"
        ref="standaloneFrame"
        class="remote-embed-frame standalone"
        :src="standaloneEmbed.url"
        title="server-pipeline"
        referrerpolicy="no-referrer"
        allow="clipboard-read; clipboard-write"
        @load="onStandaloneFrameLoad"
      />
    </section>
    <section v-else-if="tab === 'scheduler'" class="pane scheduler-pane">
      <SchedulerView :terminal="terminal" :project-root="projectRoot || ''" :project-id="projectId ?? null" :on-open-session="onOpenSession" />
    </section>
    <section v-else-if="tab === 'docstats'" class="pane scroll"><DocStat /></section>
    <section v-else-if="tab === 'channels'" class="pane channels-pane"><ChannelsView /></section>

    <el-dialog v-model="initAgentDialogOpen" :title="$t('codestat.docs.init_agent_title')" width="min(460px, 92vw)" append-to-body>
      <div class="base-choice">
        <div class="dochint">{{ $t('codestat.docs.init_agent_hint', { id: initAgentSessionId }) }}</div>
        <div class="base-choice-actions">
          <el-button @click="initAgentDialogOpen = false">{{ $t('codestat.docs.init_agent_later') }}</el-button>
          <el-button type="primary" class="init-agent-enter" @click="openInitAgentSession">{{ $t('codestat.docs.init_agent_enter') }}</el-button>
        </div>
      </div>
    </el-dialog>

    <el-dialog v-model="aiProgressOpen" :title="$t('codestat.docs.ai_progress_title')" width="min(520px, 92vw)" append-to-body :close-on-click-modal="false" destroy-on-close>
      <div class="ai-progress-dlg">
        <div class="ai-progress-row">
          <span v-if="aiAnalyzeRunning && !aiApplyRunning" class="ai-spinner" aria-hidden="true"></span>
          <span>{{ aiScanChecking ? $t('codestat.docs.ai_scan_checking') : (aiAnalyzeRunning || aiApplyRunning ? aiScanStatusText : $t('codestat.docs.ai_analyze')) }}</span>
        </div>
        <div v-if="aiRestoredPrev && (aiAnalyzeRunning || aiApplyRunning)" class="dochint">{{ $t('codestat.docs.ai_scan_resumed') }}<template v-if="aiAnalyzeUpdatedAt"> · {{ $t('codestat.docs.ai_scan_updated', { time: new Date(aiAnalyzeUpdatedAt).toLocaleTimeString() }) }}</template></div>
        <div v-if="docError && !aiAnalyzeRunning" class="docerr">{{ docError }}</div>
        <div v-if="aiAnalyzeTaskId || aiAnalyzeJobId || aiAnalyzeSessionId" class="ai-task-box">
          <button v-if="aiAnalyzeTaskId || aiAnalyzeJobId" type="button" class="ai-task-link" @click="openAiTask(); aiProgressOpen = false">
            <span class="ai-task-name">{{ $t('codestat.docs.ai_progress_task', { name: $t('pipeline.docscan_task_name') }) }}</span>
            <span class="ai-task-go">{{ $t('codestat.docs.view_task') }} →</span>
          </button>
          <div v-if="aiAnalyzeSessionId" class="dochint ai-task-session">{{ $t('codestat.docs.ai_analyze_session', { id: aiAnalyzeSessionId }) }}</div>
        </div>
      </div>
      <template #footer>
        <el-button @click="closeAiProgress">{{ $t('common.close') }}</el-button>
      </template>
    </el-dialog>

    <el-dialog v-if="aiDialogOpen" v-model="aiDialogOpen" :title="$t('codestat.docs.ai_analyze_title')" width="min(960px, 94vw)" append-to-body :close-on-click-modal="false">
      <div class="aidlg ai-confirm-dlg">
        <el-alert v-if="aiHasDiff" type="warning" :closable="false" show-icon :title="$t('codestat.docs.ai_analyze_diff_prompt', { n: aiDiffSlots.length })" />
        <div v-else class="dochint">{{ $t('codestat.docs.ai_analyze_no_diff') }}</div>
        <div class="aisec-title">{{ $t('codestat.docs.ai_analyze_slots') }}</div>
        <div class="dochint">{{ $t('codestat.docs.ai_analyze_slots_hint') }}</div>
        <el-table :data="aiSlotRows" size="small" border>
          <el-table-column :label="$t('codestat.docs.ai_analyze_col_slot')" width="110">
            <template #default="{ row }">{{ row.label }}</template>
          </el-table-column>
          <el-table-column :label="$t('codestat.docs.ai_analyze_col_current')" min-width="180">
            <template #default="{ row }"><span :title="row.current">{{ row.current || '-' }}</span></template>
          </el-table-column>
          <el-table-column :label="$t('codestat.docs.ai_analyze_col_detected')" min-width="180">
            <template #default="{ row }"><span :title="row.detected">{{ row.detected || '-' }}</span></template>
          </el-table-column>
          <el-table-column :label="$t('codestat.docs.ai_analyze_col_source')" width="90">
            <template #default="{ row }">
              <el-tag size="small" :type="row.source === 'ai' ? 'success' : 'info'">
                {{ row.source === 'ai' ? $t('codestat.docs.ai_analyze_source_ai') : $t('codestat.docs.ai_analyze_source_default') }}
              </el-tag>
            </template>
          </el-table-column>
          <el-table-column :label="$t('codestat.docs.ai_analyze_col_status')" width="90">
            <template #default="{ row }">
              <el-tag v-if="row.differs" size="small" type="warning">{{ $t('codestat.docs.ai_analyze_diff_tag') }}</el-tag>
              <el-tag v-else size="small" type="info">{{ $t('codestat.docs.ai_analyze_same_tag') }}</el-tag>
            </template>
          </el-table-column>
          <el-table-column :label="$t('codestat.docs.ai_analyze_col_replace')" width="80">
            <template #default="{ row }"><el-checkbox v-model="aiSlots[row.slot].checked" :disabled="!row.detected" /></template>
          </el-table-column>
        </el-table>
        <div class="aisec-title">{{ $t('codestat.docs.ai_analyze_repos') }}</div>
        <div v-if="!aiRepos.length" class="dochint">{{ $t('codestat.docs.ai_analyze_repos_empty') }}</div>
        <el-table v-else :data="aiRepos" size="small" border>
          <el-table-column :label="$t('codestat.docs.ai_analyze_col_enabled')" width="60">
            <template #default="{ row }"><el-checkbox v-model="row.enabled" /></template>
          </el-table-column>
          <el-table-column :label="$t('codestat.docs.ai_analyze_col_url')" min-width="220">
            <template #default="{ row }">{{ row.url }}</template>
          </el-table-column>
          <el-table-column :label="$t('codestat.docs.ai_analyze_col_branch')" width="130">
            <template #default="{ row }"><el-input v-model="row.branch" size="small" :placeholder="$t('codestat.docs.ai_analyze_branch_ph')" /></template>
          </el-table-column>
          <el-table-column :label="$t('codestat.docs.ai_analyze_col_local')" min-width="150">
            <template #default="{ row }"><el-input v-model="row.localPath" size="small" /></template>
          </el-table-column>
          <el-table-column :label="$t('codestat.docs.ai_analyze_col_target')" min-width="170">
            <template #default="{ row }"><el-input v-model="row.targetDir" size="small" /></template>
          </el-table-column>
        </el-table>
      </div>
      <template #footer>
        <el-button @click="closeAiDialog">{{ $t('common.cancel') }}</el-button>
        <el-button v-if="aiHasDiff" :loading="aiApplyRunning" @click="confirmAiDialog(false)">{{ $t('codestat.docs.ai_analyze_keep') }}</el-button>
        <el-button type="primary" :loading="aiApplyRunning" @click="confirmAiDialog(true)">{{ $t(aiHasDiff ? 'codestat.docs.ai_analyze_replace_continue' : 'codestat.docs.ai_analyze_confirm_continue') }}</el-button>
      </template>
    </el-dialog>

    <GroupManager :open="groupOpen" @close="groupOpen = false" />

    <div v-if="pickOpen" class="mask" @click.self="closePick">
      <div class="dlg">
        <div class="dlgttl">{{ pickIndex < 0 ? $t('top.add_folder') : $t('gitstat.pick_title') }}</div>
        <div class="dlgrow">
          <input v-model="pickPath" :placeholder="$t('gitstat.repo_placeholder')" @keyup.enter="confirmPick" />
          <button class="browse" @click="browsePick">{{ $t('gitstat.browse') }}</button>
        </div>
        <div v-if="pickError" class="dlgerr">{{ pickError }}</div>
        <div class="dlgacts">
          <button class="ghost" @click="closePick">{{ $t('common.cancel') }}</button>
          <button class="ok" @click="confirmPick">{{ $t('common.ok') }}</button>
        </div>
      </div>
    </div>
  </div>
</template>

<style scoped>
.cs { display: flex; flex-direction: column; height: 100%; min-width: 0; overflow: hidden; }
.bar { flex: none; display: flex; align-items: center; gap: 14px; padding: 8px 12px; border-bottom: 1px solid var(--bd2); }
.ttl { color: var(--tx1); font-weight: 700; font-size: 13px; }
.topnav { display: flex; gap: 4px; align-items: center; }
.topnav-divider { width: 2px; align-self: stretch; min-height: 18px; background: var(--bd2, var(--bd)); margin: 0 8px; border-radius: 1px; }
.topbtn { background: none; border: 1px solid transparent; color: var(--tx3); border-radius: 4px; padding: 3px 12px; font-size: 12px; cursor: pointer; font-family: inherit; }
.topbtn:hover { color: var(--tx1); }
.topbtn.on { background: var(--bg1); border-color: var(--bd); color: var(--ac2); }
.code-pane { flex: 1; min-height: 0; display: flex; flex-direction: column; }
.pane { flex: 1; min-height: 0; display: flex; overflow: hidden; }
.pane.scroll { overflow: auto; }
.scheduler-pane { display: flex; flex-direction: column; }
.scheduler-pane > * { flex: 1; min-height: 0; }
.form { flex: none; display: flex; flex-direction: column; gap: 10px; padding: 12px; }
.dirs { display: flex; flex-direction: column; gap: 6px; min-width: 0; }
.flabel { font-size: 11px; color: var(--tx3); }
.dirrow { display: flex; gap: 6px; align-items: center; }
.dinput { flex: 1; min-width: 0; background: var(--bg4); color: var(--tx); border: 1px solid var(--bd); border-radius: 4px; padding: 5px 8px; font-size: 13px; }
.rm { flex: none; width: 28px; height: 28px; background: var(--bg4); color: var(--tx3); border: 1px solid var(--bd); border-radius: 4px; cursor: pointer; }
.rm:hover { color: var(--err); border-color: var(--err); }
.pick { flex: none; height: 28px; padding: 0 10px; background: var(--bg4); color: var(--tx3); border: 1px solid var(--bd); border-radius: 4px; cursor: pointer; font-size: 12px; }
.pick:hover { color: var(--tx1); border-color: var(--ac); }
.dirbtns { display: flex; align-items: center; gap: 8px; }
.add { background: none; border: 1px dashed var(--bd); color: var(--tx3); border-radius: 4px; padding: 4px 12px; font-size: 12px; cursor: pointer; }
.add:hover { color: var(--tx1); border-color: var(--ac); }
.fltrow { display: flex; flex-wrap: wrap; align-items: center; gap: 12px; font-size: 12px; color: var(--tx3); }
.fltlabel { color: var(--tx4); }
.chk { display: inline-flex; align-items: center; gap: 4px; cursor: pointer; }
.chk input { cursor: pointer; }
.extbox { display: flex; flex-direction: column; gap: 8px; }
.extbox .fld { width: 100%; }
.extbox input { width: 100%; background: var(--bg4); color: var(--tx); border: 1px solid var(--bd); border-radius: 4px; padding: 5px 8px; font-size: 12px; font-family: ui-monospace, Consolas, monospace; }
.fld { display: flex; flex-direction: column; gap: 4px; font-size: 11px; color: var(--tx3); }
.tabs { flex: 1; min-height: 0; display: flex; flex-direction: column; padding: 0 12px; }
.tabs :deep(.el-tabs__header) { flex: none; margin-bottom: 8px; }
.tabs :deep(.el-tabs__content) { flex: 1; min-height: 0; overflow: hidden; }
.tabs :deep(.el-tab-pane) { height: 100%; }
.docwrap { padding: 12px; display: flex; flex-direction: column; gap: 10px; max-width: 980px; }
.dochint { color: var(--tx3); font-size: 12px; line-height: 1.6; }
.dochint.warn { color: var(--warn); }
.docrow { display: flex; align-items: center; gap: 10px; }
.docgroup { display: flex; flex-direction: column; gap: 8px; padding: 10px 12px; border: 1px solid var(--bd); border-radius: 8px; background: var(--bg2); }
.docgroup-title { font-size: 12px; font-weight: 700; color: var(--tx1); }
.monitorgrid { display: grid; grid-template-columns: repeat(auto-fit, minmax(220px, 1fr)); gap: 10px; }
.monitorcard { display: flex; flex-direction: column; gap: 6px; padding: 10px; border: 1px solid var(--bd); border-radius: 8px; background: var(--bg1); }
.monitorcard.on { border-color: var(--ac); }
.monitorstatus { font-size: 12px; color: var(--tx3); }
.monitorstate::before { content: '●'; margin-right: 4px; color: var(--tx3); }
.monitorstate.on { color: var(--ac); }
.monitorstate.on::before { color: var(--ac); }
.docselect { flex: 0 0 auto; min-width: 140px; }
.coderow .docchk { min-width: 90px; }
.repourlsrow { align-items: flex-start; }
.repourlsrow .docchk { min-width: 118px; padding-top: 6px; }
.repourls { resize: vertical; min-height: 52px; font-family: inherit; line-height: 1.5; }
.docchk { display: inline-flex; align-items: center; gap: 6px; min-width: 118px; color: var(--tx2); font-size: 12px; cursor: pointer; }
.autodev { min-width: 0; font-size: 13px; }
.autodev.dim { opacity: .55; }
.docdefaults { display: flex; align-items: center; gap: 10px; flex-wrap: wrap; }
.docchk input { cursor: pointer; }
.docinput { flex: 1; min-width: 0; background: var(--bg4); color: var(--tx); border: 1px solid var(--bd); border-radius: 4px; padding: 6px 9px; font-size: 13px; }
.docbigbtns { display: flex; flex-wrap: wrap; gap: 12px; }
.bigbtn { flex: 1 1 220px; max-width: 320px; padding: 14px 22px; font-size: 14px; font-weight: 600; background: var(--bg4); color: var(--tx1); border: 1px solid var(--bd); border-radius: 6px; cursor: pointer; }
.bigbtn:hover:not(:disabled) { border-color: var(--bd); }
.bigbtn:disabled { opacity: .6; cursor: default; }
.bigbtn.running { background: #2563eb; border-color: #2563eb; color: #fff; }
.bigbtn.running:hover:not(:disabled) { border-color: #1d4ed8; color: #fff; }
.bigbtn.watching { background: #16a34a; border-color: #16a34a; color: #fff; }
.bigbtn.watching:hover:not(:disabled) { border-color: #15803d; color: #fff; }
.branchrow .docchk { min-width: 90px; }
.docdone { color: var(--tx3); font-size: 12px; line-height: 1.6; }
.solutionlatest { color: var(--tx2); font-weight: 600; }
.docerr { color: var(--err); font-size: 12px; }
.initprogress { border: 1px solid var(--bd2); border-radius: 8px; padding: 8px 10px; margin: 8px 0; background: var(--bg1); }
.initprogress-title { display: flex; align-items: center; gap: 10px; font-size: 12px; font-weight: 600; color: var(--tx2); margin-bottom: 6px; }
.initprogress-link { background: none; border: 0; padding: 0; color: var(--ac2, #3b82f6); cursor: pointer; font: inherit; font-weight: 600; }
.initprogress-time { font-size: 12px; font-weight: 400; color: var(--tx3, #6b7280); }
.initprogress-link:hover { text-decoration: underline; }
.initphase { display: flex; flex-wrap: wrap; align-items: baseline; gap: 6px; font-size: 12px; line-height: 1.7; color: var(--tx2); }
.initdot { width: 7px; height: 7px; border-radius: 50%; background: var(--tx3); flex: none; align-self: center; }
.initphase.st-done .initdot { background: var(--ok, #16a34a); }
.initphase.st-fallback .initdot { background: var(--warn, #d97706); }
.initphase.st-failed .initdot { background: var(--err, #dc2626); }
.initphase.st-skipped .initdot { background: var(--tx3); }
.initphase.st-running .initdot, .initphase.st-pending .initdot { background: var(--ac2, #3b82f6); }
.initphase-name { color: var(--tx1); }
.initphase-st { color: var(--tx3); }
.initphase-detail { color: var(--tx3); word-break: break-word; flex: 1 1 100%; }
.docres { display: flex; flex-direction: column; gap: 6px; border-top: 1px solid var(--bd2); padding-top: 8px; }
.docresrow { display: flex; align-items: flex-start; gap: 8px; font-size: 12px; line-height: 1.5; }
.docstatus { flex: none; width: 44px; font-weight: 700; }
.docresrow.ok .docstatus { color: var(--ok); }
.docresrow.bad .docstatus { color: var(--err); }
.docdir { flex: none; max-width: 320px; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; color: var(--tx2); font-family: ui-monospace, Consolas, monospace; }
.docmsg { flex: 1; min-width: 0; white-space: pre-wrap; word-break: break-word; color: var(--tx3); font-family: ui-monospace, Consolas, monospace; }
.mask { position: fixed; inset: 0; background: rgba(0, 0, 0, .45); display: flex; align-items: center; justify-content: center; z-index: 50; }
.dlg { width: min(520px, 92vw); background: var(--bg1); border: 1px solid var(--bd); border-radius: 8px; padding: 16px; box-shadow: 0 8px 30px rgba(0, 0, 0, .4); }
.dlgttl { color: var(--tx1); font-size: 14px; font-weight: 700; margin-bottom: 12px; }
.dlgrow { display: flex; gap: 8px; }
.dlgrow input { flex: 1; min-width: 0; background: var(--bg4); color: var(--tx); border: 1px solid var(--bd); border-radius: 4px; padding: 7px 10px; font-size: 13px; }
.browse { flex: none; background: var(--bg4); color: var(--tx3); border: 1px solid var(--bd); border-radius: 4px; padding: 0 14px; cursor: pointer; font-size: 13px; }
.browse:hover { color: var(--tx1); border-color: var(--ac); }
.dlgerr { margin-top: 8px; color: var(--err); font-size: 12px; }
.dlgacts { display: flex; justify-content: flex-end; gap: 8px; margin-top: 16px; }
.ghost { background: none; color: var(--tx3); border: 1px solid var(--bd); border-radius: 4px; padding: 6px 16px; cursor: pointer; }
.ghost:hover { color: var(--tx1); }
.ok { background: var(--ac); color: var(--onac); border: none; border-radius: 4px; padding: 6px 20px; font-weight: 600; cursor: pointer; }
.docgrid { width: 100%; box-sizing: border-box; display: grid; grid-template-columns: minmax(0, 1fr) clamp(380px, 30vw, 520px); gap: 16px; align-items: start; }
.docmain { min-width: 0; }
.docaside { display: flex; flex-direction: column; gap: 14px; position: sticky; top: 12px; max-height: calc(100vh - 180px); overflow: auto; min-width: 0; margin: 12px 12px 12px 0; padding: 12px; border: 1px solid var(--bd); border-radius: 8px; background: var(--bg2); }
@media (max-width: 1180px) {
  .docgrid { grid-template-columns: minmax(0, 1fr); }
  .docaside { position: static; max-height: none; overflow: visible; margin: 0 12px 12px; }
}
.doc-applied { margin: 8px 0; padding: 8px 10px; border: 1px solid var(--bd); border-radius: 6px; background: var(--bg2); }
.appliedrow { display: flex; align-items: baseline; gap: 8px; font-size: 12px; padding: 2px 0; min-width: 0; }
.appliedlabel { flex: none; color: var(--tx3); min-width: 64px; }
.appliedpath { color: var(--tx1); overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.aidlg { display: flex; flex-direction: column; gap: 4px; max-height: 66vh; overflow: auto; }
.aisec-title { font-weight: 600; font-size: 13px; margin-top: 8px; }
.ai-slot-row { display: flex; align-items: center; gap: 8px; padding: 2px 0; min-width: 0; }
.ai-slot-name { flex: none; min-width: 92px; font-size: 12px; color: var(--tx3); }
.ai-slot-input { flex: 1; min-width: 0; }
.ai-progress-label { display: inline-flex; align-items: center; gap: 6px; }
.ai-spinner { display: inline-block; width: 12px; height: 12px; border: 2px solid var(--bd); border-top-color: var(--ac, #2563eb); border-radius: 50%; animation: ai-spin .8s linear infinite; }
@keyframes ai-spin { to { transform: rotate(360deg); } }
.ai-session-link { max-width: 100%; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.ai-progress-dlg { display: flex; flex-direction: column; gap: 12px; }
.ai-progress-row { display: flex; align-items: center; gap: 8px; font-size: 13px; color: var(--tx1); }
.ai-task-box { display: flex; flex-direction: column; gap: 4px; padding: 8px 10px; border: 1px solid var(--bd2); border-radius: 6px; background: var(--bg2); }
.ai-task-link { display: flex; align-items: center; justify-content: space-between; gap: 10px; width: 100%; padding: 0; border: 0; background: none; color: var(--ac2, #3b82f6); font: inherit; font-size: 13px; font-weight: 600; cursor: pointer; text-align: left; }
.ai-task-link:hover { text-decoration: underline; }
.ai-task-name { min-width: 0; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.ai-task-go { flex: none; }
.ai-task-session { overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.base-choice { display: flex; flex-direction: column; gap: 14px; }
.base-choice-actions { display: flex; justify-content: flex-end; gap: 10px; flex-wrap: wrap; }
.audit-list { margin: 0; padding-left: 18px; font-size: 12px; color: var(--tx2); line-height: 1.7; }
.docmain-audit { margin: 0 12px 12px; }
.remote-embed-frame { width: 100%; height: calc(100vh - 140px); min-height: 520px; border: 1px solid var(--bd); border-radius: 8px; background: var(--bg1); }
.remote-embed-frame.standalone { height: calc(100vh - 190px); }
.remote-embed-frame.local { flex: 1; height: auto; min-height: 0; }
.local-embed-pane { padding: 10px 12px; }
.server-embed-pane { display: flex; flex-direction: column; gap: 8px; padding: 10px 12px; }
.server-embed-bar { display: flex; align-items: center; gap: 8px; flex-wrap: wrap; }
.server-embed-info { padding: 2px 0; }
.server-embed-name { font-size: 13px; font-weight: 600; color: var(--tx1); }
.server-embed-addr { font-size: 12px; color: var(--tx3, #6b7280); font-family: ui-monospace, SFMono-Regular, Menlo, Consolas, monospace; }
.mode-modal-mask { position: fixed; inset: 0; z-index: 2000; display: flex; align-items: center; justify-content: center; background: rgba(0,0,0,.45); padding: 16px; }
.mode-modal { width: 620px; max-width: 100%; max-height: 90vh; overflow: auto; background: var(--bg1, #fff); border: 1px solid var(--bd, #333); border-radius: 12px; padding: 20px; box-shadow: 0 12px 40px rgba(0,0,0,.35); }
.mode-title { font-size: 16px; font-weight: 700; margin-bottom: 6px; }
.mode-hint { font-size: 12px; opacity: .7; margin-bottom: 14px; }
.mode-cards { display: grid; grid-template-columns: 1fr 1fr; gap: 12px; }
.mode-card { display: flex; flex-direction: column; gap: 6px; text-align: left; padding: 16px; border: 2px solid var(--bd, #444); border-radius: 10px; background: transparent; cursor: pointer; color: inherit; }
.mode-card.on { border-color: var(--ac2, #3b82f6); background: color-mix(in srgb, var(--ac2, #3b82f6) 10%, transparent); }
.mode-card-title { font-size: 14px; font-weight: 700; }
.mode-card-desc { font-size: 12px; opacity: .75; line-height: 1.5; }
.mode-mysql { display: flex; flex-direction: column; gap: 8px; margin-top: 14px; }
.mode-row { display: flex; align-items: center; gap: 10px; }
.mode-row > span { width: 96px; flex: none; font-size: 12px; }
.mode-actions { display: flex; justify-content: flex-end; gap: 8px; margin-top: 16px; }
</style>
