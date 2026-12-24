<script setup lang="ts">
import { computed } from 'vue';
import { t } from '../i18n';
import type { JobPromptDetail } from './jobPrompt';

const props = defineProps<{ detail: JobPromptDetail | null; loading?: boolean }>();

const steps = computed(() => {
  const list = props.detail?.steps || [];
  return list.filter((s) => s && String(s.prompt || '').trim());
});
const hasPrompt = computed(() => {
  const d = props.detail;
  if (!d) return false;
  return steps.value.length > 0 || !!String(d.prompt || '').trim();
});
const detailRows = computed(() => {
  const d = props.detail?.details || {};
  const rows: { key: string; label: string; value: string }[] = [];
  const push = (key: string, labelKey: string, value: unknown) => {
    const text = String(value ?? '').trim();
    if (text) rows.push({ key, label: t(labelKey), value: text });
  };
  push('type', 'jobs.prompt.field.type', d.type);
  push('workflowDir', 'jobs.prompt.field.workflow', d.subtaskDir || d.workflowDir);
  push('cwd', 'jobs.prompt.field.cwd', d.executedCwd || d.runCwd || d.cwd);
  push('us', 'jobs.prompt.field.us', d.us);
  push('docsDir', 'jobs.prompt.field.docs_dir', d.docsDir);
  push('codeDir', 'jobs.prompt.field.code_dir', d.codeDir);
  push('base', 'jobs.prompt.field.base', d.base);
  push('agent', 'jobs.prompt.field.agent', d.agent);
  push('command', 'jobs.prompt.field.command', d.command);
  return rows;
});
</script>

<template>
  <div class="job-prompt" data-section="job-prompt">
    <div class="jp-head">
      <span class="jp-title">{{ t('jobs.prompt.title') }}</span>
      <span v-if="loading" class="jp-muted">{{ t('jobs.prompt.loading') }}</span>
    </div>
    <div v-if="detailRows.length" class="jp-details">
      <div v-for="row in detailRows" :key="row.key" class="jp-row">
        <span class="jp-label">{{ row.label }}</span>
        <span class="jp-value" :title="row.value">{{ row.value }}</span>
      </div>
    </div>
    <div v-if="steps.length" class="jp-steps">
      <div v-for="(s, i) in steps" :key="`${s.index}|${i}`" class="jp-step">
        <div class="jp-step-head">
          <span class="jp-step-n">{{ t('jobs.prompt.step', { n: s.index + 1 }) }}</span>
          <span v-if="s.stage" class="jp-step-stage">{{ s.stage }}</span>
        </div>
        <pre class="jp-prompt">{{ s.prompt }}</pre>
      </div>
    </div>
    <pre v-else-if="detail?.prompt" class="jp-prompt">{{ detail.prompt }}</pre>
    <div v-if="detail?.context" class="jp-context">
      <div class="jp-subtitle">{{ t('jobs.prompt.context') }}</div>
      <pre class="jp-prompt">{{ detail.context }}</pre>
    </div>
    <div v-if="!loading && detail && !hasPrompt && !detail.context" class="jp-muted">{{ t('jobs.prompt.empty') }}</div>
  </div>
</template>

<style scoped>
.job-prompt { display: flex; flex-direction: column; gap: 8px; padding: 8px 0; border-top: 1px solid var(--bd, var(--border-color, #333)); }
.jp-head { display: flex; align-items: center; gap: 8px; }
.jp-title { font-weight: 700; font-size: 12px; color: var(--tx1, var(--tx)); }
.jp-muted { color: var(--tx5, var(--tx4)); font-size: 11px; }
.jp-details { display: flex; flex-direction: column; gap: 3px; }
.jp-row { display: flex; gap: 8px; font-size: 11px; line-height: 1.5; }
.jp-label { flex: none; min-width: 68px; color: var(--tx5, var(--tx4)); }
.jp-value { min-width: 0; color: var(--tx2, var(--tx)); word-break: break-all; }
.jp-steps { display: flex; flex-direction: column; gap: 8px; }
.jp-step { border: 1px solid var(--bd, var(--border-color, #333)); border-radius: 6px; padding: 6px 8px; background: var(--bg1, transparent); }
.jp-step-head { display: flex; gap: 8px; align-items: center; margin-bottom: 4px; }
.jp-step-n { font-size: 11px; font-weight: 700; color: var(--ac2); }
.jp-step-stage { font-size: 11px; color: var(--tx4); }
.jp-prompt { margin: 0; white-space: pre-wrap; word-break: break-word; font-family: ui-monospace, Consolas, monospace; font-size: 12px; line-height: 1.5; color: var(--tx2, var(--tx)); max-height: 40vh; overflow: auto; }
.jp-context { display: flex; flex-direction: column; gap: 4px; }
.jp-subtitle { font-size: 11px; font-weight: 600; color: var(--tx4); }
</style>
