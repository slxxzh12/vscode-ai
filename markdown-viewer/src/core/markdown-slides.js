// Markdown → PPT 章节：默认按二级标题切分（一、二级标题均独立成页，三级及以下留在同一页），代码块里的 # 不参与切分。
export function splitMarkdownSlides(md, maxLevel = 2) {
  const lines = String(md || '').replace(/\r\n?/g, '\n').split('\n');
  const slides = [];
  let cur = [];
  let title = '';
  let fence = '';
  const flush = () => {
    const content = cur.join('\n').trim();
    if (content) slides.push({ title, content });
    cur = [];
    title = '';
  };
  for (const line of lines) {
    const fm = /^\s*(`{3,}|~{3,})/.exec(line);
    if (fm) {
      const marker = fm[1][0];
      if (!fence) fence = marker;
      else if (fence === marker) fence = '';
      cur.push(line);
      continue;
    }
    if (!fence) {
      const hm = /^(#{1,6})\s+(.*)$/.exec(line);
      if (hm && hm[1].length <= maxLevel) {
        flush();
        cur = [line];
        title = hm[2].trim();
        continue;
      }
    }
    cur.push(line);
  }
  flush();
  if (!slides.length) slides.push({ title: '', content: String(md || '') });
  return slides;
}

// —— YAML frontmatter：保守解析，只认「首行 --- + 有闭合 + 至少一条 key: value」——
const FRONTMATTER_KEY = /^([A-Za-z0-9_-]+)\s*:\s*(.*)$/;

function stripQuotes(value) {
  const s = value.trim();
  if (s.length >= 2) {
    const head = s[0];
    const tail = s[s.length - 1];
    if ((head === '"' && tail === '"') || (head === "'" && tail === "'")) return s.slice(1, -1);
  }
  return s;
}

/**
 * 解析文档顶部的 YAML frontmatter（仅支持扁平的 key: value）。
 * @param {string} text
 * @returns {{ meta: Record<string,string>, body: string, hasFrontmatter: boolean }}
 */
export function parseFrontmatter(text) {
  const original = String(text == null ? '' : text);
  const normalized = original.replace(/\r\n?/g, '\n').replace(/^\uFEFF/, '');
  const lines = normalized.split('\n');
  let start = 0;
  while (start < lines.length && lines[start].trim() === '') start++;
  if (start >= lines.length || lines[start].trim() !== '---') {
    return { meta: {}, body: original, hasFrontmatter: false };
  }
  let close = -1;
  for (let i = start + 1; i < lines.length; i++) {
    const t = lines[i].trim();
    if (t === '---' || t === '...') { close = i; break; }
  }
  if (close < 0) return { meta: {}, body: original, hasFrontmatter: false };
  const meta = {};
  let valid = 0;
  for (let i = start + 1; i < close; i++) {
    const s = lines[i].trim();
    if (!s || s.startsWith('#')) continue;
    const m = FRONTMATTER_KEY.exec(s);
    if (!m) continue;
    meta[m[1]] = stripQuotes(m[2]);
    valid++;
  }
  if (!valid) return { meta: {}, body: original, hasFrontmatter: false };
  return { meta, body: lines.slice(close + 1).join('\n'), hasFrontmatter: true };
}

// —— 首章节封面元信息：一级标题 + 至少一条「键：值」行（汇报人/汇报时间(日期)/部门/小组 映射为封面字段）——
const COVER_FIELD_MAP = {
  汇报人: 'author',
  汇报时间: 'date',
  日期: 'date',
  汇报日期: 'date',
  部门: 'company',
  小组: 'team',
  简介: 'intro',
  介绍: 'intro',
  说明: 'intro',
  描述: 'intro',
  摘要: 'intro',
};
const COVER_LINE = /^\s*([^:：\s#][^:：]*?)\s*[:：]\s*(.*?)\s*$/;

/**
 * 把首个一级标题章节解析为封面元数据；不满足「标题非空且至少一条有效键值行」时返回 null。
 * @param {{ title?: string, content?: string }} slide
 * @returns {Record<string,string> | null}
 */
export function parseCoverChapter(slide) {
  if (!slide || typeof slide !== 'object') return null;
  const title = typeof slide.title === 'string' ? slide.title.trim() : '';
  const content = typeof slide.content === 'string' ? slide.content : '';
  if (!title || !content.trim()) return null;
  const meta = { title };
  let valid = 0;
  const lines = content.replace(/\r\n?/g, '\n').split('\n');
  for (const line of lines) {
    if (/^#{1,6}\s+/.test(line)) continue;
    const m = COVER_LINE.exec(line);
    if (!m) continue;
    const key = m[1].trim();
    const value = m[2].trim();
    if (!key || !value) continue;
    meta[COVER_FIELD_MAP[key] || key] = value;
    valid++;
  }
  return valid ? meta : null;
}

/**
 * 解析 frontmatter 并按标题切页（默认二级标题，一级标题也同样成页/作封面）；正文首个标题与 meta.title 相同时去重。
 * 无 frontmatter title 时，若首个章节符合封面元信息模板则解析为封面并从正文页移除。
 * @param {string} md
 * @param {number} [maxLevel]
 * @returns {{ meta: Record<string,string>, slides: { title: string, content: string }[] }}
 */
export function splitMarkdownDeck(md, maxLevel = 2) {
  const { meta, body, hasFrontmatter } = parseFrontmatter(md);
  const slides = hasFrontmatter && !body.trim() ? [] : splitMarkdownSlides(body, maxLevel);
  if (meta.title) {
    const first = slides[0];
    if (first && first.title === meta.title) {
      const lines = first.content.split('\n');
      const headingAt = lines.findIndex((line) => {
        const m = /^#{1,6}\s+(.*)$/.exec(line);
        return !!m && m[1].trim() === meta.title;
      });
      if (headingAt >= 0) {
        lines.splice(headingAt, 1);
        const content = lines.join('\n').trim();
        if (content) slides[0] = { title: first.title, content };
        else slides.shift();
      }
    }
  } else {
    const chapter = parseCoverChapter(slides[0]);
    if (chapter) {
      Object.assign(meta, chapter);
      slides.shift();
    }
  }
  return { meta, slides };
}

function filenameStem(filename) {
  if (typeof filename !== 'string') return '';
  const base = filename.split(/[\\/]/).pop() || '';
  const dot = base.lastIndexOf('.');
  return (dot > 0 ? base.slice(0, dot) : base).trim();
}

/**
 * 在 splitMarkdownDeck 基础上补齐默认封面：未按 PPT 格式写封面元信息（无 frontmatter title / 首章节元信息）时，
 * 用首个一级标题（否则文件名）生成默认封面，并从首个正文页移除重复标题；fallbackCover 标记是否为默认封面。
 * @param {string} md
 * @param {{ maxLevel?: number, filename?: string }} [options]
 * @returns {{ meta: Record<string,string>, slides: { title: string, content: string }[], fallbackCover: boolean }}
 */
export function buildMarkdownDeck(md, options) {
  const opts = options || {};
  const { meta, slides } = splitMarkdownDeck(md, opts.maxLevel || 2);
  if (meta.title) return { meta, slides, fallbackCover: false };
  const first = slides[0];
  const firstTitle = first && typeof first.title === 'string' ? first.title.trim() : '';
  const title = firstTitle || filenameStem(opts.filename);
  if (!title) return { meta, slides, fallbackCover: false };
  const outSlides = slides.slice();
  if (firstTitle && first) {
    const lines = first.content.replace(/\r\n?/g, '\n').split('\n');
    const headingAt = lines.findIndex((line) => {
      const m = /^#{1,6}\s+(.*)$/.exec(line);
      return !!m && m[1].trim() === firstTitle;
    });
    if (headingAt >= 0) {
      lines.splice(headingAt, 1);
      const content = lines.join('\n').trim();
      if (content) outSlides[0] = { title: firstTitle, content };
      else outSlides.shift();
    }
  }
  return { meta: { title }, slides: outSlides, fallbackCover: true };
}

/**
 * 把 frontmatter 区域替换为等长空白（保留换行），用于普通预览：既不显示原文，又不破坏源码字符偏移。
 * @param {string} text
 * @returns {string}
 */
export function maskFrontmatter(text) {
  const s = String(text == null ? '' : text);
  if (!parseFrontmatter(s).hasFrontmatter) return s;
  const parts = s.split(/(\r\n|\r|\n)/);
  const lineCount = Math.ceil(parts.length / 2);
  const lineAt = (i) => parts[i * 2] || '';
  let open = -1;
  for (let i = 0; i < lineCount; i++) {
    if (lineAt(i).trim() !== '') { open = i; break; }
  }
  if (open < 0 || lineAt(open).trim() !== '---') return s;
  let close = -1;
  for (let i = open + 1; i < lineCount; i++) {
    const t = lineAt(i).trim();
    if (t === '---' || t === '...') { close = i; break; }
  }
  if (close < 0) return s;
  for (let i = open; i <= close; i++) {
    parts[i * 2] = ' '.repeat(lineAt(i).length);
  }
  return parts.join('');
}
