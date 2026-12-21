import { ref, computed } from 'vue';

export type ThemeMode = 'dark' | 'light';
const STORE = 'devflow-theme';

function initial(): ThemeMode {
  try {
    const s = localStorage.getItem(STORE);
    if (s === 'light' || s === 'dark') return s;
  } catch { /* ignore */ }
  // 默认浅色：只有 Agent 终端区域固定深色，首页等其他界面不跟随系统深色变成黑色
  return 'light';
}

const theme = ref<ThemeMode>(initial());

function apply() {
  const root = typeof document !== 'undefined' ? document.documentElement : null;
  if (root) {
    root.dataset.theme = theme.value;
    root.classList.toggle('dark', theme.value === 'dark');   // Element Plus 暗色变量
  }
  try { localStorage.setItem(STORE, theme.value); } catch { /* ignore */ }
}
apply();

export function useTheme() {
  return {
    theme,
    isDark: computed(() => theme.value === 'dark'),
    toggle() {
      theme.value = theme.value === 'dark' ? 'light' : 'dark';
      apply();
    },
  };
}
