<script setup lang="ts">
import { ref } from 'vue';
import { formatBytes } from './format';
import type { AgentScan, AgentScanTool, AgentCleanResult } from './types';

const days = ref(30);
const scan = ref<AgentScan | null>(null);
const busy = ref(false);
const error = ref('');
const result = ref<AgentCleanResult | null>(null);
const showConfirm = ref(false);
const jobIdRef = ref('');
let pollStopped = false;

async function api<T>(url: string, init?: RequestInit): Promise<T> {
  const res = await fetch(url, { headers: { 'Content-Type': 'application/json' }, ...init });
  if (!res.ok) {
    const body = await res.json().catch(() => ({}));
    throw new Error((body as any).error || `HTTP ${res.status}`);
  }
  return res.json() as Promise<T>;
}

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

function toolLabel(id: string) {
  return id === 'claude' ? 'diskclean.agent_tool_claude' : 'diskclean.agent_tool_opencode';
}

async function doScan() {
  busy.value = true;
  error.value = '';
  try {
    const d = Number(days.value) || 60;
    scan.value = await api<AgentScan>(`/api/disk-clean/agent/scan?days=${encodeURIComponent(String(d))}`);
  } catch (e: any) {
    error.value = String(e?.message || e);
  } finally {
    busy.value = false;
  }
}

async function killAgents() {
  await api('/api/disk-clean/agent/kill', { method: 'POST', body: '{}' });
}

function hasOld(tool: AgentScanTool) {
  return (tool.oldSessions || 0) > 0 || (tool.oldFiles || 0) > 0;
}

function openConfirm() {
  if (!scan.value || !scan.value.tools.some(hasOld)) return;
  showConfirm.value = true;
}

async function doClean() {
  showConfirm.value = false;
  busy.value = true;
  error.value = '';
  pollStopped = false;
  result.value = { status: 'running' };
  try {
    try { await killAgents(); } catch { /* 没有运行中的 agent 也无妨 */ }
    await sleep(1000);
    const { jobId } = await api<{ jobId: string }>('/api/disk-clean/agent/clean', {
      method: 'POST',
      body: JSON.stringify({ days: Number(days.value) || 60, vacuum: true }),
    });
    jobIdRef.value = jobId;
    // 每秒刷新一次清理进度
    const poll = async (): Promise<void> => {
      const st = await api<AgentCleanResult>(`/api/disk-clean/agent/clean/${jobId}`);
      result.value = st;
      if (pollStopped) return;
      if (st.status === 'running') { await sleep(1000); return poll(); }
    };
    await poll();
    if (!pollStopped) await doScan();
  } catch (e: any) {
    error.value = String(e?.message || e);
    result.value = { status: 'error', error: error.value };
  } finally {
    busy.value = false;
  }
}

async function stopClean() {
  pollStopped = true;
  try { if (jobIdRef.value) await api(`/api/disk-clean/agent/clean/${jobIdRef.value}/cancel`, { method: 'POST', body: '{}' }); } catch { /* ignore */ }
  result.value = { ...(result.value || {}), status: 'done' };
  busy.value = false;
}
</script>

