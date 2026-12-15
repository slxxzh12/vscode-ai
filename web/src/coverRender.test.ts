// @vitest-environment happy-dom
import { describe, it, expect } from 'vitest';
import { buildCoverHtml } from '@devflow/shared/markdown-cover';
import { renderMarkdown } from './markdown';

describe('封面 HTML 经过真实渲染管线', () => {
  it('保留 df-ppt-cover 结构与 data-bg / data-scene', () => {
    const html = renderMarkdown(
      buildCoverHtml({ title: 't', subtitle: 's', author: 'a', background: 'sci-fi-hud' }),
      { projectId: '', fileDir: '', html: true },
    );
    expect(html).toContain('df-ppt-cover');
    expect(html).toContain('data-bg="sci-fi-hud"');
    expect(html).toContain('data-scene="hud"');
    expect(html).toContain('data-title-size="xl"');
    expect(html).toContain('df-ppt-cover-title');
    expect(html).toContain('df-ppt-cover-subtitle');
  });

  it('旧预设经渲染管线后仍映射到默认科幻封面', () => {
    const html = renderMarkdown(
      buildCoverHtml({ title: 't', background: 'tech-blue-grid' }),
      { projectId: '', fileDir: '', html: true },
    );
    expect(html).toContain('data-bg="sci-fi-hud"');
    expect(html).toContain('data-scene="hud"');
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
