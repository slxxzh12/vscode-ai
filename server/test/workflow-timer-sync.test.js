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

test('带 bundled .js 的 Every 工作流 → shell,noAi 任务；无变化重扫不重复更新；清理标记生效', () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'wts-'));
  mkWorkflow(root, '200_检查【Every：15s】【Clean：30m】');
  const store = memStore();
  const r1 = syncTimerWorkflowTasks({ dir: root, store, logger: { warn() {} } });
  assert.equal(r1.created, 1);
  const t = store.listTasks()[0];
  assert.equal(t.type, 'shell');
  assert.equal(t.noAi, true);
  assert.equal(t.enabled, false);
  assert.equal(t.retentionMs, 30 * 60 * 1000);
  assert.match(t.command, /check\.js/);
  // Windows 经 powershell -Command 执行，带引号的可执行路径必须以 `&` 调用运算符开头，
  // 否则路径含中文/全角字符时会被解析成裸字符串而报 ParserError。
  if (process.platform === 'win32') assert.match(t.command, /^& "/);
  // 同一内容再次重扫：不应被算作“更新”（避免定期重扫反复触发引擎重排期）。
  const r2 = syncTimerWorkflowTasks({ dir: root, store, logger: { warn() {} } });
  assert.equal(r2.created, 0);
  assert.equal(r2.updated, 0);
});

test('流水线扫描脚本任务归入 groupName=pipeline，并随任务定义同步更新', () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'wts-kind-'));
  const dir = mkWorkflow(root, '200_开发工作流【Every：15s】【Clean：30m】');
  fs.writeFileSync(path.join(dir, '100_检查并加任务.js'), "fetch('/api/pipeline/run')\n");
  const store = memStore();
  const r1 = syncTimerWorkflowTasks({ dir: root, store, logger: { warn() {} } });
  assert.equal(r1.created, 1);
  const t = store.listTasks()[0];
  assert.equal(t.groupName, 'pipeline');
  // 重扫无变化不重复更新
  const r2 = syncTimerWorkflowTasks({ dir: root, store, logger: { warn() {} } });
  assert.equal(r2.updated, 0);
  // 显式 meta 优先，且旧任务 groupName 不对时会被修正
  fs.writeFileSync(path.join(dir, '.workflow.json'), JSON.stringify({ groupName: 'pipeline' }), 'utf8');
  store.updateTask(t.id, { groupName: 'default' });
  const r3 = syncTimerWorkflowTasks({ dir: root, store, logger: { warn() {} } });
  assert.equal(r3.updated, 1);
  assert.equal(store.getTask(t.id).groupName, 'pipeline');
});

test('removeMissing：工作流消失则对应定时任务删除，其余保留、非本模块任务不动', () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'wts-'));
  const dirA = mkWorkflow(root, '200_甲【Every：15s】');
  mkWorkflow(root, '400_乙【Every：1s】');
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
  assert.ok(keys.some((k) => k === 'wftimer:400_乙【Every：1s】'));
  assert.ok(keys.some((k) => k === 'user:manual'));
  assert.ok(!keys.some((k) => k === 'wftimer:200_甲【Every：15s】'));
});

test('默认工作流改名后同步新任务继承旧任务启停状态，并移除旧任务', () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'wts-rename-'));
  const oldId = '200_开发工作流【Every：15s】';
  const newId = '200_开发工作流【Every：15s】【Clean：30m】';
  mkWorkflow(root, oldId);
  const store = memStore();
  syncTimerWorkflowTasks({ dir: root, store, logger: { warn() {} } });
  const oldTask = store.listTasks().find((x) => x.uniqueKey === `wftimer:${oldId}`);
  assert.ok(oldTask);
  store.updateTask(oldTask.id, { enabled: true });
  fs.renameSync(path.join(root, oldId), path.join(root, newId));
  const r = syncTimerWorkflowTasks({ dir: root, store, logger: { warn() {} }, removeMissing: true });
  assert.equal(r.created, 1);
  assert.equal(r.removed, 1);
  const newTask = store.listTasks().find((x) => x.uniqueKey === `wftimer:${newId}`);
  assert.ok(newTask);
  assert.equal(newTask.enabled, true);
  assert.equal(newTask.retentionMs, 30 * 60 * 1000);
});

test('Every 的 AI 工作流：只生成引导词 + 指向提示词目录（不拷贝），默认停用', () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'wts-ai-'));
  const dir = mkWorkflow(root, '400_统计【Every：1s】', null);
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
  const dir = mkWorkflow(root, '500_Stats【Every：1s】', null);
  const store = memStore();
  const r = syncTimerWorkflowTasks({ dir: root, store, logger: { warn() {} }, language: 'en' });
  assert.equal(r.created, 1);
  const t = store.listTasks()[0];
  assert.equal(t.language, 'en');
  assert.equal(t.workflowDir, dir);
  assert.ok(String(t.ai.prompt).includes('Guide'));
});

test('Timer 工作流：同步为一次性启用任务，到点入队后重扫不重复布防', () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'wts-timer-'));
  const dir = mkWorkflow(root, '900_定时提醒【TraceId：tm1】【Timer：20261227090000】', null);
  const store = memStore();
  const r1 = syncTimerWorkflowTasks({ dir: root, store, logger: { warn() {} }, language: 'zh-CN' });
  assert.equal(r1.created, 1);
  const t = store.listTasks()[0];
  assert.equal(t.once, true);
  assert.equal(t.enabled, true);
  assert.equal(t.workflowDir, dir);
  assert.equal(t.timerAt, new Date(2026, 11, 27, 9, 0, 0, 0).getTime());
  assert.equal(t.traceId, 'tm1');
  // 模拟引擎按延迟任务机制入队后清空 timerAt：重扫不应再次布防
  store.updateTask(t.id, { timerAt: null });
  const r2 = syncTimerWorkflowTasks({ dir: root, store, logger: { warn() {} }, language: 'zh-CN' });
  assert.equal(r2.updated, 0);
  assert.equal(store.getTask(t.id).timerAt, null);
});
