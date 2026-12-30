<script setup lang="ts">
import { computed } from 'vue';

const props = withDefaults(defineProps<{
  open: boolean;
  current: string;
  latest: string;
  url: string;
  hasUpdate: boolean;
  checking: boolean;
  error: string;
  canUpgrade?: boolean;
  upgrading?: boolean;
  statusText?: string;
  upgradeError?: string;
  upgradeTip?: string;
  upgradeSource?: string;
  upgradeSourceUrl?: string;
}>(), {
  canUpgrade: true,
  upgrading: false,
  statusText: '',
  upgradeError: '',
  upgradeTip: '',
  upgradeSource: '',
  upgradeSourceUrl: '',
});
const emit = defineEmits<{
  (e: 'close'): void;
  (e: 'open-releases'): void;
  (e: 'upgrade'): void;
  (e: 'disable-check'): void;
}>();
function onUpgrade() {
  if (props.upgrading || !props.canUpgrade) return;
  emit('upgrade');
}

const statusClass = computed(() => ({
  checking: props.checking,
  new: !props.checking && !props.error && props.hasUpdate,
  err: !props.checking && !!props.error,
  ok: !props.checking && !props.error && !props.hasUpdate,
}));
</script>

<template>
  <transition name="fade">
    <div v-if="open" class="uc-mask" @click.self="emit('close')">
      <div class="uc-box" role="dialog" aria-modal="true">
        <div class="uc-head">
          <span class="uc-title">{{ $t('upgrade.check') }}</span>
          <button class="uc-x" @click="emit('close')">×</button>
        </div>
        <div class="uc-body">
          <div class="urow"><span class="uk">{{ $t('upgrade.current') }}</span><span class="uv">{{ current || '-' }}</span></div>
          <div class="urow"><span class="uk">{{ $t('upgrade.latest') }}</span><span class="uv">{{ latest || '-' }}</span></div>
          <div v-if="upgradeSource" class="urow">
            <span class="uk">{{ $t('upgrade.source') }}</span>
            <span class="uv">
              <template v-if="upgradeSource === 'local'">{{ $t('upgrade.source_local') }}</template>
              <template v-else-if="upgradeSource === 'server'">{{ $t('upgrade.source_server') }}</template>
              <template v-else>{{ $t('upgrade.source_remote') }}</template>
              <span v-if="upgradeSourceUrl" class="usrc">{{ upgradeSourceUrl }}</span>
            </span>
          </div>
          <div class="urow"><span class="uk">{{ $t('upgrade.releases_page') }}</span><a class="uv ulink" :href="url" target="_blank" rel="noopener">{{ url }}</a></div>
          <div class="ustatus" :class="statusClass">
            <template v-if="checking">{{ $t('upgrade.checking') }}</template>
            <template v-else-if="error">{{ $t('upgrade.failed_detail', { msg: error }) }}</template>
            <template v-else-if="hasUpdate">{{ $t('upgrade.new_found', { v: latest }) }}</template>
            <template v-else>{{ $t('upgrade.up_to_date') }}</template>
          </div>
          <div v-if="statusText || upgradeError" class="ustatus" :class="{ err: !!upgradeError }">
            {{ upgradeError || statusText }}
          </div>
        </div>
        <div class="uc-foot">
          <button class="uc-btn uc-disable" @click="emit('disable-check')">{{ $t('upgrade.no_auto_check') }}</button>
          <button class="uc-btn" @click="emit('close')">{{ $t('upgrade.later') }}</button>
          <button class="uc-btn" @click="emit('open-releases')">{{ $t('upgrade.go') }}</button>
          <button
            v-if="hasUpdate && !checking"
            class="uc-btn primary uc-upgrade"
            :disabled="upgrading || !canUpgrade"
            :title="!canUpgrade ? upgradeTip : ''"
            @click="onUpgrade"
          >{{ upgrading ? $t('upgrade.upgrading') : $t('upgrade.now') }}</button>
        </div>
      </div>
    </div>
  </transition>
</template>

<style scoped>
.uc-mask { position: fixed; inset: 0; background: rgba(0, 0, 0, .5); display: flex; align-items: center; justify-content: center; z-index: 3100; }
.uc-box { width: 460px; max-width: 92vw; background: var(--bg1); color: var(--tx1); border: 1px solid var(--bd); border-radius: 8px; box-shadow: 0 12px 32px rgba(0, 0, 0, .35); padding: 16px 20px 14px; }
.uc-head { display: flex; align-items: center; justify-content: space-between; margin-bottom: 12px; }
.uc-title { font-size: 15px; font-weight: 600; }
.uc-x { background: none; border: none; color: var(--tx3); font-size: 18px; cursor: pointer; }
.uc-body { display: flex; flex-direction: column; gap: 8px; }
.urow { display: flex; align-items: baseline; gap: 10px; font-size: 13px; }
.uk { color: var(--tx3); width: 92px; flex: none; }
.uv { color: var(--tx1); font-family: ui-monospace, Consolas, monospace; word-break: break-all; }
.usrc { display: block; margin-top: 2px; color: var(--tx3); font-size: 12px; }
.ulink { color: var(--ac2); text-decoration: none; }
.ulink:hover { text-decoration: underline; }
.ustatus { margin-top: 4px; padding: 7px 10px; border-radius: 6px; font-size: 12px; border: 1px solid var(--bd); background: var(--bg2); color: var(--tx2); }
.ustatus.ok { color: #2ecc71; border-color: color-mix(in srgb, #2ecc71 45%, transparent); }
.ustatus.new { color: var(--ac2); border-color: color-mix(in srgb, var(--ac2) 45%, transparent); }
.ustatus.err { color: var(--err); border-color: var(--err); }
.uc-foot { display: flex; justify-content: flex-end; gap: 10px; margin-top: 18px; }
.uc-btn { padding: 6px 16px; border-radius: 4px; border: 1px solid var(--bd); background: var(--bg2); color: var(--tx2); cursor: pointer; font-size: 13px; font-family: inherit; }
.uc-btn:hover { border-color: var(--ac2); color: var(--ac2); }
.uc-btn:disabled { opacity: .55; cursor: not-allowed; }
.uc-btn.primary { background: var(--ac); border-color: var(--ac); color: var(--onac); }
.uc-btn.primary:hover { filter: brightness(1.08); color: var(--onac); }
.uc-btn.uc-upgrade { padding: 10px 26px; font-size: 14px; font-weight: 700; letter-spacing: .5px; border-radius: 6px; background: #2f6feb; border-color: #2f6feb; color: #fff; box-shadow: 0 4px 14px rgba(47, 111, 235, .35); transition: filter .15s, box-shadow .15s, transform .15s; }
.uc-btn.uc-upgrade:hover:not(:disabled) { filter: brightness(1.08); color: #fff; border-color: #2f6feb; box-shadow: 0 6px 18px rgba(47, 111, 235, .45); transform: translateY(-1px); }
.uc-btn.uc-upgrade:active:not(:disabled) { transform: translateY(0); filter: brightness(.96); }
.uc-btn.uc-disable { margin-right: auto; border-color: transparent; background: transparent; color: var(--tx3); font-size: 11px; padding: 2px 4px; }
.uc-btn.uc-disable:hover { color: var(--tx2); border-color: transparent; text-decoration: underline; }
.fade-enter-active, .fade-leave-active { transition: opacity .18s ease; }
.fade-enter-from, .fade-leave-to { opacity: 0; }
</style>
