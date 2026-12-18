export const COVER_PRESETS: string[];

export type CoverPreset =
  | 'sci-fi-hud'
  | 'sci-fi-orbit'
  | 'sci-fi-circuit'
  | 'sci-fi-red-hud'
  | 'sci-fi-red-orbit'
  | 'sci-fi-red-circuit'
  | 'astro-mars'
  | 'astro-saturn'
  | 'astro-moon'
  | 'astro-comet';

export interface CoverBackgroundOptions {
  filename?: string;
  hint?: string;
}

export function inferCoverBackground(filename: unknown): CoverPreset | '';

export function resolveCoverBackground(
  raw: unknown,
  options?: CoverBackgroundOptions,
): { bg: CoverPreset | 'image'; image: string };

export function coverTitleSize(title: unknown): 'xl' | 'lg' | 'md';

export function buildCoverHtml(meta: Record<string, string>, options?: CoverBackgroundOptions): string;
