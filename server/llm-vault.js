import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { b64, derivePassphraseKey, openGcm, SCRYPT_KDF, sealGcm, unb64 } from './crypto.js';

const KDF = SCRYPT_KDF;

// 加解密统一走 server/crypto.js 的通用原语
const encrypt = (key, plaintext) => sealGcm(key, plaintext);
const decrypt = (key, box) => openGcm(key, box);
function vaultErr(code, message) { const e = new Error(message || code); e.code = code; return e; }

export function createVault({ file }) {
  let dek = null;
  let data = null;
  function read() { try { return JSON.parse(fs.readFileSync(file, 'utf8')); } catch { return null; } }
  function write(obj) {
    fs.mkdirSync(path.dirname(file), { recursive: true });
    const tmp = file + '.tmp';
    fs.writeFileSync(tmp, JSON.stringify(obj), 'utf8');
    fs.renameSync(tmp, file);
  }
  function persist() { const raw = read(); raw.data = encrypt(dek, Buffer.from(JSON.stringify(data), 'utf8')); write(raw); }
  const api = {
    status() { const raw = read(); return { initialized: !!raw, unlocked: !!dek }; },
    init(passphrase) {
      if (read()) throw vaultErr('exists', 'vault already initialized');
      const salt = crypto.randomBytes(16);
      const kek = derivePassphraseKey(passphrase, salt);
      dek = crypto.randomBytes(32);
      data = { enabled: true };
      const raw = { v: 1, salt: b64(salt), kdf: { ...KDF }, wrappedDek: encrypt(kek, dek), data: null };
      raw.data = encrypt(dek, Buffer.from(JSON.stringify(data), 'utf8'));
      write(raw);
      return api.status();
    },
    unlock(passphrase) {
      const raw = read();
      if (!raw) throw vaultErr('not-init', 'vault not initialized');
      let dekBuf;
      try { dekBuf = decrypt(derivePassphraseKey(passphrase, unb64(raw.salt)), raw.wrappedDek); }
      catch { throw vaultErr('bad-passphrase', 'bad passphrase'); }
      try { data = JSON.parse(decrypt(dekBuf, raw.data).toString('utf8')); }
      catch { throw vaultErr('bad-passphrase', 'bad passphrase'); }
      dek = dekBuf;
      return api.status();
    },
    lock() { dek = null; data = null; return api.status(); },
    reset() {
      try { fs.unlinkSync(file); } catch { /* already gone */ }
      try { fs.unlinkSync(file + '.tmp'); } catch { /* ignore */ }
      dek = null; data = null;
      return api.status();
    },
    getData() { if (!data) throw vaultErr('locked', 'vault locked'); return data; },
    update(fn) { if (!data) throw vaultErr('locked', 'vault locked'); fn(data); persist(); return data; },
    changePassphrase(oldP, newP) {
      const raw = read();
      if (!raw) throw vaultErr('not-init', 'vault not initialized');
      let dekBuf;
      try { dekBuf = decrypt(derivePassphraseKey(oldP, unb64(raw.salt)), raw.wrappedDek); }
      catch { throw vaultErr('bad-passphrase', 'bad passphrase'); }
      const salt = crypto.randomBytes(16);
      raw.salt = b64(salt);
      raw.wrappedDek = encrypt(derivePassphraseKey(newP, salt), dekBuf);
      write(raw);
      if (dek) dek = dekBuf;
      return api.status();
    },
  };
  return api;
}
