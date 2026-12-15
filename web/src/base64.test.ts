import { describe, it, expect } from 'vitest';
import { encodeB64, decodeB64, decodeB64Info } from './base64';

function b64FromBytes(bytes: number[]): string {
  return btoa(String.fromCharCode(...bytes));
}
function encodeUtf16leB64(s: string, bom = false): string {
  const bytes: number[] = bom ? [0xff, 0xfe] : [];
  for (let i = 0; i < s.length; i++) {
    const code = s.charCodeAt(i);
    bytes.push(code & 0xff, code >> 8);
  }
  return b64FromBytes(bytes);
}

describe('base64', () => {
  it('空串编解码', () => {
    expect(encodeB64('')).toBe('');
    expect(decodeB64('')).toBe('');
  });

  it('ASCII 往返', () => {
    expect(encodeB64('hello')).toBe('aGVsbG8=');
    expect(decodeB64('aGVsbG8=')).toBe('hello');
    expect(decodeB64Info('aGVsbG8=')).toEqual({ text: 'hello', encoding: 'utf-8' });
  });

  it('中文往返', () => {
    const src = '你好，世界';
    expect(decodeB64(encodeB64(src))).toBe(src);
    expect(decodeB64Info(encodeB64(src)).encoding).toBe('utf-8');
  });

  it('偶数长度 UTF-8 不误判为 UTF-16LE', () => {
    expect(decodeB64(encodeB64('test'))).toBe('test');
    expect(decodeB64(encodeB64('abcd'))).toBe('abcd');
    expect(decodeB64(encodeB64('整瑳'))).toBe('整瑳');
  });

  it('emoji 往返', () => {
    const src = 'a😀b';
    expect(decodeB64(encodeB64(src))).toBe(src);
  });

  it('UTF-16LE ASCII 自动识别并解码', () => {
    const b64 = encodeUtf16leB64('hello');
    expect(decodeB64Info(b64)).toEqual({ text: 'hello', encoding: 'utf-16le' });
    expect(decodeB64(b64)).toBe('hello');
  });

  it('UTF-16LE 中文自动识别并解码（含字节恰好是合法 ASCII 的情况）', () => {
    for (const src of ['你好', '你好世界']) {
      const b64 = encodeUtf16leB64(src);
      expect(decodeB64Info(b64)).toEqual({ text: src, encoding: 'utf-16le' });
      expect(decodeB64(b64)).toBe(src);
    }
  });

  it('带 BOM 的 UTF-16LE / UTF-8 可解码且不保留 BOM 字符', () => {
    expect(decodeB64Info(encodeUtf16leB64('hello', true))).toEqual({ text: 'hello', encoding: 'utf-16le' });
    const utf8Bom = b64FromBytes([0xef, 0xbb, 0xbf, ...Array.from(new TextEncoder().encode('你好'))]);
    expect(decodeB64Info(utf8Bom)).toEqual({ text: '你好', encoding: 'utf-8' });
  });

  it('解码忽略首尾空白，非法输入抛出', () => {
    expect(decodeB64('  aGVsbG8=  ')).toBe('hello');
    expect(() => decodeB64('!!!not-base64!!!')).toThrow();
  });
});
