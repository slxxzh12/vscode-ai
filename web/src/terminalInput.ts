export function nextTerminalLine(line: string, data: string): string {
  let buf = line;
  for (const ch of data) {
    if (ch === '\r' || ch === '\n' || ch === '\x03' || ch === '\x15' || ch === '\x1b') {
      buf = '';
      continue;
    }
    if (ch === '\x7f' || ch === '\b') {
      buf = buf.slice(0, -1);
      continue;
    }
    if (ch.charCodeAt(0) >= 0x20) buf += ch;
  }
  return buf;
}

export function isSlashCommandInput(line: string): boolean {
  const s = line.trimStart();
  return s.startsWith('/') && s.length > 1;
}
