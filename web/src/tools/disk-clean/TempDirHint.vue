<script setup lang="ts">
import { ref } from 'vue';
import { t } from '../../i18n';

const paths = ['%USERPROFILE%\\.local', '%USERPROFILE%\\.local\\share'];
const copied = ref(false);

async function copyPrompt() {
  try {
    await navigator.clipboard.writeText(t('diskclean.temp_hint.prompt'));
    copied.value = true;
    setTimeout(() => { copied.value = false; }, 1500);
  } catch { /* 复制失败忽略 */ }
}
</script>

<template>
  <div class="tdh">
    <div class="tdh-head">
      <div class="tdh-title">{{ $t('diskclean.temp_hint.title') }}</div>
      <button class="tdh-btn" @click="copyPrompt">{{ copied ? $t('diskclean.temp_hint.copied') : $t('diskclean.temp_hint.copy') }}</button>
    </div>
    <div class="tdh-desc">{{ $t('diskclean.temp_hint.desc') }}</div>
    <div class="tdh-paths"><code v-for="p in paths" :key="p">{{ p }}</code></div>
    <div class="tdh-prompt">{{ $t('diskclean.temp_hint.prompt') }}</div>
  </div>
</template>

<style scoped>
.tdh { display: flex; flex-direction: column; gap: 10px; border: 1px solid var(--warn2); border-radius: 8px; padding: 14px 16px; background: color-mix(in srgb, var(--warn2) 8%, transparent); }
.tdh-head { display: flex; justify-content: space-between; align-items: center; gap: 10px; flex-wrap: wrap; }
.tdh-title { font-size: 15px; font-weight: 700; color: var(--warn2); }
.tdh-desc { font-size: 12px; color: var(--tx3); }
.tdh-paths { display: flex; flex-wrap: wrap; gap: 8px; }
.tdh-paths code { font-size: 12px; color: var(--tx2); background: var(--bg4); border: 1px solid var(--bd); border-radius: 4px; padding: 2px 6px; font-family: ui-monospace, Consolas, monospace; }
.tdh-prompt { font-size: 12px; color: var(--tx2); background: var(--bg2); border: 1px solid var(--bd); border-radius: 4px; padding: 8px; white-space: pre-wrap; line-height: 1.5; }
.tdh-btn { background: var(--bg4); color: var(--tx2); border: 1px solid var(--bd); border-radius: 4px; padding: 5px 12px; cursor: pointer; font-size: 12px; }
.tdh-btn:hover { border-color: var(--ac2); color: var(--ac2); }
</style>
