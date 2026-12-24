import { describe, expect, it } from 'vitest';
import { isSlashCommandInput, nextTerminalLine } from './terminalInput';

describe('terminalInput slash command tracking', () => {
  it('累积可打印字符并处理退格', () => {
    let line = '';
    for (const ch of '/compact') line = nextTerminalLine(line, ch);
    expect(line).toBe('/compact');
    expect(isSlashCommandInput(line)).toBe(true);
    line = nextTerminalLine(line, '\x7f');
    expect(line).toBe('/compac');
  });

  it('回车、Ctrl+C、Ctrl+U、Esc 会清空当前行', () => {
    expect(nextTerminalLine('/compact', '\r')).toBe('');
    expect(nextTerminalLine('/compact', '\n')).toBe('');
    expect(nextTerminalLine('/compact', '\x03')).toBe('');
    expect(nextTerminalLine('/compact', '\x15')).toBe('');
    expect(nextTerminalLine('/compact', '\x1b')).toBe('');
  });

  it('只把以 / 开头且有后续字符的行判定为斜杠命令', () => {
    expect(isSlashCommandInput('/compact')).toBe(true);
    expect(isSlashCommandInput('  /undo')).toBe(true);
    expect(isSlashCommandInput('/')).toBe(false);
    expect(isSlashCommandInput('echo /compact')).toBe(false);
  });
});
