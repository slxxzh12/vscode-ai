<script setup lang="ts">
import { ref, watch, onMounted, onBeforeUnmount, computed } from 'vue';
import { CollabS2C } from '@devflow/shared/collab';
import { nodeFp } from '../nodeKey';
import { useProjects } from '../useProjects';
import { useCodePrefs } from '../codePrefs';
import { useCodeGroups } from '../codeGroups';
import { t } from '../i18n';
import { ElMessageBox } from 'element-plus';
import { loadPipelineConfig, savePipelineConfig, fetchCodeRepo, listPipelines, createPipeline, removePipeline, setActivePipeline, updatePipeline } from '../pipeline';
import { detectDocDefaults } from '../docDefaults';
import { pickErrorText } from '../pickFolder';
import GitStat from './GitStat.vue';
import RealCodeStat from './RealCodeStat.vue';
import SecretScan from './SecretScan.vue';
import GroupManager from './GroupManager.vue';
import GroupView from '../collaboration/GroupView.vue';
import TokenStatsView from '../collaboration/TokenStatsView.vue';
import DocStat from './DocStat.vue';
import AutoCommitTasks from './AutoCommitTasks.vue';
import { useCollab } from '../collaboration/useCollab';
import type { useTerminal } from '../useTerminal';
import { DOC_SLOTS, DOC_GROUPS, createDocState, normalizeDocState, selectedDocDirs, type DocSlot, type DocState } from '../docUpdate';

type StatTab = 'code' | 'token' | 'docs' | 'docstats';
type CodeTab = 'git' | 'real' | 'scan';
const props = defineProps<{ projectRoot?: string; tab?: StatTab; terminal?: ReturnType<typeof useTerminal> }>();
const emit = defineEmits<{ (e: 'update:tab', v: StatTab): void }>();
const projectsApi = useProjects();

const { prefs, load: loadPrefs } = useCodePrefs();
const { load: loadGroups } = useCodeGroups();
const collab = useCollab();

const innerTab = ref<StatTab>(props.tab || 'docs');
const tab = computed<StatTab>({
  get: () => props.tab ?? innerTab.value,
  set: (v) => { innerTab.value = v; emit('update:tab', v); },
});
watch(() => props.tab, (v) => { if (v) innerTab.value = v; });
const codeTab = ref<CodeTab>('git');
const leftTabs: StatTab[] = ['docs'];
const rightTabs: StatTab[] = ['docstats', 'token', 'code'];
const dirs = ref<string[]>(['']);
const recents = ref<string[]>([]);
const pickIndex = ref(-1);
const pickOpen = ref(false);
const pickPath = ref('');
const pickError = ref('');
const groupOpen = ref(false);
let recentKey = 'devflow-codestat-recent';
let dirsKey = 'devflow-codestat-dirs';
let autoSaveTimer: ReturnType<typeof setTimeout> | undefined;

// 「更新文档」页签：文档仓根目录 + 7 个实际目录（代码仓/知识库/方案仓/工作流/经验/技能/规则）+ 勾选，记住上次选择。
const docState = ref<DocState>(createDocState(''));
const docsGroupSlots = DOC_GROUPS[0].slots;
const opencodeGroupSlots = DOC_GROUPS[2].slots;
const codeLayout = ref<'auto' | 'subdir' | 'root'>('auto');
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
const pipelines = ref<{ id: string; name: string; solutionDir: string; codeDir: string }[]>([]);
const activePipelineId = ref('');
// 目标分支（默认 master）
const baseBranch = ref('master');
const gitProvider = ref('auto');
const detectStartDate = ref('');
let lastDetectStartDate = '';
interface DocResult { dir: string; ok: boolean; code?: string; message?: string }
const docResults = ref<DocResult[]>([]);
const docHint = ref('');
const docInitRunning = ref(false);
const docInitHint = ref('');
function saveDocState() { void persistDocState(); }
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
      });
    }
  } catch (e: any) {
    if (String(e?.message || '') === 'duplicate-dir') docHint.value = t('pipeline.duplicate_hint');
  }
}
watch(docState, () => { clearTimeout(docSaveTimer); docSaveTimer = setTimeout(saveDocState, 400); }, { deep: true });

