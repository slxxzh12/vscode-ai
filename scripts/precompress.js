// 预压缩静态产物（.br/.gz），让 server/static.js 直接发预压缩文件，省掉首次请求的压缩耗时。
// 用法：node scripts/precompress.js [distDir=web/dist]
"use strict";

const fs = require("fs");
const path = require("path");
const zlib = require("zlib");

const ROOT = path.resolve(__dirname, "..");
const target = process.argv[2] ? path.resolve(process.argv[2]) : path.join(ROOT, "web", "dist");
const COMPRESSIBLE = new Set([".html", ".js", ".mjs", ".css", ".json", ".svg", ".txt", ".xml", ".map"]);

function walk(dir, out = []) {
  for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
    const p = path.join(dir, e.name);
    if (e.isDirectory()) walk(p, out);
    else if (COMPRESSIBLE.has(path.extname(e.name).toLowerCase())) out.push(p);
  }
  return out;
}

if (!fs.existsSync(target)) {
  console.log("[precompress] skip: " + target + " not found");
  process.exit(0);
}

const files = walk(target);
let rawBytes = 0;
let brBytes = 0;
let gzBytes = 0;
for (const file of files) {
  const buf = fs.readFileSync(file);
  const gz = file + ".gz";
  const br = file + ".br";
  // 若已有且比源文件新则跳过
  const st = fs.statSync(file);
  let needGz = true;
  let needBr = true;
  try { needGz = fs.statSync(gz).mtimeMs < st.mtimeMs; } catch { needGz = true; }
  try { needBr = fs.statSync(br).mtimeMs < st.mtimeMs; } catch { needBr = true; }
  rawBytes += buf.length;
  if (needGz) {
    const out = zlib.gzipSync(buf, { level: 9 });
    fs.writeFileSync(gz, out);
    gzBytes += out.length;
  } else gzBytes += fs.statSync(gz).size;
  if (needBr) {
    const out = zlib.brotliCompressSync(buf, { params: { [zlib.constants.BROTLI_PARAM_QUALITY]: 9 } });
    fs.writeFileSync(br, out);
    brBytes += out.length;
  } else brBytes += fs.statSync(br).size;
}
console.log(
  `[precompress] ${files.length} files, raw ${Math.round(rawBytes / 1024)}KB -> gzip ${Math.round(gzBytes / 1024)}KB / br ${Math.round(brBytes / 1024)}KB`,
);
