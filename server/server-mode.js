import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';

// Server 模式配置：独立持久化开关 + Server 名称（未设置时默认取当前机器用户名）。
export function defaultServerName() {
  try {
    const name = String(os.userInfo().username || '').trim();
    if (name) return name;
  } catch { /* ignore */ }
  return String(process.env.USERNAME || process.env.USER || 'server').trim() || 'server';
}

function normalizeName(value) {
  return String(value == null ? '' : value).trim().slice(0, 64);
}

function readConfig(file) {
  if (!file || !fs.existsSync(file)) return { enabled: false, name: '' };
  try {
    const v = JSON.parse(fs.readFileSync(file, 'utf8'));
    if (!v || typeof v !== 'object') return { enabled: false, name: '' };
    return { enabled: v.enabled === true, name: normalizeName(v.name) };
  } catch { return { enabled: false, name: '' }; }
}

function writeConfig(file, cfg) {
  const next = { enabled: cfg.enabled === true, name: normalizeName(cfg.name) };
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, JSON.stringify(next, null, 2), 'utf8');
  return next;
}

export function loadServerModeConfig(file) {
  const cfg = readConfig(file);
  return { enabled: cfg.enabled, name: cfg.name || defaultServerName() };
}

export function loadServerMode(file) {
  return loadServerModeConfig(file).enabled;
}

export function saveServerMode(file, enabled) {
  const cur = readConfig(file);
  return writeConfig(file, { enabled: enabled === true, name: cur.name }).enabled;
}

export function loadServerName(file) {
  return loadServerModeConfig(file).name;
}

export function saveServerName(file, name) {
  const cur = readConfig(file);
  const saved = writeConfig(file, { enabled: cur.enabled, name: name == null ? '' : name });
  return saved.name || defaultServerName();
}
