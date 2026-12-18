// Markdown → PPT 章节：实现放在 shared，Web 与静态页共用。
export { splitMarkdownSlides, parseFrontmatter, parseCoverChapter, splitMarkdownDeck, buildMarkdownDeck, maskFrontmatter } from '@devflow/shared/markdown-slides';
export type { MarkdownSlide, FrontmatterResult, MarkdownDeck, MarkdownDeckWithFallback } from '@devflow/shared/markdown-slides';
