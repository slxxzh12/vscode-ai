import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { SchedulerStore } from '../scheduler/store.js';
import { createEngine } from '../scheduler/engine.js';
import {
  DESCRIPTION_FILE, scheduleMarker, parseFolderSchedule, scanProjectSkills, scanProjectWorkflows, inferProjectRoot,
  scanTaskDirs, loadDirTasks, createDirTask, dirTaskIdentity,
  addTaskDir, readTaskDirs, loadSavedTaskDirs,
} from '../scheduler/dir-tasks.js';

function tmpDir(prefix = 'sched-dir-') { return fs.mkdtempSync(path.join(os.tmpdir(), prefix)); }
function localTs(y, mo, d, h, mi, s = 0) { return new Date(y, mo - 1, d, h, mi, s, 0).getTime(); }

test('scheduleMarker 与 parseFolderSchedule 互认 interval/daily', () => {
  const iv = scheduleMarker({ mode: 'interval', interval: { every: 2, unit: 'second' } });
  assert.match(iv, /Every/);
  const r1 = parseFolderSchedule(`巡检${iv}`);
  assert.equal(r1.kind, 'recurring');
  assert.deepEqual(r1.schedule, { mode: 'interval', interval: { every: 2, unit: 'second' } });
  const d = scheduleMarker({ mode: 'daily', daily: { at: '03:00', weekdays: [] } });
  assert.match(d, /Daily/);
  const r2 = parseFolderSchedule(`日报${d}`);
  assert.equal(r2.kind, 'recurring');
  assert.deepEqual(r2.schedule, { mode: 'daily', daily: { at: '03:00', weekdays: [] } });
  assert.equal(scheduleMarker({ mode: 'daily', daily: { at: 'bad' } }), '');
  assert.equal(parseFolderSchedule('普通目录'), null);
});

test('parseFolderSchedule 识别标题 Timer 为延时任务并优先于周期标记', () => {
  const marker = '【Timer：20261220103000】';
  const r = parseFolderSchedule(`发布${marker}【Daily：09-00】`);
  assert.equal(r.kind, 'timer');
  assert.equal(r.marker, marker);
  assert.equal(r.timerAt, localTs(2026, 12, 20, 10, 30));
  assert.equal(r.schedule, null);
});

test('scanProjectSkills 扫描 .opencode/skills 与 .claude/skills，仅识别含 SKILL.md 的目录', () => {
  const root = tmpDir();
  const s1 = path.join(root, '.opencode', 'skills', 'grp', 'alpha');
  fs.mkdirSync(s1, { recursive: true });
  fs.writeFileSync(path.join(s1, 'SKILL.md'), '# alpha');
  fs.mkdirSync(path.join(root, '.opencode', 'skills', 'not-a-skill'), { recursive: true });
  const s2 = path.join(root, '.claude', 'skills', 'beta');
  fs.mkdirSync(s2, { recursive: true });
  fs.writeFileSync(path.join(s2, 'SKILL.md'), '# beta');
  const skills = scanProjectSkills(root);
  const paths = skills.map((x) => x.path).sort();
  assert.deepEqual(paths, ['.claude/skills/beta', '.opencode/skills/grp/alpha']);
  assert.ok(skills.every((x) => x.id === x.path && x.name));
});

