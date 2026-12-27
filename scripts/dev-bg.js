"use strict";
// 后台异步启动开发环境（脱离当前进程，立即返回），避免工具调用阻塞/卡住。
// 用法：
//   node scripts/dev-bg.js             启动（已在运行则直接提示）
//   node scripts/dev-bg.js --restart   先结束旧 dev 进程再启动
// 日志仍由 scripts/dev.js 写入 logs/dev-server.log 与 logs/dev-web.log。

const { spawn, spawnSync } = require("child_process");
const path = require("path");
const net = require("net");

const ROOT = path.resolve(__dirname, "..");
const PORT = process.env.DEVFLOW_PORT || "33333";
const WEB_PORT = Number(process.env.DEVFLOW_WEB_PORT) || 5173;
const RESTART = process.argv.includes("--restart");
const STATUS_ONLY = process.argv.includes("--status");

function runPowershell(script) {
  const enc = Buffer.from(script, "utf16le").toString("base64");
  return spawnSync("powershell.exe", ["-NoProfile", "-NonInteractive", "-EncodedCommand", enc], {
    windowsHide: true,
    encoding: "utf8",
  });
}

function getUserEnv(name) {
  try {
    const r = runPowershell(`[Environment]::GetEnvironmentVariable('${name}','User')`);
    return r.status === 0 ? String(r.stdout || "").trim() : "";
  } catch { return ""; }
}

function spawnDetachedWmi() {
  // 用 WMI 创建进程：父进程是 WmiPrvSE，完全脱离当前工具调用/进程树，命令可立即返回。
  // WMI 不继承调用方环境变量，所以通过临时 cmd 文件显式 set 关键变量后再启动 dev.js。
  let psQuote = (s) => `'${String(s).replace(/'/g, "''")}'`;
  const logsDir = path.join(ROOT, "logs");
  try { require("fs").mkdirSync(logsDir, { recursive: true }); } catch { /* ignore */ }
  const batPath = path.join(logsDir, "dev-bg-launch.cmd");
  const envKeys = ["DEVFLOW_DATA_HOME", "DEVFLOW_ENV_DIR", "DEVFLOW_OPENCODE", "DEVFLOW_HOST", "DEVFLOW_LLM_PORT", "DEVFLOW_WEB_PORT"];
  const envMap = {};
  for (const k of envKeys) {
    const v = process.env[k] != null && String(process.env[k]).trim() !== "" ? String(process.env[k]) : (k === "DEVFLOW_DATA_HOME" ? getUserEnv(k) : "");
    if (v) envMap[k] = v;
  }
  const envLines = Object.entries(envMap).map(([k, v]) => `set "${k}=${v.replace(/"/g, '""')}"`);
  envLines.push(`set "DEVFLOW_PORT=${PORT}"`);
  const devJs = path.join(__dirname, "dev.js");
  const bat = [
    "@echo off",
    ...envLines,
    `cd /d "${ROOT}"`,
    `"${process.execPath}" "${devJs}"`,
  ].join("\r\n") + "\r\n";
  require("fs").writeFileSync(batPath, bat, "utf8");
  const cmd = `cmd.exe /d /s /c ""${batPath}""`;
  const script = [
    `$r = Invoke-CimMethod -ClassName Win32_Process -MethodName Create -Arguments @{ CommandLine = ${psQuote(cmd)}; CurrentDirectory = ${psQuote(ROOT)} }`,
    `if ($r.ReturnValue -ne 0) { Write-Error "Win32_Process.Create failed: $($r.ReturnValue)"; exit 1 }`,
    `Write-Output $r.ProcessId`,
  ].join("; ");
  const r = runPowershell(script);
  if (r.status !== 0) throw new Error(String(r.stderr || r.stdout || "WMI create failed").trim());
  return Number(String(r.stdout || "").trim()) || 0;
}

function portOpen(port) {
  const tryHost = (host) => new Promise((resolve) => {
    const sock = net.connect({ host, port });
    const done = (v) => { try { sock.destroy(); } catch { /* ignore */ } resolve(v); };
    sock.setTimeout(400, () => done(false));
    sock.once("connect", () => done(true));
    sock.once("error", () => done(false));
  });
  return tryHost("127.0.0.1").then((ok) => ok || tryHost("::1"));
}

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

async function waitPortsFree(maxMs = 3000) {
  const start = Date.now();
  while (Date.now() - start < maxMs) {
    const [b, w] = await Promise.all([portOpen(Number(PORT)), portOpen(WEB_PORT)]);
    if (!b && !w) return;
    await sleep(200);
  }
}

function killOldDev() {
  if (process.platform !== "win32") {
    spawnSync("pkill", ["-f", "scripts/dev.js"], { windowsHide: true });
    return;
  }
  const ps = [
    "$pids = Get-CimInstance Win32_Process -Filter \"Name='node.exe'\" |",
    "  Where-Object { $_.CommandLine -match 'scripts/dev\\.js|server/index\\.js|vite\\.js|npm-cli\\.js.*(run dev|prefix web run dev)' -and $_.CommandLine -notmatch 'gateway' } |",
    "  Select-Object -ExpandProperty ProcessId;",
    "foreach ($id in $pids) { try { Stop-Process -Id $id -Force -ErrorAction SilentlyContinue } catch {} }",
  ].join(" ");
  runPowershell(ps);
}

async function main() {
  if (STATUS_ONLY) {
    const [backendUp, webUp] = await Promise.all([portOpen(Number(PORT)), portOpen(WEB_PORT)]);
    console.log(`[dev-bg] backend ${PORT}: ${backendUp ? "listening" : "down"}; web ${WEB_PORT}: ${webUp ? "listening" : "down"}`);
    return;
  }
  if (RESTART) {
    killOldDev();
    await waitPortsFree();
  }
  const [backendUp, webUp] = await Promise.all([portOpen(Number(PORT)), portOpen(WEB_PORT)]);
  if (backendUp && webUp) {
    console.log(`[dev-bg] already running: http://localhost:${WEB_PORT} (backend ${PORT})`);
    return;
  }
  if (process.platform === "win32") {
    const pid = spawnDetachedWmi();
    console.log(`[dev-bg] started pid=${pid} url=http://localhost:${WEB_PORT} backend=http://127.0.0.1:${PORT} logs=logs/`);
    return;
  }
  const child = spawn(process.execPath, [path.join(__dirname, "dev.js")], {
    cwd: ROOT,
    detached: true,
    stdio: "ignore",
    windowsHide: true,
    env: { ...process.env, DEVFLOW_PORT: PORT },
  });
  child.unref();
  console.log(`[dev-bg] started pid=${child.pid} url=http://localhost:${WEB_PORT} backend=http://127.0.0.1:${PORT} logs=logs/`);
}

main().catch((e) => {
  console.error("[dev-bg] failed:", (e && e.message) || e);
  process.exitCode = 1;
});
