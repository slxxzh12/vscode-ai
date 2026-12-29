import { ref } from 'vue';
import { t } from './i18n';

export interface SelfUpgradeStatus {
  state: 'idle' | 'downloading' | 'extracting' | 'restarting' | 'error' | 'waiting' | string;
  version?: string;
  downloaded?: number;
  total?: number;
  percent?: number;
  error?: string;
  code?: string;
  message?: string;
  targetDir?: string;
  supported?: boolean;
  reason?: string;
}

const status = ref<SelfUpgradeStatus>({ state: 'idle', percent: 0 });
const busy = ref(false);
const error = ref('');
const splash = ref(false);
let stopped = false;
let polling = false;

function sleep(ms: number) {
  return new Promise((r) => setTimeout(r, ms));
}

export function upgradeStatusText(s: SelfUpgradeStatus | null | undefined): string {
  if (!s || !s.state || s.state === 'idle') return '';
  if (s.state === 'downloading') {
    const pct = Number(s.percent || 0);
    return `${t('upgrade.downloading')}${pct ? ` ${pct}%` : ''}`;
  }
  if (s.state === 'extracting') return t('upgrade.extracting');
  if (s.state === 'restarting') return t('upgrade.restarting');
  if (s.state === 'waiting') return t('upgrade.waiting_new');
  if (s.state === 'error') return t('upgrade.upgrade_failed', { msg: s.error || s.message || '' });
  return '';
}

export async function refreshSelfUpgradeStatus(): Promise<SelfUpgradeStatus> {
  try {
    const r = await fetch('/api/upgrade/status');
    if (r.ok) {
      const d = await r.json();
      if (d && typeof d === 'object') {
        status.value = d as SelfUpgradeStatus;
        if (d.state === 'error' && !error.value) error.value = String(d.error || d.message || '');
      }
    }
  } catch { /* ignore */ }
  return status.value;
}

async function waitForNewVersion(latest: string) {
  status.value = { ...status.value, state: 'waiting' };
  const deadline = Date.now() + 90000;
  let sawDown = false;
  while (!stopped && Date.now() < deadline) {
    await sleep(600);
    try {
      const r = await fetch('/api/version', { cache: 'no-store' });
      if (r.ok) {
        const v = await r.json();
        const ver = String((v && v.version) || '');
        if (sawDown || !latest || ver === latest) {
          busy.value = false;
          try { location.reload(); } catch { /* ignore */ }
          return;
        }
      }
    } catch {
      sawDown = true;
    }
  }
  busy.value = false;
  if (!stopped) {
    error.value = t('upgrade.upgrade_failed', { msg: t('upgrade.waiting_new') });
    status.value = { ...status.value, state: 'error', error: error.value };
  }
}

async function pollUpgrade(latest: string) {
  const deadline = Date.now() + 10 * 60 * 1000;
  let misses = 0;
  while (!stopped && Date.now() < deadline) {
    await sleep(500);
    let st: SelfUpgradeStatus | null = null;
    try {
      const r = await fetch('/api/upgrade/status');
      if (r.ok) { st = (await r.json()) as SelfUpgradeStatus; misses = 0; }
      else misses += 1;
    } catch { /* old server may already be exiting */
      misses += 1;
    }
    if (st && typeof st === 'object') {
      status.value = st;
      if (st.state === 'error') {
        error.value = String(st.error || st.message || '');
        busy.value = false;
        return;
      }
      if (st.state === 'restarting') {
        await waitForNewVersion(latest);
        return;
      }
    } else if (misses >= 3) {
      // 旧服务在首次轮询前就已退出：直接进入等待新版本就绪
      await waitForNewVersion(latest);
      return;
    }
  }
  if (!stopped) {
    busy.value = false;
    error.value = t('upgrade.upgrade_failed', { msg: 'timeout' });
    status.value = { ...status.value, state: 'error', error: error.value };
  }
}

export function stopSelfUpgradePolling() {
  stopped = true;
  polling = false;
}

export async function resumeSelfUpgradeTracking(): Promise<void> {
  const st = await refreshSelfUpgradeStatus();
  const state = String(st?.state || '');
  if (state === 'downloading' || state === 'extracting' || state === 'restarting') {
    busy.value = true;
    stopped = false;
    if (!polling) {
      polling = true;
      void pollUpgrade(String(st?.version || '')).finally(() => { polling = false; });
    }
  }
}

export function dismissUpgradeSplash() {
  splash.value = false;
}

export async function startSelfUpgrade(): Promise<boolean> {
  if (busy.value) return false;
  error.value = '';
  stopped = false;
  busy.value = true;
  splash.value = false;
  try {
    const r = await fetch('/api/upgrade/start', { method: 'POST' });
    const d = await r.json().catch(() => ({}));
    if (!r.ok) {
      const msg = String((d && (d.message || d.error)) || 'upgrade failed');
      error.value = msg;
      status.value = { ...status.value, ...(d && typeof d === 'object' ? d : {}), state: 'error', error: msg };
      busy.value = false;
      return false;
    }
    status.value = d as SelfUpgradeStatus;
    if (status.value.state === 'error') {
      error.value = String(status.value.error || status.value.message || '');
      busy.value = false;
      return false;
    }
    if (!polling) {
      polling = true;
      void pollUpgrade(String(status.value.version || '')).finally(() => { polling = false; });
    }
    return true;
  } catch (e) {
    error.value = String((e && (e as Error).message) || e);
    status.value = { ...status.value, state: 'error', error: error.value };
    busy.value = false;
    return false;
  }
}

export function useSelfUpgrade() {
  return { status, busy, error, splash, startSelfUpgrade, refreshSelfUpgradeStatus, resumeSelfUpgradeTracking, stopSelfUpgradePolling, dismissUpgradeSplash };
}