test('直接选 skill 目录时推断项目根，并能扫描项目工作流步骤', () => {
  const project = tmpDir();
  const skillDir = path.join(project, '.opencode', 'skills', 'alpha');
  fs.mkdirSync(skillDir, { recursive: true });
  fs.writeFileSync(path.join(skillDir, 'SKILL.md'), '# alpha');
  const wfDir = path.join(project, '.opencode', 'workflows', '100_发布');
  fs.mkdirSync(wfDir, { recursive: true });
  fs.writeFileSync(path.join(wfDir, '100_A.md'), 'AAA');
  fs.writeFileSync(path.join(wfDir, '200_B.md'), 'BBB');

  const ctx = inferProjectRoot(skillDir);
  assert.equal(ctx.inferred, true);
  assert.equal(ctx.root, path.resolve(project));
  assert.equal(ctx.focusSkill, '.opencode/skills/alpha');
  const skills = scanProjectSkills(skillDir);
  assert.deepEqual(skills.map((s) => s.id), ['.opencode/skills/alpha']);
  const wfs = scanProjectWorkflows(skillDir);
  assert.equal(wfs.length, 1);
  assert.equal(wfs[0].name, '发布');
  assert.equal(wfs[0].dir, wfDir);
  assert.deepEqual(wfs[0].steps.map((s) => s.file), ['100_A.md', '200_B.md']);
});

test('createDirTask 支持工作流：记录 workflowDir、描述列出步骤，重扫保留 workflowDir', () => {
  const parent = tmpDir();
  const project = path.join(parent, 'repo');
  const wfDir = path.join(project, '.opencode', 'workflows', '100_发布');
  fs.mkdirSync(wfDir, { recursive: true });
  fs.writeFileSync(path.join(wfDir, '100_A.md'), 'AAA');
  fs.writeFileSync(path.join(wfDir, '200_B.md'), 'BBB');
  const store = new SchedulerStore({ dir: tmpDir('sched-store-') });
  const schedule = { mode: 'daily', daily: { at: '03:00', weekdays: [] } };
  const now = localTs(2026, 12, 15, 12, 0);
  const wfs = scanProjectWorkflows(project);
  const r = createDirTask({
    dir: project, name: '工作流任务', workflow: wfs[0], schedule, language: 'zh-CN', store, now,
  });
  assert.ok(!r.error, r.error);
  const desc = fs.readFileSync(path.join(r.folder, DESCRIPTION_FILE), 'utf8');
  assert.ok(desc.includes('100_A.md'));
  assert.ok(desc.includes('200_B.md'));
  assert.ok(!desc.includes('未指定 skill'));
  const t = store.getTask(r.task.id);
  assert.equal(t.ai.workflowDir, wfDir);
  assert.equal(t.workflowDir, wfDir);

  const store2 = new SchedulerStore({ dir: tmpDir('sched-store-') });
  loadDirTasks({ dir: parent, store: store2, language: 'zh-CN' });
  const imported = store2.listTasks().find((x) => x.cwd === r.folder);
  assert.ok(imported, '应从 manifest 导入任务');
  assert.equal(imported.ai.workflowDir, wfDir);
  assert.equal(imported.workflowDir, wfDir);
});

test('scanTaskDirs 只扫直接子文件夹，识别 Timer/周期并标记过期', () => {
  const root = tmpDir();
  const now = localTs(2026, 12, 15, 12, 0);
  const timerDir = path.join(root, '发布【Timer：20261215100000】');
  const futureDir = path.join(root, '未来【Timer：20261220103000】');
  const everyDir = path.join(root, `巡检${scheduleMarker({ mode: 'interval', interval: { every: 1, unit: 'second' } })}`);
  const nested = path.join(root, 'sub', `深${scheduleMarker({ mode: 'daily', daily: { at: '04:00' } })}`);
  const invalidMarker = path.join(root, '普通目录');
  const noDesc = path.join(root, `缺描述${scheduleMarker({ mode: 'daily', daily: { at: '05:00' } })}`);
  for (const d of [timerDir, futureDir, everyDir, nested, invalidMarker]) {
    fs.mkdirSync(d, { recursive: true });
    fs.writeFileSync(path.join(d, DESCRIPTION_FILE), 'desc');
  }
  fs.mkdirSync(noDesc, { recursive: true });

  const found = scanTaskDirs(root, { now });
  const byName = new Map(found.map((x) => [x.folderName, x]));
  assert.equal(found.length, 3);
  assert.equal(byName.get('发布【Timer：20261215100000】').kind, 'timer');
  assert.equal(byName.get('发布【Timer：20261215100000】').expired, true);
  assert.equal(byName.get('发布【Timer：20261215100000】').timerAt, localTs(2026, 12, 15, 10, 0));
  assert.equal(byName.get('未来【Timer：20261220103000】').expired, false);
  assert.equal(byName.get('未来【Timer：20261220103000】').timerAt, localTs(2026, 12, 20, 10, 30));
  assert.equal(byName.get(everyDir.split(path.sep).pop()).kind, 'recurring');
  assert.deepEqual(byName.get(everyDir.split(path.sep).pop()).schedule, { mode: 'interval', interval: { every: 1, unit: 'second' } });
  assert.equal(byName.has('普通目录'), false);
  assert.equal(byName.has(noDesc.split(path.sep).pop()), false);
});

