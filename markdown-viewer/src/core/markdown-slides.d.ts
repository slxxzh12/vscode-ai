export interface MarkdownSlide {
  title: string;
  content: string;
}

export interface FrontmatterResult {
  meta: Record<string, string>;
  body: string;
  hasFrontmatter: boolean;
}

export interface MarkdownDeck {
  meta: Record<string, string>;
  slides: MarkdownSlide[];
}

export function splitMarkdownSlides(md: string, maxLevel?: number): MarkdownSlide[];
export function parseFrontmatter(text: string): FrontmatterResult;
export function parseCoverChapter(slide: MarkdownSlide | null | undefined): Record<string, string> | null;
export function splitMarkdownDeck(md: string, maxLevel?: number): MarkdownDeck;
export interface MarkdownDeckWithFallback extends MarkdownDeck {
  fallbackCover: boolean;
}
export function buildMarkdownDeck(
  md: string,
  options?: { maxLevel?: number; filename?: string },
): MarkdownDeckWithFallback;
export function maskFrontmatter(text: string): string;
