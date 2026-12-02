"use strict";

const fs = require("fs");
const path = require("path");

const ROOT = path.resolve(__dirname, "..");
const SKIP_DIRS = new Set(["node_modules", "dist", ".git"]);

function newestMtime(target) {
  let st;
  try {
    st = fs.statSync(target);
  } catch {
    return 0;
  }
  if (st.isFile()) return st.mtimeMs;
  if (!st.isDirectory()) return 0;
  let entries = [];
  try {
    entries = fs.readdirSync(target, { withFileTypes: true });
  } catch {
    return 0;
  }
  let newest = 0;
  for (const ent of entries) {
    if (SKIP_DIRS.has(ent.name)) continue;
    const m = newestMtime(path.join(target, ent.name));
    if (m > newest) newest = m;
  }
  return newest;
}

function webInputMtime(root = ROOT) {
  const dirs = [
    path.join(root, "web", "src"),
    path.join(root, "web", "public"),
    path.join(root, "shared"),
    path.join(root, "markdown-viewer", "src"),
  ];
  let newest = 0;
  for (const dir of dirs) newest = Math.max(newest, newestMtime(dir));
  const files = [
    "web/index.html",
    "web/ai-run.html",
    "web/vite.config.ts",
    "web/tsconfig.json",
    "web/tsconfig.node.json",
    "web/package.json",
    "package.json",
    "package-lock.json",
    "shared/package.json",
    "markdown-viewer/package.json",
    "markdown-viewer/vite.config.ts",
    "markdown-viewer/vite.standalone.config.ts",
  ];
  for (const file of files) {
    const fp = path.join(root, file);
    if (fs.existsSync(fp)) newest = Math.max(newest, fs.statSync(fp).mtimeMs);
  }
  return newest;
}

function isWebBuildFresh(root = ROOT) {
  const distIndex = path.join(root, "web", "dist", "index.html");
  if (!fs.existsSync(distIndex)) return false;
  if (!fs.existsSync(path.join(root, "markdown-viewer", "dist", "standalone", "index.js"))) return false;
  return fs.statSync(distIndex).mtimeMs >= webInputMtime(root);
}

module.exports = { isWebBuildFresh, webInputMtime, newestMtime };