test('loadDirTasks 只导入勾选文件夹；Timer 建一次性延时任务，重扫不复活已完成任务', () => {
  const root = tmpDir();
  const timerName = '发布【Timer：20261220103000】';
  const everyName = `巡检${scheduleMarker({ mode: 'interval', interval: { every: 1, unit: 'second' } })}`;
  const timerDir = path.join(root, timerName);
  const everyDir = path.join(root, everyName);
  fs.mkdirSync(timerDir, { recursive: true });
  fs.mkdirSync(everyDir, { recursive: true });
  fs.writeFileSync(path.join(timerDir, DESCRIPTION_FILE), 'run timer');
  fs.writeFileSync(path.join(everyDir, DESCRIPTION_FILE), 'run every');

  const store = new SchedulerStore({ dir: tmpDir('sched-store-') });
  const r1 = loadDirTasks({ dir: root, folders: [timerName], store, language: 'zh-CN', now: localTs(2026, 12, 15, 12, 0) });
  assert.equal(r1.found, 1);
  assert.equal(r1.created, 1);
  assert.equal(store.listTasks().length, 1);
  const task = store.listTasks()[0];
  assert.equal(task.once, true);
  assert.equal(task.enabled, true);
  assert.equal(task.timerAt, localTs(2026, 12, 20, 10, 30));
  assert.equal(task.cwd, timerDir);
  assert.equal(task.runCwd, root);
  assert.equal(task.ai.promptFile, path.join(timerDir, DESCRIPTION_FILE));
  assert.ok(task.uniqueKey.startsWith('dirtimer:'));
  assert.ok(task.schedule && task.schedule.mode);

  store.updateTask(task.id, { enabled: false, timerAt: null, completedAt: localTs(2026, 12, 20, 10, 31), name: task.name });
  fs.writeFileSync(path.join(timerDir, DESCRIPTION_FILE), 'run timer v2');
  const r2 = loadDirTasks({ dir: root, folders: [timerName], store, language: 'zh-CN', now: localTs(2026, 12, 20, 12, 0) });
  assert.equal(r2.updated, 0);
  const after = store.getTask(task.id);
  assert.equal(after.timerAt, null);
  assert.equal(after.enabled, false);
  assert.equal(after.completedAt, localTs(2026, 12, 20, 10, 31));

  const r3 = loadDirTasks({ dir: root, folders: [everyName], store, language: 'zh-CN' });
  assert.equal(r3.created, 1);
  const everyTask = store.listTasks().find((x) => x.cwd === everyDir);
  assert.equal(everyTask.once, false);
  assert.equal(everyTask.enabled, true);
  assert.deepEqual(everyTask.schedule, { mode: 'interval', interval: { every: 1, unit: 'second' } });

  store.updateTask(everyTask.id, { enabled: false });
  fs.writeFileSync(path.join(everyDir, DESCRIPTION_FILE), 'run every v2');
  const r4 = loadDirTasks({ dir: root, folders: [everyName], store, language: 'zh-CN' });
  assert.equal(r4.updated, 1);
  assert.equal(store.getTask(everyTask.id).enabled, false);
  assert.equal(store.getTask(everyTask.id).ai.prompt, 'run every v2');
  assert.equal(dirTaskIdentity(timerDir).uniqueKey, task.uniqueKey);
});

