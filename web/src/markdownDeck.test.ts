import { describe, it, expect } from 'vitest';
import { parseFrontmatter, splitMarkdownDeck, maskFrontmatter } from '@devflow/shared/markdown-slides';
import { splitMarkdownSlides } from './markdownSlides';

describe('parseFrontmatter', () => {
  it('解析简单键值并剥离 frontmatter', () => {
    const text = ['---', 'title: 报告', 'author: 张三', '---', '# 正文'].join('\n');
    const r = parseFrontmatter(text);
    expect(r.hasFrontmatter).toBe(true);
    expect(r.meta).toMatchObject({ title: '报告', author: '张三' });
    expect(r.body.trim()).toBe('# 正文');
  });

  it('兼容 BOM 与 CRLF，并去掉成对引号', () => {
    const text = '\uFEFF---\r\ntitle: "带引号"\r\n---\r\nbody';
    const r = parseFrontmatter(text);
    expect(r.hasFrontmatter).toBe(true);
    expect(r.meta.title).toBe('带引号');
    expect(r.body).toBe('body');
  });

  it('非首行 --- 不当作 frontmatter', () => {
    const r = parseFrontmatter('hello\n---\ntitle: x\n---');
    expect(r.hasFrontmatter).toBe(false);
    expect(r.body).toContain('hello');
  });

  it('无闭合或没有键值时不当作 frontmatter', () => {
    expect(parseFrontmatter('---\ntitle: x\n正文').hasFrontmatter).toBe(false);
    expect(parseFrontmatter('---\n没有键值\n---\nbody').hasFrontmatter).toBe(false);
  });

  it('解析额外键值', () => {
    const r = parseFrontmatter(['---', 'title: t', 'version: v1', 'department: 平台', '---', 'x'].join('\n'));
    expect(r.meta.version).toBe('v1');
    expect(r.meta.department).toBe('平台');
  });
});

describe('splitMarkdownDeck', () => {
  it('剥离 frontmatter 后按一级标题切页', () => {
    const md = ['---', 'title: 封面', '---', '# 1 第一页', 'A', '# 2 第二页', 'B'].join('\n');
    const { meta, slides } = splitMarkdownDeck(md);
    expect(meta.title).toBe('封面');
    expect(slides.map((s) => s.title)).toEqual(['1 第一页', '2 第二页']);
  });

  it('正文首个一级标题与 title 相同时去掉重复标题', () => {
    const md = ['---', 'title: 总标题', '---', '# 总标题', '正文内容', '# 第二页', 'B'].join('\n');
    const { slides } = splitMarkdownDeck(md);
    expect(slides[0].title).toBe('总标题');
    expect(slides[0].content).not.toContain('# 总标题');
    expect(slides[0].content).toContain('正文内容');
  });

  it('去重后为空的页被移除', () => {
    const md = ['---', 'title: 总标题', '---', '# 总标题', '# 第二页', 'B'].join('\n');
    const { slides } = splitMarkdownDeck(md);
    expect(slides.map((s) => s.title)).toEqual(['第二页']);
  });

  it('无 frontmatter 时与 splitMarkdownSlides 一致', () => {
    const md = '# A\na\n# B\nb';
    expect(splitMarkdownDeck(md).slides).toEqual(splitMarkdownSlides(md));
  });
});

describe('maskFrontmatter', () => {
  it('把 frontmatter 替换为等长空白且保留换行，正文偏移不变', () => {
    const s = '---\ntitle: 封面\n---\n# 正文';
    const masked = maskFrontmatter(s);
    expect(masked).toHaveLength(s.length);
    expect(masked.split('\n').length).toBe(s.split('\n').length);
    expect(masked).not.toContain('title');
    expect(masked.endsWith('# 正文')).toBe(true);
  });

  it('无 frontmatter 时原样返回', () => {
    const s = '# 正文\n---\n内容';
    expect(maskFrontmatter(s)).toBe(s);
  });
});
