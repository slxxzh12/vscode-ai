<script setup lang="ts">
import { computed } from 'vue';
import { t } from '../i18n';

interface AutoRunJob {
  workflowId?: string;
  schedulerTaskId?: string;
  jobId?: string;
}
interface AutoRunNotice {
  taskId?: string;
  name?: string;
  workflows?: { id: string; label?: string }[];
  jobs?: AutoRunJob[];
}

const props = defineProps<{ notice: AutoRunNotice }>();
const emit = defineEmits<{ (e: 'open', job: AutoRunJob): void; (e: 'close'): void }>();

const names = computed(() => {
  const list = (props.notice.workflows || []).map((w) => w.label || w.id).filter(Boolean);
  return (list.length ? list : (props.notice.name ? [props.notice.name] : [])).join('、');
});
function jobLabel(job: AutoRunJob): string {
  const hit = (props.notice.workflows || []).find((w) => w.id === job.workflowId);
  return hit ? (hit.label || hit.id) : (job.workflowId || props.notice.name || job.schedulerTaskId || '');
}
function open(job: AutoRunJob) {
  emit('open', job);
}
function close() {
  emit('close');
}
</script>

<template>
  <div class="wf-overlay" role="dialog" aria-modal="true" data-section="workflow-autorun-dialog">
    <div class="wf-dialog">
      <div class="wf-title">{{ t('workflow_autorun.title') }}</div>
      <div class="wf-desc">{{ t('workflow_autorun.desc', { name: names }) }}</div>
      <div class="wf-list">
        <div v-for="(job, i) in (notice.jobs || [])" :key="`${job.schedulerTaskId || ''}|${job.jobId || ''}|${i}`" class="wf-row">
          <span class="wf-name">{{ jobLabel(job) }}</span>
          <button type="button" class="wf-btn primary" data-action="workflow-autorun-open" @click="open(job)">
            {{ t('workflow_autorun.open') }}
          </button>
        </div>
      </div>
      <div class="wf-actions">
        <button type="button" class="wf-btn" @click="close">{{ t('workflow_autorun.later') }}</button>
      </div>
    </div>
  </div>
</template>

<style scoped>
.wf-overlay { position: fixed; inset: 0; z-index: 2500; display: flex; align-items: center; justify-content: center; background: rgba(0, 0, 0, .45); }
.wf-dialog { width: min(520px, calc(100vw - 32px)); max-height: calc(100vh - 64px); overflow: auto; border: 1px solid var(--bd); border-radius: 10px; background: var(--bg2); color: var(--tx1); box-shadow: 0 12px 40px rgba(0, 0, 0, .35); padding: 16px; display: flex; flex-direction: column; gap: 10px; }
.wf-title { font-size: 15px; font-weight: 700; }
.wf-desc { font-size: 12px; line-height: 1.6; color: var(--tx3); }
.wf-list { display: flex; flex-direction: column; gap: 6px; }
.wf-row { display: flex; align-items: center; justify-content: space-between; gap: 10px; padding: 8px 10px; border: 1px solid var(--bd); border-radius: 6px; background: var(--bg1); }
.wf-name { font-size: 12px; color: var(--tx1); word-break: break-all; }
.wf-actions { display: flex; justify-content: flex-end; }
.wf-btn { background: var(--bg4); border: 1px solid var(--bd); color: var(--tx2); border-radius: 4px; padding: 5px 12px; cursor: pointer; font-size: 12px; }
.wf-btn:hover { border-color: var(--ac2); color: var(--ac2); }
.wf-btn.primary { background: var(--ac); border-color: var(--ac); color: var(--onac); }
</style>
