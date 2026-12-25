import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createPairHarness } from '../collaboration/engine.js';
import { buildZip } from '../collaboration/zip.js';
import { extractWorkflowZip } from '../collaboration/workflow-zip.js';

function tmpDir(name) { return fs.mkdtempSync(path.join(os.tmpdir(), name)); }

function wfZip(files) {
  return buildZip(files.map((f) => ({ name: f.name, data: Buffer.from(f.data, 'utf8') })));
}

test('extractWorkflowZip：安装 2 级工作流目录，同名（去前缀）覆盖旧目录', () => {
  const dir = tmpDir('df-wfzip-');
  const first = wfZip([
    { name: '100_测试流程/100_第一步.md', data: 'old' },
    { name: '100_测试流程/200_脚本.js', data: 'console.log(1)' },
  ]);
  const r1 = extractWorkflowZip(first, { destDir: dir, workDir: 'C:/proj' });
  assert.equal(r1.workflows.length, 1);
  assert.equal(r1.workflows[0].id, '100_测试流程');
  assert.equal(r1.workflows[0].label, '测试流程');
  assert.equal(fs.readFileSync(path.join(dir, '100_测试流程', '100_第一步.md'), 'utf8'), 'old');
  const hintFile = path.join(dir, '100_测试流程', '000_系统提示词.md');
  assert.ok(fs.existsSync(hintFile), '解压后工作流目录必须带 000_ 系统提示词');
  assert.ok(fs.readFileSync(hintFile, 'utf8').includes('C:/proj'));

  const second = wfZip([{ name: '200_测试流程/100_新步骤.md', data: 'new' }]);
  const r2 = extractWorkflowZip(second, { destDir: dir });
  assert.equal(r2.workflows[0].id, '200_测试流程');
  assert.equal(fs.existsSync(path.join(dir, '100_测试流程')), false, '旧同名目录被覆盖删除');
  assert.equal(fs.readFileSync(path.join(dir, '200_测试流程', '100_新步骤.md'), 'utf8'), 'new');
});

test('extractWorkflowZip：无可识别工作流返回 no-workflow', () => {
  const zip = wfZip([{ name: 'readme.txt', data: 'x' }]);
  assert.throws(() => extractWorkflowZip(zip, { destDir: tmpDir('df-wfzip-bad-') }), (e) => e.code === 'no-workflow');
});

test('extractWorkflowZip：扁平 zip（根目录直接放 .md）按 zip 名包成工作流目录', () => {
  const dir = tmpDir('df-wfzip-flat-');
  const zip = wfZip([{ name: '1.md', data: 'time prompt' }]);
  const r = extractWorkflowZip(zip, { destDir: dir, workflowName: 'time.zip' });
  assert.equal(r.workflows.length, 1);
  assert.equal(r.workflows[0].id, 'time');
  assert.equal(r.workflows[0].label, 'time');
  assert.equal(fs.readFileSync(path.join(dir, 'time', '1.md'), 'utf8'), 'time prompt');
});

