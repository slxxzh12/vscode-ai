<script setup lang="ts">
import { ref, computed, onBeforeUnmount, onMounted, watch } from 'vue';
import { t, locale } from '../i18n';
import type { Workflow } from '../workflowModel';
import WorkflowPreviewTab from './WorkflowPreviewTab.vue';
import WorkflowFilesTab from './WorkflowFilesTab.vue';

const props = defineProps<{ sessionId?: string; projectId?: string | null }>();

const emit = defineEmits<{ (e: 'close'): void; (e: 'saved'): void }>();
const model = ref<Workflow[]>([]);
const busy = ref(false);
const msg = ref('');
const reloadToken = ref(0);
const refreshing = ref(false);
const promptsDir = ref('');
const promptsPath = ref('');
const promptsLoading = ref(false);
const dirOpen = ref(false);
const seedDir = ref('');

const sessionId = computed(() => String(props.sessionId || ''));
const projectId = computed(() => String(props.projectId || ''));
// 会话 id / 项目 id 只在非空时附加，空值时保持原有请求形态
function withSession(url: string) {
  const extra: string[] = [];
  if (sessionId.value) extra.push(`sessionId=${encodeURIComponent(sessionId.value)}`);
  if (projectId.value) extra.push(`projectId=${encodeURIComponent(projectId.value)}`);
  if (!extra.length) return url;
  return url + (url.includes('?') ? '&' : '?') + extra.join('&');
}
// 会话 id / 项目 id 只在非空时并入请求体，空值保持原有 body 形态
function sessionParams() {
  const out: Record<string, string> = {};
  if (sessionId.value) out.sessionId = sessionId.value;
  if (projectId.value) out.projectId = projectId.value;
  return out;
}

const currentId = ref('');
const current = computed<Workflow | null>(() => model.value.find((w) => w.id === currentId.value) || model.value[0] || null);
watch(model, () => {
  if (!model.value.some((w) => w.id === currentId.value)) currentId.value = model.value[0]?.id || '';
});

async function load() {
  try {
    const r = await fetch(withSession(`/api/workflows-xml?local=1&lang=${encodeURIComponent(locale.value)}`)).then((x) => x.json());
    const next = Array.isArray(r?.workflows) ? r.workflows : [];
    // 内容没变化就不替换 model 引用：否则 2s 轮询 / 「从文件刷新」每次都会换新数组，
    // 触发预览 watch(current) 反复把阶段重置到第一个，看起来像死循环闪动。
    if (JSON.stringify(next) !== JSON.stringify(model.value)) {
      model.value = JSON.parse(JSON.stringify(next));
    }
  } catch { return; }
  if (!model.value.some((w) => w.id === currentId.value)) currentId.value = model.value[0]?.id || '';
}

async function refreshModel() {
  const keep = currentId.value;
  await load();
  if (model.value.some((w) => w.id === keep)) currentId.value = keep;
}

async function loadPromptsDir() {
  if (!currentId.value) { promptsDir.value = ''; promptsPath.value = ''; return; }
  promptsLoading.value = true;
  try {
    const r = await fetch(withSession(`/api/workflows-tree?workflowId=${encodeURIComponent(currentId.value)}&local=1`)).then((x) => x.json());
    const node = Array.isArray(r?.tree) ? r.tree[0] : null;
    promptsPath.value = String(node?.path || '');
    promptsDir.value = String(node?.abs || (r?.root && node?.path ? `${r.root}/${node.path}` : r?.root || ''));
  } catch {
    promptsDir.value = ''; promptsPath.value = '';
  } finally {
    promptsLoading.value = false;
  }
}
watch([currentId, reloadToken], () => { void loadPromptsDir(); });
watch(sessionId, () => { void refreshModel(); void loadPromptsDir(); });
watch(locale, () => { void refreshModel(); void loadPromptsDir(); });

