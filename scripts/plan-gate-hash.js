"use strict";

const crypto = require("crypto");
const fs = require("fs");
const path = require("path");

const FILES = [
  "方案设计.md",
  "验收清单.md",
  "api.yaml",
  "db.sql",
  "安全设计.md",
  "UI设计.md",
  "pipeline.json",
];

function stripCR(buf) {
  const out = Buffer.allocUnsafe(buf.length);
  let n = 0;
  for (let i = 0; i < buf.length; i++) if (buf[i] !== 13) out[n++] = buf[i];
  return out.subarray(0, n);
}

function hashDir(dir) {
  const h = crypto.createHash("sha256");
  for (const name of FILES) {
    let buf;
    try {
      buf = fs.readFileSync(path.join(dir, name));
    } catch {
      continue;
    }
    h.update(stripCR(buf));
  }
  return h.digest("hex");
}

function two(n) {
  return String(n).padStart(2, "0");
}

function writeMarker(dir, hash) {
  const now = new Date();
  const reviewedAt =
    now.getFullYear() +
    "-" + two(now.getMonth() + 1) +
    "-" + two(now.getDate()) +
    "T" + two(now.getHours()) +
    ":" + two(now.getMinutes()) +
    ":" + two(now.getSeconds());
  const planDir = path.relative(process.cwd(), dir).split(path.sep).join("/");
  const marker = {
    status: "pass",
    reviewedAt,
    stages: { "需求设计": "pass", "需求Review": "pass" },
    skills: ["brainstorming", "plan-ceo-review", "plan-eng-review"],
    openIssues: 0,
    planHash: hash,
    planDir,
  };
  fs.writeFileSync(
    path.join(dir, "pregate.json"),
    JSON.stringify(marker, null, 2) + "\n",
    "utf8"
  );
}

function main() {
  const arg = process.argv[2];
  if (!arg || arg.startsWith("-")) {
    console.error("usage: node scripts/plan-gate-hash.js <usdir> [--write]");
    process.exit(2);
  }
  const dir = path.resolve(arg);
  if (!fs.existsSync(dir)) {
    console.error(`not found: ${dir}`);
    process.exit(2);
  }
  const hash = hashDir(dir);
  if (process.argv.includes("--write")) writeMarker(dir, hash);
  console.log(hash);
}

if (require.main === module) main();

module.exports = { hashDir, writeMarker, FILES };
