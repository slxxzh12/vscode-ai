"use strict";

// 打包 .opencode/skills、.opencode/workflows 时的过滤规则：
// 跳过本机运行态文件与名字包含 void 的目录（内部专用 skill/工作流不随包发布）。
const VOID_SKIP_SUBS = new Set(["skills", "workflows"]);

function isSkipPackEntry(sub, entry) {
  if (!entry) return false;
  if (entry.name === "skills-checked.json") return true;
  const isDir = typeof entry.isDirectory === "function" ? entry.isDirectory() : !!entry.isDirectory;
  if (isDir && VOID_SKIP_SUBS.has(sub) && /void/i.test(entry.name)) return true;
  return false;
}

function packFilterFor(sub) {
  return (entry) => !isSkipPackEntry(sub, entry);
}

module.exports = { VOID_SKIP_SUBS, isSkipPackEntry, packFilterFor };
