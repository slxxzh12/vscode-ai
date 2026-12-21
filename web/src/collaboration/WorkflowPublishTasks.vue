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
    <div v-else class="scroll">
      <table class="tbl">
        <thead><tr>
          <th>{{ $t('wfpub.col_workflow') }}</th>
          <th>{{ $t('wfpub.col_content') }}</th>
          <th>{{ $t('wfpub.col_time') }}</th>
          <th>{{ $t('wfpub.col_machine') }}</th>
          <th>{{ $t('wfpub.col_user') }}</th>
          <th>{{ $t('wfpub.col_status') }}</th>
          <th>{{ $t('wfpub.col_updated') }}</th>
          <th>{{ $t('wfpub.col_error') }}</th>
          <th>{{ $t('wfpub.col_actions') }}</th>
        </tr></thead>
        <tbody>
          <template v-for="task in workflowTasks" :key="task.id">
            <tr v-for="(tg, i) in (task.targets || [])" :key="`${task.id}|${tg.machineId}`" :class="{ clickable: isLocalTarget(tg) && !!pickJob(task) }" @click="openTargetJob(task, tg)">
              <td v-if="i === 0" :rowspan="(task.targets || []).length">
                <button v-if="localJobOf(task)" class="wlink" :title="$t('workflow_autorun.open')" @click.stop="openTaskJob(task)">{{ wfTaskLabel(task) }}</button>
                <span v-else>{{ wfTaskLabel(task) }}</span>
              </td>
              <td v-if="i === 0" :rowspan="(task.targets || []).length"><span class="wfc" :title="task.content || ''">{{ task.content || '-' }}</span></td>
              <td v-if="i === 0" :rowspan="(task.targets || []).length">{{ fmtTime(task.createdAt) }}</td>
              <td>{{ tg.label || tg.machineId }}</td>
              <td>{{ tg.employeeId || tg.username || '-' }}</td>
              <td><span class="wfst" :class="tg.status">{{ wfStatusText(tg.status) }}</span></td>
              <td>{{ fmtTime(Number(tg.finishedAt || tg.startedAt || 0)) }}</td>
              <td>{{ tg.error || '-' }}</td>
              <td v-if="i === 0" :rowspan="(task.targets || []).length">
                <button class="wdel" data-action="delete-workflow-task" @click.stop="deleteTask(task.id)">{{ $t('wfpub.action_delete') }}</button>
              </td>
            </tr>
          </template>
        </tbody>
      </table>
    </div>
  </section>
</template>

<style scoped>
.wpt { border: 1px solid var(--bd); border-radius: 8px; padding: 10px 12px; background: var(--bg2); display: flex; flex-direction: column; gap: 6px; }
.wpthead { display: flex; align-items: center; gap: 8px; flex-wrap: wrap; }
.wpthead h4 { margin: 0; font-size: 13px; color: var(--tx1); }
.hint { color: var(--tx4); font-size: 12px; }
.wfst { font-size: 11px; border: 1px solid var(--bd); border-radius: 999px; padding: 1px 6px; }
.wfst.done { color: #4caf50; border-color: rgba(76, 175, 80, .5); }
.wfst.failed { color: var(--err); border-color: var(--err); }
.wfst.running { color: var(--ac2); border-color: var(--ac2); }
.wfst.offline { color: var(--tx6); }
.scroll { max-height: 320px; overflow: auto; }
.tbl { border-collapse: collapse; width: max-content; min-width: 100%; font-size: 12px; }
.tbl th, .tbl td { border: 1px solid var(--bd); padding: 4px 8px; text-align: left; white-space: nowrap; color: var(--tx2); }
.tbl th { position: sticky; top: 0; background: var(--bg4); color: var(--tx1); }
.wfc { display: inline-block; max-width: 260px; white-space: pre-wrap; word-break: break-word; vertical-align: top; }
.wlink { background: none; border: none; padding: 0; color: var(--ac2); text-decoration: underline dotted; cursor: pointer; font-family: inherit; font-size: inherit; }
.tbl tr.clickable { cursor: pointer; }
.tbl tr.clickable:hover td { background: var(--bg4); }
.wdel { background: none; border: 1px solid var(--err); color: var(--err); border-radius: 4px; padding: 1px 8px; cursor: pointer; font-size: 11px; font-family: inherit; }
.wdel:hover { background: color-mix(in srgb, var(--err) 12%, transparent); }
</style>
