import type { NginxRule } from '../tools/nginx/useNginx';

// 与 StaticSiteCard 的访问链接一致：按规则算静态网站根地址（以 / 结尾）。
function sitePrefixOf(rule: Pick<NginxRule, 'sitePrefix'>): string {
  const s = String(rule.sitePrefix || '').replace(/\\/g, '/').replace(/^\/+|\/+$/g, '');
  return s ? `/${s}` : '';
}

export function staticSiteBase(rule: NginxRule, loc: { hostname: string; origin: string }): string {
  if (!rule.id) return '';
  const base = rule.mode === 'port'
    ? `http://${rule.listenHost === '0.0.0.0' ? loc.hostname : rule.listenHost}:${rule.listenPort}`
    : `${loc.origin}${rule.pathPrefix}`;
  return `${base}${sitePrefixOf(rule)}/`;
}

export function reportFileUrl(
  rule: NginxRule,
  fileName: string,
  loc: { hostname: string; origin: string } = globalThis.location,
): string {
  const base = staticSiteBase(rule, loc);
  return base ? `${base}${encodeURIComponent(fileName)}` : '';
}
