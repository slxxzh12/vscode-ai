// remove-source-maps.js — 递归删除打包产物中以 .map 结尾的 SourceMap 文件
//
// 用法：
//   node scripts/remove-source-maps.js <dir>
//
// 说明：
//   * 打包脚本（build.js / build-opencode.js / build-mac.js）在产物组装完成、
//     压缩之前调用 removeSourceMaps(APP)，避免把 SourceMap 交付给最终用户。
//   * 大小写不敏感（.map / .MAP）；只删除普通文件，符号链接不跟随、不删除。
//   * 删除幂等：目录不存在或无匹配文件时返回 { files: 0, bytes: 0 }。
//   * Windows 杀软/资源管理器会短暂锁住文件，删除失败会退避重试；重试后仍失败则抛错，
//     使打包失败，避免静默残留。

"use strict";

const fs = require("fs");
const path = require("path");

function sleepSync(ms) {
  Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms);
}

// 删除单个文件；对 EPERM/EBUSY 退避重试，重试仍失败抛错。
function rmFileWithRetry(file, attempts = 15) {
  for (let i = 1; i <= attempts; i += 1) {
    try {
      fs.rmSync(file);
      return;
    } catch (e) {
      if (i === attempts || (e.code !== "EPERM" && e.code !== "EBUSY")) throw e;
      sleepSync(400 * i);
    }
  }
}

function removeSourceMaps(root, { logger = console } = {}) {
  const summary = { files: 0, bytes: 0 };
  if (!root || !fs.existsSync(root)) return summary;
  const stat = fs.statSync(root);
  if (!stat.isDirectory()) return summary;

  let removed = 0;
  let freed = 0;

  (function walk(dir) {
    let entries;
    try {
      entries = fs.readdirSync(dir, { withFileTypes: true });
    } catch (e) {
      if (e.code === "ENOENT") return;
      throw e;
    }
    for (const entry of entries) {
      const full = path.join(dir, entry.name);
      // 符号链接不跟随、不删除
      if (entry.isSymbolicLink()) continue;
      if (entry.isDirectory()) {
        walk(full);
        continue;
      }
      if (!entry.isFile()) continue;
      if (!/\.map$/i.test(entry.name)) continue;
      let size = 0;
      try {
        size = fs.statSync(full).size;
      } catch (e) {
        if (e.code === "ENOENT") continue;
        throw e;
      }
      rmFileWithRetry(full);
      removed += 1;
      freed += size;
      if (logger && typeof logger.log === "function") {
        logger.log("[prune-map] removed " + full);
      }
    }
  })(root);

  summary.files = removed;
  summary.bytes = freed;
  if (logger && typeof logger.log === "function") {
    logger.log(
      "[prune-map] removed " + removed + " files (" + (freed / 1024 / 1024).toFixed(2) + " MB)",
    );
  }
  return summary;
}

if (require.main === module) {
  const dir = process.argv[2];
  if (!dir) {
    console.error("usage: node scripts/remove-source-maps.js <dir>");
    process.exit(1);
  }
  const target = path.resolve(dir);
  if (!fs.existsSync(target)) {
    console.error("[prune-map] directory not found: " + target);
    process.exit(1);
  }
  try {
    removeSourceMaps(target);
  } catch (e) {
    console.error(e && e.message ? e.message : e);
    process.exit(1);
  }
}

module.exports = { removeSourceMaps };