test('addTaskDir 持久化目录与勾选结果；loadSavedTaskDirs 只同步已勾选文件夹', () => {
  const store = new SchedulerStore({ dir: tmpDir('sched-store-') });
  const root = tmpDir();
  const timerName = '发布【Timer：20261220103000】';
  const everyName = `巡检${scheduleMarker({ mode: 'daily', daily: { at: '03:00' } })}`;
  const timerDir = path.join(root, timerName);
  const everyDir = path.join(root, everyName);
  fs.mkdirSync(timerDir, { recursive: true });
  fs.mkdirSync(everyDir, { recursive: true });
  fs.writeFileSync(path.join(timerDir, DESCRIPTION_FILE), 'timer');
  fs.writeFileSync(path.join(everyDir, DESCRIPTION_FILE), 'every');

  const r1 = addTaskDir({ dir: root, folders: [timerName], store, language: 'zh-CN', now: localTs(2026, 12, 15, 12, 0) });
  assert.equal(r1.error, undefined);
  assert.equal(r1.added, true);
  assert.equal(r1.found, 1);
  assert.equal(r1.created, 1);
  assert.deepEqual(r1.folders, [timerName]);
  assert.deepEqual(readTaskDirs(store), [{ dir: path.resolve(root), folders: [timerName] }]);
  assert.equal(store.listTasks().length, 1);

  const r2 = addTaskDir({ dir: root, folders: [timerName, everyName], store, language: 'zh-CN', now: localTs(2026, 12, 15, 12, 0) });
  assert.equal(r2.added, false);
  assert.equal(r2.created, 1);
  assert.equal(store.listTasks().length, 2);

  const newDir = path.join(root, `新增${scheduleMarker({ mode: 'daily', daily: { at: '04:00' } })}`);
  fs.mkdirSync(newDir, { recursive: true });
  fs.writeFileSync(path.join(newDir, DESCRIPTION_FILE), 'new');
  const store2 = new SchedulerStore({ dir: store.dir });
  const r3 = loadSavedTaskDirs({ store: store2, language: 'zh-CN', now: localTs(2026, 12, 15, 12, 0) });
  assert.equal(r3.dirs, 1);
  assert.equal(r3.found, 2);
  assert.equal(r3.created, 0);
  assert.equal(store2.listTasks().length, 2);
});

test('任务文件夹 .workflow.json 的 agent 生效，未写时使用默认', () => {
  const root = tmpDir();
  const withAgent = path.join(root, `开发${scheduleMarker({ mode: 'daily', daily: { at: '03:00' } })}`);
  const noAgent = path.join(root, `巡检${scheduleMarker({ mode: 'daily', daily: { at: '04:00' } })}`);
  fs.mkdirSync(withAgent, { recursive: true });
  fs.mkdirSync(noAgent, { recursive: true });
  fs.writeFileSync(path.join(withAgent, DESCRIPTION_FILE), 'do dev');
  fs.writeFileSync(path.join(noAgent, DESCRIPTION_FILE), 'do default');
  fs.writeFileSync(path.join(withAgent, '.workflow.json'), JSON.stringify({ agent: 'developer' }));

  const scanned = scanTaskDirs(root);
  const byName = new Map(scanned.map((x) => [x.folderName, x]));
  assert.equal(byName.get(path.basename(withAgent)).agent, 'developer');
  assert.equal(byName.get(path.basename(noAgent)).agent, '');

  const store = new SchedulerStore({ dir: tmpDir('sched-store-') });
  loadDirTasks({ dir: root, store, language: 'zh-CN' });
  const tasks = store.listTasks();
  const devTask = tasks.find((t) => t.cwd === withAgent);
  const plainTask = tasks.find((t) => t.cwd === noAgent);
  assert.equal(devTask.ai.agent, 'developer');
  assert.equal(plainTask.ai.agent, undefined);

  fs.writeFileSync(path.join(withAgent, '.workflow.json'), JSON.stringify({ agent: 'gitee_developer' }));
  const r = loadDirTasks({ dir: root, store, language: 'zh-CN' });
  assert.equal(r.updated, 1);
  assert.equal(store.getTask(devTask.id).ai.agent, 'gitee_developer');
  fs.writeFileSync(path.join(withAgent, '.workflow.json'), '{}');
  loadDirTasks({ dir: root, store, language: 'zh-CN' });
  assert.equal(store.getTask(devTask.id).ai.agent, undefined);
});

