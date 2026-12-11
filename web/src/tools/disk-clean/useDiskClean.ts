import { computed, onBeforeUnmount, ref } from 'vue';
import { defaultSelection, missingRiskyConfirmations, selectionTotals } from './selection';
import type { DiskCleanResult, DiskScan, DiskSettings, OpencodeScan, OpencodeCleanResult } from './types';

export type DiskPhase = 'idle' | 'scanning' | 'ready' | 'cleaning' | 'done' | 'error';

const LAST_KEY = 'devflow-disk-clean-last';
// 轮询间隔 / 视觉心跳 / 卡住判定阈值（可集中调）。
const POLL_MS = 500;
const TICK_MS = 1000;
const STALL_MS = 11_000;

const phase = ref<DiskPhase>('idle');
const error = ref('');
const scan = ref<DiskScan | null>(null);
const selected = ref<Set<string>>(new Set());
const confirmed = ref<Set<string>>(new Set());
const permanent = ref(false);
const settings = ref<DiskSettings>({ exclusions: { dirs: [], patterns: [] }, customDirs: [] });
const result = ref<DiskCleanResult | null>(null);
const history = ref<any[]>([]);
// OpenCode 数据清理（独立于文件类扫描/清理）
const opencodeDays = ref(60);
const opencodeScan = ref<OpencodeScan | null>(null);
const opencodeResult = ref<OpencodeCleanResult | null>(null);
const opencodeBusy = ref(false);
const opencodeError = ref('');
const nowTick = ref(Date.now());
let timer: ReturnType<typeof setTimeout> | null = null;
let tickTimer: ReturnType<typeof setInterval> | null = null;
let stopped = false;

function stopTick() {
  if (tickTimer) { clearInterval(tickTimer); tickTimer = null; }
}
function startTick() {
  if (tickTimer) return;
  nowTick.value = Date.now();
  tickTimer = setInterval(() => { nowTick.value = Date.now(); }, TICK_MS);
}

