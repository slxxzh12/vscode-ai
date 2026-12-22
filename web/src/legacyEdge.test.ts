import { describe, it, expect, vi, afterEach } from 'vitest';
import { detectLegacyEdge, applyLegacyEdgeClass, LEGACY_EDGE_CLASS } from './legacyEdge';

const CHROME_UA = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/140.0.0.0 Safari/537.36';
const EDGE_UA = (v: number) => `${CHROME_UA} Edg/${v}.0.0.0`;

describe('legacyEdge', () => {
  afterEach(() => vi.unstubAllGlobals());

  it('识别旧版 Chromium Edge 与 EdgeHTML', () => {
    expect(detectLegacyEdge(EDGE_UA(110), true)).toBe(true);
    expect(detectLegacyEdge('Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 Edge/18.19041', true)).toBe(true);
    expect(detectLegacyEdge(EDGE_UA(111), true)).toBe(false);
    expect(detectLegacyEdge(EDGE_UA(159), true)).toBe(false);
    expect(detectLegacyEdge(CHROME_UA, true)).toBe(false);
  });

  it('不支持 color-mix 的老浏览器也走兼容逻辑', () => {
    expect(detectLegacyEdge(CHROME_UA, false)).toBe(true);
    expect(detectLegacyEdge(EDGE_UA(159), false)).toBe(true);
  });

  it('命中时给 html 加 legacy-edge 类', () => {
    const classes: string[] = [];
    vi.stubGlobal('navigator', { userAgent: EDGE_UA(100) });
    vi.stubGlobal('document', {
      documentElement: { classList: { add: (c: string) => classes.push(c) } },
    });
    applyLegacyEdgeClass();
    expect(classes).toContain(LEGACY_EDGE_CLASS);
  });

  it('现代 Chrome 不加兼容类', () => {
    const classes: string[] = [];
    vi.stubGlobal('navigator', { userAgent: CHROME_UA });
    vi.stubGlobal('CSS', { supports: () => true });
    vi.stubGlobal('document', {
      documentElement: { classList: { add: (c: string) => classes.push(c) } },
    });
    applyLegacyEdgeClass();
    expect(classes).toEqual([]);
  });
});
