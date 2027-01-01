import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { parseUsDate, startDateDigits, hasDoneSuccess, listSolutionDirs, selectScanTargets, isAutoRetryableFailure, MAX_AUTO_ATTEMPTS, AUTO_RETRY_COOLDOWN_MS } from '../workflow-pipeline/detect.js';

function tmp(prefix) { return fs.mkdtempSync(path.join(os.tmpdir(), prefix)); }

test('parseUsDate：解析 US 目录名日期（含旧 YYYY 年份、非法名）', () => {
  assert.equal(parseUsDate('F0001-特性/US000002-20261216-方案'), '20261216');
  assert.equal(parseUsDate('US000003-20261217-方案'), '20261217');
  assert.equal(parseUsDate('US000004-2026-旧方案'), '20260101');
  assert.equal(parseUsDate('US000005-20261340-非法日期'), '');
  assert.equal(parseUsDate('not-a-us'), '');
});

test('startDateDigits：YYYY-MM-DD / YYYYMMDD 归一化为数字，非法为空', () => {
  assert.equal(startDateDigits('2026-12-16'), '20261216');
  assert.equal(startDateDigits('20261216'), '20261216');
  assert.equal(startDateDigits('2026-12-28 10:30:26'), '20261228');
  assert.equal(startDateDigits('2026-12-28T10:30:26'), '20261228');
  assert.equal(startDateDigits('2026-02-30'), '');
  assert.equal(startDateDigits(''), '');
});

test('hasDoneSuccess：仅 void.done 含 status=success 行才算完成', () => {
  const d = tmp('wp-scan-done-');
  assert.equal(hasDoneSuccess(d), false);
  fs.writeFileSync(path.join(d, 'void.done'), 'us=US1\nstatus=failed\n', 'utf8');
  assert.equal(hasDoneSuccess(d), false);
  fs.writeFileSync(path.join(d, 'void.done'), 'us=US1\nstatus=success\n', 'utf8');
  assert.equal(hasDoneSuccess(d), true);
  fs.writeFileSync(path.join(d, 'void.done'), 'status = SUCCESS\n', 'utf8');
  assert.equal(hasDoneSuccess(d), true);
});

test('listSolutionDirs / selectScanTargets：日期过滤、完成标记与 state 跳过', () => {
  const root = tmp('wp-scan-');
  const mk = (rel) => fs.mkdirSync(path.join(root, rel), { recursive: true });
  mk('F0001-特性/US000001-20260101-旧方案');
  mk('F0001-特性/US000002-20261216-当天方案');
  mk('US000003-20261217-独立失败标记');
  fs.writeFileSync(path.join(root, 'US000003-20261217-独立失败标记', 'void.done'), 'status=failed\n', 'utf8');
  mk('US000004-20261217-已完成');
  fs.writeFileSync(path.join(root, 'US000004-20261217-已完成', 'void.done'), 'status=success\n', 'utf8');
  mk('US000005-20261217-排队中');
  mk('US000006-20261217-已失败');
  mk('US000007-20261217-运行中');
  mk('US000008-20261217-已成功无标记');
  mk('US000010-20261217-合并监控中');
  fs.writeFileSync(path.join(root, 'US000010-20261217-合并监控中', 'void.doing'), 'prUrl=https://gitee.com/o/r/pulls/1\n', 'utf8');
  mk('US000009-2026-旧年份');

  assert.deepEqual(listSolutionDirs(root), [
    'F0001-特性/US000001-20260101-旧方案',
    'F0001-特性/US000002-20261216-当天方案',
    'US000003-20261217-独立失败标记',
    'US000004-20261217-已完成',
    'US000005-20261217-排队中',
    'US000006-20261217-已失败',
    'US000007-20261217-运行中',
    'US000008-20261217-已成功无标记',
    'US000009-2026-旧年份',
    'US000010-20261217-合并监控中',
  ]);

  const stateItems = {
    'US000005-20261217-排队中': { status: 'pending' },
    'US000006-20261217-已失败': { status: 'failed', attempts: 1, error: 'ai-failed', finishedAt: 1000 },
    'US000007-20261217-运行中': { status: 'running' },
    'US000008-20261217-已成功无标记': { status: 'success' },
  };
  const now = 1000 + AUTO_RETRY_COOLDOWN_MS + 1;
  assert.deepEqual(selectScanTargets({ solutionDir: root, startDate: '2026-12-16', stateItems, now }), [
    'F0001-特性/US000002-20261216-当天方案',
    'US000003-20261217-独立失败标记',
    'US000006-20261217-已失败',
    'US000008-20261217-已成功无标记',
  ]);
  assert.deepEqual(selectScanTargets({ solutionDir: root, startDate: '2026-12-17', stateItems, now }), [
    'US000003-20261217-独立失败标记',
    'US000006-20261217-已失败',
    'US000008-20261217-已成功无标记',
  ]);
  assert.deepEqual(selectScanTargets({ solutionDir: root, startDate: '', stateItems, now }), []);
  assert.deepEqual(selectScanTargets({ solutionDir: path.join(root, 'missing'), startDate: '2026-12-16', stateItems, now }), []);
});

