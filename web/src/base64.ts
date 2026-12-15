// Base64 编解码（UTF-8 安全）：FilePreview 与记事本共用的纯函数；解码自动识别 UTF-8 / UTF-16LE。
export type B64Encoding = 'utf-8' | 'utf-16le' | 'utf-16be';
export interface B64DecodeResult {
  text: string;
  encoding: B64Encoding;
}

export function encodeB64(src: string): string {
  return btoa(unescape(encodeURIComponent(src)));
}

function bytesOf(src: string): Uint8Array {
  const bin = atob(String(src || '').trim());
  const bytes = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) bytes[i] = bin.charCodeAt(i);
  return bytes;
}

function tryDecode(bytes: Uint8Array, encoding: 'utf-8' | 'utf-16le'): string | null {
  try {
    return new TextDecoder(encoding, { fatal: true }).decode(bytes);
  } catch {
    return null;
  }
}

function decodeUtf16be(bytes: Uint8Array): string | null {
  if (bytes.length % 2 !== 0) return null;
  const swapped = new Uint8Array(bytes.length);
  for (let i = 0; i < bytes.length; i += 2) {
    swapped[i] = bytes[i + 1];
    swapped[i + 1] = bytes[i];
  }
  return tryDecode(swapped, 'utf-16le');
}

function hasControl(s: string): boolean {
  for (const ch of s) {
    const cp = ch.codePointAt(0)!;
    if ((cp < 0x20 && ch !== '\n' && ch !== '\r' && ch !== '\t') || cp === 0x7f || cp === 0xfffd) return true;
  }
  return false;
}

function textScore(s: string): number {
  if (!s) return 0;
  const chars = [...s];
  let score = 0;
  for (const ch of chars) {
    const cp = ch.codePointAt(0)!;
    if ((cp < 0x20 && ch !== '\n' && ch !== '\r' && ch !== '\t') || cp === 0x7f || cp === 0xfffd) return -1000;
    if (/\s/.test(ch)) { score += 0.5; continue; }
    if (/[\p{L}\p{N}]/u.test(ch)) { score += 1; continue; }
    if (/\p{Extended_Pictographic}/u.test(ch)) { score += 0.8; continue; }
    score += 0.2;
  }
  return score / chars.length;
}

export function decodeB64Info(src: string): B64DecodeResult {
  const trimmed = String(src || '').trim();
  if (!trimmed) return { text: '', encoding: 'utf-8' };
  const bytes = bytesOf(trimmed);

  if (bytes.length >= 3 && bytes[0] === 0xef && bytes[1] === 0xbb && bytes[2] === 0xbf) {
    const text = tryDecode(bytes.subarray(3), 'utf-8');
    if (text !== null) return { text, encoding: 'utf-8' };
  }
  if (bytes.length >= 2 && bytes[0] === 0xff && bytes[1] === 0xfe) {
    const text = tryDecode(bytes.subarray(2), 'utf-16le');
    if (text !== null) return { text, encoding: 'utf-16le' };
  }
  if (bytes.length >= 2 && bytes[0] === 0xfe && bytes[1] === 0xff) {
    const text = decodeUtf16be(bytes.subarray(2));
    if (text !== null) return { text, encoding: 'utf-16be' };
  }

  const utf8 = tryDecode(bytes, 'utf-8');
  const utf16le = bytes.length % 2 === 0 ? tryDecode(bytes, 'utf-16le') : null;

  if (utf8 !== null && utf16le !== null) {
    const s8 = textScore(utf8);
    const s16 = textScore(utf16le);
    const preferUtf16 = s16 > -1000 && (
      s8 < 0
      || (/[A-Za-z]/.test(utf8) && s16 > s8 + 0.25)
    );
    if (preferUtf16) return { text: utf16le, encoding: 'utf-16le' };
    return { text: utf8, encoding: 'utf-8' };
  }
  if (utf8 !== null) return { text: utf8, encoding: 'utf-8' };
  if (utf16le !== null) {
    const s16 = textScore(utf16le);
    if (s16 > -1000) return { text: utf16le, encoding: 'utf-16le' };
  }
  throw new Error('invalid-base64');
}

export function decodeB64(src: string): string {
  return decodeB64Info(src).text;
}
