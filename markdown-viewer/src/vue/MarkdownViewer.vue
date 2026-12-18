<script setup lang="ts">
import { onBeforeUnmount, onMounted, ref, watch } from 'vue';
import './styles/index.css';
import { useMarkdownViewer, type MarkdownViewerOptions } from './useMarkdownViewer';
import { createPptController } from './ppt';
import { resolveMessages } from '../core/i18n';
import { resolveMarkdownTheme, watchMarkdownTheme } from '../core/theme';
import type { PptPresenter } from '../core/markdown-ppt.js';

const props = withDefaults(defineProps<MarkdownViewerOptions>(), {
  content: '',
  html: '',
  theme: 'auto',
  locale: 'zh-CN',
  flowchartEditable: false,
  ppt: false,
});

const emit = defineEmits<{ ready: []; error: [unknown]; linkClick: [string] }>();

const body = ref<HTMLElement | null>(null);
const resolvedTheme = ref<'dark' | 'light'>(resolveMarkdownTheme(props.theme || 'auto'));
let stopThemeWatch: (() => void) | null = null;

watch(
  () => props.theme,
  (next) => {
    resolvedTheme.value = resolveMarkdownTheme(next || 'auto');
  },
);

useMarkdownViewer(body, () => ({
  content: props.content,
  html: props.html,
  filename: props.filename,
  theme: props.theme,
  locale: props.locale,
  messages: props.messages,
  sanitize: props.sanitize,
  assetSrc: props.assetSrc,
  extraStyleBlocks: props.extraStyleBlocks,
  sourcePos: props.sourcePos,
  preserveSourceAttrs: props.preserveSourceAttrs,
  frontmatter: props.frontmatter,
  fileDir: props.fileDir,
  pageStyleBlocks: props.pageStyleBlocks,
  flowchartEditable: props.flowchartEditable,
  ppt: props.ppt,
  readAsset: props.readAsset,
}));

let ppt: PptPresenter | null = null;

onMounted(() => {
  stopThemeWatch = watchMarkdownTheme(() => props.theme || 'auto', (next) => {
    resolvedTheme.value = next;
  });
  if (!props.ppt || !props.content) return;
  const messages = resolveMessages(props.locale || 'zh-CN', props.messages);
  ppt = createPptController({
    content: props.content,
    title: 'Markdown',
    filename: props.filename,
    demoPptDir: props.demoPptDir,
    locale: props.locale || 'zh-CN',
    messages,
    theme: 'dark',
    readAsset: props.readAsset,
    onError: (e) => emit('error', e),
  });
});

onBeforeUnmount(() => {
  stopThemeWatch?.();
  stopThemeWatch = null;
  ppt?.destroy();
  ppt = null;
});

function onClick(event: MouseEvent) {
  const target = (event.target as HTMLElement | null)?.closest('a[data-md-link]');
  if (!target) return;
  const rel = target.getAttribute('data-md-link');
  if (rel) emit('linkClick', rel);
}
</script>

<template>
  <div class="mdv" :data-mdv-theme="resolvedTheme" @click="onClick">
    <slot name="toolbar" />
    <div ref="body" class="mdv-body md-body" />
    <slot name="empty" />
  </div>
</template>
