import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { createWorkflowStore } from '../workflow-store.js';
import { setLocale } from '../i18n.js';

setLocale('zh-CN');

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..');
const SEED = path.join(ROOT, '.opencode', 'workflows');
const DEV_STAGES = ['基础环境检查', '编码实现', '编译打包', '自验证', '提交代码', 'Push分支', '发起合并'];

function seedWorkflows() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'df-wfseed-'));
  const store = createWorkflowStore({ dir, seedDir: SEED, logger: { warn() {} } });
  return store.readAll({ language: 'zh-CN' });
}

test('seed 配置：工作流默认顺序 常用 > 需求 > 开发 > 问题定位 > 测试 > 文档 > 文档仓初始化', () => {
  const workflows = seedWorkflows();
  assert.deepEqual(workflows.map((w) => w.label), ['void常用工作流', '需求工作流', '开发工作流', '问题定位工作流', '测试工作流', '文档工作流', '文档初始化']);
});

test('seed 配置：开发工作流覆盖 基础环境检查→读取→编码→自验证→提交→Push→合并', () => {
  const w = seedWorkflows().find((x) => x.label === '开发工作流');
  assert.ok(w, '缺少开发工作流');
  assert.deepEqual(w.stages.map((s) => s.label), DEV_STAGES);
});

test('seed 配置：开发工作流首阶段为「基础环境检查」', () => {
  const dev = seedWorkflows().find((w) => w.label === '开发工作流');
  assert.ok(dev, '缺少开发工作流');
  const first = dev.stages[0];
  assert.equal(first.label, '基础环境检查');
  assert.equal(first.group, '');
  assert.equal(first.prompts.length, 1);
  for (const token of ['基础环境检查', 'knowledge', 'memory', 'version', 'AGENTS.md']) {
    assert.ok(first.prompts[0].includes(token), `提示词缺少 ${token}`);
  }
});

test('seed 配置：需求工作流阶段为 需求拆解→需求Review→架构评审→编写方案→方案提交门禁', () => {
  const req = seedWorkflows().find((w) => w.label === '需求工作流');
  assert.ok(req, '缺少需求工作流');
  assert.deepEqual(req.stages.map((s) => s.label), ['需求拆解', '需求Review', '架构评审', '编写方案', '方案提交门禁', 'Push方案到服务器']);
});

test('seed 配置：开发工作流包含 提交/Push/合并 阶段且提示词含 push、MR、PR', () => {
  const dev = seedWorkflows().find((w) => w.label === '开发工作流');
  assert.ok(dev, '缺少开发工作流');
  const labels = dev.stages.map((s) => s.label);
  for (const label of ['提交代码', 'Push分支', '发起合并']) {
    assert.ok(labels.includes(label), `缺少 ${label} 阶段`);
  }
  const push = dev.stages.find((s) => s.label === 'Push分支').prompts.join('\n');
  assert.ok(push.includes('push'), 'Push 阶段提示词缺少 push');
  const merge = dev.stages.find((s) => s.label === '发起合并').prompts.join('\n');
  assert.ok(merge.includes('MR') && merge.includes('PR'), '合并阶段提示词缺少 MR/PR');
});

test('seed 配置：已有语言目录时仍补齐包内新增默认工作流，且不覆盖本地已改内容', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'df-wfadd-'));
  const langRoot = path.join(dir, 'zh-CN');
  const existingWf = path.join(langRoot, '100_需求工作流');
  fs.mkdirSync(existingWf, { recursive: true });
  fs.writeFileSync(path.join(existingWf, '200_需求拆解.md'), '本地修改\n', 'utf8');
  fs.writeFileSync(path.join(dir, '.layout'), '2\n', 'utf8');
  const store = createWorkflowStore({ dir, seedDir: SEED, logger: { warn() {} } });
  assert.ok(fs.existsSync(path.join(langRoot, '500_文档初始化', '100_任务.md')), '已有 zh-CN 目录时应补入新增的初始化工作流');
  assert.equal(fs.readFileSync(path.join(existingWf, '200_需求拆解.md'), 'utf8'), '本地修改\n', '已有工作流不被覆盖');
  const list = store.readAll({ language: 'zh-CN' });
  assert.equal(list.filter((w) => w.label === '文档初始化').length, 1);
  assert.equal(list.filter((w) => w.label === '需求工作流').length, 1);
});