test('selectScanTargets：带时分秒的开始时间按方案实际更新时间精确过滤', () => {
  const root = tmp('wp-scan-ts-');
  const mk = (rel, ms) => {
    const d = path.join(root, rel);
    fs.mkdirSync(d, { recursive: true });
    const f = path.join(d, 'a.md');
    fs.writeFileSync(f, 'x', 'utf8');
    const sec = ms / 1000;
    fs.utimesSync(f, sec, sec);
    fs.utimesSync(d, sec, sec);
  };
  const early = new Date(2026, 11, 28, 9, 0, 0, 0).getTime();
  const late = new Date(2026, 11, 28, 11, 0, 0, 0).getTime();
  mk('US000001-20261228-早方案', early);
  mk('US000002-20261201-晚更新方案', late);
  const hit = selectScanTargets({ solutionDir: root, startDate: '2026-12-28 10:30:26', stateItems: {}, now: Date.now() });
  assert.deepEqual(hit, ['US000002-20261201-晚更新方案']);
  const hit2 = selectScanTargets({ solutionDir: root, startDate: '2026-12-28 08:00:00', stateItems: {}, now: Date.now() });
  assert.deepEqual(hit2, ['US000001-20261228-早方案', 'US000002-20261201-晚更新方案']);
});

test('selectScanTargets：markSkipped 时给早于检测开始时间的方案写 void.done 跳过标记', () => {
  const root = tmp('wp-scan-skip-');
  const oldUs = 'US000001-20261201-旧方案';
  const newUs = 'US000002-20261217-新方案';
  fs.mkdirSync(path.join(root, oldUs), { recursive: true });
  fs.mkdirSync(path.join(root, newUs), { recursive: true });
  fs.writeFileSync(path.join(root, oldUs, '方案设计.md'), 'old', 'utf8');
  fs.writeFileSync(path.join(root, newUs, '方案设计.md'), 'new', 'utf8');
  assert.deepEqual(selectScanTargets({ solutionDir: root, startDate: '2026-12-16', stateItems: {}, markSkipped: true }), [newUs]);
  const doneFile = path.join(root, oldUs, 'void.done');
  assert.ok(fs.existsSync(doneFile), '可跳过的旧方案应写 void.done');
  const txt = fs.readFileSync(doneFile, 'utf8');
  assert.match(txt, /status=success/);
  assert.match(txt, /skipped=true/);
  assert.match(txt, /reason=before-detect-start/);
  assert.equal(fs.existsSync(path.join(root, newUs, 'void.done')), false, '新方案不应被标记跳过');
  assert.deepEqual(selectScanTargets({ solutionDir: root, startDate: '2026-12-16', stateItems: {}, markSkipped: true }), [newUs]);
});

test('selectScanTargets：已完成方案在方案仓更新后再次成为生成目标', () => {
  const root = tmp('wp-scan-updated-');
  const us = 'US000001-20261217-方案';
  const usDir = path.join(root, us);
  fs.mkdirSync(usDir, { recursive: true });
  const planFile = path.join(usDir, '01-需求分析.md');
  const doneFile = path.join(usDir, 'void.done');
  const t1 = new Date('2026-12-17T10:00:00Z').getTime();
  const t2 = new Date('2026-12-17T12:00:00Z').getTime();
  fs.writeFileSync(planFile, 'v1', 'utf8');
  fs.writeFileSync(doneFile, `status=success\nupdatedAt=${new Date(t2).toISOString()}\n`, 'utf8');
  fs.utimesSync(planFile, t1 / 1000, t1 / 1000);
  fs.utimesSync(usDir, t1 / 1000, t1 / 1000);
  fs.utimesSync(doneFile, t2 / 1000, t2 / 1000);
  assert.deepEqual(selectScanTargets({ solutionDir: root, startDate: '2026-12-17', stateItems: {} }), []);
  fs.utimesSync(planFile, (t2 + 10000) / 1000, (t2 + 10000) / 1000);
  assert.deepEqual(selectScanTargets({ solutionDir: root, startDate: '2026-12-17', stateItems: {} }), [us]);
});

test('失败自动重试：尝试上限、冷却期、门禁阻塞不自动重试', () => {
  const failed = { status: 'failed', attempts: 1, error: 'ai-failed', finishedAt: 1000 };
  assert.equal(isAutoRetryableFailure(failed, 1000 + AUTO_RETRY_COOLDOWN_MS + 1), true);
  assert.equal(isAutoRetryableFailure(failed, 1000 + AUTO_RETRY_COOLDOWN_MS - 1), false);
  assert.equal(isAutoRetryableFailure({ ...failed, attempts: MAX_AUTO_ATTEMPTS }, 1000 + AUTO_RETRY_COOLDOWN_MS + 1), false);
  assert.equal(isAutoRetryableFailure({ ...failed, gateBlocked: true }, 1000 + AUTO_RETRY_COOLDOWN_MS + 1), false);
  assert.equal(isAutoRetryableFailure({ ...failed, error: 'doc-gate:gate_hash_mismatch' }, 1000 + AUTO_RETRY_COOLDOWN_MS + 1), false);
  assert.equal(isAutoRetryableFailure({ status: 'pending' }, 9999999), false);
});
