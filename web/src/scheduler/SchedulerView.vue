<script setup lang="ts">
import { ref, computed, onMounted, onBeforeUnmount, watch } from 'vue';
import { useScheduler, type TaskView, type TaskPrompt, type DirTaskCandidate, type DirTaskWorkflow } from './useScheduler';
import SchedulerReportView from './SchedulerReportView.vue';
import JobsView from '../jobs/JobsView.vue';
import JobsStatsView from '../jobs/JobsStatsView.vue';
import NgaProcessTerminal from './NgaProcessTerminal.vue';
import { formatNgaEvents } from './ngaProcess';
import { pendingSchedulerPrompt, clearSchedulerPrompt, pendingSchedulerEdit, clearSchedulerEdit, pendingSchedulerOpen, clearSchedulerOpen, clearSchedulerOpenUrl } from './schedulerIntent';
import { scheduleSummary, formatTime, runStatusLabel, recentJobsOf, typeLabel } from './format';
import { t } from '../i18n';
import { pickErrorText } from '../pickFolder';
import CodeEditor from '../components/CodeEditor.vue';
import RunningSpinner from '../components/RunningSpinner.vue';
import Pager from '../components/Pager.vue';
import CleanupDialog from './CleanupDialog.vue';
import { SCHED_QUEUE_TOPIC } from '@devflow/shared/scheduler';
import { renderRemoteMarkdown } from '../markdown';
import { useMarkdownEnhance } from '../markdown-enhance/useEnhance';

const props = defineProps<{ terminal: any; onOpenSession?: (sessionId: string, agent?: string, workflowPath?: string) => void; projectRoot?: string; projectId?: string | null }>();
const sched = useScheduler(props.terminal);
const { state } = sched;

const showEditor = ref(false);
const editingId = ref<string | null>(null);
const editPrompts = ref<TaskPrompt[]>([]);
const editPromptId = ref('');
const editPromptHash = ref('');
const pickedPath = ref('');
const form = ref<any>(emptyForm());
const editFolderPath = computed(() => {
  const cwd = String(form.value.cwd || '').trim();
  if (cwd) return cwd;
  const fp = String(pickedPath.value || form.value.filePath || '').trim();
  return fp ? dirOf(fp) : '';
});
function openTaskFolder(path: string) {
  const p = String(path || '').trim();
  if (!p) return;
  window.dispatchEvent(new CustomEvent('df-open-folder', { detail: { path: p } }));
  showEditor.value = false;
}
const detailTask = ref<TaskView | null>(null);
const infoTask = ref<TaskView | null>(null);
const infoJob = computed(() => (infoTask.value?.recentJobs || [])[0] || null);
const infoFolder = computed(() => {
  const t = infoTask.value;
  if (!t) return '';
  const cwd = String(t.cwd || '').trim();
  if (cwd) return cwd;
  const fp = String(t.filePath || '').trim();
  if (fp) {
    const i = Math.max(fp.lastIndexOf('\\'), fp.lastIndexOf('/'));
    if (i > 0) return fp.slice(0, i);
  }
  return String((t as any).workflowDir || (t.ai as any)?.workflowDir || '').trim();
});
const infoType = computed(() => typeLabel(String(infoTask.value?.type || 'shell')));
const infoStatus = computed(() => (infoTask.value?.enabled ? t('sched.enabled') : t('sched.status.paused')));
const infoSchedule = computed(() => (infoTask.value?.schedule ? scheduleSummary(infoTask.value.schedule) : '—'));
const infoLanguage = computed(() => String(infoTask.value?.language || '').trim() || t('sched.language.default'));
const infoPrompt = computed(() => {
  const tk = infoTask.value;
  if (!tk) return '';
  if (tk.type === 'shell') return String(tk.command || '');
  if (tk.type !== 'ai' || !tk.ai) return '';
  if (tk.ai.source === 'file') return String(tk.filePath || '');
  if (tk.ai.source === 'command') return String(tk.ai.commandName || '');
  return String(tk.ai.prompt || '');
});
const infoPromptTitle = computed(() => (infoTask.value?.type === 'ai' ? t('sched.detail.prompt') : t('sched.field.command')));
function openTaskInfo(task: TaskView) { infoTask.value = task; }
function closeTaskInfo() { infoTask.value = null; }
function openReportFromInfo() {
  const task = infoTask.value;
  infoTask.value = null;
  if (task) openDetail(task);
}
function openFolderFromInfo() {
  const path = infoFolder.value;
  if (!path) return;
  window.dispatchEvent(new CustomEvent('df-open-folder', { detail: { path } }));
  infoTask.value = null;
}
const mainTab = ref<'tasks' | 'jobs' | 'stats'>('jobs');
const navTaskId = ref('');
const navJobId = ref('');
const navSelectOnly = ref(false);
watch(pendingSchedulerOpen, (v) => {
  if (!v) return;
  navTaskId.value = v.taskId || '';
  navJobId.value = v.jobId || '';
  navSelectOnly.value = !!v.selectOnly;
  mainTab.value = 'jobs';
  clearSchedulerOpen();
}, { immediate: true });
watch(mainTab, (tab) => {
  if (tab !== 'jobs') clearSchedulerOpenUrl();
});
const cleanupOpen = ref(false);
const masterSaving = ref(false);
async function onMasterSwitchChange(v: boolean | string | number) {
  const next = !!v;
  if (masterSaving.value) return;
  masterSaving.value = true;
  state.error = '';
  try {
    await sched.setMasterSwitch(next);
  } catch (e: any) {
    state.error = t('sched.master.failed', { msg: String(e?.message || e) });
  } finally {
    masterSaving.value = false;
  }
}
const filteredTasks = computed(() => state.tasks);
// 分组展示：周期性任务 / 一次性任务
const taskGroups = computed(() => {
  const all = filteredTasks.value || [];
  return [
    { key: 'recurring', title: t('sched.group.recurring'), tasks: all.filter((x) => !x.once) },
    { key: 'once', title: t('sched.group.once'), tasks: all.filter((x) => x.once) },
  ];
});

