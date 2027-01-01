import { navicatNcxDecrypt, navicatNcxEncrypt } from './crypto.js';

// ConnType 取值 Navicat 未公开，集中在此便于按实测校准
export const NAVICAT_CONN_TYPE = { mysql: 0, postgres: 1, sqlite: 3, redis: 7 };

// 导出密码算法统一在 server/crypto.js，这里只保留薄封装与对外同名 API
export const navicatEncrypt = navicatNcxEncrypt;
export const navicatDecrypt = navicatNcxDecrypt;

function esc(s) {
  return String(s ?? '')
    .replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
}

export function buildNcx(entries) {
  const rows = (entries || []).map((e) => {
    const attrs = [
      ['ConnectionName', e.name],
      ['ConnType', NAVICAT_CONN_TYPE[e.type] ?? ''],
      ['Host', e.host ?? ''],
      ['Port', e.port ?? ''],
      ['Database', e.database ?? ''],
      ['UserName', e.user ?? ''],
      ['Password', navicatEncrypt(e.password || '')],
    ];
    return `  <Connection ${attrs.map(([k, v]) => `${k}="${esc(v)}"`).join(' ')}/>`;
  });
  return ['<?xml version="1.0" encoding="UTF-8"?>', '<Connections>', ...rows, '</Connections>', ''].join('\n');
}

export function connectionString(profile, password, { withPassword = false } = {}) {
  if (profile.type === 'sqlite') return String(profile.database || '');
  const user = encodeURIComponent(profile.user || '');
  const pw = withPassword ? encodeURIComponent(password || '') : '';
  let auth = '';
  if (user) auth = withPassword ? `${user}:${pw}@` : `${user}@`;
  else if (withPassword && password) auth = `:${pw}@`;
  const host = profile.host || '';
  if (profile.type === 'mysql') return `mysql://${auth}${host}:${profile.port || 3306}/${encodeURIComponent(profile.database || '')}`;
  if (profile.type === 'postgres') return `postgresql://${auth}${host}:${profile.port || 5432}/${encodeURIComponent(profile.database || '')}`;
  if (profile.type === 'redis') return `redis://${auth}${host}:${profile.port || 6379}/${profile.database || 0}`;
  return '';
}
