import { createMarkdown } from './markdown.js';
import { extractStyleBlocks, nextScopeId, renderStyleBlocks, type MarkdownStyleBlock } from './markdown-css.js';
import { sanitizeHtml, sanitizeInlineStyles } from './sanitize';
import { maskFrontmatter, parseFrontmatter } from './markdown-slides.js';

export type FrontmatterMode = 'keep' | 'mask' | 'strip';

export interface RenderOptions {
  html?: boolean;
  sanitize?: boolean;
  assetSrc?: (rel: string, suffix: string) => string | null;
  extraStyleBlocks?: MarkdownStyleBlock[];
  // 给块级元素注入 data-src-from/to（分栏编辑 DOM↔源码联动）；默认关。
  sourcePos?: boolean;
  // 改写相对资源前在 DOM 上保留 data-md-src/data-md-href（供行内编辑还原源码路径）。
  preserveSourceAttrs?: boolean;
  // 渲染前对 YAML frontmatter 的处理：mask（默认，等长空白，保留源码偏移）| strip（删除）| keep（保留）。
  frontmatter?: FrontmatterMode;
  // 相对资源路径归一化基准目录（不含文件名）。
  fileDir?: string;
  // 是否允许页面级 <style data-scope="page"> 原样注入（静态站 true；Web 默认降为内容级）。
  pageStyleBlocks?: boolean;
}

const md = createMarkdown();
const mdHtml = createMarkdown({ html: true });

function safeDecode(s: string): string {
  try {
    return decodeURIComponent(s);
  } catch {
    return s;
  }
}

// 统一相对路径解析：外链/绝对/锚点返回 null；其余按 dir 归一化并拆分 query/hash。
export function resolveMarkdownTarget(raw: string, dir = ''): { rel: string; suffix: string } | null {
  if (/^(?:https?:|data:|blob:|mailto:|tel:)/i.test(raw)) return null;
  if (raw.startsWith('#') || raw.startsWith('/')) return null;
  const qi = raw.search(/[?#]/);
  const before = qi < 0 ? raw : raw.slice(0, qi);
  const suffix = qi < 0 ? '' : raw.slice(qi);
  if (!before) return null;
  const segs = String(dir || '').split('/').filter(Boolean);
  for (const part of safeDecode(before).replace(/\\/g, '/').split('/')) {
    if (!part || part === '.') continue;
    if (part === '..') segs.pop();
    else segs.push(part);
  }
  return { rel: segs.join('/'), suffix };
}

function applyFrontmatter(text: string, mode: FrontmatterMode = 'mask'): string {
  if (mode === 'keep') return text;
  if (mode === 'strip') return parseFrontmatter(text).body;
  return maskFrontmatter(text);
}

function rewrite(root: ParentNode, options: RenderOptions): void {
  if (!options.assetSrc && !options.preserveSourceAttrs) return;
  const dir = options.fileDir || '';
  for (const img of Array.from(root.querySelectorAll('img[src]'))) {
    const original = img.getAttribute('src') || '';
    const hit = resolveMarkdownTarget(original, dir);
    if (!hit) continue;
    if (options.preserveSourceAttrs) img.setAttribute('data-md-src', original);
    const next = options.assetSrc ? options.assetSrc(hit.rel, hit.suffix) : null;
    if (next) img.setAttribute('src', next);
  }
  for (const a of Array.from(root.querySelectorAll('a[href]'))) {
    const original = a.getAttribute('href') || '';
    const hit = resolveMarkdownTarget(original, dir);
    if (!hit) continue;
    if (options.preserveSourceAttrs) a.setAttribute('data-md-href', original);
    a.setAttribute('data-md-link', hit.rel);
    const next = options.assetSrc ? options.assetSrc(hit.rel, hit.suffix) : null;
    if (!next) continue;
    a.setAttribute('href', next);
    a.setAttribute('target', '_blank');
    a.setAttribute('rel', 'noopener');
  }
}

export function renderMarkdown(text: string, options: RenderOptions = {}): string {
  const src = applyFrontmatter(String(text == null ? '' : text), options.frontmatter);
  if (options.html === false) {
    const rendered = md.render(src, { opt: options });
    if ((!options.assetSrc && !options.preserveSourceAttrs) || typeof document === 'undefined') return rendered;
    const host = document.createElement('div');
    host.innerHTML = rendered;
    rewrite(host, options);
    return host.innerHTML;
  }
  const { markdown, blocks } = extractStyleBlocks(src);
  const raw = mdHtml.render(markdown, { opt: options });
  const wrapped = `<div data-md-html-root>${raw}</div>`;
  const clean = options.sanitize === false ? wrapped : sanitizeHtml(wrapped);
  if (typeof document === 'undefined') return clean;

  const host = document.createElement('div');
  host.innerHTML = clean;
  const root = host.querySelector('[data-md-html-root]') || host;
  sanitizeInlineStyles(root);
  rewrite(root, options);

  const extra = options.extraStyleBlocks || [];
  const list = options.pageStyleBlocks
    ? blocks.concat(extra)
    : blocks.concat(extra).map((b) => ({ ...b, page: false }));
  if (!list.length) return root.innerHTML;
  const scope = nextScopeId();
  const tags = renderStyleBlocks(list, `[data-md-css="${scope}"]`);
  if (!tags.content && !tags.page) return root.innerHTML;
  return `<div data-md-css="${scope}">${tags.page}${tags.content}${root.innerHTML}</div>`;
}
