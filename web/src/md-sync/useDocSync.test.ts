// @vitest-environment happy-dom
import { describe, it, expect, vi, afterEach } from 'vitest';
import { ref } from 'vue';
import { useDocSync } from './useDocSync';
import type { EditorView } from '@codemirror/view';

function rect(top: number, bottom: number, left = 0, right = 100): DOMRect {
  return {
    x: left, y: top, top, left, right, bottom,
    width: right - left, height: bottom - top,
    toJSON: () => ({}),
  } as DOMRect;
}

function fakeView(doc: string) {
  const scrollDOM = document.createElement('div');
  scrollDOM.getBoundingClientRect = () => rect(0, 200);
  const state = {
    doc: {
      length: doc.length,
      sliceString: (from: number, to: number) => doc.slice(from, to),
    },
  };
  return {
    state,
    scrollDOM,
    dispatch: vi.fn(),
    focus: vi.fn(),
    posAtCoords: vi.fn(() => null as number | null),
  };
}

function mount(html: string): HTMLElement {
  const el = document.createElement('div');
  el.innerHTML = html;
  el.getBoundingClientRect = () => rect(0, 200);
  document.body.appendChild(el);
  return el;
}

function click(el: Element) {
  el.dispatchEvent(new MouseEvent('click', { bubbles: true, button: 0 }));
}

const cleanups: HTMLElement[] = [];
afterEach(() => {
  for (const el of cleanups.splice(0)) el.remove();
  window.getSelection()?.removeAllRanges();
});

function mountTracked(html: string): HTMLElement {
  const el = mount(html);
  cleanups.push(el);
  return el;
}

describe('useDocSync 点击/选择预览联动源码', () => {
  it('点击左侧块 → 选中对应源码整段范围（裁掉末尾换行）', () => {
    const doc = 'hello\nworld\n';
    const preview = mountTracked(
      '<p data-src-from="0" data-src-to="6">hello</p>' +
        '<p data-src-from="6" data-src-to="12">world</p>',
    );
    const view = fakeView(doc);
    const sync = useDocSync({
      preview: () => preview,
      view: () => view as unknown as EditorView,
      active: () => true,
      autoScroll: ref(true),
    });
    sync.attachPreview(preview);
    click(preview.children[0]);

    expect(view.dispatch).toHaveBeenCalledTimes(1);
    const tr = view.dispatch.mock.calls[0][0];
    expect(tr.selection).toEqual({ anchor: 0, head: 5 });
    const ann = tr.annotations as unknown;
    const noHistory = Array.isArray(ann)
      ? ann.some((a) => (a as { value?: unknown })?.value === false)
      : (ann as { value?: unknown } | undefined)?.value === false;
    expect(noHistory).toBe(true);
    expect(view.focus).toHaveBeenCalled();
    sync.dispose();
  });

  it('第二块按自身偏移选中，不连到下一块', () => {
    const doc = 'hello\nworld\n';
    const preview = mountTracked('<p data-src-from="6" data-src-to="12">world</p>');
    const view = fakeView(doc);
    const sync = useDocSync({
      preview: () => preview,
      view: () => view as unknown as EditorView,
      active: () => true,
      autoScroll: ref(true),
    });
    sync.attachPreview(preview);
    click(preview.children[0]);

    const tr = view.dispatch.mock.calls[0][0];
    expect(tr.selection).toEqual({ anchor: 6, head: 11 });
    sync.dispose();
  });

  it('左键拖选预览文本 → 右侧源码蓝色选中对应范围（不抢焦点）', () => {
    const doc = 'hello\nworld\n';
    const preview = mountTracked(
      '<p data-src-from="0" data-src-to="6">hello</p>' +
        '<p data-src-from="6" data-src-to="12">world</p>',
    );
    const view = fakeView(doc);
    const sync = useDocSync({
      preview: () => preview,
      view: () => view as unknown as EditorView,
      active: () => true,
      autoScroll: ref(true),
    });
    sync.attachPreview(preview);
    const r = document.createRange();
    r.setStart(preview.children[0].firstChild!, 1);
    r.setEnd(preview.children[0].firstChild!, 4);
    const sel = window.getSelection()!;
    sel.removeAllRanges();
    sel.addRange(r);
    preview.children[0].dispatchEvent(new MouseEvent('mouseup', { bubbles: true, button: 0 }));

    expect(view.dispatch).toHaveBeenCalledTimes(1);
    const tr = view.dispatch.mock.calls[0][0];
    expect(tr.selection).toEqual({ anchor: 0, head: 5 });
    expect(view.focus).not.toHaveBeenCalled();
    sync.dispose();
  });

  it('缺少 data-src-to 时退化为光标定位', () => {
    const doc = 'hello world';
    const preview = mountTracked('<p data-src-from="3">llo</p>');
    const view = fakeView(doc);
    const sync = useDocSync({
      preview: () => preview,
      view: () => view as unknown as EditorView,
      active: () => true,
      autoScroll: ref(true),
    });
    sync.attachPreview(preview);
    click(preview.children[0]);

    const tr = view.dispatch.mock.calls[0][0];
    expect(tr.selection).toEqual({ anchor: 3, head: 3 });
    sync.dispose();
  });

  it('非联动（active=false）时不响应点击', () => {
    const preview = mountTracked('<p data-src-from="0" data-src-to="5">hello</p>');
    const view = fakeView('hello');
    const sync = useDocSync({
      preview: () => preview,
      view: () => view as unknown as EditorView,
      active: () => false,
      autoScroll: ref(true),
    });
    sync.attachPreview(preview);
    click(preview.children[0]);
    expect(view.dispatch).not.toHaveBeenCalled();
    sync.dispose();
  });
});