test('createDirTask 的 agent 写入 .workflow.json（不拼到文件夹名），未填则使用默认', () => {
  const parent = tmpDir();
  const project = path.join(parent, 'repo');
  fs.mkdirSync(project, { recursive: true });
  const store = new SchedulerStore({ dir: tmpDir('sched-store-') });
  const schedule = { mode: 'daily', daily: { at: '03:00', weekdays: [] } };
  const now = localTs(2026, 12, 15, 12, 0);
  const r = createDirTask({ dir: project, name: '开发任务', agent: 'developer', skills: [], schedule, language: 'zh-CN', store, now });
  assert.ok(!r.error, r.error);
  assert.equal(path.basename(r.folder), `开发任务${scheduleMarker(schedule)}【Clean：90d】【RunAt：20261216_0300】`);
  const meta = JSON.parse(fs.readFileSync(path.join(r.folder, '.workflow.json'), 'utf8'));
  assert.deepEqual(meta, { agent: 'developer' });
  assert.equal(store.getTask(r.task.id).ai.agent, 'developer');

  const r2 = createDirTask({ dir: project, name: '默认任务', skills: [], schedule, language: 'zh-CN', store, now });
  assert.ok(!r2.error, r2.error);
  assert.equal(fs.existsSync(path.join(r2.folder, '.workflow.json')), false);
  assert.equal(store.getTask(r2.task.id).ai.agent, undefined);
});

test('createDirTask 在所选目录同级创建带周期标记文件夹与描述.md，并登记调度任务', () => {
  const parent = tmpDir();
  const project = path.join(parent, 'repo');
  fs.mkdirSync(project, { recursive: true });
  const store = new SchedulerStore({ dir: tmpDir('sched-store-') });
  const schedule = { mode: 'daily', daily: { at: '03:00', weekdays: [] } };
  const now = localTs(2026, 12, 15, 12, 0);
  const r = createDirTask({
    dir: project,
    name: '每日巡检',
    skills: [{ id: '.opencode/skills/grp/alpha', name: 'alpha', path: '.opencode/skills/grp/alpha' }],
    schedule,
    language: 'zh-CN',
    store,
    now,
  });
  assert.ok(!r.error, r.error);
  assert.equal(path.dirname(r.folder), parent);
  assert.equal(path.basename(r.folder), `每日巡检${scheduleMarker(schedule)}【Clean：90d】【RunAt：20261216_0300】`);
  assert.equal(r.task.retentionMs, 90 * 86400000);
  assert.ok(fs.existsSync(path.join(r.folder, DESCRIPTION_FILE)));
  assert.ok(fs.existsSync(path.join(r.folder, 'README.md')));
  const readme = fs.readFileSync(path.join(r.folder, 'README.md'), 'utf8');
  assert.ok(readme.includes('描述.md'));
  assert.ok(readme.includes('RunAt'));
  assert.ok(readme.includes('.workflow.json'));
  assert.ok(fs.existsSync(path.join(r.folder, 'void_manifest.json')));
  const desc = fs.readFileSync(path.join(r.folder, DESCRIPTION_FILE), 'utf8');
  assert.ok(desc.includes('.opencode/skills/grp/alpha'));
  const t = store.getTask(r.task.id);
  assert.equal(t.type, 'ai');
  assert.equal(t.cwd, r.folder);
  assert.equal(t.runCwd, project);
  assert.equal(t.filePath, path.join(r.folder, DESCRIPTION_FILE));
  assert.equal(t.ai.promptFile, path.join(r.folder, DESCRIPTION_FILE));
  assert.ok(t.uniqueKey.startsWith('dirtimer:'));
  assert.deepEqual(t.schedule, schedule);

  const again = createDirTask({ dir: project, name: '每日巡检', skills: [], schedule, store, now });
  assert.equal(again.error, 'folder-exists');
  assert.equal(r.parentDir, parent);
});

