import { describe, it, expect } from 'vitest';
import {
  buildCoverHtml,
  coverTitleSize,
  inferCoverBackground,
  resolveCoverBackground,
  COVER_PRESETS,
} from '@devflow/shared/markdown-cover';

describe('resolveCoverBackground', () => {
  it('空值/缺省回落默认 astro-mars（cool-cover-astronomy-mars.md）', () => {
    expect(resolveCoverBackground(undefined)).toEqual({ bg: 'astro-mars', image: '' });
    expect(resolveCoverBackground('')).toEqual({ bg: 'astro-mars', image: '' });
    expect(resolveCoverBackground('   ')).toEqual({ bg: 'astro-mars', image: '' });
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

  it('导出预设清单（科幻 6 套 + 天文 4 套）', () => {
    expect(COVER_PRESETS).toEqual([
      'sci-fi-hud',
      'sci-fi-orbit',
      'sci-fi-circuit',
      'sci-fi-red-hud',
      'sci-fi-red-orbit',
      'sci-fi-red-circuit',
      'astro-mars',
      'astro-saturn',
      'astro-moon',
      'astro-comet',
    ]);
  });

  it('显式 background 优先于文件名推断', () => {
    expect(resolveCoverBackground('sci-fi-red-orbit', { filename: 'x-hud.md' })).toEqual({
      bg: 'sci-fi-red-orbit',
      image: '',
    });
    expect(resolveCoverBackground('img/bg.jpg', { filename: 'x-red-circuit.md' })).toEqual({
      bg: 'image',
      image: 'img/bg.jpg',
    });
    expect(resolveCoverBackground('tech-blue', { filename: 'x-red-hud.md' })).toEqual({
      bg: 'sci-fi-hud',
      image: '',
    });
  });

  it('background 为空时按文件名推断，未命中回落默认', () => {
    expect(resolveCoverBackground('', { filename: '年度汇报-red-hud.md' })).toEqual({
      bg: 'sci-fi-red-hud',
      image: '',
    });
    expect(resolveCoverBackground(undefined, { filename: 'report_orbit.md' })).toEqual({
      bg: 'sci-fi-orbit',
      image: '',
    });
    expect(resolveCoverBackground('', { filename: 'plain.md' })).toEqual({ bg: 'astro-mars', image: '' });
  });
});

describe('inferCoverBackground', () => {
  it('识别 6 套预设关键词且大小写不敏感', () => {
    expect(inferCoverBackground('a-red-hud.md')).toBe('sci-fi-red-hud');
    expect(inferCoverBackground('a-Red-Orbit.md')).toBe('sci-fi-red-orbit');
    expect(inferCoverBackground('a-RED-CIRCUIT.md')).toBe('sci-fi-red-circuit');
    expect(inferCoverBackground('a-hud.md')).toBe('sci-fi-hud');
    expect(inferCoverBackground('a-orbit.md')).toBe('sci-fi-orbit');
    expect(inferCoverBackground('a-circuit.md')).toBe('sci-fi-circuit');
    expect(inferCoverBackground('cool-cover-astronomy-mars.md')).toBe('astro-mars');
    expect(inferCoverBackground('cool-cover-astronomy-saturn.md')).toBe('astro-saturn');
    expect(inferCoverBackground('cool-cover-astronomy-moon.md')).toBe('astro-moon');
    expect(inferCoverBackground('cool-cover-astronomy-comet.md')).toBe('astro-comet');
  });

  it('按固定优先级取第一个命中关键词', () => {
    expect(inferCoverBackground('red-hud-and-hud.md')).toBe('sci-fi-red-hud');
    expect(inferCoverBackground('hud-orbit.md')).toBe('sci-fi-hud');
    expect(inferCoverBackground('red-orbit-circuit.md')).toBe('sci-fi-red-orbit');
    expect(inferCoverBackground('red-circuit.md')).toBe('sci-fi-red-circuit');
  });

  it('取 basename、忽略目录与多个点扩展名', () => {
    expect(inferCoverBackground('a/b/Report.Red-Hud.v2.md')).toBe('sci-fi-red-hud');
    expect(inferCoverBackground('dir/orbit/plain.md')).toBe('');
    expect(inferCoverBackground('hud.in.dir\\plain.md')).toBe('');
    expect(inferCoverBackground('')).toBe('');
    expect(inferCoverBackground(null)).toBe('');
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
  it('默认 astro-mars 背景、mars 场景并渲染各字段', () => {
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
    expect(html).toContain('data-bg="astro-mars"');
    expect(html).toContain('data-title-size="xl"');
    expect(html).toContain('df-ppt-cover-geo');
    expect(html).toContain('data-scene="mars"');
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

  it('封面元信息与简介统一放在右下角信息区，长简介完整输出不截断', () => {
    const intro = '这是一段较长的封面介绍文字，包含完整说明。'.repeat(8);
    const html = buildCoverHtml({ title: '标题', author: '张三', department: '平台研发部', intro, version: 'v1' });
    expect(html).toContain('df-ppt-cover-corner');
    const cornerStart = html.indexOf('df-ppt-cover-corner');
    expect(html.indexOf('df-ppt-cover-meta')).toBeGreaterThan(cornerStart);
    expect(html.indexOf('df-ppt-cover-intro')).toBeGreaterThan(cornerStart);
    expect(html.indexOf('df-ppt-cover-extra')).toBeGreaterThan(cornerStart);
    expect(html).toContain(intro);
  });

  it('description/profile/bio 也作为简介渲染且不重复出现在 extra', () => {
    const html = buildCoverHtml({ title: 't', description: '简介正文' });
    expect(html).toContain('df-ppt-cover-intro');
    expect(html).toContain('简介正文');
    expect(html).not.toContain('df-ppt-cover-extra');
  });

  it('六套预设各自输出 data-bg 与对应场景，且输出确定', () => {
    const expected: Record<string, string> = {
      'sci-fi-hud': 'hud',
      'sci-fi-orbit': 'orbit',
      'sci-fi-circuit': 'circuit',
      'sci-fi-red-hud': 'hud',
      'sci-fi-red-orbit': 'orbit',
      'sci-fi-red-circuit': 'circuit',
      'astro-mars': 'mars',
      'astro-saturn': 'saturn',
      'astro-moon': 'moon',
      'astro-comet': 'comet',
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

  it('红色预设场景无蓝色残留', () => {
    const blueTokens = ['#5cc8ff', '#7c9cff', '#7aa7ff', '#a78bfa', '#4fe3d0', '#030512'];
    for (const bg of ['sci-fi-red-hud', 'sci-fi-red-orbit', 'sci-fi-red-circuit']) {
      const html = buildCoverHtml({ title: 't', background: bg });
      const start = html.indexOf('<svg');
      const end = html.indexOf('</svg>');
      const svg = html.slice(start, end);
      for (const token of blueTokens) expect(svg).not.toContain(token);
    }
    expect(buildCoverHtml({ title: 't', background: 'sci-fi-red-hud' })).toContain('#ff4d4d');
    expect(buildCoverHtml({ title: 't', background: 'sci-fi-red-orbit' })).toContain('#ff4f5e');
    expect(buildCoverHtml({ title: 't', background: 'sci-fi-red-circuit' })).toContain('#ff3b30');
  });

  it('未写 background 时按 filename 推断预设', () => {
    const html = buildCoverHtml({ title: 't' }, { filename: '年度汇报-red-hud.md' });
    expect(html).toContain('data-bg="sci-fi-red-hud"');
    expect(html).toContain('data-scene="hud"');
    const orbit = buildCoverHtml({ title: 't' }, { filename: 'report_orbit.md' });
    expect(orbit).toContain('data-bg="sci-fi-orbit"');
    expect(orbit).toContain('data-scene="orbit"');
    expect(buildCoverHtml({ title: 't' }, { filename: 'plain.md' })).toContain('data-bg="astro-mars"');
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
    expect(html).not.toContain('df-ppt-cover-hint');
  });

  it('传入 hint 时渲染默认封面提示并做 HTML 转义', () => {
    const html = buildCoverHtml({ title: 't' }, { hint: '参考 <demo_ppt/ppt> 模板' });
    expect(html).toContain('class="df-ppt-cover-hint"');
    expect(html).toContain('参考 &lt;demo_ppt/ppt&gt; 模板');
    expect(buildCoverHtml({ title: 't' }, { hint: '   ' })).not.toContain('df-ppt-cover-hint');
  });
});
