import { describe, it, expect } from 'vitest';
import { buildCoverHtml } from '@devflow/shared/markdown-cover';

describe('buildCoverHtml', () => {
  it('默认 tech-blue 背景、几何装饰并渲染各字段', () => {
    const html = buildCoverHtml({
      title: '标题',
      subtitle: '副标题',
      author: '张三',
      date: '2026-11-28',
      company: '某公司',
      logo: 'a/logo.png',
      version: 'v1',
    });
    expect(html).toContain('class="df-ppt-cover"');
    expect(html).toContain('data-bg="tech-blue"');
    expect(html).toContain('df-ppt-cover-geo');
    expect(html).toContain('<svg');
    expect(html).toContain('标题');
    expect(html).toContain('副标题');
    expect(html).toContain('张三');
    expect(html).toContain('2026-11-28');
    expect(html).toContain('某公司');
    expect(html).toContain('src="a/logo.png"');
    expect(html).toContain('df-ppt-cover-extra');
    expect(html).toContain('version');
    expect(html).toContain('v1');
  });

  it('蓝色三套预设都识别为预设并带几何', () => {
    for (const bg of ['tech-blue', 'tech-blue-grid', 'tech-blue-orbit']) {
      const html = buildCoverHtml({ title: 't', background: bg });
      expect(html).toContain(`data-bg="${bg}"`);
      expect(html).toContain('df-ppt-cover-geo');
    }
  });

  it('background 为图片时用图片背景且不叠加几何', () => {
    const html = buildCoverHtml({ title: 't', background: 'img/bg.jpg' });
    expect(html).toContain('data-bg="image"');
    expect(html).toContain('df-ppt-cover-bg');
    expect(html).toContain('src="img/bg.jpg"');
    expect(html).not.toContain('df-ppt-cover-geo');
  });

  it('对字段做 HTML 转义', () => {
    const html = buildCoverHtml({ title: '<script>alert(1)</script>' });
    expect(html).not.toContain('<script>');
    expect(html).toContain('&lt;script&gt;');
  });

  it('缺失字段不渲染空占位', () => {
    const html = buildCoverHtml({ title: 't' });
    expect(html).not.toContain('undefined');
    expect(html).not.toContain('df-ppt-cover-subtitle');
    expect(html).not.toContain('df-ppt-cover-logo');
  });
});
