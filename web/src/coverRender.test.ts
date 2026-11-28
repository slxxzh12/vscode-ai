// @vitest-environment happy-dom
import { describe, it, expect } from 'vitest';
import { buildCoverHtml } from '@devflow/shared/markdown-cover';
import { renderMarkdown } from './markdown';

describe('封面 HTML 经过真实渲染管线', () => {
  it('保留 df-ppt-cover 结构与 data-bg', () => {
    const html = renderMarkdown(
      buildCoverHtml({ title: 't', subtitle: 's', author: 'a', background: 'tech-blue' }),
      { projectId: '', fileDir: '', html: true },
    );
    expect(html).toContain('df-ppt-cover');
    expect(html).toContain('data-bg="tech-blue"');
    expect(html).toContain('df-ppt-cover-title');
    expect(html).toContain('df-ppt-cover-subtitle');
  });

  it('相对 logo/背景图被改写为 raw 地址', () => {
    const html = renderMarkdown(
      buildCoverHtml({ title: 't', logo: 'assets/logo.png', background: 'img/bg.jpg' }),
      { projectId: 'p1', fileDir: 'docs', html: true },
    );
    expect(html).toContain('data-bg="image"');
    expect(html).toContain('/api/raw');
    expect(html).toContain('docs%2Fassets%2Flogo.png');
    expect(html).toContain('docs%2Fimg%2Fbg.jpg');
  });
});
