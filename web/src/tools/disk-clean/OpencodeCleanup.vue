<script setup lang="ts">
import { ref } from 'vue';
import { formatBytes } from './selection';
import type { OpencodeScan, OpencodeCleanResult } from './types';

const days = ref(60);
const scan = ref<OpencodeScan | null>(null);
const busy = ref(false);
const error = ref('');
const result = ref<OpencodeCleanResult | null>(null);
const showConfirm = ref(false);

async function api<T>(url: string, init?: RequestInit): Promise<T> {
  const res = await fetch(url, { headers: { 'Content-Type': 'application/json' }, ...init });
  if (!res.ok) {
    const body = await res.json().catch(() => ({}));
    throw new Error((body as any).error || `HTTP ${res.status}`);
  }
  return res.json() as Promise<T>;
}

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

async function doScan() {
  busy.value = true;
  error.value = '';
  try {
    const d = Number(days.value) || 60;
    scan.value = await api<OpencodeScan>(`/api/disk-clean/opencode/scan?days=${encodeURIComponent(String(d))}`);
  } catch (e: any) {
    error.value = String(e?.message || e);
  } finally {
    busy.value = false;
  }
}

async function killOpencode() {
  await api('/api/disk-clean/opencode/kill', { method: 'POST', body: '{}' });
}

function openConfirm() {
  if (!scan.value?.totalOldSessions) return;
  showConfirm.value = true;
}

async function doClean() {
  showConfirm.value = false;
  busy.value = true;
  error.value = '';
  result.value = { status: 'running' };
  try {
    try { await killOpencode(); } catch { /* 没有运行中的 opencode 也无妨 */ }
    await sleep(1000);
    const { jobId } = await api<{ jobId: string }>('/api/disk-clean/opencode/clean', {
      method: 'POST',
      body: JSON.stringify({ days: Number(days.value) || 60, vacuum: true }),
    });
    const poll = async (): Promise<void> => {
      const st = await api<OpencodeCleanResult>(`/api/disk-clean/opencode/clean/${jobId}`);
      result.value = st;
      if (st.status === 'running') { await sleep(900); return poll(); }
    };
    await poll();
    await doScan();
  } catch (e: any) {
    error.value = String(e?.message || e);
    result.value = { status: 'error', error: error.value };
  } finally {
    busy.value = false;
  }
}
</script>

<template>
  <div class="oc">
    <div class="ochead">
      <div>
        <div class="octtl">{{ $t('diskclean.opencode_title') }}</div>
        <div class="ocdesc">{{ $t('diskclean.opencode_desc') }}</div>
      </div>
      <div class="ocactions">
        <label class="ocdays">
          {{ $t('diskclean.opencode_keep_days') }}
          <select v-model.number="days" class="ocsel">
            <option :value="30">{{ $t('diskclean.opencode.m1') }}</option>
            <option :value="60">{{ $t('diskclean.opencode.m2') }}</option>
            <option :value="90">{{ $t('diskclean.opencode.m3') }}</option>
            <option :value="180">{{ $t('diskclean.opencode.m6') }}</option>
            <option :value="365">{{ $t('diskclean.opencode.m12') }}</option>
          </select>
        </label>
        <button class="btn" :disabled="busy" @click="doScan">
          {{ busy ? $t('diskclean.opencode_working') : $t('diskclean.opencode_scan') }}
        </button>
        <button class="btn primary" :disabled="busy || !scan?.totalOldSessions" @click="openConfirm">
          {{ $t('diskclean.opencode_clean') }}
        </button>
      </div>
    </div>

    <div v-if="error" class="err">{{ error }}</div>

    <div v-if="scan" class="ocbody">
      <div class="ochint">
        {{ $t('diskclean.opencode_summary', {
          sessions: scan.totalOldSessions,
          db: formatBytes(scan.totalDbBytes),
          cache: formatBytes(scan.totalCacheBytes),
        }) }}
      </div>
      <div v-for="d in scan.dirs" :key="d.path" class="ocdir">
        <span class="ocpath" :title="d.path">{{ d.path }}</span>
        <span>{{ $t('diskclean.opencode_dir_sessions', { old: d.oldSessions ?? '-', total: d.sessions ?? '-' }) }}</span>
        <span>{{ formatBytes(d.dbBytes) }}</span>
      </div>
    </div>

    <div v-if="result" class="ochint">
      <template v-if="result.status === 'running'">{{ $t('diskclean.opencode_cleaning', { sessions: result.removedSessions || 0 }) }}</template>
      <template v-else-if="result.status === 'done'">{{ $t('diskclean.opencode_done', { sessions: result.removedSessions || 0, size: formatBytes(result.bytes || 0) }) }}</template>
      <template v-else-if="result.status === 'error'">{{ $t('diskclean.opencode_failed', { error: result.error || '' }) }}</template>
    </div>

    <div class="warnbox">{{ $t('diskclean.opencode_warn') }}</div>

    <div v-if="showConfirm" class="mask" @click.self="showConfirm = false">
      <div class="dlg">
        <div class="dlg-title">{{ $t('diskclean.opencode_confirm_title') }}</div>
        <div class="body">
          {{ $t('diskclean.opencode_confirm_body', { days, sessions: scan?.totalOldSessions || 0 }) }}
        </div>
        <div class="warnbox">{{ $t('diskclean.opencode_confirm_warn') }}</div>
        <div class="dlg-actions">
          <button class="btn" @click="showConfirm = false">{{ $t('diskclean.cancel') }}</button>
          <button class="btn primary" @click="doClean">{{ $t('diskclean.opencode_clean') }}</button>
        </div>
      </div>
    </div>
  </div>
