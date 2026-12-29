// 界面「立即升级」：先把新版本 zip 下载到系统临时目录，下载完成后再拷贝到当前版本所在父目录，
// 解压成同级新版本目录，然后交给启动助手等待本进程退出后拉起新版本（旧版本退出后新版本重新打开）。
import fs from 'node:fs';
import fsp from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { Readable, Transform } from 'node:stream';
import { pipeline } from 'node:stream/promises';
import yauzl from 'yauzl';
import { compareVersion } from './upgrade.js';
import { t } from './i18n.js';

function makeError(code, message) {
  return Object.assign(new Error(message || code), { code });
}

export function safeEntryPath(name) {
  const s = String(name || '');
  if (!s) return null;
  if (s.includes('\\')) return null;
  if (s.startsWith('/')) return null;
  if (/^[A-Za-z]:/.test(s)) return null;
  const isDir = s.endsWith('/');
  const raw = s.replace(/\/+$/, '');
  if (!raw) return null;
  const parts = raw.split('/');
  for (const p of parts) {
    if (!p || p === '.' || p === '..') return null;
    if (p.includes(':')) return null;
  }
  return { rel: parts.join(path.sep), isDir };
}

export function safeZipFileName(name, version = '') {
  let base = '';
  try { base = path.basename(String(name || '').replace(/\\/g, '/')); } catch { base = ''; }
  base = base.replace(/[^A-Za-z0-9._-]+/g, '_').replace(/^\.+/, '');
  if (!base || !/[A-Za-z0-9]/.test(base)) {
    const v = String(version || 'latest').replace(/[^A-Za-z0-9._-]+/g, '_');
    base = 'void-ai-upgrade-' + v;
  }
  if (!/\.zip$/i.test(base)) base += '.zip';
  return base;
}

export function extractZipToDir(zipPath, destDir, { onEntry = null } = {}) {
  const base = path.resolve(destDir);
  return new Promise((resolve, reject) => {
    let settled = false;
    const fail = (err) => {
      if (settled) return;
      settled = true;
      reject(err);
    };
    yauzl.open(zipPath, { lazyEntries: true }, (openErr, zip) => {
      if (openErr) return fail(openErr);
      const handleEntry = async (entry) => {
        const parsed = safeEntryPath(entry.fileName);
        if (!parsed) throw makeError('unsafe-zip', 'unsafe zip entry: ' + entry.fileName);
        const out = path.resolve(base, parsed.rel);
        if (out !== base && !out.startsWith(base + path.sep)) {
          throw makeError('unsafe-zip', 'zip entry escapes destination: ' + entry.fileName);
        }
        if (parsed.isDir) {
          await fsp.mkdir(out, { recursive: true });
          return;
        }
        await fsp.mkdir(path.dirname(out), { recursive: true });
        await new Promise((res, rej) => {
          zip.openReadStream(entry, (err, stream) => {
            if (err) return rej(err);
            pipeline(stream, fs.createWriteStream(out)).then(res, rej);
          });
        });
        if (typeof onEntry === 'function') onEntry(entry);
      };
      zip.on('error', fail);
      zip.on('end', () => {
        if (settled) return;
        settled = true;
        resolve();
      });
      zip.on('entry', (entry) => {
        handleEntry(entry)
          .then(() => { if (!settled) zip.readEntry(); })
          .catch((err) => {
            try { zip.close(); } catch { /* ignore */ }
            fail(err);
          });
      });
      zip.readEntry();
    });
  });
}

export function readVersionFile(dir) {
  try { return fs.readFileSync(path.join(dir, 'version.txt'), 'utf8').trim(); } catch { return ''; }
}

export function isPackagedApp(appDir, { platform = process.platform, exists = fs.existsSync } = {}) {
  const launcher = platform === 'win32' ? 'start.bat' : 'start.command';
  return exists(path.join(appDir, launcher));
}

function samePath(a, b) {
  const x = path.resolve(String(a || ''));
  const y = path.resolve(String(b || ''));
  return process.platform === 'win32' ? x.toLowerCase() === y.toLowerCase() : x === y;
}

async function removeDirWithRetry(dir) {
  for (let i = 1; i <= 8; i++) {
    try {
      await fsp.rm(dir, { recursive: true, force: true });
      return;
    } catch (e) {
      if (i === 8 || !['EPERM', 'EBUSY', 'ENOTEMPTY'].includes(e.code)) throw e;
      await new Promise((r) => setTimeout(r, 250 * i));
    }
  }
}