// 选中/修改文档仓根目录后：先回填已存在的知识库等子目录，再从 README 识别并拉取代码仓。
async function autoFillFromBase(root: string) {
  if (!root || root === lastPromptedRoot) return;
  let r;
  try { r = await detectDocDefaults(root, { create: false }); } catch { return; }
  const hits = DOC_SLOTS.filter((s) => s !== 'code' && r.detected?.[s] && r.paths?.[s]);
  if (!hits.length) return;   // 没有已存在的文档目录，不填
  lastPromptedRoot = root;
  let filled = 0;
  for (const s of hits) {
    if (String(docState.value[s].path || '').trim() !== r.paths[s]) filled += 1;
    docState.value[s].path = r.paths[s];
    docState.value[s].selected = true;
  }
  if (filled) docHint.value = t('codestat.docs.autofill_done', { n: filled });
}

function codeErrText(r: { error?: string; message?: string | null }): string {
  const code = r.error || '';
  const key = 'codestat.docs.code_err.' + code;
  const label = t(key);
  return label === key ? (r.message || code) : label;
}

// 读取 <base>/docs/readme.md 识别代码仓地址：外层已有代码则复用/不 clone，没有才 clone 到 <base>/code。
async function fetchCodeFromReadme(baseInput: string) {
  const root = String(baseInput || '').trim();
  if (!root) { codeFetchError.value = t('codestat.docs.defaults_need_root'); return; }
  codeFetching.value = true;
  codeFetchError.value = '';
  codeFetchHint.value = '';
  try {
    const r = await fetchCodeRepo(root, { layout: codeLayout.value });
    if (r.error) {
      codeFetchError.value = t('codestat.docs.code_fetch_failed', { msg: codeErrText(r) });
      return;
    }
    if (r.layout) codeLayout.value = r.layout;
    if (r.path) {
      docState.value.code.path = r.path;
      docState.value.code.selected = true;
    }
    if (r.originMismatch) {
      codeFetchHint.value = t('codestat.docs.code_fetch_mismatch', { origin: r.origin || '', url: r.expectedUrl || '' });
      return;
    }
    if (r.action === 'skipped') {
      codeFetchHint.value = t('codestat.docs.code_fetch_skipped', {
        reason: t('codestat.docs.code_reason.' + (r.reason || 'no-url')),
      });
      return;
    }
    codeFetchHint.value = t('codestat.docs.code_fetch_done', {
      url: r.url || '',
      action: t('codestat.docs.code_action.' + (r.action || 'exists')),
    });
  } catch (e: any) {
    codeFetchError.value = t('codestat.docs.code_fetch_failed', { msg: e?.message || String(e) });
  } finally {
    codeFetching.value = false;
  }
}

