// @vitest-environment happy-dom
import { describe, it, expect } from 'vitest';
import { pickDeepestByOffset, pickNearestByOffset, containsOffset, sourceRangeFromSelection } from './pickByOffset';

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

  it('pickNearestByOffset 在空白间隙取紧随其后的块，末尾取最后一块', () => {
    const el = root(
      '<p data-src-from="0" data-src-to="5">a</p>' +
        '<p data-src-from="10" data-src-to="15">b</p>',
    );
    expect(pickNearestByOffset(el, 7)?.textContent).toBe('b');
    expect(pickNearestByOffset(el, 15)?.textContent).toBe('b');
  });

  it('sourceRangeFromSelection 把预览文本选区映射为源码范围', () => {
    const el = root(
      '<p data-src-from="0" data-src-to="6">hello</p>' +
        '<p data-src-from="6" data-src-to="12">world</p>',
    );
    document.body.appendChild(el);
    const r = document.createRange();
    r.setStart(el.children[0].firstChild!, 1);
    r.setEnd(el.children[1].firstChild!, 3);
    const sel = window.getSelection()!;
    sel.removeAllRanges();
    sel.addRange(r);
    const mapped = sourceRangeFromSelection(el, sel);
    expect(mapped).not.toBeNull();
    expect(mapped!.from).toBe(0);
    expect(mapped!.to).toBe(12);
    expect(mapped!.el).toBe(el.children[0]);
    sel.removeAllRanges();
    el.remove();
  });

  it('sourceRangeFromSelection 单块部分选中也返回整块范围', () => {
    const el = root('<p data-src-from="2" data-src-to="9">hello</p>');
    document.body.appendChild(el);
    const r = document.createRange();
    r.setStart(el.children[0].firstChild!, 1);
    r.setEnd(el.children[0].firstChild!, 3);
    const sel = window.getSelection()!;
    sel.removeAllRanges();
    sel.addRange(r);
    const mapped = sourceRangeFromSelection(el, sel);
    expect(mapped).toMatchObject({ from: 2, to: 9 });
    sel.removeAllRanges();
    el.remove();
  });
});