function emptyForm() {
  return {
    name: '', enabled: true, once: false, cwd: '', filePath: '', type: 'ai', language: '', command: '',
    ai: { source: 'file', commandName: '', prompt: '' },
    schedule: { mode: 'interval', interval: { every: 30, unit: 'minute' }, daily: { at: '09:30', weekdays: [] } },
    approvalRequired: false, onlyLocal: false, uniqueKey: '', weight: 0, partitionId: null, maxRunMilliSecond: 0, groupName: 'default', cleanupKeep: 0,
  };
}
function taskIcon(t: TaskView): string {
  if (t.type === 'shell') return '⌘';
  if (t.type === 'ai') return t.ai?.source === 'file' ? '📄' : '🤖';
  if (t.type === 'docs') return '🔄';
  if (t.type === 'init') return '🧠';
  if (t.type === 'docscan') return '🔍';
  return '·';
}
function openCreate() {
  editingId.value = null;
  editPrompts.value = [];
  editPromptId.value = '';
  editPromptHash.value = '';
  pickedPath.value = '';
  form.value = emptyForm();
  showEditor.value = true;
}
async function openEdit(task: TaskView) {
  editingId.value = task.id;
  editPrompts.value = [];
  editPromptId.value = '';
  editPromptHash.value = task.promptHash || '';
  pickedPath.value = task.filePath || '';
  form.value = JSON.parse(JSON.stringify({
    name: task.name, enabled: task.enabled, once: !!task.once, cwd: task.cwd || '', filePath: task.filePath || '', type: task.type,
    language: task.language || '',
    command: task.command || '', ai: task.ai || { source: 'command', commandName: '', prompt: '' }, schedule: task.schedule,
    approvalRequired: !!task.approvalRequired, onlyLocal: !!task.onlyLocal, uniqueKey: task.uniqueKey || '',
    weight: task.weight || 0, partitionId: task.partitionId ?? null, maxRunMilliSecond: task.maxRunMilliSecond || 0, groupName: task.groupName || 'default',
    cleanupKeep: Number.isInteger((task as any).cleanupKeep)
      ? (task as any).cleanupKeep
      : (((task.schedule as any)?.interval?.unit === 'second' || (task.schedule as any)?.interval?.unit === 'minute') ? 1 : 0),
  }));
  showEditor.value = true;
  if (task.type !== 'ai' || task.ai?.source !== 'prompt') return;
  try {
    const r = await sched.loadTaskPrompts(task.id, task.promptHash || '');
    editPrompts.value = r.prompts;
    const active = r.prompts.find((p) => p.id === r.activeId) || r.prompts[0];
    if (active) {
      editPromptId.value = String(active.id);
      editPromptHash.value = active.hash;
    } else {
      editPromptHash.value = task.promptHash || '';
    }
  } catch { /* 无历史版本时按当前提示词编辑 */ }
}
function applyPromptRef() {
  const id = editPromptId.value.trim();
  const hash = editPromptHash.value.trim();
  const found = editPrompts.value.find((p) =>
    (id && String(p.id) === id)
    || (hash && (p.hash === hash || (hash.length >= 8 && p.hash.startsWith(hash))))) || null;
  if (!found) return;
  editPromptId.value = String(found.id);
  editPromptHash.value = found.hash;
  form.value.ai.prompt = found.prompt;
}
function applyPromptById() {
  editPromptHash.value = '';
  applyPromptRef();
}
function applyPromptByHash() {
  editPromptId.value = '';
  applyPromptRef();
}
function extOf(p: string): string { const i = p.lastIndexOf('.'); return i >= 0 ? p.slice(i).toLowerCase() : ''; }
function dirOf(p: string): string { const i = Math.max(p.lastIndexOf('\\'), p.lastIndexOf('/')); return i > 0 ? p.slice(0, i) : p; }
async function pickCommandFile() {
  state.error = '';
  try {
    const r = await sched.pickFile();
    if (r.error) { state.error = r.error === 'unsupported' ? t('sched.pick_unsupported') : t('sched.pick_failed', { msg: r.message || r.error }); return; }
    if (r.cancelled || !r.path) return;
    pickedPath.value = r.path;
    form.value.filePath = r.path;
    const ext = extOf(r.path);
    form.value.cwd = dirOf(r.path);
    if (ext === '.md') {
      const base = r.path.replace(/\\/g, '/').split('/').pop() || '';
      const isCommand = state.aiCommands.some((c) => c.name === base);
      form.value.type = 'ai';
      form.value.ai = isCommand
        ? { source: 'command', commandName: base, prompt: '' }
        : { source: 'prompt', commandName: '', prompt: (r.content || '').trim() || t('sched.ai.file_prompt') };
    } else {
      state.error = t('sched.unsupported_file', { ext: ext || '?' });
    }
  } catch (e: any) { state.error = String(e?.message || e); }
}
const dirTaskOpen = ref(false);
const dirTaskChecking = ref(false);
const dirTaskListOnly = ref(false);
const dirTaskDir = ref('');
const dirTaskCandidates = ref<DirTaskCandidate[]>([]);
const dirTaskChecked = ref<string[]>([]);
const dirTaskName = ref('');
const dirTaskAgent = ref('');
const dirTaskSkills = ref<{ id: string; name: string; group: string; path: string }[]>([]);
const dirTaskWorkflows = ref<DirTaskWorkflow[]>([]);
const dirTaskWorkflow = ref<DirTaskWorkflow | null>(null);
const dirTaskSelected = ref<string[]>([]);
const dirTaskSkillLoading = ref(false);
const dirTaskWorkflowLoading = ref(false);
const dirTaskSaving = ref(false);
const dirTaskSchedule = ref<any>({ mode: 'interval', interval: { every: 1, unit: 'day' }, daily: { at: '09:30' } });
const RETENTION_UNIT_MS: Record<string, number> = { second: 1000, minute: 60_000, hour: 3_600_000, day: 86_400_000 };
const dirTaskRetention = ref<any>({ every: 30, unit: 'minute' });
const dirTaskRetentionTouched = ref(false);
function defaultDirTaskRetention(schedule: any) {
  if (schedule?.mode === 'interval') {
    const unit = schedule.interval?.unit;
    if (unit === 'second') return { every: 30, unit: 'minute' };
    if (unit === 'minute') return { every: 1, unit: 'day' };
    if (unit === 'day') return { every: 90, unit: 'day' };
    return { every: 30, unit: 'day' };
  }
  return { every: 90, unit: 'day' };
}
watch(dirTaskSchedule, (s) => {
  if (dirTaskRetentionTouched.value) return;
  dirTaskRetention.value = defaultDirTaskRetention(s);
}, { deep: true });
const dirTaskSelectable = computed(() => dirTaskCandidates.value.filter((c) => !c.expired));
const dirTaskAllChecked = computed(() => {
  const list = dirTaskSelectable.value;
  return list.length > 0 && list.every((c) => dirTaskChecked.value.includes(c.folderName));
});
function dirBaseName(p: string): string {
  const parts = String(p || '').replace(/\\/g, '/').replace(/\/+$/, '').split('/');
  return parts[parts.length - 1] || 'task';
}
function dirTaskErrText(code: string): string {
  if (code === 'bad-dir') return t('sched.dir_task.err.bad_dir');
  if (code === 'name-required') return t('sched.dir_task.err.name_required');
  if (code === 'bad-schedule') return t('sched.dir_task.err.bad_schedule');
  if (code === 'folder-exists') return t('sched.dir_task.err.folder_exists');
  if (code === 'select-required') return t('sched.dir_task.err.select_required');
  return t('sched.dir_task.err.create_failed', { msg: code });
}
async function prepareDirTask(dir: string, listOnly = false) {
  state.error = '';
  dirTaskOpen.value = true;
  dirTaskChecking.value = true;
  dirTaskListOnly.value = listOnly;
  dirTaskDir.value = dir;
  dirTaskCandidates.value = [];
  dirTaskChecked.value = [];
  dirTaskSkills.value = [];
  dirTaskWorkflows.value = [];
  dirTaskWorkflow.value = null;
  dirTaskSelected.value = [];
  dirTaskAgent.value = '';
  try {
    const scan = await sched.scanTaskDirs(dir);
    const list = Array.isArray(scan?.tasks) ? scan.tasks : [];
    dirTaskCandidates.value = list;
    dirTaskChecked.value = list.filter((c) => !c.expired).map((c) => c.folderName);
    if (list.length || listOnly) return;
    dirTaskName.value = t('sched.dir_task.default_name', { name: dirBaseName(dir) });
    dirTaskSchedule.value = { mode: 'interval', interval: { every: 1, unit: 'day' }, daily: { at: '09:30' } };
    dirTaskRetentionTouched.value = false;
    dirTaskRetention.value = defaultDirTaskRetention(dirTaskSchedule.value);
    dirTaskSkillLoading.value = true;
    dirTaskWorkflowLoading.value = true;
    try {
      const r = await sched.scanProjectSkills(dir);
      if (r.projectRoot) dirTaskDir.value = r.projectRoot;
      dirTaskSkills.value = r.skills || [];
      dirTaskWorkflows.value = r.workflows || [];
      if (r.focusSkill && r.focusSkill !== '.' && dirTaskSkills.value.some((s) => s.id === r.focusSkill || s.path === r.focusSkill)) {
        dirTaskSelected.value = [r.focusSkill];
      }
    } finally { dirTaskSkillLoading.value = false; dirTaskWorkflowLoading.value = false; }
  } catch (e: any) {
    state.error = dirTaskErrText(String(e?.message || e));
  } finally { dirTaskChecking.value = false; }
}
async function startDirTask() {
  state.error = '';
  let picked: any = null;
  try { picked = await sched.pickFolder(); }
  catch (e: any) { state.error = pickErrorText({ error: 'failed', message: String(e?.message || e) }); return; }
  if (picked?.error) { state.error = pickErrorText(picked); return; }
  if (picked?.cancelled || !picked?.path) return;
  await prepareDirTask(String(picked.path), false);
}
async function repickDirTask() {
  state.error = '';
  let picked: any = null;
  try { picked = await sched.pickFolder(); }
  catch (e: any) { state.error = pickErrorText({ error: 'failed', message: String(e?.message || e) }); return; }
  if (picked?.error) { state.error = pickErrorText(picked); return; }
  if (picked?.cancelled || !picked?.path) return;
  await prepareDirTask(String(picked.path), dirTaskListOnly.value);
}
function closeDirTask() {
  dirTaskOpen.value = false;
  dirTaskChecking.value = false;
  dirTaskListOnly.value = false;
  dirTaskCandidates.value = [];
  dirTaskChecked.value = [];
  dirTaskSkills.value = [];
  dirTaskWorkflows.value = [];
  dirTaskWorkflow.value = null;
  dirTaskSelected.value = [];
  dirTaskAgent.value = '';
  dirTaskSaving.value = false;
  dirTaskRetentionTouched.value = false;
}
async function addTaskDirFromHeader() {
  state.error = '';
  let picked: any = null;
  try { picked = await sched.pickFolder(); }
  catch (e: any) { state.error = pickErrorText({ error: 'failed', message: String(e?.message || e) }); return; }
  if (picked?.error) { state.error = pickErrorText(picked); return; }
  if (picked?.cancelled || !picked?.path) return;
  await prepareDirTask(String(picked.path), true);
}
function toggleDirTaskCandidate(c: DirTaskCandidate) {
  if (c.expired) return;
  const i = dirTaskChecked.value.indexOf(c.folderName);
  if (i >= 0) dirTaskChecked.value.splice(i, 1);
  else dirTaskChecked.value.push(c.folderName);
}
function toggleAllDirTaskCandidates() {
  if (dirTaskAllChecked.value) {
    const set = new Set(dirTaskSelectable.value.map((c) => c.folderName));
    dirTaskChecked.value = dirTaskChecked.value.filter((x) => !set.has(x));
    return;
  }
  const set = new Set(dirTaskChecked.value);
  for (const c of dirTaskSelectable.value) set.add(c.folderName);
  dirTaskChecked.value = [...set];
}
async function confirmDirTaskSelection() {
  if (!dirTaskDir.value || !dirTaskChecked.value.length || dirTaskSaving.value) return;
  dirTaskSaving.value = true;
  state.error = '';
  const folders = dirTaskChecked.value.slice();
  try {
    await sched.addTaskDir(dirTaskDir.value, folders);
    closeDirTask();
  } catch (e: any) {
    state.error = dirTaskErrText(String(e?.message || e));
  } finally { dirTaskSaving.value = false; }
}
function toggleDirTaskSkill(id: string) {
  dirTaskWorkflow.value = null;
  const i = dirTaskSelected.value.indexOf(id);
  if (i >= 0) dirTaskSelected.value.splice(i, 1);
  else dirTaskSelected.value.push(id);
}
function toggleDirTaskWorkflow(w: DirTaskWorkflow) {
  if (dirTaskWorkflow.value && dirTaskWorkflow.value.dir === w.dir) {
    dirTaskWorkflow.value = null;
    return;
  }
  dirTaskWorkflow.value = w;
  dirTaskSelected.value = [];
}
async function saveDirTask() {
  if (!dirTaskDir.value) return;
  if (!dirTaskName.value.trim()) { state.error = t('sched.dir_task.err.name_required'); return; }
  if (!dirTaskSelected.value.length && !dirTaskWorkflow.value) { state.error = t('sched.dir_task.err.select_required'); return; }
  const mode = dirTaskSchedule.value.mode;
  const schedule = mode === 'interval'
    ? { mode: 'interval', interval: { every: Math.max(1, Number(dirTaskSchedule.value.interval.every) || 1), unit: dirTaskSchedule.value.interval.unit } }
    : { mode: 'daily', daily: { at: dirTaskSchedule.value.daily.at, weekdays: [] } };
  const retentionEvery = Math.max(1, Number(dirTaskRetention.value.every) || 1);
  const retentionMs = retentionEvery * (RETENTION_UNIT_MS[dirTaskRetention.value.unit] || 60_000);
  dirTaskSaving.value = true;
  state.error = '';
  try {
    const selected = dirTaskWorkflow.value
      ? []
      : dirTaskSkills.value.filter((s) => dirTaskSelected.value.includes(s.id));
    await sched.createDirTask({
      dir: dirTaskDir.value,
      name: dirTaskName.value.trim(),
      agent: dirTaskAgent.value.trim(),
      skills: selected,
      workflow: dirTaskWorkflow.value,
      schedule,
      retentionMs,
    });
    closeDirTask();
  } catch (e: any) {
    state.error = dirTaskErrText(String(e?.message || e));
  } finally { dirTaskSaving.value = false; }
}
const showImport = ref(false);
const importDir = ref('');
const importMsg = ref('');
async function browseImportDir() {
  state.error = '';
  try {
    const r = await sched.pickFolder();
    if (r.error) { state.error = pickErrorText(r); return; }
    if (r.cancelled || !r.path) return;
    importDir.value = r.path;
  } catch (e: any) { state.error = String(e?.message || e); }
}
async function doImport() {
  state.error = '';
  importMsg.value = '';
  const dir = importDir.value.trim();
  if (!dir) { state.error = t('sched.import.bad_dir'); return; }
  try {
    const r = await sched.importManifests(dir);
    importMsg.value = t('sched.import.result', { imported: r.imported || 0, overwritten: r.overwritten || 0, failed: (r.failed || []).length });
    showImport.value = false;
  } catch (e: any) { state.error = String(e?.message || e); }
}
async function save() {
  const body = JSON.parse(JSON.stringify(form.value));
  if (!body.cwd) body.cwd = null;
  if (!body.filePath) body.filePath = null;
  if (body.type !== 'shell') delete body.command;
  if (body.type !== 'ai') delete body.ai;
  if (body.uniqueKey === '') body.uniqueKey = null;
  if (body.partitionId === '' || body.partitionId == null || !Number.isInteger(Number(body.partitionId))) body.partitionId = null;
  else body.partitionId = Number(body.partitionId);
  if (!body.maxRunMilliSecond) body.maxRunMilliSecond = null;
  if (!body.language) body.language = null;
  if (body.cleanupKeep === '' || body.cleanupKeep == null || !Number.isInteger(Number(body.cleanupKeep))) body.cleanupKeep = null;
  else body.cleanupKeep = Number(body.cleanupKeep);
  if (body.once) body.enabled = false;
  else body.once = false;
  try {
    const saved = editingId.value
      ? await sched.updateTask(editingId.value, body)
      : await sched.createTask(body);
    if (saved?.id && saved.type === 'ai' && saved.ai?.source === 'prompt') {
      try {
        const r = await sched.loadTaskPrompts(saved.id, saved.promptHash || '');
        const active = r.prompts.find((p) => p.hash === saved.promptHash) || r.prompts.find((p) => p.id === r.activeId) || r.prompts[0];
        editPromptId.value = active ? String(active.id) : '';
        editPromptHash.value = active?.hash || saved.promptHash || '';
      } catch { /* 提示词历史加载失败不影响任务保存 */ }
    }
    showEditor.value = false;
  } catch (e: any) { state.error = String(e?.message || e); }
}
async function remove(task: TaskView) {
  if (!confirm(t('sched.remove_confirm', { name: task.name }))) return;
  await sched.removeTask(task.id);
  if (detailTask.value?.id === task.id) detailTask.value = null;
}
function exportTask(task: TaskView) {
  const data: any = {
    format: 'void_manifest',
    version: 1,
    name: task.name,
    type: task.type,
    enabled: task.enabled,
    once: !!task.once,
    schedule: task.schedule,
  };
  if (task.language) data.language = task.language;
  if (task.type === 'shell') data.command = task.command;
  if (task.type === 'ai') {
    data.ai = { ...(task.ai || {}) };
    if (task.filePath) data.filePath = task.filePath;
  }
  const blob = new Blob([JSON.stringify(data, null, 2)], { type: 'application/json' });
  const a = document.createElement('a');
  a.href = URL.createObjectURL(blob);
  a.download = `${task.name || task.id}.json`;
  a.click();
  URL.revokeObjectURL(a.href);
}
function downloadJson(name: string, text: string) {
  const a = document.createElement('a');
  a.href = URL.createObjectURL(new Blob([text], { type: 'application/json' }));
  a.download = name;
  a.click();
  URL.revokeObjectURL(a.href);
}
async function exportAllTasks() {
  state.error = '';
  try {
    const res = await fetch('/api/scheduler/tasks/export');
    if (!res.ok) throw new Error(`HTTP ${res.status}`);
    const text = await res.text();
    downloadJson(`scheduled-tasks-${new Date().toISOString().slice(0, 10)}.json`, text);
  } catch (e: any) { state.error = String(e?.message || e); }
}
const importAllInput = ref<HTMLInputElement | null>(null);
function pickImportAll() {
  importAllInput.value?.click();
}
async function onImportAllFile(e: Event) {
  const input = e.target as HTMLInputElement;
  const file = input.files?.[0];
  input.value = '';
  if (!file) return;
  state.error = '';
  let tasks: any[] = [];
  try {
    const data = JSON.parse(await file.text());
    tasks = Array.isArray(data) ? data : data?.tasks;
    if (!Array.isArray(tasks)) throw new Error('bad-file');
  } catch {
    state.error = t('sched.import_all.bad_file');
    return;
  }
  try {
    const res = await fetch('/api/scheduler/tasks/import-all', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ tasks }),
    });
    const r = await res.json().catch(() => ({}));
    if (!res.ok) throw new Error(r.message || r.error || `HTTP ${res.status}`);
    await sched.refresh();
    alert(t('sched.import_all.result', { imported: r.imported || 0, updated: r.updated || 0, failed: (r.failed || []).length }));
  } catch (e: any) { state.error = String(e?.message || e); }
}
async function runNow(task: TaskView) {
  runPending.value[task.id] = true;
  try { await sched.runNow(task.id); await sched.refresh(); }
  catch (e: any) { state.error = String(e?.message || e); }
  finally { delete runPending.value[task.id]; }
}
const runPending = ref<Record<string, boolean>>({});
function isRunning(task: TaskView) { return !!runPending.value[task.id] || !!task.recentJobs?.some((j) => j.status === 3); }
async function stop(task: TaskView) { await sched.stopTask(task.id); await sched.refresh(); }
async function toggle(task: TaskView) {
  const enabled = !task.enabled;
  await sched.updateTask(task.id, { enabled, ...(enabled && task.once ? { once: false, deleteAfter: null } : {}) });
}
function openDetail(task: TaskView) { detailTask.value = task; }
async function editPromptFromDetail(promptId: number | null) {
  const task = detailTask.value;
  if (!task) return;
  await openEdit(task);
  if (promptId != null) {
    editPromptId.value = String(promptId);
    editPromptHash.value = '';
    applyPromptRef();
  }
}
const WEEKDAYS = computed(() => [1, 2, 3, 4, 5, 6, 7].map((v) => ({ v, t: t('sched.wdshort.' + v) })));
function toggleWeekday(v: number) {
  const arr: number[] = form.value.schedule.daily.weekdays;
  const i = arr.indexOf(v);
  if (i >= 0) arr.splice(i, 1); else arr.push(v);
}
// 近 N 次执行结果（左→右 时间递增）
const RECENT_N = 10;
function lastJobs(task: TaskView) { return recentJobsOf(task.recentJobs, RECENT_N); }
function jobSessionOf(job: any): string {
  try {
    const r = JSON.parse(job?.result || '{}');
    return String(r.sessionId || r.ngaSessionId || r.agentSessionId || '');
  } catch { return ''; }
}
function latestSessionOf(task: TaskView): { jobId: string; sessionId: string } | null {
  for (const job of task.recentJobs || []) {
    const sid = jobSessionOf(job);
    if (sid) return { jobId: job.jobId, sessionId: sid };
  }
  // 定时任务本身不直接执行（派生一次性副本），作业不在本任务下；用绑定回来的最近 session。
  const last = String((task as any).lastSessionId || '');
  if (last) return { jobId: '', sessionId: last };
  return null;
}
async function openTaskSession(task: TaskView) {
  const hit = latestSessionOf(task);
  if (!hit) return;
  if (!hit.jobId) { if (hit.sessionId) props.onOpenSession?.(hit.sessionId); return; }
  try {
    const r = await fetch(`/api/scheduler/jobs/${encodeURIComponent(hit.jobId)}/resume`, { method: 'POST' }).then((x) => x.json());
    if (r && r.ok && r.sessionId) props.onOpenSession?.(r.sessionId);
  } catch { /* 忽略，保持列表 */ }
}
function barClass(status: number): string {
  if (status === 1) return 'success';
  if (status === 2) return 'failed';
  if (status === 3) return 'running';
  if (status === 4) return 'wait';
  return 'killed';
}

