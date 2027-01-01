<script setup lang="ts">
import { onMounted, onUnmounted, ref } from 'vue';
import { t } from '../i18n';

const workers = ref<any[]>([]);
const leader = ref<any>(null);
const error = ref('');
let timer: ReturnType<typeof setInterval> | null = null;

async function load() {
  try {
    const res = await fetch('/api/scheduler/workers');
    const data: any = res.ok ? await res.json() : {};
    workers.value = Array.isArray(data?.workers) ? data.workers : [];
    leader.value = data?.leader || null;
    error.value = '';
  } catch (e: any) {
    error.value = e?.message || String(e);
  }
}

function isLeader(w: any): boolean {
  return !!(leader.value && String(leader.value.leaderId) === String(w?.id));
}

function partitionText(w: any): string {
  const raw = w?.partitionIds;
  if (Array.isArray(raw)) return raw.join(',');
  if (typeof raw !== 'string' || !raw) return '-';
  try {
    const arr = JSON.parse(raw);
    return Array.isArray(arr) ? arr.join(',') : raw;
  } catch { return raw; }
}

onMounted(() => {
  void load();
  timer = setInterval(() => { void load(); }, 5000);
});
onUnmounted(() => { if (timer) clearInterval(timer); });
</script>

<template>
  <section class="executors" data-section="executor-list">
    <div class="ex-head">
      <span class="ex-title">{{ t('codestat.docs.executors') }}</span>
      <span class="ex-count">{{ workers.length }}</span>
    </div>
    <div v-if="error" class="ex-err">{{ error }}</div>
    <div v-else-if="!workers.length" class="ex-empty">{{ t('codestat.docs.executors_empty') }}</div>
    <div v-else class="ex-list">
      <div v-for="w in workers" :key="w.id" class="ex-item" :class="{ off: !w.online }">
        <div class="ex-main">
          <span class="ex-host">{{ w.hostport || w.id }}</span>
          <span v-if="isLeader(w)" class="ex-badge leader">{{ t('codestat.docs.executor_leader') }}</span>
          <span class="ex-badge" :class="w.online ? 'online' : 'offline'">
            {{ w.online ? t('codestat.docs.executor_online') : t('codestat.docs.executor_offline') }}
          </span>
        </div>
        <div class="ex-meta">
          <span>{{ w.role || '-' }}</span>
          <span>{{ t('codestat.docs.executor_partitions') }}: {{ partitionText(w) }}</span>
        </div>
      </div>
    </div>
  </section>
</template>

<style scoped>
.executors { border: 1px solid var(--bd, var(--border-color, #333)); border-radius: 8px; padding: 10px 12px; background: var(--bg2, transparent); }
.ex-head { display: flex; align-items: center; gap: 8px; margin-bottom: 8px; }
.ex-title { font-size: 13px; font-weight: 600; }
.ex-count { font-size: 12px; opacity: .65; }
.ex-err { color: var(--danger, #f56c6c); font-size: 12px; }
.ex-empty { opacity: .6; font-size: 12px; }
.ex-list { display: flex; flex-direction: column; gap: 8px; }
.ex-item { border: 1px solid var(--bd, var(--border-color, #333)); border-radius: 6px; padding: 8px; }
.ex-item.off { opacity: .6; }
.ex-main { display: flex; align-items: center; gap: 6px; flex-wrap: wrap; }
.ex-host { font-size: 12px; font-weight: 600; word-break: break-all; }
.ex-badge { font-size: 11px; padding: 1px 6px; border-radius: 999px; border: 1px solid currentColor; }
.ex-badge.leader { color: #e6a23c; }
.ex-badge.online { color: #67c23a; }
.ex-badge.offline { color: #909399; }
.ex-meta { display: flex; justify-content: space-between; gap: 8px; margin-top: 4px; font-size: 11px; opacity: .7; word-break: break-all; }
</style>