<template>
  <div class="ac">
    <div class="achead">
      <div>
        <div class="acttl">{{ $t('diskclean.agent_title') }}</div>
        <div class="acdesc">{{ $t('diskclean.agent_desc') }}</div>
      </div>
      <div class="acactions">
        <label class="acdays">
          {{ $t('diskclean.agent_keep_days') }}
          <select v-model.number="days" class="acsel">
            <option :value="15">{{ $t('diskclean.agent.d15') }}</option>
            <option :value="30">{{ $t('diskclean.agent.m1') }}</option>
            <option :value="60">{{ $t('diskclean.agent.m2') }}</option>
          </select>
        </label>
        <button class="btn" :disabled="busy" @click="doScan">
          {{ busy ? $t('diskclean.agent_working') : $t('diskclean.agent_scan') }}
        </button>
        <button class="btn primary" :disabled="busy || !scan?.tools.some(hasOld)" @click="openConfirm">
          {{ $t('diskclean.agent_clean') }}
        </button>
        <button v-if="result?.status === 'running'" class="btn" @click="stopClean">{{ $t('diskclean.stop') }}</button>
      </div>
    </div>

    <div v-if="error" class="err">{{ error }}</div>

    <div v-if="scan" class="acbody">
      <div class="achint">
        {{ $t('diskclean.agent_summary', { sessions: scan.oldSessions, files: scan.oldFiles, size: formatBytes(scan.reclaimBytes) }) }}
      </div>
      <section v-for="t in scan.tools" :key="t.id" class="ctool">
        <div class="actoolhead">
          <span class="actoolname">{{ $t(toolLabel(t.id)) }}</span>
          <span class="actoolmeta">{{ $t('diskclean.agent_tool_meta', { sessions: t.oldSessions, files: t.oldFiles, size: formatBytes(t.reclaimBytes) }) }}</span>
        </div>
        <div v-for="d in t.dirs" :key="d.path" class="acdir">
          <span class="acpath" :title="d.path">{{ d.path }}</span>
          <span v-if="t.id === 'opencode'">
            {{ $t('diskclean.agent_dir_opencode', { old: (d as any).oldSessions ?? '-', total: (d as any).sessions ?? '-', db: formatBytes((d as any).dbBytes || 0), cache: formatBytes((d as any).cacheBytes || 0) }) }}
          </span>
          <span v-else>
            {{ $t('diskclean.agent_dir_claude', { sessions: (d as any).oldSessions ?? 0, files: (d as any).oldFiles ?? 0, size: formatBytes((d as any).reclaimBytes || 0) }) }}
          </span>
        </div>
      </section>
    </div>

    <div v-if="result" class="achint">
      <template v-if="result.status === 'running'">{{ $t('diskclean.agent_cleaning', { sessions: result.removedSessions || 0 }) }}</template>
      <template v-else-if="result.status === 'done'">{{ $t('diskclean.agent_done', { sessions: result.removedSessions || 0, files: result.filesDeleted || 0, size: formatBytes(result.bytes || 0) }) }}</template>
      <template v-else-if="result.status === 'error'">{{ $t('diskclean.agent_failed', { error: result.error || '' }) }}</template>
    </div>

    <div class="warnbox">{{ $t('diskclean.agent_warn') }}</div>

    <div v-if="showConfirm" class="mask" @click.self="showConfirm = false">
      <div class="dlg">
        <div class="dlg-title">{{ $t('diskclean.agent_confirm_title') }}</div>
        <div class="body">{{ $t('diskclean.agent_confirm_body', { days, sessions: scan?.oldSessions || 0, files: scan?.oldFiles || 0 }) }}</div>
        <div class="warnbox">{{ $t('diskclean.agent_confirm_warn') }}</div>
        <div class="dlg-actions">
          <button class="btn" @click="showConfirm = false">{{ $t('diskclean.cancel') }}</button>
          <button class="btn primary" @click="doClean">{{ $t('diskclean.agent_clean') }}</button>
        </div>
      </div>
    </div>
  </div>
</template>

<style scoped>
.ac { display: flex; flex-direction: column; gap: 10px; }
.achead { display: flex; justify-content: space-between; gap: 12px; flex-wrap: wrap; align-items: flex-start; }
.acttl { font-size: 15px; font-weight: 700; color: var(--tx1); }
.acdesc { font-size: 12px; color: var(--tx3); margin-top: 4px; }
.acactions { display: flex; gap: 8px; align-items: center; flex-wrap: wrap; }
.acdays { font-size: 12px; color: var(--tx2); display: flex; gap: 6px; align-items: center; }
.acsel { background: var(--bg2); color: var(--tx1); border: 1px solid var(--bd); border-radius: 4px; padding: 6px 8px; font-size: 12px; }
.btn { background: var(--bg4); color: var(--tx2); border: 1px solid var(--bd); border-radius: 4px; padding: 6px 14px; cursor: pointer; font-size: 13px; }
.btn:hover:not(:disabled) { border-color: var(--ac2); color: var(--ac2); }
.btn.primary { background: var(--ac); border-color: var(--ac); color: var(--onac); font-weight: 600; }
.btn.primary:hover:not(:disabled) { border-color: var(--ac2); color: var(--onac); }
.btn:disabled { opacity: .5; cursor: default; }
.err { color: var(--err); font-size: 12px; }
.acbody { display: flex; flex-direction: column; gap: 10px; }
.achint { font-size: 12px; color: var(--tx2); }
.actool { border: 1px solid var(--bd2); border-radius: 6px; padding: 8px 10px; display: flex; flex-direction: column; gap: 4px; }
.actoolhead { display: flex; justify-content: space-between; gap: 10px; font-size: 12px; }
.actoolname { font-weight: 700; color: var(--tx1); }
.actoolmeta { color: var(--tx3); }
.acdir { display: grid; grid-template-columns: 1fr auto; gap: 10px; font-size: 12px; color: var(--tx3); }
.acpath { overflow: hidden; text-overflow: ellipsis; white-space: nowrap; font-family: ui-monospace, Consolas, monospace; }
.warnbox { font-size: 12px; color: var(--warn2); border: 1px solid var(--warn2); border-radius: 4px; padding: 6px 8px; }
.mask { position: fixed; inset: 0; background: rgba(0,0,0,.45); display: flex; align-items: center; justify-content: center; z-index: 50; }
.dlg { width: min(560px, 92vw); max-height: 86vh; overflow: auto; background: var(--bg1); border: 1px solid var(--bd); border-radius: 8px; padding: 16px; display: flex; flex-direction: column; gap: 10px; }
.dlg-title { font-size: 15px; font-weight: 700; color: var(--tx1); }
.body { font-size: 13px; color: var(--tx1); }
.dlg-actions { display: flex; justify-content: flex-end; gap: 8px; margin-top: 6px; }
</style>
