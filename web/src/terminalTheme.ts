const DARK_ANSI = {
  black: '#2e3436', red: '#cc0000', green: '#4e9a06', yellow: '#c4a000',
  blue: '#3465a4', magenta: '#75507b', cyan: '#06989a', white: '#d3d7cf',
  brightBlack: '#555753', brightRed: '#ef2929', brightGreen: '#8ae234', brightYellow: '#fce94f',
  brightBlue: '#729fcf', brightMagenta: '#ad7fa8', brightCyan: '#34e2e2', brightWhite: '#eeeeec',
};

const LIGHT_ANSI = {
  black: '#1f2328', red: '#b91c1c', green: '#15803d', yellow: '#8a6400',
  blue: '#1d4ed8', magenta: '#86198f', cyan: '#0e7490', white: '#e5e7eb',
  brightBlack: '#4b5563', brightRed: '#dc2626', brightGreen: '#16a34a', brightYellow: '#6b5000',
  brightBlue: '#2563eb', brightMagenta: '#a21caf', brightCyan: '#0891b2', brightWhite: '#f3f4f6',
};

export function termTheme(dark: boolean) {
  const base = dark
    ? { background: '#0e1116', foreground: '#d5dae1', cursor: '#6aa2ff', selectionBackground: '#facc15cc', selectionForeground: '#111827' }
    : { background: '#ffffff', foreground: '#1f2937', cursor: '#2563eb', selectionBackground: '#fde047cc', selectionForeground: '#111827' };
  return { ...base, ...(dark ? DARK_ANSI : LIGHT_ANSI) };
}

export function hexToXtermRgb(hex: string): string {
  let s = String(hex || '').replace(/^#/, '');
  if (s.length === 3) s = s.split('').map((c) => c + c).join('');
  if (!/^[0-9a-fA-F]{6}$/.test(s)) return 'rgb:0000/0000/0000';
  const rr = s.slice(0, 2);
  const gg = s.slice(2, 4);
  const bb = s.slice(4, 6);
  return `rgb:${rr}${rr}/${gg}${gg}/${bb}${bb}`;
}

export function oscColorReply(code: number, data: string, dark: boolean): string | null {
  if (String(data ?? '').trim() !== '?') return null;
  const theme = termTheme(dark);
  const color = code === 10 ? theme.foreground : code === 11 ? theme.background : code === 12 ? theme.cursor : '';
  if (!color) return null;
  return `\x1b]${code};${hexToXtermRgb(color)}\x07`;
}
