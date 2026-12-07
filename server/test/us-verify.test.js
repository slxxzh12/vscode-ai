import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {
  parseAcceptance, buildVerifyReport, evaluateVerify, renderVerifyMarkdown,
  writeVerifyReport, locateVerifyReport, ACCEPT_DOC,
} from '../pipeline/us-verify.js';

const acceptDoc = [
  '# 验收清单',
  '',
  '| # | 验收项 | 结果 |',
  '| --- | --- | --- |',
  '| A1 | 能提取 build 命令 | 待实施 |',
  '| A2 | 生成报告 | 待实施 |',
].join('\n');

test('us-verify：解析验收清单表格行的编号与描述', () => {
  const rows = parseAcceptance(acceptDoc);
  assert.equal(rows.length, 2);
  assert.deepEqual(rows[0], { id: 'A1', text: '能提取 build 命令', status: 'unknown', note: '' });
  assert.equal(rows[1].id, 'A2');
});

test('us-verify：没有表格时返回空数组', () => {
  assert.deepEqual(parseAcceptance('# 无表格'), []);
});

test('us-verify：命令全部通过且验收无 fail → pass', () => {
  const { report, failed } = buildVerifyReport({
    us: 'US000001-x', base: 'master',
    commands: {
      test: { command: 'npm test', exitCode: 0, timedOut: false, ok: true },
      build: { command: 'npm run build', exitCode: 0, timedOut: false, ok: true },
    },
    acceptance: parseAcceptance(acceptDoc),
    generatedAt: '2026-11-30T10:00:00',
  });
  assert.equal(report.result, 'pass');
  assert.deepEqual(failed, []);
  assert.equal(report.generatedAt, '2026-11-30T10:00:00');
});

test('us-verify：任一条命令或验收项失败 → fail 并带原因', () => {
  const acceptance = parseAcceptance(acceptDoc);
  acceptance[0].status = 'fail';
  const { report, failed } = buildVerifyReport({
    us: 'US000001-x', base: 'master',
    commands: { build: { command: 'npm run build', exitCode: 2, timedOut: false, ok: false } },
    acceptance,
    generatedAt: '2026-11-30T10:00:00',
  });
  assert.equal(report.result, 'fail');
  assert.ok(failed.some((x) => x.startsWith('build')));
  assert.ok(failed.includes('A1: fail'));
  assert.match(report.error, /build/);
});

test('us-verify：evaluateVerify 校验状态枚举', () => {
  const { result } = evaluateVerify({ commands: {}, acceptance: [{ id: 'A1', status: 'pass' }] });
  assert.equal(result, 'pass');
});

test('us-verify：Markdown 渲染包含结论、命令、验收项与改动文件', () => {
  const { report } = buildVerifyReport({
    us: 'US000001-x', base: 'master', branch: 'feature/z', commit: 'a'.repeat(40),
    changedFiles: ['server/a.js'],
    commands: { build: { command: 'b', exitCode: 0, timedOut: false, ok: true } },
    acceptance: parseAcceptance(acceptDoc),
    generatedAt: '2026-11-30T10:00:00',
  });
  const md = renderVerifyMarkdown(report);
  assert.match(md, /# Self-verification report/);
  assert.match(md, /- Result: pass/);
  assert.match(md, /\| build \| 0 \| no \| PASS \|/);
  assert.match(md, /\| A1 \|/);
  assert.match(md, /server\/a\.js/);
});

test('us-verify：写入运行目录，可再定位；指定 us 只返回该方案', () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'df-us-verify-'));
  try {
    const logDir = path.join(root, 'run', 'us', 'US000001-x');
    const { report } = buildVerifyReport({ us: 'US000001-x', base: 'master', commands: {}, acceptance: [] });
    const w = writeVerifyReport({ report, logDir, solutionDir: '', us: 'US000001-x' });
    assert.ok(fs.existsSync(w.jsonPath));
    assert.ok(fs.existsSync(w.mdPath));

    const found = locateVerifyReport(path.join(root, 'run'), 'US000001-x');
    assert.equal(found.jsonPath, w.jsonPath);
    assert.equal(found.mdPath, w.mdPath);

    const none = locateVerifyReport(path.join(root, 'run'), 'US999999-y');
    assert.equal(none, null);
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test('us-verify：方案目录可写时同步归档', () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'df-us-verify-'));
  try {
    const us = 'F0001-x/US000002-y';
    const solutionDir = path.join(root, 'solution');
    fs.mkdirSync(path.join(solutionDir, us), { recursive: true });
    const logDir = path.join(root, 'run', 'us', us);
    const { report } = buildVerifyReport({ us, base: 'master', commands: {}, acceptance: [] });
    const w = writeVerifyReport({ report, logDir, solutionDir, us });
    assert.equal(w.archived, true);
    assert.ok(fs.existsSync(path.join(solutionDir, us, 'verify-report.json')));
    assert.ok(fs.existsSync(path.join(solutionDir, us, 'verify-report.md')));
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test('us-verify：方案目录外（us 含 ..）不归档', () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'df-us-verify-'));
  try {
    const solutionDir = path.join(root, 'solution');
    fs.mkdirSync(solutionDir);
    const { report } = buildVerifyReport({ us: '../escape', base: 'master', commands: {}, acceptance: [] });
    const w = writeVerifyReport({ report, logDir: path.join(root, 'run'), solutionDir, us: '../escape' });
    assert.equal(w.archived, false);
    assert.equal(fs.existsSync(path.join(root, 'escape', 'verify-report.json')), false);
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});
