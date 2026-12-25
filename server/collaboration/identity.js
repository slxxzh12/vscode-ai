import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import os from 'node:os';
import { VERSION } from '../version.js';

function genKeyPair() {
  const { publicKey, privateKey } = crypto.generateKeyPairSync('ed25519');
  return {
    publicKey: publicKey.export({ type: 'spki', format: 'pem' }).trim(),
    privateKey: privateKey.export({ type: 'pkcs8', format: 'pem' }).trim(),
  };
}

function readJson(file) {
  if (!file || !fs.existsSync(file)) return null;
  try { return JSON.parse(fs.readFileSync(file, 'utf8')); } catch { return null; }
}

function hasKeys(o) {
  return !!(o && typeof o.publicKey === 'string' && o.publicKey && typeof o.privateKey === 'string' && o.privateKey);
}

function writeAtomic(file, data) {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  const tmp = file + '.tmp';
  fs.writeFileSync(tmp, JSON.stringify(data, null, 2), 'utf8');
  fs.renameSync(tmp, file);
}

export function detectHost() {
  const ifs = os.networkInterfaces();
  for (const name of Object.keys(ifs)) {
    for (const ni of ifs[name] || []) {
      if (ni.family === 'IPv4' && !ni.internal) return ni.address;
    }
  }
  return '127.0.0.1';
}

export function detectUsername() {
  return (typeof os.userInfo === 'function' && os.userInfo().username) || process.env.USERNAME || process.env.USER || 'user';
}

export function detectHostname() {
  try { return os.hostname() || ''; } catch { return ''; }
}

export function publicFingerprint(publicKeyPem) {
  return crypto.createHash('sha256').update(publicKeyPem).digest('hex').slice(0, 16);
}

export function normalizeHost(host) {
  const h = String(host || '').trim();
  if (!h || h === '0.0.0.0' || h === '::' || h === '::0' || h === 'localhost' || /^127\./.test(h) || h === '::1') return detectHost();
  return h;
}
function identityHost(host) { return normalizeHost(host); }

// 应用身份：启动时的对外 IP+端口（IPv6 加方括号）。端口未知（0/非法，测试等场景）退回随机 UUID。
export function addressMachineId(host, port) {
  const h = identityHost(host);
  const p = Number(port) || 0;
  return h.includes(':') ? `[${h}]:${p}` : `${h}:${p}`;
}

// 读/建 identity 并持久化到 file。返回对象: { machineId, username, employeeId, host, port, publicKey, privateKey }
// 每个应用实例（各自数据目录）独立身份：machineId 取启动时 IP+端口，公私钥只存在该应用的 identity 文件里；
// 身份（IP+端口）变化时重新生成该应用的公私钥，同 IP+端口重启保持身份与密钥不变。
export function loadIdentity({ file, username = detectUsername(), employeeId = '', host = detectHost(), port = 22222, version = VERSION }) {
  const cur = readJson(file) || {};
  const p = Number(port) || 0;
  if (p > 0) {
    const machineId = addressMachineId(host, p);
    if (cur.machineId !== machineId || !hasKeys(cur)) {
      const kp = genKeyPair();
      cur.machineId = machineId;
      cur.publicKey = kp.publicKey;
      cur.privateKey = kp.privateKey;
    }
  } else {
    if (!cur.machineId) cur.machineId = crypto.randomUUID();
    if (!hasKeys(cur)) {
      const kp = genKeyPair();
      cur.publicKey = kp.publicKey;
      cur.privateKey = kp.privateKey;
    }
  }
  cur.username = username;
  cur.employeeId = employeeId || cur.employeeId || '';
  cur.host = normalizeHost(host);
  cur.port = port;
  cur.hostname = detectHostname() || cur.hostname || '';
  cur.version = String(version || '').trim() || cur.version || '';
  writeAtomic(file, cur);
  return { ...cur };
}

// 记住邀请码（JWT）里的工号并落盘：非 opencode 环境本地探测不到工号时，后续启动仍沿用邀请身份
export function rememberAuthEmployeeId({ file, identity, user } = {}) {
  const emp = String((user && user.employeeId) || '').trim();
  if (!emp) return identity || null;
  const cur = identity && typeof identity === 'object' ? identity : {};
  const next = loadIdentity({
    file,
    username: cur.username || detectUsername(),
    employeeId: emp,
    host: cur.host || detectHost(),
    port: Number(cur.port) || 0,
  });
  Object.assign(cur, next);
  return cur;
}

export function toPublicProfile(id) {
  return {
    machineId: id.machineId, username: id.username, employeeId: id.employeeId || '',
    host: id.host, port: id.port, hostname: id.hostname || '', version: id.version || '', publicKey: id.publicKey,
  };
}
