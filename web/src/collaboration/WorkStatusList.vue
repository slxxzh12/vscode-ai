<script setup lang="ts">
import { computed, onBeforeUnmount, onMounted, ref } from 'vue';
import { t } from '../i18n';
import { requestSchedulerOpen } from '../scheduler/schedulerIntent';

interface WorkTarget {
  machineId: string; label?: string; username?: string; employeeId?: string;
  status: string; error?: string | null; startedAt?: number | null; finishedAt?: number | null; online?: boolean;
  local?: boolean;
}
interface ScheduledJob {
  schedulerTaskId: string; jobId?: string; workflowId?: string; status?: string;
}
interface WorkTask {
  id: string; name: string; createdAt: number;
  groupId?: string; createdBy?: string; expiresAt?: number | null;
  workflows?: { id: string; label?: string }[];
  targets?: WorkTarget[];
  schedulerJobs?: ScheduledJob[];
}
interface WorkRow {
  key: string; workflow: string; machineId: string; machine: string; user: string;
  status: string; updatedAt: number; error: string; local: boolean;
  serverId: string; serverName: string;
  schedulerJobs?: ScheduledJob[];
}

const tasks = ref<WorkTask[]>([]);
const serverNames = ref<Record<string, string>>({});

async function load() {
  try {
    const [r, snap] = await Promise.all([
      fetch('/api/collab/workflows/tasks').then((x) => (x.ok ? x.json() : { tasks: [] })).catch(() => ({ tasks: [] })),
      fetch('/api/collab/snapshot').then((x) => (x.ok ? x.json() : {})).catch(() => ({})),
    ]);
    tasks.value = Array.isArray(r && r.tasks) ? r.tasks : [];
    const snapGroups = (snap && Array.isArray((snap as { groups?: unknown }).groups)) ? (snap as { groups: Array<Record<string, unknown>> }).groups : [];
    const names: Record<string, string> = {};
    for (const g of snapGroups) {
      if (!g || !g.id) continue;
      names[String(g.id)] = String(g.serverName || g.name || g.hubId || g.id).trim();
    }
    serverNames.value = names;
  } catch { tasks.value = []; }
}

const WF_STATUS_KEY: Record<string, string> = {
  pending: 'wfpub.status_pending', offline: 'wfpub.status_offline', running: 'wfpub.status_running',
  done: 'wfpub.status_done', failed: 'wfpub.status_failed',
};
function statusText(status: string) { return t(WF_STATUS_KEY[status] || 'wfpub.status_pending'); }
function taskLabel(task: WorkTask) {
  const names = (task.workflows || []).map((w) => w.label || w.id).filter(Boolean);
  return names.length ? names.join(', ') : (task.name || '');
}
function fmtTime(ms: number) {
  if (!ms) return '-';
  try { return new Date(ms).toLocaleString(); } catch { return '-'; }
}

const rows = computed<WorkRow[]>(() => {
  const out: WorkRow[] = [];
  for (const task of tasks.value) {
    const workflow = taskLabel(task);
    const serverId = String(task.groupId || task.createdBy || '');
    const serverName = (serverId && serverNames.value[serverId]) || serverId || t('work_status.default_server');
    for (const tg of (task.targets || [])) {
      out.push({
        key: `${task.id}|${tg.machineId}`,
        workflow,
        machineId: tg.machineId,
        machine: tg.label || tg.machineId,
        user: tg.employeeId || tg.username || '-',
        status: tg.status || 'pending',
        updatedAt: Number(tg.finishedAt || tg.startedAt || 0),
        error: tg.error || '',
        local: tg.local === true,
        serverId,
        serverName,
        schedulerJobs: task.schedulerJobs || [],
      });
    }
  }
  return out;
});
// 加入多个 Server 时，按 Server/群 分开展示各自下发的任务列表。
const serverGroups = computed(() => {
  const map = new Map<string, { id: string; name: string; rows: WorkRow[] }>();
  for (const row of rows.value) {
    const key = row.serverId || '';
    if (!map.has(key)) map.set(key, { id: key, name: row.serverName || t('work_status.default_server'), rows: [] });
    map.get(key)!.rows.push(row);
  }
  return [...map.values()];
});
function pickJob(row: WorkRow): ScheduledJob | null {
  const list = Array.isArray(row.schedulerJobs) ? row.schedulerJobs.filter((j) => j && j.schedulerTaskId) : [];
  if (!list.length) return null;
  return list.find((j) => j.status === 'running') || list.find((j) => j.status === 'failed') || list[0];
}
function openRow(row: WorkRow) {
  if (!row.local) return;
  const job = pickJob(row);
  if (!job) return;
  requestSchedulerOpen({ taskId: job.schedulerTaskId, jobId: job.jobId || '', selectOnly: true });
}
function rowClass({ row }: { row: WorkRow }): string {
  return row.local && pickJob(row) ? 'clickable-row' : '';
}

