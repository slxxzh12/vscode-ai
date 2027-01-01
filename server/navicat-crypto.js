import { badSecret, deriveKey, loadOrCreateKey, openGcm, sealGcm } from './crypto.js';

// Navicat 加解密统一走 server/crypto.js 的通用原语：
// - 第 1 层 seal/open：字段级密码，直接用主密钥（兼容旧数据）
// - 第 2 层 seal2/open2：整份数据落盘再套一层；两层子密钥由同一主密钥 HKDF 派生，不额外落盘密钥文件
export function createNavicatCrypto({ keyFile }) {
  let keys = null;
  const get = () => {
    if (keys) return keys;
    const master = loadOrCreateKey(keyFile);
    keys = {
      field: master,
      store1: deriveKey(master, 'navicat-store-1'),
      store2: deriveKey(master, 'navicat-store-2'),
    };
    return keys;
  };
  return {
    seal(plaintext) {
      if (plaintext === undefined || plaintext === null || plaintext === '') return null;
      return sealGcm(get().field, plaintext);
    },
    open(box) {
      if (!box) return '';
      return openGcm(get().field, box).toString('utf8');
    },
    seal2(plaintext) {
      if (plaintext === undefined || plaintext === null || plaintext === '') return null;
      const k = get();
      const inner = sealGcm(k.store1, String(plaintext));
      return { v: 2, box: sealGcm(k.store2, JSON.stringify(inner)) };
    },
    open2(box) {
      if (!box) return '';
      const k = get();
      let inner;
      try {
        inner = JSON.parse(openGcm(k.store2, box.box).toString('utf8'));
      } catch { throw badSecret(); }
      return openGcm(k.store1, inner).toString('utf8');
    },
  };
}
