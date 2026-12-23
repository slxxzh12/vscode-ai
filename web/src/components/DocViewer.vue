<script setup lang="ts">
import { ref, watch, computed, nextTick, onMounted, onBeforeUnmount } from 'vue';
import { EditorView, basicSetup } from 'codemirror';
import { Decoration, type DecorationSet } from '@codemirror/view';
import { EditorState, StateEffect, StateField, Transaction } from '@codemirror/state';
import { undo, redo, historyField } from '@codemirror/commands';
import { cmLangFor } from '../cmLang';
import '@devflow/markdown-viewer/style.css';
import { useProjects, type FileMeta } from '../useProjects';
import type { DocSource, DocReadResult } from '../tools/doc/docSource';
import { t, locale } from '../i18n';
import { isMarkdownFile, renderMarkdown, printMarkdown, collectAssetRefs } from '../markdown';
import { type DocViewMode, scopeKeyOf, getRememberedMode, rememberMode } from './docViewMode';
import { enhanceMarkdown, disposeMarkdown } from '../markdown-enhance';
import { useDocSync } from '../md-sync/useDocSync';
import { readScrollState, saveScrollState } from '../md-sync/scrollMemory';
import { readEditorHistory, saveEditorHistory } from '../md-sync/editorHistory';
import { editableBlockFromSelection } from '../md-sync/inlineSourceMap';
import { createInlineEditHistory } from '../md-sync/inlineEditHistory';
import { serializeEditableBlock } from '../md-sync/inlinePageEdit';
import { makeReadAsset } from '../markdownAssets';
import { buildMarkdownDeck, type MarkdownSlide } from '../markdownSlides';
import { buildCoverHtml } from '@devflow/shared/markdown-cover';
import { attachCoverFx } from '@devflow/shared/markdown-cover-fx';
import { extractStyleBlocks, type MarkdownStyleBlock } from '@devflow/shared/markdown-css';
import { replaceMermaidBlock } from '@devflow/shared/markdown-flowchart-model';
import { createPptPresenter, type PptPresenter } from '@devflow/shared/markdown-ppt';
import { exportPptx, pptFileName } from '@devflow/shared/markdown-ppt-export';
import { captureViewportPng, pptBackground } from '../snapshot';
import { parseCurlCommands } from '../curl';
import CurlView from './CurlView.vue';
import CodeEditor from './CodeEditor.vue';
import YamlView from './YamlView.vue';
import Base64Panel from './Base64Panel.vue';
import CsvTable from './CsvTable.vue';
import { diffText, type DiffRow } from '../diff';
import { sortText, dedupText, type SortMode } from '../textTools';
import { formatExtFor, formatText, looksLikeJson } from '../formatText';
import { detectTextLang, extForLang } from '../textLang';
import { copyText } from '../clipboard';
import type { TreeItem } from '@devflow/shared';

const props = defineProps<{ source: DocSource; path: string; name: string; detailToken?: number; detailPath?: string; locateToken?: number; locatePath?: string; locateLine?: number; locateQuery?: string; locateCaseSensitive?: boolean; interceptLinks?: boolean }>();
const emit = defineEmits<{ (e: 'open-link', rel: string): void }>();

// Markdown 里的相对链接交给上层（项目/本地目录）在应用内打开，而不是跳到 /api/raw 或 404
function onMdBodyClick(ev: MouseEvent) {
  if (inlineEdit) {
    if ((ev.target as HTMLElement | null)?.closest?.('a[href], a[data-md-link]')) ev.preventDefault();
    return;
  }
  if (!props.interceptLinks) return;
  if (ev.defaultPrevented || ev.button !== 0 || ev.metaKey || ev.ctrlKey || ev.shiftKey || ev.altKey) return;
  const a = (ev.target as HTMLElement | null)?.closest?.('a[data-md-link]') as HTMLAnchorElement | null;
  const rel = a?.getAttribute('data-md-link') || '';
  if (!rel) return;
  ev.preventDefault();
  emit('open-link', rel);
}

// 搜索命中高亮：黄色背景标出文件中所有命中关键词（由点击搜索结果触发）。
const setLocateHighlight = StateEffect.define<{ from: number; to: number }[]>();
const locateHitMark = Decoration.mark({ class: 'df-locate-hit' });
const locateHighlightField = StateField.define<DecorationSet>({
  create: () => Decoration.none,
  update(deco, tr) {
    deco = deco.map(tr.changes);
    for (const e of tr.effects) {
      if (e.is(setLocateHighlight)) {
        deco = e.value.length
          ? Decoration.set(e.value.map((r) => locateHitMark.range(r.from, r.to)), true)
          : Decoration.none;
      }
    }
    return deco;
  },
  provide: (f) => EditorView.decorations.from(f),
});
// 压缩（/api/format）与来源无关，直接调用；其余读写/树/详情等一律走注入的 DocSource。
const { format } = useProjects();

// 能力（DocSource 未提供的方法）→ 隐藏对应 UI
const capList = computed(() => !!props.source.list);
const capMeta = computed(() => !!props.source.meta);
const capReveal = computed(() => !!props.source.reveal);
const capPickExternal = computed(() => !!props.source.pickExternal);

const IMG = new Set(['png', 'jpg', 'jpeg', 'gif', 'webp', 'bmp', 'svg', 'ico']);
const ext = computed(() => {
  const i = props.name.lastIndexOf('.');
  return i >= 0 ? props.name.slice(i + 1).toLowerCase() : '';
});
const kind = computed<'image' | 'pdf' | 'text'>(() => {
  if (IMG.has(ext.value)) return 'image';
  if (ext.value === 'pdf') return 'pdf';
  return 'text';
});
const isMd = computed(() => isMarkdownFile(props.name));
const isHtmlFile = computed(() => ['html', 'htm'].includes(ext.value));
const hasPreviewToggle = computed(() => isMd.value || isHtmlFile.value);
const textExt = computed(() => (['txt', 'text'].includes(ext.value) ? extForLang(detectTextLang(raw.value) || 'js') : ''));
const effectiveExt = computed(() => textExt.value || ext.value);
const canMinify = computed(() => kind.value === 'text'
  && (['js', 'mjs', 'cjs', 'jsx', 'json'].includes(effectiveExt.value) || looksLikeJson(raw.value)));
const canSort = computed(() => kind.value === 'text' && status.value === 'ok' && !isBinary.value);
const canB64 = computed(() => kind.value === 'text' && status.value === 'ok' && showEditor.value && !isBinary.value);
const RUN_EXT = new Set(['bat', 'cmd', 'ps1', 'sh']);
const canRun = computed(() => RUN_EXT.has(ext.value) && kind.value === 'text' && status.value === 'ok' && !!props.source.run);
const canCurl = computed(() => kind.value === 'text' && status.value === 'ok' && /\bcurl\b/.test(raw.value || ''));
const isYaml = computed(() => ['yml', 'yaml'].includes(ext.value));
const isCurlFile = computed(() => ['http', 'rest', 'curl'].includes(ext.value));
const isCsv = computed(() => ext.value === 'csv');
type ViewMode = DocViewMode;
function defaultMode(): ViewMode {
  if (isCsv.value) return 'table';
  if (isMarkdownFile(props.name) || isHtmlFile.value) return 'preview';
  if (isCurlFile.value) return 'curl';
  return 'code';
}
// 切页签时沿用该来源上次的视图模式（尤其：原来是分栏则保持分栏，不收拢）。
function initialMode(): ViewMode {
  const saved = getRememberedMode(scopeKeyOf(props.source));
  if (saved) {
    if (saved === 'split' && isMd.value) return 'split';
    if (saved === 'preview' && (isMd.value || isHtmlFile.value)) return 'preview';
    if (saved === 'visual' && isYaml.value) return 'visual';
    if (saved === 'curl' && isCurlFile.value) return 'curl';
    if (saved === 'table' && isCsv.value) return 'table';
    if (saved === 'code') return 'code';
  }
  return defaultMode();
}
const viewMode = ref<ViewMode>(initialMode());
const showEditor = computed(() => kind.value === 'text' && (viewMode.value === 'code' || viewMode.value === 'split'));

const status = ref<'loading' | 'ok' | 'error'>('loading');
const errMsg = ref('');
const raw = ref('');
const size = ref(0);
const fileAbs = ref('');
const fileMtime = ref(0);
const mdHtml = ref('');
const mdErr = ref('');
const mdBodyRef = ref<HTMLDivElement | null>(null);
let previewSeq = 0;