</template>

<style scoped>
.oc { display: flex; flex-direction: column; gap: 10px; }
.ochead { display: flex; justify-content: space-between; gap: 12px; flex-wrap: wrap; align-items: flex-start; }
.octtl { font-size: 15px; font-weight: 700; color: var(--tx1); }
.ocdesc { font-size: 12px; color: var(--tx3); margin-top: 4px; }
.ocactions { display: flex; gap: 8px; align-items: center; flex-wrap: wrap; }
.ocdays { font-size: 12px; color: var(--tx2); display: flex; gap: 6px; align-items: center; }
.ocsel { background: var(--bg2); color: var(--tx1); border: 1px solid var(--bd); border-radius: 4px; padding: 6px 8px; font-size: 12px; }
.btn { background: var(--bg4); color: var(--tx2); border: 1px solid var(--bd); border-radius: 4px; padding: 6px 14px; cursor: pointer; font-size: 13px; }
.btn:hover:not(:disabled) { border-color: var(--ac2); color: var(--ac2); }
.btn.primary { background: var(--ac); border-color: var(--ac); color: var(--onac); font-weight: 600; }
.btn:disabled { opacity: .5; cursor: default; }
.err { color: var(--err); font-size: 12px; }
.ocbody { display: flex; flex-direction: column; gap: 4px; }
.ochint { font-size: 12px; color: var(--tx2); }
.ocdir { display: grid; grid-template-columns: 1fr auto auto; gap: 10px; font-size: 12px; color: var(--tx3); }
.ocpath { overflow: hidden; text-overflow: ellipsis; white-space: nowrap; font-family: ui-monospace, Consolas, monospace; }
.warnbox { font-size: 12px; color: var(--warn2); border: 1px solid var(--warn2); border-radius: 4px; padding: 6px 8px; }
.mask { position: fixed; inset: 0; background: rgba(0,0,0,.45); display: flex; align-items: center; justify-content: center; z-index: 50; }
.dlg { width: min(560px, 92vw); max-height: 86vh; overflow: auto; background: var(--bg1); border: 1px solid var(--bd); border-radius: 8px; padding: 16px; display: flex; flex-direction: column; gap: 10px; }
.dlg-title { font-size: 15px; font-weight: 700; color: var(--tx1); }
.body { font-size: 13px; color: var(--tx1); }
.dlg-actions { display: flex; justify-content: flex-end; gap: 8px; margin-top: 6px; }
</style>
