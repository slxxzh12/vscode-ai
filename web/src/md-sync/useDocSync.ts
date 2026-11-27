import { EditorView } from '@codemirror/view';
import type { Ref } from 'vue';
import { pickDeepestByOffset } from './pickByOffset';

export interface DocSyncOptions {
  preview: () => HTMLElement | null;
  view: () => EditorView | null;
  active: () => boolean;
  autoScroll: Ref<boolean>;
}

const ACTIVE_CLASS = 'df-src-active';

function readFrom(el: HTMLElement): number | null {
  const raw = el.getAttribute('data-src-from');
  if (raw == null) return null;
  const n = Number(raw);
  return Number.isFinite(n) ? n : null;
}

// 预览 ↔ 源码双向联动：点击定位、光标高亮、滚动跟随。
export function useDocSync(opts: DocSyncOptions) {
  let previewEl: HTMLElement | null = null;
  let scrollerEl: HTMLElement | null = null;
  let current: HTMLElement | null = null;
  let syncing = false;

  function setActive(el: HTMLElement | null) {
    if (current === el) return;
    current?.classList.remove(ACTIVE_CLASS);
    current = el;
    current?.classList.add(ACTIVE_CLASS);
  }

  function locateSource(offset: number) {
    const v = opts.view();
    if (!v) return;
    const pos = Math.max(0, Math.min(offset, v.state.doc.length));
    v.dispatch({ selection: { anchor: pos, head: pos }, scrollIntoView: true });
    v.focus();
  }

  function onClick(ev: MouseEvent) {
    if (!opts.active()) return;
    if (ev.defaultPrevented || ev.button !== 0 || ev.metaKey || ev.ctrlKey || ev.shiftKey || ev.altKey) return;
    const target = ev.target as HTMLElement | null;
    if (!target) return;
    if (target.closest('a[href], button, input, select, textarea')) return;
    const el = target.closest('[data-src-from]') as HTMLElement | null;
    if (!el) return;
    const from = readFrom(el);
    if (from == null) return;
    ev.preventDefault();
    setActive(el);
    locateSource(from);
  }

  function onPreviewScroll() {
    if (!opts.active() || syncing) return;
    const v = opts.view();
    const p = previewEl;
    if (!v || !p) return;
    const top = p.getBoundingClientRect().top;
    let target: HTMLElement | null = null;
    for (const el of Array.from(p.querySelectorAll<HTMLElement>('[data-src-from]'))) {
      if (el.getBoundingClientRect().bottom >= top) { target = el; break; }
    }
    if (!target) return;
    const from = readFrom(target);
    if (from == null) return;
    syncing = true;
    v.dispatch({ effects: EditorView.scrollIntoView(from, { y: 'start' }) });
    requestAnimationFrame(() => { syncing = false; });
  }

  function onEditorScroll() {
    if (!opts.active() || syncing) return;
    const v = opts.view();
    const p = previewEl;
    if (!v || !p) return;
    const rect = v.scrollDOM.getBoundingClientRect();
    const pos = v.posAtCoords({ x: rect.left + 4, y: rect.top + 4 });
    if (pos == null) return;
    const el = pickDeepestByOffset(p, pos);
    if (!el) return;
    syncing = true;
    const pRect = p.getBoundingClientRect();
    const eRect = el.getBoundingClientRect();
    p.scrollTop += eRect.top - pRect.top;
    requestAnimationFrame(() => { syncing = false; });
  }

  function attachPreview(el: HTMLElement | null) {
    if (previewEl === el) return;
    detachPreview();
    previewEl = el;
    if (!el) return;
    el.addEventListener('click', onClick, true);
    el.addEventListener('scroll', onPreviewScroll, { passive: true });
  }

  function detachPreview() {
    if (!previewEl) return;
    previewEl.removeEventListener('click', onClick, true);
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
    if (!opts.active()) return;
    const p = previewEl;
    if (!p) return;
    const el = pickDeepestByOffset(p, offset);
    setActive(el);
    if (!el || !opts.autoScroll.value) return;
    const pRect = p.getBoundingClientRect();
    const eRect = el.getBoundingClientRect();
    const above = eRect.top < pRect.top;
    const below = eRect.bottom > pRect.bottom;
    if (!above && !below) return;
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
