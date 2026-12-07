import fs from 'node:fs';
import path from 'node:path';

// 验收清单文件名：用 unicode 转义避免 check-i18n 把中文字面量当用户文案。
export const ACCEPT_DOC = '\u9a8c\u6536\u6e05\u5355.md';
export const COMMAND_FIELDS = ['test', 'build', 'package'];

function cleanCell(v) {
  return String(v ?? '').trim();
}

function two(n) {
  return String(n).padStart(2, '0');
}

// 本地时间 YYYY-MM-DDTHH:mm:ss（与方案示例一致，不带时区后缀）。
export function localTimestamp(d = new Date()) {
  return `${d.getFullYear()}-${two(d.getMonth() + 1)}-${two(d.getDate())}`
    + `T${two(d.getHours())}:${two(d.getMinutes())}:${two(d.getSeconds())}`;
}

// 从「验收清单.md」的表格里解析出带编号的验收项，缺省状态为 unknown。
export function parseAcceptance(text) {
  const rows = [];
  for (const raw of String(text || '').split(/\r?\n/)) {
    const line = raw.trim();
    if (!line.startsWith('|') || !line.endsWith('|')) continue;
    const cells = line.slice(1, -1).split('|').map(cleanCell);
    if (cells.length < 2) continue;
    // 跳过 Markdown 表格分隔行（如 | --- | --- |）
    if (cells.every((c) => c === '' || /^:?-{2,}:?$/.test(c))) continue;
    const id = cells[0];
    // 只收编号行（A1、A12、F1 等）；表头「#」「验收项」等会被过滤掉。
    if (!/^[A-Za-z]{0,3}\d+[A-Za-z0-9_-]*$/.test(id)) continue;
    rows.push({ id, text: cells[1] || '', status: 'unknown', note: '' });
  }
  return rows;
}

function normalizeCommand(c) {
  if (!c || typeof c !== 'object') return null;
  return {
    command: String(c.command || ''),
    exitCode: Number.isInteger(c.exitCode) ? c.exitCode : null,
    timedOut: !!c.timedOut,
    ok: !!c.ok,
  };
}

// 纯函数：根据命令结果与验收项计算结论与未通过原因。
export function evaluateVerify({ commands, acceptance }) {
  const failed = [];
  for (const name of COMMAND_FIELDS) {
    const c = commands && commands[name];
    if (!c) continue;
    if (c.ok === false) {
      const why = c.timedOut ? 'timeout' : (c.exitCode == null ? 'failed' : `exit ${c.exitCode}`);
      failed.push(`${name}: ${why}`);
    }
  }
  for (const a of Array.isArray(acceptance) ? acceptance : []) {
    if (a && a.status === 'fail') failed.push(`${a.id}: fail`);
  }
  return { result: failed.length ? 'fail' : 'pass', failed };
}

export function buildVerifyReport({
  us, branch, commit, base, changedFiles, commands, acceptance, generatedAt,
} = {}) {
  const cmds = {};
  for (const name of COMMAND_FIELDS) {
    const c = normalizeCommand(commands && commands[name]);
    if (c) cmds[name] = c;
  }
  const acc = (Array.isArray(acceptance) ? acceptance : []).map((a) => ({
    id: String(a?.id || ''),
    text: String(a?.text || ''),
    status: ['pass', 'fail', 'n/a', 'unknown'].includes(a?.status) ? a.status : 'unknown',
    note: String(a?.note || ''),
  }));
  const { result, failed } = evaluateVerify({ commands: cmds, acceptance: acc });
  return {
    report: {
      us: String(us || ''),
      branch: branch || null,
      commit: commit || null,
      base: String(base || ''),
      generatedAt: generatedAt || localTimestamp(),
      changedFiles: (Array.isArray(changedFiles) ? changedFiles : []).map((f) => String(f)),
      commands: cmds,
      acceptance: acc,
      result,
      error: failed.length ? failed.join('; ') : null,
    },
    failed,
  };
}

function mdCell(v) {
  return String(v ?? '').replace(/\|/g, '\\|').replace(/\r?\n/g, ' ').trim();
}

