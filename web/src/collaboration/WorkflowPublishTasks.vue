<script setup lang="ts">
import { onBeforeUnmount, onMounted, ref } from 'vue';
import { ElMessage, ElMessageBox } from 'element-plus';
import { t } from '../i18n';
import { requestSchedulerOpen } from '../scheduler/schedulerIntent';

interface WorkflowTarget {
  machineId: string; label?: string; username?: string; employeeId?: string;
  status: string; error?: string | null; startedAt?: number | null; finishedAt?: number | null; online?: boolean;
  local?: boolean;
}
interface ScheduledJob {
  schedulerTaskId: string; jobId?: string; workflowId?: string; status?: string;
}
interface WorkflowTask {
  id: string; name: string; createdAt: number;
  content?: string;
  workflows?: { id: string; label?: string }[];
  targets?: WorkflowTarget[];
  schedulerJobs?: ScheduledJob[];
}

const workflowTasks = ref<WorkflowTask[]>([]);

async function loadWorkflowTasks() {
  try {
    const r = await fetch('/api/collab/workflows/tasks').then((x) => (x.ok ? x.json() : { tasks: [] })).catch(() => ({ tasks: [] }));
    workflowTasks.value = Array.isArray(r && r.tasks) ? r.tasks : [];
  } catch { workflowTasks.value = []; }
}
const WF_STATUS_KEY: Record<string, string> = {
  pending: 'wfpub.status_pending', offline: 'wfpub.status_offline', running: 'wfpub.status_running',
  done: 'wfpub.status_done', failed: 'wfpub.status_failed',
};
function wfStatusText(status: string) { return t(WF_STATUS_KEY[status] || 'wfpub.status_pending'); }
function wfTaskLabel(task: WorkflowTask) {
  const names = (task.workflows || []).map((w) => w.label || w.id).filter(Boolean);
  return names.length ? names.join(', ') : (task.name || '');
}
function fmtTime(ms: number): string {
  if (!ms) return '-';
  try { return new Date(ms).toLocaleString(); } catch { return '-'; }
}
function pickJob(task: WorkflowTask): ScheduledJob | null {
  const list = Array.isArray(task.schedulerJobs) ? task.schedulerJobs.filter((j) => j && j.schedulerTaskId) : [];
  if (!list.length) return null;
  return list.find((j) => j.status === 'running') || list.find((j) => j.status === 'failed') || list[0];
}
function localJobOf(task: WorkflowTask): ScheduledJob | null {
  const hasLocalTarget = (task.targets || []).some((tg) => tg && tg.local === true);
  if (!hasLocalTarget) return null;
  return pickJob(task);
}
function isLocalTarget(tg: WorkflowTarget): boolean { return tg.local === true; }
function openTaskJob(task: WorkflowTask) {
  const job = localJobOf(task);
  if (!job) return;
  requestSchedulerOpen({ taskId: job.schedulerTaskId, jobId: job.jobId || '', selectOnly: true });
}
function openTargetJob(task: WorkflowTask, tg: WorkflowTarget) {
  if (!isLocalTarget(tg)) return;
  openTaskJob(task);
}
function targetLabel(tg: WorkflowTarget): string {
  return tg.employeeId || tg.username || tg.label || tg.machineId || '-';
}
function targetTitle(tg: WorkflowTarget): string {
  const parts = [wfStatusText(tg.status), tg.label || tg.machineId || ''];
  if (tg.error) parts.push(tg.error);
  return parts.filter(Boolean).join(' · ');
}
async function deleteTask(taskId: string) {
  try {
    await ElMessageBox.confirm(t('wfpub.delete_confirm'), t('wfpub.action_delete'), {
      type: 'warning', confirmButtonText: t('common.ok'), cancelButtonText: t('common.cancel'),
    });
  } catch { return; }
  try {
    const res = await fetch(`/api/collab/workflows/tasks/${encodeURIComponent(taskId)}`, { method: 'DELETE' });
    const data = await res.json().catch(() => ({}));
    if (!res.ok) throw new Error(String((data as any)?.error || `HTTP ${res.status}`));
    await loadWorkflowTasks();
  } catch (e) {
    ElMessage.error(t('wfpub.delete_failed', { msg: (e as Error)?.message || String(e) }));
  }
}

let timer: ReturnType<typeof setInterval> | null = null;
onMounted(() => {
  void loadWorkflowTasks();
  timer = setInterval(() => { void loadWorkflowTasks(); }, 5000);
});
onBeforeUnmount(() => { if (timer) { clearInterval(timer); timer = null; } });
defineExpose({ load: loadWorkflowTasks });
</script>

