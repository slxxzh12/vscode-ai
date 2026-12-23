import { describe, it, expect } from 'vitest';
import { parseFrontmatter, parseCoverChapter, splitMarkdownDeck, buildMarkdownDeck, maskFrontmatter } from '@devflow/shared/markdown-slides';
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

  it('首章节模板解析为封面并从正文页移除', () => {
    const md = [
      '# 报告标题',
      '汇报人：张三',
      '汇报时间: 2026-12-16',
      '部门： 平台研发部 ',
      '版本：v1.0',
      '',
      '# 1 正文',
      '内容',
    ].join('\n');
    const { meta, slides } = splitMarkdownDeck(md);
    expect(meta).toMatchObject({
      title: '报告标题',
      author: '张三',
      date: '2026-12-16',
      company: '平台研发部',
      版本: 'v1.0',
    });
    expect(slides.map((s) => s.title)).toEqual(['1 正文']);
    expect(slides[0].content).toContain('内容');
  });

  it('首章节无键值行时不触发封面', () => {
    const md = '# 标题\n普通段落\n# 1 正文\n内容';
    const { meta, slides } = splitMarkdownDeck(md);
    expect(meta.title).toBeUndefined();
    expect(slides).toEqual(splitMarkdownSlides(md));
  });

  it('首章节重复键后者覆盖，空值跳过，仅空值不触发', () => {
    const md = '# 标题\n汇报人：张三\n汇报人：李四\n部门：\n# 1 正文\n内容';
    const { meta, slides } = splitMarkdownDeck(md);
    expect(meta.author).toBe('李四');
    expect(meta.company).toBeUndefined();
    expect(slides.map((s) => s.title)).toEqual(['1 正文']);

    const onlyEmpty = '# 标题\n汇报人：\n部门：   \n# 1 正文\n内容';
    expect(splitMarkdownDeck(onlyEmpty).meta.title).toBeUndefined();
    expect(splitMarkdownDeck(onlyEmpty).slides[0].title).toBe('标题');
  });

  it('frontmatter 已有 title 时优先走旧封面逻辑，不解析首章节', () => {
    const md = ['---', 'title: 旧封面', '---', '# 首章节', '汇报人：张三', '# 1 正文', '内容'].join('\n');
    const { meta, slides } = splitMarkdownDeck(md);
    expect(meta.title).toBe('旧封面');
    expect(meta.author).toBeUndefined();
    expect(slides.map((s) => s.title)).toEqual(['首章节', '1 正文']);
  });

  it('frontmatter 无 title 时保留 background/logo 并与首章节元信息合并', () => {
    const md = [
      '---',
      'background: sci-fi-red-hud',
      'logo: ../assets/logo.png',
      'author: 旧作者',
      '---',
      '# 报告标题',
      '汇报人：新作者',
      '部门：平台研发部',
      '# 1 正文',
      '内容',
    ].join('\n');
    const { meta, slides } = splitMarkdownDeck(md);
    expect(meta).toMatchObject({
      title: '报告标题',
      background: 'sci-fi-red-hud',
      logo: '../assets/logo.png',
      author: '新作者',
      company: '平台研发部',
    });
    expect(slides.map((s) => s.title)).toEqual(['1 正文']);
  });
});

describe('parseCoverChapter', () => {
  it('非封面章节返回 null', () => {
    expect(parseCoverChapter(undefined)).toBeNull();
    expect(parseCoverChapter({ title: '', content: '# x\n汇报人：a' })).toBeNull();
    expect(parseCoverChapter({ title: '标题', content: '# 标题\n普通段落' })).toBeNull();
    expect(parseCoverChapter({ title: '标题', content: '# 标题\n汇报人：' })).toBeNull();
  });

  it('解析中英文冒号、额外键与前后空格', () => {
    const meta = parseCoverChapter({
      title: ' 标题 ',
      content: '# 标题\n汇报人 : 张三 \n汇报时间：2026-12-16\n部门:平台研发部\n地点： 上海 ',
    });
    expect(meta).toEqual({
      title: '标题',
      author: '张三',
      date: '2026-12-16',
      company: '平台研发部',
      地点: '上海',
    });
  });

  it('简介/介绍/说明/描述/摘要统一映射为 intro', () => {
    for (const key of ['简介', '介绍', '说明', '描述', '摘要']) {
      const meta = parseCoverChapter({ title: '标题', content: `# 标题\n${key}：一段较长的介绍文字\n汇报人：张三` });
      expect(meta).toEqual({ title: '标题', author: '张三', intro: '一段较长的介绍文字' });
    }
  });
});

describe('buildMarkdownDeck', () => {
  it('未按 PPT 格式编写时用首个一级标题生成默认封面并移除重复标题', () => {
    const r = buildMarkdownDeck('# 普通标题\n第一段\n# 第二章\n内容', { filename: 'plain.md' });
    expect(r.fallbackCover).toBe(true);
    expect(r.meta.title).toBe('普通标题');
    expect(r.slides[0]).toEqual({ title: '普通标题', content: '第一段' });
    expect(r.slides.map((s) => s.title)).toEqual(['普通标题', '第二章']);
  });

  it('无一级标题时用文件名生成默认封面，正文页保持不变', () => {
    const r = buildMarkdownDeck('普通段落\n# 第二章\n内容', { filename: 'dir/年度汇报.md' });
    expect(r.fallbackCover).toBe(true);
    expect(r.meta.title).toBe('年度汇报');
    expect(r.slides.map((s) => s.title)).toEqual(['', '第二章']);
  });

  it('按 PPT 格式编写时不走默认封面（fallbackCover=false）', () => {
    const r = buildMarkdownDeck('# 报告\n汇报人：张三\n# 1 正文\n内容', { filename: 'plain.md' });
    expect(r.fallbackCover).toBe(false);
    expect(r.meta.author).toBe('张三');
    expect(r.slides.map((s) => s.title)).toEqual(['1 正文']);
  });

  it('只有标题没有正文的首页在生成默认封面后被移除', () => {
    const r = buildMarkdownDeck('# 只有标题\n# 1 正文\n内容', { filename: 'plain.md' });
    expect(r.fallbackCover).toBe(true);
    expect(r.meta.title).toBe('只有标题');
    expect(r.slides.map((s) => s.title)).toEqual(['1 正文']);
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
