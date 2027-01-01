import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';

const KEY_BYTES = 32;
const GCM_IV_BYTES = 12;
export const SCRYPT_KDF = Object.freeze({ name: 'scrypt', N: 32768, r: 8, p: 1 });
const SCRYPT_MAXMEM = 64 * 1024 * 1024;

export function b64(buf) { return Buffer.from(buf).toString('base64'); }
export function unb64(s) { return Buffer.from(s, 'base64'); }

export function badSecret(message = 'bad secret') {
  const e = new Error(message);
  e.code = 'bad-secret';
  return e;
}

// 机器密钥：随机 32 字节，首次使用时生成并落盘（数据目录内，不进版本库）
export function loadOrCreateKey(keyFile) {
  try {
    const raw = fs.readFileSync(keyFile);
    if (raw.length === KEY_BYTES) return raw;
  } catch { /* 不存在或损坏，重建 */ }
  const key = crypto.randomBytes(KEY_BYTES);
  fs.mkdirSync(path.dirname(keyFile), { recursive: true });
  fs.writeFileSync(keyFile, key);
  try { fs.chmodSync(keyFile, 0o600); } catch { /* Windows 上尽力而为 */ }
  return key;
}

// 由同一把主密钥按用途派生独立子密钥（HKDF），避免到处落盘多把密钥
export function deriveKey(masterKey, purpose) {
  return Buffer.from(crypto.hkdfSync('sha256', masterKey, Buffer.alloc(0), Buffer.from(`devflow:${purpose}`, 'utf8'), KEY_BYTES));
}

// 口令派生密钥（scrypt，llm.vault 用）
export function derivePassphraseKey(passphrase, salt) {
  return crypto.scryptSync(Buffer.from(passphrase, 'utf8'), salt, KEY_BYTES, { N: SCRYPT_KDF.N, r: SCRYPT_KDF.r, p: SCRYPT_KDF.p, maxmem: SCRYPT_MAXMEM });
}

// AES-256-GCM 通用加密：返回可 JSON 落盘的盒子 { v, iv, tag, ct }
export function sealGcm(key, plaintext, { version = 1 } = {}) {
  const iv = crypto.randomBytes(GCM_IV_BYTES);
  const c = crypto.createCipheriv('aes-256-gcm', key, iv);
  const input = Buffer.isBuffer(plaintext) ? plaintext : Buffer.from(String(plaintext), 'utf8');
  const ct = Buffer.concat([c.update(input), c.final()]);
  return { v: version, iv: b64(iv), tag: b64(c.getAuthTag()), ct: b64(ct) };
}

// AES-256-GCM 通用解密：认证失败抛 bad-secret
export function openGcm(key, box) {
  try {
    const d = crypto.createDecipheriv('aes-256-gcm', key, unb64(box.iv));
    d.setAuthTag(unb64(box.tag));
    return Buffer.concat([d.update(unb64(box.ct)), d.final()]);
  } catch { throw badSecret(); }
}

// Navicat 导出文件里的密码算法（与 Navicat 11 系一致）：
// AES-128-CBC，key/IV 固定（Navicat 约定），输出大写 hex
const NAVICAT_NCX_KEY = Buffer.from('libcckeylibcckey', 'latin1');
const NAVICAT_NCX_IV = Buffer.from('libcciv libcciv ', 'latin1');

export function navicatNcxEncrypt(plain) {
  const c = crypto.createCipheriv('aes-128-cbc', NAVICAT_NCX_KEY, NAVICAT_NCX_IV);
  const ct = Buffer.concat([c.update(Buffer.from(String(plain ?? ''), 'utf8')), c.final()]);
  return ct.toString('hex').toUpperCase();
}

export function navicatNcxDecrypt(hex) {
  const bin = Buffer.from(String(hex ?? '').trim(), 'hex');
  const d = crypto.createDecipheriv('aes-128-cbc', NAVICAT_NCX_KEY, NAVICAT_NCX_IV);
  return Buffer.concat([d.update(bin), d.final()]).toString('utf8');
}
