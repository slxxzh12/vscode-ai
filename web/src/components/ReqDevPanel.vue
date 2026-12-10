<script setup lang="ts">
import { ref, onBeforeUnmount } from 'vue';
import { t } from '../i18n';

interface ReqStep { label: string; agent?: string; ok: boolean; exitCode?: number | null }
interface ReqRun { id: string; status: string; error?: string; steps: ReqStep[]; sessionId?: string }

const requirement = ref('');
const running = ref(false);
const error = ref('');
const run = ref<ReqRun | null>(null);
let timer: ReturnType<typeof setInterval> | null = null;

function stopPoll() {
  if (timer) { clearInterval(timer); timer = null; }
}

async function poll(id: string) {
  try {
    const r = await fetch(`/api/req-dev/run?id=${encodeURIComponent(id)}`).then((x) => x.json());
    if (r?.run) run.value = r.run as ReqRun;
    const status = r?.run?.status;
    if (!status || status !== 'running') { running.value = false; stopPoll(); }
  } catch { /* keep polling */ }
}

async function start() {
  error.value = '';
  const req = requirement.value.trim();
  if (!req) { error.value = t('reqdev.empty'); return; }
  running.value = true;
  run.value = null;
  try {
    const res = await fetch('/api/req-dev/run', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ requirement: req }),
    });
    const j = await res.json().catch(() => ({}));
    if (!res.ok || j.ok === false) throw new Error(j.error || `HTTP ${res.status}`);
    stopPoll();
    timer = setInterval(() => poll(j.id), 2000);
    await poll(j.id);
  } catch (e) {
    running.value = false;
    error.value = t('reqdev.error', { msg: (e as Error)?.message || String(e) });
  }
}

onBeforeUnmount(stopPoll);
</script>

<template>
  <div class="reqdev">
    <div class="rd-title">{{ t('reqdev.title') }}</div>
    <textarea v-model="requirement" class="rd-input" :placeholder="t('reqdev.placeholder')" :disabled="running" />
    <div class="rd-bar">
      <button class="rd-btn" :disabled="running" @click="start">{{ running ? t('reqdev.running') : t('reqdev.start') }}</button>
      <span class="rd-hint">{{ t('reqdev.hint') }}</span>
    </div>
    <div v-if="error" class="rd-err">{{ error }}</div>
    <div v-if="run" class="rd-run">
      <div class="rd-status">{{ t('reqdev.status') }}: {{ run.status }}</div>
      <ul class="rd-steps">
        <li v-for="(s, i) in run.steps" :key="i" :class="{ ok: s.ok, bad: !s.ok }">
          {{ i + 1 }}. {{ s.label }}<span v-if="s.agent" class="rd-agent">({{ s.agent }})</span> — {{ s.ok ? '✓' : '✗' }}
        </li>
      </ul>
    </div>
  </div>
</template>

<style scoped>
.reqdev { display: flex; flex-direction: column; gap: 6px; padding: 8px 0; border-top: 1px solid var(--bd2); }
.rd-title { font-size: 13px; color: var(--tx1); font-weight: 600; }
.rd-input { min-height: 84px; resize: vertical; background: var(--bg4); border: 1px solid var(--bd); color: var(--tx); border-radius: 4px; padding: 6px 8px; font-family: inherit; font-size: 12px; box-sizing: border-box; }
.rd-bar { display: flex; align-items: center; gap: 8px; }
.rd-btn { background: var(--ac); border: 1px solid var(--ac); color: var(--onac); border-radius: 4px; padding: 4px 12px; cursor: pointer; font-size: 12px; }
.rd-btn:disabled { opacity: 0.6; cursor: default; }
.rd-hint { color: var(--tx4); font-size: 11px; }
.rd-err { color: var(--err); font-size: 12px; }
.rd-run { font-size: 12px; color: var(--tx2); }
.rd-status { color: var(--tx1); }
.rd-steps { margin: 4px 0 0; padding-left: 18px; }
.rd-steps li { color: var(--tx3); }
.rd-steps li.ok { color: var(--ac2); }
.rd-steps li.bad { color: var(--err); }
.rd-agent { color: var(--tx4); }
</style>
