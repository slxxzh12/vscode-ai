export type MarkdownTheme = 'dark' | 'light' | 'auto';

// 统一主题解析：显式主题 > documentElement.dataset.theme > 系统偏好（浅色→light，否则 dark）。
export function resolveMarkdownTheme(theme: MarkdownTheme = 'auto'): 'dark' | 'light' {
  if (theme === 'dark' || theme === 'light') return theme;
  if (typeof document !== 'undefined') {
    const t = document.documentElement && document.documentElement.dataset
      ? document.documentElement.dataset.theme
      : undefined;
    if (t === 'light' || t === 'dark') return t;
  }
  if (typeof window !== 'undefined' && typeof window.matchMedia === 'function') {
    return window.matchMedia('(prefers-color-scheme: light)').matches ? 'light' : 'dark';
  }
  return 'dark';
}

// 监听 data-theme 属性、系统配色偏好以及同源页面的 devflow-theme 存储变化。
export function watchMarkdownTheme(
  getTheme: () => MarkdownTheme,
  onChange: (resolved: 'dark' | 'light') => void,
): () => void {
  let last = resolveMarkdownTheme(getTheme());
  const check = () => {
    const next = resolveMarkdownTheme(getTheme());
    if (next === last) return;
    last = next;
    onChange(next);
  };
  const offs: Array<() => void> = [];

  if (typeof document !== 'undefined' && typeof MutationObserver !== 'undefined' && document.documentElement) {
    const mo = new MutationObserver(() => check());
    mo.observe(document.documentElement, { attributes: true, attributeFilter: ['data-theme'] });
    offs.push(() => mo.disconnect());
  }

  if (typeof window !== 'undefined' && typeof window.matchMedia === 'function') {
    const mql = window.matchMedia('(prefers-color-scheme: light)');
    const listener = () => check();
    if (typeof mql.addEventListener === 'function') {
      mql.addEventListener('change', listener);
      offs.push(() => mql.removeEventListener('change', listener));
    } else {
      const legacy = mql as unknown as {
        addListener?: (cb: () => void) => void;
        removeListener?: (cb: () => void) => void;
      };
      if (typeof legacy.addListener === 'function') {
        legacy.addListener(listener);
        offs.push(() => legacy.removeListener?.(listener));
      }
    }
  }

  if (typeof window !== 'undefined') {
    const onStorage = (e: StorageEvent) => {
      if (e.key !== 'devflow-theme') return;
      const v = e.newValue;
      if ((v === 'light' || v === 'dark') && typeof document !== 'undefined' && document.documentElement) {
        document.documentElement.dataset.theme = v;
        document.documentElement.classList.toggle('dark', v === 'dark');
        check();
      }
    };
    window.addEventListener('storage', onStorage);
    offs.push(() => window.removeEventListener('storage', onStorage));
  }

  return () => {
    for (const off of offs) {
      try {
        off();
      } catch {
        /* ignore */
      }
    }
  };
}
