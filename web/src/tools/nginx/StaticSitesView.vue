<script setup lang="ts">
import { computed, onMounted, onUnmounted, ref } from 'vue';
import { DEFAULT_STATIC_SITE_PREFIX } from '@devflow/shared';
import { t } from '../../i18n';
import { useNginx, emptyRule, type NginxRule } from './useNginx';
import StaticSiteCard from './StaticSiteCard.vue';

const api = useNginx();
const draft = ref<{ key: string; rule: NginxRule } | null>(null);
const highlightId = ref('');
let timer: ReturnType<typeof setInterval> | null = null;

const sites = computed(() => api.rules.value.filter((r) => !!r.staticDir || !!r.defaultStatic));

function nextPrefix(): string {
  const used = new Set(api.rules.value
    .filter((r) => !!r.staticDir || !!r.defaultStatic)
    .map((r) => String(r.sitePrefix || '').trim().replace(/\\/g, '/').replace(/^\/+|\/+$/g, '').toLowerCase())
    .filter(Boolean)
    .map((s) => `/${s}`));
  let n = 1;
  let prefix = DEFAULT_STATIC_SITE_PREFIX;
  while (used.has(prefix)) { n += 1; prefix = `${DEFAULT_STATIC_SITE_PREFIX}${n}`; }
  return prefix;
}

function newSite() {
  draft.value = {
    key: `static-${Date.now()}-${Math.random().toString(36).slice(2)}`,
    rule: { ...emptyRule(), name: t('static_site.default_name'), mode: 'path', listenPort: 0, sitePrefix: nextPrefix(), spaFallback: true },
  };
}
function onSaved(rule: NginxRule) {
  draft.value = null;
  highlightId.value = rule.id || '';
}
function clearDraft() { draft.value = null; }

onMounted(async () => {
  const wanted = new URLSearchParams(location.search).get('rule') || '';
  await api.load();
  if (!draft.value) newSite();
  if (wanted && sites.value.some((r) => r.id === wanted)) highlightId.value = wanted;
  timer = setInterval(() => { void api.load(); }, 2000);
});
onUnmounted(() => { if (timer) clearInterval(timer); });
</script>

<template>
  <div class="ssbody">
    <StaticSiteCard
      v-if="draft"
      :key="draft.key"
      :rule="draft.rule"
      :api="api"
      draft
      @saved="onSaved"
      @deleted="clearDraft"
    />

    <StaticSiteCard
      v-for="r in sites"
      :key="r.id"
      :rule="r"
      :api="api"
      :status="r.id ? api.status.value[r.id] : null"
      :highlight="highlightId === r.id"
    />

    <div v-if="!sites.length && !draft" class="ssempty">{{ $t('static_site.empty') }}</div>
  </div>
</template>

<style scoped>
.ssbody { display: flex; flex-direction: column; height: 100%; min-height: 0; gap: 10px; overflow: auto; padding: 4px 2px; box-sizing: border-box; }
.ssempty { padding: 12px; opacity: .6; }
</style>