// —— 聊天式新建 AI 任务 ——
const chatOpen = ref(false);
const chatHideLeft = ref(false);
const chatMessages = ref<{ role: 'user' | 'assistant'; text: string; status?: number }[]>([]);
const chatInput = ref('');
const chatBusy = ref(false);
const chatTaskId = ref<string | null>(null);
const chatPrompt = ref('');
const chatJobId = ref('');
const chatStatus = ref<number | null>(null);
const chatLog = ref('');
const chatReport = ref('');
const chatResultData = ref<any>({});
const chatTab = ref<'process' | 'result'>('process');
const chatBodyRef = ref<HTMLDivElement | null>(null);
const chatScheduleMode = ref<'once' | 'interval' | 'daily'>('once');
const chatEvery = ref(1);
const chatUnit = ref<'minute' | 'hour' | 'day'>('hour');
const chatAt = ref('09:30');
const chatFile = ref<{ path: string; name: string } | null>(null);
const chatLeftW = ref((() => {
  try {
    const n = Number(localStorage.getItem('devflow-sched-chat-left'));
    return n >= 28 && n <= 72 ? n : 44;
  } catch { return 44; }
})());
let chatResizing = ref(false);

function onChatResizeDown(e: MouseEvent) {
  e.preventDefault();
  chatResizing.value = true;
  const move = (ev: MouseEvent) => {
    const el = chatBodyRef.value;
    if (!el) return;
    const rect = el.getBoundingClientRect();
    const pct = ((ev.clientX - rect.left) / rect.width) * 100;
    chatLeftW.value = Math.min(72, Math.max(28, pct));
  };
  const up = () => {
    chatResizing.value = false;
    document.removeEventListener('mousemove', move);
    document.removeEventListener('mouseup', up);
    try { localStorage.setItem('devflow-sched-chat-left', String(Math.round(chatLeftW.value))); } catch { /* ignore */ }
  };
  document.addEventListener('mousemove', move);
  document.addEventListener('mouseup', up);
}
function resetChatWidth() {
  chatLeftW.value = 44;
  try { localStorage.setItem('devflow-sched-chat-left', '44'); } catch { /* ignore */ }
}
let chatTimer: ReturnType<typeof setInterval> | null = null;

const chatReportHtml = computed(() => (chatReport.value ? renderRemoteMarkdown(chatReport.value) : ''));
const chatReportBody = ref<HTMLElement | null>(null);
useMarkdownEnhance(chatReportHtml, chatReportBody);
const chatStatusLabel = computed(() => (chatStatus.value == null ? '' : runStatusLabel(chatStatus.value)));
const chatProcess = computed(() => formatNgaEvents(chatLog.value));
const DEFAULT_SCHEDULE = { mode: 'interval' as const, interval: { every: 1, unit: 'day' as const }, daily: { at: '09:30', weekdays: [] as number[] } };

function chatScheduleBody() {
  // 周期任务只由扫描 workflows_timer 生成；界面新建只允许一次性任务。
  return { enabled: false, once: true, schedule: DEFAULT_SCHEDULE };
}

