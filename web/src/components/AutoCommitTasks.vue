<script setup lang="ts">
import { computed, onBeforeUnmount, onMounted, ref } from 'vue';
import { loadPipelineState, type PipelineState } from '../pipeline';
import { requestSchedulerOpen } from '../scheduler/schedulerIntent';

const props = defineProps<{ compact?: boolean }>();

const state = ref<PipelineState | null>(null);
const loading = ref(false);
const error = ref('');
let timer: ReturnType<typeof setInterval> | null = null;

const tasks = computed(() => {
  const items = state.value?.items || {};
  return Object.entries(items)
    .filter(([, it]) => !!it.commit)
    .map(([us, it]) => {
      const at = Number(it.lastRunAt) || 0;
      return {
        us,
        commit: String(it.commit || ''),
        branch: String(it.branch || ''),
        at,
        atText: at ? new Date(at).toLocaleString() : '',
        jobId: String(it.lastJobId || ''),
      };
    })
    .sort((a, b) => b.at - a.at);
});

async function load() {
  loading.value = true;
  error.value = '';
  try {
    state.value = await loadPipelineState();
  } catch (e: any) {
    error.value = String(e?.message || e);
  } finally {
    loading.value = false;
  }
}

function open(jobId: string) {
  if (jobId) requestSchedulerOpen({ taskId: 'auto_docs_update', jobId });
}

onMounted(() => {
  void load();
  timer = setInterval(() => { void load(); }, 5000);
});
onBeforeUnmount(() => { if (timer) clearInterval(timer); });
</script>

<template>
  <div class="act" :class="{ compact: props.compact }">
    <div class="act-head">
      <span class="act-title">{{ $t('codestat.docs.auto_tasks') }}</span>
      <span v-if="tasks.length" class="act-count">{{ $t('codestat.docs.auto_tasks_count', { n: tasks.length }) }}</span>
      <button class="act-refresh" :disabled="loading" @click="load">{{ $t('sched.refresh') }}</button>
    </div>
    <div class="act-hint">{{ $t('codestat.docs.auto_tasks_hint') }}</div>
    <div v-if="error" class="act-err">{{ error }}</div>
    <div v-else-if="!tasks.length" class="act-empty">{{ $t('codestat.docs.auto_tasks_empty') }}</div>
    <div v-else class="act-list" data-testid="auto-task-list">
      <button v-for="it in tasks" :key="it.us" class="act-item" :disabled="!it.jobId" @click="open(it.jobId)">
        <span class="at-us" :title="it.us">{{ it.us }}</span>
        <span class="at-commit" :title="it.commit">{{ it.commit.slice(0, 8) }}</span>
        <span class="at-branch" :title="it.branch">{{ it.branch }}</span>
        <span class="at-time">{{ it.atText }}</span>
        <span class="at-go">{{ $t('codestat.docs.view_task') }} →</span>
      </button>
    </div>
  </div>
</template>

<style scoped>
.act { display: flex; flex-direction: column; gap: 8px; min-width: 0; }
.act-head { display: flex; align-items: baseline; gap: 10px; flex-wrap: wrap; }
.act-title { font-size: 14px; font-weight: 600; color: var(--tx1); }
.act-count { font-size: 12px; color: var(--ac2); }
.act-refresh { margin-left: auto; background: var(--bg4); border: 1px solid var(--bd); color: var(--tx2); border-radius: 4px; padding: 4px 12px; font-size: 12px; cursor: pointer; }
.act-refresh:disabled { opacity: .5; cursor: default; }
.act-hint { color: var(--tx4); font-size: 12px; }
.act-err { color: var(--err); font-size: 12px; }
.act-empty { color: var(--tx4); font-size: 13px; padding: 12px 0; }
.act-list { display: flex; flex-direction: column; gap: 4px; }
.act-item { display: flex; align-items: center; gap: 12px; width: 100%; text-align: left; padding: 8px 12px; border: 1px solid var(--bd); border-radius: 8px; background: var(--bg2); color: var(--tx2); font-size: 13px; cursor: pointer; }
.act-item:hover:not(:disabled) { border-color: var(--ac2); background: var(--bg4); }
.act-item:disabled { opacity: .6; cursor: default; }
.at-us { color: var(--tx1); font-weight: 600; min-width: 200px; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.at-commit { font-family: ui-monospace, Consolas, monospace; color: var(--ac2); }
.at-branch { color: var(--tx3); min-width: 140px; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.at-time { color: var(--tx4); }
.at-go { margin-left: auto; color: var(--ac2); font-size: 12px; }

/* compact：窄侧栏两行布局（US + 短哈希 / 分支 + 时间 + 查看），避免横向溢出 */
.act.compact .act-item {
  display: grid;
  grid-template-columns: minmax(0, 1fr) auto auto;
  grid-template-areas:
    "us us commit"
    "branch time go";
  align-items: center;
  gap: 4px 10px;
  min-width: 0;
}
.act.compact .at-us { grid-area: us; min-width: 0; }
.act.compact .at-commit { grid-area: commit; justify-self: end; }
.act.compact .at-branch { grid-area: branch; min-width: 0; }
.act.compact .at-time { grid-area: time; justify-self: end; }
.act.compact .at-go { grid-area: go; justify-self: end; margin-left: 0; }
</style>
