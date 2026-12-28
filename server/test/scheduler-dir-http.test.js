import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { EventEmitter } from 'node:events';
import { SchedulerStore } from '../scheduler/store.js';
import { createEngine } from '../scheduler/engine.js';
import { createSchedulerMount } from '../scheduler/http-mount.js';
import { DESCRIPTION_FILE, scheduleMarker } from '../scheduler/dir-tasks.js';

function tmpDir(prefix = 'sched-dir-http-') { return fs.mkdtempSync(path.join(os.tmpdir(), prefix)); }
function localTs(y, mo, d, h, mi, s = 0) { return new Date(y, mo - 1, d, h, mi, s, 0).getTime(); }

function fakeQueue() {
  const jobs = [];
  let seq = 0;
  return {
    jobs,
    async enqueueTask(task, opts = {}) {
      const job = { jobId: `j${++seq}`, taskId: task.id, status: 0, trigger: opts.trigger || 'schedule' };
      jobs.unshift(job);
      return { job };
    },
    async listJobs({ taskIds = null } = {}) { return taskIds ? jobs.filter((j) => taskIds.includes(j.taskId)) : jobs.slice(); },
    async summary() { return { queued: 0, running: 0, pending: 0, success: 0, failed: 0, total: jobs.length }; },
    async deleteTaskJobs() { return { running: [] }; },
  };
}

function call(mount, method, urlStr, body) {
  const req = new EventEmitter();
  req.method = method;
  req.url = urlStr;
  req.destroy = () => {};
  const res = { status: 0, body: '' };
  const p = new Promise((resolve) => {
    res.writeHead = (s) => { res.status = s; };
    res.end = (s) => { res.body = s || ''; resolve(res); };
  });
  const callP = mount(req, res);
  if (body !== undefined) req.emit('data', Buffer.from(JSON.stringify(body)));
  req.emit('end');
  return Promise.resolve(callP).then(() => p);
}

function setup() {
  const store = new SchedulerStore({ dir: tmpDir() });
  const queue = fakeQueue();
  const engine = createEngine({ store, queue, now: () => 1000 });
  return { store, engine, queue, mount: createSchedulerMount({ engine, store, queue }) };
}

test('POST /scan-skills 返回项目 skill', async () => {
  const { mount } = setup();
  const project = tmpDir();
  const sk = path.join(project, '.opencode', 'skills', 'grp', 'alpha');
  fs.mkdirSync(sk, { recursive: true });
  fs.writeFileSync(path.join(sk, 'SKILL.md'), '# alpha');
  const res = await call(mount, 'POST', '/api/scheduler/scan-skills', { dir: project });
  assert.equal(res.status, 200);
  const skills = JSON.parse(res.body).skills;
  assert.equal(skills.length, 1);
  assert.equal(skills[0].path, '.opencode/skills/grp/alpha');
  assert.equal((await call(mount, 'POST', '/api/scheduler/scan-skills', { dir: project + '-nope' })).status, 400);
});

test('POST /scan-skills 返回项目根与工作流；POST /dir-task 可创建工作流定时任务', async () => {
  const { mount, store } = setup();
  const parent = tmpDir();
  const project = path.join(parent, 'proj');
  const skillDir = path.join(project, '.opencode', 'skills', 'alpha');
  const wfDir = path.join(project, '.opencode', 'workflows', '100_发布');
  fs.mkdirSync(skillDir, { recursive: true });
  fs.writeFileSync(path.join(skillDir, 'SKILL.md'), '# alpha');
  fs.mkdirSync(wfDir, { recursive: true });
  fs.writeFileSync(path.join(wfDir, '100_A.md'), 'AAA');
  fs.writeFileSync(path.join(wfDir, '200_B.md'), 'BBB');

  const scan = await call(mount, 'POST', '/api/scheduler/scan-skills', { dir: skillDir });
  assert.equal(scan.status, 200);
  const out = JSON.parse(scan.body);
  assert.equal(out.projectRoot, path.resolve(project));
  assert.equal(out.focusSkill, '.opencode/skills/alpha');
  assert.ok(Array.isArray(out.workflows));
  assert.equal(out.workflows[0].dir, wfDir);
  assert.equal(out.workflows[0].steps.length, 2);

  const res = await call(mount, 'POST', '/api/scheduler/dir-task', {
    dir: out.projectRoot,
    name: '工作流定时任务',
    skills: [],
    workflow: out.workflows[0],
    schedule: { mode: 'daily', daily: { at: '02:30', weekdays: [] } },
  });
  assert.equal(res.status, 200);
  const created = JSON.parse(res.body);
  const task = store.getTask(created.task.id);
  assert.equal(task.ai.workflowDir, wfDir);
  assert.equal(created.workflowDir, wfDir);
});