function resetChat() {
  stopChatTimer();
  chatHideLeft.value = false;
  chatMessages.value = [];
  chatInput.value = '';
  chatBusy.value = false;
  chatTaskId.value = null;
  chatPrompt.value = '';
  chatJobId.value = '';
  chatStatus.value = null;
  chatLog.value = '';
  chatReport.value = '';
  chatResultData.value = {};
  chatTab.value = 'process';
  chatScheduleMode.value = 'once';
  chatEvery.value = 1;
  chatUnit.value = 'hour';
  chatAt.value = '09:30';
  chatFile.value = null;
}
function openChatCreate() {
  resetChat();
  chatOpen.value = true;
}
async function reloadTasks() {
  state.error = '';
  try {
    let dir = '';
    const picked = await sched.pickFolder().catch(() => null);
    if (picked && picked.error) {
      if (picked.error !== 'unsupported') { state.error = pickErrorText(picked); return; }
      // 不支持选择目录（如非 Windows）：回退为默认 workflows_timer 目录重扫。
    } else if (picked && picked.cancelled) {
      return;
    } else if (picked && picked.path) {
      dir = String(picked.path);
    }
    const q = dir ? `?dir=${encodeURIComponent(dir)}` : '';
    await fetch(`/api/scheduler/tasks/reload${q}`, { method: 'POST' });
    await sched.refresh();
  } catch (e: any) { state.error = String(e?.message || e); }
}
async function pickChatFile() {
  state.error = '';
  try {
    const r = await sched.pickFile();
    if (r.error) { state.error = r.error === 'unsupported' ? t('sched.pick_unsupported') : t('sched.pick_failed', { msg: r.message || r.error }); return; }
    if (r.cancelled || !r.path) return;
    const name = r.path.replace(/\\/g, '/').split('/').pop() || r.path;
    chatFile.value = { path: r.path, name };
    const ext = (name.match(/\.[^.]+$/) || [''])[0].toLowerCase();
    const content = ext === '.md' && r.content ? String(r.content).trim() : '';
    chatInput.value = content || t('sched.chat.file_prompt', { path: r.path });
  } catch (e: any) { state.error = String(e?.message || e); }
}
function clearChatFile() {
  chatFile.value = null;
}
function closeChat() {
  chatOpen.value = false;
  stopChatTimer();
}
function onChatKey(e: KeyboardEvent) {
  if (e.key === 'Escape' && chatOpen.value) closeChat();
}
function autoTaskName(text: string) {
  const s = text.replace(/\s+/g, ' ').trim();
  if (!s) return t('sched.chat.default_name', { time: formatTime(Date.now()) });
  return s.length > 24 ? `${s.slice(0, 24)}…` : s;
}
function setLastAssistant(text: string, status?: number) {
  const last = chatMessages.value[chatMessages.value.length - 1];
  if (last && last.role === 'assistant') { last.text = text; last.status = status; }
}
async function sendChat() {
  const text = chatInput.value.trim();
  if (!text || chatBusy.value) return;
  chatInput.value = '';
  chatMessages.value.push({ role: 'user', text });
  chatBusy.value = true;
  chatStatus.value = null;
  chatLog.value = '';
  chatReport.value = '';
  chatResultData.value = {};
  chatTab.value = 'process';
  try {
    let taskId = chatTaskId.value;
    if (!taskId) {
      const base = {
        name: autoTaskName(text),
        projectId: props.projectId || null,
        type: 'ai',
        ai: { source: 'prompt', prompt: text },
        ...(chatFile.value ? { filePath: chatFile.value.path } : {}),
        ...chatScheduleBody(),
      };
      let created;
      try {
        created = await sched.createTask({ ...base, cwd: props.projectId ? null : (props.projectRoot || null) });
      } catch (e: any) {
        if (!String(e?.message || e).includes('dir-taken')) throw e;
        created = await sched.createTask({ ...base, cwd: null });
      }
      taskId = created.id;
      chatTaskId.value = taskId;
      chatPrompt.value = text;
      chatMessages.value.push({ role: 'assistant', text: t('sched.chat.created'), status: 0 });
    } else {
      const task = state.tasks.find((x) => x.id === taskId);
      const base = task?.ai?.prompt || chatPrompt.value;
      const nextPrompt = `${base}\n\n---\n\n${text}`;
      await sched.updateTask(taskId, { ai: { ...(task?.ai || { source: 'prompt' }), prompt: nextPrompt }, ...(chatFile.value ? { filePath: chatFile.value.path } : {}), ...chatScheduleBody() });
      chatPrompt.value = nextPrompt;
      chatMessages.value.push({ role: 'assistant', text: t('sched.chat.appended'), status: 0 });
    }
    if (!taskId) throw new Error('task-create-failed');
    const r = await sched.runNow(taskId);
    chatJobId.value = r?.job?.jobId || '';
    startChatTimer();
  } catch (e: any) {
    chatBusy.value = false;
    chatMessages.value.push({ role: 'assistant', text: t('sched.chat.failed', { msg: String(e?.message || e) }), status: 2 });
  }
}
function startChatTimer() {
  stopChatTimer();
  void pollChat();
  chatTimer = setInterval(() => { void pollChat(); }, 1200);
}
function stopChatTimer() {
  if (chatTimer) { clearInterval(chatTimer); chatTimer = null; }
}
async function pollChat() {
  if (!chatTaskId.value || !chatJobId.value) return;
  try {
    const jobs = await sched.loadJobs(chatTaskId.value, 10);
    const job = jobs.find((j) => j.jobId === chatJobId.value) || jobs[0];
    if (!job) return;
    chatStatus.value = job.status;
    chatLog.value = await sched.loadJobLog(job.jobId);
    if (job.status !== 1 && job.status !== 2) return;
    let result: any = {};
    try { result = job.result ? JSON.parse(job.result) : {}; } catch { result = {}; }
    chatReport.value = String(result.reportMarkdown || '');
    chatResultData.value = result;
    chatBusy.value = false;
    stopChatTimer();
    if (job.status === 1) {
      setLastAssistant(t('sched.chat.done'), 1);
      chatTab.value = 'result';
    } else {
      setLastAssistant(t('sched.chat.failed', { msg: result.error || runStatusLabel(job.status) }), 2);
    }
  } catch { /* keep polling */ }
}

onMounted(async () => {
  window.addEventListener('keydown', onChatKey);
  const intent = pendingSchedulerPrompt.value;
  if (intent) {
    clearSchedulerPrompt();
    openChatCreate();
    chatInput.value = intent.prompt;
    chatHideLeft.value = intent.hideInput;
    if (intent.run) void sendChat();
  }
  void sched.loadMasterSwitch();
  await sched.refresh();
  const editIntent = pendingSchedulerEdit.value;
  if (editIntent) {
    clearSchedulerEdit();
    const task = state.tasks.find((x) => x.id === editIntent.taskId);
    if (task) {
      await openEdit(task);
      if (editIntent.promptId) editPromptId.value = editIntent.promptId;
      if (editIntent.promptHash) editPromptHash.value = editIntent.promptHash;
      if (editIntent.prompt) {
        editPromptId.value = '';
        editPromptHash.value = '';
        form.value.ai.prompt = editIntent.prompt;
      } else if (editIntent.promptId) {
        editPromptId.value = editIntent.promptId;
        editPromptHash.value = '';
        applyPromptRef();
      } else if (editIntent.promptHash) {
        editPromptId.value = '';
        editPromptHash.value = editIntent.promptHash;
        applyPromptRef();
      }
    }
  }
  sched.loadAiCommands();
});
onBeforeUnmount(() => {
  window.removeEventListener('keydown', onChatKey);
  stopChatTimer();
  sched.dispose();
});
</script>

