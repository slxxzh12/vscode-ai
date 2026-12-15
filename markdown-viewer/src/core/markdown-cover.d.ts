export const COVER_PRESETS: string[];

export function resolveCoverBackground(
  raw: unknown,
): { bg: 'sci-fi-hud' | 'sci-fi-orbit' | 'sci-fi-circuit' | 'image'; image: string };

export function coverTitleSize(title: unknown): 'xl' | 'lg' | 'md';

export function buildCoverHtml(meta: Record<string, string>): string;
