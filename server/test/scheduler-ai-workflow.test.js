import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createAiWorkflow, pruneAiWorkflows, AI_WORKFLOW_DIR } from '../scheduler/ai-workflow.js';

test('createAiWorkflow：把提示词写成工作流文件', () => {
  const data = fs.mkdtempSync(path.join(os.tmpdir(), 'aiwf-'));
  const r = createAiWorkflow({ dataDir: data, prompt: '写一个冒泡排序', workDir: data, now: () => 1700000000000 });
  assert.ok(r.dir, r.error);
  assert.ok(r.dir.startsWith(path.join(data, AI_WORKFLOW_DIR)));
  const file = path.join(r.dir, '100_提示词.md');
  assert.ok(fs.existsSync(file));
  assert.equal(fs.readFileSync(file, 'utf8').trim(), '写一个冒泡排序');
  const hintFile = path.join(r.dir, '000_系统提示词.md');
  assert.ok(fs.existsSync(hintFile), '必须写入工作流目录系统提示词');
  const hint = fs.readFileSync(hintFile, 'utf8');
  assert.ok(hint.includes(r.dir));
  assert.ok(hint.includes(data));
});

test('pruneAiWorkflows：删除超期目录，保留新目录', () => {
  const data = fs.mkdtempSync(path.join(os.tmpdir(), 'aiwf-prune-'));
  const nowMs = 1800000000000;
  const oldR = createAiWorkflow({ dataDir: data, prompt: 'old', now: () => nowMs });
  const newR = createAiWorkflow({ dataDir: data, prompt: 'new', now: () => nowMs });
  const oldTime = new Date(nowMs - 31 * 24 * 60 * 60 * 1000);
  const newTime = new Date(nowMs - 1 * 24 * 60 * 60 * 1000);
  fs.utimesSync(oldR.dir, oldTime, oldTime);
  fs.utimesSync(newR.dir, newTime, newTime);
  const r = pruneAiWorkflows({ dataDir: data, maxAgeDays: 30, now: () => nowMs });
  assert.equal(r.removed, 1);
  assert.ok(!fs.existsSync(oldR.dir));
  assert.ok(fs.existsSync(newR.dir));
});