test('publishWorkflowZip → 在线成员拉取任务 → 本机安装执行并打标签 → 上报状态回 Master', async () => {
  const h = await createPairHarness({ skipSkills: true });
  try {
    const [A, B] = h.nodes;
    const dir = tmpDir('df-wfp-');
    A.workflowsTimerDir = path.join(dir, 'a', 'workflows_timer');
    B.workflowsTimerDir = path.join(dir, 'b', 'workflows_timer');
    A.verifyAccessToken = (tk) => tk === 'good';
    A.ensureGroup();
    const joined = await B.joinByLink({ host: '127.0.0.1', port: 39991, token: 'good' });
    assert.equal(joined.code, 'joined');

    // 用量快照：B 在线（3 小时内上报）
    A.peers = { get: (id) => (id === B.pub.machineId ? { receivedAt: Date.now() } : null), list: () => ({}) };
    const runsA = [];
    const runsB = [];
    A.setWorkflowExecutor(async ({ taskId, workflowIds, workflowDir }) => {
      runsA.push({ taskId, workflowIds, workflowDir });
      return { ok: true, jobs: workflowIds.map((id) => ({ workflowId: id, schedulerTaskId: 'a-job-' + id })) };
    });
    B.setWorkflowExecutor(async ({ taskId, workflowIds, workflowDir }) => {
      runsB.push({ taskId, workflowIds, workflowDir });
      return { ok: true, jobs: workflowIds.map((id) => ({ workflowId: id, schedulerTaskId: 'b-job-' + id })) };
    });
    A.setWorkflowCwdResolver(() => path.join(dir, 'a'));
    B.setWorkflowCwdResolver(() => path.join(dir, 'b'));

    const zip = wfZip([{ name: '100_发布流程/100_执行步骤.md', data: '# step' }]);
    const pub = await A.publishWorkflowZip({ zip, fileName: 'flow.zip', content: '# 发布说明\n执行流程' });
    assert.equal(pub.code, 'ok');
    assert.equal(pub.task.content, '# 发布说明\n执行流程');
    const taskId = pub.task.id;

    // Master 本机解压到当前工作目录 temp/<任务Id>/ 下并开始执行，上传包与文本落到端口数据目录 share_workflow/<taskId>/
    assert.ok(fs.existsSync(path.join(dir, 'a', 'temp', pub.task.id, '100_发布流程', '100_执行步骤.md')));
    const shareDir = path.join(dir, 'a', 'share_workflow', taskId);
    assert.ok(fs.existsSync(path.join(shareDir, 'flow.zip')), 'share_workflow 保存上传 zip');
    assert.equal(fs.readFileSync(path.join(shareDir, 'workflow-content.md'), 'utf8'), '# 发布说明\n执行流程');
    assert.ok(fs.existsSync(path.join(shareDir, '100_发布流程', '100_执行步骤.md')), 'share_workflow 保存工作流文件');
    assert.equal(runsA.length, 1);
    assert.deepEqual(runsA[0].workflowIds, ['100_发布流程']);
    assert.equal(A.store.getWorkflowRun(taskId).status, 'running');
    assert.equal(pub.task.schedulerJobs.length, 1);
    assert.equal(pub.task.schedulerJobs[0].schedulerTaskId, 'a-job-100_发布流程');
    assert.equal(A.listWorkflowTasks()[0].schedulerJobs.length, 1);
    const selfTarget = A.store.findWorkflowTask(taskId).targets.find((t) => t.machineId === A.pub.machineId);
    assert.equal(selfTarget.status, 'running');
    const bTarget0 = A.store.findWorkflowTask(taskId).targets.find((t) => t.machineId === B.pub.machineId);
    assert.equal(bTarget0.online, true);
    assert.equal(bTarget0.status, 'pending');

    // 默认未开启自动执行：B 轮询不会接收/执行
    assert.equal(B.isWorkflowAutoRun(), false);
    const pollDisabled = await B.pollWorkflowTasks();
    assert.equal(pollDisabled.enabled, false);
    assert.equal(pollDisabled.results.length, 0);
    assert.equal(runsB.length, 0);
    assert.equal(B.store.getWorkflowRun(taskId), null);

    // 用户勾选开启后：B 主动查询任务，下载 zip 安装并执行，本机打标签，上报 running
    B.setWorkflowAutoRun(true);
    const poll = await B.pollWorkflowTasks();
    assert.equal(poll.code, 'ok');
    assert.equal(poll.results.length, 1);
    assert.equal(poll.results[0].code, 'ok');
    assert.ok(fs.existsSync(path.join(dir, 'b', 'temp', taskId, '100_发布流程', '100_执行步骤.md')));
    assert.ok(fs.existsSync(path.join(dir, 'b', 'share_workflow', taskId, 'flow.zip')), '成员侧 share_workflow 保存收到的 zip');
    assert.equal(fs.readFileSync(path.join(dir, 'b', 'share_workflow', taskId, 'workflow-content.md'), 'utf8'), '# 发布说明\n执行流程');
    assert.equal(runsB.length, 1);
    const runB = B.store.getWorkflowRun(taskId);
    assert.equal(runB.status, 'running');
    assert.equal(runB.hubId, A.pub.machineId);
    assert.equal(A.store.findWorkflowTask(taskId).targets.find((t) => t.machineId === B.pub.machineId).status, 'running');
    const bTasks0 = B.listWorkflowTasks();
    assert.equal(bTasks0.length, 1);
    assert.equal(bTasks0[0].id, taskId);
    assert.equal(bTasks0[0].name, 'flow.zip');
    const bSelf0 = bTasks0[0].targets.find((t) => t.machineId === B.pub.machineId);
    assert.equal(bSelf0.local, true);
    assert.equal(bSelf0.status, 'running');
    assert.equal(bTasks0[0].schedulerJobs[0].schedulerTaskId, 'b-job-100_发布流程');

    // 重复轮询：本机已有标签，不再重复执行
    const pollAgain = await B.pollWorkflowTasks();
    assert.equal(pollAgain.results.length, 0);
    assert.equal(runsB.length, 1);

    // 执行完成反馈回 Master：子任务状态与结果都要记录到 Master 侧
    await A.handleWorkflowJobDone({ publishTaskId: taskId, schedulerTaskId: 'a-job-100_发布流程', status: 'done', result: 'local result' });
    await B.handleWorkflowJobDone({ publishTaskId: taskId, schedulerTaskId: 'b-job-100_发布流程', status: 'done', result: 'remote result' });
    const task = A.store.findWorkflowTask(taskId);
    assert.equal(task.targets.find((t) => t.machineId === A.pub.machineId).status, 'done');
    assert.equal(task.targets.find((t) => t.machineId === B.pub.machineId).status, 'done');
    assert.equal(task.targets.find((t) => t.machineId === B.pub.machineId).finishedAt > 0, true);
    const aJobs = task.targets.find((t) => t.machineId === A.pub.machineId).jobs;
    assert.equal(aJobs.length, 1);
    assert.equal(aJobs[0].schedulerTaskId, 'a-job-100_发布流程');
    assert.equal(aJobs[0].status, 'done');
    assert.equal(aJobs[0].result, 'local result');
    const bJobs = task.targets.find((t) => t.machineId === B.pub.machineId).jobs;
    assert.equal(bJobs.length, 1);
    assert.equal(bJobs[0].schedulerTaskId, 'b-job-100_发布流程');
    assert.equal(bJobs[0].status, 'done');
    assert.equal(bJobs[0].result, 'remote result');
    const bTasks1 = B.listWorkflowTasks();
    const bSelf1 = bTasks1[0].targets.find((t) => t.machineId === B.pub.machineId);
    assert.equal(bSelf1.status, 'done');
    assert.equal(bSelf1.jobs[0].status, 'done');
    assert.equal(bSelf1.jobs[0].result, 'remote result');
    assert.equal(bTasks1[0].schedulerJobs[0].status, 'done');
    const pubTask = A.listWorkflowTasks()[0];
    assert.equal(pubTask.targets.find((t) => t.machineId === A.pub.machineId).local, true);
    assert.equal(pubTask.targets.find((t) => t.machineId === B.pub.machineId).local, false);
    assert.equal(pubTask.targets.find((t) => t.machineId === B.pub.machineId).jobs[0].result, 'remote result');
  } finally { await h.stop(); }
});