<template>
  <div class="sched">
    <header class="bar">
      <span v-if="state.error" class="err">{{ state.error }}</span>
      <div class="spacer" />
      <button @click="sched.refresh()">{{ $t('sched.refresh') }}</button>
      <button @click="reloadTasks">{{ $t('sched.reload') }}</button>
      <button class="add-task-dir" @click="addTaskDirFromHeader">{{ $t('sched.dir_task.add_list_dir') }}</button>
      <button class="primary create-ai" @click="startDirTask">{{ $t('sched.create_ai') }}</button>
      <button @click="cleanupOpen = true">{{ $t('sched.cleanup.open') }}</button>
    </header>

    <div class="main-tabs">
      <button :class="{ on: mainTab === 'jobs' }" @click="mainTab = 'jobs'">{{ $t('sched.tab.jobs') }}</button>
      <button :class="{ on: mainTab === 'tasks' }" @click="mainTab = 'tasks'">{{ $t('sched.tab.tasks') }}</button>
      <button :class="{ on: mainTab === 'stats' }" @click="mainTab = 'stats'">{{ $t('sched.tab.stats') }}</button>
    </div>

    <div v-if="mainTab === 'tasks'" class="body">
      <div class="master-switch">
        <el-switch
          :model-value="state.masterEnabled"
          :loading="masterSaving"
          :data-testid="'scheduler-master-switch'"
          @change="onMasterSwitchChange"
        />
        <span class="master-label">{{ $t('sched.master.label') }}</span>
        <span class="master-hint" :class="{ off: !state.masterEnabled }">
          {{ state.masterEnabled ? $t('sched.master.on') : $t('sched.master.off') }}
        </span>
      </div>
      <div v-if="dirTaskOpen" class="overlay">
        <div class="modal dir-task-modal">
        <div class="dir-task-head">
          <span class="dir-task-title">{{ dirTaskCandidates.length ? $t('sched.dir_task.choose_title') : $t('sched.dir_task.title') }}</span>
          <div class="spacer" />
          <button @click="repickDirTask">{{ $t('sched.dir_task.change_dir') }}</button>
          <button @click="closeDirTask">{{ $t('sched.dir_task.cancel') }}</button>
        </div>
        <div class="dir-task-dir" :title="dirTaskDir">📁 {{ dirTaskDir }}</div>
        <div v-if="dirTaskChecking" class="dim">{{ $t('sched.dir_task.loading') }}</div>
        <template v-else-if="dirTaskCandidates.length">
          <label class="dir-task-all">
            <input type="checkbox" :checked="dirTaskAllChecked" :disabled="!dirTaskSelectable.length" @change="toggleAllDirTaskCandidates" />
            {{ $t('sched.dir_task.select_all') }}
          </label>
          <div class="dir-task-candidates">
            <label v-for="c in dirTaskCandidates" :key="c.folderName" class="dir-task-candidate" :class="{ disabled: !!c.expired }">
              <input type="checkbox" :checked="dirTaskChecked.includes(c.folderName)" :disabled="!!c.expired" @change="toggleDirTaskCandidate(c)" />
              <span class="dir-candidate-name" :title="c.folder">{{ c.label }}</span>
              <span v-if="c.kind === 'timer'" class="dir-candidate-meta">{{ $t('sched.dir_task.timer_at', { time: formatTime(c.timerAt) }) }}</span>
              <span v-else class="dir-candidate-meta">{{ scheduleSummary(c.schedule) }}</span>
              <span v-if="c.expired" class="dir-candidate-tag expired">{{ $t('sched.dir_task.expired_tag') }}</span>
              <span v-else-if="c.existing" class="dir-candidate-tag added">{{ $t('sched.dir_task.added_tag') }}</span>
            </label>
          </div>
          <div class="dir-task-acts">
            <button @click="closeDirTask">{{ $t('sched.dir_task.cancel') }}</button>
            <button class="primary dir-task-confirm" :disabled="!dirTaskChecked.length || dirTaskSaving" @click="confirmDirTaskSelection">
              {{ $t('sched.dir_task.confirm_add', { n: dirTaskChecked.length }) }}
            </button>
          </div>
        </template>
        <template v-else-if="dirTaskListOnly">
          <div class="dir-task-auto-msg warn">{{ $t('sched.dir_task.auto_none') }}</div>
          <div class="dir-task-acts">
            <button @click="closeDirTask">{{ $t('sched.dir_task.auto_close') }}</button>
          </div>
        </template>
        <template v-else>
          <label class="dir-task-field">{{ $t('sched.dir_task.name') }}
            <input v-model="dirTaskName" :placeholder="$t('sched.dir_task.name_ph')" />
          </label>
          <label class="dir-task-field">{{ $t('sched.dir_task.agent') }}
            <input v-model="dirTaskAgent" class="dir-task-agent" :placeholder="$t('sched.dir_task.agent_ph')" />
          </label>
          <div class="dir-task-field">
            <span>{{ $t('sched.dir_task.skills') }}</span>
            <div v-if="dirTaskSkillLoading" class="dim">{{ $t('sched.dir_task.skills_loading') }}</div>
            <div v-else-if="!dirTaskSkills.length" class="dim">{{ $t('sched.dir_task.skills_empty') }}</div>
            <div v-else class="dir-task-skills">
              <label v-for="s in dirTaskSkills" :key="s.id" class="dir-skill-item">
                <input type="checkbox" :checked="dirTaskSelected.includes(s.id)" @change="toggleDirTaskSkill(s.id)" />
                <span>{{ s.name }}</span>
                <span class="dim">{{ s.path }}</span>
              </label>
            </div>
          </div>
          <div class="dir-task-field">
            <span>{{ $t('sched.dir_task.workflows') }}</span>
            <div v-if="dirTaskWorkflowLoading" class="dim">{{ $t('sched.dir_task.workflows_loading') }}</div>
            <div v-else-if="!dirTaskWorkflows.length" class="dim">{{ $t('sched.dir_task.workflows_empty') }}</div>
            <div v-else class="dir-task-skills dir-task-workflows">
              <label v-for="w in dirTaskWorkflows" :key="w.dir" class="dir-skill-item dir-workflow-item">
                <input type="radio" name="dir-task-workflow" :checked="dirTaskWorkflow?.dir === w.dir" @change="toggleDirTaskWorkflow(w)" />
                <span>{{ w.name }}</span>
                <span class="dim">{{ $t('sched.dir_task.workflow_steps', { n: w.steps.length }) }} · {{ w.steps.map((s) => s.file).join(' → ') }}</span>
              </label>
              <button v-if="dirTaskWorkflow" type="button" class="dir-workflow-clear" @click="dirTaskWorkflow = null">{{ $t('sched.dir_task.workflow_clear') }}</button>
            </div>
            <div class="dim">{{ $t('sched.dir_task.skill_or_workflow_hint') }}</div>
          </div>
          <div class="dir-task-schedule">
            <label>{{ $t('sched.field.mode') }}
              <select v-model="dirTaskSchedule.mode">
                <option value="interval">{{ $t('sched.mode.interval') }}</option>
                <option value="daily">{{ $t('sched.mode.daily') }}</option>
              </select>
            </label>
            <template v-if="dirTaskSchedule.mode === 'interval'">
              <label class="inline">{{ $t('sched.field.every') }}
                <input type="number" min="1" v-model.number="dirTaskSchedule.interval.every" class="num" />
                <select v-model="dirTaskSchedule.interval.unit" class="unit">
                  <option value="second">{{ $t('sched.unit.second') }}</option>
                  <option value="minute">{{ $t('sched.unit.minute') }}</option>
                  <option value="hour">{{ $t('sched.unit.hour') }}</option>
                  <option value="day">{{ $t('sched.unit.day') }}</option>
                </select>
              </label>
            </template>
            <label v-else class="inline">{{ $t('sched.field.at') }}
              <input type="time" v-model="dirTaskSchedule.daily.at" class="time" />
            </label>
            <label class="inline">{{ $t('sched.field.retention') }}
              <input type="number" min="1" v-model.number="dirTaskRetention.every" class="num" @change="dirTaskRetentionTouched = true" />
              <select v-model="dirTaskRetention.unit" class="unit" @change="dirTaskRetentionTouched = true">
                <option value="second">{{ $t('sched.unit.second') }}</option>
                <option value="minute">{{ $t('sched.unit.minute') }}</option>
                <option value="hour">{{ $t('sched.unit.hour') }}</option>
                <option value="day">{{ $t('sched.unit.day') }}</option>
              </select>
            </label>
          </div>
          <div class="dim">{{ $t('sched.field.retention_hint') }}</div>
          <div class="dir-task-acts">
            <button @click="closeDirTask">{{ $t('sched.dir_task.cancel') }}</button>
            <button class="primary" :disabled="dirTaskSaving || (!dirTaskSelected.length && !dirTaskWorkflow)" @click="saveDirTask">{{ $t('sched.dir_task.save') }}</button>
          </div>
        </template>
        </div>
      </div>
      <div class="summary">
        <div class="sum-card sum-success"><span class="num">{{ sched.state.summary.success }}</span><span>{{ $t('sched.summary.success') }}</span></div>
        <div class="sum-card sum-failed"><span class="num">{{ sched.state.summary.failed }}</span><span>{{ $t('sched.summary.failed') }}</span></div>
        <div class="sum-card sum-running"><span class="num">{{ sched.state.summary.running }}</span><span>{{ $t('sched.summary.running') }}</span></div>
        <div class="sum-card sum-queued"><span class="num">{{ sched.state.summary.queued }}</span><span>{{ $t('jobs.summary.queued') }}</span></div>
        <div class="sum-card sum-pending"><span class="num">{{ sched.state.summary.pending }}</span><span>{{ $t('jobs.summary.pending') }}</span></div>
        <div class="sum-card sum-total"><span class="num">{{ sched.state.summary.total }}</span><span>{{ $t('sched.summary.total') }}</span></div>
      </div>
      <div class="list">
        <div v-if="filteredTasks.length" class="listhead">
          <span class="lh-main">{{ $t('sched.col.name') }}</span>
          <span class="lh-status">{{ $t('sched.col.status') }}</span>
          <span class="lh-hist">{{ $t('sched.recent_n', { n: RECENT_N }) }}</span>
          <span class="lh-acts">{{ $t('sched.col.actions') }}</span>
        </div>
        <div v-if="!state.tasks.length && state.taskFilter === 'all'" class="blank">
          <div class="blank-icon">📅</div>
          <div class="blank-title">{{ $t('sched.empty.title') }}</div>
          <div class="blank-hint">{{ $t('sched.empty.hint') }}</div>
          <button @click.stop="startDirTask">{{ $t('sched.empty.create') }}</button>
        </div>
        <div v-else-if="!state.tasks.length" class="empty">{{ $t('sched.filter.empty') }}</div>
        <template v-for="grp in taskGroups" :key="grp.key">
          <div v-if="grp.tasks.length" class="task-group-head">{{ grp.title }}</div>
          <div v-for="t in grp.tasks" :key="t.id" class="row" @click="openTaskInfo(t)">
          <div class="rowmain">
            <div class="name">
              <span class="badge" :class="t.type"><span class="bi">{{ taskIcon(t) }}</span>{{ typeLabel(t.type) }}</span>
              <span v-if="t.once" class="badge once">{{ $t('sched.once_badge') }}</span>
              <span class="nname" :title="t.name">{{ t.name }}</span>
              <span class="dim">{{ t.once && t.timerAt ? $t('sched.dir_task.timer_at', { time: formatTime(t.timerAt) }) : scheduleSummary(t.schedule) }}</span>
            </div>
            <div class="meta">
              <span class="nextline">⏱ {{ $t('sched.next', { time: formatTime(t.nextRunAt) }) }}</span>
              <span v-if="t.filePath" class="dim path" :title="t.filePath">📄 {{ t.filePath }}</span>
            </div>
          </div>
          <div class="statuscol">
            <RunningSpinner v-if="isRunning(t)" />
            <span class="st-dot" :class="t.enabled ? 'on' : 'paused'" />
            <span class="st" :class="t.enabled ? 'on' : 'paused'">{{ t.enabled ? $t('sched.status.running') : $t('sched.status.paused') }}</span>
          </div>
          <div class="histcol" :title="$t('sched.recent_runs')">
            <span v-for="j in lastJobs(t)" :key="j.jobId" class="vbar" :class="barClass(j.status)" :title="`${runStatusLabel(j.status)} · ${formatTime(j.createTime)}`" />
          </div>
          <div class="acts">
            <button v-if="latestSessionOf(t)" @click.stop="openTaskSession(t)" :title="latestSessionOf(t)?.sessionId">{{ $t('sched.open_session') }}</button>
            <button v-if="t.enabled" @click.stop="toggle(t)">{{ $t('sched.pause') }}</button>
            <button v-else @click.stop="toggle(t)">{{ $t('sched.start') }}</button>
            <button v-if="!isRunning(t)" @click.stop="runNow(t)">{{ $t('sched.run') }}</button>
            <button v-else @click.stop="stop(t)">{{ $t('sched.stop') }}</button>
            <button @click.stop="openDetail(t)">{{ $t('sched.open_report') }}</button>
            <button @click.stop="openDetail(t)">{{ $t('sched.history') }}</button>
            <button @click.stop="openEdit(t)">{{ $t('sched.edit') }}</button>
            <button @click.stop="remove(t)">{{ $t('sched.delete') }}</button>
          </div>
          </div>
        </template>
        <Pager
          v-if="state.taskTotal > 0"
          :total="state.taskTotal" :page="state.taskPage" :page-size="state.taskPageSize"
          @update:page="sched.goTaskPage($event)" @update:page-size="sched.setTaskPageSize($event)"
        />
      </div>
    </div>
      <JobsView v-else-if="mainTab === 'jobs'" :terminal="props.terminal" :on-open-session="props.onOpenSession" :initial-task-id="navTaskId" :initial-job-id="navJobId" :select-only="navSelectOnly" />
      <JobsStatsView v-else />

      <div v-if="infoTask" class="overlay task-info-overlay" data-section="task-info-modal" @click.self="closeTaskInfo">
        <div class="modal task-info-modal">
          <div class="task-info-head">
            <h3>{{ $t('sched.detail.task_info') }}</h3>
            <span class="task-info-name" :title="infoTask.name">{{ infoTask.name }}</span>
            <div class="spacer" />
            <button class="task-info-close" @click="closeTaskInfo">×</button>
          </div>
          <div class="task-info-grid">
            <div class="task-info-item"><span class="task-info-label">{{ $t('sched.field.type') }}</span><span class="task-info-val">{{ infoType }}</span></div>
            <div class="task-info-item"><span class="task-info-label">{{ $t('sched.col.status') }}</span><span class="task-info-val">{{ infoStatus }}</span></div>
            <div class="task-info-item"><span class="task-info-label">{{ $t('sched.detail.schedule') }}</span><span class="task-info-val">{{ infoSchedule }}</span></div>
            <div class="task-info-item"><span class="task-info-label">{{ $t('sched.detail.next_run') }}</span><span class="task-info-val">{{ formatTime(infoTask.nextRunAt) }}</span></div>
            <div class="task-info-item"><span class="task-info-label">{{ $t('sched.field.language') }}</span><span class="task-info-val">{{ infoLanguage }}</span></div>
            <div v-if="infoTask.uniqueKey" class="task-info-item"><span class="task-info-label">{{ $t('sched.field.unique_key') }}</span><span class="task-info-val" :title="infoTask.uniqueKey">{{ infoTask.uniqueKey }}</span></div>
            <div v-if="infoTask.traceId" class="task-info-item"><span class="task-info-label">traceId</span><span class="task-info-val" :title="infoTask.traceId">{{ infoTask.traceId }}</span></div>
          </div>
          <div v-if="infoFolder" class="task-info-folder">
            <span class="task-info-label">{{ $t('sched.field.task_folder') }}</span>
            <button :title="infoFolder" @click="openFolderFromInfo">📁 {{ infoFolder }}</button>
          </div>
          <div v-if="infoPrompt" class="task-info-prompt">
            <div class="task-info-label">{{ infoPromptTitle }}</div>
            <pre>{{ infoPrompt }}</pre>
          </div>
          <div v-if="infoJob" class="task-info-job">
            <div class="task-info-label">{{ $t('jobs.detail.title') }}</div>
            <div class="task-info-grid">
              <div class="task-info-item"><span class="task-info-label">{{ $t('jobs.col.job') }}</span><span class="task-info-val">{{ infoJob.jobId }}</span></div>
              <div class="task-info-item"><span class="task-info-label">{{ $t('sched.col.status') }}</span><span class="task-info-val">{{ runStatusLabel(infoJob.status) }}</span></div>
              <div class="task-info-item"><span class="task-info-label">{{ $t('jobs.col.time') }}</span><span class="task-info-val">{{ formatTime(infoJob.createTime) }}</span></div>
              <div class="task-info-item"><span class="task-info-label">{{ $t('jobs.col.runtime') }}</span><span class="task-info-val">{{ infoJob.runtime == null ? '—' : `${infoJob.runtime} ms` }}</span></div>
            </div>
          </div>
          <div class="modalacts task-info-acts">
            <button v-if="infoTask.id" class="primary" @click="openReportFromInfo">{{ $t('sched.open_report') }}</button>
            <button @click="closeTaskInfo">{{ $t('common.close') }}</button>
          </div>
        </div>
      </div>

    <div v-if="detailTask" class="sched-modal-mask" @click.self="detailTask = null">
      <section class="sched-modal" role="dialog" aria-modal="true">
        <header class="sched-modal-head">
          <h3>{{ $t('sched.detail.title') }}</h3>
          <button class="sched-modal-close" @click="detailTask = null">×</button>
        </header>
        <SchedulerReportView
          :task="detailTask"
          :load-jobs="sched.loadJobs"
          :load-job-log="sched.loadJobLog"
          :load-prompts="sched.loadTaskPrompts"
          :on-edit-prompt="editPromptFromDetail"
          :on-back="() => (detailTask = null)"
          :on-open-session="props.onOpenSession"
          :in-modal="true"
        />
      </section>
    </div>

    <div v-if="showEditor" class="overlay">
      <div class="modal">
        <h3>{{ editingId ? $t('sched.edit_task') : $t('sched.new_task') }}</h3>
        <label>{{ $t('sched.field.name') }} <input v-model="form.name" /></label>
        <button v-if="form.type === 'shell' || (form.type === 'ai' && form.ai.source === 'file')" class="pickfile" @click="pickCommandFile">{{ $t('sched.pick_file') }}</button>
        <label v-if="pickedPath && (form.type === 'shell' || (form.type === 'ai' && form.ai.source === 'file'))" class="inline">{{ $t('sched.field.file') }}
          <input class="fileinp" :value="pickedPath" readonly :title="pickedPath" />
        </label>
        <label v-if="!editingId || form.type !== 'ai'">{{ $t('sched.field.cwd') }} <input v-model="form.cwd" :placeholder="$t('sched.field.cwd_placeholder')" /></label>
        <div v-if="editingId && editFolderPath" class="task-folder-row">
          <span class="dim">{{ $t('sched.field.task_folder') }}</span>
          <button type="button" class="task-folder-link" :title="editFolderPath" @click="openTaskFolder(editFolderPath)">📁 {{ editFolderPath }}</button>
        </div>
        <label v-if="editingId && form.type !== 'ai'">{{ $t('sched.field.type') }}
          <select v-model="form.type">
            <option value="shell">{{ $t('sched.type.shell') }}</option>
            <option value="ai">{{ $t('sched.type.ai') }}</option>
            <option value="docs">{{ $t('sched.type.docs') }}</option>
          </select>
        </label>
        <label>{{ $t('sched.field.language') }}
          <select v-model="form.language">
            <option value="">{{ $t('sched.language.default') }}</option>
            <option value="zh-CN">{{ $t('sched.language.zh') }}</option>
            <option value="en">{{ $t('sched.language.en') }}</option>
          </select>
        </label>
        <label class="inline"><input type="checkbox" v-model="form.once" /> {{ $t('sched.field.once') }}</label>
        <template v-if="form.type === 'shell'">
          <label>{{ $t('sched.field.command') }} <CodeEditor v-model="form.command" class="sched-edit" language="cmd.sh" /></label>
          <div class="dim shell-hint">{{ $t('sched.shell.ai_hint') }}</div>
        </template>
        <template v-else-if="form.type === 'docs'">
          <div class="dim shell-hint">{{ $t('sched.docs.hint') }}</div>
        </template>
        <template v-else-if="form.type === 'ai'">
          <label v-if="editingId">{{ $t('sched.field.source') }}
            <select v-model="form.ai.source">
              <option value="command">{{ $t('sched.source.command') }}</option>
              <option value="prompt">{{ $t('sched.source.prompt') }}</option>
              <option value="file">{{ $t('sched.source.file') }}</option>
            </select>
          </label>
          <label v-if="form.ai.source === 'command'">{{ $t('sched.field.ai_command') }}
            <input v-model="form.ai.commandName" list="sched-ai-commands" :placeholder="$t('sched.field.ai_command_ph')" />
            <datalist id="sched-ai-commands">
              <option v-for="c in state.aiCommands" :key="c.name" :value="c.name" />
            </datalist>
          </label>
          <template v-else-if="form.ai.source === 'prompt'">
            <label>Prompt <CodeEditor v-model="form.ai.prompt" class="sched-edit" /></label>
            <div v-if="editingId && (editPrompts.length || editPromptHash)" class="prompt-refs">
              <label>{{ $t('sched.prompt.id') }} <input v-model="editPromptId" inputmode="numeric" @change="applyPromptById" @keyup.enter="applyPromptById" /></label>
              <label>{{ $t('sched.prompt.hash') }} <input v-model="editPromptHash" @change="applyPromptByHash" @keyup.enter="applyPromptByHash" /></label>
              <div class="dim">{{ $t('sched.prompt.ref_hint') }}</div>
            </div>
          </template>
          <div v-else class="dim">{{ $t('sched.source.file_hint') }}</div>
        </template>
        <label v-if="editingId">{{ $t('sched.field.mode') }}
          <select v-model="form.schedule.mode">
            <option value="interval">{{ $t('sched.mode.interval') }}</option>
            <option value="daily">{{ $t('sched.mode.daily') }}</option>
          </select>
        </label>
        <template v-if="form.schedule.mode === 'interval'">
          <label class="inline">{{ $t('sched.field.every') }}
            <input type="number" min="1" v-model.number="form.schedule.interval.every" class="num" />
            <select v-model="form.schedule.interval.unit" class="unit">
              <option value="second">{{ $t('sched.unit.second') }}</option>
              <option value="minute">{{ $t('sched.unit.minute') }}</option>
              <option value="hour">{{ $t('sched.unit.hour') }}</option>
              <option value="day">{{ $t('sched.unit.day') }}</option>
            </select>
          </label>
        </template>
        <template v-else>
          <label class="inline">{{ $t('sched.field.at') }}
            <input type="time" v-model="form.schedule.daily.at" class="time" />
          </label>
          <div class="wd">
            {{ $t('sched.field.weekdays') }}
            <label v-for="w in WEEKDAYS" :key="w.v" class="wditem">
              <input type="checkbox" :checked="form.schedule.daily.weekdays.includes(w.v)" @change="toggleWeekday(w.v)" />{{ w.t }}
            </label>
          </div>
        </template>

        <div v-if="editingId && form.type !== 'ai'" class="sched-advanced">
          <label class="inline"><input type="checkbox" v-model="form.approvalRequired" /> {{ $t('sched.field.approval_required') }}</label>
          <label class="inline"><input type="checkbox" v-model="form.onlyLocal" /> {{ $t('sched.field.only_local') }}</label>
          <label class="inline">{{ $t('sched.field.unique_key') }} <input v-model="form.uniqueKey" /></label>
          <label class="inline">{{ $t('sched.field.weight') }} <input type="number" v-model.number="form.weight" class="num" /></label>
          <label class="inline">{{ $t('sched.field.topic') }} <input :value="SCHED_QUEUE_TOPIC" disabled /></label>
          <label class="inline">{{ $t('sched.field.partition') }} <input type="number" min="0" v-model.number="form.partitionId" class="num" :placeholder="$t('sched.field.partition')" /></label>
          <div class="dim">{{ $t('sched.field.partition_hint') }}</div>
          <label class="inline">{{ $t('sched.field.max_run_ms') }} <input type="number" min="0" max="3600000" v-model.number="form.maxRunMilliSecond" class="num" /></label>
          <div class="dim">{{ $t('sched.field.max_run_hint') }}</div>
          <label class="inline">{{ $t('sched.field.cleanup_keep') }}
            <el-input-number v-model="form.cleanupKeep" :min="0" :max="999" :step="1" size="small" controls-position="right" />
          </label>
          <div class="dim">{{ $t('sched.field.cleanup_keep_hint') }}</div>
        </div>

        <div class="modalacts">
          <button @click="showEditor = false">{{ $t('sched.cancel') }}</button>
          <button class="primary" @click="save">{{ $t('sched.save') }}</button>
        </div>
      </div>
    </div>

    <div v-if="showImport" class="overlay" @click.self="showImport = false">
      <div class="modal">
        <h3>{{ $t('sched.import.title') }}</h3>
        <label>{{ $t('sched.import.dir') }}
          <input v-model="importDir" :placeholder="$t('sched.import.dir_placeholder')" />
        </label>
        <button class="pickfile" @click="browseImportDir">{{ $t('sched.import.browse') }}</button>
        <div v-if="importMsg" class="dim">{{ importMsg }}</div>
        <div class="modalacts">
          <button @click="showImport = false">{{ $t('sched.cancel') }}</button>
          <button class="primary" @click="doImport">{{ $t('sched.import.run') }}</button>
        </div>
      </div>
    </div>

    <div v-if="chatOpen" class="chat-overlay">
      <div class="chat-page">
        <header class="chat-head">
          <button class="chat-back" @click="closeChat">← {{ $t('sched.chat.back') }}</button>
          <span class="chat-title">{{ $t('sched.chat.title') }}</span>
          <span v-if="chatTaskId" class="dim">{{ $t('sched.chat.saved_hint') }}</span>
          <div class="spacer" />
          <span v-if="chatStatusLabel" class="chat-status" :class="'s' + chatStatus">{{ chatStatusLabel }}</span>
          <button @click="closeChat">{{ $t('sched.chat.close') }}</button>
        </header>
        <div ref="chatBodyRef" class="chat-body" :class="{ resizing: chatResizing, 'hide-left': chatHideLeft }">
          <section class="chat-left" :style="{ width: chatLeftW + '%' }">
            <div class="chat-messages">
              <div v-for="(m, i) in chatMessages" :key="i" class="chat-msg" :class="m.role">
                <div class="bubble">{{ m.text }}</div>
              </div>
              <div v-if="!chatMessages.length" class="chat-empty">{{ $t('sched.chat.empty_chat') }}</div>
            </div>
            <div class="chat-filebar">
              <button class="chat-pick" @click="pickChatFile">{{ $t('sched.pick_file') }}</button>
              <span v-if="chatFile" class="chat-filechip" :title="chatFile.path">
                {{ chatFile.name }}
                <button @click="clearChatFile">×</button>
              </span>
            </div>
            <div class="chat-input">
              <textarea v-model="chatInput" :placeholder="$t('sched.chat.input_ph')" @keydown.enter.exact.prevent="sendChat" />
              <button class="primary" :disabled="chatBusy || !chatInput.trim()" @click="sendChat">
                {{ chatBusy ? $t('sched.chat.running') : $t('sched.chat.send') }}
              </button>
            </div>
          </section>
          <div class="chat-divider" @mousedown.prevent="onChatResizeDown" @dblclick="resetChatWidth" />
          <section class="chat-right">
            <div class="chat-tabs">
              <button :class="{ on: chatTab === 'process' }" @click="chatTab = 'process'">{{ $t('sched.chat.process') }}</button>
              <button :class="{ on: chatTab === 'result' }" @click="chatTab = 'result'">{{ $t('sched.chat.result') }}</button>
            </div>
            <NgaProcessTerminal v-if="chatTab === 'process' && chatProcess" :text="chatProcess" />
            <div v-else-if="chatTab === 'process'" class="chat-empty">{{ $t('sched.chat.empty_process') }}</div>
            <template v-else>
              <div v-if="chatStatus != null" class="chat-result-state" :class="chatStatus === 1 ? 'ok' : chatStatus === 2 ? 'bad' : 'run'">
                {{ chatStatus === 1 ? $t('sched.chat.success') : chatStatus === 2 ? $t('sched.chat.failure') : chatStatusLabel }}
              </div>
              <div v-if="chatResultData.reportId" class="chat-result-meta">{{ $t('sched.report.id') }}: {{ chatResultData.reportId }}</div>
              <div v-if="chatResultData.reportArchivePath" class="chat-result-meta" :title="chatResultData.reportArchivePath">{{ $t('sched.report.archive') }}: {{ chatResultData.reportArchivePath }}</div>
              <div v-if="chatResultData.reportUrl" class="chat-report-link">
                <a :href="chatResultData.reportUrl" target="_blank" rel="noopener">{{ chatResultData.reportUrl }}</a>
              </div>
              <div v-if="chatReport" ref="chatReportBody" class="chat-report md-body" v-html="chatReportHtml" />
              <div v-else class="chat-empty">{{ $t('sched.chat.empty_result') }}</div>
            </template>
          </section>
        </div>
      </div>
    </div>
    <CleanupDialog :open="cleanupOpen" @close="cleanupOpen = false" @changed="sched.refresh()" />
  </div>
