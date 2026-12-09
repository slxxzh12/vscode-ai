import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { createWorkflowStore } from '../workflow-store.js';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..');
const SEED = path.join(ROOT, '.opencode', 'workflows');

function seedWorkflows() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'df-wfseed-'));
  const store = createWorkflowStore({ dir, seedDir: SEED, logger: { warn() {} } });
  return store.readAll();
}

test('seed 配置：工作流默认顺序 需求 > 常用 > 开发 > 测试 > 文档', () => {
  const workflows = seedWorkflows();
  assert.deepEqual(workflows.map((w) => w.label), ['需求工作流', '常用工作流', '开发工作流', '测试工作流', '文档工作流']);
});

test('seed 配置：需求工作流首阶段为「需求与方案」', () => {
  const dev = seedWorkflows().find((w) => w.label === '需求工作流');
  assert.ok(dev, '缺少需求工作流');
  const first = dev.stages[0];
  assert.equal(first.label, '需求与方案');
  assert.equal(first.group, '');
  assert.equal(first.prompts.length, 1);
  for (const token of ['基础环境检查', 'knowledge', 'memory', 'version', 'AGENTS.md']) {
    assert.ok(first.prompts[0].includes(token), `提示词缺少 ${token}`);
  }
});

test('seed 配置：开发工作流按编码→审查→测试→推送→构建→定位排序', () => {
  const dev = seedWorkflows().find((w) => w.label === '开发工作流');
  assert.ok(dev, '缺少开发工作流');
  assert.deepEqual(dev.stages.map((s) => s.label), ['编码实现', '代码审查与优化', '测试验证', 'Push与合并', '构建发布', '问题定位']);
  assert.ok(dev.stages.find((s) => s.label === '构建发布').prompts[0].includes('打包 release'));
  assert.ok(dev.stages.find((s) => s.label === 'Push与合并').prompts[0].includes('push代码到当前分支'));
});

function assertPushMergePrompts(prompts) {
  const expected = ['push代码到当前分支', 'update 当前分支代码', 'update Master分支代码'];
  const text = prompts.join('\n');
  expected.forEach((p) => assert.ok(text.includes(p), `提示词缺少 ${p}`));
}

test('seed 配置：Push与合并阶段包含 update/push 提示词', () => {
  const dev = seedWorkflows().find((w) => w.label === '开发工作流');
  assert.ok(dev, '缺少开发工作流');
  const stage = dev.stages.find((s) => s.label === 'Push与合并');
  assert.ok(stage, '缺少 Push与合并阶段');
  assertPushMergePrompts(stage.prompts);
});

test('overwriteAllFromSeed：同名覆盖、补齐包内工作流、保留本地额外工作流', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'df-wfall-'));
  const store = createWorkflowStore({ dir, seedDir: SEED, logger: { warn() {} } });
  const wf = store.readAll().find((w) => w.label === '开发工作流');
  assert.ok(wf, '缺少开发工作流');
  const pushStage = wf.stages.find((s) => s.label === 'Push与合并');
  const stageFile = path.join(dir, wf.id, pushStage.id);
  fs.writeFileSync(stageFile, '本地改动\n', 'utf8');
  const extra = path.join(dir, '999_本地额外');
  fs.mkdirSync(extra, { recursive: true });
  fs.writeFileSync(path.join(extra, '100_技能.md'), 'local\n', 'utf8');
  const r = store.overwriteAllFromSeed();
  assert.ok(r.overwritten >= 1);
  const after = store.readAll();
  const stage = after.find((w) => w.label === '开发工作流').stages.find((s) => s.label === 'Push与合并');
  assertPushMergePrompts(stage.prompts);
  assert.ok(after.some((w) => w.label === '本地额外'), '本地额外工作流应保留');
});

test('restoreFromSeed：用默认内容覆盖本地工作流并保留本地文件夹名', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'df-wfrestore-'));
  const store = createWorkflowStore({ dir, seedDir: SEED, logger: { warn() {} } });
  const wf = store.readAll().find((w) => w.label === '开发工作流');
  assert.ok(wf, '缺少开发工作流');
  const pushStage = wf.stages.find((s) => s.label === 'Push与合并');
  const localFile = path.join(dir, wf.id, pushStage.id);
  fs.writeFileSync(localFile, '本地改动\n', 'utf8');
  const restored = store.restoreFromSeed(wf.id);
  assert.equal(restored.label, '开发工作流');
  const after = store.readAll().find((w) => w.label === '开发工作流');
  const stage = after.stages.find((s) => s.label === 'Push与合并');
  assertPushMergePrompts(stage.prompts);
});