// 默认（种子）工作流目录：与当前工作流无关，独立加载，currentId 为空时也能展示
async function loadSeedDir() {
  try {
    const r = await fetch(withSession('/api/workflows-tree?local=1')).then((x) => x.json());
    seedDir.value = String(r?.seedDir || '');
  } catch {
    seedDir.value = '';
  }
}

async function openSeedDir() {
  msg.value = '';
  try {
    const res = await fetch('/api/workflows-reveal', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ seed: true }),
    });
    if (!res.ok) {
      const j: any = await res.json().catch(() => ({}));
      throw new Error(j?.error || `HTTP ${res.status}`);
    }
  } catch (e: any) {
    msg.value = t('wfe.files.reveal_failed', { msg: String(e?.message || e) });
  }
}

// 当前目录未初始化 .opencode/workflows 时，一键创建并写入示例工作流/提示词，成功后自动加载
async function initLocal() {
  if (busy.value) return;
  busy.value = true;
  msg.value = '';
  try {
    const res = await fetch('/api/workflows-init', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ local: true, ...sessionParams() }),
    });
    const j: any = await res.json().catch(() => ({}));
    if (!res.ok) throw new Error(j.error || j.message || `HTTP ${res.status}`);
    await refreshModel();
    await loadPromptsDir();
    emit('saved');
    msg.value = t('wfe.init_done');
  } catch (e: any) {
    msg.value = t('wfe.failed', { msg: String(e?.message || e) });
  } finally {
    busy.value = false;
  }
}

async function refreshFromFiles() {
  refreshing.value = true;
  msg.value = '';
  try {
    await refreshModel();
    await loadPromptsDir();
    msg.value = t('wfe.refreshed');
  } catch (e: any) {
    msg.value = t('wfe.failed', { msg: String(e?.message || e) });
  } finally {
    refreshing.value = false;
  }
}

async function restoreDefault() {
  if (!current.value) return;
  const name = current.value.label || current.value.id;
  if (!window.confirm(t('wfe.restore_confirm', { name }))) return;
  busy.value = true;
  msg.value = '';
  try {
    const res = await fetch('/api/workflows-restore', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ workflowId: currentId.value, local: true, ...sessionParams() }),
    });
    const j: any = await res.json().catch(() => ({}));
    if (!res.ok) throw new Error(j.message || j.error || `HTTP ${res.status}`);
    if (Array.isArray(j.workflows)) model.value = JSON.parse(JSON.stringify(j.workflows));
    if (!model.value.some((w) => w.id === currentId.value)) currentId.value = model.value[0]?.id || '';
    reloadToken.value += 1;
    emit('saved');
    msg.value = t('wfe.restored');
  } catch (e: any) {
    msg.value = t('wfe.failed', { msg: String(e?.message || e) });
  } finally {
    busy.value = false;
  }
}

async function forceOverwriteAll() {
  if (!model.value.length) return;
  if (!window.confirm(t('wfe.force_confirm'))) return;
  busy.value = true;
  msg.value = '';
  try {
    const res = await fetch('/api/workflows-restore', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ all: true, local: true, ...sessionParams() }),
    });
    const j: any = await res.json().catch(() => ({}));
    if (!res.ok) throw new Error(j.message || j.error || `HTTP ${res.status}`);
    if (Array.isArray(j.workflows)) model.value = JSON.parse(JSON.stringify(j.workflows));
    if (!model.value.some((w) => w.id === currentId.value)) currentId.value = model.value[0]?.id || '';
    reloadToken.value += 1;
    emit('saved');
    msg.value = t('wfe.force_restored');
  } catch (e: any) {
    msg.value = t('wfe.failed', { msg: String(e?.message || e) });
  } finally {
    busy.value = false;
  }
}

async function openPromptsDir() {
  msg.value = '';
  try {
    const res = await fetch('/api/workflows-reveal', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ path: promptsPath.value, local: true, ...sessionParams() }),
    });
    if (!res.ok) {
      const j: any = await res.json().catch(() => ({}));
      throw new Error(j?.error || `HTTP ${res.status}`);
    }
  } catch (e: any) {
    msg.value = t('wfe.files.reveal_failed', { msg: String(e?.message || e) });
  }
}

