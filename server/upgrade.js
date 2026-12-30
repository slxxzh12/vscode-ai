import fs from 'node:fs';
import path from 'node:path';
import { DEFAULT_STATIC_SITE_PREFIX, PORT_OFFSETS } from '@devflow/shared';
import { checkLocalDir, listLocalPackages, normalizeUpgradeDir, versionFromName } from './upgrade-local.js';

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

// 加入 Server 邀请码后：升级检查追加 Server 静态资源的 /void/soft/ 目录
// （静态网站与 AI 工具网站共用站点端口 = 主端口 + PORT_OFFSETS.site）
export function masterSoftDirUrl(masterUrl) {
  let u;
  try { u = new URL(String(masterUrl || '').trim()); } catch { return ''; }
  if (!/^https?:$/.test(u.protocol) || !u.hostname) return '';
  const mainPort = Number(u.port) || (u.protocol === 'https:' ? 443 : 80);
  const sitePort = mainPort + PORT_OFFSETS.site;
  if (!Number.isInteger(sitePort) || sitePort < 1 || sitePort > 65535) return '';
  u.port = String(sitePort);
  u.pathname = `${DEFAULT_STATIC_SITE_PREFIX}/soft/`;
  u.search = '';
  u.hash = '';
  return u.href;
}

// 解析静态目录列表页（HTML 链接），挑选当前平台/架构匹配的最新产品包
export function pickSoftPackageFromListing(html, dirUrl, { platform = process.platform, arch = process.arch, bundledOpencode = false } = {}) {
  let base;
  try { base = new URL(String(dirUrl || '')); } catch { return null; }
  const basePath = base.pathname.endsWith('/') ? base.pathname : `${base.pathname}/`;
  const names = new Set();
  const re = /href\s*=\s*["']([^"']+)["']/gi;
  let m;
  const text = String(html || '');
  while ((m = re.exec(text))) {
    const href = m[1].trim();
    if (!href || href.startsWith('#')) continue;
    let url;
    try { url = new URL(href, base); } catch { continue; }
    if (url.origin !== base.origin) continue;
    if (!url.pathname.startsWith(basePath)) continue;
    let rest = '';
    try { rest = decodeURIComponent(url.pathname.slice(basePath.length)); } catch { continue; }
    if (!rest || rest.includes('/')) continue;
    if (!/^void-ai-.*\.zip$/i.test(rest)) continue;
    names.add(rest);
  }
  const os = platformName(platform);
  const exactRe = new RegExp(`^void-ai-${os}-${arch}-.*\\.zip$`, 'i');
  const files = [...names].filter((name) => exactRe.test(name));
  if (!files.length) return null;
  const wantBundled = !!bundledOpencode;
  const preferred = files.filter((name) => /-opencode\.zip$/i.test(name) === wantBundled);
  const pool = preferred.length ? preferred : files;
  let best = null;
  for (const fileName of pool) {
    const version = versionFromName(fileName);
    if (!version) continue;
    if (!best || compareVersion(version, best.version) > 0) {
      let url = '';
      try { url = new URL(encodeURIComponent(fileName), base).href; } catch { url = base.href + encodeURIComponent(fileName); }
      best = { version, fileName, url, dirUrl: base.href };
    }
  }
  return best;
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
  getMasterUrls = () => [],
  scanLocal = listLocalPackages,
  stateFile = '',
  dayOf = formatLocalDay,
} = {}) {
  let cache = null; // { result, expiresAt }
  let lastResult = null;

  // 加入 Server 邀请码后：扫描 Server 静态站点 /void/soft/ 目录里的升级包（多 Server 并发，避免串行超时叠加）
  async function scanServerSoft() {
    let raw = [];
    try { raw = typeof getMasterUrls === 'function' ? getMasterUrls() : getMasterUrls; } catch { raw = []; }
    const dirs = [...new Set((Array.isArray(raw) ? raw : []).map(masterSoftDirUrl).filter(Boolean))];
    const results = await Promise.all(dirs.map(async (dirUrl) => {
      let res;
      try {
        res = await fetchImpl(dirUrl, {
          signal: AbortSignal.timeout(timeoutMs),
          headers: { 'User-Agent': 'devflow' },
        });
      } catch { return null; }
      if (!res || !res.ok) return null;
      let html = '';
      try { html = typeof res.text === 'function' ? await res.text() : ''; } catch { return null; }
      return { pick: pickSoftPackageFromListing(html, dirUrl, { platform, arch, bundledOpencode }) };
    }));
    let available = false;
    let best = null;
    for (const r of results) {
      if (!r) continue;
      available = true;
      if (r.pick && (!best || compareVersion(r.pick.version, best.version) > 0)) best = r.pick;
    }
    return { dirs, available, best };
  }

  async function fetchRemote(force, t, manual = false) {
    if (!force && cache && cache.expiresAt > t) return cache.result;
    const current = norm(currentVersion);
    const day = dayOf(t);
    // 自动检查频率控制：同一端口当天已检查过则不再请求远端，直接复用当天结果（手动检查不受限）
    if (!manual && stateFile) {
      const saved = readAutoState(stateFile);
      if (saved && saved.day === day) {
        const latest = norm(saved.result.latest);
        const result = {
          ...saved.result,
          current,
          hasUpdate: !!latest && !!current && compareVersion(latest, current) > 0,
        };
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
    // 自动检查时本地目录已经检查到更新就直接采用，不再检查 Server/远端（省请求/配额）
    const skipServer = !!(local && !manual);
    let serverScan;
    let remote = null;
    if (manual) {
      // 手动检查并发请求 Server 静态目录与远端发布，避免两个 5s 超时串行叠加
      const remoteP = fetchRemote(force, t, manual);
      const [ss, rm] = await Promise.all([
        skipServer ? Promise.resolve({ dirs: [], available: false, best: null }) : scanServerSoft(),
        remoteP,
      ]);
      serverScan = ss;
      remote = rm;
    } else {
      serverScan = skipServer ? { dirs: [], available: false, best: null } : await scanServerSoft();
      const serverHas = !!(serverScan.best && compareVersion(serverScan.best.version, current) > 0);
      if (!skipServer && !serverHas) remote = await fetchRemote(force, t, manual);
    }
    const serverBest = serverScan.best && compareVersion(serverScan.best.version, current) > 0
      ? serverScan.best
      : null;
    // 三个来源（本地目录 / Server 静态 soft 目录 / 远端发布）任一有更高版本即可升级，取版本最高者；
    // 同版本时按 本地 > Server > 远端 优先。
    const candidates = [];
    if (local) candidates.push({ source: 'local', version: local.version });
    if (serverBest) candidates.push({ source: 'server', version: serverBest.version });
    if (remote && remote.ok && remote.latest) candidates.push({ source: 'remote', version: remote.latest });
    let chosen = null;
    for (const c of candidates) {
      if (!chosen || compareVersion(c.version, chosen.version) > 0) chosen = c;
    }
    let result;
    if (chosen && chosen.source === 'local') {
      result = {
        ...(remote || {}),
        ok: true,
        current,
        latest: local.version,
        hasUpdate: true,
        source: 'local',
        sourceUrl: dir,
        localZipPath: local.path,
        assetName: local.fileName,
        assetUrl: local.path,
        downloadUrl: pageUrl,
        url: pageUrl,
        checkedAt: t,
      };
      delete result.error;
      delete result.stale;
    } else if (chosen && chosen.source === 'server') {
      result = {
        ...(remote || {}),
        ok: true,
        current,
        latest: serverBest.version,
        hasUpdate: true,
        source: 'server',
        sourceUrl: serverBest.dirUrl,
        assetName: serverBest.fileName,
        assetUrl: serverBest.url,
        downloadUrl: serverBest.url,
        url: pageUrl,
        checkedAt: t,
      };
      delete result.error;
      delete result.stale;
      delete result.localZipPath;
    } else if (chosen && chosen.source === 'remote') {
      result = { ...remote, source: 'remote', sourceUrl: remote.assetUrl || '' };
    } else if (remote && remote.ok && !remote.error) {
      result = { ...remote, source: remote.source || 'remote' };
    } else if (localAvailable || serverScan.available) {
      // 远端接口不可用（如 http-403）但本地目录/Server 静态目录可用：视为检测成功，不报失败
      const useLocal = localAvailable;
      result = {
        ok: true, current, latest: current, hasUpdate: false, url: pageUrl, downloadUrl: pageUrl,
        assetName: '', assetUrl: '',
        source: useLocal ? 'local' : 'server',
        sourceUrl: useLocal ? dir : (serverScan.dirs[0] || ''),
        checkedAt: t,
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
