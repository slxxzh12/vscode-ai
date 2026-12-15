// @vitest-environment happy-dom
import { describe, it, expect, afterEach, vi } from 'vitest';
import { normalizeCoverPointer, attachCoverFx } from '@devflow/shared/markdown-cover-fx';

afterEach(() => {
  document.body.innerHTML = '';
  vi.restoreAllMocks();
});

function makeCover() {
  const el = document.createElement('div');
  el.className = 'df-ppt-cover';
  el.getBoundingClientRect = () => ({
    left: 100,
    top: 50,
    width: 200,
    height: 100,
    right: 300,
    bottom: 150,
    x: 100,
    y: 50,
    toJSON() {},
  }) as DOMRect;
  document.body.appendChild(el);
  return el;
}

describe('normalizeCoverPointer', () => {
  it('归一化并夹取到 0~1', () => {
    const rect = { left: 100, top: 50, width: 200, height: 100 };
    expect(normalizeCoverPointer(200, 100, rect)).toEqual({ x: 0.5, y: 0.5 });
    expect(normalizeCoverPointer(0, 0, rect)).toEqual({ x: 0, y: 0 });
    expect(normalizeCoverPointer(999, 999, rect)).toEqual({ x: 1, y: 1 });
  });

  it('尺寸为 0 或坐标非法时回落中心', () => {
    expect(normalizeCoverPointer(10, 10, { left: 0, top: 0, width: 0, height: 0 })).toEqual({ x: 0.5, y: 0.5 });
    expect(normalizeCoverPointer(Number.NaN, 10, { left: 0, top: 0, width: 200, height: 100 })).toEqual({ x: 0.5, y: 0.1 });
  });
});

describe('attachCoverFx', () => {
  it('指针移动更新 CSS 变量，离开复位，清理后可重复调用', async () => {
    const cover = makeCover();
    const cleanup = attachCoverFx(document.body);
    cover.dispatchEvent(new MouseEvent('pointermove', { clientX: 300, clientY: 150, bubbles: true }));
    await new Promise((r) => setTimeout(r, 40));
    expect(parseFloat(cover.style.getPropertyValue('--df-cover-mx'))).toBe(1);
    expect(parseFloat(cover.style.getPropertyValue('--df-cover-my'))).toBe(1);

    cover.dispatchEvent(new MouseEvent('pointerleave', { bubbles: true }));
    expect(parseFloat(cover.style.getPropertyValue('--df-cover-mx'))).toBe(0.5);
    expect(parseFloat(cover.style.getPropertyValue('--df-cover-my'))).toBe(0.5);

    cleanup();
    cleanup();
  });

  it('reduced-motion 时不挂监听并保持中心值', async () => {
    const cover = makeCover();
    const original = window.matchMedia;
    window.matchMedia = ((q: string) => ({
      matches: q.includes('prefers-reduced-motion'),
      media: q,
      onchange: null,
      addListener() {},
      removeListener() {},
      addEventListener() {},
      removeEventListener() {},
      dispatchEvent: () => false,
    })) as unknown as typeof window.matchMedia;
    try {
      const cleanup = attachCoverFx(cover);
      cover.dispatchEvent(new MouseEvent('pointermove', { clientX: 300, clientY: 150, bubbles: true }));
      await new Promise((r) => setTimeout(r, 40));
      expect(parseFloat(cover.style.getPropertyValue('--df-cover-mx'))).toBe(0.5);
      expect(parseFloat(cover.style.getPropertyValue('--df-cover-my'))).toBe(0.5);
      cleanup();
    } finally {
      window.matchMedia = original;
    }
  });

  it('非封面容器返回空清理函数', () => {
    const div = document.createElement('div');
    expect(() => attachCoverFx(div)()).not.toThrow();
    expect(() => attachCoverFx(null)()).not.toThrow();
  });
});