test('deleteWorkflowTask：删除发布任务并清理运行记录、触发清理钩子', async () => {
  const h = await createPairHarness({ skipSkills: true });
  try {
    const [A] = h.nodes;
    const dir = tmpDir('df-wfp-del-');
    A.workflowsTimerDir = path.join(dir, 'workflows_timer');
    A.setWorkflowCwdResolver(() => path.join(dir, 'a'));
    A.ensureGroup();
    A.setWorkflowExecutor(async ({ workflowIds }) => ({ ok: true, jobs: workflowIds.map((id) => ({ workflowId: id, schedulerTaskId: 'del-job-' + id })) }));
    const cleaned = [];
    A.setWorkflowCleaner((id) => cleaned.push(id));
    const pub = await A.publishWorkflowZip({ zip: wfZip([{ name: '100_待删/100_x.md', data: 'x' }]), fileName: 'del.zip', content: 'del content' });
    assert.equal(pub.code, 'ok');
    assert.ok(A.store.getWorkflowRun(pub.task.id));
    const r = A.deleteWorkflowTask(pub.task.id);
    assert.equal(r.code, 'ok');
    assert.equal(A.store.findWorkflowTask(pub.task.id), null);
    assert.equal(A.store.getWorkflowRun(pub.task.id), null);
    assert.deepEqual(cleaned, [pub.task.id]);
    assert.equal(A.deleteWorkflowTask(pub.task.id).code, 'not-found');
  } finally { await h.stop(); }
});

