<script setup lang="ts">
import { computed, ref, watch } from 'vue';
import { t } from '../i18n';
import {
  VERIFY_COMMANDS, loadVerifyReport, verifyReportUrl,
  type VerifyAcceptanceStatus, type VerifyReport,
} from './verifyReport';

const props = defineProps<{ jobId: string; us?: string }>();

const report = ref<VerifyReport | null>(null);
const loading = ref(false);

async function refresh() {
  if (!props.jobId) { report.value = null; return; }
  loading.value = true;
  try { report.value = await loadVerifyReport(props.jobId, props.us); }
  finally { loading.value = false; }
}

watch(() => [props.jobId, props.us], () => { void refresh(); }, { immediate: true });

const rows = computed(() => {
  const cmds = report.value?.commands || {};
  return VERIFY_COMMANDS.filter((name) => cmds[name]).map((name) => ({ name, ...cmds[name] }));
});
const changed = computed(() => report.value?.changedFiles || []);
const badgeClass = computed(() => (report.value?.result === 'fail' ? 'fail' : 'pass'));

function statusKey(status: VerifyAcceptanceStatus): string {
  return status === 'n/a' ? 'na' : status;
}
function statusText(status: VerifyAcceptanceStatus): string {
  return t(`pipeline.verify.status.${statusKey(status)}`);
}
function shortCommit(v: string | null): string {
  return v ? v.slice(0, 7) : '—';
}
</script>

<template>
  <section class="verify-panel">
    <header class="vp-head">
      <span class="vp-title">{{ $t('pipeline.verify.title') }}</span>
      <span v-if="report" class="vp-badge" :class="badgeClass">
        {{ report.result === 'pass' ? $t('pipeline.verify.pass') : $t('pipeline.verify.fail') }}
      </span>
      <span v-if="report" class="vp-links">
        <a :href="verifyReportUrl(jobId, us, '')" target="_blank" rel="noopener">{{ $t('pipeline.verify.download.json') }}</a>
        <a :href="verifyReportUrl(jobId, us, '.md')" target="_blank" rel="noopener">{{ $t('pipeline.verify.download.md') }}</a>
      </span>
    </header>

    <div v-if="loading" class="vp-empty">{{ $t('pipeline.verify.loading') }}</div>
    <div v-else-if="!report" class="vp-empty">{{ $t('pipeline.verify.none') }}</div>
    <template v-else>
      <div class="vp-meta">
        <span>{{ $t('pipeline.verify.branch') }}: <code>{{ report.branch || '—' }}</code></span>
        <span>{{ $t('pipeline.verify.commit') }}: <code>{{ shortCommit(report.commit) }}</code></span>
        <span>{{ $t('pipeline.verify.base') }}: <code>{{ report.base || '—' }}</code></span>
        <span>{{ $t('pipeline.verify.generated') }}: {{ report.generatedAt }}</span>
      </div>
      <div v-if="report.error" class="vp-error">{{ $t('pipeline.verify.error') }}: {{ report.error }}</div>

      <div class="vp-section">
        <div class="vp-sub">{{ $t('pipeline.verify.commands') }}</div>
        <div class="vp-scroll">
          <table class="vp-table">
            <thead>
              <tr>
                <th>{{ $t('pipeline.verify.col.command') }}</th>
                <th>{{ $t('pipeline.verify.col.exit') }}</th>
                <th>{{ $t('pipeline.verify.col.timedout') }}</th>
                <th>{{ $t('pipeline.verify.col.result') }}</th>
              </tr>
            </thead>
            <tbody>
              <tr v-for="c in rows" :key="c.name">
                <td><code>{{ c.name }}</code></td>
                <td>{{ c.exitCode == null ? '—' : c.exitCode }}</td>
                <td>{{ c.timedOut ? $t('pipeline.verify.yes') : $t('pipeline.verify.no') }}</td>
                <td :class="c.ok ? 'ok' : 'bad'">{{ c.ok ? '✔' : '✘' }}</td>
              </tr>
            </tbody>
          </table>
        </div>
      </div>

      <div class="vp-section">
        <div class="vp-sub">{{ $t('pipeline.verify.acceptance') }}</div>
        <div class="vp-scroll">
          <table class="vp-table">
            <thead>
              <tr>
                <th>{{ $t('pipeline.verify.col.id') }}</th>
                <th>{{ $t('pipeline.verify.col.item') }}</th>
                <th>{{ $t('pipeline.verify.col.status') }}</th>
                <th>{{ $t('pipeline.verify.col.note') }}</th>
              </tr>
            </thead>
            <tbody>
              <tr v-for="a in report.acceptance" :key="a.id">
                <td><code>{{ a.id }}</code></td>
                <td>{{ a.text }}</td>
                <td :class="statusKey(a.status)">{{ statusText(a.status) }}</td>
                <td>{{ a.note || '—' }}</td>
              </tr>
            </tbody>
          </table>
        </div>
      </div>

      <div class="vp-section">
        <details>
          <summary class="vp-sub">{{ $t('pipeline.verify.changed') }} ({{ changed.length }})</summary>
          <ul class="vp-files">
            <li v-for="f in changed" :key="f"><code>{{ f }}</code></li>
            <li v-if="!changed.length" class="vp-empty">—</li>
          </ul>
        </details>
      </div>
    </template>
  </section>
</template>

<style scoped>
.verify-panel { border: 1px solid var(--bd); border-radius: 6px; padding: 8px 10px; margin: 8px 0; background: var(--bg1); font-size: 12px; }
.vp-head { display: flex; align-items: center; gap: 8px; flex-wrap: wrap; }
.vp-title { font-weight: 600; color: var(--tx1); }
.vp-badge { padding: 1px 8px; border-radius: 10px; font-size: 11px; color: #fff; }
.vp-badge.pass { background: #3fb950; }
.vp-badge.fail { background: #e5534b; }
.vp-links { margin-left: auto; display: flex; gap: 10px; }
.vp-links a { color: var(--ac2); }
.vp-meta { display: flex; gap: 12px; flex-wrap: wrap; margin: 6px 0; color: var(--tx5); }
.vp-meta code, .vp-table code { font-family: ui-monospace, Consolas, monospace; }
.vp-error { color: var(--err, #e5534b); margin: 4px 0; }
.vp-section { margin-top: 6px; }
.vp-sub { color: var(--tx4); font-size: 11px; margin-bottom: 4px; }
.vp-scroll { overflow-x: auto; }
.vp-table { width: 100%; border-collapse: collapse; }
.vp-table th, .vp-table td { text-align: left; padding: 3px 8px; border-bottom: 1px solid var(--bd); white-space: nowrap; }
.vp-table th { color: var(--tx5); font-weight: 500; }
.vp-table td.ok { color: #3fb950; }
.vp-table td.bad, .vp-table td.fail { color: #e5534b; }
.vp-table td.pass { color: #3fb950; }
.vp-table td.na { color: var(--tx5); }
.vp-table td.unknown { color: #d29922; }
.vp-files { margin: 4px 0 0; padding-left: 16px; max-height: 220px; overflow: auto; }
.vp-empty { color: var(--tx5); padding: 6px 0; }
</style>
