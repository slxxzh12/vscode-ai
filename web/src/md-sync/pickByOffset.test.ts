// @vitest-environment happy-dom
import { describe, it, expect } from 'vitest';
import { pickDeepestByOffset, containsOffset } from './pickByOffset';

function root(html: string): HTMLElement {
  const el = document.createElement('div');
  el.innerHTML = html;
  return el;
}

describe('source offset sync', () => {
  it('containsOffset 用半开区间，空范围按点命中', () => {
    expect(containsOffset({ from: 2, to: 10 }, 2)).toBe(true);
    expect(containsOffset({ from: 2, to: 10 }, 9)).toBe(true);
    expect(containsOffset({ from: 2, to: 10 }, 10)).toBe(false);
    expect(containsOffset({ from: 5, to: 5 }, 5)).toBe(true);
    expect(containsOffset({ from: 5, to: 5 }, 4)).toBe(false);
  });

  it('返回包含偏移的最深（范围最小）元素', () => {
    const el = root(
      '<blockquote data-src-from="0" data-src-to="50">' +
        '<p data-src-from="2" data-src-to="20">hi</p>' +
        '</blockquote>',
    );
    expect(pickDeepestByOffset(el, 10)?.tagName).toBe('P');
    expect(pickDeepestByOffset(el, 30)?.tagName).toBe('BLOCKQUOTE');
    expect(pickDeepestByOffset(el, 99)).toBeNull();
  });

  it('空单元格在自身位置命中', () => {
    const el = root('<table><tbody><tr><td data-src-from="5" data-src-to="5"></td></tr></tbody></table>');
    expect(pickDeepestByOffset(el, 5)?.tagName).toBe('TD');
  });

  it('忽略非法偏移属性', () => {
    const el = root('<p data-src-from="x" data-src-to="y">a</p>');
    expect(pickDeepestByOffset(el, 1)).toBeNull();
  });
});