test('publishWorkflowZip：必填内容、只允许 zip 文件', async () => {
  const h = await createPairHarness({ skipSkills: true });
  try {
    const [A] = h.nodes;
    const dir = tmpDir('df-wfp-check-');
    A.workflowsTimerDir = path.join(dir, 'workflows_timer');
    A.setWorkflowCwdResolver(() => path.join(dir, 'a'));
    A.ensureGroup();
    const zip = wfZip([{ name: '100_校验/100_x.md', data: 'x' }]);
    const noContent = await A.publishWorkflowZip({ zip, fileName: 'ok.zip', content: '   ' });
    assert.equal(noContent.code, 'empty-content');
    const notZip = await A.publishWorkflowZip({ zip, fileName: 'bad.txt', content: 'content' });
    assert.equal(notZip.code, 'not-zip');
    const good = await A.publishWorkflowZip({ zip, fileName: 'ok.zip', content: 'content' });
    assert.equal(good.code, 'ok');
    assert.equal(A.store.findWorkflowTask(good.task.id).content, 'content');
  } finally { await h.stop(); }
});

test('离线成员发布时标记离线；重新上线轮询后补领任务并上报结果', async () => {
  const h = await createPairHarness({ skipSkills: true });
  try {
    const [A, B] = h.nodes;
    const dir = tmpDir('df-wfp-off-');
    A.workflowsTimerDir = path.join(dir, 'a', 'workflows_timer');
    B.workflowsTimerDir = path.join(dir, 'b', 'workflows_timer');
    A.setWorkflowCwdResolver(() => path.join(dir, 'a'));
    B.setWorkflowCwdResolver(() => path.join(dir, 'b'));
    A.verifyAccessToken = (tk) => tk === 'good';
    A.ensureGroup();
    await B.joinByLink({ host: '127.0.0.1', port: 39991, token: 'good' });
    A.peers = { get: () => null, list: () => ({}) };
    A.store.setMemberHeartbeat(B.pub.machineId, 1);
    const runsB = [];
    A.setWorkflowExecutor(async ({ workflowIds }) => ({ ok: true, jobs: workflowIds.map((id) => ({ workflowId: id, schedulerTaskId: 'a-job-' + id })) }));
    B.setWorkflowExecutor(async ({ taskId, workflowIds }) => {
      runsB.push({ taskId, workflowIds });
      return { ok: true, jobs: workflowIds.map((id) => ({ workflowId: id, schedulerTaskId: 'b-job-' + id })) };
    });
    B.setWorkflowAutoRun(true);

    const pub = await A.publishWorkflowZip({ zip: wfZip([{ name: '100_离线/100_x.md', data: 'x' }]), fileName: 'off.zip', content: 'offline content' });
    assert.equal(pub.code, 'ok');
    const target0 = A.store.findWorkflowTask(pub.task.id).targets.find((t) => t.machineId === B.pub.machineId);
    assert.equal(target0.online, false);
    assert.equal(target0.status, 'offline');

    // 离线期间客户端没跑过；重新连上后主动查询，拉到任务并执行，状态重置为待领取→执行中
    const poll = await B.pollWorkflowTasks();
    assert.equal(poll.results.length, 1);
    assert.equal(poll.results[0].code, 'ok');
    assert.equal(runsB.length, 1);
    assert.deepEqual(runsB[0].workflowIds, ['100_离线']);
    assert.ok(fs.existsSync(path.join(dir, 'b', 'temp', pub.task.id, '100_离线')));
    const target1 = A.store.findWorkflowTask(pub.task.id).targets.find((t) => t.machineId === B.pub.machineId);
    assert.equal(target1.online, true);
    assert.equal(target1.status, 'running');

    // 失败同样要回传给 Server：目标状态与错误信息落库
    await B.handleWorkflowJobDone({
      publishTaskId: pub.task.id, schedulerTaskId: 'b-job-100_离线', status: 'failed', error: 'boom',
    });
    const target2 = A.store.findWorkflowTask(pub.task.id).targets.find((t) => t.machineId === B.pub.machineId);
    assert.equal(target2.status, 'failed');
    assert.equal(target2.error, 'boom');
    assert.ok(target2.finishedAt > 0);
  } finally { await h.stop(); }
});

