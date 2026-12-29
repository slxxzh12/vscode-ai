import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createUsConfigStore } from '../pipeline/us-config.js';

function tmpFile() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'df-us-config-'));
  return path.join(dir, 'config.json');
}

test('us-config：文件不存在时默认关闭自动开发与监控、默认自动合并', () => {
  const store = createUsConfigStore({ file: tmpFile() });
  assert.deepEqual(store.read(), { autoDev: false, autoMerge: true, watch: false, reviewMonitor: false, baseBranch: 'master', gitProvider: 'auto', detectStartDate: '', agent: '', workflow: '开发工作流', deliveryFrom: '提交代码', gateCheck: false });
});

test('us-config：写配置按布尔值', () => {
  const file = tmpFile();
  const store = createUsConfigStore({ file });
  store.write({ autoDev: true, autoMerge: true, watch: true });
  assert.deepEqual(store.read(), { autoDev: true, autoMerge: true, watch: true, reviewMonitor: false, baseBranch: 'master', gitProvider: 'auto', detectStartDate: '', agent: '', workflow: '开发工作流', deliveryFrom: '提交代码', gateCheck: false });
  store.write({ autoDev: 'yes', autoMerge: 1 });
  assert.deepEqual(store.read(), { autoDev: false, autoMerge: false, watch: false, reviewMonitor: false, baseBranch: 'master', gitProvider: 'auto', detectStartDate: '', agent: '', workflow: '开发工作流', deliveryFrom: '提交代码', gateCheck: false });
});

test('us-config：目标分支默认 master，可自定义且去空白', () => {
  const store = createUsConfigStore({ file: tmpFile() });
  assert.equal(store.read().baseBranch, 'master');
  store.write({ autoDev: true, baseBranch: '  release  ' });
  assert.equal(store.read().baseBranch, 'release');
  store.write({ autoDev: true, baseBranch: '   ' });
  assert.equal(store.read().baseBranch, 'master');
});

test('us-config：gitProvider 可配置，非法值回退 auto', () => {
  const store = createUsConfigStore({ file: tmpFile() });
  assert.equal(store.read().gitProvider, 'auto');
  store.write({ gitProvider: '  Workflow  ' });
  assert.equal(store.read().gitProvider, 'workflow');
  store.write({ gitProvider: 'github' });
  assert.equal(store.read().gitProvider, 'github');
  store.write({ gitProvider: 'unknown-host' });
  assert.equal(store.read().gitProvider, 'auto');
});

test('us-config：watch 依赖 autoDev，自动开发关闭时监控也关闭', () => {
  const store = createUsConfigStore({ file: tmpFile() });
  store.write({ autoDev: false, watch: true });
  assert.equal(store.read().watch, false);
  store.write({ autoDev: true, watch: true });
  assert.equal(store.read().watch, true);
});

test('us-config：代码生成 agent 默认留空，可配置（如 gitee_developer）且去空白', () => {
  const store = createUsConfigStore({ file: tmpFile() });
  assert.equal(store.read().agent, '');
  store.write({ autoDev: true, agent: '  gitee_developer  ' });
  assert.equal(store.read().agent, 'gitee_developer');
  store.write({ autoDev: true, agent: '   ' });
  assert.equal(store.read().agent, '');
});

test('us-config：detectStartDate 归一化 YYYY-MM-DD/YYYYMMDD，非法回空', () => {
  const store = createUsConfigStore({ file: tmpFile() });
  assert.equal(store.read().detectStartDate, '');
  store.write({ detectStartDate: '20261216' });
  assert.equal(store.read().detectStartDate, '2026-12-16');
  store.write({ detectStartDate: '2026-12-16' });
  assert.equal(store.read().detectStartDate, '2026-12-16');
  store.write({ detectStartDate: '2026-12-28 10:30:26' });
  assert.equal(store.read().detectStartDate, '2026-12-28 10:30:26');
  store.write({ detectStartDate: '2026-12-28 9:5' });
  assert.equal(store.read().detectStartDate, '2026-12-28 09:05:00');
  store.write({ detectStartDate: '2026-12-28 25:00:00' });
  assert.equal(store.read().detectStartDate, '');
  store.write({ detectStartDate: '2026-02-30' });
  assert.equal(store.read().detectStartDate, '');
  store.write({ detectStartDate: 'not-a-date' });
  assert.equal(store.read().detectStartDate, '');
});

test('us-config：reviewMonitor 独立布尔开关（不依赖 autoDev）', () => {
  const store = createUsConfigStore({ file: tmpFile() });
  assert.equal(store.read().reviewMonitor, false);
  store.write({ autoDev: false, reviewMonitor: true });
  assert.equal(store.read().reviewMonitor, true);
  assert.equal(store.read().watch, false);
  store.write({ autoDev: true, reviewMonitor: 'yes' });
  assert.equal(store.read().reviewMonitor, false);
});

test('us-config：损坏文件回退默认值', () => {
  const file = tmpFile();
  fs.writeFileSync(file, '{bad', 'utf8');
  const store = createUsConfigStore({ file, logger: { warn() {} } });
  assert.deepEqual(store.read(), { autoDev: false, autoMerge: true, watch: false, reviewMonitor: false, baseBranch: 'master', gitProvider: 'auto', detectStartDate: '', agent: '', workflow: '开发工作流', deliveryFrom: '提交代码', gateCheck: false });
});
