import fs from 'node:fs';
import path from 'node:path';
import { checkLocalDir, listLocalPackages, normalizeUpgradeDir } from './upgrade-local.js';

export const UPGRADE_API_URL = 'https://gitee.com/api/v5/repos/slxxzh12/vscode-ai/releases?per_page=30';
export const UPGRADE_PAGE_URL = 'https://gitee.com/slxxzh12/vscode-ai/releases';
export const CACHE_MS = 15 * 24 * 60 * 60 * 1000;   // 15 天
export const SHORT_CACHE_MS = 10 * 60 * 1000;      // 最新 release 无匹配包时短暂缓存，便于后续上传后及时识别

const norm = (v) => String(v == null ? '' : v).trim();

function formatLocalDay(t) {
  const d = new Date(t);
  const p = (n) => String(n).padStart(2, '0');
  return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())}`;
}

// 每端口自动检查记录：{ day: 'YYYY-MM-DD', result }；读不到/损坏视为当天未检查
function readAutoState(file) {
  if (!file) return null;
  try {
    const data = JSON.parse(fs.readFileSync(file, 'utf8'));
    if (!data || typeof data !== 'object' || !data.result || typeof data.result !== 'object') return null;
    return { day: norm(data.day), result: data.result };
  } catch {
    return null;
  }
}

function writeAutoState(file, day, result) {
  if (!file) return;
  try {
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.writeFileSync(file, JSON.stringify({ day, result }, null, 2), 'utf8');
  } catch { /* 写入失败不影响检测结果 */ }
}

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
  getLocalDir = () => '',
  scanLocal = listLocalPackages,
  stateFile = '',
  dayOf = formatLocalDay,
} = {}) {
  let cache = null; // { result, expiresAt }
  let lastResult = null;

  async function fetchRemote(force, t, manual = false) {
    if (!force && cache && cache.expiresAt > t) return cache.result;
    const current = norm(currentVersion);
    const day = dayOf(t);
    // 自动检查频率控制：同一端口当天已检查过则不再请求远端，直接复用当天结果（手动检查不受限）
    if (!manual && stateFile) {
      const saved = readAutoState(stateFile);
      if (saved && saved.day === day) {
        const result = saved.result;
        cache = { result, expiresAt: t + shortCacheMs };
        return result;
      }
    }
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
      const pickedTag = picked ? norm(picked.tag_name) : '';
      const latest = pickedTag || norm(newest.tag_name);
      const hasUpdate = !!latest && !!current && compareVersion(latest, current) > 0;
      const downloadUrl = asset ? asset.url : pageUrl;
      const result = {
        ok: true, current, latest, hasUpdate, url: pageUrl, downloadUrl,
        assetName: asset ? asset.name : '', assetUrl: asset ? asset.url : '',
        source: 'remote', checkedAt: t,
      };
      const ttl = (picked === newest && asset) ? cacheMs : shortCacheMs;
      cache = { result, expiresAt: t + ttl };
      writeAutoState(stateFile, day, result);
      return result;
    } catch (e) {
      const err = String((e && e.message) || e);
      const result = cache
        ? { ...cache.result, stale: true, error: err, checkedAt: t }
        : {
            ok: false, current, latest: '', hasUpdate: false, url: pageUrl, downloadUrl: pageUrl,
            assetName: '', assetUrl: '', source: '',
            error: err, checkedAt: t,
          };
      writeAutoState(stateFile, day, result);
      return result;
    }
  }

  function pickLocalBest(list, current) {
    let best = null;
    for (const p of Array.isArray(list) ? list : []) {
      if (!p || !p.version || !p.path) continue;
      if (compareVersion(p.version, current) <= 0) continue;
      if (!best || compareVersion(p.version, best.version) > 0) best = p;
    }
    return best;
  }

  async function check(force = false, { manual = false } = {}) {
    const t = now();
    const current = norm(currentVersion);
    const dir = normalizeUpgradeDir(typeof getLocalDir === 'function' ? getLocalDir() : getLocalDir);
    let local = null;
    let localAvailable = false;
    if (dir) {
      const valid = checkLocalDir(dir);
      if (valid.ok) {
        try {
          const list = await scanLocal(dir, { platform, arch, bundledOpencode });
          localAvailable = true;
          local = pickLocalBest(list, current);
        } catch { /* 目录不可读时忽略本地检测 */ }
      }
    }
    // 自动检查时本地目录已经检查到更新就直接采用，不再请求远端（省远端配额）
    let remote = null;
    if (!(local && !manual)) remote = await fetchRemote(force, t, manual);
    let result;
    if (local) {
      const remoteHas = !!(remote && remote.ok && remote.hasUpdate);
      const remoteVersion = remote && remote.latest ? remote.latest : '';
      if (!remoteHas || !remoteVersion || compareVersion(local.version, remoteVersion) >= 0) {
        result = {
          ...(remote || {}),
          ok: true,
          current,
          latest: local.version,
          hasUpdate: true,
          source: 'local',
          localZipPath: local.path,
          assetName: local.fileName,
          assetUrl: local.path,
          downloadUrl: pageUrl,
          url: pageUrl,
          checkedAt: t,
        };
        delete result.error;
        delete result.stale;
      } else {
        result = { ...remote, source: 'remote' };
      }
    } else if (remote && remote.ok && !remote.error) {
      result = { ...remote };
    } else if (localAvailable) {
      // 远端接口不可用（如 http-403）但本地检测目录可用：视为检测成功，不报失败
      result = {
        ok: true, current, latest: current, hasUpdate: false, url: pageUrl, downloadUrl: pageUrl,
        assetName: '', assetUrl: '', source: 'local', checkedAt: t,
      };
    } else {
      result = remote
        ? { ...remote }
        : {
            ok: false, current, latest: '', hasUpdate: false, url: pageUrl, downloadUrl: pageUrl,
            assetName: '', assetUrl: '', source: '', error: 'no-result', checkedAt: t,
          };
    }
    lastResult = result;
    return result;
  }

  return { check, status() { return lastResult || (cache ? cache.result : null); } };
}