let timer: ReturnType<typeof setInterval> | null = null;
onMounted(() => {
  void load();
  timer = setInterval(() => { void load(); }, 5000);
});
onBeforeUnmount(() => { if (timer) { clearInterval(timer); timer = null; } });
defineExpose({ load });
</script>

<template>
  <section class="box wsl">
    <h4>{{ $t('work_status.title') }}</h4>
    <div class="hint">{{ $t('work_status.hint') }}</div>
    <div v-if="!rows.length" class="hint">{{ $t('work_status.empty') }}</div>
    <div v-for="sg in serverGroups" :key="sg.id || 'default'" class="srv-group">
      <div class="srv-title">{{ $t('work_status.server') }}：{{ sg.name }}</div>
      <el-table :data="sg.rows" size="small" class="wtable" :empty-text="t('work_status.empty')" max-height="320" :row-class-name="rowClass" @row-click="openRow">
        <el-table-column :label="$t('wfpub.col_workflow')" min-width="160">
          <template #default="{ row }">
            <span class="wcell" :title="row.workflow">{{ row.workflow || '-' }}</span>
          </template>
        </el-table-column>
        <el-table-column :label="$t('wfpub.col_machine')" min-width="150">
          <template #default="{ row }">
            <span :title="row.machineId">{{ row.machine }}</span>
          </template>
        </el-table-column>
        <el-table-column :label="$t('wfpub.col_user')" min-width="100">
          <template #default="{ row }">{{ row.user }}</template>
        </el-table-column>
        <el-table-column :label="$t('wfpub.col_status')" min-width="110">
          <template #default="{ row }">
            <span class="wfst" :class="row.status">
              <span v-if="row.status === 'done'" class="tick">✓</span>
              {{ statusText(row.status) }}
            </span>
          </template>
        </el-table-column>
        <el-table-column :label="$t('wfpub.col_updated')" min-width="150">
          <template #default="{ row }">{{ fmtTime(row.updatedAt) }}</template>
        </el-table-column>
        <el-table-column :label="$t('wfpub.col_error')" min-width="140">
          <template #default="{ row }">
            <span class="werr" :title="row.error">{{ row.error || '-' }}</span>
          </template>
        </el-table-column>
      </el-table>
    </div>
  </section>
</template>

<style scoped>
.wsl { border: 1px solid var(--bd); border-radius: 8px; padding: 10px 12px; background: var(--bg2); display: flex; flex-direction: column; gap: 6px; }
.wsl h4 { margin: 0; font-size: 13px; color: var(--tx1); }
.hint { color: var(--tx4); font-size: 12px; }
.srv-group { display: flex; flex-direction: column; gap: 4px; }
.srv-title { font-size: 12px; font-weight: 700; color: var(--tx1); }
.wtable { width: 100%; }
.wtable :deep(tr.clickable-row) { cursor: pointer; }
.wtable :deep(.cell) { white-space: nowrap; word-break: normal; }
.wcell { display: inline-block; max-width: 240px; overflow: hidden; text-overflow: ellipsis; vertical-align: bottom; }
.werr { display: inline-block; max-width: 240px; overflow: hidden; text-overflow: ellipsis; vertical-align: bottom; }
.wfst { font-size: 11px; border: 1px solid var(--bd); border-radius: 999px; padding: 1px 6px; }
.wfst.done { color: #4caf50; border-color: rgba(76, 175, 80, .5); }
.wfst.failed { color: var(--err); border-color: var(--err); }
.wfst.running { color: var(--ac2); border-color: var(--ac2); }
.wfst.offline { color: var(--tx6); }
.tick { font-weight: 700; margin-right: 2px; }
</style>