test('createDirTask 周期任务文件夹名带首次执行时间 RunAt', () => {
  const parent = tmpDir();
  const project = path.join(parent, 'repo');
  fs.mkdirSync(project, { recursive: true });
  const store = new SchedulerStore({ dir: tmpDir('sched-store-') });
  const now = localTs(2026, 12, 15, 12, 0);
  const r = createDirTask({
    dir: project,
    name: '循环任务',
    skills: [],
    schedule: { mode: 'interval', interval: { every: 2, unit: 'second' } },
    language: 'zh-CN',
    store,
    now,
  });
  assert.ok(!r.error, r.error);
  assert.equal(path.basename(r.folder), '循环任务【Every：2s】【Clean：30m】【RunAt：20261215_1200】');
  assert.equal(store.getTask(r.task.id).retentionMs, 30 * 60 * 1000);
});

test('createDirTask 支持显式 retentionMs，文件夹名体现 【Clean：…】 并可被扫描解析', () => {
  const parent = tmpDir();
  const project = path.join(parent, 'repo');
  fs.mkdirSync(project, { recursive: true });
  const store = new SchedulerStore({ dir: tmpDir('sched-store-') });
  const now = localTs(2026, 12, 15, 12, 0);
  const r = createDirTask({
    dir: project,
    name: '扫描仓',
    skills: [],
    schedule: { mode: 'interval', interval: { every: 15, unit: 'second' } },
    retentionMs: 45 * 60 * 1000,
    language: 'zh-CN',
    store,
    now,
  });
  assert.ok(!r.error, r.error);
  assert.equal(path.basename(r.folder), '扫描仓【Every：15s】【Clean：45m】【RunAt：20261215_1200】');
  assert.equal(r.retentionMs, 45 * 60 * 1000);
  assert.equal(store.getTask(r.task.id).retentionMs, 45 * 60 * 1000);
  const scanned = scanTaskDirs(parent, { now });
  assert.equal(scanned.length, 1);
  assert.equal(scanned[0].retentionMs, 45 * 60 * 1000);
  assert.equal(scanned[0].schedule.interval.every, 15);
});

test('调度引擎对 once + timerAt 任务只入队一次并按延迟时间 notBefore', async () => {
  const store = new SchedulerStore({ dir: tmpDir('sched-store-') });
  const timerAt = localTs(2026, 12, 20, 10, 30);
  const created = store.createTask({
    name: '延时任务',
    type: 'ai',
    once: true,
    enabled: true,
    timerAt,
    ai: { source: 'prompt', prompt: 'x' },
    schedule: { mode: 'daily', daily: { at: '00:00', weekdays: [] } },
  });
  assert.ok(created.task);
  const calls = [];
  const queue = {
    async enqueueTask(task, opts) { calls.push({ task, opts }); return { job: { jobId: 'j1' } }; },
    async listJobs() { return []; },
  };
  let clock = localTs(2026, 12, 15, 12, 0);
  const engine = createEngine({ store, queue, now: () => clock, logger: { warn() {}, error() {} } });
  await engine.tick();
  await engine.tick();
  clock = localTs(2026, 12, 17, 12, 0);
  await engine.tick();
  assert.equal(calls.length, 1);
  assert.equal(calls[0].opts.notBefore, timerAt);
  assert.equal(store.getTask(created.task.id).timerAt, null);
});