test('POST /scan-task-dirs 只返回候选不写库；POST /task-dirs 按勾选导入并可展示 Timer 延时任务', async () => {
  const { mount, store } = setup();
  const root = tmpDir();
  const timerName = '发布【Timer：20991220103000】';
  const dailyName = `巡检${scheduleMarker({ mode: 'daily', daily: { at: '03:00' } })}`;
  const timerDir = path.join(root, timerName);
  const dailyDir = path.join(root, dailyName);
  fs.mkdirSync(timerDir, { recursive: true });
  fs.mkdirSync(dailyDir, { recursive: true });
  fs.writeFileSync(path.join(timerDir, DESCRIPTION_FILE), 'do timer');
  fs.writeFileSync(path.join(dailyDir, DESCRIPTION_FILE), 'do daily');

  const scan = await call(mount, 'POST', '/api/scheduler/scan-task-dirs', { dir: root });
  assert.equal(scan.status, 200);
  const out = JSON.parse(scan.body);
  assert.equal(out.found, 2);
  assert.equal(out.tasks.length, 2);
  const timerItem = out.tasks.find((x) => x.folderName === timerName);
  assert.equal(timerItem.kind, 'timer');
  assert.equal(timerItem.timerAt, localTs(2099, 12, 20, 10, 30));
  assert.equal(timerItem.expired, false);
  assert.equal(timerItem.existing, false);
  assert.equal(store.listTasks().length, 0);

  const add = await call(mount, 'POST', '/api/scheduler/task-dirs', { dir: root, folders: [timerName] });
  assert.equal(add.status, 200);
  const added = JSON.parse(add.body);
  assert.equal(added.created, 1);
  assert.deepEqual(added.folders, [timerName]);
  assert.equal(store.listTasks().length, 1);
  const task = store.listTasks()[0];
  assert.equal(task.once, true);
  assert.equal(task.timerAt, localTs(2099, 12, 20, 10, 30));
  assert.ok(task.uniqueKey.startsWith('dirtimer:'));

  const scan2 = JSON.parse((await call(mount, 'POST', '/api/scheduler/scan-task-dirs', { dir: root })).body);
  const timerItem2 = scan2.tasks.find((x) => x.folderName === timerName);
  assert.equal(timerItem2.existing, true);
  const dailyItem2 = scan2.tasks.find((x) => x.folderName === dailyName);
  assert.equal(dailyItem2.existing, false);

  const list = await call(mount, 'GET', '/api/scheduler/tasks?source=timer');
  const tasks = JSON.parse(list.body).tasks;
  assert.equal(tasks.length, 1);
  assert.equal(tasks[0].once, true);
  assert.ok(tasks[0].uniqueKey.startsWith('dirtimer:'));
});

test('POST /dir-task 创建任务文件夹并返回任务', async () => {
  const { mount, store } = setup();
  const parent = tmpDir();
  const project = path.join(parent, 'proj');
  fs.mkdirSync(project, { recursive: true });
  const sk = path.join(project, '.opencode', 'skills', 'alpha');
  fs.mkdirSync(sk, { recursive: true });
  fs.writeFileSync(path.join(sk, 'SKILL.md'), '# alpha');
  const res = await call(mount, 'POST', '/api/scheduler/dir-task', {
    dir: project,
    name: '夜间任务',
    skills: [{ id: '.opencode/skills/alpha', name: 'alpha', path: '.opencode/skills/alpha' }],
    schedule: { mode: 'daily', daily: { at: '02:30', weekdays: [] } },
  });
  assert.equal(res.status, 200);
  const out = JSON.parse(res.body);
  assert.ok(out.task && out.task.id);
  assert.equal(path.dirname(out.folder), parent);
  assert.match(path.basename(out.folder), /Daily/);
  assert.match(path.basename(out.folder), /【RunAt：\d{8}_\d{4}】$/);
  assert.ok(fs.existsSync(path.join(out.folder, DESCRIPTION_FILE)));
  assert.equal(store.listTasks().length, 1);
  assert.equal((await call(mount, 'POST', '/api/scheduler/dir-task', { dir: '', name: 'x', schedule: {} })).status, 400);
});

test('POST/GET /task-dirs 保存目录与勾选文件夹，二次扫描只返回不自动导入', async () => {
  const { mount } = setup();
  const root = tmpDir();
  const taskDir = path.join(root, `巡检${scheduleMarker({ mode: 'daily', daily: { at: '03:00' } })}`);
  fs.mkdirSync(taskDir, { recursive: true });
  fs.writeFileSync(path.join(taskDir, DESCRIPTION_FILE), 'do alpha');
  const res = await call(mount, 'POST', '/api/scheduler/task-dirs', { dir: root, folders: [path.basename(taskDir)] });
  assert.equal(res.status, 200);
  const out = JSON.parse(res.body);
  assert.equal(out.added, true);
  assert.equal(out.created, 1);
  assert.deepEqual(out.folders, [path.basename(taskDir)]);
  const list = JSON.parse((await call(mount, 'GET', '/api/scheduler/task-dirs')).body);
  assert.deepEqual(list.dirs, [{ dir: path.resolve(root), folders: [path.basename(taskDir)] }]);
  assert.equal((await call(mount, 'POST', '/api/scheduler/task-dirs', { dir: '' })).status, 400);
  assert.equal((await call(mount, 'POST', '/api/scheduler/task-dirs', { dir: root + '-nope', folders: [] })).status, 400);
});