async function onBaseChange() {
  const root = docState.value.base.path.trim();
  if (!root) return;
  await persistDocState();
  await autoFillFromBase(root);
  await fetchCodeFromReadme(root);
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
      docState.value[slot].path = r.path;
      if (slot === 'base') void onBaseChange();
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
async function loadWatch() {
  try {
    const r = await fetch('/api/pipeline/watch').then((x) => (x.ok ? x.json() : null));
    if (!r) return;
    watchOn.value = !!r.running;
    watchPending.value = Number(r.pending || 0);
    watchLastScan.value = Number(r.lastScanAt || 0);
  } catch { /* ignore */ }
}
// —— 多流水线（多代码仓）页签：加载 / 新建 / 切换 / 删除 ——
async function loadPipelines(migrate = true) {
  try {
    const r = await listPipelines();
    pipelines.value = (r.pipelines || []).map((p) => ({ id: p.id, name: p.name, solutionDir: p.solutionDir || '', codeDir: p.codeDir || '' }));
    activePipelineId.value = r.activeId || (pipelines.value[0]?.id || '');
    // 首次：把已有全局目录迁移进当前流水线，避免空流水线把已有配置清掉
    const act = pipelines.value.find((p) => p.id === activePipelineId.value);
    const sol = docState.value.solution?.path || '';
    const cod = docState.value.code?.path || '';
    if (migrate && act && !act.solutionDir && !act.codeDir && (sol || cod)) {
      try { await updatePipeline(act.id, { solutionDir: sol, codeDir: cod }); act.solutionDir = sol; act.codeDir = cod; } catch { /* ignore */ }
    }
  } catch { /* 忽略 */ }
}
async function addPipeline() {
  try {
    const j = await createPipeline({});
    await loadPipelines();
    if (j?.pipeline?.id) await switchPipeline(j.pipeline.id);
  } catch (e: any) {
    docError.value = String(e?.message || '') === 'duplicate-dir' ? t('pipeline.duplicate_hint') : t('pipeline.config_failed');
  }
}
function applyPipelineDirs(entry?: { solutionDir?: string; codeDir?: string }) {
  docState.value.solution.path = entry?.solutionDir || '';
  docState.value.solution.selected = !!entry?.solutionDir;
  docState.value.code.path = entry?.codeDir || '';
  docState.value.code.selected = !!entry?.codeDir;
}
async function switchPipeline(id: string) {
  if (!id || id === activePipelineId.value) return;
  try {
    await setActivePipeline(id, { enabled: watchOn.value });
    activePipelineId.value = id;
    // 载入该仓自己的文档/代码目录（空则清空，避免把上一个仓的目录串过来）
    applyPipelineDirs(pipelines.value.find((p) => p.id === id));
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
async function toggleGateCheck(v: boolean) {
  try {
    const cfg = await savePipelineConfig({ autoDev: autoDev.value, autoMerge: autoMerge.value, gateCheck: v });
    gateCheck.value = cfg.gateCheck === true;
  } catch {
    gateCheck.value = !v;
    docError.value = t('pipeline.config_failed');
  }
}
function onGateCheckChange(e: Event) {
  void toggleGateCheck((e.target as HTMLInputElement).checked);
}
function agentsHint(r: any): string {
  const a = r?.agents;
  if (!a?.ok) return '';
  return a.action === 'created' || a.action === 'prepended' || a.action === 'appended' ? ' · ' + t('codestat.docs.init_agents') : '';
}
async function applyDocDefaults() {
  const root = docState.value.base.path.trim() || docState.value.code.path.trim() || docState.value.solution.path.trim();
  if (!root) { docError.value = t('codestat.docs.defaults_need_root'); return; }
  try {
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
    // 初始化当前目录没有代码时，按 README 地址 clone 到 <根>/code。
    await fetchCodeFromReadme(docState.value.base.path);
  } catch (e: any) {
    docError.value = t('top.add_failed', { msg: e?.message || String(e) });
  }
}
onMounted(() => {
  void loadAutoDev();
  void loadPipelines();
  void loadWatch();
  watchTimer = setInterval(() => { void loadWatch(); }, 5000);
});
async function runInitSamples() {
  const hasPath = !!docState.value.base.path.trim() || DOC_SLOTS.some((s) => docState.value[s].path.trim());
  if (!hasPath) { docError.value = t('codestat.docs.init_need'); return; }
  docInitRunning.value = true;
  docError.value = '';
  docInitHint.value = '';
  await persistDocState();   // 同步给后台定时任务使用
  try {
    const res = await fetch('/api/doc-update/init-samples', { method: 'POST' });
    if (!res.ok) throw new Error(`HTTP ${res.status}`);
    const r = await res.json();
    docInitHint.value = t('codestat.docs.init_done', { dirs: r?.createdDirs || 0, created: r?.created || 0, skipped: r?.skipped || 0 }) + agentsHint(r);
    if (r?.failed) docError.value = t('codestat.docs.init_failed', { failed: r.failed });
    try {
      const st = await fetch('/api/doc-update').then((x) => (x.ok ? x.json() : null));
      if (st) docState.value = normalizeDocState(st, props.projectRoot || '');
    } catch { /* 忽略刷新失败，保留当前选择 */ }
  } catch (e: any) {
    docError.value = String(e?.message || e);
  } finally {
    docInitRunning.value = false;
  }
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
  dirsKey = `devflow-codestat-dirs-${fp}`;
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
  try {
    const a = JSON.parse(localStorage.getItem(recentKey) || '[]');
    recents.value = Array.isArray(a) ? a.filter((x) => typeof x === 'string').slice(0, 20) : [];
  } catch { recents.value = []; }
  let saved: string[] = [];
  try {
    const a = JSON.parse(localStorage.getItem(dirsKey) || '[]');
    saved = Array.isArray(a) ? a.filter((x) => typeof x === 'string' && x.trim()) : [];
  } catch { saved = []; }
  if (saved.length) dirs.value = saved;
  else if (props.projectRoot) dirs.value = [props.projectRoot];
  else if (recents.value.length) dirs.value = [recents.value[0]];
  void loadPrefs();
  void loadGroups();
  void collab.refresh().catch(() => {});
  if (props.terminal) {
    unsubs.push(
      props.terminal.on(CollabS2C.COLLAB_SYNCED, () => { collab.refresh().catch(() => {}); }),
      props.terminal.on(CollabS2C.COLLAB_INBOX, () => { collab.refresh().catch(() => {}); }),
      props.terminal.on(CollabS2C.COLLAB_CHAT, (payload: any) => collab.handleS2C(CollabS2C.COLLAB_CHAT, payload)),
      props.terminal.on(CollabS2C.COLLAB_CMD_PENDING, (payload: any) => collab.handleS2C(CollabS2C.COLLAB_CMD_PENDING, payload)),
      props.terminal.on(CollabS2C.COLLAB_HEARTBEAT, () => { collab.refresh().catch(() => {}); }),
    );
  }
});

watch(tab, (v) => {
  if (v === 'token') void collab.refresh().catch(() => {});
});

function persistDirs() {
  const list = [...new Set(dirs.value.map((d) => d.trim()).filter(Boolean))];
  try { localStorage.setItem(dirsKey, JSON.stringify(list)); } catch { /* ignore */ }
}

watch(dirs, () => {
  clearTimeout(autoSaveTimer);
  autoSaveTimer = setTimeout(persistDirs, 400);
}, { deep: true });

onBeforeUnmount(() => { clearTimeout(autoSaveTimer); clearTimeout(docSaveTimer); if (watchTimer) clearInterval(watchTimer); unsubs.forEach((u) => u()); });

function addDir() { pickIndex.value = -1; pickPath.value = ''; pickError.value = ''; pickOpen.value = true; }
function removeDir(i: number) {
  const next = dirs.value.filter((_, j) => j !== i);
  dirs.value = next.length ? next : [''];
}

function chooseDir(i: number) {
  pickIndex.value = i;
  pickPath.value = dirs.value[i] || '';
  pickError.value = '';
  pickOpen.value = true;
}

function closePick() { pickOpen.value = false; }
function confirmPick() {
  const p = pickPath.value.trim();
  const i = pickIndex.value;
  if (i < 0) {
    if (p) dirs.value = [...new Set([...dirs.value.map((d) => d.trim()).filter(Boolean), p])];
  } else {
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
    <header class="bar">
      <span class="ttl">{{ $t('codestat.title') }}</span>
      <nav class="topnav">
        <button v-for="k in leftTabs" :key="k" class="topbtn" :class="{ on: tab === k }" @click="tab = k">{{ $t('codestat.tab.' + k) }}</button>
        <span class="topnav-divider" />
        <button v-for="k in rightTabs" :key="k" class="topbtn" :class="{ on: tab === k }" @click="tab = k">{{ $t('codestat.tab.' + k) }}</button>
      </nav>
    </header>

    <div v-if="tab === 'code'" class="code-pane">
    <div v-if="codeTab === 'git' || codeTab === 'real' || codeTab === 'scan'" class="form">
      <div class="dirs">
        <span class="flabel">{{ $t('gitstat.repo_label') }}</span>
        <div v-for="(d, i) in dirs" :key="i" class="dirrow">
          <input class="dinput" v-model="dirs[i]" list="codestat-recents" :placeholder="$t('gitstat.repo_placeholder')" />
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

    <section v-else-if="tab === 'docs'" class="pane scroll">
      <div class="docgrid">
      <div class="docmain">
      <div class="docwrap">
        <div class="pipeline-tabs">
          <div v-for="p in pipelines" :key="p.id" class="ptab" :class="{ on: p.id === activePipelineId, hasx: pipelines.length > 1 }">
            <button type="button" class="ptab-name" :title="p.solutionDir || ''" @click="switchPipeline(p.id)">{{ p.name }}</button>
            <button v-if="pipelines.length > 1" type="button" class="ptab-x" :title="$t('pipeline.tab_remove')" @click="removePipelineById(p.id)">×</button>
          </div>
          <button type="button" class="ptab padd" :title="$t('pipeline.tab_add')" @click="addPipeline">＋</button>
        </div>
        <div class="dochint">{{ $t('codestat.docs.hint') }}</div>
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
        <label class="docchk autodev" :class="{ dim: !autoDev }">
          <input type="checkbox" :checked="gateCheck" :disabled="!autoDev" @change="onGateCheckChange" />
          <span>{{ $t('codestat.docs.gate_check') }}</span>
        </label>
        <div class="dochint">{{ $t('pipeline.auto_dev_hint') }}</div>
        <div class="dochint" :class="{ warn: !gateCheck }">{{ gateCheck ? $t('pipeline.gate_check_hint') : $t('pipeline.gate_check_off_hint') }}</div>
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
        <div class="docrow branchrow">
          <label class="docchk"><span>{{ $t('pipeline.detect_start') }}</span></label>
          <input class="docinput" type="date" v-model="detectStartDate" @change="saveDetectStartDate" />
        </div>
        <div class="dochint">{{ $t('pipeline.detect_start_hint') }}</div>
        <div class="docdefaults">
          <button class="pick" @click="applyDocDefaults">{{ $t('codestat.docs.apply_defaults') }}</button>
          <span class="dochint">{{ $t('codestat.docs.defaults_hint') }}</span>
        </div>
        <div class="docgroup">
          <div class="docgroup-title">{{ $t('codestat.docs.group_docs') }}</div>
          <div class="docrow baserow">
            <label class="docchk"><span>{{ $t('codestat.docs.base') }}</span></label>
            <input class="docinput" v-model="docState.base.path" :placeholder="$t('codestat.docs.placeholder')" @change="onBaseChange" />
            <button class="pick" @click="pickDocDir('base')">{{ $t('top.choose') }}</button>
          </div>
          <div class="dochint">{{ $t('codestat.docs.base_hint') }}</div>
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
            <button class="pick" :disabled="codeFetching || !docState.base.path.trim()" @click="fetchCodeFromReadme(docState.base.path)">
              {{ codeFetching ? $t('codestat.docs.code_fetching') : $t('codestat.docs.code_fetch') }}
            </button>
          </div>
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
        <div class="docbigbtns">
          <button class="bigbtn" :disabled="docInitRunning || docRunning" @click="runInitSamples">
            {{ docInitRunning ? $t('codestat.docs.initializing') : $t('codestat.docs.init') }}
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
        <div v-if="docError" class="docerr">{{ docError }}</div>
        <div v-if="docInitHint" class="docdone">{{ docInitHint }}</div>
        <div v-if="docHint" class="docdone">{{ docHint }}</div>
        <div v-if="docResults.length" class="docres">
          <div v-for="r in docResults" :key="r.dir" class="docresrow" :class="{ ok: r.ok, bad: !r.ok }">
            <span class="docstatus">{{ r.ok ? $t('codestat.docs.ok') : $t('codestat.docs.failed') }}</span>
            <span class="docdir">{{ r.dir }}</span>
            <span class="docmsg">{{ r.message || r.code || '' }}</span>
          </div>
        </div>
      </div>
      </div>
      <aside class="docaside" :aria-label="$t('codestat.docs.auto_tasks')">
        <AutoCommitTasks compact />
      </aside>
      </div>
    </section>
    <section v-else-if="tab === 'docstats'" class="pane scroll"><DocStat /></section>
    <section v-else class="pane token-pane">
      <div class="group-aside"><GroupView :collab="collab" left-only /></div>
      <div class="token-main"><TokenStatsView :collab="collab" /></div>
    </section>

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
.token-pane { min-width: 0; }
.group-aside { width: 300px; flex: none; min-height: 0; display: flex; }
.token-main { flex: 1; min-width: 0; min-height: 0; display: flex; overflow: hidden; }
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
.pipeline-tabs { display: flex; flex-wrap: wrap; align-items: center; gap: 6px; border-bottom: 1px solid var(--bd); padding-bottom: 8px; }
.ptab { position: relative; display: inline-flex; align-items: center; background: var(--bg4); border: 1px solid var(--bd); color: var(--tx3); border-radius: 4px; padding: 4px 10px; font-size: 12px; }
.ptab.hasx { padding-right: 20px; }
.ptab.on { background: var(--acc, #2563eb); border-color: var(--acc, #2563eb); color: #fff; }
.ptab-name { background: none; border: none; color: inherit; padding: 0; font-size: 12px; cursor: pointer; font-family: inherit; }
.ptab-x { position: absolute; top: 0; right: 0; width: 16px; height: 16px; display: inline-flex; align-items: center; justify-content: center; background: none; border: none; color: inherit; padding: 0; font-size: 12px; line-height: 1; cursor: pointer; opacity: .6; border-radius: 0 4px 0 4px; }
.ptab-x:hover { opacity: 1; background: rgba(0, 0, 0, .15); }
.ptab.on .ptab-x:hover { background: rgba(255, 255, 255, .25); }
.ptab.padd { padding: 4px 10px; font-weight: 700; cursor: pointer; }
.ptab:hover { border-color: var(--acc, #2563eb); }
.dochint { color: var(--tx3); font-size: 12px; line-height: 1.6; }
.dochint.warn { color: var(--warn); }
.docrow { display: flex; align-items: center; gap: 10px; }
.docgroup { display: flex; flex-direction: column; gap: 8px; padding: 10px 12px; border: 1px solid var(--bd); border-radius: 8px; background: var(--bg2); }
.docgroup-title { font-size: 12px; font-weight: 700; color: var(--tx1); }
.docselect { flex: 0 0 auto; min-width: 140px; }
.coderow .docchk { min-width: 90px; }
.docchk { display: inline-flex; align-items: center; gap: 6px; min-width: 118px; color: var(--tx2); font-size: 12px; cursor: pointer; }
.autodev { min-width: 0; font-size: 13px; }
.autodev.dim { opacity: .55; }
.docdefaults { display: flex; align-items: center; gap: 10px; flex-wrap: wrap; }
.docchk input { cursor: pointer; }
.docinput { flex: 1; min-width: 0; background: var(--bg4); color: var(--tx); border: 1px solid var(--bd); border-radius: 4px; padding: 6px 9px; font-size: 13px; }
.docbigbtns { display: flex; flex-wrap: wrap; gap: 12px; }
.bigbtn { flex: 1 1 220px; max-width: 320px; padding: 14px 22px; font-size: 14px; font-weight: 600; background: var(--bg4); color: var(--tx1); border: 1px solid var(--bd); border-radius: 6px; cursor: pointer; }
.bigbtn:hover:not(:disabled) { border-color: var(--ac); color: var(--ac); }
.bigbtn:disabled { opacity: .6; cursor: default; }
.bigbtn.watching { background: #16a34a; border-color: #16a34a; color: #fff; }
.bigbtn.watching:hover:not(:disabled) { border-color: #15803d; color: #fff; }
.branchrow .docchk { min-width: 90px; }
.docdone { color: var(--tx3); font-size: 12px; line-height: 1.6; }
.docerr { color: var(--err); font-size: 12px; }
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
.docaside { position: sticky; top: 12px; max-height: calc(100vh - 180px); overflow: auto; min-width: 0; margin: 12px 12px 12px 0; padding: 12px; border: 1px solid var(--bd); border-radius: 8px; background: var(--bg2); }
@media (max-width: 1180px) {
  .docgrid { grid-template-columns: minmax(0, 1fr); }
  .docaside { position: static; max-height: none; overflow: visible; margin: 0 12px 12px; }
}
</style>