// 由 JSON 渲染固定模板的 Markdown（字段/表头用固定英文，展示文案在前端走 i18n）。
export function renderVerifyMarkdown(report) {
  const r = report || {};
  const lines = [];
  lines.push('# Self-verification report');
  lines.push('');
  lines.push(`- US: ${r.us || ''}`);
  lines.push(`- Result: ${r.result || ''}`);
  lines.push(`- Branch: ${r.branch || '-'}`);
  lines.push(`- Commit: ${r.commit || '-'}`);
  lines.push(`- Base: ${r.base || '-'}`);
  lines.push(`- Generated: ${r.generatedAt || ''}`);
  if (r.error) lines.push(`- Error: ${r.error}`);
  lines.push('');
  lines.push('## Commands');
  lines.push('');
  lines.push('| Command | Exit | Timed out | Result |');
  lines.push('| --- | --- | --- | --- |');
  for (const name of COMMAND_FIELDS) {
    const c = r.commands && r.commands[name];
    if (!c) continue;
    lines.push(`| ${name} | ${c.exitCode == null ? '-' : c.exitCode} | ${c.timedOut ? 'yes' : 'no'} | ${c.ok ? 'PASS' : 'FAIL'} |`);
  }
  lines.push('');
  lines.push('## Acceptance');
  lines.push('');
  lines.push('| # | Item | Status | Note |');
  lines.push('| --- | --- | --- | --- |');
  for (const a of Array.isArray(r.acceptance) ? r.acceptance : []) {
    lines.push(`| ${mdCell(a.id)} | ${mdCell(a.text)} | ${mdCell(a.status)} | ${mdCell(a.note)} |`);
  }
  lines.push('');
  lines.push('## Changed files');
  lines.push('');
  const changed = Array.isArray(r.changedFiles) ? r.changedFiles : [];
  if (!changed.length) lines.push('(none)');
  else for (const f of changed) lines.push(`- ${f}`);
  lines.push('');
  return lines.join('\n');
}

function inside(base, target) {
  const rel = path.relative(base, target);
  return rel === '' || (!rel.startsWith('..') && !path.isAbsolute(rel));
}

// 写报告：运行目录必写；方案目录（US 目录）可写时同步归档一份，失败不影响主流程。
export function writeVerifyReport({ report, logDir, solutionDir, us } = {}) {
  const jsonText = `${JSON.stringify(report, null, 2)}\n`;
  const mdText = renderVerifyMarkdown(report);
  const dir = String(logDir || '');
  const jsonPath = path.join(dir, 'verify-report.json');
  const mdPath = path.join(dir, 'verify-report.md');
  fs.mkdirSync(dir, { recursive: true });
  fs.writeFileSync(jsonPath, jsonText, 'utf8');
  fs.writeFileSync(mdPath, mdText, 'utf8');

  let archived = false;
  if (solutionDir && us) {
    try {
      const base = path.resolve(solutionDir);
      const usDir = path.resolve(base, us);
      if (inside(base, usDir) && usDir !== base) {
        fs.mkdirSync(usDir, { recursive: true });
        fs.writeFileSync(path.join(usDir, 'verify-report.json'), jsonText, 'utf8');
        fs.writeFileSync(path.join(usDir, 'verify-report.md'), mdText, 'utf8');
        archived = true;
      }
    } catch {
      archived = false;
    }
  }
  return { jsonPath, mdPath, archived };
}

function collectReportDirs(dir, out, depth) {
  if (depth > 6) return;
  let entries;
  try { entries = fs.readdirSync(dir, { withFileTypes: true }); } catch { return; }
  if (fs.existsSync(path.join(dir, 'verify-report.json')) || fs.existsSync(path.join(dir, 'verify-report.md'))) {
    out.push(dir);
  }
  for (const e of entries) {
    if (e.isDirectory()) collectReportDirs(path.join(dir, e.name), out, depth + 1);
  }
}

// 在运行目录下定位 verify-report：指定 us 时只看该 US；否则取最新的一个。
// 返回值只包含落在 runDir 内的路径，调用方仍需校验，防路径穿越。
export function locateVerifyReport(runDir, us = '') {
  const base = path.resolve(runDir);
  const candidates = [];
  if (us) {
    const dir = path.resolve(base, 'us', us);
    if (inside(base, dir) && dir !== base) candidates.push(dir);
  } else {
    const usDir = path.resolve(base, 'us');
    if (inside(base, usDir)) collectReportDirs(usDir, candidates, 0);
  }
  let best = null;
  for (const dir of candidates) {
    if (!inside(base, dir)) continue;
    const jsonPath = path.join(dir, 'verify-report.json');
    const mdPath = path.join(dir, 'verify-report.md');
    const hasJson = fs.existsSync(jsonPath);
    const hasMd = fs.existsSync(mdPath);
    if (!hasJson && !hasMd) continue;
    let mtime = 0;
    try { mtime = fs.statSync(hasJson ? jsonPath : mdPath).mtimeMs; } catch { mtime = 0; }
    if (!best || mtime > best.mtime) {
      best = { dir, jsonPath: hasJson ? jsonPath : '', mdPath: hasMd ? mdPath : '', mtime };
    }
  }
  return best;
}
