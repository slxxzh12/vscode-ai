// @vitest-environment happy-dom
import { describe, it, expect } from 'vitest';
import { renderMarkdown } from '../markdown';
import { editableBlockFromSelection, inlineEditTargetFromSelection, mapSelectionInBlock, projectMarkdown } from './inlineSourceMap';

function makeRoot(raw: string): HTMLDivElement {
  const root = document.createElement('div');
  root.innerHTML = renderMarkdown(raw, { projectId: '', fileDir: '', html: true, sourcePos: true });
  document.body.appendChild(root);
  return root;
}

function selectText(startNode: Node, startOffset: number, endNode: Node, endOffset: number): Selection {
  const range = document.createRange();
  range.setStart(startNode, startOffset);
  range.setEnd(endNode, endOffset);
  const sel = window.getSelection()!;
  sel.removeAllRanges();
  sel.addRange(range);
  return sel;
}

describe('Markdown 可见文本投影', () => {
  it('去掉标题/列表/引用/代码围栏并保留源码偏移', () => {
    expect(projectMarkdown('# Hi').text).toBe('Hi');
    expect(projectMarkdown('- item one').text).toBe('item one');
    expect(projectMarkdown('> quote text').text).toBe('quote text');
    expect(projectMarkdown('```js\nconst a = 1;\n```').text).toBe('const a = 1;\n');
  });

  it('去掉行内标记并记录语法元素范围', () => {
    const src = 'item **two** and `code` [lbl](http://a.com)';
    const p = projectMarkdown(src);
    expect(p.text).toBe('item two and code lbl');
    const bold = p.atoms.find((a) => src.slice(a.srcFrom, a.srcTo) === '**two**');
    expect(bold).toBeTruthy();
    const code = p.atoms.find((a) => src.slice(a.srcFrom, a.srcTo) === '`code`');
    expect(code).toBeTruthy();
    const link = p.atoms.find((a) => src.slice(a.srcFrom, a.srcTo) === '[lbl](http://a.com)');
    expect(link).toBeTruthy();
  });

  it('转义字符与 HTML 实体对齐可见文本', () => {
    expect(projectMarkdown('a \\* b').text).toBe('a * b');
    expect(projectMarkdown('a &amp; b').text).toBe('a & b');
  });
});

describe('块内选区映射到源码', () => {
  it('普通文字精确映射到选中范围', () => {
    const src = 'hello world';
    const mapped = mapSelectionInBlock(src, 'hello world', 6, 11);
    expect(mapped).toEqual({ from: 6, to: 11 });
  });

  it('选中行内加粗文字时扩展到完整 Markdown 元素', () => {
    const src = 'item **two**';
    const mapped = mapSelectionInBlock(src, 'item two', 5, 8);
    expect(src.slice(mapped!.from, mapped!.to)).toBe('**two**');
  });

  it('选中范围跨过加粗元素时包含起止标记，避免残留语法', () => {
    const src = 'item **two**';
    const mapped = mapSelectionInBlock(src, 'item two', 0, 8);
    expect(src.slice(mapped!.from, mapped!.to)).toBe('item **two**');
  });

  it('渲染文本与源码投影不一致时返回 null（由调用方回退整块）', () => {
    expect(mapSelectionInBlock('hello', 'HELLO', 0, 5)).toBeNull();
  });
});

describe('预览选区 → 源码编辑目标', () => {
  it('单块选中普通文字返回精确源码范围', () => {
    const raw = 'hello world\n';
    const root = makeRoot(raw);
    const p = root.querySelector('p')!;
    const text = p.firstChild!;
    const sel = selectText(text, 6, text, 11);
    const target = inlineEditTargetFromSelection(root, raw, sel);
    expect(target).toMatchObject({ from: 6, to: 11, exact: true, selectedText: 'world' });
    sel.removeAllRanges();
    root.remove();
  });

  it('单块选中加粗文字扩展到完整加粗标记', () => {
    const raw = '**bold** text\n';
    const root = makeRoot(raw);
    const strong = root.querySelector('strong')!;
    const text = strong.firstChild!;
    const sel = selectText(text, 0, text, 4);
    const target = inlineEditTargetFromSelection(root, raw, sel);
    expect(raw.slice(target!.from, target!.to)).toBe('**bold**');
    expect(target!.exact).toBe(true);
    sel.removeAllRanges();
    root.remove();
  });

  it('跨块选区返回首尾块整段源码', () => {
    const raw = 'hello world\n\n**bold** text\n';
    const root = makeRoot(raw);
    const p1 = root.querySelector('p')!;
    const strong = root.querySelector('strong')!;
    const sel = selectText(p1.firstChild!, 6, strong.firstChild!, 4);
    const target = inlineEditTargetFromSelection(root, raw, sel);
    expect(target!.from).toBe(0);
    expect(target!.to).toBe(raw.trimEnd().length);
    expect(target!.exact).toBe(false);
    sel.removeAllRanges();
    root.remove();
  });

  it('无法映射时回退为整块源码', () => {
    const raw = 'hello world\n';
    const root = document.createElement('div');
    root.innerHTML = '<p data-src-from="0" data-src-to="12">HELLO WORLD</p>';
    document.body.appendChild(root);
    const p = root.querySelector('p')!;
    const sel = selectText(p.firstChild!, 0, p.firstChild!, 5);
    const target = inlineEditTargetFromSelection(root, raw, sel);
    expect(target).toMatchObject({ from: 0, to: 11, exact: false });
    sel.removeAllRanges();
    root.remove();
  });

  it('纯空白选区不弹出编辑目标', () => {
    const raw = 'hello world\n';
    const root = makeRoot(raw);
    const text = root.querySelector('p')!.firstChild!;
    const sel = selectText(text, 5, text, 6);
    expect(inlineEditTargetFromSelection(root, raw, sel)).toBeNull();
    sel.removeAllRanges();
    root.remove();
  });

  it('点击（折叠光标）也能定位到所在块用于原地编辑', () => {
    const raw = 'hello world\n\n```sql\nSELECT 1;\n```\n';
    const root = makeRoot(raw);
    const p = root.querySelector('p')!;
    const sel = selectText(p.firstChild!, 3, p.firstChild!, 3);
    const block = editableBlockFromSelection(root, raw, sel);
    expect(block?.element).toBe(p);
    expect(block?.source).toBe('hello world');
    sel.removeAllRanges();
    root.remove();
  });
});