export async function finalizeExtracted({ tempDir, parentDir, zipName = '', currentAppDir = '' }) {
  const entries = (await fsp.readdir(tempDir, { withFileTypes: true }))
    .filter((e) => e.name !== '__MACOSX');
  let sourceDir;
  let targetDir;
  if (entries.length === 1 && entries[0].isDirectory()) {
    sourceDir = path.join(tempDir, entries[0].name);
    targetDir = path.join(parentDir, entries[0].name);
  } else {
    const base = String(zipName || '').replace(/\.zip$/i, '') || 'upgrade';
    sourceDir = tempDir;
    targetDir = path.join(parentDir, base);
  }
  if (samePath(targetDir, currentAppDir)) {
    throw makeError('same-target', 'upgrade target is the running app directory');
  }
  if (!samePath(path.dirname(path.resolve(targetDir)), parentDir)) {
    throw makeError('bad-target', 'upgrade target is outside the software directory');
  }
  if (fs.existsSync(targetDir)) await removeDirWithRetry(targetDir);
  await fsp.rename(sourceDir, targetDir);
  return targetDir;
}

function fileNameFromUrl(url) {
  try {
    const u = new URL(String(url || ''));
    return decodeURIComponent(u.pathname.split('/').filter(Boolean).pop() || '');
  } catch {
    return '';
  }
}

const errMsg = (e) => String((e && e.message) || e || 'unknown error');