async function onLanguageChange(e: Event) {
  const language = (e.target as HTMLSelectElement).value;
  if (!currentId.value) return;
  msg.value = '';
  try {
    const res = await fetch('/api/workflows-language', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ workflowId: currentId.value, language, local: true, ...sessionParams() }),
    });
    const j: any = await res.json().catch(() => ({}));
    if (!res.ok) throw new Error(j.error || j.message || `HTTP ${res.status}`);
    if (Array.isArray(j.workflows)) model.value = JSON.parse(JSON.stringify(j.workflows));
    reloadToken.value += 1;
    emit('saved');
    msg.value = t('wfe.language_saved');
  } catch (e: any) {
    msg.value = t('wfe.failed', { msg: String(e?.message || e) });
    await refreshModel();
  }
}

function close() { emit('close'); }
function toggleDir() { dirOpen.value = !dirOpen.value; }
function onDirDeleted() { void refreshFromFiles(); }
let timer: ReturnType<typeof setInterval> | null = null;
onMounted(() => {
  void load();
  void loadSeedDir();
  timer = setInterval(() => { if (!busy.value) void load(); }, 2000);
});
onBeforeUnmount(() => { if (timer) clearInterval(timer); timer = null; });
</script>

<template>
  <div class="weoverlay">
    <div class="webox">
      <header class="weh">
        <span class="wtitle">{{ $t('wfe.title') }}</span>
        <button class="weopen" :class="{ on: dirOpen }" :title="$t('wfe.open_prompts_hint')" @click="toggleDir">{{ $t('wfe.open_dir') }}</button>
        <button class="weopen wrefresh" :disabled="refreshing" :title="$t('wfe.refresh_from_files_hint')" @click="refreshFromFiles">{{ $t('wfe.refresh_from_files') }}</button>
        <button class="wex" @click="close">×</button>
      </header>
      <div class="web">
        <aside class="wenav">
          <div class="wnhead">
            <span class="wnlabel">{{ $t('pc.workflow') }}</span>
          </div>
          <div class="wnlist">
            <button v-for="w in model" :key="w.id" class="wnitem" :class="{ on: w.id === currentId }" :title="w.id" @click="currentId = w.id">
              <span class="wnname">{{ w.label || w.id }}</span>
            </button>
            <div v-if="model.length === 0" class="wnempty">{{ $t('wfe.preview.empty') }}</div>
          </div>
        </aside>
        <div class="wemain">
          <div v-if="dirOpen" class="wedir">
            <div class="wedirhead">
              <div class="wedirrow">
                <span class="wedirttl">{{ $t('wfe.prompts_dir') }}</span>
                <button v-if="promptsDir" class="wedirpath" :title="$t('wfe.open_dir_hint')" @click="openPromptsDir">{{ promptsDir }}</button>
                <span v-else class="wedirpath empty">{{ promptsLoading ? $t('wfe.loading') : $t('wfe.prompts_dir_empty') }}</span>
                <button class="wedirx" :title="$t('common.close')" @click="dirOpen = false">×</button>
              </div>
              <div class="wedirrow">
                <span class="wedirttl">{{ $t('wfe.seed_dir') }}</span>
                <button v-if="seedDir" class="wedirpath" :title="$t('wfe.seed_dir_hint')" @click="openSeedDir">{{ seedDir }}</button>
                <span v-else class="wedirpath empty">{{ $t('wfe.seed_dir_empty') }}</span>
              </div>
            </div>
            <WorkflowFilesTab v-if="currentId" :workflow-id="currentId" :session-id="sessionId" :project-id="projectId" @deleted="onDirDeleted" />
          </div>
          <template v-else>
            <div class="wepathbar">
              <div class="welangrow">
                <span class="wepathlabel">{{ $t('wfe.language') }}</span>
                <select class="welangsel" :value="current?.language || ''" :disabled="!current" @change="onLanguageChange">
                  <option value="">{{ $t('wfe.language_default') }} ({{ locale }})</option>
                  <option value="zh-CN">{{ $t('wfe.language_zh') }}</option>
                  <option value="en">{{ $t('wfe.language_en') }}</option>
                </select>
                <span class="wepathhint">{{ $t('wfe.language_hint') }}</span>
              </div>
              <div class="wepathlabel">{{ $t('wfe.prompts_dir') }}</div>
              <button v-if="promptsDir" class="wepath" :title="$t('wfe.open_dir_hint')" @click="openPromptsDir">{{ promptsDir }}</button>
              <span v-else class="wepath empty">{{ promptsLoading ? $t('wfe.loading') : $t('wfe.prompts_dir_empty') }}</span>
              <div v-if="promptsDir" class="wepathhint">{{ $t('wfe.prompts_edit_hint') }}</div>
              <div v-else-if="!promptsLoading" class="wepathhint weinitrow">
                <span>{{ $t('wfe.init_local_hint') }}</span>
                <button class="weinit" :disabled="busy" @click="initLocal">{{ $t('wfe.init_local') }}</button>
              </div>
              <div class="wepathlabel">{{ $t('wfe.seed_dir') }}</div>
              <button v-if="seedDir" class="wepath" :title="$t('wfe.seed_dir_hint')" @click="openSeedDir">{{ seedDir }}</button>
              <span v-else class="wepath empty">{{ $t('wfe.seed_dir_empty') }}</span>
            </div>
            <WorkflowPreviewTab :model="model" />
          </template>
        </div>
      </div>
      <footer class="wef">
        <span class="wemsg">{{ msg }}</span>
        <button class="webtn" :disabled="busy || !model.length" :title="$t('wfe.force_hint')" @click="forceOverwriteAll">{{ $t('wfe.force_overwrite') }}</button>
        <button class="webtn" :disabled="busy || !current" :title="$t('wfe.restore_hint')" @click="restoreDefault">{{ $t('wfe.restore_default') }}</button>
      </footer>
    </div>
  </div>
