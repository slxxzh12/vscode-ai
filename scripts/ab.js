"use strict";
// Run agent-browser commands fully detached (WMI on Windows) so the caller never
// waits on leaked browser/daemon stdio handles. Hard cap: 20s per invocation.
// Usage: node scripts/ab.js <session> <command> [args...]

const { spawnSync } = require("child_process");
const fs = require("fs");
const os = require("os");
const path = require("path");

const MAX_WAIT_MS = 20000;
const ROOT = path.resolve(__dirname, "..");
const args = process.argv.slice(2);
const session = args.shift() || "";
if (!session || !args.length) {
  console.error("usage: node scripts/ab.js <session> <command> [args...]");
  process.exit(2);
}

function runPowershell(script) {
  const enc = Buffer.from(script, "utf16le").toString("base64");
  return spawnSync("powershell.exe", ["-NoProfile", "-NonInteractive", "-EncodedCommand", enc], {
    windowsHide: true,
    encoding: "utf8",
    timeout: 8000,
  });
}

function psLit(s) {
  return `'${String(s).replace(/'/g, "''")}'`;
}

function waitFile(file, deadline) {
  while (Date.now() < deadline) {
    if (fs.existsSync(file)) return true;
    Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 100);
  }
  return false;
}

function main() {
  const stamp = `${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;
  const tmpDir = path.join(os.tmpdir(), "df-ab");
  fs.mkdirSync(tmpDir, { recursive: true });
  const outFile = path.join(tmpDir, `${session}-${stamp}.out`);
  const errFile = path.join(tmpDir, `${session}-${stamp}.err`);
  const doneFile = path.join(tmpDir, `${session}-${stamp}.done`);

  // Build one PowerShell script that runs Start-Process with file redirection:
  // the CLI process exit is captured while detached Chrome children cannot hold our stdio.
  const startArgs = ["--session", session, ...args].map((a) => `"${String(a).replace(/"/g, '\\"')}"`).join(" ");
  const ps = [
    "$env:AGENT_BROWSER_DEFAULT_TIMEOUT='20000'",
    `$p = Start-Process -FilePath 'agent-browser.cmd' -ArgumentList ${psLit(startArgs)} -RedirectStandardOutput ${psLit(outFile)} -RedirectStandardError ${psLit(errFile)} -PassThru -WindowStyle Hidden`,
    "$p.WaitForExit()",
    `Set-Content -LiteralPath ${psLit(doneFile)} -Value $p.ExitCode -Encoding ASCII`,
  ].join("; ");

  let detachedPid = 0;
  if (process.platform === "win32") {
    const enc = Buffer.from(ps, "utf16le").toString("base64");
    const cmd = `powershell.exe -NoProfile -NonInteractive -WindowStyle Hidden -EncodedCommand ${enc}`;
    const wmi = [
      `$r = Invoke-CimMethod -ClassName Win32_Process -MethodName Create -Arguments @{ CommandLine = ${psLit(cmd)}; CurrentDirectory = ${psLit(ROOT)} }`,
      `if ($r.ReturnValue -ne 0) { Write-Error "Win32_Process.Create failed: $($r.ReturnValue)"; exit 1 }`,
      "Write-Output $r.ProcessId",
    ].join("; ");
    const r = runPowershell(wmi);
    if (r.status !== 0) {
      console.error(String(r.stderr || r.stdout || "WMI create failed").trim());
      process.exit(1);
    }
    detachedPid = Number(String(r.stdout || "").trim()) || 0;
  } else {
    const child = require("child_process").spawn("sh", ["-c", `AGENT_BROWSER_DEFAULT_TIMEOUT=20000 agent-browser ${startArgs} > ${JSON.stringify(outFile)} 2> ${JSON.stringify(errFile)}; echo $? > ${JSON.stringify(doneFile)}`], {
      detached: true, stdio: "ignore",
    });
    child.unref();
    detachedPid = child.pid || 0;
  }

  const deadline = Date.now() + MAX_WAIT_MS;
  const finished = waitFile(doneFile, deadline);
  const out = fs.existsSync(outFile) ? fs.readFileSync(outFile, "utf8") : "";
  const err = fs.existsSync(errFile) ? fs.readFileSync(errFile, "utf8") : "";
  const code = finished ? Number(String(fs.readFileSync(doneFile, "utf8")).trim()) : null;
  if (out) process.stdout.write(out);
  if (err) process.stderr.write(err);
  for (const f of [outFile, errFile, doneFile]) {
    try { fs.rmSync(f, { force: true }); } catch { /* ignore */ }
  }
  if (!finished) {
    if (detachedPid && process.platform === "win32") {
      try {
        runPowershell(`$p = Get-CimInstance Win32_Process -Filter "ProcessId=${detachedPid}"; if ($p) { $c = Get-CimInstance Win32_Process -Filter "ParentProcessId=${detachedPid}"; $c | ForEach-Object { Stop-Process -Id $_.ProcessId -Force -ErrorAction SilentlyContinue }; Stop-Process -Id ${detachedPid} -Force -ErrorAction SilentlyContinue }`);
      } catch { /* ignore */ }
    }
    console.error(`[ab] timed out after ${MAX_WAIT_MS}ms`);
    process.exit(124);
  }
  process.exit(Number.isFinite(code) ? code : 0);
}

main();
