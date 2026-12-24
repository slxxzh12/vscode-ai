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

export interface AgentLike {
  id?: string | null;
  name?: string | null;
  cmd?: string | null;
  resume?: string | null;
}

// 只有 opencode 系（含改名/改名后 resume=opencode 的 CLI）的 TUI 斜杠命令联想会吃掉第一次回车；
// 其它 agent（ClaudeCode 等）回车即执行，补发回车反而会立刻关掉 /help 之类弹层
export function isOpencodeLikeAgent(agent: AgentLike | null | undefined): boolean {
  if (!agent) return false;
  if (String(agent.resume || '').trim().toLowerCase() === 'opencode') return true;
  if (String(agent.id || '').trim().toLowerCase() === 'opencode') return true;
  const cmd = String(agent.cmd || '').trim().replace(/^["']|["']$/g, '');
  const base = cmd.replace(/\\/g, '/').split('/').pop() || '';
  const exe = base.replace(/\.(exe|cmd|bat|ps1)$/i, '').trim().toLowerCase();
  return exe === 'opencode' || exe === 'nga';
}