describe('useDocSync 双向滚动联动', () => {
  it('预览滚动 → 源码滚到当前可见块对应位置', () => {
    const preview = mountTracked(
      '<p data-src-from="0" data-src-to="6">hello</p>' +
        '<p data-src-from="6" data-src-to="12">world</p>',
    );
    preview.getBoundingClientRect = () => rect(0, 100);
    const p1 = preview.children[0] as HTMLElement;
    const p2 = preview.children[1] as HTMLElement;
    p1.getBoundingClientRect = () => rect(-50, -10);
    p2.getBoundingClientRect = () => rect(10, 60);
    const view = fakeView('hello\nworld\n');
    const sync = useDocSync({
      preview: () => preview,
      view: () => view as unknown as EditorView,
      active: () => true,
      autoScroll: ref(true),
    });
    sync.attachPreview(preview);
    preview.dispatchEvent(new Event('scroll'));
    expect(view.dispatch).toHaveBeenCalledTimes(1);
    expect(view.dispatch.mock.calls[0][0].effects).toBeTruthy();
    expect(p2.classList.contains('df-src-active')).toBe(true);
    sync.dispose();
  });

  it('源码滚动 → 预览滚到当前源码位置对应块', () => {
    const preview = mountTracked(
      '<p data-src-from="0" data-src-to="6">hello</p>' +
        '<p data-src-from="6" data-src-to="12">world</p>',
    );
    preview.getBoundingClientRect = () => rect(0, 200);
    Object.defineProperty(preview, 'clientHeight', { value: 200, configurable: true });
    const p1 = preview.children[0] as HTMLElement;
    const p2 = preview.children[1] as HTMLElement;
    p1.getBoundingClientRect = () => rect(0, 40);
    p2.getBoundingClientRect = () => rect(100, 140);
    document.body.appendChild(preview);
    const view = fakeView('hello\nworld\n');
    view.posAtCoords.mockReturnValue(6);
    const sync = useDocSync({
      preview: () => preview,
      view: () => view as unknown as EditorView,
      active: () => true,
      autoScroll: ref(true),
    });
    sync.attachPreview(preview);
    sync.attachEditor(view as unknown as EditorView);
    view.scrollDOM.dispatchEvent(new Event('scroll'));
    expect(preview.scrollTop).toBe(100);
    // 程序触发的预览滚动事件不能回弹源码
    preview.dispatchEvent(new Event('scroll'));
    expect(view.dispatch).not.toHaveBeenCalled();
    expect(p2.classList.contains('df-src-active')).toBe(true);
    sync.dispose();
  });
});
