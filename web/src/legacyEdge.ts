export const LEGACY_EDGE_CLASS = 'legacy-edge';
export const MIN_EDGE_COLOR_MIX = 111;

export function detectLegacyEdge(ua: string, colorMixSupported: boolean): boolean {
  if (/\bEdge\/\d+/i.test(ua)) return true;
  const m = /\bEdg\/(\d+)/i.exec(ua);
  if (m && Number(m[1]) < MIN_EDGE_COLOR_MIX) return true;
  return !colorMixSupported;
}

export function supportsColorMix(): boolean {
  try {
    return typeof CSS !== 'undefined'
      && typeof CSS.supports === 'function'
      && CSS.supports('color', 'color-mix(in srgb, red, blue)');
  } catch {
    return false;
  }
}

export function isLegacyEdge(): boolean {
  const ua = typeof navigator !== 'undefined' ? String(navigator.userAgent || '') : '';
  return detectLegacyEdge(ua, supportsColorMix());
}

export function applyLegacyEdgeClass(): void {
  if (typeof document === 'undefined' || !document.documentElement) return;
  if (isLegacyEdge()) document.documentElement.classList.add(LEGACY_EDGE_CLASS);
}
