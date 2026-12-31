import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createWorkflowStore } from '../workflow-store.js';
import { localWorkflowDir, localWorkflowDirs, readLocalWorkflows, mergeLocalWorkflows, resolveWorkflowsByPriority, resolveWorkflowSource } from '../workflow-local.js';

function tmp() { return fs.mkdtempSync(path.join(os.tmpdir(), 'df-wflocal-')); }

function makeWorkflow(dir, id, label, prompts = ['p']) {
  const store = createWorkflowStore({ dir });
  store.writeAll([{ id, label, stages: [{ id: 's', label: 'S', group: 'G', prompts }] }]);
}

test('localWorkflowDir 拼接 <目录>/.opencode/workflows', () => {
  assert.equal(localWorkflowDir(path.join('a', 'b')), path.join('a', 'b', '.opencode', 'workflows'));
  assert.equal(localWorkflowDir(''), '');
});

test('localWorkflowDirs 覆盖 .opencode 与 .void 两处，.opencode 在前', () => {
  const base = path.join('a', 'b');
  assert.deepEqual(localWorkflowDirs(base), [
    path.join(base, '.opencode', 'workflows'),
    path.join(base, '.void', 'workflows'),
  ]);
  assert.deepEqual(localWorkflowDirs(''), []);
});

test('readLocalWorkflows 同时读 .opencode/.void，同名时 .opencode 优先', () => {
  const base = tmp();
  const oc = path.join(base, '.opencode', 'workflows');
  const vd = path.join(base, '.void', 'workflows');
  makeWorkflow(oc, '100_A', 'A', ['from-opencode']);
  createWorkflowStore({ dir: vd }).writeAll([
    { id: '200_B', label: 'B', stages: [{ id: 's', label: 'S', group: 'G', prompts: ['from-void'] }] },
    { id: '300_A', label: 'A', stages: [{ id: 's', label: 'S', group: 'G', prompts: ['from-void-old'] }] },
  ]);
  const out = readLocalWorkflows(localWorkflowDirs(base));
  assert.deepEqual(out.map((w) => w.label).sort(), ['A', 'B']);
  assert.deepEqual(out.find((w) => w.label === 'A').stages[0].prompts, ['from-opencode']);
});

test('readLocalWorkflows 按目录顺序读取并按 label 去重', () => {
  const a = path.join(tmp(), '.void', 'workflows');
  const b = path.join(tmp(), '.void', 'workflows');
  makeWorkflow(a, '100_A', 'A', ['from-a']);
  makeWorkflow(b, '200_B', 'B', ['from-b']);
  const merged = tmp();
  makeWorkflow(merged, '300_C', 'A', ['from-c']);
  const out = readLocalWorkflows([a, b, merged, path.join(tmp(), 'missing')]);
  assert.deepEqual(out.map((w) => w.label), ['A', 'B']);
  assert.deepEqual(out.find((w) => w.label === 'A').stages[0].prompts, ['from-a'], '先出现的目录优先');
});

test('readLocalWorkflows 支持直接传入单个工作流目录（源路径不拷贝）', () => {
  const wfDir = path.join(tmp(), 'zh-CN', '100_系统清理');
  fs.mkdirSync(wfDir, { recursive: true });
  fs.writeFileSync(path.join(wfDir, '100_磁盘清理分析.md'), '清理提示词\n', 'utf8');
  fs.writeFileSync(path.join(wfDir, '.workflow.json'), JSON.stringify({ diskClean: true }), 'utf8');
  const out = readLocalWorkflows([wfDir], null, { language: 'zh-CN' });
  assert.equal(out.length, 1);
  assert.equal(out[0].id, '100_系统清理');
  assert.equal(out[0].dir, wfDir);
  assert.deepEqual(out[0].stages[0].prompts, ['清理提示词']);
});

test('mergeLocalWorkflows 旧名默认工作流与本地新名视为同一个', () => {
  const baseDir = tmp();
  const baseRoot = path.join(baseDir, 'zh-CN', '500_文档仓初始化工作流');
  fs.mkdirSync(baseRoot, { recursive: true });
  fs.writeFileSync(path.join(baseRoot, '100_任务提示词.md'), 'old-base\n', 'utf8');
  const base = createWorkflowStore({ dir: baseDir }).readAll({ language: 'zh-CN' });

  const local = path.join(tmp(), '.opencode', 'workflows');
  const localRoot = path.join(local, 'zh-CN', '500_cmo-文档初始化');
  fs.mkdirSync(localRoot, { recursive: true });
  fs.writeFileSync(path.join(localRoot, '100_任务.md'), 'new-local\n', 'utf8');

  const out = mergeLocalWorkflows(base, [local], null, { language: 'zh-CN' });
  assert.equal(out.filter((w) => w.label === 'cmo-文档初始化').length, 1);
  assert.equal(out.find((w) => w.label === 'cmo-文档初始化').stages[0].prompts[0], 'new-local');
});

