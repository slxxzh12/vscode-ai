import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { syncTimerWorkflowTasks } from '../workflow-timer-sync.js';

function memStore() {
  const tasks = new Map();
  return {
    tasks,
    getTask: (id) => tasks.get(id) || null,
    ensureTask: (id, input) => {
      if (tasks.has(id)) return { task: tasks.get(id), created: false };
      const t = { id, ...input };
      tasks.set(id, t);
      return { task: t, created: true };
    },
    updateTask: (id, patch) => { const t = { ...tasks.get(id), ...patch }; tasks.set(id, t); return { task: t }; },
    listTasks: () => [...tasks.values()],
    deleteTask: (id) => { const t = tasks.get(id); tasks.delete(id); return { ok: true, task: t }; },
  };
}

function mkWorkflow(root, name, js = 'check.js') {
  const dir = path.join(root, name);
  fs.mkdirSync(dir, { recursive: true });
  fs.writeFileSync(path.join(dir, '100_检查.md'), 'check');
  if (js) fs.writeFileSync(path.join(dir, js), 'console.log(1)');
  return dir;
}

test('带 bundled .js 的 Every 工作流 → shell,noAi 任务；无变化重扫不重复更新', () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'wts-'));
  mkWorkflow(root, '200_检查【Every：15s】');
  const store = memStore();
  const r1 = syncTimerWorkflowTasks({ dir: root, store, logger: { warn() {} } });
  assert.equal(r1.created, 1);
  const t = store.listTasks()[0];
  assert.equal(t.type, 'shell');
  assert.equal(t.noAi, true);
  assert.equal(t.enabled, false);
  assert.match(t.command, /check\.js/);
  // Windows 经 powershell -Command 执行，带引号的可执行路径必须以 `&` 调用运算符开头，
  // 否则路径含中文/全角字符时会被解析成裸字符串而报 ParserError。
  if (process.platform === 'win32') assert.match(t.command, /^& "/);
  // 同一内容再次重扫：不应被算作“更新”（避免定期重扫反复触发引擎重排期）。
  const r2 = syncTimerWorkflowTasks({ dir: root, store, logger: { warn() {} } });
  assert.equal(r2.created, 0);
  assert.equal(r2.updated, 0);
});

test('removeMissing：工作流消失则对应定时任务删除，其余保留、非本模块任务不动', () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'wts-'));
  const dirA = mkWorkflow(root, '200_甲【Every：15s】');
  mkWorkflow(root, '400_乙【Every：1m】');
  const store = memStore();
  // 一条非本模块管理的任务，删除时必须保留。
  store.ensureTask('manual_1', { name: 'manual', uniqueKey: 'user:manual' });
  syncTimerWorkflowTasks({ dir: root, store, logger: { warn() {} } });
  assert.equal(store.listTasks().length, 3);

  fs.rmSync(dirA, { recursive: true, force: true });
  const r = syncTimerWorkflowTasks({ dir: root, store, logger: { warn() {} }, removeMissing: true });
  assert.equal(r.removed, 1);
  assert.equal(store.listTasks().length, 2);
  const keys = store.listTasks().map((x) => x.uniqueKey);
  assert.ok(keys.some((k) => k === 'wftimer:400_乙【Every：1m】'));
  assert.ok(keys.some((k) => k === 'user:manual'));
  assert.ok(!keys.some((k) => k === 'wftimer:200_甲【Every：15s】'));
});

test('Every 的 AI 工作流：只生成引导词 + 指向提示词目录（不拷贝），默认停用', () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'wts-ai-'));
  const dir = mkWorkflow(root, '400_统计【Every：1m】', null);
  const store = memStore();
  const r = syncTimerWorkflowTasks({ dir: root, store, logger: { warn() {} }, language: 'zh-CN' });
  assert.equal(r.created, 1);
  const t = store.listTasks()[0];
  assert.equal(t.type, 'ai');
  assert.equal(t.enabled, false);
  assert.equal(t.language, 'zh-CN');
  assert.equal(t.ai.guide, true);
  assert.ok(String(t.ai.prompt).includes('引导'));
  assert.equal(t.workflowDir, dir);
  assert.equal(t.ai.workflowDir, dir);
});

test('定时任务语言跟随默认语言，可生成英文引导词', () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'wts-ai-en-'));
  const dir = mkWorkflow(root, '500_Stats【Every：1m】', null);
  const store = memStore();
  const r = syncTimerWorkflowTasks({ dir: root, store, logger: { warn() {} }, language: 'en' });
  assert.equal(r.created, 1);
  const t = store.listTasks()[0];
  assert.equal(t.language, 'en');
  assert.equal(t.workflowDir, dir);
  assert.ok(String(t.ai.prompt).includes('Guide'));
});