export function createSelfUpgrader({
  appDir,
  version = '',
  getPort = () => 22222,
  check = async () => ({ ok: false, hasUpdate: false }),
  env = process.env,
  platform = process.platform,
  fetchFn = fetch,
  launchNext = null,
  logger = console,
  translate = (key, params) => t(key, params),
  exists = fs.existsSync,
  now = Date.now,
  tmpDir = os.tmpdir(),
} = {}) {
  let state = {
    state: 'idle',
    version: '',
    downloaded: 0,
    total: 0,
    error: '',
    code: '',
    zipPath: '',
    targetDir: '',
    startedAt: 0,
    finishedAt: 0,
  };
  let task = null;

  function guard() {
    if (env && env.DEVFLOW_PORT != null && String(env.DEVFLOW_PORT).trim() !== '') {
      return { ok: false, code: 'env-port-pinned', message: translate('upgrade.err_env_pinned') };
    }
    if (!isPackagedApp(appDir, { platform, exists })) {
      return { ok: false, code: 'not-packaged', message: translate('upgrade.err_not_packaged') };
    }
    return { ok: true };
  }

  function status() {
    const g = guard();
    const percent = state.total
      ? Math.min(100, Math.round((state.downloaded / state.total) * 100))
      : (state.state === 'extracting' || state.state === 'restarting' ? 100 : 0);
    return { ...state, percent, supported: g.ok, reason: g.code || '', message: g.message || '' };
  }

  async function run(info, assetUrl, { local = false } = {}) {
    const parentDir = path.dirname(path.resolve(appDir));
    let tempDir = '';
    let tempZip = '';
    let tempCopy = '';
    let createdTargetDir = '';
    try {
      await fsp.mkdir(parentDir, { recursive: true });
      await fsp.mkdir(tmpDir, { recursive: true });
      const assetName = String(info.assetName || fileNameFromUrl(assetUrl) || '');
      const zipName = safeZipFileName(assetName, info.latest || version);
      let zipPath = '';
      if (local) {
        zipPath = path.resolve(assetUrl);
        let st = null;
        try { st = await fsp.stat(zipPath); } catch { st = null; }
        if (!st || !st.isFile()) throw makeError('no-asset', translate('upgrade.err_no_asset'));
        state = { ...state, zipPath, total: st.size, downloaded: st.size, state: 'extracting' };
      } else {
        zipPath = path.join(parentDir, zipName);
        tempZip = path.join(tmpDir, `.void-upgrade-${process.pid}-${now()}-${zipName}.download`);
        await fsp.rm(tempZip, { force: true }).catch(() => {});
        const res = await fetchFn(assetUrl, {
          redirect: 'follow',
          headers: { 'User-Agent': 'devflow' },
        });
        if (!res || !res.ok || !res.body) {
          throw makeError('download-failed', translate('upgrade.err_download', { msg: 'HTTP ' + (res?.status || 0) }));
        }
        const total = Number(res.headers?.get?.('content-length')) || 0;
        state = { ...state, state: 'downloading', total, downloaded: 0 };
        const counter = new Transform({
          transform(chunk, _enc, cb) {
            state = { ...state, downloaded: state.downloaded + chunk.length };
            cb(null, chunk);
          },
        });
        await pipeline(Readable.fromWeb(res.body), counter, fs.createWriteStream(tempZip));
        // 下载完成后从系统临时目录拷贝到软件父目录（跨盘不能用 rename，拷贝后再清理临时文件）
        tempCopy = zipPath + '.copying';
        await fsp.rm(tempCopy, { force: true }).catch(() => {});
        await fsp.copyFile(tempZip, tempCopy);
        await fsp.rm(zipPath, { force: true }).catch(() => {});
        await fsp.rename(tempCopy, zipPath);
        tempCopy = '';
        await fsp.rm(tempZip, { force: true }).catch(() => {});
        tempZip = '';
        state = { ...state, zipPath, downloaded: total || state.downloaded, state: 'extracting' };
      }

      tempDir = path.join(parentDir, `.void-upgrade-${process.pid}-${now()}`);
      await fsp.rm(tempDir, { recursive: true, force: true }).catch(() => {});
      await fsp.mkdir(tempDir, { recursive: true });
      await extractZipToDir(zipPath, tempDir);
      const targetDir = await finalizeExtracted({ tempDir, parentDir, zipName, currentAppDir: appDir });
      createdTargetDir = targetDir;
      if (tempDir) { await fsp.rm(tempDir, { recursive: true, force: true }).catch(() => {}); tempDir = ''; }
      if (platform !== 'win32') {
        const arch = process.arch;
        const execs = [
          'runtime/node',
          'start.command',
          'script/launch.sh',
          `node_modules/node-pty/prebuilds/darwin-${arch}/spawn-helper`,
          `node_modules/@esbuild/darwin-${arch}/bin/esbuild`,
        ];
        for (const rel of execs) {
          await fsp.chmod(path.join(targetDir, rel), 0o755).catch(() => {});
        }
      }

      const pkgVer = readVersionFile(targetDir);
      const latest = String(info.latest || '').trim();
      if (!pkgVer) throw makeError('invalid-package', translate('upgrade.err_invalid_package'));
      if (version && compareVersion(pkgVer, version) <= 0) {
        throw makeError('invalid-package', translate('upgrade.err_invalid_package'));
      }
      if (latest && compareVersion(pkgVer, latest) < 0) {
        throw makeError('invalid-package', translate('upgrade.err_invalid_package'));
      }

      const port = Number(getPort());
      if (Number.isInteger(port) && port > 0 && port <= 65535) {
        await fsp.mkdir(path.join(targetDir, 'data'), { recursive: true });
        await fsp.writeFile(path.join(targetDir, 'data', 'port.txt'), String(port), 'utf8');
      }

      state = { ...state, state: 'restarting', targetDir, finishedAt: now() };
      if (typeof launchNext === 'function') await launchNext({ targetDir, zipPath, version: pkgVer, port });
      return status();
    } catch (e) {
      const code = (e && e.code) || 'upgrade-failed';
      const message = errMsg(e);
      if (createdTargetDir) await fsp.rm(createdTargetDir, { recursive: true, force: true }).catch(() => {});
      if (tempZip) { await fsp.rm(tempZip, { force: true }).catch(() => {}); tempZip = ''; }
      if (tempCopy) { await fsp.rm(tempCopy, { force: true }).catch(() => {}); tempCopy = ''; }
      if (tempDir) { await fsp.rm(tempDir, { recursive: true, force: true }).catch(() => {}); tempDir = ''; }
      state = { ...state, state: 'error', code, error: message, finishedAt: now() };
      logger?.warn?.('self upgrade failed: ' + message);
      throw e;
    } finally {
      if (tempZip) await fsp.rm(tempZip, { force: true }).catch(() => {});
      if (tempCopy) await fsp.rm(tempCopy, { force: true }).catch(() => {});
      if (tempDir) await fsp.rm(tempDir, { recursive: true, force: true }).catch(() => {});
    }
  }

  async function start() {
    if (task) return status();
    const g = guard();
    if (!g.ok) throw makeError(g.code, g.message);
    let info;
    try {
      info = await check();
    } catch (e) {
      throw makeError('check-failed', translate('upgrade.err_check', { msg: errMsg(e) }));
    }
    if (!info || !info.hasUpdate) {
      throw makeError('no-update', translate('upgrade.err_no_update'));
    }
    const localZip = String(info.localZipPath || '').trim();
    const remoteUrl = String(info.assetUrl || '').trim();
    const useLocal = info.source === 'local' || (!!localZip && !/^https?:\/\//i.test(localZip));
    let assetUrl = remoteUrl;
    if (useLocal) {
      const zipPath = path.resolve(localZip || '');
      let st = null;
      try { st = fs.statSync(zipPath); } catch { st = null; }
      if (!localZip || !path.isAbsolute(localZip) || !st || !st.isFile()) {
        throw makeError('no-asset', translate('upgrade.err_no_asset'));
      }
      assetUrl = zipPath;
    } else if (!assetUrl || !/^https?:\/\//i.test(assetUrl)) {
      throw makeError('no-asset', translate('upgrade.err_no_asset'));
    }
    state = {
      state: useLocal ? 'extracting' : 'downloading',
      version: String(info.latest || ''),
      downloaded: 0,
      total: 0,
      error: '',
      code: '',
      zipPath: '',
      targetDir: '',
      startedAt: now(),
      finishedAt: 0,
    };
    task = run(info, assetUrl, { local: useLocal }).catch(() => { /* 错误已记录在 status */ }).finally(() => { task = null; });
    return status();
  }

  return { start, status, guard };
}