test('seed 配置：workflows_timer 的语言目录与 inner 分组目录都会被补齐', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'df-wftimer-'));
  const seedTimer = path.join(ROOT, '.opencode', 'workflows_timer');
  const store = createWorkflowStore({ dir, seedDir: seedTimer, logger: { warn() {} } });
  assert.ok(fs.existsSync(path.join(dir, 'inner', 'code_pipeline_scan')), '应补入 inner/code_pipeline_scan 分组工作流');
  const list = store.readAll({ language: 'zh-CN' });
  assert.ok(list.length > 0, '应补入 zh-CN 定时工作流');
});

test('默认工作流改名迁移：数据目录旧名「文档仓初始化工作流」合并为新「文档初始化」', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'df-wfrename-'));
  const langRoot = path.join(dir, 'zh-CN');
  fs.mkdirSync(path.join(langRoot, '500_文档仓初始化工作流'), { recursive: true });
  fs.writeFileSync(path.join(langRoot, '500_文档仓初始化工作流', '100_任务提示词.md'), 'old\n', 'utf8');
  fs.writeFileSync(path.join(dir, '.layout'), '2\n', 'utf8');
  const store = createWorkflowStore({ dir, seedDir: SEED, logger: { warn() {} } });
  const names = fs.readdirSync(langRoot);
  assert.equal(names.includes('500_文档仓初始化工作流'), false, '旧名目录应被移除');
  assert.ok(names.includes('500_文档初始化'), '应补回新名默认工作流');
  const list = store.readAll({ language: 'zh-CN' });
  assert.equal(list.filter((w) => w.label === '文档初始化').length, 1);
  assert.equal(list.filter((w) => w.label === '文档仓初始化工作流').length, 0);
});

test('overwriteAllFromSeed：同名覆盖、补齐包内工作流、保留本地额外工作流', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'df-wfall-'));
  const store = createWorkflowStore({ dir, seedDir: SEED, logger: { warn() {} } });
  const wf = store.readAll().find((w) => w.label === '开发工作流');
  assert.ok(wf, '缺少开发工作流');
  const pushStage = wf.stages.find((s) => s.label === 'Push分支');
  assert.ok(pushStage, '缺少 Push分支 阶段');
  const stageFile = path.join(dir, 'zh-CN', wf.id, pushStage.id);
  fs.writeFileSync(stageFile, '本地改动\n', 'utf8');
  const extra = path.join(dir, 'zh-CN', '999_本地额外');
  fs.mkdirSync(extra, { recursive: true });
  fs.writeFileSync(path.join(extra, '100_技能.md'), 'local\n', 'utf8');
  const r = store.overwriteAllFromSeed();
  assert.ok(r.overwritten >= 1);
  const after = store.readAll();
  const afterDev = after.find((w) => w.label === '开发工作流');
  assert.deepEqual(afterDev.stages.map((s) => s.label), DEV_STAGES);
  const push = afterDev.stages.find((s) => s.label === 'Push分支').prompts.join('\n');
  assert.ok(push.includes('push'), 'Push 阶段应恢复为默认内容');
  assert.ok(after.some((w) => w.label === '本地额外'), '本地额外工作流应保留');
});

test('restoreFromSeed：用默认内容覆盖本地工作流并保留本地文件夹名', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'df-wfrestore-'));
  const store = createWorkflowStore({ dir, seedDir: SEED, logger: { warn() {} } });
  const wf = store.readAll().find((w) => w.label === '开发工作流');
  assert.ok(wf, '缺少开发工作流');
  const pushStage = wf.stages.find((s) => s.label === 'Push分支');
  assert.ok(pushStage, '缺少 Push分支 阶段');
  const localFile = path.join(dir, 'zh-CN', wf.id, pushStage.id);
  fs.writeFileSync(localFile, '本地改动\n', 'utf8');
  const restored = store.restoreFromSeed(wf.id);
  assert.equal(restored.label, '开发工作流');
  const after = store.readAll().find((w) => w.label === '开发工作流');
  assert.deepEqual(after.stages.map((s) => s.label), DEV_STAGES);
  const push = after.stages.find((s) => s.label === 'Push分支').prompts.join('\n');
  assert.ok(push.includes('push'), 'Push 阶段应恢复为默认内容');
});
