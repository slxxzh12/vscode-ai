"use strict";

const fs = require("fs");
const path = require("path");
const { spawnSync } = require("child_process");

function psQuote(s) {
  return "'" + String(s).replace(/'/g, "''") + "'";
}

function sleepSync(ms) {
  Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms);
}

function rm(target) {
  if (!fs.existsSync(target)) return;
  for (let i = 1; i <= 15; i += 1) {
    try {
      fs.rmSync(target, { recursive: true, force: true });
      return;
    } catch (e) {
      if (i === 15 || (e.code !== "EPERM" && e.code !== "EBUSY" && e.code !== "ENOTEMPTY")) throw e;
      sleepSync(400 * i);
    }
  }
}

function zipDir(dir, zipPath, level = "Fastest") {
  const source = path.resolve(dir);
  const target = path.resolve(zipPath);
  if (!fs.existsSync(source)) throw new Error("zip source missing: " + source);
  if (process.platform !== "win32") throw new Error("zipDir currently supports Windows only");
  const lvl = ["Fastest", "Optimal", "NoCompression"].includes(level) ? level : "Fastest";
  fs.mkdirSync(path.dirname(target), { recursive: true });
  rm(target);
  const ps = [
    "$ErrorActionPreference = 'Stop'",
    "Add-Type -AssemblyName System.IO.Compression.FileSystem",
    "[System.IO.Compression.ZipFile]::CreateFromDirectory(" +
      psQuote(source) +
      ", " +
      psQuote(target) +
      ", [System.IO.Compression.CompressionLevel]::" +
      lvl +
      ", $true)",
  ].join("; ");
  const r = spawnSync("powershell", ["-NoProfile", "-ExecutionPolicy", "Bypass", "-Command", ps], {
    encoding: "utf8",
  });
  if (r.status !== 0) throw new Error("zip failed: " + (r.stderr || r.stdout || "").trim());
  return target;
}

if (require.main === module) {
  const [dir, zip, level] = process.argv.slice(2);
  if (!dir || !zip) {
    console.error("usage: node scripts/zip-dir.js <dir> <zip> [Fastest|Optimal|NoCompression]");
    process.exit(1);
  }
  try {
    zipDir(dir, zip, level);
    console.log("[zip] " + zip);
  } catch (e) {
    console.error(e && e.message ? e.message : e);
    process.exit(1);
  }
}

module.exports = { zipDir, rm, psQuote };
