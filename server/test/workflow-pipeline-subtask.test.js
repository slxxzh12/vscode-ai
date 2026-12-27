import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createSubtaskWorkflow, pruneSubtasks, safeUs, findCodegenWorkflow } from '../workflow-pipeline/subtask.js';

function mkSource() {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'sub-src-'));
  const src = path.join(root, '300_代码生成工作流');
  fs.mkdirSync(src, { recursive: true });
  for (const name of ['100_读取需求与方案.md', '200_编码实现.md', '300_自验证.md', '400_提交代码.md', '500_Push分支.md', '600_创建合并.md']) {
    fs.writeFileSync(path.join(src, name), `# ${name}\n`);
  }
  return src;
}

test('createSubtaskWorkflow：复制全部步骤、替换 100 为任务提示词', () => {
  const src = mkSource();
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'sub-root-'));
  const docsDir = path.join(root, 'docs', 'version');
  const codeDir = path.join(root, 'code');
  const r = createSubtaskWorkflow({
    subtaskRoot: root, sourceWorkflowDir: src, repoId: 'repo_a',
    us: 'F0099-x/US999001-y', docsDir, codeDir, base: 'master',
    now: () => 1700000000000,
  });
  assert.ok(r.dir, r.error);
  const files = fs.readdirSync(r.dir).sort();
  assert.ok(files.includes('100_任务提示词.md'));
  assert.ok(files.includes('000_系统提示词.md'), '子工作流必须带 000_ 系统提示词');
  assert.ok(fs.readFileSync(path.join(r.dir, '000_系统提示词.md'), 'utf8').includes(codeDir));
  assert.ok(!files.some((f) => f.startsWith('100_读取')));
  for (const name of ['200_编码实现.md', '300_自验证.md', '400_提交代码.md', '500_Push分支.md', '600_创建合并.md']) {
    assert.ok(files.includes(name), name);
  }
  const text = fs.readFileSync(path.join(r.dir, '100_任务提示词.md'), 'utf8');
  assert.match(text, /方案目录/);
  assert.ok(text.includes('F0099-x/US999001-y'));
  assert.ok(text.includes(docsDir.replace(/\\/g, '/')));
  assert.ok(text.includes(codeDir.replace(/\\/g, '/')));
  assert.match(r.workflowId, /^\d{8}_\d{6}_[0-9a-f]{6}$/);
});

test('createSubtaskWorkflow：任务提示词包含开发自验证文档、退出条件与验证截图目录', () => {
  const src = mkSource();
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'sub-verify-'));
  const docsDir = path.join(root, 'docs', 'version');
  const codeDir = path.join(root, 'code');
  fs.mkdirSync(docsDir, { recursive: true });
  const verifyDir = path.join(root, 'docs', 'verify');
  fs.mkdirSync(verifyDir, { recursive: true });
  fs.writeFileSync(path.join(verifyDir, '01-启动与验证.md'), '# 验证\n');
  const r = createSubtaskWorkflow({
    subtaskRoot: root, sourceWorkflowDir: src, repoId: 'repo_a',
    us: 'US000001-verify', docsDir, codeDir, base: 'master',
    verifyDir, verifyDocs: ['01-启动与验证.md'],
  });
  assert.ok(r.dir, r.error);
  const text = fs.readFileSync(path.join(r.dir, '100_任务提示词.md'), 'utf8');
  assert.ok(text.includes(verifyDir.replace(/\\/g, '/')));
  assert.ok(text.includes('01-启动与验证.md'));
  assert.ok(text.includes('退出条件'));
  assert.ok(text.includes(path.join(codeDir, '.devflow', 'verify', 'US000001-verify').replace(/\\/g, '/')));
});

test('safeUs：把 / 转成 _', () => {
  assert.equal(safeUs('F0001-a/US000002-b'), 'F0001-a_US000002-b');
});

test('pruneSubtasks：删除早于 maxAgeDays 的快照，保留新的', () => {
  const src = mkSource();
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'sub-prune-'));
  const docsDir = path.join(root, 'docs', 'version');
  const codeDir = path.join(root, 'code');
  const nowMs = 1800000000000;
  const oldR = createSubtaskWorkflow({ subtaskRoot: root, sourceWorkflowDir: src, repoId: 'repo_a', us: 'US000001-old', docsDir, codeDir, now: () => nowMs });
  const newR = createSubtaskWorkflow({ subtaskRoot: root, sourceWorkflowDir: src, repoId: 'repo_a', us: 'US000002-new', docsDir, codeDir, now: () => nowMs });
  const oldTime = new Date(nowMs - 31 * 24 * 60 * 60 * 1000);
  const newTime = new Date(nowMs - 1 * 24 * 60 * 60 * 1000);
  fs.utimesSync(oldR.dir, oldTime, oldTime);
  fs.utimesSync(newR.dir, newTime, newTime);
  const res = pruneSubtasks({ subtaskRoot: root, maxAgeDays: 30, now: () => nowMs });
  assert.equal(res.removed, 1);
  assert.ok(!fs.existsSync(oldR.dir));
  assert.ok(fs.existsSync(newR.dir));
});

test('findCodegenWorkflow：优先顶层，其次二级嵌套', () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'sub-find-'));
  assert.equal(findCodegenWorkflow(root), null);
  const nested = path.join(root, '200_开发工作流', '300_代码生成工作流');
  fs.mkdirSync(nested, { recursive: true });
  const r1 = findCodegenWorkflow(root);
  assert.equal(r1.dir, nested);
  assert.equal(r1.parentDir, path.join(root, '200_开发工作流'));
  assert.equal(r1.name, '300_代码生成工作流');
  const top = path.join(root, '300_代码生成工作流');
  fs.mkdirSync(top, { recursive: true });
  const r2 = findCodegenWorkflow(root);
  assert.equal(r2.dir, top);
  assert.equal(r2.parentDir, root);
});