test('发布后新入群的成员自动补目标并可领取执行', async () => {
  const h = await createPairHarness({ skipSkills: true });
  try {
    const [A, B] = h.nodes;
    const dir = tmpDir('df-wfp-late-');
    A.workflowsTimerDir = path.join(dir, 'a', 'workflows_timer');
    B.workflowsTimerDir = path.join(dir, 'b', 'workflows_timer');
    A.setWorkflowCwdResolver(() => path.join(dir, 'a'));
    B.setWorkflowCwdResolver(() => path.join(dir, 'b'));
    A.verifyAccessToken = (tk) => tk === 'good';
    A.ensureGroup();
    A.setWorkflowExecutor(async ({ workflowIds }) => ({ ok: true, jobs: workflowIds.map((id) => ({ workflowId: id, schedulerTaskId: 'a-job-' + id })) }));
    const runsB = [];
    B.setWorkflowExecutor(async ({ taskId, workflowIds }) => {
      runsB.push({ taskId, workflowIds });
      return { ok: true, jobs: workflowIds.map((id) => ({ workflowId: id, schedulerTaskId: 'b-job-' + id })) };
    });
    B.setWorkflowAutoRun(true);
    const pub = await A.publishWorkflowZip({ zip: wfZip([{ name: '100_后入群/100_x.md', data: 'x' }]), fileName: 'late.zip', content: 'late content' });
    assert.equal(pub.code, 'ok');
    assert.equal(A.store.findWorkflowTask(pub.task.id).targets.some((t) => t.machineId === B.pub.machineId), false);

    const joined = await B.joinByLink({ host: '127.0.0.1', port: 39991, token: 'good' });
    assert.equal(joined.code, 'joined');
    const added = A.store.findWorkflowTask(pub.task.id).targets.find((t) => t.machineId === B.pub.machineId);
    assert.ok(added, '新成员入群后应补上任务目标');
    assert.equal(added.status, 'pending');

    const poll = await B.pollWorkflowTasks();
    assert.equal(poll.results.length, 1);
    assert.equal(poll.results[0].code, 'ok');
    assert.equal(runsB.length, 1);
    const running = A.store.findWorkflowTask(pub.task.id).targets.find((t) => t.machineId === B.pub.machineId);
    assert.equal(running.status, 'running');
  } finally { await h.stop(); }
});

