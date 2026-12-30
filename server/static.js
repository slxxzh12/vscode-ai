import fs from 'node:fs';
import path from 'node:path';
import zlib from 'node:zlib';

const MIME = {
  '.html': 'text/html; charset=utf-8', '.js': 'application/javascript', '.mjs': 'application/javascript',
  '.css': 'text/css', '.json': 'application/json', '.svg': 'image/svg+xml',
  '.png': 'image/png', '.ico': 'image/x-icon', '.woff2': 'font/woff2', '.ttf': 'font/ttf',
  '.txt': 'text/plain; charset=utf-8', '.xml': 'application/xml; charset=utf-8',
  '.map': 'application/json',
};

// 只对这些文本类资源做压缩（图片/字体本身已压缩，再压没意义还费 CPU）
const COMPRESSIBLE = new Set(['.html', '.js', '.mjs', '.css', '.json', '.svg', '.txt', '.xml', '.map']);
const BR_OPTS = { params: { [zlib.constants.BROTLI_PARAM_QUALITY]: 5 } };
const GZIP_OPTS = { level: 6 };
const COMPRESS_CACHE = new Map();
const COMPRESS_CACHE_MAX = 64;

function pickEncoding(req) {
  const ae = String(req.headers['accept-encoding'] || '').toLowerCase();
  if (!ae) return '';
  if (/\bbr\b/.test(ae) || /\*/.test(ae)) return 'br';
  if (/\bgzip\b/.test(ae)) return 'gzip';
  return '';
}

// 优先用构建期生成的 .br/.gz 预压缩文件；没有时按需压缩并缓存在内存里（每进程只压一次）
function compressedBody(file, ext, enc, st) {
  const key = `${file}|${st.size}|${st.mtimeMs}|${enc}`;
  const hit = COMPRESS_CACHE.get(key);
  if (hit) return hit;
  const sibling = `${file}.${enc === 'br' ? 'br' : 'gz'}`;
  let buf = null;
  try {
    const sst = fs.statSync(sibling);
    if (sst.isFile() && sst.mtimeMs >= st.mtimeMs) buf = fs.readFileSync(sibling);
  } catch { /* no precompressed sibling */ }
  if (!buf) {
    const raw = fs.readFileSync(file);
    buf = enc === 'br' ? zlib.brotliCompressSync(raw, BR_OPTS) : zlib.gzipSync(raw, GZIP_OPTS);
  }
  if (COMPRESS_CACHE.size >= COMPRESS_CACHE_MAX) COMPRESS_CACHE.clear();
  COMPRESS_CACHE.set(key, buf);
  return buf;
}

function cacheControlFor(rel) {
  if (rel.startsWith('assets/') || rel.startsWith('assets\\')) return 'public, max-age=31536000, immutable';
  if (/\.html?$/i.test(rel)) return 'no-cache';
  return 'public, max-age=3600';
}

export function createStaticServer(rootDir) {
  return (req, res, next) => {
    if (req.method !== 'GET' && req.method !== 'HEAD') return next();
    const url = new URL(req.url, 'http://localhost');
    let file = path.normalize(path.join(rootDir, decodeURIComponent(url.pathname)));
    if (!file.startsWith(rootDir)) { res.writeHead(403); res.end(); return; }
    if (fs.existsSync(file) && fs.statSync(file).isDirectory()) file = path.join(file, 'index.html');
    if (!fs.existsSync(file)) {
      const ext = path.extname(file);
      if (ext !== '') return next();                // 缺失资源 → 404，不回退 SPA
      file = path.join(rootDir, 'index.html');       // 无扩展名路由 → SPA fallback
    }
    if (!fs.existsSync(file)) return next();
    let st;
    try { st = fs.statSync(file); } catch { return next(); }
    if (!st.isFile()) return next();
    const ext = path.extname(file).toLowerCase();
    const rel = path.relative(rootDir, file).replace(/\\/g, '/');
    const enc = COMPRESSIBLE.has(ext) ? pickEncoding(req) : '';
    const headers = {
      'Content-Type': MIME[ext] || 'application/octet-stream',
      'Cache-Control': cacheControlFor(rel),
    };
    if (COMPRESSIBLE.has(ext)) headers.Vary = 'Accept-Encoding';
    const etag = `W/"${st.size.toString(16)}-${Math.floor(st.mtimeMs).toString(16)}-${enc || 'id'}"`;
    headers.ETag = etag;
    if (req.headers['if-none-match'] === etag) {
      res.writeHead(304, headers);
      res.end();
      return;
    }
    let body = null;
    if (enc) {
      body = compressedBody(file, ext, enc, st);
      headers['Content-Encoding'] = enc;
      headers['Content-Length'] = body.length;
    } else {
      headers['Content-Length'] = st.size;
    }
    res.writeHead(200, headers);
    if (req.method === 'HEAD') { res.end(); return; }
    if (body) res.end(body);
    else fs.createReadStream(file).pipe(res);
  };
}
