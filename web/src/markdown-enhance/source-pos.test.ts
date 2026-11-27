// @vitest-environment happy-dom
import { describe, it, expect } from 'vitest';
import { nextTick } from 'vue';
import { createMarkdown } from '@devflow/shared/markdown';
import { enhanceMarkdown, disposeMarkdown } from './index';
import { renderMarkdown } from '../markdown';

function render(src: string, sourcePos: boolean): HTMLDivElement {
  const md = createMarkdown();
  const host = document.createElement('div');
  host.innerHTML = md.render(src, { opt: { sourcePos } });
  return host;
}

function span(host: HTMLDivElement, sel: string): { from: number; to: number } {
  const el = host.querySelector(sel) as HTMLElement;
  return { from: Number(el.dataset.srcFrom), to: Number(el.dataset.srcTo) };
}

describe('Markdown 源码偏移（sourcePos）', () => {
  it('默认不输出 data-src 偏移', () => {
    const host = render('# Hi\n\nhello world\n', false);
    expect(host.querySelector('[data-src-from]')).toBeNull();
  });

  it('块级元素带绝对偏移', () => {
    const src = '# Hi\n\nhello world\n';
    const host = render(src, true);
    const h1 = span(host, 'h1');
    const p = span(host, 'p');
    expect(src.slice(h1.from, h1.to)).toContain('# Hi');
    expect(src.slice(p.from, p.to)).toContain('hello world');
    expect(h1.from).toBe(0);
    expect(p.from).toBeGreaterThan(h1.from);
  });

  it('表头单元格偏移精确到文字', () => {
    const src = '| A | B |\n| --- | --- |\n| 1 | 2 |\n';
    const host = render(src, true);
    const ths = Array.from(host.querySelectorAll('thead th')) as HTMLElement[];
    expect(src.slice(Number(ths[0].dataset.srcFrom), Number(ths[0].dataset.srcTo)).trim()).toBe('A');
    expect(src.slice(Number(ths[1].dataset.srcFrom), Number(ths[1].dataset.srcTo)).trim()).toBe('B');
  });

  it('数据单元格偏移精确到文字', () => {
    const src = '| A | B |\n| --- | --- |\n| x | y |\n';
    const host = render(src, true);
    const tds = Array.from(host.querySelectorAll('tbody td')) as HTMLElement[];
    expect(src.slice(Number(tds[0].dataset.srcFrom), Number(tds[0].dataset.srcTo)).trim()).toBe('x');
    expect(src.slice(Number(tds[1].dataset.srcFrom), Number(tds[1].dataset.srcTo)).trim()).toBe('y');
  });

  it('转义竖线 |-| 不拆列，单元格仍精确', () => {
    const src = '| A | B |\n| --- | --- |\n| x | y \\| z |\n';
    const host = render(src, true);
    const tds = Array.from(host.querySelectorAll('tbody td')) as HTMLElement[];
    expect(src.slice(Number(tds[1].dataset.srcFrom), Number(tds[1].dataset.srcTo)).trim()).toBe('y \\| z');
  });

  it('含空单元格时列对齐仍正确', () => {
    const src = '| A | B | C |\n| --- | --- | --- |\n|  | mid |  |\n';
    const host = render(src, true);
    const tds = Array.from(host.querySelectorAll('tbody td')) as HTMLElement[];
    expect(src.slice(Number(tds[1].dataset.srcFrom), Number(tds[1].dataset.srcTo)).trim()).toBe('mid');
  });

  it('renderMarkdown 经 DOMPurify 后仍保留偏移', () => {
    const src = '| A | B |\n| --- | --- |\n| x | y |\n';
    const html = renderMarkdown(src, { projectId: '', fileDir: '', html: true, sourcePos: true });
    const host = document.createElement('div');
    host.innerHTML = html;
    const td = host.querySelector('tbody td') as HTMLElement | null;
    expect(td?.dataset.srcFrom).toBeTruthy();
    expect(src.slice(Number(td!.dataset.srcFrom), Number(td!.dataset.srcTo)).trim()).toBe('x');
  });

  it('表格增强（Element Plus）后单元格仍保留源码偏移', async () => {
    const src = '| A | B |\n| --- | --- |\n| x | y |\n';
    const host = document.createElement('div');
    host.innerHTML = createMarkdown().render(src, { opt: { sourcePos: true } });
    document.body.appendChild(host);
    await enhanceMarkdown(host);
    await nextTick();
    const cells = Array.from(host.querySelectorAll('.md-el-table [data-src-from]')) as HTMLElement[];
    expect(cells.length).toBeGreaterThan(0);
    const hit = cells.find((c) => src.slice(Number(c.dataset.srcFrom), Number(c.dataset.srcTo)).trim() === 'y');
    expect(hit).toBeTruthy();
    disposeMarkdown(host);
    host.remove();
  });
});
