function charWidth(ch: string): number {
  const cp = ch.codePointAt(0) || 0;
  if (
    cp >= 0x1100 && (
      cp <= 0x115f ||
      cp === 0x2329 || cp === 0x232a ||
      (cp >= 0x2e80 && cp <= 0xa4cf) ||
      (cp >= 0xac00 && cp <= 0xd7a3) ||
      (cp >= 0xf900 && cp <= 0xfaff) ||
      (cp >= 0xfe30 && cp <= 0xfe4f) ||
      (cp >= 0xff00 && cp <= 0xff60) ||
      (cp >= 0xffe0 && cp <= 0xffe6) ||
      (cp >= 0x20000 && cp <= 0x3fffd)
    )
  ) return 2;
  return 1;
}

export function middleEllipsis(text: string, maxWidth = 46): string {
  if (!text) return '';
  const chars = Array.from(text);
  const widths = chars.map(charWidth);
  const total = widths.reduce((a, b) => a + b, 0);
  if (total <= maxWidth) return text;

  const dots = '...';
  const budget = Math.max(2, maxWidth - dots.length);
  const tailBudget = Math.max(1, Math.floor(budget * 0.35));
  const headBudget = Math.max(1, budget - tailBudget);

  let head = '';
  let used = 0;
  for (let i = 0; i < chars.length; i++) {
    if (used + widths[i] > headBudget) break;
    head += chars[i];
    used += widths[i];
  }

  let tail = '';
  used = 0;
  for (let i = chars.length - 1; i >= 0; i--) {
    if (used + widths[i] > tailBudget) break;
    tail = chars[i] + tail;
    used += widths[i];
  }

  return `${head}${dots}${tail}`;
}