test('成员做完了（成功/失败）要回报给 Server；成功回报 done', async () => {
  const h = await createPairHarness({ skipSkills: true });
  try {
    const [A, B] = h.nodes;
    const dir = tmpDir('df-wfp-done-');
    A.workflowsTimerDir = path.join(dir, 'a', 'workflows_timer');
    B.workflowsTimerDir = path.join(dir, 'b', 'workflows_timer');
    A.setWorkflowCwdResolver(() => path.join(dir, 'a'));
    B.setWorkflowCwdResolver(() => path.join(dir, 'b'));
    A.verifyAccessToken = (tk) => tk === 'good';
    A.ensureGroup();
    await B.joinByLink({ host: '127.0.0.1', port: 39991, token: 'good' });
    A.peers = { get: () => null, list: () => ({}) };
    A.setWorkflowExecutor(async () => ({ ok: true, jobs: [] }));
    B.setWorkflowExecutor(async ({ workflowIds }) => ({ ok: true, jobs: workflowIds.map((id) => ({ workflowId: id, schedulerTaskId: 'b-job-' + id })) }));
    B.setWorkflowAutoRun(true);
    const pub = await A.publishWorkflowZip({ zip: wfZip([{ name: '100_完成/100_x.md', data: 'x' }]), fileName: 'done.zip', content: 'done content' });
    assert.equal(pub.code, 'ok');
    const poll = await B.pollWorkflowTasks();
    assert.equal(poll.results[0].code, 'ok');
    await B.handleWorkflowJobDone({ publishTaskId: pub.task.id, schedulerTaskId: 'b-job-100_完成', status: 'done', result: 'ok' });
    const t = A.store.findWorkflowTask(pub.task.id).targets.find((x) => x.machineId === B.pub.machineId);
    assert.equal(t.status, 'done');
    assert.ok(t.finishedAt > 0);
  } finally { await h.stop(); }
});

test('未开启自动执行：查询待执行列表并提示新任务，拒绝后不再返回且 Mark 为 rejected', async () => {
  const h = await createPairHarness({ skipSkills: true });
  try {
    const [A, B] = h.nodes;
    const dir = tmpDir('df-wfp-prompt-');
    A.workflowsTimerDir = path.join(dir, 'a', 'workflows_timer');
    B.workflowsTimerDir = path.join(dir, 'b', 'workflows_timer');
    A.setWorkflowCwdResolver(() => path.join(dir, 'a'));
    B.setWorkflowCwdResolver(() => path.join(dir, 'b'));
    A.verifyAccessToken = (tk) => tk === 'good';
    A.ensureGroup();
    const joined = await B.joinByLink({ host: '127.0.0.1', port: 39991, token: 'good' });
    assert.equal(joined.code, 'joined');
    A.peers = { get: (id) => (id === B.pub.machineId ? { receivedAt: Date.now() } : null), list: () => ({}) };
    const events = [];
    B.events = { emit: (type, payload) => events.push({ type, payload }) };
    const runsB = [];
    B.setWorkflowExecutor(async ({ taskId, workflowIds }) => {
      runsB.push({ taskId, workflowIds });
      return { ok: true, jobs: workflowIds.map((id) => ({ workflowId: id, schedulerTaskId: 'b-job-' + id })) };
    });

    const pub = await A.publishWorkflowZip({ zip: wfZip([{ name: '100_提醒/100_x.md', data: 'x' }]), fileName: 'prompt.zip', content: '提醒内容' });
    assert.equal(pub.code, 'ok');
    const taskId = pub.task.id;

    const poll1 = await B.pollWorkflowTasks();
    assert.equal(poll1.enabled, false);
    assert.equal(poll1.results.length, 0);
    assert.equal(poll1.pending, 1);
    assert.equal(runsB.length, 0, '未开启自动执行不得运行工作流');
    assert.ok(!fs.existsSync(path.join(dir, 'b', 'share_workflow', taskId, 'prompt.zip')));
    const pending1 = B.listPendingWorkflowTasks();
    assert.equal(pending1.length, 1);
    assert.equal(pending1[0].id, taskId);
    assert.equal(pending1[0].content, '提醒内容');
    const prompts = () => events.filter((e) => e.type === 'workflow-prompt');
    assert.equal(prompts().length, 1, '首次发现新任务应发出提示事件');
    assert.equal(prompts()[0].payload.total, 1);

    const poll2 = await B.pollWorkflowTasks();
    assert.equal(poll2.pending, 1);
    assert.equal(prompts().length, 1, '同一任务不重复提示');
    assert.equal(runsB.length, 0);

    const rej = await B.rejectWorkflowTask(taskId);
    assert.equal(rej.code, 'ok');
    assert.equal(B.listPendingWorkflowTasks().length, 0);
    assert.equal(B.store.isWorkflowRejected(taskId), true);
    assert.equal(A.store.findWorkflowTask(taskId).targets.find((t) => t.machineId === B.pub.machineId).status, 'rejected');

    const poll3 = await B.pollWorkflowTasks();
    assert.equal(poll3.pending, 0);
    assert.equal(B.listPendingWorkflowTasks().length, 0);
    assert.equal(prompts().length, 1, '已拒绝的任务不再提示');
  } finally { await h.stop(); }
});

