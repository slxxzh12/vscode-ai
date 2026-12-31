import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import yauzl from 'yauzl';
import { dataHome } from './data-home.js';

// 升级检测目录配置：所有端口共享同一份（<数据目录>/upgrade.json），默认当前用户下载目录。
export function upgradeConfigFile(root = dataHome()) {
  return path.join(root, 'upgrade.json');
}

const norm = (v) => String(v == null ? '' : v).trim();

// 默认升级检测目录：当前用户下载目录（%userProfile%\Downloads）
export function defaultUpgradeDir() {
  return path.join(os.homedir(), 'Downloads');
}

export function normalizeUpgradeDir(dir) {
  let s = norm(dir);
  if (s.length >= 2 && ((s.startsWith('"') && s.endsWith('"')) || (s.startsWith("'") && s.endsWith("'")))) {
    s = s.slice(1, -1).trim();
  }
  return s;
}

export function readUpgradeConfig(file) {
  try {
    const data = JSON.parse(fs.readFileSync(file, 'utf8'));
    if (!data || data.dir === undefined || data.dir === null) return { dir: defaultUpgradeDir() };
    return { dir: normalizeUpgradeDir(data.dir) };
  } catch {
    return { dir: defaultUpgradeDir() };
  }
}

export function writeUpgradeConfig(file, patch = {}) {
  const next = { dir: normalizeUpgradeDir(patch && patch.dir) };
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, JSON.stringify(next, null, 2), 'utf8');
  return next;
}

// 校验目录（留空合法 = 关闭本地目录检测）
export function checkLocalDir(dir, { exists = fs.existsSync, statSync = fs.statSync } = {}) {
  const s = normalizeUpgradeDir(dir);
  if (!s) return { ok: true, dir: '' };
  if (!path.isAbsolute(s)) return { ok: false, dir: s, error: 'invalid-dir' };
  if (!exists(s)) return { ok: false, dir: s, error: 'invalid-dir' };
  try {
    if (!statSync(s).isDirectory()) return { ok: false, dir: s, error: 'invalid-dir' };
  } catch {
    return { ok: false, dir: s, error: 'invalid-dir' };
  }
  return { ok: true, dir: s };
}

function platformName(platform) {
  if (platform === 'win32') return 'windows';
  if (platform === 'darwin') return 'macos';
  return String(platform || '').toLowerCase();
}

export function versionFromName(name) {
  const m = /-v?(\d{8}(?:_\d{6})?|\d{14})(?:-opencode)?\.zip$/i.exec(String(name || ''));
  return m ? 'v' + m[1] : '';
}

// 读取升级 zip 内 version.txt 的版本号（支持根目录或单层目录包裹）；
// 返回 null 表示压缩包无法读取/损坏，'' 表示是合法 zip 但缺少 version.txt。
export function readZipVersion(zipPath) {
  return new Promise((resolve) => {
    let settled = false;
    const finish = (v) => {
      if (settled) return;
      settled = true;
      resolve(v === null ? null : norm(v));
    };
    try {
      yauzl.open(zipPath, { lazyEntries: true, autoClose: true }, (openErr, zip) => {
        if (openErr || !zip) return finish(null);
        const close = () => { try { zip.close(); } catch { /* ignore */ } };
        zip.on('error', () => { close(); finish(null); });
        zip.on('end', () => finish(''));
        zip.on('entry', (entry) => {
          const name = String(entry.fileName || '');
          if (!/^(?:[^/]+\/)?version\.txt$/i.test(name)) {
            zip.readEntry();
            return;
          }
          const chunks = [];
          let size = 0;
          zip.openReadStream(entry, (err, stream) => {
            if (err || !stream) { close(); finish(null); return; }
            stream.on('data', (c) => {
              if (size < 4096) {
                chunks.push(c);
                size += c.length;
              }
            });
            stream.on('error', () => { close(); finish(null); });
            stream.on('end', () => {
              close();
              finish(Buffer.concat(chunks).toString('utf8').split(/\r?\n/)[0]);
            });
          });
        });
        zip.readEntry();
      });
    } catch {
      finish(null);
    }
  });
}

// 扫描目录顶层的升级 zip，返回当前平台/架构匹配的候选包列表（含 zip 内版本号）
export async function listLocalPackages(dir, {
  platform = process.platform,
  arch = process.arch,
  bundledOpencode = false,
  readVersion = readZipVersion,
  fsImpl = fs,
} = {}) {
  const root = normalizeUpgradeDir(dir);
  if (!root) return [];
  let entries;
  try {
    if (!fsImpl.statSync(root).isDirectory()) return [];
    entries = fsImpl.readdirSync(root, { withFileTypes: true });
  } catch {
    return [];
  }
  const os = platformName(platform);
  const exactRe = new RegExp(`^void-ai-${os}-${arch}-.*\\.zip$`, 'i');
  const files = entries
    .filter((e) => e && (e.isFile ? e.isFile() : true))
    .map((e) => String(e.name || ''))
    .filter((name) => exactRe.test(name));
  if (!files.length) return [];
  const wantBundled = !!bundledOpencode;
  const preferred = files.filter((name) => /-opencode\.zip$/i.test(name) === wantBundled);
  const pool = preferred.length ? preferred : files;
  const out = [];
  for (const name of pool) {
    const full = path.join(root, name);
    let version = '';
    let bad = false;
    try {
      const r = await readVersion(full);
      if (r === null) bad = true;
      else version = norm(r);
    } catch {
      bad = true;
    }
    if (bad) continue;
    if (!version) version = versionFromName(name);
    if (!version) continue;
    out.push({ version, fileName: name, path: full });
  }
  return out;
}
