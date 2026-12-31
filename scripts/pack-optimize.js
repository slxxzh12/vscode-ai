// 精简绿色包体积：去掉构建期预压缩副本与 node-pty 中运行时不需要的文件
// （PDB 调试符号、非当前平台/架构的预编译、third_party/build/src/deps 等源码与构建产物）。
// 用法：在打包脚本组装产物后、压缩前调用 prunePortable(APP)。
"use strict";

const fs = require("fs");
const path = require("path");

function sleepSync(ms) {
  Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms);
}

function rmWithRetry(target, attempts = 15) {
  for (let i = 1; i <= attempts; i += 1) {
    try {
      fs.rmSync(target, { recursive: true, force: true });
      return;
    } catch (e) {
      if (i === attempts || (e.code !== "EPERM" && e.code !== "EBUSY" && e.code !== "ENOTEMPTY")) throw e;
      sleepSync(400 * i);
    }
  }
}

function measure(target) {
  let files = 0;
  let bytes = 0;
  const stack = [target];
  while (stack.length) {
    const p = stack.pop();
    let st;
    try { st = fs.lstatSync(p); } catch { continue; }
    if (st.isSymbolicLink()) continue;
    if (st.isDirectory()) {
      for (const e of fs.readdirSync(p, { withFileTypes: true })) stack.push(path.join(p, e.name));
    } else if (st.isFile()) {
      files += 1;
      bytes += st.size;
    }
  }
  return { files, bytes };
}

function pruneWebPrecompressed(appDir) {
  const root = path.join(appDir, "web", "dist");
  const summary = { files: 0, bytes: 0 };
  if (!fs.existsSync(root)) return summary;
  (function walk(dir) {
    for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
      const full = path.join(dir, entry.name);
      if (entry.isDirectory()) { walk(full); continue; }
      if (!entry.isFile()) continue;
      if (!/\.(?:br|gz)$/i.test(entry.name)) continue;
      const size = fs.statSync(full).size;
      rmWithRetry(full);
      summary.files += 1;
      summary.bytes += size;
    }
  })(root);
  return summary;
}

function pruneNodePty(appDir, { platform = process.platform, arch = process.arch } = {}) {
  const root = path.join(appDir, "node_modules", "node-pty");
  const summary = { files: 0, bytes: 0 };
  if (!fs.existsSync(root)) return summary;
  const prebuild = "prebuilds/" + platform + "-" + arch;
  const keepDir = (rel) =>
    rel === "lib" ||
    rel.startsWith("lib/") ||
    rel === "prebuilds" ||
    rel === prebuild ||
    rel.startsWith(prebuild + "/");
  const keepFile = (rel) => {
    if (rel === "package.json") return true;
    if (rel.startsWith("lib/")) return !/\.test\.js$/i.test(rel) && !/\.map$/i.test(rel);
    if (rel.startsWith(prebuild + "/")) return !/\.(?:pdb|map|lib|exp)$/i.test(rel);
    return false;
  };
  (function walk(dir, relBase) {
    for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
      const full = path.join(dir, entry.name);
      const rel = relBase ? relBase + "/" + entry.name : entry.name;
      if (entry.isDirectory()) {
        if (!keepDir(rel)) {
          const m = measure(full);
          rmWithRetry(full);
          summary.files += m.files;
          summary.bytes += m.bytes;
        } else {
          walk(full, rel);
        }
        continue;
      }
      if (entry.isFile() && !keepFile(rel)) {
        const size = fs.statSync(full).size;
        rmWithRetry(full);
        summary.files += 1;
        summary.bytes += size;
      }
    }
  })(root, "");
  return summary;
}

function prunePortable(appDir, opts = {}) {
  const { logger = console } = opts;
  const web = pruneWebPrecompressed(appDir);
  const pty = pruneNodePty(appDir, opts);
  const summary = {
    files: web.files + pty.files,
    bytes: web.bytes + pty.bytes,
    web,
    nodePty: pty,
  };
  if (logger && typeof logger.log === "function") {
    logger.log(
      "[pack-prune] removed " +
        summary.files +
        " files (" +
        (summary.bytes / 1024 / 1024).toFixed(2) +
        " MB): web precompressed " +
        (web.bytes / 1024 / 1024).toFixed(2) +
        " MB, node-pty " +
        (pty.bytes / 1024 / 1024).toFixed(2) +
        " MB",
    );
  }
  return summary;
}

module.exports = { prunePortable, pruneWebPrecompressed, pruneNodePty };
