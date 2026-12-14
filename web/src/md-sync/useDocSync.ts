import { EditorView } from '@codemirror/view';
import { Transaction } from '@codemirror/state';
import type { Ref } from 'vue';
import { pickDeepestByOffset, pickNearestByOffset, sourceRangeFromSelection } from './pickByOffset';

export interface DocSyncOptions {
  preview: () => HTMLElement | null;
  view: () => EditorView | null;
  active: () => boolean;
  autoScroll: Ref<boolean>;
}

const ACTIVE_CLASS = 'df-src-active';
const SCROLL_GUARD_MS = 120;

function now(): number {
  return Date.now();
}

function readFrom(el: HTMLElement): number | null {
  const raw = el.getAttribute('data-src-from');
  if (raw == null) return null;
  const n = Number(raw);
  return Number.isFinite(n) ? n : null;
}

function readTo(el: HTMLElement): number | null {
  const raw = el.getAttribute('data-src-to');
  if (raw == null) return null;
  const n = Number(raw);
  return Number.isFinite(n) ? n : null;
}

function depthOf(el: Element): number {
  let d = 0;
  for (let p = el.parentElement; p; p = p.parentElement) d++;
  return d;
}

function topVisibleElement(p: HTMLElement): HTMLElement | null {
  const top = p.getBoundingClientRect().top;
  let best: HTMLElement | null = null;
  let bestSpan = Number.POSITIVE_INFINITY;
  let bestDepth = -1;
  let below: HTMLElement | null = null;
  let belowTop = Number.POSITIVE_INFINITY;
  for (const el of Array.from(p.querySelectorAll<HTMLElement>('[data-src-from]'))) {
    const from = readFrom(el);
    const to = readTo(el);
    if (from == null) continue;
    const rect = el.getBoundingClientRect();
    if (rect.width <= 0 && rect.height <= 0) continue;
    if (rect.top <= top + 0.5 && rect.bottom > top + 0.5) {
      const span = to != null && to > from ? to - from : Number.POSITIVE_INFINITY;
      const depth = depthOf(el);
      if (span < bestSpan || (span === bestSpan && depth > bestDepth)) {
        best = el;
        bestSpan = span;
        bestDepth = depth;
      }
    }
    if (rect.top >= top - 0.5 && rect.top < belowTop) {
      below = el;
      belowTop = rect.top;
    }
  }
  return best || below;
}

function sourcePosAtY(el: HTMLElement, y: number): number | null {
  const from = readFrom(el);
  if (from == null) return null;
  const to = readTo(el);
  if (to == null || to <= from) return from;
  const rect = el.getBoundingClientRect();
  if (rect.height <= 0) return from;
  const ratio = Math.min(1, Math.max(0, (y - rect.top) / rect.height));
  const pos = from + Math.floor((to - from) * ratio);
  return Math.min(pos, to - 1);
}

