<script setup lang="ts">
import { requestProxyTab } from '../uiIntents';
</script>

<template>
  <div class="auth-hint" data-section="auth-hint">
    <span>{{ $t('auth.goto_hint') }}</span>
    <el-button size="small" type="primary" link data-action="open-auth" @click="requestProxyTab('auth')">
      {{ $t('auth.goto_tab') }}
    </el-button>
  </div>
</template>

<style scoped>
.auth-hint { display: flex; align-items: center; justify-content: space-between; gap: 10px; flex-wrap: wrap; border: 1px dashed var(--bd); border-radius: 6px; padding: 8px 12px; color: var(--tx4); font-size: 12px; background: var(--bg1); }
</style>
