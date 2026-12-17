import { afterEach, describe, expect, it } from 'vitest';
import { resolveMarkdownTheme, watchMarkdownTheme } from '../src/core/theme';

const originalMatchMedia = window.matchMedia;

function stubPrefersLight(matches: boolean) {
  window.matchMedia = ((query: string) =>
    ({
      matches,
      media: query,
      addEventListener: () => {},
      removeEventListener: () => {},
    }) as unknown as MediaQueryList) as typeof window.matchMedia;
}

afterEach(() => {
  delete document.documentElement.dataset.theme;
  document.documentElement.classList.remove('dark');
  window.matchMedia = originalMatchMedia;
});

describe('resolveMarkdownTheme', () => {
  it('explicit theme wins over documentElement.dataset.theme', () => {
    document.documentElement.dataset.theme = 'dark';
    expect(resolveMarkdownTheme('light')).toBe('light');
    document.documentElement.dataset.theme = 'light';
    expect(resolveMarkdownTheme('dark')).toBe('dark');
  });

  it('auto reads documentElement.dataset.theme first', () => {
    document.documentElement.dataset.theme = 'light';
    expect(resolveMarkdownTheme('auto')).toBe('light');
    document.documentElement.dataset.theme = 'dark';
    expect(resolveMarkdownTheme('auto')).toBe('dark');
  });

  it('auto falls back to prefers-color-scheme', () => {
    stubPrefersLight(true);
    expect(resolveMarkdownTheme('auto')).toBe('light');
    stubPrefersLight(false);
    expect(resolveMarkdownTheme('auto')).toBe('dark');
  });
});

describe('watchMarkdownTheme', () => {
  it('fires when data-theme changes and stops after dispose', async () => {
    document.documentElement.dataset.theme = 'dark';
    const changes: string[] = [];
    const stop = watchMarkdownTheme(() => 'auto', (next) => changes.push(next));
    document.documentElement.dataset.theme = 'light';
    await new Promise((r) => setTimeout(r, 10));
    expect(changes).toEqual(['light']);
    stop();
    document.documentElement.dataset.theme = 'dark';
    await new Promise((r) => setTimeout(r, 10));
    expect(changes).toEqual(['light']);
  });
});
