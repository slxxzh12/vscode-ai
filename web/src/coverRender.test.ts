// @vitest-environment happy-dom
import { describe, it, expect } from 'vitest';
import { buildCoverHtml } from '@devflow/shared/markdown-cover';
import { splitMarkdownDeck } from '@devflow/shared/markdown-slides';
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

  it('首章节封面 + 文件名推断经真实渲染管线输出红色预设', () => {
    const md = [
      '# 红色汇报',
      '汇报人：<script>alert(1)</script>',
      '汇报时间：2026-12-16',
      '部门：平台研发部',
      '# 1 正文',
      '内容',
    ].join('\n');
    const { meta } = splitMarkdownDeck(md);
    const html = renderMarkdown(
      buildCoverHtml(meta, { filename: '汇报-red-hud.md' }),
      { projectId: '', fileDir: '', html: true },
    );
    expect(html).toContain('data-bg="sci-fi-red-hud"');
    expect(html).toContain('data-scene="hud"');
    expect(html).toContain('df-ppt-cover-title');
    expect(html).toContain('红色汇报');
    expect(html).toContain('平台研发部');
    expect(html).not.toContain('<script>');
    expect(html).toContain('&lt;script&gt;');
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