</template>

<style scoped>
.sched { display: flex; flex-direction: column; height: 100%; flex: 1; width: 100%; min-width: 0; background: var(--bg0, var(--bg1)); }
.bar { flex: none; display: flex; align-items: center; gap: 8px; height: 40px; padding: 0 12px; border-bottom: 1px solid var(--bd); }
.master-switch { display: flex; align-items: center; gap: 10px; padding: 8px 12px; margin-bottom: 10px; border: 1px solid var(--bd); border-radius: 6px; background: var(--bg2); }
.sched-modal-mask { position: fixed; inset: 0; z-index: 60; display: flex; align-items: center; justify-content: center; padding: 16px; background: rgba(0, 0, 0, .45); }
.sched-modal { width: min(1120px, calc(100vw - 32px)); height: min(760px, calc(100vh - 48px)); max-height: calc(100vh - 48px); display: flex; flex-direction: column; background: var(--bg2, var(--bg1)); color: var(--tx1, var(--tx)); border: 1px solid var(--bd, var(--border-color, #333)); border-radius: 10px; box-shadow: 0 12px 40px rgba(0, 0, 0, .35); overflow: hidden; }
.sched-modal-head { flex: none; display: flex; align-items: center; justify-content: space-between; gap: 10px; padding: 12px 16px; border-bottom: 1px solid var(--bd); background: var(--bg2, var(--bg1)); }
.sched-modal-head h3 { margin: 0; font-size: 15px; color: var(--tx1); }
.sched-modal-close { background: transparent; border: none; color: var(--tx3); font-size: 20px; line-height: 1; cursor: pointer; padding: 2px 6px; }
.sched-modal-close:hover { color: var(--ac2); }
.sched-modal :deep(.report-view) { flex: 1; min-height: 0; }
.master-label { font-weight: 600; color: var(--tx); }
.master-hint { font-size: 12px; color: var(--tx2); }
.master-hint.off { color: var(--warn, #d97706); }
.bar .spacer { flex: 1; }
.bar .err { color: var(--warn, #e5534b); font-size: 12px; }
.bar .task-filter { background: var(--bg5, var(--bg4)); color: var(--tx); border: 1px solid var(--bd); border-radius: 4px; padding: 3px 6px; font-size: 12px; }
.hidden-file { display: none; }
.bar button, .modalacts button { background: var(--bg5, var(--bg4)); color: var(--tx); border: 1px solid var(--bd); border-radius: 4px; padding: 3px 10px; cursor: pointer; }
.bar button.primary, .modalacts button.primary { background: var(--ac3, var(--ac2)); border-color: var(--ac3, var(--ac2)); color: #fff; }
.body { flex: 1; min-height: 0; overflow: auto; scrollbar-gutter: stable; padding: 12px; }
.modal.dir-task-modal { width: 640px; }
.dir-task-head { display: flex; align-items: center; gap: 8px; }
.dir-task-head .spacer { flex: 1; }
.dir-task-title { color: var(--tx1); font-weight: 700; }
.dir-task-modal button { background: var(--bg5, var(--bg4)); color: var(--tx); border: 1px solid var(--bd); border-radius: 4px; padding: 3px 10px; cursor: pointer; }
.dir-task-modal button.primary { background: var(--ac3, var(--ac2)); border-color: var(--ac3, var(--ac2)); color: #fff; }
.dir-task-modal button:disabled { opacity: .6; cursor: default; }
.dir-task-modal label.dir-task-candidate, .dir-task-modal label.dir-task-all { display: flex; flex-direction: row; align-items: center; gap: 8px; }
.dir-task-dir { color: var(--tx3); font-size: 12px; font-family: ui-monospace, Consolas, monospace; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.dir-task-auto-msg { color: #3fb950; font-size: 12px; }
.dir-task-auto-msg.warn { color: var(--tx5); }
.dir-task-created { color: var(--tx2); font-size: 12px; word-break: break-all; }
.dir-task-parent-hint { color: var(--tx3); font-size: 12px; word-break: break-all; }
.dir-task-all { display: flex; flex-direction: row; align-items: center; gap: 6px; color: var(--tx3); font-size: 12px; cursor: pointer; }
.dir-task-candidates { display: flex; flex-direction: column; gap: 4px; max-height: 200px; overflow: auto; border: 1px solid var(--bd2); border-radius: 4px; padding: 6px; }
.dir-task-candidate { display: flex; flex-direction: row; align-items: center; gap: 8px; color: var(--tx2); font-size: 12px; cursor: pointer; }
.dir-task-candidate.disabled { opacity: .55; cursor: default; }
.dir-candidate-name { min-width: 0; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.dir-candidate-meta { margin-left: auto; color: var(--tx5); font-size: 11px; white-space: nowrap; }
.dir-candidate-tag { padding: 0 5px; border-radius: 3px; font-size: 11px; white-space: nowrap; background: var(--bg5, var(--bg4)); color: var(--tx3); }
.dir-candidate-tag.expired { color: #e5534b; }
.dir-candidate-tag.added { color: #3fb950; }
.dir-task-field { display: flex; flex-direction: column; gap: 4px; color: var(--tx3); font-size: 12px; }
.dir-task-field input { background: var(--bg4, var(--bg5)); color: var(--tx); border: 1px solid var(--bd); border-radius: 4px; padding: 4px 6px; font-family: inherit; }
.dir-task-skills { display: flex; flex-direction: column; gap: 4px; max-height: 180px; overflow: auto; border: 1px solid var(--bd2); border-radius: 4px; padding: 6px; }
.dir-skill-item { display: flex; flex-direction: row; align-items: center; gap: 6px; color: var(--tx2); cursor: pointer; }
.dir-skill-item .dim { margin-left: auto; font-family: ui-monospace, Consolas, monospace; }
.dir-workflow-item .dim { font-family: inherit; }
.dir-workflow-clear { align-self: flex-start; background: var(--bg5, var(--bg4)); color: var(--tx); border: 1px solid var(--bd); border-radius: 4px; padding: 2px 8px; cursor: pointer; font-size: 11px; }
.dir-task-schedule { display: flex; align-items: flex-end; gap: 12px; flex-wrap: wrap; }
.dir-task-schedule label { display: flex; flex-direction: column; gap: 3px; color: var(--tx3); font-size: 12px; }
.dir-task-schedule label.inline { flex-direction: row; align-items: center; gap: 6px; }
.dir-task-schedule input, .dir-task-schedule select { background: var(--bg4, var(--bg5)); color: var(--tx); border: 1px solid var(--bd); border-radius: 4px; padding: 4px 6px; font-family: inherit; }
.dir-task-schedule input.num { width: 64px; }
.dir-task-schedule select.unit { width: auto; padding: 4px 6px; }
.dir-task-schedule input.time { width: auto; }
.dir-task-acts { display: flex; justify-content: flex-end; gap: 8px; }
.main-tabs { flex: none; display: flex; gap: 4px; padding: 8px 12px 0; border-bottom: 1px solid var(--bd); }
.main-tabs button { background: var(--bg5, var(--bg4)); color: var(--tx2); border: 1px solid var(--bd); border-bottom: none; border-radius: 5px 5px 0 0; padding: 5px 14px; cursor: pointer; font-size: 12px; }
.main-tabs button.on { background: var(--bg1); color: var(--tx1); }
.summary { display: flex; gap: 8px; margin-bottom: 10px; }
.sum-card { flex: 1; display: flex; flex-direction: column; gap: 2px; padding: 10px 12px; border: 1px solid var(--bd); border-radius: 6px; background: var(--bg1); color: var(--tx5); font-size: 12px; }
.sum-card .num { font-size: 22px; font-weight: 700; color: var(--tx1); }
.sum-success .num { color: #3fb950; }
.sum-failed .num { color: #e5534b; }
.sum-running .num { color: var(--ac2); }
.empty { color: var(--tx5); padding: 24px; text-align: center; }
.blank {
  min-height: 240px;
  display: flex;
  flex-direction: column;
  align-items: center;
  justify-content: center;
  gap: 10px;
  padding: 32px 16px;
  border: 1px dashed var(--bd);
  border-radius: 10px;
  background:
    radial-gradient(circle at 50% 0%, rgba(88, 166, 255, .10), transparent 60%),
    var(--bg1);
}
.blank-icon {
  width: 44px;
  height: 44px;
  display: flex;
  align-items: center;
  justify-content: center;
  border-radius: 12px;
  background: var(--bg5, var(--bg4));
  font-size: 22px;
}
.blank-title { color: var(--tx1); font-weight: 600; }
.blank-hint { color: var(--tx5); font-size: 12px; max-width: 420px; text-align: center; line-height: 1.6; }
.blank button {
  margin-top: 4px;
  background: var(--ac2);
  border: 1px solid var(--ac2);
  color: #fff;
  border-radius: 4px;
  padding: 5px 14px;
  cursor: pointer;
}
.row { display: flex; align-items: center; gap: 8px; padding: 8px 10px; border: 1px solid var(--bd); border-radius: 6px; margin-bottom: 6px; background: var(--bg1); cursor: pointer; }
.rowmain { flex: 1; min-width: 0; }
.name { color: var(--tx1); display: flex; align-items: center; gap: 8px; min-width: 0; white-space: nowrap; overflow: hidden; }
.name .badge { flex: none; }
.name .nname { flex: 0 1 auto; min-width: 0; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.name .dim { flex: none; white-space: nowrap; }
.badge { font-size: 11px; padding: 1px 6px; border-radius: 3px; background: var(--bg5, var(--bg4)); color: var(--tx2); }
.badge.ai { background: var(--ac2); color: #fff; }
.badge.script { background: var(--warn, #b58900); color: #000; }
.badge.once { background: var(--ac2); color: #fff; }
.badge .bi { margin-right: 4px; }
.runsess { display: flex; align-items: center; gap: 8px; padding: 2px 0; }
.runsess button { background: var(--bg5, var(--bg4)); color: var(--tx); border: 1px solid var(--bd); border-radius: 4px; padding: 2px 8px; cursor: pointer; font-size: 12px; }
.meta { color: var(--tx4); font-size: 12px; margin-top: 2px; display: flex; gap: 12px; align-items: center; min-width: 0; white-space: nowrap; overflow: hidden; }
.meta .nextline { flex: none; }
.meta .path { min-width: 0; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.nextline { color: var(--tx3); font-size: 12px; }
.path { font-family: ui-monospace, Consolas, monospace; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; max-width: 420px; }
.dim { color: var(--tx5); font-size: 12px; }
.task-group-head { padding: 8px 10px 4px; font-size: 12px; font-weight: 700; color: var(--tx2); border-top: 1px solid var(--bd2); background: var(--bg2); }
.listhead { display: flex; align-items: center; gap: 8px; padding: 2px 10px 6px; color: var(--tx5); font-size: 11px; }
.listhead .lh-main { flex: 1; }
.listhead .lh-status { width: 72px; min-width: 72px; max-width: 72px; text-align: center; white-space: nowrap; }
.listhead .lh-hist { width: 148px; min-width: 148px; max-width: 148px; text-align: left; white-space: nowrap; }
.listhead .lh-acts { width: 460px; text-align: right; }
.statuscol { display: flex; align-items: center; justify-content: center; gap: 4px; width: 72px; min-width: 72px; max-width: 72px; flex: none; white-space: nowrap; overflow: hidden; }
.statuscol .st { font-size: 11px; color: var(--tx5); white-space: nowrap; }
.statuscol .st.on { color: #3fb950; }
.statuscol .st.paused { color: #d29922; }
.st-dot { width: 10px; height: 10px; border-radius: 50%; flex: none; }
.st-dot.on { background: #3fb950; }
.st-dot.paused { background: #d29922; }
.histcol { display: flex; gap: 4px; align-items: center; justify-content: flex-start; width: 148px; min-width: 148px; max-width: 148px; flex: none; overflow: hidden; }
.vbar { width: 9px; height: 24px; border-radius: 3px; background: var(--tx5); flex: none; }
.vbar.success { background: #3fb950; }
.vbar.failed { background: #e5534b; }
.vbar.running { background: var(--ac2); }
.vbar.killed { background: var(--tx5); }
.acts { display: flex; gap: 4px; align-items: center; flex: none; width: 460px; justify-content: flex-end; overflow: hidden; }
.acts button { background: var(--bg5, var(--bg4)); color: var(--tx); border: 1px solid var(--bd); border-radius: 4px; padding: 2px 8px; cursor: pointer; font-size: 12px; white-space: nowrap; flex: none; }
.sw { color: var(--tx4); font-size: 12px; display: flex; align-items: center; gap: 3px; }
.dot { display: inline-block; width: 8px; height: 8px; border-radius: 50%; background: var(--tx5); margin-right: 4px; }
.dot.running { background: var(--ac2); }
.dot.success { background: #3fb950; }
.dot.failed, .dot.timeout { background: #e5534b; }
.dot.killed { background: var(--tx5); }
.running { display: inline-flex; align-items: center; gap: 4px; color: var(--ac2); font-size: 12px; }

.overlay { position: fixed; inset: 0; background: rgba(0, 0, 0, .5); display: flex; align-items: center; justify-content: center; z-index: 50; }
.modal { background: var(--bg1); border: 1px solid var(--bd); border-radius: 8px; padding: 16px; width: 460px; max-height: 86vh; overflow: auto; display: flex; flex-direction: column; gap: 8px; }
.modal.wide { width: 720px; }
.modal.task-info-modal { width: 620px; max-width: 92vw; }
.task-info-head { display: flex; align-items: center; gap: 10px; min-width: 0; }
.task-info-head .spacer { flex: 1; }
.task-info-name { color: var(--tx2); font-size: 12px; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.task-info-close { background: transparent; border: none; color: var(--tx3); font-size: 20px; line-height: 1; cursor: pointer; padding: 0 4px; }
.task-info-grid { display: grid; grid-template-columns: repeat(2, minmax(0, 1fr)); gap: 6px 14px; }
.task-info-item { display: flex; align-items: baseline; gap: 6px; min-width: 0; font-size: 12px; }
.task-info-label { color: var(--tx5); flex: none; }
.task-info-val { color: var(--tx2); overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.task-info-folder { display: flex; align-items: center; gap: 8px; min-width: 0; font-size: 12px; }
.task-info-folder button { min-width: 0; background: transparent; border: none; padding: 0; color: var(--ac2); cursor: pointer; font-size: 12px; font-family: ui-monospace, Consolas, monospace; text-align: left; word-break: break-all; }
.task-info-folder button:hover { text-decoration: underline; }
.task-info-prompt, .task-info-job { display: flex; flex-direction: column; gap: 4px; padding-top: 6px; border-top: 1px solid var(--bd); font-size: 12px; }
.task-info-prompt pre { margin: 0; max-height: 160px; overflow: auto; white-space: pre-wrap; word-break: break-word; color: var(--tx2); font-family: inherit; }
.task-info-acts { margin-top: 4px; }
.task-info-acts button { background: var(--bg5, var(--bg4)); color: var(--tx); border: 1px solid var(--bd); border-radius: 4px; padding: 3px 12px; cursor: pointer; }
.task-info-acts button.primary { background: var(--ac3, var(--ac2)); border-color: var(--ac3, var(--ac2)); color: #fff; }
.modal h3 { margin: 0 0 6px; color: var(--tx1); }
.modal label { display: flex; flex-direction: column; gap: 3px; color: var(--tx3); font-size: 12px; }
.modal label.inline { flex-direction: row; align-items: center; gap: 6px; }
.modal input.num { width: 64px; flex: none; }
.modal select.unit { width: auto; flex: none; padding: 4px 6px; }
.modal input.time { width: auto; flex: none; }
.modal input.fileinp { flex: 1; min-width: 0; }
.modal input, .modal select, .modal textarea { background: var(--bg4, var(--bg5)); color: var(--tx); border: 1px solid var(--bd); border-radius: 4px; padding: 4px 6px; font-family: inherit; }
.prompt-refs { display: flex; flex-direction: column; gap: 6px; }
.sched-advanced { display: flex; flex-direction: column; gap: 8px; border-top: 1px solid var(--bd); padding-top: 8px; }
.sched-edit { --cm-min: 72px; }
.cmdpreview { background: var(--bg6, var(--bg1)); color: var(--tx2); border: 1px solid var(--bd); border-radius: 4px; padding: 6px 8px; font-family: ui-monospace, Consolas, monospace; font-size: 12px; white-space: pre-wrap; word-break: break-all; }
.wd { color: var(--tx3); font-size: 12px; display: flex; flex-wrap: wrap; align-items: center; gap: 6px; }
.wditem { display: inline-flex; flex-direction: row; align-items: center; gap: 2px; }
.pickfile { align-self: flex-start; background: var(--bg5, var(--bg4)); color: var(--tx); border: 1px solid var(--bd); border-radius: 4px; padding: 3px 10px; cursor: pointer; }
.picked { color: var(--tx5); font-size: 11px; font-family: ui-monospace, Consolas, monospace; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.task-folder-row { display: flex; flex-direction: column; gap: 3px; color: var(--tx3); font-size: 12px; }
.task-folder-link { align-self: flex-start; max-width: 100%; background: transparent; border: none; padding: 0; color: var(--ac2); cursor: pointer; font-size: 12px; font-family: ui-monospace, Consolas, monospace; text-align: left; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.task-folder-link:hover { text-decoration: underline; }
.modalacts { display: flex; justify-content: flex-end; gap: 8px; margin-top: 6px; }
.histwrap { display: flex; gap: 8px; min-height: 260px; }
.histlist { width: 220px; overflow: auto; border-right: 1px solid var(--bd); }
.histitem { padding: 5px 6px; cursor: pointer; border-radius: 4px; font-size: 12px; color: var(--tx2); }
.histitem.on { background: var(--bg5, var(--bg4)); }
.logview { flex: 1; margin: 0; overflow: auto; background: var(--bg6, var(--bg1)); color: var(--tx2); font-family: ui-monospace, Consolas, monospace; font-size: 12px; padding: 8px; white-space: pre-wrap; }
.chat-overlay { position: fixed; inset: 0; z-index: 80; background: var(--bg0, var(--bg1)); display: flex; }
.chat-page { flex: 1; display: flex; flex-direction: column; min-width: 0; }
.chat-head { display: flex; align-items: center; gap: 10px; height: 44px; padding: 0 14px; border-bottom: 1px solid var(--bd); }
.chat-head .spacer { flex: 1; }
.chat-header button, .chat-head button { background: var(--bg5, var(--bg4)); color: var(--tx); border: 1px solid var(--bd); border-radius: 4px; padding: 3px 12px; cursor: pointer; }
.chat-title { font-weight: 700; color: var(--tx1); }
.chat-back { background: none; border: none; color: var(--tx2); cursor: pointer; padding: 3px 4px; font-family: inherit; }
.chat-back:hover { color: var(--ac2); }
.chat-status { font-size: 12px; color: var(--tx5); }
.chat-status.s1 { color: #3fb950; }
.chat-status.s2 { color: #e5534b; }
.chat-status.s3, .chat-status.s0, .chat-status.s4 { color: var(--ac2); }
.chat-body { flex: 1; display: flex; min-height: 0; overflow: hidden; }
.chat-body.resizing { user-select: none; cursor: col-resize; }
.chat-body.hide-left .chat-left, .chat-body.hide-left .chat-divider { display: none; }
.chat-left { flex: 0 0 auto; max-width: 72%; min-width: 240px; display: flex; flex-direction: column; border-right: 1px solid var(--bd); background: var(--bg1); overflow: hidden; }
.chat-divider { width: 6px; flex: 0 0 6px; cursor: col-resize; background: transparent; z-index: 2; }
.chat-divider:hover { background: var(--ac2); opacity: .45; }
.chat-messages { flex: 1; overflow: auto; padding: 14px; display: flex; flex-direction: column; gap: 10px; }
.chat-schedule { display: flex; align-items: center; gap: 6px; flex-wrap: wrap; padding: 8px 12px; border-bottom: 1px solid var(--bd); color: var(--tx5); font-size: 12px; }
.chat-schedule select, .chat-schedule input { background: var(--bg4, var(--bg5)); color: var(--tx); border: 1px solid var(--bd); border-radius: 4px; padding: 3px 6px; font-size: 12px; }
.chat-schedule .cs-num { width: 58px; }
.chat-schedule .cs-time { width: auto; }
.chat-filebar { display: flex; align-items: center; gap: 8px; padding: 6px 12px 0; }
.chat-pick { background: var(--bg5, var(--bg4)); color: var(--tx2); border: 1px solid var(--bd); border-radius: 4px; padding: 3px 10px; cursor: pointer; font-size: 12px; font-family: inherit; }
.chat-filechip { display: inline-flex; align-items: center; gap: 4px; max-width: 70%; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; color: var(--tx4); font-size: 12px; }
.chat-filechip button { background: none; border: none; color: var(--tx5); cursor: pointer; font-size: 13px; padding: 0 2px; }
.chat-msg { display: flex; }
.chat-msg.user { justify-content: flex-end; }
.chat-msg .bubble { max-width: 82%; padding: 8px 11px; border-radius: 8px; font-size: 13px; line-height: 1.55; white-space: pre-wrap; word-break: break-word; }
.chat-msg.user .bubble { background: var(--ac2); color: #fff; border-bottom-right-radius: 2px; }
.chat-msg.assistant .bubble { background: var(--bg5, var(--bg4)); color: var(--tx2); border-bottom-left-radius: 2px; }
.chat-empty { color: var(--tx5); font-size: 12px; text-align: center; padding: 28px 12px; }
.chat-input { display: flex; gap: 8px; align-items: flex-end; padding: 10px 12px; border-top: 1px solid var(--bd); }
.chat-input textarea { flex: 1; min-height: 52px; max-height: 140px; resize: vertical; background: var(--bg4, var(--bg5)); color: var(--tx); border: 1px solid var(--bd); border-radius: 6px; padding: 7px 9px; font-family: inherit; font-size: 13px; }
.chat-input button { background: var(--ac2); color: #fff; border: 1px solid var(--ac2); border-radius: 5px; padding: 7px 14px; cursor: pointer; }
.chat-input button:disabled { opacity: .5; cursor: default; }
.chat-right { flex: 1 1 0; min-width: 0; display: flex; flex-direction: column; background: var(--bg0, var(--bg1)); overflow: hidden; }
.chat-tabs { display: flex; gap: 4px; padding: 8px 12px; border-bottom: 1px solid var(--bd); }
.chat-tabs button { background: var(--bg5, var(--bg4)); color: var(--tx2); border: 1px solid var(--bd); border-radius: 4px; padding: 3px 12px; cursor: pointer; font-size: 12px; }
.chat-tabs button.on { background: var(--ac2); color: #fff; }
.chat-log { flex: 1; margin: 0; overflow: auto; padding: 12px; background: var(--bg6, var(--bg1)); color: var(--tx2); font-family: ui-monospace, Consolas, monospace; font-size: 12px; white-space: pre-wrap; }
.chat-report { flex: 1; overflow: auto; padding: 14px 18px; color: var(--tx); }
.chat-result-state { padding: 8px 14px; font-size: 12px; border-bottom: 1px solid var(--bd); }
.chat-result-state.ok { color: #3fb950; }
.chat-result-state.bad { color: #e5534b; }
.chat-result-state.run { color: var(--ac2); }
.chat-report-link { padding: 6px 14px; border-bottom: 1px solid var(--bd); font-size: 12px; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.chat-report-link a { color: var(--ac2); }
.chat-result-meta { padding: 2px 14px; font-size: 12px; color: var(--tx5); overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
</style>
