<script setup lang="ts">
const props = withDefaults(defineProps<{
  open: boolean;
  current: string;
  latest: string;
  downloadUrl: string;
  canUpgrade?: boolean;
  upgrading?: boolean;
  statusText?: string;
  error?: string;
  upgradeTip?: string;
}>(), {
  canUpgrade: true,
  upgrading: false,
  statusText: '',
  error: '',
  upgradeTip: '',
});
const emit = defineEmits<{
  (e: 'go'): void;
  (e: 'close'): void;
  (e: 'skip'): void;
  (e: 'upgrade'): void;
  (e: 'snooze'): void;
}>();
function onUpgrade() {
  if (props.upgrading || !props.canUpgrade) return;
  emit('upgrade');
}
</script>

<template>
  <transition name="fade">
    <div v-if="open" class="ep-mask" @click.self="emit('close')">
      <div class="ep-box" role="dialog" aria-modal="true">
        <div class="ep-head"><span class="ep-ico">↑</span><span class="ep-title">{{ $t('upgrade.title') }}</span></div>
        <div class="ep-body">
          <div class="urow"><span class="uk">{{ $t('upgrade.current') }}</span><span class="uv">{{ current || '-' }}</span></div>
          <div class="urow"><span class="uk">{{ $t('upgrade.latest') }}</span><span class="uv">{{ latest || '-' }}</span></div>
          <div class="urow"><span class="uk">{{ $t('upgrade.download_url') }}</span>
            <a v-if="downloadUrl" class="uv ulink" :href="downloadUrl" target="_blank" rel="noopener">{{ downloadUrl }}</a>
            <span v-else class="uv">-</span>
          </div>
          <div v-if="statusText || error" class="ustatus" :class="{ err: !!error }">
            {{ error || statusText }}
          </div>
          <div v-else-if="upgrading" class="ustatus">{{ $t('upgrade.upgrading') }}</div>
        </div>
        <div class="ep-foot">
          <div class="upg-links">
            <button class="ep-btn upg-close" @click="emit('close')">{{ $t('upgrade.later') }}</button>
            <button class="ep-btn upg-skip" @click="emit('skip')">{{ $t('upgrade.skip') }}</button>
            <button class="ep-btn upg-snooze" @click="emit('snooze')">{{ $t('upgrade.snooze_15d') }}</button>
          </div>
          <div class="upg-actions">
            <button class="ep-btn upg-go" @click="emit('go')">{{ $t('upgrade.go') }}</button>
            <button
              class="ep-btn ep-primary upg-now"
              :disabled="upgrading || !canUpgrade"
              :title="!canUpgrade ? upgradeTip : ''"
              @click="onUpgrade"
            >{{ upgrading ? $t('upgrade.upgrading') : $t('upgrade.now') }}</button>
          </div>
        </div>
      </div>
    </div>
  </transition>
</template>

<style scoped>
.ep-mask { position: fixed; inset: 0; background: rgba(0, 0, 0, .5); display: flex; align-items: center; justify-content: center; z-index: 3100; }
.ep-box { width: 460px; max-width: 92vw; background: var(--bg1); border: 1px solid var(--bd); border-radius: 8px; box-shadow: 0 12px 32px rgba(0, 0, 0, .35); padding: 18px 20px 14px; }
.ep-head { display: flex; align-items: center; gap: 10px; margin-bottom: 12px; }
.ep-ico { width: 22px; height: 22px; flex: none; border-radius: 50%; display: inline-flex; align-items: center; justify-content: center; font-size: 13px; font-weight: 700; color: #fff; background: var(--ac); }
.ep-title { font-size: 15px; font-weight: 600; color: var(--tx1); }
.ep-body { display: flex; flex-direction: column; gap: 6px; }
.urow { display: flex; align-items: center; gap: 10px; font-size: 13px; }
.uk { color: var(--tx3); width: 84px; flex: none; }
.uv { color: var(--tx1); font-family: ui-monospace, Consolas, monospace; }
.ulink { color: var(--ac2); text-decoration: none; word-break: break-all; }
.ulink:hover { text-decoration: underline; }
.ustatus { margin-top: 4px; padding: 7px 10px; border-radius: 6px; font-size: 12px; border: 1px solid var(--bd); background: var(--bg2); color: var(--tx2); }
.ustatus.err { color: var(--err); border-color: var(--err); }
.ep-foot { display: flex; align-items: center; justify-content: space-between; gap: 10px; margin-top: 18px; flex-wrap: wrap; }
.upg-links { display: flex; align-items: center; gap: 10px; flex-wrap: wrap; }
.upg-actions { display: flex; align-items: center; gap: 10px; margin-left: auto; }
.ep-btn { padding: 6px 16px; border-radius: 4px; border: 1px solid var(--bd); background: var(--bg2); color: var(--tx2); cursor: pointer; font-size: 13px; font-family: inherit; }
.ep-btn:hover { border-color: var(--ac); color: var(--ac); }
.ep-btn:disabled { opacity: .55; cursor: not-allowed; }
.ep-primary { background: var(--ac); border-color: var(--ac); color: #fff; }
.upg-actions .upg-now { padding: 10px 26px; font-size: 14px; font-weight: 700; letter-spacing: .5px; border-radius: 6px; background: #2f6feb; border-color: #2f6feb; color: #fff; box-shadow: 0 4px 14px rgba(47, 111, 235, .35); transition: filter .15s, box-shadow .15s, transform .15s; }
.upg-actions .upg-now:hover:not(:disabled) { filter: brightness(1.08); color: #fff; border-color: #2f6feb; box-shadow: 0 6px 18px rgba(47, 111, 235, .45); transform: translateY(-1px); }
.upg-actions .upg-now:active:not(:disabled) { transform: translateY(0); filter: brightness(.96); }
.upg-actions .upg-go { padding: 6px 14px; font-size: 12px; }
.ep-primary:hover { filter: brightness(1.08); color: #fff; }
.upg-links .ep-btn { padding: 2px 4px; border-color: transparent; background: transparent; color: var(--tx3); font-size: 11px; }
.upg-links .upg-close { padding: 5px 12px; font-size: 12px; }
.upg-links .ep-btn:hover { color: var(--tx2); border-color: transparent; text-decoration: underline; }
.fade-enter-active, .fade-leave-active { transition: opacity .18s ease; }
.fade-enter-from, .fade-leave-to { opacity: 0; }
</style>