test('mergeLocalWorkflows 本地排最前，同名覆盖，默认仍保留', () => {
  const baseDir = tmp();
  createWorkflowStore({ dir: baseDir }).writeAll([
    { id: '100_Dev', label: '开发工作流', stages: [{ id: 's', label: 'S', group: 'G', prompts: ['base-dev'] }] },
    { id: '200_Doc', label: '文档工作流', stages: [{ id: 's', label: 'S', group: 'G', prompts: ['base-doc'] }] },
  ]);
  const base = createWorkflowStore({ dir: baseDir }).readAll();

  const local = path.join(tmp(), '.void', 'workflows');
  createWorkflowStore({ dir: local }).writeAll([
    { id: '100_Dev', label: '开发工作流', stages: [{ id: 's', label: 'S', group: 'G', prompts: ['local-dev'] }] },
    { id: '300_Common', label: '常用工作流', stages: [{ id: 's', label: 'S', group: 'G', prompts: ['local-common'] }] },
  ]);

  const out = mergeLocalWorkflows(base, [local]);
  assert.deepEqual(out.map((w) => w.label), ['开发工作流', '常用工作流', '文档工作流']);
  assert.deepEqual(out.find((w) => w.label === '开发工作流').stages[0].prompts, ['local-dev']);
  assert.equal(out.find((w) => w.label === '开发工作流').id, base.find((w) => w.label === '开发工作流').id, '同名保留默认 id');
});

test('没有本地工作流时原样返回默认列表', () => {
  const base = [{ id: 'x', label: 'X', stages: [] }];
  assert.equal(mergeLocalWorkflows(base, [path.join(tmp(), 'none')]), base);
});

test('resolveWorkflowsByPriority 同名只保留最高优先级来源，低优先级不再显示', () => {
  const project = [{ id: '100_A', label: 'A', dir: 'project', stages: [] }, { id: '200_P', label: 'P', dir: 'project', stages: [] }];
  const global = [{ id: '100_A', label: 'A', dir: 'global', stages: [] }, { id: '300_G', label: 'G', dir: 'global', stages: [] }];
  const server = [{ id: '100_A', label: 'A', dir: 'server', stages: [] }, { id: '300_G', label: 'G', dir: 'server', stages: [] }, { id: '400_S', label: 'S', dir: 'server', stages: [] }];
  const out = resolveWorkflowsByPriority([project, global, server]);
  assert.deepEqual(out.map((w) => `${w.label}:${w.dir}`), ['A:project', 'P:project', 'G:global', 'S:server']);
  assert.equal(out.length, 4);
});

test('resolveWorkflowSource：同名本地工作流按 label 命中，否则回落默认', () => {
  const local = [
    { id: '100_Local', label: '开发工作流', stages: [{ id: '100_G/100_S', label: 'S' }] },
    { id: '300_Common', label: '常用工作流', stages: [{ id: '100_G/100_S', label: 'S' }] },
  ];
  const global = [
    { id: '100_Dev', label: '开发工作流', stages: [{ id: '100_G/200_S', label: 'S' }] },
    { id: '200_Doc', label: '文档工作流', stages: [{ id: '100_G/100_S', label: 'S' }] },
  ];
  // 合并列表里同名保留默认 id，但阶段 id 来自本地 → 写本地
  assert.deepEqual(
    resolveWorkflowSource(local, global, { workflowId: '100_Dev', workflowLabel: '开发工作流', stageId: '100_G/100_S' }),
    { source: 'local', workflowId: '100_Local' },
  );
  // 本地独有 → 写本地
  assert.deepEqual(
    resolveWorkflowSource(local, global, { workflowId: '300_Common', workflowLabel: '常用工作流', stageId: '100_G/100_S' }),
    { source: 'local', workflowId: '300_Common' },
  );
  // 默认独有 → 写默认
  assert.deepEqual(
    resolveWorkflowSource(local, global, { workflowId: '200_Doc', workflowLabel: '文档工作流', stageId: '100_G/100_S' }),
    { source: 'global', workflowId: '200_Doc' },
  );
  // 都找不到 → null
  assert.equal(resolveWorkflowSource(local, global, { workflowId: 'nope', stageId: 'x' }), null);
});
