import { describe, expect, it } from 'vitest';
import { renderMarkdown, resolveMarkdownTarget } from '../src/core/render';

describe('renderMarkdown', () => {
  it('renders mermaid blocks', () => {
    const html = renderMarkdown('```mermaid\npie\n  "a": 1\n```');
    expect(html).toContain('class="mermaid"');
  });

  it('rewrites relative images via assetSrc', () => {
    const html = renderMarkdown('![x](img/a.png)', { assetSrc: (rel) => `/raw/${rel}` });
    expect(html).toContain('src="/raw/img/a.png"');
  });

  it('normalizes relative targets with fileDir and keeps source attrs when requested', () => {
    expect(resolveMarkdownTarget('../assets/logo.png', 'docs')).toEqual({ rel: 'assets/logo.png', suffix: '' });
    expect(resolveMarkdownTarget('./my%20pic.png?v=1#f', 'docs/文档 区')).toEqual({
      rel: 'docs/文档 区/my pic.png',
      suffix: '?v=1#f',
    });
    expect(resolveMarkdownTarget('https://ex.com/a.png', 'docs')).toBeNull();
    expect(resolveMarkdownTarget('#sec', 'docs')).toBeNull();

    const html = renderMarkdown('![logo](../assets/logo.png)\n\n[doc](./other.md?v=1#f)', {
      fileDir: 'docs',
      preserveSourceAttrs: true,
      assetSrc: (rel, suffix) => `/raw/${rel}${suffix}`,
    });
    expect(html).toContain('data-md-src="../assets/logo.png"');
    expect(html).toContain('src="/raw/assets/logo.png"');
    expect(html).toContain('data-md-href="./other.md?v=1#f"');
    expect(html).toContain('data-md-link="docs/other.md"');
    expect(html).toContain('href="/raw/docs/other.md?v=1#f"');
    expect(html).toContain('target="_blank"');
    expect(html).toContain('rel="noopener"');
  });

  it('passes sourcePos to markdown engine only when enabled', () => {
    expect(renderMarkdown('# Hi')).not.toContain('data-src-from');
    const html = renderMarkdown('# Hi\n\nhello\n', { sourcePos: true });
    expect(html).toMatch(/<h1[^>]*data-src-from="0"/);
  });

  it('hides frontmatter by default and preserves source offsets with mask', () => {
    const src = '---\ntitle: T\n---\n# Hi';
    const masked = renderMarkdown(src, { sourcePos: true });
    expect(masked).toContain('<h1');
    expect(masked).not.toContain('title: T');
    const host = document.createElement('div');
    host.innerHTML = masked;
    const h1 = host.querySelector('h1') as HTMLElement;
    expect(h1.getAttribute('data-src-from')).toBe(String(src.indexOf('# Hi')));

    expect(renderMarkdown(src, { frontmatter: 'keep' })).toContain('title: T');
    expect(renderMarkdown(src, { frontmatter: 'strip' })).not.toContain('title: T');
  });

  it('sanitizes scripts, event handlers and dangerous urls', () => {
    const html = renderMarkdown(
      '<script>alert(1)</script><img src="x.png" onerror="alert(1)">[x](javascript:alert(1))' +
        '<div style="background:url(javascript:alert(1))">x</div>',
    );
    expect(html).not.toContain('<script');
    expect(html).not.toContain('onerror');
    expect(html).not.toContain('javascript:');
  });

  it('scopes content style blocks and injects extraStyleBlocks', () => {
    const html = renderMarkdown('<style>.a { animation: fade 1s; }</style><div class="a">x</div>', {
      extraStyleBlocks: [{ css: '.b { color: red; }', page: false }],
    });
    expect(html).toContain('@scope');
    expect(html).toContain('.a { animation: fade 1s; }');
    expect(html).toContain('.b { color: red; }');
    expect(html).not.toContain('@import');
  });

  it('keeps page-level style blocks scoped by default and injects them when pageStyleBlocks is on', () => {
    const src = '<style data-scope="page">body { background: #000; }</style><p>x</p>';
    const scoped = renderMarkdown(src);
    expect(scoped).toContain('@scope');
    const page = renderMarkdown(src, { pageStyleBlocks: true });
    expect(page).toContain('<style>body { background: #000; }</style>');
  });

  it('html:false escapes raw html', () => {
    const html = renderMarkdown('<script>alert(1)</script>', { html: false });
    expect(html).toContain('&lt;script&gt;');
  });

  it('handles empty and frontmatter-only input', () => {
    expect(renderMarkdown('')).toBe('');
    const onlyFrontmatter = renderMarkdown('---\ntitle: T\n---');
    expect(onlyFrontmatter).not.toContain('title: T');
  });
});

function stripEditorAttrs(html: string): string {
  const root = document.createElement('div');
  root.innerHTML = html.replace(/md-css-\d+/g, 'md-css-X');
  for (const el of Array.from(root.querySelectorAll('*'))) {
    for (const name of ['data-src-from', 'data-src-to', 'data-md-src', 'data-md-href', 'data-md-link']) {
      el.removeAttribute(name);
    }
  }
  return root.innerHTML;
}

describe('editor / standalone render consistency', () => {
  it('produces the same structure apart from sourcePos and data-md-* attributes', () => {
    const src = [
      '# Title',
      '',
      '**bold** and `code`',
      '',
      '![img](img/a.png)',
      '',
      '[doc](./b.md)',
      '',
      '| A | B |',
      '| --- | --- |',
      '| 1 | 2 |',
      '',
      '<style>.a { color: red; }</style>',
      '',
      '<div class="a">x</div><script>alert(1)</script>',
    ].join('\n');
    const editor = renderMarkdown(src, {
      html: true,
      sourcePos: true,
      preserveSourceAttrs: true,
      assetSrc: () => null,
    });
    const standalone = renderMarkdown(src, { html: true, pageStyleBlocks: true });
    expect(stripEditorAttrs(editor)).toBe(stripEditorAttrs(standalone));
  });
});
