// build-all.js — 一键打包全部平台/变体（「要打就几个版本一起打」）
//
// 用法：
//   node scripts/build-all.js              # 出全套（含 zip）
//   node scripts/build-all.js --no-zip     # 只出目录不压缩
//   node scripts/build-all.js --force-web  # 强制重跑 build:web
//
// 说明：
//   * 默认先检查 web/dist 是否最新；已最新则跳过 build:web，避免与外部预构建重复。
//     过期或产物缺失时才跑 build:web（会先跑 build:mdv，再打包前端）。
//   * Windows：先组装标准包（build.js --no-zip），随即后台压缩标准包，同时组装
//     内置 opencode 包（build-opencode.js --base --no-zip）；opencode 组装完再压缩。
//     两个 zip 并行执行，缩短打包时间。
//   * macOS：build-mac.js 内部按 arm64 / x64 两个子进程并行出包。
//   * 缺 soft/opencode-windows-x64.zip 时跳过 opencode 变体并告警，不整体失败。

"use strict";

const fs = require("fs");
const path = require("path");
const { spawn, spawnSync } = require("child_process");
const { isWebBuildFresh } = require("./web-build-fresh");
const { startTimer } = require("./build-timer");

const timer = startTimer();
console.log("[build-all] start time: " + timer.startText);
const ROOT = path.resolve(__dirname, "..");
const noZip = process.argv.includes("--no-zip");
const forceWeb = process.argv.includes("--force-web");
const zipFlag = noZip ? ["--no-zip"] : [];
const SOFT_ZIP = path.join(ROOT, "soft", "opencode-windows-x64.zip");
const ZIP_LEVEL = ["Fastest", "Optimal", "NoCompression"].includes(
  String(process.env.DEVFLOW_ZIP_LEVEL || ""),
)
  ? String(process.env.DEVFLOW_ZIP_LEVEL)
  : "Fastest";
// 一次 build-all 内所有变体共用同一个版本号（精确到秒），避免 opencode/标准包版本不一致。
const { todayVersion } = require(path.join(ROOT, "shared", "version.cjs"));
const VERSION = String(process.env.DEVFLOW_VERSION || "").trim() || todayVersion();
process.env.DEVFLOW_VERSION = VERSION;

function run(label, cmd, args) {
  console.log("");
  console.log("[build-all] === " + label + " ===");
  const r = spawnSync(cmd, args, { stdio: "inherit" });
  if (r.status !== 0) {
    console.error("[build-all] FAILED: " + label);
    process.exit(r.status || 1);
  }
}

function runNode(label, script, extra = []) {
  run(label, process.execPath, [path.join(ROOT, "scripts", script), ...extra]);
}

function zipTarget(label, dir) {
  const zipPath = dir + ".zip";
  console.log("");
  console.log("[build-all] === zip " + label + " (" + ZIP_LEVEL + ") ===");
  return new Promise((resolve) => {
    const child = spawn(
      process.execPath,
      [path.join(ROOT, "scripts", "zip-dir.js"), dir, zipPath, ZIP_LEVEL],
      { stdio: "inherit" },
    );
    child.on("error", (e) => {
      console.error("[build-all] zip spawn failed: " + (e && e.message ? e.message : e));
      resolve(1);
    });
    child.on("exit", (code) => resolve(code || 0));
  });
}

function printZip(zipPath) {
  if (!fs.existsSync(zipPath)) return;
  console.log(
    "[build-all] ZIP:  " + zipPath + "  (" + (fs.statSync(zipPath).size / 1024 / 1024).toFixed(1) + " MB)",
  );
}

async function main() {
  console.log(
    "[build-all] platform=" +
      process.platform +
      " arch=" +
      process.arch +
      " version=" +
      VERSION +
      (noZip ? " (no-zip)" : ""),
  );

  console.log("");
  console.log("[build-all] === web (web/dist) ===");
  if (!forceWeb && isWebBuildFresh()) {
    console.log("[build-all] web/dist is up to date, skip build:web (use --force-web to rebuild)");
  } else {
    const web =
      process.platform === "win32"
        ? spawnSync("cmd", ["/c", "npm.cmd", "run", "build:web"], { stdio: "inherit" })
        : spawnSync("npm", ["run", "build:web"], { stdio: "inherit" });
    if (web.status !== 0) {
      console.error("[build-all] FAILED: web (web/dist)");
      process.exit(web.status || 1);
    }
  }

  if (process.platform === "win32") {
    runNode("windows standard (assemble)", "build.js", noZip ? zipFlag : ["--no-zip"]);
    const stdApp = path.join(
      ROOT,
      "dist-portable",
      "void-ai-windows-" + process.arch + "-" + VERSION,
    );
    let opencodeApp = null;
    const zipJobs = [];
    if (!noZip) zipJobs.push(zipTarget("windows standard", stdApp));

    if (fs.existsSync(SOFT_ZIP)) {
      opencodeApp = stdApp + "-opencode";
      runNode("windows bundled-opencode (assemble)", "build-opencode.js", [
        "--base",
        stdApp,
        "--no-zip",
      ]);
      if (!noZip) zipJobs.push(zipTarget("windows bundled-opencode", opencodeApp));
    } else {
      console.warn(
        "[build-all] skip bundled-opencode package: missing " +
          path.relative(ROOT, SOFT_ZIP),
      );
    }

    const codes = await Promise.all(zipJobs);
    if (codes.some((c) => c !== 0)) {
      console.error("[build-all] FAILED: zip");
      process.exit(1);
    }
    if (!noZip) {
      printZip(stdApp + ".zip");
      if (opencodeApp) printZip(opencodeApp + ".zip");
    }
  } else if (process.platform === "darwin") {
    runNode("macos arm64 + x64", "build-mac.js", zipFlag);
  } else {
    console.error("[build-all] unsupported platform: " + process.platform);
    process.exit(1);
  }

  console.log("");
  console.log("[build-all] all done -> " + path.join(ROOT, "dist-portable"));
  timer.end();
  console.log("[build-all] end time: " + timer.endText());
  console.log("[build-all] total time: " + timer.format());
}

main().catch((e) => {
  console.error("[build-all] FAILED: " + (e && e.stack ? e.stack : e));
  process.exit(1);
});
