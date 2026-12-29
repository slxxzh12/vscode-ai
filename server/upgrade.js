export const UPGRADE_API_URL = 'https://gitee.com/api/v5/repos/slxxzh12/vscode-ai/releases?per_page=30';
export const UPGRADE_PAGE_URL = 'https://gitee.com/slxxzh12/vscode-ai/releases';
export const CACHE_MS = 15 * 24 * 60 * 60 * 1000;   // 15 天
export const SHORT_CACHE_MS = 10 * 60 * 1000;      // 最新 release 无匹配包时短暂缓存，便于后续上传后及时识别

const norm = (v) => String(v == null ? '' : v).trim();

// 版本比较：vYYYYMMDD 或 vYYYYMMDDHHmmss 按数值比；否则回退字符串比较
export function compareVersion(a, b) {
  const x = norm(a).replace(/^v/i, '');
  const y = norm(b).replace(/^v/i, '');
  if (/^\d{8,14}$/.test(x) && /^\d{8,14}$/.test(y)) {
    const nx = Number(x); const ny = Number(y);
    return nx < ny ? -1 : nx > ny ? 1 : 0;
  }
  // vYYYYMMDD_HHmmss 这类带下划线的版本：按数字段逐段比较，避免日期相同时间不同被判相等
  if (/^v?\d+(?:_\d+)+$/i.test(norm(a)) && /^v?\d+(?:_\d+)+$/i.test(norm(b))) {
    const pa = norm(a).replace(/^v/i, '').split(/[^0-9]+/).filter(Boolean).map(Number);
    const pb = norm(b).replace(/^v/i, '').split(/[^0-9]+/).filter(Boolean).map(Number);
    const n = Math.max(pa.length, pb.length);
    for (let i = 0; i < n; i++) {
      const va = pa[i] || 0; const vb = pb[i] || 0;
      if (va !== vb) return va < vb ? -1 : 1;
    }
    return 0;
  }
  return x < y ? -1 : x > y ? 1 : 0;
}

function platformName(platform) {
  if (platform === 'win32') return 'windows';
  if (platform === 'darwin') return 'macos';
  return String(platform || '').toLowerCase();
}

// 从 release assets 里挑与当前平台/架构/是否内置 opencode 匹配的产品包
export function pickUpgradeAsset(assets, { platform = process.platform, arch = process.arch, bundledOpencode = false } = {}) {
  if (!Array.isArray(assets)) return null;
  const products = assets.filter((a) => a && typeof a.browser_download_url === 'string'
    && /^void-ai-.*\.zip$/i.test(String(a.name || '')));
  if (!products.length) return null;
  const os = platformName(platform);
  const exact = products.filter((a) => new RegExp(`^void-ai-${os}-${arch}-`, 'i').test(String(a.name || '')));
  const pool = exact.length ? exact : products;
  const wantBundled = !!bundledOpencode;
  const hit = pool.find((a) => {
    const isBundled = /-opencode\.zip$/i.test(String(a.name || ''));
    return isBundled === wantBundled;
  }) || pool[0];
  return { name: String(hit.name || ''), url: String(hit.browser_download_url || '') };
}

// 从 release 的 assets 里挑产品包下载地址（名称形如 void-ai-*.zip）；没有则回退下载页
export function pickDownloadUrl(assets, fallback, opts = {}) {
  const hit = pickUpgradeAsset(assets, opts);
  return hit ? hit.url : fallback;
}

function normalizeReleases(data) {
  const arr = Array.isArray(data) ? data : (data && typeof data === 'object' ? [data] : []);
  return arr
    .filter((r) => r && typeof r === 'object' && norm(r.tag_name))
    .slice()
    .sort((a, b) => compareVersion(norm(b.tag_name), norm(a.tag_name)));
}

// 升级检测器：拉远端 releases 的 tag 与本地版本比对；带缓存、失败静默回退。
// 最新 release 没挂当前平台的产品包时（例如只建了 tag/源码包），跳过它，取最近一个带匹配包的 release。
export function createUpgradeChecker({
  apiUrl = UPGRADE_API_URL,
  pageUrl = UPGRADE_PAGE_URL,
  currentVersion = '',
  timeoutMs = 5000,
  cacheMs = CACHE_MS,
  shortCacheMs = SHORT_CACHE_MS,
  fetchImpl = fetch,
  now = Date.now,
  platform = process.platform,
  arch = process.arch,
  bundledOpencode = false,
} = {}) {
  let cache = null; // { result, expiresAt }

  async function check(force = false) {
    const t = now();
    if (!force && cache && cache.expiresAt > t) return cache.result;
    const current = norm(currentVersion);
    try {
      const res = await fetchImpl(apiUrl, {
        signal: AbortSignal.timeout(timeoutMs),
        headers: { 'User-Agent': 'devflow' },
      });
      if (!res.ok) throw new Error(`http-${res.status}`);
      const releases = normalizeReleases(await res.json());
      if (!releases.length) throw new Error('no-releases');
      const newest = releases[0];
      let picked = null;
      let asset = null;
      for (const rel of releases) {
        const a = pickUpgradeAsset(rel.assets, { platform, arch, bundledOpencode });
        if (a) { picked = rel; asset = a; break; }
      }
      const latest = norm(newest.tag_name);
      const pickedTag = picked ? norm(picked.tag_name) : '';
      const hasUpdate = !!pickedTag && !!current && compareVersion(pickedTag, current) > 0;
      const downloadUrl = asset ? asset.url : pageUrl;
      const result = {
        ok: true, current, latest, hasUpdate, url: pageUrl, downloadUrl,
        assetName: asset ? asset.name : '', assetUrl: asset ? asset.url : '',
        checkedAt: t,
      };
      const ttl = (picked === newest && asset) ? cacheMs : shortCacheMs;
      cache = { result, expiresAt: t + ttl };
      return result;
    } catch (e) {
      const err = String((e && e.message) || e);
      if (cache) return { ...cache.result, ok: false, stale: true, error: err, checkedAt: t };
      return {
        ok: false, current, latest: '', hasUpdate: false, url: pageUrl, downloadUrl: pageUrl,
        assetName: '', assetUrl: '',
        error: err, checkedAt: t,
      };
    }
  }

  return { check, status() { return cache ? cache.result : null; } };
}