<template>
  <section class="wpt">
    <div class="wpthead">
      <h4>{{ $t('wfpub.tasks_title') }}</h4>
      <span class="hint">{{ $t('wfpub.tasks_hint') }}</span>
      <span class="hint">{{ $t('wfpub.retention_hint') }}</span>
    </div>
    <div v-if="!workflowTasks.length" class="hint">{{ $t('wfpub.no_tasks') }}</div>
    <div v-else class="task-list">
      <div v-for="task in workflowTasks" :key="task.id" class="task-card">
        <div class="task-head">
          <button v-if="localJobOf(task)" class="wlink" :title="$t('workflow_autorun.open')" @click.stop="openTaskJob(task)">{{ wfTaskLabel(task) }}</button>
          <span v-else class="wfname">{{ wfTaskLabel(task) }}</span>
          <span class="wftime">{{ fmtTime(task.createdAt) }}</span>
          <button class="wdel" data-action="delete-workflow-task" @click.stop="deleteTask(task.id)">{{ $t('wfpub.action_delete') }}</button>
        </div>
        <div v-if="task.content" class="wfc" :title="task.content">{{ task.content }}</div>
        <div class="targets">
          <button
            v-for="tg in (task.targets || [])"
            :key="`${task.id}|${tg.machineId}`"
            class="target"
            :class="[tg.status, { clickable: isLocalTarget(tg) && !!pickJob(task) }]"
            :title="targetTitle(tg)"
            @click="openTargetJob(task, tg)"
          >
            <span class="status-dot" :class="tg.status" :title="wfStatusText(tg.status)"></span>
            <span class="tname">{{ targetLabel(tg) }}</span>
          </button>
        </div>
      </div>
    </div>
  </section>
</template>

<style scoped>
.wpt { border: 1px solid var(--bd); border-radius: 8px; padding: 10px 12px; background: var(--bg2); display: flex; flex-direction: column; gap: 6px; }
.wpthead { display: flex; align-items: center; gap: 8px; flex-wrap: wrap; }
.wpthead h4 { margin: 0; font-size: 13px; color: var(--tx1); }
.hint { color: var(--tx4); font-size: 12px; }
.task-list { display: flex; flex-wrap: wrap; gap: 10px; max-height: 420px; overflow: auto; padding-bottom: 2px; }
.task-card { flex: 1 1 300px; min-width: 280px; max-width: 100%; border: 1px solid var(--bd); border-radius: 8px; padding: 8px 10px; background: var(--bg1); display: flex; flex-direction: column; gap: 6px; }
.task-head { display: flex; align-items: center; gap: 8px; min-width: 0; }
.wfname { font-size: 12px; font-weight: 600; color: var(--tx1); min-width: 0; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.wftime { margin-left: auto; color: var(--tx4); font-size: 11px; white-space: nowrap; }
.wfc { display: -webkit-box; -webkit-line-clamp: 2; -webkit-box-orient: vertical; overflow: hidden; color: var(--tx3); font-size: 11px; line-height: 1.5; white-space: pre-wrap; word-break: break-word; }
.targets { display: flex; flex-wrap: wrap; gap: 6px; align-items: center; }
.target { display: inline-flex; align-items: center; gap: 5px; border: 1px solid var(--bd); border-radius: 999px; padding: 2px 8px; background: var(--bg4); color: var(--tx2); font-size: 11px; font-family: inherit; cursor: default; max-width: 100%; }
.target.clickable { cursor: pointer; }
.target.clickable:hover { border-color: var(--ac2); }
.tname { overflow: hidden; text-overflow: ellipsis; white-space: nowrap; max-width: 140px; }
.status-dot { flex: none; width: 10px; height: 10px; border-radius: 50%; border: 2px solid var(--tx6); background: transparent; box-sizing: border-box; }
.status-dot.done { border-color: #4caf50; background: #4caf50; }
.status-dot.failed { border-color: var(--err); background: transparent; }
.status-dot.running { border-color: var(--ac2); background: transparent; }
.status-dot.pending, .status-dot.offline { border-color: var(--tx6); background: transparent; }
.wlink { background: none; border: none; padding: 0; color: var(--ac2); text-decoration: underline dotted; cursor: pointer; font-family: inherit; font-size: 12px; font-weight: 600; min-width: 0; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.wdel { background: none; border: 1px solid var(--err); color: var(--err); border-radius: 4px; padding: 1px 8px; cursor: pointer; font-size: 11px; font-family: inherit; white-space: nowrap; }
.wdel:hover { background: color-mix(in srgb, var(--err) 12%, transparent); }
</style>
