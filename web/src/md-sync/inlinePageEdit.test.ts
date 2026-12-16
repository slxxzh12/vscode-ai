// @vitest-environment happy-dom
import { describe, it, expect } from 'vitest';
import { serializeEditableBlock } from './inlinePageEdit';

function el(html: string): HTMLElement {
  const host = document.createElement('div');
  host.innerHTML = html;
  document.body.appendChild(host);
  return host.firstElementChild as HTMLElement;
}

function cleanup(node: HTMLElement): void {
  (node.parentElement || node).remove();
}

describe('serializeEditableBlock', () => {
  it('段落保留行内加粗/行内代码', () => {
    const p = el('<p>hello <strong>world</strong> and <code>x</code></p>');
    expect(serializeEditableBlock(p, 'hello **world** and `x`')).toBe('hello **world** and `x`');
    cleanup(p);
  });

  it('标题保留 # 前缀', () => {
    const h = el('<h2>Title</h2>');
    expect(serializeEditableBlock(h, '## Title')).toBe('## Title');
    cleanup(h);
  });

  it('列表项保留列表标记与续行缩进', () => {
    const li = el('<li>item <strong>two</strong></li>');
    expect(serializeEditableBlock(li, '- item **two**')).toBe('- item **two**');
    cleanup(li);
  });

  it('引用段落保留每行 > 前缀', () => {
    const p = el('<p>line1<br>line2</p>');
    expect(serializeEditableBlock(p, '> line1\n> line2')).toBe('> line1  \n> line2');
    cleanup(p);
  });

  it('表格单元格保留加粗并转义竖线', () => {
    const host = el('<div class="el-table"><span data-src-from="0" data-src-to="3"><strong>y</strong> | z</span></div>');
    const span = host.querySelector('span') as HTMLElement;
    expect(serializeEditableBlock(span, '**y** | z')).toBe('**y** \\| z');
    cleanup(host);
  });

  it('链接/图片优先使用原始地址属性', () => {
    const p = el('<p><a href="/api/raw?project=p&amp;path=docs%2Fother.md" data-md-href="./other.md">doc</a></p>');
    expect(serializeEditableBlock(p, '[doc](./other.md)')).toBe('[doc](./other.md)');
    cleanup(p);
    const p2 = el('<p><img src="/api/raw?path=a.png" data-md-src="a.png" alt="a" width="300"></p>');
    expect(serializeEditableBlock(p2, '![a](a.png){width=300}')).toBe('![a](a.png){width=300}');
    cleanup(p2);
  });

  it('浏览器换行 div 转为 Markdown 换行', () => {
    const p = el('<p>a<div>b</div></p>');
    expect(serializeEditableBlock(p, 'a\nb')).toBe('a\nb');
    cleanup(p);
  });

  it('嵌套列表保留缩进与标记', () => {
    const li = el('<li>parent<ul><li>child</li></ul></li>');
    expect(serializeEditableBlock(li, '- parent\n  - child')).toBe('- parent\n  - child');
    cleanup(li);
  });

  it('代码块保留围栏与语言，并能写回修改后的代码', () => {
    const pre = el('<pre data-src-from="0" data-src-to="20"><code class="hljs language-sql"><span class="hljs-keyword">SELECT</span> 1;\n</code></pre>');
    const src = '```sql\nSELECT 1;\n```';
    expect(serializeEditableBlock(pre, src)).toBe(src);
    (pre.querySelector('code') as HTMLElement).textContent = 'SELECT 2;\n';
    expect(serializeEditableBlock(pre, src)).toBe('```sql\nSELECT 2;\n```');
    cleanup(pre);
  });

  it('代码块编辑后换行不会丢失', () => {
    const pre = el('<pre><code>line1<div>line2</div></code></pre>');
    expect(serializeEditableBlock(pre, '```\nline1\nline2\n```')).toBe('```\nline1\nline2\n```');
    cleanup(pre);
  });
});