// —— PPT 模式：DOM / 翻页 / 全屏统一由 shared/markdown-ppt 提供 ——
const pptOpen = ref(false);
const demoPptDir = ref('');
async function loadDemoPptDir() {
  try {
    const r = await fetch('/api/nginx/rules');
    if (!r.ok) return;
    const j: any = await r.json();
    demoPptDir.value = String(j?.site?.defaultStaticDir || '').trim();
    if (demoPptDir.value && pptOpen.value) ppt?.refresh();
  } catch { /* ignore */ }
}
// 有 Mermaid/图表时先隐藏，增强完成再显示，避免原始代码闪烁与尺寸跳变
const previewPending = ref(false);
let ppt: PptPresenter | null = null;
function hasMermaidFence(text: string) {
  return /^[ \t]*(?:```|~~~)\s*mermaid\b/im.test(text || '');
}

// —— 编辑 / 自动保存 ——
const editorHost = ref<HTMLDivElement | null>(null);
let view: EditorView | null = null;
let saveTimer: ReturnType<typeof setTimeout> | null = null;
let saveChain: Promise<void> = Promise.resolve();
const dirty = ref(false);
const saveState = ref<'idle' | 'saving' | 'saved' | 'error'>('idle');
const saveMsg = ref('');
let disposed = false;

function scrollKeyOf(source: DocSource, path: string) {
  return `${source.kind}:${source.scopeId || ''}:${path}`;
}
const scrollKey = computed(() => scrollKeyOf(props.source, props.path));
let restorePreviewPending = false;
function savePreviewScroll() {
  const el = mdScrollRef.value;
  if (!el) return;
  saveScrollState(scrollKey.value, { previewTop: el.scrollTop });
}
function saveEditorScroll() {
  const el = view?.scrollDOM;
  if (!el) return;
  saveScrollState(scrollKey.value, { editorTop: el.scrollTop });
}
function persistScrollNow() {
  savePreviewScroll();
  saveEditorScroll();
}
function restorePreviewScroll() {
  const scroller = mdScrollRef.value;
  if (!scroller) return;
  restorePreviewPending = false;
  const top = readScrollState(scrollKey.value).previewTop;
  scroller.scrollTop = top;
  if (top > 0) {
    requestAnimationFrame(() => {
      if (!disposed && mdScrollRef.value === scroller) scroller.scrollTop = top;
    });
  }
}

// —— 分栏编辑：预览 + 源码并排，双向联动 ——
const mdScrollRef = ref<HTMLDivElement | null>(null);
const bodyRef = ref<HTMLDivElement | null>(null);
const splitRatio = ref(0.5);
const syncAutoScroll = ref(true);
let splitDragging = false;
let splitPreviewTimer: ReturnType<typeof setTimeout> | null = null;
let historySaveTimer: ReturnType<typeof setTimeout> | null = null;
function saveCurrentEditorState() {
  if (historySaveTimer) { clearTimeout(historySaveTimer); historySaveTimer = null; }
  if (!view) return;
  try {
    const json = view.state.toJSON({ history: historyField }) as unknown as { doc: string; selection?: unknown; history?: unknown };
    saveEditorHistory(scrollKey.value, json);
  } catch { /* 序列化失败仅丢失本次撤销历史 */ }
}
function scheduleSaveEditorState() {
  if (historySaveTimer) clearTimeout(historySaveTimer);
  historySaveTimer = setTimeout(() => {
    historySaveTimer = null;
    if (!view) return;
    try {
      const json = view.state.toJSON({ history: historyField }) as unknown as { doc: string; selection?: unknown; history?: unknown };
      saveEditorHistory(scrollKey.value, json);
    } catch { /* ignore */ }
  }, 300);
}
const docSync = useDocSync({
  preview: () => mdScrollRef.value,
  view: () => view,
  active: () => viewMode.value === 'split',
  autoScroll: syncAutoScroll,
});

// —— Markdown 预览原地编辑：选中文字后所在块直接可编辑（不弹浮层） ——
interface InlineBlockEdit {
  el: HTMLElement;
  from: number;
  to: number;
  source: string;
  originalHtml: string;
  onBlur: () => void;
}
let inlineEdit: InlineBlockEdit | null = null;
const inlineHistory = createInlineEditHistory();
let inlineEditSuppressBlur = false;

function finishInlineEdit(commit: boolean) {
  const cur = inlineEdit;
  if (!cur) return;
  inlineEdit = null;
  inlineEditSuppressBlur = true;
  const el = cur.el;
  el.removeEventListener('blur', cur.onBlur);
  el.removeAttribute('contenteditable');
  el.removeAttribute('spellcheck');
  el.classList.remove('md-inline-edit-active');
  let next: string | null = null;
  let htmlChanged = false;
  if (commit) {
    htmlChanged = el.innerHTML !== cur.originalHtml;
    if (htmlChanged) next = serializeEditableBlock(el, cur.source);
  } else {
    el.innerHTML = cur.originalHtml;
  }
  inlineEditSuppressBlur = false;
  if (commit && htmlChanged) {
    if (next !== null && next !== cur.source) replaceSourceRange(cur.from, cur.to, next, true);
    else void rerenderPreviewPreservingScroll();
  }
}

function commitInlineEdit() {
  finishInlineEdit(true);
}

function cancelInlineEdit() {
  finishInlineEdit(false);
}

function startInlineEditForSelection() {
  if (disposed || inlineEdit) return;
  if (viewMode.value !== 'preview' || !isMd.value || status.value !== 'ok' || isBinary.value || pptOpen.value || mdErr.value) return;
  const root = mdBodyRef.value;
  if (!root) return;
  const sel = window.getSelection();
  if (!sel || sel.rangeCount === 0) return;
  const block = editableBlockFromSelection(root, raw.value, sel);
  if (!block) return;
  const { element, from, to, source } = block;
  const saved = sel.getRangeAt(0).cloneRange();
  const originalHtml = element.innerHTML;
  const onBlur = () => {
    if (inlineEditSuppressBlur) return;
    if (inlineEdit && inlineEdit.el === element) finishInlineEdit(true);
  };
  element.setAttribute('contenteditable', 'true');
  element.setAttribute('spellcheck', 'false');
  element.classList.add('md-inline-edit-active');
  inlineEdit = { el: element, from, to, source, originalHtml, onBlur };
  element.addEventListener('blur', onBlur);
  try { element.focus({ preventScroll: true }); } catch { element.focus(); }
  const cur = window.getSelection();
  if (cur) {
    try { cur.removeAllRanges(); cur.addRange(saved); } catch { /* ignore */ }
  }
}

function onMdPreviewMouseUp(ev: MouseEvent) {
  if (inlineEdit) return;
  const target = ev.target as HTMLElement | null;
  if (target?.closest('a[href], a[data-md-link], button, input, select, textarea')) return;
  startInlineEditForSelection();
}

function onMdPreviewKeyUp(e: KeyboardEvent) {
  if (!e.shiftKey && !e.key.startsWith('Arrow')) return;
  if (inlineEdit) return;
  const sel = window.getSelection();
  if (!sel || sel.rangeCount === 0 || sel.isCollapsed) return;
  startInlineEditForSelection();
}

function onMdPreviewKeyDown(e: KeyboardEvent) {
  const cur = inlineEdit;
  if (!cur) return;
  const target = e.target as Node | null;
  if (!target || !cur.el.contains(target)) return;
  if (e.key === 'Escape') {
    e.preventDefault();
    e.stopPropagation();
    cancelInlineEdit();
    return;
  }
  if (e.key === 'Enter') {
    const tag = cur.el.tagName.toUpperCase();
    const inTable = tag === 'TD' || tag === 'TH' || !!cur.el.closest('td, th, .el-table, table');
    if (e.shiftKey && !inTable && !/^H[1-6]$/.test(tag)) {
      e.preventDefault();
      try { document.execCommand('insertLineBreak'); } catch { /* ignore */ }
      return;
    }
    e.preventDefault();
    e.stopPropagation();
    commitInlineEdit();
  }
}

async function rerenderPreviewPreservingScroll() {
  const scroller = mdScrollRef.value;
  const top = scroller ? scroller.scrollTop : 0;
  await applyPreview();
  await nextTick();
  if (!disposed && mdScrollRef.value) mdScrollRef.value.scrollTop = top;
}

function applyHistoryText(next: string) {
  if (next === raw.value) return;
  cancelInlineEdit();
  const current = raw.value;
  if (view && view.state.doc.toString() === current) {
    view.dispatch({
      changes: { from: 0, to: view.state.doc.length, insert: next },
      annotations: Transaction.addToHistory.of(false),
    });
  } else {
    raw.value = next;
    scheduleSave();
  }
  void rerenderPreviewPreservingScroll();
}

function replaceSourceRange(from: number, to: number, insert: string, record: boolean) {
  if (inlineEdit) cancelInlineEdit();
  const current = raw.value;
  if (from < 0 || to > current.length || from > to) return false;
  if (current.slice(from, to) === insert) return false;
  const before = current.slice(from, to);
  if (view && view.state.doc.toString() === current) {
    view.dispatch({
      changes: { from, to, insert },
      annotations: Transaction.addToHistory.of(false),
    });
  } else {
    raw.value = current.slice(0, from) + insert + current.slice(to);
    scheduleSave();
  }
  if (record) inlineHistory.push({ from, to, before, after: insert });
  void rerenderPreviewPreservingScroll();
  return true;
}

function previewUndo() {
  const r = inlineHistory.undo(raw.value);
  if (r) applyHistoryText(r.text);
}

function previewRedo() {
  const r = inlineHistory.redo(raw.value);
  if (r) applyHistoryText(r.text);
}

function onSplitDragDown(ev: MouseEvent) {
  ev.preventDefault();
  splitDragging = true;
  window.addEventListener('mousemove', onSplitDragMove);
  window.addEventListener('mouseup', onSplitDragUp);
}
function onSplitDragMove(ev: MouseEvent) {
  if (!splitDragging || !bodyRef.value) return;
  const rect = bodyRef.value.getBoundingClientRect();
  const ratio = (ev.clientX - rect.left) / Math.max(1, rect.width);
  splitRatio.value = Math.min(0.75, Math.max(0.25, ratio));
}
function onSplitDragUp() {
  splitDragging = false;
  window.removeEventListener('mousemove', onSplitDragMove);
  window.removeEventListener('mouseup', onSplitDragUp);
}

// —— 底部常驻状态栏：最近一次工具反馈（保存状态单独在最左）——
const toolMsg = ref('');
const toolOk = ref(true);
function setToolMsg(text: string, ok = true) {
  toolMsg.value = text;
  toolOk.value = ok;
}

// —— 顶栏闪字（格式化/运行 短暂提示，与底部状态栏并存）——
const fmtMsg = ref('');
let fmtTimer: ReturnType<typeof setTimeout> | null = null;
function flashFmt(m: string) {
  fmtMsg.value = m;
  if (fmtTimer) clearTimeout(fmtTimer);
  fmtTimer = setTimeout(() => { fmtMsg.value = ''; }, 2600);
}
const runMsg = ref('');
let runTimer: ReturnType<typeof setTimeout> | null = null;
function flashRun(m: string) {
  runMsg.value = m;
  if (runTimer) clearTimeout(runTimer);
  runTimer = setTimeout(() => { runMsg.value = ''; }, 3200);
}

// —— 二进制文件：不支持网页预览 ——
const isBinary = ref(false);
const canSaveDoc = computed(() => status.value === 'ok' && !isBinary.value
  && (showEditor.value || (viewMode.value === 'preview' && isMd.value)));
async function revealInExplorer() {
  if (!props.source.reveal) return;
  try {
    await props.source.reveal(props.path);
    setToolMsg(t('fp.revealed'));
  } catch (e: any) {
    setToolMsg(t('fp.reveal_failed', { msg: e?.message || e }), false);
  }
}

// 原始字节 URL（图片/PDF）：来源未提供 rawUrl 时为空字符串
const reloadToken = ref(0);
function rawSrc(): string {
  const url = props.source.rawUrl ? props.source.rawUrl(props.path) : '';
  if (!url) return '';
  return `${url}${url.includes('?') ? '&' : '?'}dfr=${reloadToken.value}`;
}

function nowTime() {
  return new Date().toLocaleTimeString(locale.value, { hour12: false });
}
function fmtBytes(n: number): string {
  if (n < 1024) return `${n} B`;
  if (n < 1024 * 1024) return `${(n / 1024).toFixed(2)} KB`;
  return `${(n / 1024 / 1024).toFixed(2)} MB`;
}
function fmtMtime(ms: number): string {
  if (!ms) return '—';
  const d = new Date(ms);
  const pad = (x: number) => String(x).padStart(2, '0');
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())} ${pad(d.getHours())}:${pad(d.getMinutes())}:${pad(d.getSeconds())}`;
}
function setSaveError(e: any) {
  saveState.value = 'error';
  saveMsg.value = String(e?.message || e);
}
async function doWrite(content: string) {
  saveState.value = 'saving';
  let lastErr: unknown = null;
  for (let attempt = 0; attempt < 3; attempt++) {
    try {
      await props.source.write(props.path, content);
      if (disposed) return;
      saveState.value = 'saved';
      saveMsg.value = nowTime();
      dirty.value = false;
      return;
    } catch (e: unknown) {
      lastErr = e;
      await new Promise((r) => setTimeout(r, 400 * (attempt + 1)));
    }
  }
  dirty.value = true;
  setSaveError(lastErr);
}
function scheduleSave() {
  dirty.value = true;
  saveState.value = 'idle';
  if (saveTimer) clearTimeout(saveTimer);
  saveTimer = setTimeout(() => flush(), 10000);
}
function flush() {
  if (saveTimer) { clearTimeout(saveTimer); saveTimer = null; }
  if (!dirty.value) return;
  const snapshot = raw.value;
  saveChain = saveChain.then(() => doWrite(snapshot)).catch(() => { /* doWrite 已处理 */ });
}
function saveNow() {
  if (!dirty.value) return;
  saveState.value = 'idle';
  flush();
}
function onGlobalKey(e: KeyboardEvent) {
  const mod = e.ctrlKey || e.metaKey;
  if (!mod) return;
  const key = e.key.toLowerCase();
  if (key === 's') {
    if (!canSaveDoc.value) return;
    e.preventDefault();
    if (inlineEdit) commitInlineEdit();
    saveNow();
    return;
  }
  if (key !== 'z' && key !== 'y') return;
  const target = e.target as HTMLElement | null;
  if (target?.closest('input, textarea, select, [contenteditable="true"], .cm-editor')) return;
  if (viewMode.value === 'preview' && isMd.value && status.value === 'ok' && !isBinary.value) {
    e.preventDefault();
    if (key === 'y' || (key === 'z' && e.shiftKey)) previewRedo();
    else previewUndo();
    return;
  }
  if (!view || !showEditor.value || isBinary.value) return;
  if (view.hasFocus) return;   // 编辑器聚焦时交给 CodeMirror 自身快捷键
  if (key === 'y' || (key === 'z' && e.shiftKey)) {
    e.preventDefault();
    redo(view);
  } else if (key === 'z' && !e.shiftKey) {
    e.preventDefault();
    undo(view);
  }
}

// —— 保存到特性对应的方案目录（仅项目来源；读取 docs/version/features.md） ——
interface FeatureRow { code: string; dirs: string[]; name: string; desc: string }
const FEATURES_FILE = 'docs/version/features.md';
const features = ref<FeatureRow[]>([]);
const featureSel = ref('');
const featureDirSel = ref('');
const featureBusy = ref(false);
const featureDirs = computed(() => features.value.find((f) => f.code === featureSel.value)?.dirs || []);
function baseNameOf(p: string): string {
  const s = String(p || '').replace(/\\/g, '/');
  return s.slice(s.lastIndexOf('/') + 1);
}
function parseFeatures(text: string): FeatureRow[] {
  const out: FeatureRow[] = [];
  for (const line of String(text || '').split(/\r?\n/)) {
    const s = line.trim();
    if (!s.startsWith('|')) continue;
    const cells = s.replace(/^\|/, '').replace(/\|$/, '').split('|').map((x) => x.trim());
    if (cells.length < 2 || !/^F\d{4}$/.test(cells[0])) continue;
    const dirs = cells[1].split(/[,，]/).map((x) => x.trim()).filter(Boolean);
    if (dirs.length) out.push({ code: cells[0], dirs, name: cells[2] || '', desc: cells[3] || '' });
  }
  return out;
}
function featureOfPath(p: string): FeatureRow | null {
  const norm = String(p || '').replace(/\\/g, '/').replace(/^\/+/, '');
  for (const f of features.value) {
    for (const dirRaw of f.dirs) {
      const dir = String(dirRaw || '').replace(/\\/g, '/').replace(/^\/+|\/+$/g, '');
      if (!dir) continue;
      const base = `docs/version/${dir}`;
      if (norm === base || norm.startsWith(`${base}/`)) return f;
    }
  }
  return null;
}
function syncFeatureFromPath() {
  const hit = featureOfPath(props.path);
  if (hit) { featureSel.value = hit.code; featureDirSel.value = hit.dirs[0] || ''; }
}
async function loadFeatures() {
  features.value = [];
  if (props.source.kind !== 'project') return;
  try {
    const f = await props.source.read(FEATURES_FILE);
    features.value = parseFeatures(f.content);
  } catch { features.value = []; }
  syncFeatureFromPath();
}
async function saveToFeature() {
  const f = features.value.find((x) => x.code === featureSel.value);
  if (!f) { setToolMsg(t('fp.feature.need'), false); return; }
  const dir = f.dirs.length > 1 ? featureDirSel.value : f.dirs[0];
  if (!dir) { setToolMsg(t('fp.feature.need_dir'), false); return; }
  const file = baseNameOf(props.path);
  if (!file) { setToolMsg(t('fp.feature.need_file'), false); return; }
  const target = `docs/version/${dir}/${file}`;
  if (String(props.path).replace(/\\/g, '/').replace(/^\/+/, '') === target) { setToolMsg(t('fp.feature.same')); return; }
  featureBusy.value = true;
  try {
    let exists = false;
    try { await props.source.read(target); exists = true; } catch { exists = false; }
    if (exists && !window.confirm(t('fp.feature.overwrite', { path: target }))) return;
    if (exists) await props.source.write(target, raw.value);
    else if (props.source.create) await props.source.create(target, raw.value);
    else await props.source.write(target, raw.value);
    setToolMsg(t('fp.feature.saved', { path: target }));
    flashFmt(`✓ ${t('fp.feature.saved', { path: target })}`);
  } catch (e: any) {
    setToolMsg(t('fp.feature.failed', { msg: e?.message || e }), false);
  } finally {
    featureBusy.value = false;
  }
}
watch([() => props.path, () => props.source], () => { void loadFeatures(); });
function docChanged() {
  if (!view) return;
  raw.value = view.state.doc.toString();   // 供 md 预览实时使用
  scheduleSave();
  if (b64Open.value) refreshB64Encode();
}
function mountEditor(doc: string) {
  if (!editorHost.value || view) return;
  const lang = cmLangFor(props.name, doc);
  const savedTop = readScrollState(scrollKey.value).editorTop;
  const extensions = [
    basicSetup,
    EditorView.lineWrapping,
    locateHighlightField,
    ...(lang ? [lang] : []),
    EditorView.updateListener.of((u) => {
      if (u.docChanged) docChanged();
      if (u.docChanged || u.selectionSet) scheduleSaveEditorState();
      if (u.selectionSet && viewMode.value === 'split') docSync.onEditorSelection(u.state.selection.main.head);
      if (u.selectionSet && b64Open.value) refreshB64Encode();
    }),
  ];
  let state: EditorState | null = null;
  const savedHistory = readEditorHistory(scrollKey.value);
  if (savedHistory && savedHistory.doc === doc && savedHistory.selection) {
    try {
      state = EditorState.fromJSON(
        { doc: savedHistory.doc, selection: savedHistory.selection, ...(savedHistory.history !== undefined ? { history: savedHistory.history } : {}) },
        { extensions },
        { history: historyField },
      );
    } catch { state = null; }
  }
  if (!state) state = EditorState.create({ doc, extensions });
  view = new EditorView({ state, parent: editorHost.value });
  view.scrollDOM.addEventListener('scroll', saveEditorScroll, { passive: true });
  if (savedTop > 0) {
    view.scrollDOM.scrollTop = savedTop;
    requestAnimationFrame(() => {
      if (!disposed && view) view.scrollDOM.scrollTop = savedTop;
    });
  }
  docSync.attachEditor(view);
}
function destroyEditor() {
  if (!view) return;
  saveCurrentEditorState();
  saveEditorScroll();
  view.scrollDOM.removeEventListener('scroll', saveEditorScroll);
  view.destroy();
  view = null;
}
function requestMeasure() {
  requestAnimationFrame(() => { view?.requestMeasure(); });
}

async function load(keepMode = false) {
  cancelInlineEdit();
  inlineHistory.clear();
  toolMsg.value = '';
  fmtMsg.value = '';
  runMsg.value = '';
  isBinary.value = false;
  restorePreviewPending = true;
  resetB64Panel();
  closeDetail();
  closeDiff();
  status.value = 'loading';
  errMsg.value = '';
  try {
    const f = await props.source.read(props.path);
    size.value = f.size;
    fileAbs.value = f.abs || '';
    fileMtime.value = f.mtime || 0;
    status.value = 'ok';
    if (!keepMode) viewMode.value = initialMode();
    if (f.binary === true) {
      isBinary.value = true;
      return;
    }
    raw.value = f.content;
    if (kind.value === 'text' && showEditor.value) {
      await nextTick();
      mountEditor(f.content);
      requestMeasure();
    }
    if (props.locatePath === props.path && props.locateLine) {
      seenLocate = props.locateToken || seenLocate;
      await applyLocate();
    }
  } catch (e: any) {
    status.value = 'error';
    errMsg.value = String(e?.message || e);
  }
}

// 手动刷新：先落盘未保存的编辑，再丢弃旧编辑器实例，按当前视图模式重新读取文件
async function reload() {
  if (dirty.value) {
    flush();
    try { await saveChain; } catch { /* doWrite 已处理错误 */ }
    if (dirty.value) { setToolMsg(t('fp.save_failed', { msg: saveMsg.value }), false); return; }
  }
  reloadToken.value++;
  destroyEditor();
  await load(true);
}

function fileDirOf(p: string) {
  const q = p.replace(/\\/g, '/');
  const i = q.lastIndexOf('/');
  return i >= 0 ? q.slice(0, i) : '';
}
function docDeck(): { meta: Record<string, string>; slides: MarkdownSlide[]; blocks: MarkdownStyleBlock[]; hasCover: boolean; fallbackCover: boolean } {
  const { markdown, blocks } = extractStyleBlocks(raw.value);
  const { meta, slides, fallbackCover } = buildMarkdownDeck(markdown, { filename: props.name });
  return { meta, slides, blocks, hasCover: !!meta.title, fallbackCover };
}
function downloadMarkdown(name: string, text: string) {
  try {
    const blob = new Blob([text], { type: 'text/markdown;charset=utf-8' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = name;
    a.click();
    setTimeout(() => URL.revokeObjectURL(url), 1000);
  } catch { /* ignore */ }
}

async function onEditFlowchart(ev: Event) {
  const detail = (ev as CustomEvent).detail as { index: number; code: string } | undefined;
  if (!detail || !isMd.value) return;
  const mod = await import('@devflow/shared/markdown-flowchart-editor');
  mod.openFlowchartEditor({
    code: detail.code,
    labels: {
      title: t('flowchart.edit.title'),
      save: t('flowchart.edit.save'),
      cancel: t('flowchart.edit.cancel'),
      addNode: t('flowchart.edit.add_node'),
      addEdge: t('flowchart.edit.add_edge'),
      addGroup: t('flowchart.edit.add_group'),
      del: t('flowchart.edit.del'),
      layout: t('flowchart.edit.layout'),
      reconnectSource: t('flowchart.edit.reconnect_source'),
      reconnectTarget: t('flowchart.edit.reconnect_target'),
      hint: t('flowchart.edit.hint'),
    },
    onSave: async (nextCode: string) => {
      const updated = replaceMermaidBlock(raw.value, detail.index, nextCode);
      try {
        inlineHistory.clear();
        cancelInlineEdit();
        await props.source.write(props.path, updated);
        raw.value = updated;
        await applyPreview();
        if (pptOpen.value) ppt?.refresh();
        setToolMsg(t('flowchart.edit.saved'));
      } catch {
        await copyText(nextCode);
        const base = props.name.replace(/\.(md|markdown)$/i, '') || 'flowchart';
        downloadMarkdown(`${base}.flowchart.md`, nextCode);
        setToolMsg(t('flowchart.edit.fallback'), false);
      }
    },
  });
}

// PPT 单页渲染：相对图片/链接按当前文件目录解析，和普通预览保持一致
async function renderMdContent(text: string, extraStyleBlocks?: MarkdownStyleBlock[]): Promise<string> {
  let assetMap: Map<string, string> | undefined;
  if (props.source.resolveMarkdownAssets) {
    const refs = collectAssetRefs(text, fileDirOf(props.path), true);
    if (refs.length) assetMap = await props.source.resolveMarkdownAssets(refs);
  }
  return renderMarkdown(text, {
    projectId: props.source.markdownImageBase?.projectId || '',
    fileDir: fileDirOf(props.path),
    assetMap,
    html: true,
    extraStyleBlocks,
  });
}
async function applyPreview() {
  const seq = ++previewSeq;
  mdErr.value = '';
  if ((viewMode.value !== 'preview' && viewMode.value !== 'split') || status.value !== 'ok') { previewPending.value = false; return; }
  docSync.setActive(null);
  previewPending.value = hasMermaidFence(raw.value);
  try {
    props.source.releaseMarkdownAssets?.();
    let assetMap: Map<string, string> | undefined;
    if (props.source.resolveMarkdownAssets) {
      const refs = collectAssetRefs(raw.value, fileDirOf(props.path), true);
      if (refs.length) assetMap = await props.source.resolveMarkdownAssets(refs);
    }
    mdHtml.value = renderMarkdown(raw.value, {
      projectId: props.source.markdownImageBase?.projectId || '',
      fileDir: fileDirOf(props.path),
      assetMap,
      html: true,
      sourcePos: isMd.value,
    });
  } catch (e: any) {
    previewPending.value = false;
    mdErr.value = String(e?.message || e);
    return;
  }
  await nextTick();
  if (seq !== previewSeq) return;
  docSync.attachPreview(mdScrollRef.value);
  const body = mdBodyRef.value;
  if (!body) { previewPending.value = false; return; }
  try {
    await enhanceMarkdown(body, { readAsset: makeReadAsset(props.source, props.path), theme: 'light' });
  } catch (e: any) {
    mdErr.value = String(e?.message || e);
  } finally {
    if (seq === previewSeq) previewPending.value = false;
  }
  if (seq !== previewSeq) return;
  await nextTick();
  if (seq !== previewSeq) return;
  if (restorePreviewPending) restorePreviewScroll();
}

function ensurePpt(): PptPresenter {
  if (ppt) return ppt;
  ppt = createPptPresenter({
    showOpenButton: false,
    filename: () => props.name,
    slideCount: () => {
      if (!isMd.value) return 0;
      const { slides, hasCover } = docDeck();
      return slides.length + (hasCover ? 1 : 0);
    },
    slideTitle: (i) => {
      const { slides, meta, hasCover } = docDeck();
      if (hasCover && i === 0) return meta.title || '';
      return slides[i - (hasCover ? 1 : 0)]?.title || '';
    },
    slideKind: (i) => (docDeck().hasCover && i === 0 ? 'cover' : 'content'),
    renderSlide: (i) => {
      const { slides, meta, blocks, hasCover, fallbackCover } = docDeck();
      if (hasCover && i === 0) {
        const hint = fallbackCover ? t('fp.ppt.default_cover_hint', { path: demoPptDir.value || 'demo_ppt' }) : '';
        return renderMdContent(buildCoverHtml(meta, { filename: props.name, hint }), blocks);
      }
      const slide = slides[i - (hasCover ? 1 : 0)];
      return slide ? renderMdContent(slide.content, blocks) : '';
    },
    enhance: (body) => enhanceMarkdown(body, { readAsset: makeReadAsset(props.source, props.path), theme: 'dark' }),
    slideFx: (body) => attachCoverFx(body),
    dispose: (body) => disposeMarkdown(body),
    renderError: (e: any) => `<p class="note err">${String(e?.message || e || '')}</p>`,
    labels: {
      close: t('common.close'),
      prev: '← ' + t('fp.ppt.prev'),
      next: t('fp.ppt.next') + ' →',
      hide: t('fp.ppt.hide_nav'),
      export: t('fp.ppt.export'),
      exporting: t('fp.ppt.exporting'),
    },
    onExport: async (progress) => {
      const { default: PptxGenJS } = await import('pptxgenjs');
      await exportPptx({
        controller: ppt!,
        capture: captureViewportPng,
        createDeck: () => new PptxGenJS(),
        filename: props.name,
        background: pptBackground(ppt!.captureEl()),
        onProgress: progress,
        isCancelled: () => !ppt?.isOpen(),
      });
      setToolMsg(t('fp.ppt.export_done', { name: pptFileName(props.name) }));
    },
    onExportError: (e) => setToolMsg(t('fp.ppt.export_failed', { msg: String((e as any)?.message || e) }), false),
    onOpen: () => { pptOpen.value = true; },
    onClose: (restore) => {
      pptOpen.value = false;
      // PPT 里的本地图片会占用 MD blob；关闭后重渲染普通预览，顺手释放并恢复主预览
      if (restore && !disposed && viewMode.value === 'preview' && status.value === 'ok') void applyPreview();
    },
  });
  return ppt;
}
function openPpt() {
  if (!isMd.value || status.value !== 'ok') return;
  cancelInlineEdit();
  ensurePpt().open(0);
}
function closePpt(restore = true) { ppt?.close(restore); }
function togglePpt() { if (pptOpen.value) closePpt(); else openPpt(); }
function prevSlide() { ppt?.prev(); }
function nextSlide() { ppt?.next(); }
watch(raw, () => {
  if (pptOpen.value) ppt?.refresh();
  if (viewMode.value === 'split' && isMd.value && status.value === 'ok') {
    if (splitPreviewTimer) clearTimeout(splitPreviewTimer);
    splitPreviewTimer = setTimeout(() => { void applyPreview(); }, 200);
  }
});

// 找出文档中关键词的全部位置（整串匹配，长度 < 2 忽略）；供黄色高亮。
function locateRanges(doc: string, q: string, caseSensitive: boolean): { from: number; to: number }[] {
  if (!q || q.length < 2) return [];
  const hay = caseSensitive ? doc : doc.toLowerCase();
  const needle = caseSensitive ? q : q.toLowerCase();
  const out: { from: number; to: number }[] = [];
  let from = 0;
  for (;;) {
    const i = hay.indexOf(needle, from);
    if (i < 0) break;
    out.push({ from: i, to: i + needle.length });
    from = i + needle.length;
  }
  return out;
}

// —— 搜索命中跳行：切到 code 模式 → 滚动聚焦该行，并用黄色背景高亮命中内容 ——
async function applyLocate() {
  const line = props.locateLine || 0;
  if (!line || props.locatePath !== props.path) return;
  if (kind.value !== 'text' || isBinary.value) return;   // 图片/PDF/二进制无编辑器
  if (viewMode.value !== 'code') viewMode.value = 'code';
  await nextTick();
  if (!view) mountEditor(raw.value);
  if (!view) return;
  const total = view.state.doc.lines;
  const n = Math.min(Math.max(1, line), total);
  const l = view.state.doc.line(n);
  const ranges = locateRanges(view.state.doc.toString(), props.locateQuery || '', !!props.locateCaseSensitive);
  const onLine = ranges.filter((r) => r.from >= l.from && r.to <= l.to);
  const sel = onLine[0] || { from: l.from, to: l.to };
  view.dispatch({
    selection: { anchor: sel.from, head: sel.to },
    effects: setLocateHighlight.of(ranges),
    annotations: Transaction.addToHistory.of(false),
    scrollIntoView: true,
  });
  view.focus();
}
watch(() => props.locateToken, (tk) => {
  if (!tk || tk === seenLocate) return;
  if (props.locatePath !== props.path) return;
  seenLocate = tk;
  void applyLocate();
});

function applyExternalText(next: string) {
  inlineHistory.clear();
  cancelInlineEdit();
  raw.value = next;
  if (view) view.dispatch({ changes: { from: 0, to: view.state.doc.length, insert: next } });
  scheduleSave();
}
function onRetrySave() { dirty.value = true; flush(); }

// —— 压缩成一行（js/json）——
const minifying = ref(false);
async function minifyOneLine() {
  if (minifying.value) return;
  const src = docText();
  minifying.value = true;
  try {
    const out = looksLikeJson(src) ? JSON.stringify(JSON.parse(src)) : (await format(props.name, src)).content;
    commitDocText(out);
    flashFmt(t('fp.minified'));
    setToolMsg(t('fp.minified'));
  } catch (e: any) {
    const m = t('fp.minify_failed', { msg: e?.message || e });
    flashFmt(m);
    setToolMsg(m, false);
  } finally {
    minifying.value = false;
  }
}

// —— 文本排序 ——
const SORT_ITEMS = computed<Array<{ mode: SortMode; label: string }>>(() => [
  { mode: 'asc', label: t('fp.sort.asc') },
  { mode: 'desc', label: t('fp.sort.desc') },
  { mode: 'num-asc', label: t('fp.sort.num_asc') },
  { mode: 'num-desc', label: t('fp.sort.num_desc') },
]);
const SORT_KEY: Record<SortMode, string> = {
  asc: 'fp.sort.short.asc', desc: 'fp.sort.short.desc',
  'num-asc': 'fp.sort.short.num_asc', 'num-desc': 'fp.sort.short.num_desc',
};
// 文本类工具在预览态（如 Markdown）也要可用：没有 CodeMirror 时直接改 raw 并刷新预览/自动保存
function docText(): string {
  return view ? view.state.doc.toString() : raw.value;
}
function commitDocText(out: string) {
  inlineHistory.clear();
  cancelInlineEdit();
  if (view) {
    view.dispatch({ changes: { from: 0, to: view.state.doc.length, insert: out } });
    requestMeasure();
    return;
  }
  raw.value = out;
  scheduleSave();
  if (viewMode.value === 'preview' && isMd.value) void applyPreview();
}
function sortLines(mode: SortMode): string {
  return sortText(docText(), mode);
}
function applySort(mode: SortMode) {
  const out = sortLines(mode);
  commitDocText(out);
  toolsOpen.value = false;
  flashFmt(t('fp.sorted', { label: t(SORT_KEY[mode]) }));
  setToolMsg(t('fp.sorted', { label: t(SORT_KEY[mode]) }));
}

// —— 文本去重（忽略首尾空白，去重后升序排列）——
function dedupLines(): string {
  return dedupText(docText());
}
function applyDedup() {
  const out = dedupLines();
  commitDocText(out);
  toolsOpen.value = false;
  flashFmt(t('fp.deduped'));
  setToolMsg(t('fp.deduped'));
}

// —— 文本对比（左右两栏 + 行级/行内高亮）——
const canDiff = computed(() => kind.value === 'text' && status.value === 'ok' && !isBinary.value);
const diffOpen = ref(false);
const diffLeft = ref('');
const diffRight = ref('');
const diffLeftName = ref('');
const diffRightName = ref('');
const diffRows = ref<DiffRow[]>([]);
const diffStats = ref<{ added: number; removed: number; changed: number } | null>(null);
interface DiffPickerState { side: 'left' | 'right'; dir: string; items: TreeItem[]; }
const diffPicker = ref<DiffPickerState | null>(null);

// —— 对比面板高度：拖动顶部边框上下调整，本地记忆 ——
const DIFF_H_KEY = 'devflow-diff-h';
const diffHeight = ref(380);
function loadDiffH() {
  try {
    const h = Number(localStorage.getItem(DIFF_H_KEY));
    if (h >= 200 && h <= 1200) diffHeight.value = h;
  } catch { /* ignore */ }
}
function saveDiffH() { try { localStorage.setItem(DIFF_H_KEY, String(Math.round(diffHeight.value))); } catch { /* ignore */ } }
function onDiffDragDown(e: MouseEvent) {
  e.preventDefault();
  const startY = e.clientY;
  const startH = diffHeight.value;
  const move = (ev: MouseEvent) => {
    const max = Math.max(240, window.innerHeight - 160);
    diffHeight.value = Math.min(max, Math.max(200, startH + (startY - ev.clientY)));
  };
  const up = () => { document.removeEventListener('mousemove', move); document.removeEventListener('mouseup', up); saveDiffH(); };
  document.addEventListener('mousemove', move);
  document.addEventListener('mouseup', up);
}

function openDiff() {
  diffLeft.value = raw.value;
  diffLeftName.value = props.name;
  diffRight.value = '';
  diffRightName.value = '';
  diffOpen.value = true;
  runDiff();
}
function closeDiff() {
  diffOpen.value = false;
  diffPicker.value = null;
}
function runDiff() {
  const r = diffText(diffLeft.value, diffRight.value);
  diffRows.value = r.rows;
  diffStats.value = { added: r.added, removed: r.removed, changed: r.changed };
}
function clearDiff() {
  diffLeft.value = '';
  diffRight.value = '';
  diffLeftName.value = '';
  diffRightName.value = '';
  runDiff();
}
async function openDiffPicker(side: 'left' | 'right') {
  if (!props.source.list) return;
  try {
    const items = await props.source.list('');
    diffPicker.value = { side, dir: '', items };
  } catch (e: any) {
    setToolMsg(t('fp.diff.load_failed', { msg: e?.message || e }), false);
  }
}
async function diffPickDir(dir: string) {
  if (!diffPicker.value || !props.source.list) return;
  try {
    const items = await props.source.list(dir);
    diffPicker.value = { ...diffPicker.value, dir, items };
  } catch (e: any) {
    setToolMsg(t('fp.diff.load_failed', { msg: e?.message || e }), false);
  }
}
async function diffPickFile(item: TreeItem) {
  if (!diffPicker.value) return;
  const rel = diffPicker.value.dir ? `${diffPicker.value.dir}/${item.name}` : item.name;
  const side = diffPicker.value.side;
  diffPicker.value = null;
  try {
    const f = await props.source.read(rel);
    if (f.binary) { setToolMsg(t('fp.binary_unsupported'), false); return; }
    if (side === 'left') { diffLeft.value = f.content; diffLeftName.value = f.name; }
    else { diffRight.value = f.content; diffRightName.value = f.name; }
    setToolMsg(t('fp.diff.loaded', { name: f.name }));
    runDiff();
  } catch (e: any) {
    setToolMsg(t('fp.diff.load_failed', { msg: e?.message || e }), false);
  }
}
function diffPickUp() {
  if (!diffPicker.value) return;
  const dir = diffPicker.value.dir;
  if (!dir) return;
  const i = dir.lastIndexOf('/');
  diffPickDir(i >= 0 ? dir.slice(0, i) : '');
}
// 从“其他目录”加载：弹出系统文件对话框，选择工程目录之外的文件
async function loadDiffOther(side: 'left' | 'right') {
  if (!props.source.pickExternal) return;
  try {
    const r = await props.source.pickExternal();
    if ('cancelled' in r) return;
    if ('error' in r) { setToolMsg(t('fp.diff.load_failed', { msg: r.message || r.error }), false); return; }
    const f = r as DocReadResult;
    if (f.binary) { setToolMsg(t('fp.binary_unsupported'), false); return; }
    if (side === 'left') { diffLeft.value = f.content; diffLeftName.value = f.name; }
    else { diffRight.value = f.content; diffRightName.value = f.name; }
    setToolMsg(t('fp.diff.loaded', { name: f.name }));
    runDiff();
  } catch (e: any) {
    setToolMsg(t('fp.diff.load_failed', { msg: e?.message || e }), false);
  }
}

// —— 保存 PDF（markdown 预览 → 打印窗口仅含文档内容）——
async function printPdf() {
  if (!isMd.value || status.value !== 'ok') return;
  let html = viewMode.value === 'code' ? '' : (mdBodyRef.value?.innerHTML || mdHtml.value);
  if (!html) {
    try {
      let assetMap: Map<string, string> | undefined;
      if (props.source.resolveMarkdownAssets) {
        const refs = collectAssetRefs(raw.value, fileDirOf(props.path), true);
        if (refs.length) assetMap = await props.source.resolveMarkdownAssets(refs);
      }
      html = renderMarkdown(raw.value, {
        projectId: props.source.markdownImageBase?.projectId || '',
        fileDir: fileDirOf(props.path),
        assetMap,
        html: true,
        sourcePos: isMd.value,
      });
    } catch (e: any) {
      setToolMsg(String(e?.message || e), false);
      return;
    }
  }
  if (!html) return;
  printMarkdown(html, props.name);
}

// —— 🧰 小工具（顶栏右上收纳菜单）：排序/Base64/格式化/压缩/运行/curl ——
const toolsOpen = ref(false);
let toolsOpenedAt = 0;
let unbindTools: (() => void) | null = null;
const anyTool = computed(() =>
  !!canFormat.value
  || !!(canMinify.value && status.value === 'ok')
  || !!canSort.value || !!canB64.value || !!canDiff.value || !!canRun.value || !!canCurl.value);
watch(toolsOpen, (o) => {
  if (o) {
    toolsOpenedAt = Date.now();
    const h = (e: Event) => {
      if (Date.now() - toolsOpenedAt < 250) return;   // 忽略打开瞬间的重复/合成事件
      const t = e.target as HTMLElement | null;
      if (t && !t.closest('.twrap')) toolsOpen.value = false;
    };
    document.addEventListener('pointerdown', h, true);
    unbindTools = () => document.removeEventListener('pointerdown', h, true);
  } else if (unbindTools) { unbindTools(); unbindTools = null; }
});
function runTools(t: 'format' | 'minify' | 'b64' | 'diff' | 'run' | 'curl') {
  toolsOpen.value = false;
  if (t === 'format') formatDoc();
  else if (t === 'minify') minifyOneLine();
  else if (t === 'b64') toggleB64();
  else if (t === 'diff') openDiff();
  else if (t === 'run') runFile();
  else if (t === 'curl') openCurlView();
}
function openCurlView() {
  if (!parseCurlCommands(raw.value).length) { setToolMsg(t('fp.curl_no_command'), false); return; }
  viewMode.value = 'curl';
}

// —— Base64 编解码面板（实现见 Base64Panel.vue，与记事本共用）——
const b64Open = ref(false);
const b64Panel = ref<InstanceType<typeof Base64Panel> | null>(null);
function currentText(): string {
  if (!view) return '';
  const s = view.state.selection.main;
  return s.empty ? view.state.doc.toString() : view.state.sliceDoc(s.from, s.to);
}
function refreshB64Encode() {
  if (b64Open.value) b64Panel.value?.refresh();
}
function toggleB64() {
  b64Open.value = !b64Open.value;
}
function resetB64Panel() {
  b64Open.value = false;
}

// —— 文件详细信息｜≤20MB 打开即自动计算 MD5/SHA256；>20MB 显示“计算”按钮手动触发 ——
const HASH_AUTO_LIMIT = 20 * 1024 * 1024;
const detailOpen = ref(false);
const detail = ref<FileMeta | null>(null);
const detailErr = ref('');
const hashing = ref(false);
const hashMd5 = ref('');
const hashSha256 = ref('');
const hashErr = ref('');
const kindLabel = computed(() => ({ image: t('fp.kind.image'), pdf: 'PDF', text: t('fp.kind.text') })[kind.value] || t('fp.kind.file'));
let seenDetail = -1;
let seenLocate = -1;
async function openDetail() {
  detailErr.value = '';
  detail.value = null;
  hashMd5.value = '';
  hashSha256.value = '';
  hashErr.value = '';
  if (!props.source.meta) return;
  try {
    detail.value = await props.source.meta(props.path);
  } catch (e: any) {
    detailErr.value = String(e?.message || e);
    return;
  }
  if (detail.value.size <= HASH_AUTO_LIMIT) computeHash();   // 小文件直接算；大文件给按钮手动触发
}
const needHashBtn = computed(() => !!detail.value && detail.value.size > HASH_AUTO_LIMIT && !hashMd5.value && !hashSha256.value && !hashing.value);
function toggleDetail(force?: boolean) {
  detailOpen.value = force ?? !detailOpen.value;
  if (detailOpen.value && status.value === 'ok') openDetail();
}
function closeDetail() {
  detailOpen.value = false;
  detail.value = null;
  detailErr.value = '';
  hashMd5.value = '';
  hashSha256.value = '';
  hashErr.value = '';
}
async function computeHash() {
  if (!detail.value || hashing.value) return;
  hashing.value = true;
  hashErr.value = '';
  try {
    const h = await props.source.hash!(props.path);
    hashMd5.value = h.md5;
    hashSha256.value = h.sha256;
  } catch (e: any) {
    hashErr.value = t('fp.hash_failed', { msg: e?.message || e });
  } finally {
    hashing.value = false;
  }
}
watch(() => props.detailToken, (tk) => {
  if (tk && tk !== seenDetail && props.detailPath === props.path) {
    seenDetail = tk;
    if (!detailOpen.value) toggleDetail(true);
  }
}, { immediate: true });

// —— 运行脚本（bat/cmd/ps1/sh）——
async function runFile() {
  try {
    await props.source.run!(props.path);
    flashRun(t('fp.ran'));
    setToolMsg(t('fp.ran'));
  } catch (e: any) {
    const m = t('fp.run_failed', { msg: e?.message || e });
    flashRun(m);
    setToolMsg(m, false);
  }
}

// —— 一键格式化（Prettier 按需加载，实现见 formatText.ts）——
// 内容为 JSON 时（如 .txt 里粘了 JSON）也允许格式化。
const formatExt = computed(() => (kind.value === 'text' ? formatExtFor(raw.value, effectiveExt.value) : ''));
const canFormat = computed(() => kind.value === 'text' && !!formatExt.value);
async function formatDoc() {
  if (!canFormat.value) return;
  const doc = docText();
  try {
    const out = await formatText(doc, formatExt.value);
    if (out !== doc) {
      commitDocText(out);
      flashFmt(t('fp.formatted'));
      setToolMsg(t('fp.formatted'));
    } else {
      flashFmt(t('fp.format_optimal'));
      setToolMsg(t('fp.format_optimal'));
    }
  } catch (e: any) {
    const m = t('fp.format_failed', { msg: e?.message || e });
    flashFmt(m);
    setToolMsg(m, false);
  }
}

watch([() => props.source, () => props.path], ([ns, np], [os, op]) => {
  if (os && op && (os !== ns || op !== np)) {
    const oldKey = scrollKeyOf(os, op);
    if (mdScrollRef.value) saveScrollState(oldKey, { previewTop: mdScrollRef.value.scrollTop });
    if (view?.scrollDOM) saveScrollState(oldKey, { editorTop: view.scrollDOM.scrollTop });
  }
  closePpt(false);
  void load();
}, { immediate: true });
watch(viewMode, (m) => {
  cancelInlineEdit();
  rememberMode(scopeKeyOf(props.source), m);
  applyPreview();
  if (m === 'code' || m === 'split') {
    nextTick(() => {
      mountEditor(raw.value);
      docSync.attachEditor(view);
      requestMeasure();
      docSync.attachPreview(mdScrollRef.value);
    });
  } else {
    if (splitPreviewTimer) { clearTimeout(splitPreviewTimer); splitPreviewTimer = null; }
    flush();   // 切到预览前先把编辑落盘
  }
});
watch([status, viewMode], applyPreview);

watch(mdScrollRef, (el, old) => {
  if (old) old.removeEventListener('scroll', savePreviewScroll);
  if (el) el.addEventListener('scroll', savePreviewScroll, { passive: true });
});

onMounted(() => {
  window.addEventListener('keydown', onGlobalKey);
  window.addEventListener('beforeunload', saveCurrentEditorState);
  nextTick(() => mdBodyRef.value?.addEventListener('df-edit-flowchart', onEditFlowchart));
  loadDiffH();
  void loadFeatures();
  void loadDemoPptDir();
});

onBeforeUnmount(() => {
  disposed = true;
  persistScrollNow();
  mdScrollRef.value?.removeEventListener('scroll', savePreviewScroll);
  cancelInlineEdit();
  if (ppt) { ppt.destroy(); ppt = null; }
  docSync.dispose();
  onSplitDragUp();
  if (splitPreviewTimer) clearTimeout(splitPreviewTimer);
  window.removeEventListener('keydown', onGlobalKey);
  window.removeEventListener('beforeunload', saveCurrentEditorState);
  if (historySaveTimer) { clearTimeout(historySaveTimer); historySaveTimer = null; }
  mdBodyRef.value?.removeEventListener('df-edit-flowchart', onEditFlowchart);
  unbindTools?.();
  if (fmtTimer) clearTimeout(fmtTimer);
  if (runTimer) clearTimeout(runTimer);
  flush();
  destroyEditor();
});
</script>

<template>
  <div class="preview">
    <div v-if="kind === 'image' || kind === 'pdf'" class="head mediahead">
      <span class="meta">{{ name }}<template v-if="status === 'ok'"> · {{ (size / 1024).toFixed(1) }} KB</template></span>
      <div class="right">
        <button class="fmt-btn" :disabled="status === 'loading'" :title="$t('fp.refresh')" @click="reload">{{ $t('fp.refresh') }}</button>
        <button v-if="capMeta" class="fmt-btn" :class="{ on: detailOpen }" :title="$t('fp.detail.title')" @click="toggleDetail()">{{ $t('fp.detail') }}</button>
      </div>
    </div>
    <div v-if="kind === 'image' || kind === 'pdf'" class="media">
      <img v-if="kind === 'image'" :src="rawSrc()" class="img" alt="" />
      <iframe v-else-if="kind === 'pdf'" :src="rawSrc()" class="pdf" />
    </div>
    <template v-else>
      <div class="head">
        <span class="meta">{{ name }}<template v-if="status === 'ok'"> · {{ (size / 1024).toFixed(1) }} KB</template></span>
        <span class="savehead">
          <span v-if="saveState === 'saving'" class="save saveing">{{ $t('fp.saving') }}</span>
          <span v-else-if="saveState === 'saved'" class="save saveok">✓ {{ $t('fp.saved', { msg: saveMsg }) }}</span>
          <span v-else-if="saveState === 'error'" class="save saveerr" :title="$t('fp.retry')" @click="onRetrySave">{{ $t('fp.save_failed', { msg: saveMsg }) }}</span>
        </span>
        <div class="right">
          <button class="fmt-btn" :disabled="status === 'loading'" :title="$t('fp.refresh')" @click="reload">{{ $t('fp.refresh') }}</button>
          <div v-if="hasPreviewToggle" class="seg">
            <button type="button" :class="{ on: viewMode === 'preview' }" @click="viewMode = 'preview'">{{ $t('fp.preview') }}</button>
            <button v-if="isMd" type="button" :class="{ on: viewMode === 'split' }" @click="viewMode = 'split'">{{ $t('fp.view.split') }}</button>
            <button type="button" :class="{ on: viewMode === 'code' }" @click="viewMode = 'code'">{{ isHtmlFile ? $t('fp.source') : $t('fp.code') }}</button>
          </div>
          <label v-if="isMd && viewMode === 'split'" class="synctoggle" :title="$t('fp.split.autoscroll')">
            <input type="checkbox" v-model="syncAutoScroll" /><span>{{ $t('fp.split.autoscroll') }}</span>
          </label>
          <div v-else-if="isYaml" class="seg">
            <button type="button" :class="{ on: viewMode === 'visual' }" @click="viewMode = 'visual'">{{ $t('fp.view.visual') }}</button>
            <button type="button" :class="{ on: viewMode === 'code' }" @click="viewMode = 'code'">{{ $t('fp.code') }}</button>
          </div>
          <div v-else-if="isCurlFile" class="seg">
            <button type="button" :class="{ on: viewMode === 'curl' }" @click="viewMode = 'curl'">{{ $t('fp.view.curl') }}</button>
            <button type="button" :class="{ on: viewMode === 'code' }" @click="viewMode = 'code'">{{ $t('fp.code') }}</button>
          </div>
          <div v-else-if="isCsv" class="seg">
            <button type="button" :class="{ on: viewMode === 'table' }" @click="viewMode = 'table'">{{ $t('fp.table') }}</button>
            <button type="button" :class="{ on: viewMode === 'code' }" @click="viewMode = 'code'">{{ $t('fp.code') }}</button>
          </div>
          <button v-if="isMd && status === 'ok'" class="fmt-btn" :class="{ on: pptOpen }" :title="$t('fp.ppt')" @click="togglePpt">{{ pptOpen ? $t('fp.ppt.exit') : $t('fp.ppt') }}</button>
          <button v-if="isMd && status === 'ok'" class="fmt-btn" :title="$t('fp.pdf.tip')" @click="printPdf">{{ $t('fp.pdf') }}</button>
          <span v-if="fmtMsg" class="save fmtmsg" :class="{ ok: fmtMsg.startsWith('✓') }">{{ fmtMsg }}</span>
          <span class="twrap">
            <button class="fmt-btn" :class="{ on: toolsOpen }" :title="$t('fp.tools')" @click.stop="toolsOpen = !toolsOpen">{{ $t('fp.tools') }}</button>
            <div v-if="toolsOpen" class="toolsmenu" @click.stop>
              <button v-if="canFormat" class="mi" @click="runTools('format')">{{ $t('fp.format') }}</button>
              <button v-if="canMinify && status === 'ok'" class="mi" :disabled="minifying" @click="runTools('minify')">{{ minifying ? $t('fp.minifying') : $t('fp.minify') }}</button>
              <div v-if="canSort" class="mi has-sub">{{ $t('fp.sort') }}<span class="caret">▸</span>
                <div class="submenu">
                  <button v-for="s in SORT_ITEMS" :key="s.mode" @click="applySort(s.mode)">{{ s.label }}</button>
                </div>
              </div>
              <button v-if="canSort" class="mi" @click="applyDedup()">{{ $t('fp.dedup') }}</button>
              <button v-if="canDiff" class="mi" @click="runTools('diff')">{{ $t('fp.diff') }}</button>
              <button v-if="canB64" class="mi" :class="{ on: b64Open }" @click="runTools('b64')">{{ $t('fp.b64') }}</button>
              <button v-if="canRun" class="mi run-t" @click="runTools('run')">{{ $t('fp.run') }}</button>
              <button v-if="canCurl" class="mi" @click="runTools('curl')">{{ $t('fp.curl') }}</button>
              <div v-if="!anyTool" class="mi none">{{ $t('fp.no_tools') }}</div>
            </div>
          </span>
          <span v-if="runMsg" class="save runmsg">{{ runMsg }}</span>
          <button v-if="status === 'ok' && capMeta" class="fmt-btn" :class="{ on: detailOpen }" :title="$t('fp.detail.title')" @click="toggleDetail()">{{ $t('fp.detail') }}</button>
          <span v-if="features.length" class="featwrap">
            <select v-model="featureSel" class="featsel" :title="$t('fp.feature.pick')">
              <option value="">{{ $t('fp.feature.pick') }}</option>
              <option v-for="f in features" :key="f.code" :value="f.code">{{ f.name ? f.code + ' · ' + f.name : f.code }}</option>
            </select>
            <select v-if="featureDirs.length > 1" v-model="featureDirSel" class="featsel">
              <option v-for="d in featureDirs" :key="d" :value="d">{{ d }}</option>
            </select>
            <button class="fmt-btn" :disabled="!featureSel || featureBusy || status !== 'ok' || isBinary || !showEditor" :title="$t('fp.feature.save')" @click="saveToFeature">{{ featureBusy ? $t('fp.feature.saving') : $t('fp.feature.save') }}</button>
          </span>
          <button class="fmt-btn savebtn" :disabled="!(canSaveDoc && dirty)" :title="$t('fp.save') + ' (Ctrl+S)'" @click="saveNow">{{ $t('fp.save') }}{{ dirty ? ' *' : '' }}</button>
        </div>
      </div>
      <div v-if="status === 'loading'" class="note">{{ $t('fp.loading') }}</div>
      <div v-else-if="status === 'error'" class="note err">{{ $t('fp.open_failed', { msg: errMsg }) }}</div>
      <template v-else>
        <div v-if="isBinary" class="binwrap">
          <div class="binic">🚫</div>
          <div class="bintxt">{{ $t('fp.binary_unsupported') }}</div>
          <div class="binpath mono" :title="fileAbs" @click="revealInExplorer()">{{ fileAbs }}</div>
          <button v-if="capReveal" class="fmt-btn binbtn" @click="revealInExplorer()">{{ $t('fp.reveal') }}</button>
        </div>
        <template v-else>
        <div class="body" :class="{ 'body-split': viewMode === 'split' }" ref="bodyRef"
          :style="{ '--split-left': splitRatio, '--split-right': 1 - splitRatio }">
          <div v-show="viewMode === 'preview' || viewMode === 'split'" class="pane">
            <div v-if="isMd" class="scroll" ref="mdScrollRef">
              <div v-if="mdErr" class="note err">{{ mdErr }}</div>
              <div v-show="!mdErr" ref="mdBodyRef" class="md-body" :data-df-pending="previewPending ? '1' : null" v-html="mdHtml" @click="onMdBodyClick" @mouseup="onMdPreviewMouseUp" @keyup="onMdPreviewKeyUp" @keydown="onMdPreviewKeyDown" />
            </div>
            <iframe v-else-if="isHtmlFile" class="html-frame" :srcdoc="raw" sandbox="allow-scripts allow-modals" />
          </div>
          <div v-show="viewMode === 'split'" class="splitter" :title="$t('fp.split.drag')" @mousedown="onSplitDragDown" />
          <div v-show="showEditor" ref="editorHost" class="editor" />
          <div v-if="isCsv && viewMode === 'table' && status === 'ok' && !isBinary" class="csv-pane">
            <CsvTable :text="raw" />
          </div>
          <CurlView v-if="viewMode === 'curl' && status === 'ok' && !isBinary" project-id="" :path="path" :text="raw" @update:text="applyExternalText" />
          <YamlView v-else-if="viewMode === 'visual' && status === 'ok' && !isBinary" :text="raw" @update:text="applyExternalText" />
        </div>

        <Base64Panel v-if="b64Open && status === 'ok'" ref="b64Panel" :get-text="currentText" />

        <div v-if="diffOpen && status === 'ok'" class="diffpanel" :style="{ height: diffHeight + 'px' }">
          <div class="diffresize" @mousedown="onDiffDragDown" />
          <div class="dph">
            <span class="dpt">{{ $t('fp.diff.title') }}</span>
            <button class="cpx" @click="closeDiff">×</button>
          </div>
          <div class="diffcols">
            <div class="diffcol">
              <div class="dch">
                <span class="dct">{{ $t('fp.diff.left') }}<template v-if="diffLeftName"> · <code>{{ diffLeftName }}</code></template></span>
                <span class="b64btns">
                  <button v-if="capList" class="b64b" @click="openDiffPicker('left')">{{ $t('fp.diff.load') }}</button>
                  <button v-if="capPickExternal" class="b64b" @click="loadDiffOther('left')">{{ $t('fp.diff.load_other') }}</button>
                </span>
              </div>
              <CodeEditor v-model="diffLeft" class="diffta" :placeholder="$t('fp.diff.left_placeholder')" @change="runDiff" />
            </div>
            <div class="diffcol">
              <div class="dch">
                <span class="dct">{{ $t('fp.diff.right') }}<template v-if="diffRightName"> · <code>{{ diffRightName }}</code></template></span>
                <span class="b64btns">
                  <button v-if="capList" class="b64b" @click="openDiffPicker('right')">{{ $t('fp.diff.load') }}</button>
                  <button v-if="capPickExternal" class="b64b" @click="loadDiffOther('right')">{{ $t('fp.diff.load_other') }}</button>
                </span>
              </div>
              <CodeEditor v-model="diffRight" class="diffta" :placeholder="$t('fp.diff.right_placeholder')" @change="runDiff" />
            </div>
          </div>
          <div class="diffbar">
            <span v-if="diffStats" class="diffstat">
              <template v-if="diffStats.added + diffStats.removed + diffStats.changed === 0">{{ $t('fp.diff.same') }}</template>
              <template v-else>{{ $t('fp.diff.stats', { add: diffStats.added, del: diffStats.removed, chg: diffStats.changed }) }}</template>
            </span>
            <span class="diffsp" />
            <button class="b64b" @click="clearDiff">{{ $t('fp.diff.clear') }}</button>
          </div>
          <div class="diffresult">
            <div v-if="diffRows.length === 0" class="diffempty">{{ $t('fp.diff.empty') }}</div>
            <template v-for="(row, idx) in diffRows" :key="idx">
              <div class="diffrow" :class="row.kind">
                <span class="ln">{{ row.leftLine ?? '' }}</span>
                <div class="side left"><template v-if="row.left"><span v-for="(s, i) in row.left" :key="i" :class="{ chg: s.changed }">{{ s.text }}</span></template></div>
                <span class="ln">{{ row.rightLine ?? '' }}</span>
                <div class="side right"><template v-if="row.right"><span v-for="(s, i) in row.right" :key="i" :class="{ chg: s.changed }">{{ s.text }}</span></template></div>
              </div>
            </template>
          </div>
          <div v-if="diffPicker" class="diffpicker">
            <div class="dpkhead">
              <span class="dpt">{{ $t('fp.diff.pick') }} · <span class="dpkdir">{{ diffPicker.dir || '/' }}</span></span>
              <button class="cpx" @click="diffPicker = null">×</button>
            </div>
            <div class="dpklist">
              <button v-if="diffPicker.dir" class="dpkitem" @click="diffPickUp">../ {{ $t('fp.diff.pick_up') }}</button>
              <button v-for="it in diffPicker.items" :key="it.name" class="dpkitem" :class="{ dir: it.type === 'dir' }"
                @click="it.type === 'dir' ? diffPickDir(diffPicker.dir ? diffPicker.dir + '/' + it.name : it.name) : diffPickFile(it)">
                {{ it.type === 'dir' ? '▸ ' : '' }}{{ it.name }}
              </button>
              <div v-if="diffPicker.items.length === 0" class="dpkempty">(—)</div>
            </div>
          </div>
        </div>
        </template>
      </template>
    </template>

    <div v-if="detailOpen" class="detailpanel">
      <div class="dph">
        <span class="dpt">{{ $t('fp.detail.title') }}</span>
        <button class="cpx" @click="toggleDetail()">×</button>
      </div>
      <div v-if="detailErr" class="note err">{{ detailErr }}</div>
      <div v-else-if="detail" class="dbody">
        <div class="drow"><span class="dk">{{ $t('fp.detail.name') }}</span><span class="dv" :title="detail.name">{{ detail.name }}</span></div>
        <div class="drow"><span class="dk">{{ $t('fp.detail.type') }}</span><span class="dv">{{ kindLabel }}</span></div>
        <div class="drow">
          <span class="dk">{{ $t('fp.detail.abs') }}</span>
          <span class="dv mono" :title="detail.abs">{{ detail.abs }}</span>
          <button class="b64b" :disabled="!detail.abs" @click="copyText(detail.abs)">{{ $t('common.copy') }}</button>
        </div>
        <div class="drow"><span class="dk">{{ $t('fp.detail.size') }}</span><span class="dv mono">{{ fmtBytes(detail.size) }}</span></div>
        <div class="drow"><span class="dk">{{ $t('fp.detail.mtime') }}</span><span class="dv mono">{{ fmtMtime(detail.mtime) }}</span></div>
        <div class="drow">
          <span class="dk">MD5</span>
          <span class="dv mono hval" :class="{ warn: hashErr }">
            <span v-if="hashing" class="spin" />
            <template v-if="hashing">{{ $t('fp.detail.computing') }}</template>
            <template v-else>{{ hashMd5 || hashErr || '—' }}</template>
          </span>
          <button class="b64b" :disabled="!hashMd5 || hashing" @click="copyText(hashMd5)">{{ $t('common.copy') }}</button>
        </div>
        <div class="drow">
          <span class="dk">SHA256</span>
          <span class="dv mono hval" :class="{ warn: hashErr }">
            <span v-if="hashing" class="spin" />
            <template v-if="hashing">{{ $t('fp.detail.computing') }}</template>
            <template v-else>{{ hashSha256 || hashErr || '—' }}</template>
          </span>
          <button class="b64b" :disabled="!hashSha256 || hashing" @click="copyText(hashSha256)">{{ $t('common.copy') }}</button>
        </div>
        <div v-if="needHashBtn" class="drow">
          <span class="dk" />
          <button class="b64b hashgo" :title="$t('fp.detail.hash_tip')" @click="computeHash">{{ $t('fp.detail.compute') }}</button>
        </div>
      </div>
    </div>

    <div class="statusbar">
      <span v-if="saveState === 'saving'" class="st saveing">{{ $t('fp.saving') }}</span>
      <span v-else-if="saveState === 'saved'" class="st saveok">✓ {{ $t('fp.saved', { msg: saveMsg }) }}</span>
      <span v-else-if="saveState === 'error'" class="st saveerr" :title="$t('fp.retry')" @click="onRetrySave">{{ $t('fp.save_failed', { msg: saveMsg }) }}</span>
      <span v-if="toolMsg" class="st toolmsg" :class="{ err: !toolOk }" :title="toolMsg">{{ toolMsg }}</span>
    </div>

  </div>
</template>

<style scoped>
/* 文档/文本预览固定浅色：黑色背景只保留给 Agent 终端，其他界面不跟随深色主题变黑 */
.preview {
  --bg0: #eef1f5;
  --bg1: #ffffff;
  --bg2: #eef1f5;
  --bg3: #fafbfc;
  --bg4: #f0f2f5;
  --bg5: #e3e7ec;
  --bg6: #f6f8fa;
  --bd: #d7dce3;
  --bd2: #e6eaef;
  --bd3: #cfd6de;
  --tx: #1f2937;
  --tx1: #111827;
  --tx2: #4b5563;
  --tx3: #6b7280;
  --tx4: #374151;
  --tx5: #9aa3af;
  --tx6: #6b7280;
  --ac: #2563eb;
  --ac2: #2563eb;
  --ac3: #1d4ed8;
  --onac: #fff;
  --ok: #16a34a;
  --warn: #d97706;
  --warn2: #92400e;
  --err: #dc2626;
  --errtx: #b91c1c;
  --scrollbar: #cbd5e1;
  --hlk: #cf222e;
  --hls: #0a3069;
  --hlc: #6e7781;
  --hln: #0550ae;
  --hlt: #8250df;
  --hla: #953800;
  --hlb: #0550ae;
  --el-bg-color: var(--bg1);
  --el-bg-color-page: var(--bg0);
  --el-bg-color-overlay: var(--bg1);
  --el-text-color-primary: var(--tx);
  --el-text-color-regular: var(--tx2);
  --el-text-color-secondary: var(--tx3);
  --el-text-color-placeholder: var(--tx6);
  --el-border-color: var(--bd);
  --el-border-color-light: var(--bd);
  --el-border-color-lighter: var(--bd);
  --el-border-color-extra-light: var(--bd);
  --el-fill-color: var(--bg4);
  --el-fill-color-light: var(--bg4);
  --el-fill-color-lighter: var(--bg4);
  --el-fill-color-blank: var(--bg1);
  --el-table-bg-color: var(--bg1);
  --el-table-tr-bg-color: var(--bg1);
  --el-table-header-bg-color: var(--bg4);
  --el-table-header-text-color: var(--tx2);
  --el-table-text-color: var(--tx);
  --el-table-row-hover-bg-color: var(--bg4);
  --el-table-border-color: var(--bd);
  --el-table-border: 1px solid var(--bd);
  color-scheme: light;
  display: flex; flex-direction: column; height: 100%; background: var(--bg3); overflow: hidden;
}
.media { flex: 1; min-height: 0; overflow: hidden; display: flex; }
.media .img { max-width: 100%; max-height: 100%; object-fit: contain; margin: auto; }
.media .pdf { width: 100%; height: 100%; border: none; background: #fff; display: block; }
.head { display: flex; align-items: center; justify-content: space-between; gap: 8px; flex: none; padding: 2px 10px; border-bottom: 1px solid var(--bd2); }
.meta { color: var(--tx3); font-size: 11px; }
.savehead { flex: 1; min-width: 0; margin-left: 8px; display: flex; align-items: center; justify-content: center; }
.right { display: flex; align-items: center; gap: 10px; }
.fmt-btn { background: transparent; border: 1px solid var(--bd); color: var(--tx3); font-size: 11px; padding: 2px 8px; border-radius: 4px; cursor: pointer; font-family: inherit; }
.fmt-btn:hover { border-color: var(--ac2); color: var(--tx1); }
.fmt-btn { background: none; border: 1px solid var(--bd); color: var(--tx2); font-size: 11px; padding: 1px 8px; border-radius: 4px; cursor: pointer; white-space: nowrap; }
.fmt-btn:hover, .fmt-btn.on { border-color: var(--ac2); color: var(--ac2); }
.fmt-btn:disabled { opacity: .5; cursor: default; }
.savebtn { border-color: var(--ac2); color: var(--ac2); font-weight: 600; }
.savebtn:hover:not(:disabled) { background: color-mix(in srgb, var(--ac) 12%, transparent); }
.savebtn:disabled { opacity: .45; }
.featwrap { display: inline-flex; align-items: center; gap: 4px; }
.featsel { background: var(--bg4); color: var(--tx); border: 1px solid var(--bd); border-radius: 4px; padding: 1px 4px; font-size: 11px; max-width: 200px; }
.save { font-size: 11px; line-height: 1; white-space: nowrap; }
.save.saveing { color: var(--warn); }
.save.saveok { color: var(--ok); }
.save.saveerr { color: var(--errtx); cursor: pointer; }
.save.fmtmsg { color: var(--tx3); }
.save.fmtmsg.ok { color: var(--ok); }
.save.runmsg { color: var(--ok); }
.twrap { position: relative; }
.toolsmenu { position: absolute; top: calc(100% + 6px); right: 0; z-index: 70; min-width: 190px; background: var(--bg1); border: 1px solid var(--bd); border-radius: 6px; box-shadow: 0 8px 26px rgba(0,0,0,.35); padding: 4px; display: flex; flex-direction: column; }
.mi { display: flex; align-items: center; gap: 6px; width: 100%; text-align: left; background: none; border: none; color: var(--tx); padding: 6px 10px; font-size: 12px; cursor: pointer; border-radius: 4px; font-family: inherit; white-space: nowrap; box-sizing: border-box; }
.mi:hover { background: var(--ac); color: var(--onac); }
.mi.on { color: var(--ac2); }
.mi:disabled { opacity: .5; cursor: default; }
.mi.has-sub { position: relative; }
.mi .caret { margin-left: auto; color: var(--tx6); }
.mi:hover .caret { color: var(--onac); }
.submenu { display: none; position: absolute; left: calc(100% - 6px); top: -5px; z-index: 71; min-width: 200px; background: var(--bg1); border: 1px solid var(--bd); border-radius: 6px; box-shadow: 0 8px 26px rgba(0,0,0,.35); padding: 4px; flex-direction: column; }
.mi.has-sub:hover > .submenu { display: flex; }
.submenu button { text-align: left; background: none; border: none; color: var(--tx); padding: 6px 10px; font-size: 12px; cursor: pointer; border-radius: 4px; font-family: inherit; white-space: nowrap; }
.submenu button:hover { background: var(--ac); color: var(--onac); }
.mi.run-t { color: var(--ok); }
.mi.none { color: var(--tx6); cursor: default; pointer-events: none; }
.mi.none:hover { background: none; color: var(--tx6); }
.curlpanel { position: absolute; top: 34px; right: 10px; bottom: 10px; width: 480px; z-index: 80; background: var(--bg1); border: 1px solid var(--bd); border-radius: 8px; box-shadow: 0 12px 40px rgba(0,0,0,.4); display: flex; flex-direction: column; overflow: hidden; }
.cph { display: flex; align-items: center; justify-content: space-between; padding: 8px 12px; background: var(--bg4); color: var(--tx1); font-weight: 600; }
.cpx { background: none; border: none; color: var(--tx3); font-size: 15px; cursor: pointer; }
.cpf { padding: 6px 12px; display: flex; flex-direction: column; gap: 4px; }
.cpf label { font-size: 11px; color: var(--tx3); }
.cpm, .cpi, .cpt { background: var(--bg3); color: var(--tx); border: 1px solid var(--bd); border-radius: 4px; padding: 5px 8px; font-family: ui-monospace, Consolas, monospace; font-size: 12px; }
.cpm { width: 100px; }
.cpt { width: 100%; resize: vertical; }
.cpacts { padding: 4px 12px; display: flex; gap: 10px; align-items: center; }
.cpsend { background: var(--ac); color: var(--onac); border: none; border-radius: 4px; padding: 6px 16px; cursor: pointer; font-weight: 600; }
.cpsend:disabled { opacity: .55; cursor: default; }
.cprun { color: var(--tx3); cursor: pointer; font-size: 12px; }
.cperr { color: var(--err); padding: 0 12px; font-size: 12px; }
.cpstat { color: var(--ok); padding: 6px 12px 0; font-size: 12px; font-weight: 600; }
.cpre { flex: 1; min-height: 0; overflow: auto; margin: 8px 12px 12px; padding: 10px; background: var(--bg3); border: 1px solid var(--bd); border-radius: 6px; font-family: ui-monospace, Consolas, monospace; font-size: 12px; white-space: pre-wrap; word-break: break-all; }
.seg { display: flex; gap: 2px; background: var(--bg2); border: 1px solid var(--bd3); border-radius: 4px; padding: 1px; }
.seg button { background: transparent; border: none; color: var(--tx3); font-size: 11px; padding: 2px 10px; cursor: pointer; border-radius: 3px; }
.seg button.on { background: var(--ac); color: var(--onac); }
.synctoggle { display: inline-flex; align-items: center; gap: 4px; font-size: 11px; color: var(--tx3); cursor: pointer; white-space: nowrap; user-select: none; }
.synctoggle input { margin: 0; }
.body { display: flex; flex-direction: column; flex: 1; min-height: 0; }
.body-split { flex-direction: row; }
.body-split > .pane, .body-split > .editor { min-width: 0; }
.body-split > .pane { flex: var(--split-left, 0.5) 1 0; }
.body-split > .editor { flex: var(--split-right, 0.5) 1 0; }
.splitter { flex: none; width: 6px; cursor: col-resize; background: var(--bd); touch-action: none; }
.splitter:hover { background: color-mix(in srgb, var(--ac) 55%, var(--bd)); }
.md-body :deep(.df-src-active) { outline: 2px solid color-mix(in srgb, var(--ac) 65%, transparent); outline-offset: 1px; border-radius: 3px; transition: outline-color .12s; }
.md-body :deep(.md-inline-edit-active) { outline: 2px dashed color-mix(in srgb, var(--ac) 75%, transparent); outline-offset: 2px; border-radius: 3px; background: color-mix(in srgb, var(--ac) 6%, transparent); cursor: text; }
@media (max-width: 720px) {
  .body.body-split { flex-direction: column; }
  .body-split > .pane, .body-split > .editor { flex: 1 1 0; }
  .splitter { display: none; }
}
.pane { flex: 1; min-height: 0; display: flex; flex-direction: column; }
.csv-pane { flex: 1; min-height: 0; display: flex; }
.scroll { flex: 1; overflow: auto; min-height: 0; padding: 14px 20px 40px; position: relative; contain: layout paint; }
.html-frame { display: block; width: 100%; height: 100%; border: none; background: #fff; }
.editor { flex: 1; min-height: 0; overflow: auto; }
.editor :deep(.cm-editor) { height: 100%; font-size: 12.5px; }
.editor :deep(.cm-editor.cm-focused) { outline: none; }
.editor :deep(.cm-selectionBackground),
.editor :deep(.cm-content ::selection) { background: color-mix(in srgb, var(--ac) 45%, transparent) !important; }
.editor :deep(.df-locate-hit) { background: rgba(255, 214, 10, .5); border-radius: 2px; }
.note { color: var(--tx3); padding: 16px; }
.note.err { color: var(--errtx); }
.detailpanel { flex: none; border-top: 1px solid var(--bd); background: var(--bg2); display: flex; flex-direction: column; max-height: 260px; }
.dph { display: flex; align-items: center; justify-content: space-between; padding: 4px 12px; background: var(--bg4); flex: none; }
.dpt { font-size: 11px; font-weight: 600; color: var(--tx1); }
.dbody { overflow: auto; padding: 8px 12px 12px; display: flex; flex-direction: column; gap: 6px; }
.drow { display: flex; align-items: center; gap: 8px; font-size: 12px; min-height: 20px; }
.dk { color: var(--tx3); flex: none; width: 66px; text-align: right; }
.dv { color: var(--tx); overflow: hidden; text-overflow: ellipsis; white-space: nowrap; flex: 1; min-width: 0; }
.dv.mono { font-family: ui-monospace, Consolas, monospace; }
.dv.warn { color: var(--err); }
.hashgo { flex: none; }
.hval { display: inline-flex; align-items: center; gap: 6px; }
.spin { width: 11px; height: 11px; flex: none; border: 2px solid var(--bd3); border-top-color: var(--ac); border-radius: 50%; animation: fp-spin .8s linear infinite; }
@keyframes fp-spin { to { transform: rotate(360deg); } }
.statusbar { flex: none; display: flex; align-items: center; gap: 14px; height: 24px; padding: 0 10px; border-top: 1px solid var(--bd); background: var(--bg2); overflow: hidden; white-space: nowrap; box-sizing: border-box; }
.st { font-size: 11px; line-height: 1; white-space: nowrap; overflow: hidden; text-overflow: ellipsis; }
.st.saveing { color: var(--warn); }
.st.saveok { color: var(--ok); }
.st.saveerr { color: var(--errtx); cursor: pointer; }
.st.toolmsg { color: var(--tx2); }
.st.toolmsg.err { color: var(--errtx); }
.binwrap { flex: 1; min-height: 0; display: flex; flex-direction: column; align-items: center; justify-content: center; gap: 10px; padding: 20px; }
.binic { font-size: 42px; line-height: 1; opacity: .5; }
.bintxt { color: var(--tx3); font-size: 13px; }
.binpath { color: var(--ac2); font-family: ui-monospace, Consolas, monospace; font-size: 12px; max-width: 92%; white-space: normal; word-break: break-all; text-align: center; line-height: 1.4; cursor: pointer; text-decoration: underline dotted; }
.binpath:hover { color: var(--ac); }
.binbtn { padding: 4px 14px; font-size: 12px; }
.diffpanel { position: relative; flex: none; display: flex; flex-direction: column; height: 380px; border-top: 1px solid var(--bd); background: var(--bg2); box-sizing: border-box; }
.diffresize { flex: none; height: 6px; margin-top: -3px; cursor: ns-resize; background: transparent; z-index: 2; }
.diffresize:hover { background: color-mix(in srgb, var(--ac) 45%, transparent); }
.diffcols { flex: none; display: flex; gap: 8px; padding: 8px 10px 0; }
.diffcol { flex: 1; min-width: 0; display: flex; flex-direction: column; gap: 4px; }
.dch { display: flex; align-items: center; justify-content: space-between; gap: 8px; flex: none; min-width: 0; }
.dct { font-size: 11px; color: var(--tx2); white-space: nowrap; overflow: hidden; text-overflow: ellipsis; }
.dct code { color: var(--ac2); font-family: ui-monospace, Consolas, monospace; }
.diffta { width: 100%; box-sizing: border-box; flex: none; --cm-min: 96px; }
.diffbar { flex: none; display: flex; align-items: center; gap: 10px; padding: 6px 10px; }
.diffstat { font-size: 11px; color: var(--tx2); }
.diffsp { flex: 1; }
.diffresult { flex: 1; min-height: 0; overflow: auto; margin: 0 10px 10px; background: var(--bg3); border: 1px solid var(--bd); border-radius: 6px; font-family: ui-monospace, Consolas, monospace; font-size: 12px; line-height: 1.5; }
.diffempty { color: var(--tx5); padding: 12px; }
.diffrow { display: flex; align-items: stretch; }
.diffrow .ln { flex: none; width: 46px; text-align: right; padding: 1px 6px; color: var(--tx5); background: var(--bg4); border-right: 1px solid var(--bd); user-select: none; }
.diffrow .side { flex: 1; min-width: 0; padding: 1px 8px; white-space: pre-wrap; word-break: break-all; }
.diffrow .side + .ln { border-left: 1px solid var(--bd); border-right: none; }
.diffrow .side .chg { background: color-mix(in srgb, var(--err) 32%, transparent); border-radius: 2px; }
.diffrow.del .side.left, .diffrow.ins .side.right, .diffrow.change .side { background: color-mix(in srgb, var(--err) 13%, transparent); }
.diffrow.del .side.right, .diffrow.ins .side.left { background: var(--bg4); }
.diffpicker { position: absolute; left: 10px; right: 10px; top: 34px; bottom: 10px; z-index: 81; background: var(--bg1); border: 1px solid var(--bd); border-radius: 6px; box-shadow: 0 12px 40px rgba(0,0,0,.4); display: flex; flex-direction: column; overflow: hidden; }
.dpkhead { display: flex; align-items: center; justify-content: space-between; gap: 8px; padding: 6px 12px; background: var(--bg4); flex: none; }
.dpkdir { color: var(--ac2); font-family: ui-monospace, Consolas, monospace; font-size: 11px; }
.dpklist { flex: 1; overflow: auto; padding: 4px; display: flex; flex-direction: column; }
.dpkitem { text-align: left; background: none; border: none; color: var(--tx); padding: 5px 10px; font-size: 12px; cursor: pointer; border-radius: 4px; font-family: ui-monospace, Consolas, monospace; white-space: nowrap; overflow: hidden; text-overflow: ellipsis; }
.dpkitem:hover { background: var(--ac); color: var(--onac); }
.dpkitem.dir { color: var(--ac2); }
.dpkempty { color: var(--tx5); padding: 8px 12px; }
</style>
