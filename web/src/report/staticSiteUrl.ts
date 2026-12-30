import type { NginxRule, NginxSiteInfo } from '../tools/nginx/useNginx';
import { AI_SITE_DEFAULT_PORT } from '@devflow/shared';
import { siteHost } from '../siteHost';

// 与 StaticSiteCard 的访问链接一致：按规则算静态网站根地址（以 / 结尾）。
function sitePrefixOf(rule: Pick<NginxRule, 'sitePrefix'>): string {
  const s = String(rule.sitePrefix || '').replace(/\\/g, '/').replace(/^\/+|\/+$/g, '');
  return s ? `/${s}` : '';
}

export function staticSiteBase(
  rule: NginxRule,
  loc: { hostname: string; origin: string },
  site: NginxSiteInfo | null = null,
): string {
  if (!rule.id) return '';
  const host = siteHost(site?.listenHost, site?.lanHost, loc.hostname);
  const port = Number(site?.listenPort) || AI_SITE_DEFAULT_PORT;
  return `http://${host}:${port}${sitePrefixOf(rule)}/`;
}

export function reportFileUrl(
  rule: NginxRule,
  fileName: string,
  loc: { hostname: string; origin: string } = globalThis.location,
  site: NginxSiteInfo | null = null,
): string {
  const base = staticSiteBase(rule, loc, site);
  return base ? `${base}${encodeURIComponent(fileName)}` : '';
}