test('未开启自动执行：可对单条待执行任务立即执行，不改变全局自动执行开关', async () => {
  const h = await createPairHarness({ skipSkills: true });
  try {
    const [A, B] = h.nodes;
    const dir = tmpDir('df-wfp-runone-');
    A.workflowsTimerDir = path.join(dir, 'a', 'workflows_timer');
    B.workflowsTimerDir = path.join(dir, 'b', 'workflows_timer');
    A.setWorkflowCwdResolver(() => path.join(dir, 'a'));
    B.setWorkflowCwdResolver(() => path.join(dir, 'b'));
    A.verifyAccessToken = (tk) => tk === 'good';
    A.ensureGroup();
    const joined = await B.joinByLink({ host: '127.0.0.1', port: 39991, token: 'good' });
    assert.equal(joined.code, 'joined');
    A.peers = { get: (id) => (id === B.pub.machineId ? { receivedAt: Date.now() } : null), list: () => ({}) };
    const runsB = [];
    B.setWorkflowExecutor(async ({ taskId, workflowIds }) => {
      runsB.push({ taskId, workflowIds });
      return { ok: true, jobs: workflowIds.map((id) => ({ workflowId: id, schedulerTaskId: 'b-run-' + id })) };
    });

    const pub = await A.publishWorkflowZip({ zip: wfZip([{ name: '100_手动执行/100_x.md', data: 'x' }]), fileName: 'runone.zip', content: '手动执行内容' });
    assert.equal(pub.code, 'ok');
    const taskId = pub.task.id;

    await B.pollWorkflowTasks();
    assert.equal(B.isWorkflowAutoRun(), false);
    assert.equal(B.listPendingWorkflowTasks().length, 1);
    assert.equal(runsB.length, 0);

    const r = await B.runPendingWorkflowTask(taskId);
    assert.equal(r.code, 'ok');
    assert.equal(B.isWorkflowAutoRun(), false, '立即执行不应打开全局自动执行开关');
    assert.equal(runsB.length, 1);
    assert.equal(runsB[0].taskId, taskId);
    assert.deepEqual(runsB[0].workflowIds, ['100_手动执行']);
    assert.equal(B.listPendingWorkflowTasks().length, 0);
    assert.ok(fs.existsSync(path.join(dir, 'b', 'share_workflow', taskId, 'runone.zip')));
    assert.equal(A.store.findWorkflowTask(taskId).targets.find((t) => t.machineId === B.pub.machineId).status, 'running');
  } finally { await h.stop(); }
});