</template>

<style scoped>
.weoverlay { position: fixed; inset: 0; background: rgba(0,0,0,.5); display: flex; align-items: center; justify-content: center; z-index: 60; }
.webox { width: 94vw; height: 90vh; max-width: 1600px; background: var(--bg1); color: var(--tx1); border: 1px solid var(--bd); border-radius: 10px; box-shadow: 0 18px 50px rgba(0,0,0,.45); display: flex; flex-direction: column; overflow: hidden; }
.weh { display: flex; align-items: center; gap: 14px; padding: 10px 14px; background: var(--bg4); }
.wtitle { font-weight: 700; }
.tabs { display: flex; gap: 4px; margin-left: auto; }
.tab { background: none; border: 1px solid transparent; color: var(--tx3); border-radius: 4px; padding: 3px 12px; font-size: 12px; cursor: pointer; font-family: inherit; }
.tab.on { background: var(--bg1); border-color: var(--bd); color: var(--tx1); }
.weopen { background: none; border: 1px solid var(--bd); color: var(--tx2); border-radius: 4px; padding: 4px 10px; font-size: 12px; cursor: pointer; font-family: inherit; }
.weopen:hover:not(:disabled) { border-color: var(--ac2); color: var(--ac2); }
.weopen.on { border-color: var(--ac2); color: var(--ac2); }
.weopen:disabled { opacity: .5; cursor: default; }
.wex { margin-left: auto; background: none; border: none; color: var(--tx3); font-size: 18px; cursor: pointer; }
.wex:hover { color: var(--tx1); }
.web { flex: 1; min-height: 0; display: flex; padding: 12px 14px; gap: 12px; }
.wenav { flex: none; width: 200px; display: flex; flex-direction: column; border: 1px solid var(--bd); border-radius: 6px; overflow: hidden; background: var(--bg2); }
.wnhead { display: flex; align-items: center; justify-content: space-between; padding: 6px 8px; border-bottom: 1px solid var(--bd2); }
.wnlabel { font-size: 11px; text-transform: uppercase; color: var(--ac2); }
.wnlist { flex: 1; min-height: 0; overflow-y: auto; padding: 4px; }
.wnitem { display: flex; align-items: center; gap: 4px; width: 100%; background: none; border: 1px solid transparent; border-radius: 4px; color: var(--tx1); padding: 5px 6px; cursor: pointer; font-size: 12px; font-family: inherit; text-align: left; }
.wnitem:hover { background: var(--bg3); }
.wnitem.on { color: var(--ac2); border-color: var(--ac2); }
.wnname { flex: 1; min-width: 0; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.wnempty { color: var(--tx6); font-size: 12px; padding: 12px 6px; }
.wemain { flex: 1; min-width: 0; min-height: 0; display: flex; flex-direction: column; overflow-y: auto; }
.wedir { flex: 1; min-height: 0; display: flex; flex-direction: column; gap: 8px; }
.wedirhead { flex: none; display: flex; flex-direction: column; gap: 6px; padding: 8px 12px; border: 1px solid var(--bd); border-radius: 6px; background: var(--bg2); }
.wedirrow { display: flex; align-items: center; gap: 10px; min-width: 0; }
.wedirttl { flex: none; font-size: 11px; text-transform: uppercase; color: var(--ac2); }
.wedirpath { flex: 1; min-width: 0; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; background: none; border: none; padding: 0; color: var(--ac2); font: 12px ui-monospace, Consolas, monospace; text-align: left; cursor: pointer; }
.wedirpath:hover { text-decoration: underline; }
.wedirpath.empty { color: var(--tx6); cursor: default; }
.wedirx { flex: none; margin-left: auto; background: none; border: none; color: var(--tx3); font-size: 18px; line-height: 1; cursor: pointer; }
.wedirx:hover { color: var(--tx1); }
.wepathbar { flex: none; display: flex; flex-direction: column; gap: 5px; padding: 10px 12px; margin-bottom: 10px; border: 1px solid var(--bd); border-radius: 6px; background: var(--bg2); }
.wepathlabel { font-size: 11px; text-transform: uppercase; color: var(--ac2); }
.welangrow { display: flex; align-items: center; gap: 8px; flex-wrap: wrap; }
.welangsel { background: var(--bg1); color: var(--tx1); border: 1px solid var(--bd); border-radius: 4px; padding: 3px 6px; font-size: 12px; font-family: inherit; }
.welangsel:disabled { opacity: .5; }
.wepath { align-self: flex-start; max-width: 100%; background: none; border: none; padding: 0; color: var(--ac2); font: 12px ui-monospace, Consolas, monospace; text-align: left; word-break: break-all; cursor: pointer; }
.wepath:hover { text-decoration: underline; }
.wepath.empty { color: var(--tx6); cursor: default; }
.wepathhint { color: var(--tx4); font-size: 12px; }
.weinitrow { display: flex; align-items: center; gap: 8px; flex-wrap: wrap; }
.weinit { background: var(--bg5); color: var(--tx2); border: 1px solid var(--bd); border-radius: 4px; padding: 3px 10px; cursor: pointer; font-family: inherit; font-size: 12px; }
.weinit:hover:not(:disabled) { border-color: var(--ac2); }
.weinit:disabled { opacity: .5; cursor: default; }
.wef { display: flex; align-items: center; gap: 8px; padding: 10px 14px; border-top: 1px solid var(--bd2); }
.wemsg { flex: 1; min-width: 0; color: var(--tx3); font-size: 12px; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.webtn { background: var(--bg5); color: var(--tx2); border: 1px solid var(--bd); border-radius: 4px; padding: 6px 14px; cursor: pointer; font-family: inherit; }
.webtn:hover:not(:disabled) { border-color: var(--ac2); }
.webtn:disabled { opacity: .5; cursor: default; }
</style>
