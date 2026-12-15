import { describe, it, expect } from 'vitest';
import {
  buildCoverHtml,
  coverTitleSize,
  resolveCoverBackground,
  COVER_PRESETS,
} from '@devflow/shared/markdown-cover';

describe('resolveCoverBackground', () => {
  it('空值/缺省回落默认 sci-fi-hud', () => {
    expect(resolveCoverBackground(undefined)).toEqual({ bg: 'sci-fi-hud', image: '' });
    expect(resolveCoverBackground('')).toEqual({ bg: 'sci-fi-hud', image: '' });
    expect(resolveCoverBackground('   ')).toEqual({ bg: 'sci-fi-hud', image: '' });
  });

  it('三套新预设大小写与空白不敏感', () => {
    expect(resolveCoverBackground(' Sci-Fi-Orbit ')).toEqual({ bg: 'sci-fi-orbit', image: '' });
    expect(resolveCoverBackground('SCI-FI-CIRCUIT')).toEqual({ bg: 'sci-fi-circuit', image: '' });
    expect(resolveCoverBackground('sci-fi-hud')).toEqual({ bg: 'sci-fi-hud', image: '' });
  });

  it('旧 tech-* 预设统一映射到 sci-fi-hud', () => {
    for (const old of ['tech-blue', 'tech-blue-grid', 'tech-blue-orbit', 'tech-dark', 'tech-purple', 'tech-cyan']) {
      expect(resolveCoverBackground(old)).toEqual({ bg: 'sci-fi-hud', image: '' });
      expect(resolveCoverBackground(old.toUpperCase())).toEqual({ bg: 'sci-fi-hud', image: '' });
    }
  });

  it('其它非空值按图片保留原始大小写与路径', () => {
    expect(resolveCoverBackground(' Img/Bg-Photo.JPG ')).toEqual({ bg: 'image', image: 'Img/Bg-Photo.JPG' });
  });

  it('导出三套预设清单', () => {
    expect(COVER_PRESETS).toEqual(['sci-fi-hud', 'sci-fi-orbit', 'sci-fi-circuit']);
  });
});

describe('coverTitleSize', () => {
  it('按视觉宽度分档：≤24 xl、≤48 lg、>48 md', () => {
    expect(coverTitleSize('a'.repeat(24))).toBe('xl');
    expect(coverTitleSize('a'.repeat(25))).toBe('lg');
    expect(coverTitleSize('a'.repeat(48))).toBe('lg');
    expect(coverTitleSize('a'.repeat(49))).toBe('md');
  });

  it('CJK / 全角字符按 2 计权', () => {
    expect(coverTitleSize('标'.repeat(12))).toBe('xl');
    expect(coverTitleSize('标'.repeat(13))).toBe('lg');
    expect(coverTitleSize('标'.repeat(24))).toBe('lg');
    expect(coverTitleSize('标'.repeat(25))).toBe('md');
  });
});

describe('buildCoverHtml', () => {
  it('默认 sci-fi-hud 背景、HUD 场景并渲染各字段', () => {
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
    expect(html).toContain('data-bg="sci-fi-hud"');
    expect(html).toContain('data-title-size="xl"');
    expect(html).toContain('df-ppt-cover-geo');
    expect(html).toContain('data-scene="hud"');
    expect(html).toContain('df-ppt-cover-scene-svg');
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

  it('三套预设各自输出 data-bg 与对应场景，且输出确定', () => {
    const expected: Record<string, string> = {
      'sci-fi-hud': 'hud',
      'sci-fi-orbit': 'orbit',
      'sci-fi-circuit': 'circuit',
    };
    for (const [bg, scene] of Object.entries(expected)) {
      const a = buildCoverHtml({ title: 't', background: bg });
      const b = buildCoverHtml({ title: 't', background: bg });
      expect(a).toBe(b);
      expect(a).toContain(`data-bg="${bg}"`);
      expect(a).toContain(`data-scene="${scene}"`);
      expect(a).toContain('<svg');
    }
  });

  it('场景 SVG 不包含用户输入文本', () => {
    const html = buildCoverHtml({ title: 'SECRET-TITLE-MARKER', background: 'sci-fi-hud' });
    const start = html.indexOf('<svg');
    const end = html.indexOf('</svg>');
    const svg = html.slice(start, end);
    expect(svg).not.toContain('SECRET-TITLE-MARKER');
  });

  it('旧 6 套 tech-* 统一输出 sci-fi-hud 且无旧样式残留', () => {
    for (const bg of ['tech-blue', 'tech-blue-grid', 'tech-blue-orbit', 'tech-dark', 'tech-purple', 'tech-cyan']) {
      const html = buildCoverHtml({ title: 't', background: bg });
      expect(html).toContain('data-bg="sci-fi-hud"');
      expect(html).toContain('data-scene="hud"');
      expect(html).not.toContain('data-bg="tech-');
      expect(html).not.toContain('tech-blue');
    }
  });

  it('background 为图片时用图片背景且不叠加场景', () => {
    const html = buildCoverHtml({ title: 't', background: 'img/Bg.JPG' });
    expect(html).toContain('data-bg="image"');
    expect(html).toContain('df-ppt-cover-bg');
    expect(html).toContain('src="img/Bg.JPG"');
    expect(html).not.toContain('df-ppt-cover-geo');
    expect(html).not.toContain('<svg');
  });

  it('标题分档输出到 data-title-size', () => {
    expect(buildCoverHtml({ title: 'a'.repeat(24) })).toContain('data-title-size="xl"');
    expect(buildCoverHtml({ title: 'a'.repeat(25) })).toContain('data-title-size="lg"');
    expect(buildCoverHtml({ title: 'a'.repeat(49) })).toContain('data-title-size="md"');
  });

  it('对字段与图片属性做 HTML 转义', () => {
    const html = buildCoverHtml({
      title: '<script>alert(1)</script>',
      background: 'a" onload="x',
    });
    expect(html).not.toContain('<script>');
    expect(html).toContain('&lt;script&gt;');
    expect(html).not.toContain('onload="x"');
    expect(html).toContain('&quot;');
  });

  it('缺失字段不渲染空占位', () => {
    const html = buildCoverHtml({ title: 't' });
    expect(html).not.toContain('undefined');
    expect(html).not.toContain('df-ppt-cover-subtitle');
    expect(html).not.toContain('df-ppt-cover-meta');
    expect(html).not.toContain('df-ppt-cover-logo');
    expect(html).not.toContain('df-ppt-cover-extra');
  });
});