// 预览 ↔ 源码双向联动：点击/选择定位、光标高亮、双向滚动跟随。
export function useDocSync(opts: DocSyncOptions) {
  let previewEl: HTMLElement | null = null;
  let scrollerEl: HTMLElement | null = null;
  let current: HTMLElement | null = null;
  let suppressEditorSelection = false;
  let editorScrollGuardUntil = 0;
  let previewScrollGuardUntil = 0;

  function setActive(el: HTMLElement | null) {
    if (current === el) return;
    current?.classList.remove(ACTIVE_CLASS);
    current = el;
    current?.classList.add(ACTIVE_CLASS);
  }

  // 选中源码中与预览块对应的整段范围（蓝色选中）；末尾空白/换行裁掉，避免连到下一块。
  function locateSource(from: number, to: number | null, focus = true) {
    const v = opts.view();
    if (!v) return;
    const doc = v.state.doc;
    const start = Math.max(0, Math.min(from, doc.length));
    let end = to == null ? start : Math.max(start, Math.min(to, doc.length));
    if (end > start) {
      const trimmed = doc.sliceString(start, end).replace(/\s+$/, '').length;
      end = start + trimmed;
    }
    editorScrollGuardUntil = now() + SCROLL_GUARD_MS;
    if (focus) v.focus();
    suppressEditorSelection = true;
    try {
      v.dispatch({
        selection: { anchor: start, head: end },
        effects: EditorView.scrollIntoView(start, { y: 'start' }),
        annotations: Transaction.addToHistory.of(false),
      });
    } finally {
      suppressEditorSelection = false;
    }
  }

  function selectionSource(): { from: number; to: number; el: HTMLElement } | null {
    const p = previewEl;
    if (!p || typeof window === 'undefined') return null;
    const sel = window.getSelection();
    if (!sel || sel.isCollapsed) return null;
    return sourceRangeFromSelection(p, sel);
  }

  function syncSelectionFromPreview() {
    if (!opts.active()) return;
    const mapped = selectionSource();
    if (!mapped) return;
    setActive(mapped.el);
    locateSource(mapped.from, mapped.to, false);
  }

  function onClick(ev: MouseEvent) {
    if (!opts.active()) return;
    if (ev.defaultPrevented || ev.button !== 0 || ev.metaKey || ev.ctrlKey || ev.shiftKey || ev.altKey) return;
    const target = ev.target as HTMLElement | null;
    if (!target) return;
    if (target.closest('a[href], button, input, select, textarea')) return;
    if (selectionSource()) return;
    const el = target.closest('[data-src-from]') as HTMLElement | null;
    if (!el) return;
    const from = readFrom(el);
    if (from == null) return;
    ev.preventDefault();
    setActive(el);
    locateSource(from, readTo(el), true);
  }

  function onPreviewMouseUp(ev: MouseEvent) {
    if (!opts.active() || ev.button !== 0) return;
    const target = ev.target as HTMLElement | null;
    if (target?.closest('button, input, select, textarea')) return;
    syncSelectionFromPreview();
  }

  function onPreviewKeyUp() {
    if (!opts.active()) return;
    syncSelectionFromPreview();
  }

  function onPreviewScroll() {
    if (!opts.active() || now() < previewScrollGuardUntil) return;
    const v = opts.view();
    const p = previewEl;
    if (!v || !p) return;
    const target = topVisibleElement(p);
    if (!target) return;
    const pos = sourcePosAtY(target, p.getBoundingClientRect().top + 1);
    if (pos == null) return;
    setActive(target);
    editorScrollGuardUntil = now() + SCROLL_GUARD_MS;
    v.dispatch({ effects: EditorView.scrollIntoView(pos, { y: 'start' }) });
  }

  function onEditorScroll() {
    if (!opts.active() || now() < editorScrollGuardUntil) return;
    const v = opts.view();
    const p = previewEl;
    if (!v || !p) return;
    const rect = v.scrollDOM.getBoundingClientRect();
    const pos = v.posAtCoords({ x: rect.left + 4, y: rect.top + 4 });
    if (pos == null) return;
    const el = pickDeepestByOffset(p, pos) || pickNearestByOffset(p, pos);
    if (!el) return;
    setActive(el);
    const from = readFrom(el);
    if (from == null) return;
    const to = readTo(el);
    const eRect = el.getBoundingClientRect();
    const pRect = p.getBoundingClientRect();
    let ratio = 0;
    if (to != null && to > from) ratio = Math.min(1, Math.max(0, (pos - from) / (to - from)));
    const targetY = eRect.top + eRect.height * ratio;
    const delta = targetY - pRect.top;
    if (Math.abs(delta) < 0.5) return;
    previewScrollGuardUntil = now() + SCROLL_GUARD_MS;
    p.scrollTop += delta;
  }

  function attachPreview(el: HTMLElement | null) {
    if (previewEl === el) return;
    detachPreview();
    previewEl = el;
    if (!el) return;
    el.addEventListener('click', onClick, true);
    el.addEventListener('mouseup', onPreviewMouseUp, true);
    el.addEventListener('keyup', onPreviewKeyUp, true);
    el.addEventListener('scroll', onPreviewScroll, { passive: true });
  }

  function detachPreview() {
    if (!previewEl) return;
    previewEl.removeEventListener('click', onClick, true);
    previewEl.removeEventListener('mouseup', onPreviewMouseUp, true);
    previewEl.removeEventListener('keyup', onPreviewKeyUp, true);
    previewEl.removeEventListener('scroll', onPreviewScroll);
    previewEl = null;
  }

  function attachEditor(v: EditorView | null) {
    const next = v?.scrollDOM ?? null;
    if (scrollerEl === next) return;
    if (scrollerEl) scrollerEl.removeEventListener('scroll', onEditorScroll);
    scrollerEl = next;
    if (scrollerEl) scrollerEl.addEventListener('scroll', onEditorScroll, { passive: true });
  }

  function onEditorSelection(offset: number) {
    if (!opts.active() || suppressEditorSelection) return;
    const p = previewEl;
    if (!p) return;
    const el = pickDeepestByOffset(p, offset) || pickNearestByOffset(p, offset);
    setActive(el);
    if (!el || !opts.autoScroll.value) return;
    const pRect = p.getBoundingClientRect();
    const eRect = el.getBoundingClientRect();
    const above = eRect.top < pRect.top;
    const below = eRect.bottom > pRect.bottom;
    if (!above && !below) return;
    previewScrollGuardUntil = now() + SCROLL_GUARD_MS;
    p.scrollTop += eRect.top - pRect.top - (below ? p.clientHeight - eRect.height : 0);
  }

  function dispose() {
    detachPreview();
    if (scrollerEl) scrollerEl.removeEventListener('scroll', onEditorScroll);
    scrollerEl = null;
    setActive(null);
  }

  return { attachPreview, attachEditor, onEditorSelection, setActive, dispose };
}