export function useDiskClean() {
  const busy = computed(() => phase.value === 'scanning' || phase.value === 'cleaning');
  const totals = computed(() => selectionTotals(scan.value?.categories || [], selected.value));
  const canClean = computed(() => phase.value === 'ready' && totals.value.count > 0);

  // —— 扫描进度（每秒刷新）——
  const totalCats = computed(() => scan.value?.categories?.length || 0);
  const doneCats = computed(() => (scan.value?.categories || []).filter((c) => c.status === 'done' || c.status === 'error').length);
  const progressPct = computed(() => (totalCats.value ? Math.floor((doneCats.value / totalCats.value) * 100) : 100));
  const elapsedSec = computed(() => {
    const s = scan.value?.startedAt;
    return s ? Math.max(0, Math.floor((nowTick.value - s) / 1000)) : 0;
  });
  const idleSec = computed(() => {
    const lp = scan.value?.lastProgressAt || scan.value?.startedAt;
    return lp ? Math.max(0, Math.floor((nowTick.value - lp) / 1000)) : 0;
  });
  const maybeStuck = computed(() => phase.value === 'scanning' && idleSec.value >= Math.floor(STALL_MS / 1000));

  function stopPolling() {
    stopped = true;
    if (timer) { clearTimeout(timer); timer = null; }
    stopTick();
  }
  onBeforeUnmount(() => { stopPolling(); });

  function saveLast() {
    try {
      if (scan.value) localStorage.setItem(LAST_KEY, JSON.stringify({ scanId: scan.value.id, selected: [...selected.value] }));
    } catch { /* ignore */ }
  }

  async function restoreLast(): Promise<boolean> {
    if (scan.value) return true;
    let cached: any = null;
    try { cached = JSON.parse(localStorage.getItem(LAST_KEY) || 'null'); } catch { cached = null; }
    if (!cached?.scanId) return false;
    try {
      const task = await api<DiskScan>(`/api/disk-clean/scan/${cached.scanId}`);
      const done = task.categories.every((c) => c.status === 'done' || c.status === 'error');
      if (!done) return false;
      scan.value = task;
      const ids = new Set<string>(Array.isArray(cached.selected) ? cached.selected : []);
      selected.value = new Set(task.categories.filter((c) => ids.has(c.id)).map((c) => c.id));
      confirmed.value = new Set();
      phase.value = 'ready';
      error.value = '';
      return true;
    } catch {
      try { localStorage.removeItem(LAST_KEY); } catch { /* ignore */ }
      return false;
    }
  }

  async function api<T>(url: string, init?: RequestInit): Promise<T> {
    const res = await fetch(url, { headers: { 'Content-Type': 'application/json' }, ...init });
    if (!res.ok) {
      const body = await res.json().catch(() => ({}));
      throw new Error(body.error || `HTTP ${res.status}`);
    }
    return res.json() as Promise<T>;
  }

  async function loadBasics() {
    const [overview, s, h] = await Promise.all([
      api<any>('/api/disk-clean/overview').catch(() => null),
      api<DiskSettings>('/api/disk-clean/settings').catch(() => settings.value),
      api<{ items: any[] }>('/api/disk-clean/history').catch(() => ({ items: [] })),
    ]);
    settings.value = s;
    history.value = h.items || [];
    return overview;
  }

  async function analyze() {
    if (busy.value) return;
    stopPolling();
    stopped = false;
    phase.value = 'scanning';
    error.value = '';
    result.value = null;
    startTick();
    try {
      const { scanId } = await api<{ scanId: string }>('/api/disk-clean/scan', { method: 'POST', body: '{}' });
      const poll = async () => {
        if (stopped) return;
        try {
          const task = await api<DiskScan>(`/api/disk-clean/scan/${scanId}`);
          const first = !scan.value || scan.value.id !== task.id;
          scan.value = task;
          if (first) {
            selected.value = defaultSelection(task.categories);
            confirmed.value = new Set();
          }
          const done = task.categories.filter((c) => c.status === 'done' || c.status === 'error');
          if (done.length === task.categories.length) { phase.value = 'ready'; stopTick(); saveLast(); return; }
        } catch (e: any) {
          if (String(e?.message || '') === 'scan_expired') { error.value = 'scan_expired'; phase.value = 'error'; stopTick(); return; }
          throw e;
        }
        timer = setTimeout(poll, POLL_MS);
      };
      await poll();
    } catch (e: any) {
      error.value = String(e?.message || e);
      phase.value = 'error';
      stopTick();
    }
  }

  // 取消扫描：调 cancel 接口终止 Worker，复位到可再次分析。
  async function cancelAnalyze() {
    const s = scan.value;
    stopPolling();
    phase.value = 'idle';
    error.value = '';
    scan.value = null;
    result.value = null;
    if (s?.id) {
      try { await api(`/api/disk-clean/scan/${s.id}/cancel`, { method: 'POST', body: '{}' }); } catch { /* ignore */ }
    }
  }

  function toggle(id: string) {
    const next = new Set(selected.value);
    if (next.has(id)) next.delete(id); else next.add(id);
    selected.value = next;
    saveLast();
  }

  function toggleConfirm(id: string) {
    const next = new Set(confirmed.value);
    if (next.has(id)) next.delete(id); else next.add(id);
    confirmed.value = next;
  }

  function blockedRisky(): string[] {
    return missingRiskyConfirmations(scan.value?.categories || [], selected.value, confirmed.value);
  }

  async function clean() {
    if (!scan.value || !canClean.value) return;
    const missing = blockedRisky();
    if (missing.length) { error.value = 'need_confirm'; return; }
    phase.value = 'cleaning';
    error.value = '';
    try {
      const { jobId } = await api<{ jobId: string }>('/api/disk-clean/clean', {
        method: 'POST',
        body: JSON.stringify({
          scanId: scan.value.id,
          categoryIds: [...selected.value],
          permanent: permanent.value,
          confirmed: [...confirmed.value],
        }),
      });
      const poll = async () => {
        if (stopped) return;
        const st = await api<DiskCleanResult>(`/api/disk-clean/clean/${jobId}`);
        result.value = st;
        if (st.status === 'running') { timer = setTimeout(poll, POLL_MS); return; }
        phase.value = 'done';
        saveLast();
      };
      await poll();
      history.value = (await api<{ items: any[] }>('/api/disk-clean/history').catch(() => ({ items: [] }))).items || [];
    } catch (e: any) {
      error.value = String(e?.message || e);
      phase.value = 'error';
    }
  }

  async function saveSettings(next: DiskSettings) {
    settings.value = await api<DiskSettings>('/api/disk-clean/settings', {
      method: 'PUT',
      body: JSON.stringify(next),
    });
    return settings.value;
  }

  async function scanOpencode() {
    opencodeBusy.value = true;
    opencodeError.value = '';
    try {
      const days = Number(opencodeDays.value) || 60;
      opencodeScan.value = await api<OpencodeScan>(`/api/disk-clean/opencode/scan?days=${encodeURIComponent(String(days))}`);
    } catch (e: any) {
      opencodeError.value = String(e?.message || e);
    } finally {
      opencodeBusy.value = false;
    }
  }

  async function killOpencode() {
    await api('/api/disk-clean/opencode/kill', { method: 'POST', body: '{}' });
  }

  // 清理 OpenCode 旧会话：默认先结束所有 opencode（避免 DB/WAL 被占用），再后台删库内旧会话并 VACUUM。
  async function cleanOpencode({ killFirst = true } = {}) {
    opencodeBusy.value = true;
    opencodeError.value = '';
    opencodeResult.value = { status: 'running' };
    try {
      if (killFirst) {
        try { await killOpencode(); } catch { /* 没有运行中的 opencode 也无妨 */ }
        await new Promise((r) => setTimeout(r, 1000));
      }
      const { jobId } = await api<{ jobId: string }>('/api/disk-clean/opencode/clean', {
        method: 'POST',
        body: JSON.stringify({ days: Number(opencodeDays.value) || 60, vacuum: true }),
      });
      const poll = async (): Promise<void> => {
        const st = await api<OpencodeCleanResult>(`/api/disk-clean/opencode/clean/${jobId}`);
        opencodeResult.value = st;
        if (st.status === 'running') { await new Promise((r) => setTimeout(r, 900)); return poll(); }
      };
      await poll();
      await scanOpencode();
    } catch (e: any) {
      opencodeError.value = String(e?.message || e);
      opencodeResult.value = { status: 'error', error: opencodeError.value };
    } finally {
      opencodeBusy.value = false;
    }
  }

  return {
    phase, error, scan, selected, confirmed, permanent, settings, result, history,
    busy, totals, canClean, loadBasics, analyze, toggle, toggleConfirm, blockedRisky, clean, saveSettings, restoreLast,
    // 进度（每秒刷新）
    nowTick, totalCats, doneCats, progressPct, elapsedSec, idleSec, maybeStuck, cancelAnalyze,
    // OpenCode 数据清理
    opencodeDays, opencodeScan, opencodeResult, opencodeBusy, opencodeError, scanOpencode, cleanOpencode,
  };
}
