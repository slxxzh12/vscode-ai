// WeLink 邮件发送（本机 welink-cli）：
//   welink-cli mail send --to "<收件人>" --subject "<标题>" --body "<内容>" [--attachment "<附件路径>" ...]
// 配置优先级：邮件配置 welinkCliPath > 环境变量 DEVFLOW_WELINK_CLI_PATH > ini [welink] cli_path > 默认 welink-cli。
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { execFile } = require('node:child_process');
const { clean, readIniSection } = require('../msg/_base.js');

function candidateWelinkConfigFiles(root = '') {
  const out = [];
  const explicit = clean(process.env.DEVFLOW_WELINK_CONFIG_FILE, 2000);
  if (explicit) out.push(explicit);
  try { out.push(path.join(os.homedir(), 'env', 'gitee-release.ini')); } catch { /* ignore */ }
  if (root) out.push(path.join(String(root), 'env', 'gitee-release.ini'));
  out.push(path.join(process.cwd(), 'env', 'gitee-release.ini'));
  return [...new Set(out)];
}

function resolveWelinkCliPath(cfg = {}, root = '') {
  const stored = clean(cfg.welinkCliPath || cfg.welink_cli_path, 500);
  if (stored) return stored;
  const envCli = clean(process.env.DEVFLOW_WELINK_CLI_PATH, 500);
  if (envCli) return envCli;
  for (const file of candidateWelinkConfigFiles(root)) {
    try {
      if (!file || !fs.existsSync(file)) continue;
      const sec = readIniSection(file, 'welink');
      const fromFile = clean(sec.cli_path || sec.clipath, 500);
      if (fromFile) return fromFile;
    } catch { /* ignore */ }
  }
  return 'welink-cli';
}

function buildWelinkMailArgs({ to, subject, body, attachments = [] } = {}) {
  const args = ['mail', 'send', '--to', String(to || ''), '--subject', String(subject || ''), '--body', String(body || '')];
  for (const it of Array.isArray(attachments) ? attachments : []) {
    const p = typeof it === 'string' ? it : (it && typeof it === 'object' ? (it.path || it.file) : '');
    if (p) args.push('--attachment', String(p));
  }
  return args;
}

function execWelinkOnce(bin, args, opts) {
  return new Promise((resolve, reject) => {
    execFile(bin, args, opts, (err, stdout, stderr) => {
      if (err) {
        const e = new Error(String(stderr || stdout || err.message || err));
        e.code = err.code;
        e.stdout = stdout;
        e.stderr = stderr;
        reject(e);
        return;
      }
      resolve({ stdout, stderr });
    });
  });
}

async function runWelinkCli(cliPath, args, timeoutMs = 30000) {
  const opts = { timeout: timeoutMs, windowsHide: true, maxBuffer: 16 * 1024 * 1024, encoding: 'utf8' };
  try {
    return await execWelinkOnce(cliPath, args, opts);
  } catch (e) {
    if (process.platform === 'win32' && (e.code === 'ENOENT' || e.code === 'EINVAL')) {
      const comspec = process.env.ComSpec || 'cmd.exe';
      return execWelinkOnce(comspec, ['/d', '/s', '/c', cliPath, ...args], opts);
    }
    throw e;
  }
}

async function sendWelinkMail({ config = {}, root = '', to, subject, body, attachments = [], runCli } = {}) {
  const cliPath = resolveWelinkCliPath(config, root);
  const args = buildWelinkMailArgs({ to, subject, body, attachments });
  try {
    if (typeof runCli === 'function') await runCli(args, { cliPath });
    else await runWelinkCli(cliPath, args);
  } catch (e) {
    throw new Error(`welink mail send failed: ${(e && e.message) || e}`);
  }
}

module.exports = {
  candidateWelinkConfigFiles,
  resolveWelinkCliPath,
  buildWelinkMailArgs,
  execWelinkOnce,
  runWelinkCli,
  sendWelinkMail,
};
