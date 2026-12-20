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
  const r1 = extractWorkflowZip(first, { destDir: dir });
  assert.equal(r1.workflows.length, 1);
  assert.equal(r1.workflows[0].id, '100_测试流程');
  assert.equal(r1.workflows[0].label, '测试流程');
  assert.equal(fs.readFileSync(path.join(dir, '100_测试流程', '100_第一步.md'), 'utf8'), 'old');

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
    A.setWorkflowCwdResolver(() => dir);
    B.setWorkflowCwdResolver(() => dir);

    const zip = wfZip([{ name: '100_发布流程/100_执行步骤.md', data: '# step' }]);
    const pub = await A.publishWorkflowZip({ zip, fileName: 'flow.zip', content: '# 发布说明\n执行流程' });
    assert.equal(pub.code, 'ok');
    assert.equal(pub.task.content, '# 发布说明\n执行流程');
    const taskId = pub.task.id;

    // Master 本机已安装并开始执行，上传包与文本落到端口数据目录 share_workflow/<taskId>/
    assert.ok(fs.existsSync(path.join(A.workflowsTimerDir, '100_发布流程', '100_执行步骤.md')));
    const shareDir = path.join(dir, 'a', 'share_workflow', taskId);
    assert.ok(fs.existsSync(path.join(shareDir, 'flow.zip')), 'share_workflow 保存上传 zip');
    assert.equal(fs.readFileSync(path.join(shareDir, 'workflow-content.md'), 'utf8'), '# 发布说明\n执行流程');
    assert.ok(fs.existsSync(path.join(shareDir, '100_发布流程', '100_执行步骤.md')), 'share_workflow 保存工作流文件');
    assert.equal(runsA.length, 1);
    assert.deepEqual(runsA[0].workflowIds, ['100_发布流程']);
    assert.equal(A.store.getWorkflowRun(taskId).status, 'running');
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
    assert.ok(fs.existsSync(path.join(B.workflowsTimerDir, '100_发布流程', '100_执行步骤.md')));
    assert.ok(fs.existsSync(path.join(dir, 'b', 'share_workflow', taskId, 'flow.zip')), '成员侧 share_workflow 保存收到的 zip');
    assert.equal(fs.readFileSync(path.join(dir, 'b', 'share_workflow', taskId, 'workflow-content.md'), 'utf8'), '# 发布说明\n执行流程');
    assert.equal(runsB.length, 1);
    const runB = B.store.getWorkflowRun(taskId);
    assert.equal(runB.status, 'running');
    assert.equal(runB.hubId, A.pub.machineId);
    assert.equal(A.store.findWorkflowTask(taskId).targets.find((t) => t.machineId === B.pub.machineId).status, 'running');

    // 重复轮询：本机已有标签，不再重复执行
    const pollAgain = await B.pollWorkflowTasks();
    assert.equal(pollAgain.results.length, 0);
    assert.equal(runsB.length, 1);

    // 执行完成反馈回 Master
    await A.handleWorkflowJobDone({ publishTaskId: taskId, schedulerTaskId: 'a-job-100_发布流程', status: 'done' });
    await B.handleWorkflowJobDone({ publishTaskId: taskId, schedulerTaskId: 'b-job-100_发布流程', status: 'done' });
    const task = A.store.findWorkflowTask(taskId);
    assert.equal(task.targets.find((t) => t.machineId === A.pub.machineId).status, 'done');
    assert.equal(task.targets.find((t) => t.machineId === B.pub.machineId).status, 'done');
    assert.equal(task.targets.find((t) => t.machineId === B.pub.machineId).finishedAt > 0, true);
  } finally { await h.stop(); }
});

test('publishWorkflowZip：必填内容、只允许 zip 文件', async () => {
  const h = await createPairHarness({ skipSkills: true });
  try {
    const [A] = h.nodes;
    A.workflowsTimerDir = path.join(tmpDir('df-wfp-check-'), 'workflows_timer');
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

test('离线成员不进入下发：轮询拿不到任务、状态标记离线', async () => {
  const h = await createPairHarness({ skipSkills: true });
  try {
    const [A, B] = h.nodes;
    const dir = tmpDir('df-wfp-off-');
    A.workflowsTimerDir = path.join(dir, 'a', 'workflows_timer');
    B.workflowsTimerDir = path.join(dir, 'b', 'workflows_timer');
    A.verifyAccessToken = (tk) => tk === 'good';
    A.ensureGroup();
    await B.joinByLink({ host: '127.0.0.1', port: 39991, token: 'good' });
    A.peers = { get: () => null, list: () => ({}) };
    A.setWorkflowExecutor(async () => ({ ok: true, jobs: [] }));
    B.setWorkflowExecutor(async () => ({ ok: true, jobs: [] }));
    B.setWorkflowAutoRun(true);

    const pub = await A.publishWorkflowZip({ zip: wfZip([{ name: '100_离线/100_x.md', data: 'x' }]), fileName: 'off.zip', content: 'offline content' });
    assert.equal(pub.code, 'ok');
    const target = A.store.findWorkflowTask(pub.task.id).targets.find((t) => t.machineId === B.pub.machineId);
    assert.equal(target.online, false);
    assert.equal(target.status, 'offline');
    const poll = await B.pollWorkflowTasks();
    assert.equal(poll.results.length, 0);
    assert.equal(fs.existsSync(path.join(B.workflowsTimerDir, '100_离线')), false);
  } finally { await h.stop(); }
});
