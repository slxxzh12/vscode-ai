import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import net from 'node:net';
import http from 'node:http';
import path from 'node:path';
import { execFile } from 'node:child_process';
import { createRequire } from 'node:module';
const require = createRequire(import.meta.url);
const { makeLaunchPs1 } = require('../../scripts/launcher.js');

const isWin = process.platform === 'win32';

// 起一个一次性 HTTP 监听（404），用来制造「端口存活」且不是 Void 服务
function listen(port) {
  return new Promise((resolve, reject) => {
    const srv = http.createServer((_req, res) => { res.writeHead(404); res.end(); });
    srv.once('error', reject);
    srv.listen(port, '127.0.0.1', () => resolve(srv));
  });
}

function listenVoid(version, { appDir = '', onExit = null } = {}) {
  return new Promise((resolve, reject) => {
    const srv = http.createServer((req, res) => {
      if (req.url === '/api/version' && req.method === 'GET') {
        res.writeHead(200, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ version, appDir }));
        return;
      }
      if (req.url === '/api/server/exit' && req.method === 'POST') {
        if (onExit) onExit();
        res.writeHead(200, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ ok: true }));
        return;
      }
      res.writeHead(404); res.end();
    });
    srv.once('error', reject);
    srv.listen(0, '127.0.0.1', () => resolve(srv));
  });
}

function freePort() {
  return new Promise((resolve) => {
    const srv = net.createServer();
    srv.listen(0, '127.0.0.1', () => { const p = srv.address().port; srv.close(() => resolve(p)); });
  });
}

function writeLauncher({ desired, running, version = '', dataHome = '' }) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'df-plan-'));
  fs.mkdirSync(path.join(root, 'script'), { recursive: true });
  fs.mkdirSync(path.join(root, 'data'), { recursive: true });
  // 必须带 BOM：PowerShell 5.1 对无 BOM 的 UTF-8 .ps1 会按 ANSI 解码，含中文即语法错误
  fs.writeFileSync(path.join(root, 'script', 'launch.ps1'), '\uFEFF' + makeLaunchPs1({ port: 22222 }), 'utf8');
  if (desired != null) fs.writeFileSync(path.join(root, 'data', 'port.txt'), String(desired), 'utf8');
  if (running != null) fs.writeFileSync(path.join(root, 'data', 'runtime-port.txt'), String(running), 'utf8');
  if (version) fs.writeFileSync(path.join(root, 'version.txt'), version, 'utf8');
  const dh = dataHome || path.join(root, 'data-home');
  fs.mkdirSync(path.join(dh, 'ports'), { recursive: true });
  return { script: path.join(root, 'script', 'launch.ps1'), root, dataHome: dh };
}

function runPlan(info) {
  return new Promise((resolve, reject) => {
    execFile('powershell', ['-NoProfile', '-ExecutionPolicy', 'Bypass', '-File', info.script, '-Plan', '-NoBrowser', '-NoShortcut'], {
      encoding: 'utf8',
      env: { ...process.env, DEVFLOW_DATA_HOME: info.dataHome },
    }, (err, stdout, stderr) => {
      if (err) return reject(new Error(String(err.message || err) + '\n' + stdout + '\n' + stderr));
      resolve(stdout);
    });
  });
}

test('desired == running 且存活 → action=open', { skip: !isWin }, async () => {
  const p = await freePort();
  const srv = await listen(p);
  try {
    const out = await runPlan(writeLauncher({ desired: p, running: p }));
    assert.match(out, new RegExp(`PLAN desired=${p} running=${p} alive=1 action=open`));
  } finally { srv.close(); }
});

test('desired != running 且 running 存活 → action=restart', { skip: !isWin }, async () => {
  const running = await freePort();
  const desired = await freePort();
  const srv = await listen(running);
  try {
    const out = await runPlan(writeLauncher({ desired, running }));
    assert.match(out, new RegExp(`PLAN desired=${desired} running=${running} alive=1 action=restart`));
  } finally { srv.close(); }
});

test('running 不存活 → action=start', { skip: !isWin }, async () => {
  const running = await freePort();   // 拿到就关掉了，没人监听
  const desired = await freePort();
  const out = await runPlan(writeLauncher({ desired, running }));
  assert.match(out, new RegExp(`PLAN desired=${desired} running=${running} alive=0 action=start`));
});

test('缺 port.txt → desired 回落到构建默认端口', { skip: !isWin }, async () => {
  const running = await freePort();
  const out = await runPlan(writeLauncher({ running }));
  assert.match(out, /PLAN desired=22222 /);
});

test('当前版本比运行中的老版本新 → action=upgrade（-Plan 不调用退出接口）', { skip: !isWin }, async () => {
  let exitCalls = 0;
  const srv = await listenVoid('v20260101_100000', { appDir: '/old/app', onExit: () => { exitCalls += 1; } });
  try {
    const port = srv.address().port;
    const out = await runPlan(writeLauncher({ desired: port, running: port, version: 'v20261228_153012' }));
    assert.match(out, new RegExp(`PLAN desired=${port} running=${port} alive=1 action=upgrade cur=v20261228_153012 old=v20260101_100000 oldPort=${port} openPort=${port}`));
    assert.equal(exitCalls, 0, 'Plan 模式只做决策，不能退出旧版本');
  } finally { srv.close(); }
});

test('当前版本比运行中的新版本旧 → 直接 action=open 打开新版本', { skip: !isWin }, async () => {
  const srv = await listenVoid('v20261228_153012', { appDir: '/new/app' });
  try {
    const port = srv.address().port;
    const out = await runPlan(writeLauncher({ desired: port, running: port, version: 'v20260101_100000' }));
    assert.match(out, new RegExp(`PLAN desired=${port} running=${port} alive=1 action=open .* openPort=${port}`));
  } finally { srv.close(); }
});

test('只检查期望端口版本，其他端口（runtime.json）有老版本也不切换端口 → action=start', { skip: !isWin }, async () => {
  const srv = await listenVoid('v20260101_100000', { appDir: '/old/app' });
  try {
    const oldPort = srv.address().port;
    const desired = await freePort();
    const running = await freePort();
    const info = writeLauncher({ desired, running, version: 'v20261228_153012' });
    fs.writeFileSync(path.join(info.dataHome, 'runtime.json'), JSON.stringify({ port: oldPort, version: 'v20260101_100000', appDir: '/old/app' }), 'utf8');
    const out = await runPlan(info);
    assert.match(out, new RegExp(`PLAN desired=${desired} running=${running} alive=0 action=start .*oldPort=0 openPort=${desired}`));
  } finally { srv.close(); }
});
