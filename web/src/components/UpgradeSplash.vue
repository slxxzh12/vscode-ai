<script setup lang="ts">
import { computed } from 'vue';
import VoidLogo from './VoidLogo.vue';
import { upgradeStatusText, type SelfUpgradeStatus } from '../useSelfUpgrade';
import { t } from '../i18n';

const props = withDefaults(defineProps<{
  status?: SelfUpgradeStatus;
  error?: string;
  version?: string;
}>(), {
  status: () => ({ state: 'idle', percent: 0 }),
  error: '',
  version: '',
});

const emit = defineEmits<{ (e: 'close'): void }>();

const R = 74;
const C = 2 * Math.PI * R;

const state = computed(() => String(props.status?.state || 'idle'));
const isError = computed(() => !!props.error || state.value === 'error');
const indeterminate = computed(() => ['extracting', 'restarting', 'waiting'].includes(state.value));
const percent = computed(() => {
  if (isError.value) return 0;
  if (indeterminate.value) return 100;
  const pct = Number(props.status?.percent || 0);
  return Number.isFinite(pct) ? Math.max(0, Math.min(100, Math.round(pct))) : 0;
});
const dashOffset = computed(() => C * (1 - percent.value / 100));
const statusText = computed(() => {
  if (props.error) return props.error;
  return upgradeStatusText(props.status);
});
const showPercent = computed(() => !isError.value && state.value === 'downloading');
</script>

<template>
  <div class="us-mask" role="status" aria-live="polite">
    <div class="us-stage">
      <div class="us-ring" :class="{ indeterminate, err: isError }">
        <svg class="us-svg" viewBox="0 0 168 168" aria-hidden="true">
          <circle class="us-track" cx="84" cy="84" :r="R" />
          <circle
            class="us-bar"
            cx="84"
            cy="84"
            :r="R"
            :stroke-dasharray="C"
            :stroke-dashoffset="dashOffset"
          />
        </svg>
        <div class="us-logo-wrap">
          <VoidLogo class="us-logo" />
          <span v-if="showPercent" class="us-pct">{{ percent }}%</span>
        </div>
      </div>
      <div v-if="version" class="us-version">{{ $t('upgrade.splash_version', { v: version }) }}</div>
      <div class="us-text" :class="{ err: isError }">{{ statusText }}</div>
      <el-button v-if="isError" class="us-close" plain round @click="emit('close')">{{ $t('upgrade.later') }}</el-button>
    </div>
  </div>
</template>

<style scoped>
.us-mask {
  position: fixed;
  inset: 0;
  z-index: 3200;
  display: flex;
  align-items: center;
  justify-content: center;
  background: var(--bg1);
  background: radial-gradient(circle at 50% 45%, color-mix(in srgb, var(--ac) 12%, transparent), transparent 55%), var(--bg1);
  color: var(--tx);
  font-family: "Segoe UI", "Microsoft YaHei", "PingFang SC", "Hiragino Sans GB", system-ui, sans-serif;
}
.us-stage { display: flex; flex-direction: column; align-items: center; gap: 14px; padding: 24px; text-align: center; }
.us-ring { position: relative; width: 168px; height: 168px; }
.us-svg { width: 100%; height: 100%; transform: rotate(-90deg); overflow: visible; }
.us-track { fill: none; stroke: var(--bd); stroke-width: 5; opacity: .7; }
.us-bar {
  fill: none;
  stroke: var(--ac2);
  stroke-width: 5;
  stroke-linecap: round;
  transition: stroke-dashoffset .35s ease;
  filter: drop-shadow(0 0 6px color-mix(in srgb, var(--ac2) 55%, transparent));
}
.us-ring.err .us-bar { stroke: var(--err); filter: drop-shadow(0 0 6px color-mix(in srgb, var(--err) 55%, transparent)); }
.us-ring.indeterminate .us-bar { stroke-dasharray: 120 345 !important; animation: us-spin 1.2s linear infinite; transform-origin: 84px 84px; }
@keyframes us-spin { from { transform: rotate(0deg); } to { transform: rotate(360deg); } }
.us-logo-wrap { position: absolute; inset: 0; display: flex; flex-direction: column; align-items: center; justify-content: center; gap: 6px; }
.us-logo { width: 88px; height: 88px; animation: us-pulse 1.8s ease-in-out infinite; }
@keyframes us-pulse { 0%, 100% { opacity: 1; transform: scale(1); } 50% { opacity: .82; transform: scale(.96); } }
.us-pct { font-size: 13px; font-weight: 700; color: var(--ac2); font-variant-numeric: tabular-nums; font-family: Consolas, monospace; }
.us-version { font-size: 15px; font-weight: 600; color: var(--tx1); }
.us-text { font-size: 13px; color: var(--tx3); max-width: 420px; line-height: 1.6; }
.us-text.err { color: var(--err); }
.us-close { margin-top: 4px; }
</style>
