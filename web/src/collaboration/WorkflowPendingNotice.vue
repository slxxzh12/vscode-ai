<script setup lang="ts">
import { computed } from 'vue';
import { t } from '../i18n';

interface PendingTask {
  id?: string;
  name?: string;
  content?: string;
  workflows?: { id: string; label?: string }[];
}
interface Notice {
  tasks: PendingTask[];
  total?: number;
  daily?: boolean;
}

const props = defineProps<{ notice: Notice }>();
const emit = defineEmits<{ (e: 'view'): void; (e: 'close'): void }>();

const count = computed(() => Math.max(0, Number(props.notice.total) || (props.notice.tasks || []).length));
const names = computed(() => {
  const list = (props.notice.tasks || []).slice(0, 3).map((task) => {
    const wf = (task.workflows || []).map((w) => w.label || w.id).filter(Boolean);
    if (wf.length) return wf.join(', ');
    return task.name || '';
  }).filter(Boolean);
  return list.join(', ');
});
const titleKey = computed(() => (props.notice.daily ? 'workflow_notice.daily_title' : 'workflow_notice.title'));
const descKey = computed(() => (props.notice.daily ? 'workflow_notice.daily_desc' : 'workflow_notice.desc'));
</script>

<template>
  <div class="wf-overlay" role="dialog" aria-modal="true" data-section="workflow-pending-notice">
    <div class="wf-dialog">
      <div class="wf-title">{{ t(titleKey) }}</div>
      <div class="wf-desc">{{ t(descKey, { count, name: names }) }}</div>
      <div class="wf-actions">
        <button type="button" class="wf-btn" data-action="workflow-pending-close" @click="emit('close')">{{ t('workflow_notice.close') }}</button>
        <button type="button" class="wf-btn primary" data-action="workflow-pending-view" @click="emit('view')">{{ t('workflow_notice.view') }}</button>
      </div>
    </div>
  </div>
</template>

<style scoped>
.wf-overlay { position: fixed; inset: 0; z-index: 2500; display: flex; align-items: center; justify-content: center; background: rgba(0, 0, 0, .45); }
.wf-dialog { width: min(480px, calc(100vw - 32px)); max-height: calc(100vh - 64px); overflow: auto; border: 1px solid var(--bd); border-radius: 10px; background: var(--bg2); color: var(--tx1); box-shadow: 0 12px 40px rgba(0, 0, 0, .35); padding: 16px; display: flex; flex-direction: column; gap: 12px; }
.wf-title { font-size: 15px; font-weight: 700; }
.wf-desc { font-size: 12px; line-height: 1.6; color: var(--tx3); white-space: pre-wrap; word-break: break-word; }
.wf-actions { display: flex; justify-content: flex-end; gap: 8px; }
.wf-btn { background: var(--bg4); border: 1px solid var(--bd); color: var(--tx2); border-radius: 4px; padding: 5px 12px; cursor: pointer; font-size: 12px; }
.wf-btn:hover { border-color: var(--ac2); color: var(--ac2); }
.wf-btn.primary { background: var(--ac); border-color: var(--ac); color: var(--onac); }
</style>
