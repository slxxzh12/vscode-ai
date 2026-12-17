import { describe, expect, it } from 'vitest';
import { hexToXtermRgb, oscColorReply, termTheme } from './terminalTheme';

describe('terminalTheme', () => {
  it('浅色主题提供完整 ANSI 调色板且不把黄色映射为纯黑', () => {
    const light = termTheme(false);
    expect(light.background).toBe('#ffffff');
    expect(light.yellow).not.toBe('#111111');
    expect(light.brightYellow).not.toBe('#000000');
    const palette = light as unknown as Record<string, string>;
    for (const key of ['black', 'red', 'green', 'yellow', 'blue', 'magenta', 'cyan', 'white']) {
      expect(palette[key]).toMatch(/^#[0-9a-f]{6}$/i);
      expect(palette[`bright${key[0].toUpperCase()}${key.slice(1)}`]).toMatch(/^#[0-9a-f]{6}$/i);
    }
  });

  it('深色主题保持默认 ANSI 调色板', () => {
    const dark = termTheme(true);
    expect(dark.background).toBe('#0e1116');
    expect(dark.yellow).toBe('#c4a000');
    expect(dark.brightWhite).toBe('#eeeeec');
  });

  it('hex 颜色转 xterm rgb:rrrr/gggg/bbbb', () => {
    expect(hexToXtermRgb('#0e1116')).toBe('rgb:0e0e/1111/1616');
    expect(hexToXtermRgb('#fff')).toBe('rgb:ffff/ffff/ffff');
    expect(hexToXtermRgb('xyz')).toBe('rgb:0000/0000/0000');
  });

  it('OSC 10/11/12 查询按当前主题回复', () => {
    expect(oscColorReply(11, '?', false)).toBe('\x1b]11;rgb:ffff/ffff/ffff\x07');
    expect(oscColorReply(11, '?', true)).toBe('\x1b]11;rgb:0e0e/1111/1616\x07');
    expect(oscColorReply(10, '?', false)).toBe('\x1b]10;rgb:1f1f/2929/3737\x07');
    expect(oscColorReply(12, '?', true)).toBe('\x1b]12;rgb:6a6a/a2a2/ffff\x07');
    expect(oscColorReply(11, 'rgb:ffff/ffff/ffff', true)).toBeNull();
    expect(oscColorReply(9, '?', true)).toBeNull();
  });
});
