function isLoopbackHost(host: string): boolean {
  const h = String(host || '').trim().toLowerCase().replace(/^\[/, '').replace(/\]$/, '');
  return !h || h === 'localhost' || h === '::1' || h === '0.0.0.0' || /^127\./.test(h);
}

export function siteHost(
  listenHost?: string | null,
  lanHost?: string | null,
  locHost?: string | null,
): string {
  const lh = String(listenHost || '').trim();
  if (lh && lh !== '0.0.0.0' && lh !== '::') return lh;
  const lan = String(lanHost || '').trim();
  const loc = String(locHost ?? (typeof location !== 'undefined' ? location.hostname : '')).trim();
  if (lan && isLoopbackHost(loc)) return lan;
  return loc || lan || '127.0.0.1';
}
