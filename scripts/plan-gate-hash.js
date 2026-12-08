"use strict";

// 方案门禁标记工具（CLI）。哈希/校验唯一实现在 server/pipeline/plan-gate.js。
// - 默认：打印 planHash
// - --write [--skills <file>]：按 skill 应用记录写 pregate.json（缺必需 skill 时不写 pass，退出码 1）
// - --check：完整校验（标记有效 + openIssues 0 + planHash 匹配 + 必需 skill 已应用），失败退出码 1

const fs = require("fs");
const path = require("path");
const { pathToFileURL } = require("url");

const MODULE_PATH = path.join(__dirname, "..", "server", "pipeline", "plan-gate.js");

function parseArgs(argv) {
  const args = { dir: "", check: false, write: false, skills: "" };
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a === "--check") args.check = true;
    else if (a === "--write") args.write = true;
    else if (a === "--skills") args.skills = argv[++i] || "";
    else if (!args.dir && !a.startsWith("-")) args.dir = a;
  }
  return args;
}

function readSkillsInput(dir, skillsFile) {
  const file = skillsFile ? path.resolve(skillsFile) : path.join(dir, "pregate.input.json");
  if (!fs.existsSync(file)) return {};
  try {
    return JSON.parse(fs.readFileSync(file, "utf8").replace(/^\uFEFF/, ""));
  } catch (e) {
    console.error(`plan-gate: cannot parse skills input ${file}: ${(e && e.message) || e}`);
    process.exit(2);
  }
}

async function main() {
  const args = parseArgs(process.argv.slice(2));
  if (!args.dir) {
    console.error("usage: node scripts/plan-gate-hash.js <usdir> [--write [--skills <file>]] [--check]");
    process.exit(2);
  }
  const dir = path.resolve(args.dir);
  if (!fs.existsSync(dir) || !fs.statSync(dir).isDirectory()) {
    console.error(`not found: ${dir}`);
    process.exit(2);
  }
  const mod = await import(pathToFileURL(MODULE_PATH).href);

  if (args.check) {
    const r = mod.validatePregate(dir);
    if (r.ok) {
      console.log(`plan-gate OK: ${dir}`);
      process.exit(0);
    }
    console.error(`plan-gate FAIL: ${r.reason} (${dir})`);
    process.exit(1);
  }

  if (args.write) {
    const input = readSkillsInput(dir, args.skills);
    const marker = mod.writeMarker(dir, input);
    if (marker.status !== "pass") {
      console.error(`plan-gate: status=${marker.status}; required skills not fully applied (wrote pregate.json, not pass)`);
      process.exit(1);
    }
    console.log(marker.planHash);
    process.exit(0);
  }

  console.log(mod.hashDir(dir));
}

main().catch((e) => {
  console.error((e && e.message) || String(e));
  process.exit(2);
});
