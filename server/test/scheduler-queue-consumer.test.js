import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { SchedulerStore } from '../scheduler/store.js';
import { createConsumer, resolveTaskCwd } from '../scheduler/queue/consumer.js';
import { createAiWorkflow } from '../scheduler/ai-workflow.js';

function tmp() { return fs.mkdtempSync(path.join(os.tmpdir(), 'qcons-')); }

test('普通命令：输出作为 prompt 再执行 AI，并写回成功与报告', async () => {
  const dir = tmp();
  const store = new SchedulerStore({ dir });
  const task = store.createTask({
    name: 'a', type: 'shell', command: 'echo', schedule: { mode: 'interval', interval: { every: 1, unit: 'hour' } },
  }).task;
  const snap = { task, trigger: 'schedule', scheduledAt: 1, createMachineId: 'm1' };
  let completed = null;
  const queue = {
    claim: async () => ({
      jobId: 'j1', partitionId: 0, paramStr: JSON.stringify(snap), maxRunMilliSecond: 1000,
    }),
    parseParam: async (job) => JSON.parse(job.paramStr),
    complete: async (id, r) => { completed = { id, ...r }; },
    listJobs: async () => [],
  };
  const specs = [];
  const runner = {
    run: async ({ spec, onData }) => {
      specs.push(spec);
      if (specs.length === 2) {
        onData?.('{"type":"error","sessionID":"ses_test_1"}\n');
        onData?.('{"type":"text","sessionID":"ses_test_1","part":{"text":"# 结果"}}\n');
        const fi = spec.args.indexOf('--file');
        const runDir = fi > 0 ? path.dirname(spec.args[fi + 1]) : '';
        if (runDir) fs.writeFileSync(path.join(runDir, 'agent-result.json'), JSON.stringify({ status: 'success', summary: 'ok' }), 'utf8');
      }
      return specs.length === 1
        ? { exitCode: 0, timedOut: false, durationMs: 3, stdout: 'collected output' }
        : { exitCode: 0, timedOut: false, durationMs: 4, stdout: 'ai done' };
    },
    stop: () => true,
  };
  const c = createConsumer({
    queue, store, runner, worker: { id: 'm1:scheduler.jobs', hostport: 'w:1', machineId: 'm1' },
    aiPromptLoader: () => '', now: () => 1000, pollMs: 999999,
  });
  await c.runOnce(0);
  assert.equal(specs.length, 2);
  const fi = specs[1].args.indexOf('--file');
  assert.ok(fi > 0);
  const promptPath = specs[1].args[fi + 1];
  assert.match(fs.readFileSync(promptPath, 'utf8'), /collected output/);
  assert.equal(completed.status, 1);
  assert.equal(completed.result.shellExitCode, 0);
  assert.equal(completed.result.aiExitCode, 0);
  assert.equal(completed.result.ngaSessionId, 'ses_test_1');
  assert.equal(completed.result.reportId, 'j1');
  assert.ok(completed.result.reportMarkdown.includes('结果'));
  const resultJson = JSON.parse(fs.readFileSync(store.reportPath(path.join(task.id, 'j1', 'result.json')), 'utf8'));
  assert.equal(resultJson.status, 'success');
  assert.equal(resultJson.statusCode, 1);
  assert.notEqual(resultJson.statusText, 'running');
  assert.equal(resultJson.agentResult.status, 'success');
  assert.equal(resultJson.agentResultStatus, 'success');
  assert.equal(resultJson.reportId, 'j1');
  assert.equal(resultJson.ngaSessionId, 'ses_test_1');
});

test('命令执行使用实时解析的默认 CLI Agent，任务指定 agentId 时优先覆盖', async () => {
  const dir = tmp();
  const store = new SchedulerStore({ dir });
  const task = store.createTask({
    name: 'a', type: 'shell', command: 'echo', schedule: { mode: 'interval', interval: { every: 1, unit: 'hour' } },
  }).task;
  let current = { id: 'def1', bin: 'bin-default-1' };
  const specs = [];
  const completed = [];
  const pending = [
    { jobId: 'j1', task },
    { jobId: 'j2', task: { ...task, agentId: 'custom' } },
    { jobId: 'j3', task },
  ];
  const queue = {
    claim: async () => {
      const x = pending.shift();
      if (!x) return null;
      return { jobId: x.jobId, partitionId: 0, paramStr: JSON.stringify({ task: x.task, trigger: 'manual', scheduledAt: 1 }), maxRunMilliSecond: 1000 };
    },
    parseParam: async (job) => JSON.parse(job.paramStr),
    complete: async (id, r) => { completed.push({ id, ...r }); },
    listJobs: async () => [],
  };
  const runner = {
    run: async ({ spec }) => {
      specs.push(spec);
      if (spec.bin.startsWith('bin-')) {
        const fi = spec.args.indexOf('--file');
        const runDir = fi > 0 ? path.dirname(spec.args[fi + 1]) : '';
        if (runDir) fs.writeFileSync(path.join(runDir, 'agent-result.json'), JSON.stringify({ status: 'success', summary: 'ok' }), 'utf8');
        return { exitCode: 0, timedOut: false, durationMs: 2, stdout: 'ai done' };
      }
      return { exitCode: 0, timedOut: false, durationMs: 1, stdout: 'out' };
    },
    stop: () => true,
  };
  const resolveAgent = (id) => (id === 'custom' ? { id: 'custom', bin: 'bin-custom' } : current);
  const c = createConsumer({
    queue, store, runner, worker: { id: 'm1:scheduler.jobs', hostport: 'w:1', machineId: 'm1' },
    aiPromptLoader: () => '', now: () => 1000, pollMs: 999999, resolveAgent,
  });
  await c.runOnce(0);
  current = { id: 'def2', bin: 'bin-default-2' };
  await c.runOnce(0);
  await c.runOnce(0);
  const aiBins = specs.map((s) => s.bin).filter((b) => b.startsWith('bin-'));
  assert.deepEqual(aiBins, ['bin-default-1', 'bin-custom', 'bin-default-2']);
  assert.deepEqual(completed.map((x) => x.result.agentId), ['def1', 'custom', 'def2']);
});

test('AI 命令通过回调回写最终状态与结果', async () => {
  const dir = tmp();
  const store = new SchedulerStore({ dir });
  const task = store.createTask({
    name: 'ai', type: 'ai', ai: { source: 'prompt', prompt: 'do it' }, schedule: { mode: 'interval', interval: { every: 1, unit: 'hour' } },
  }).task;
  const snap = { task, trigger: 'manual', scheduledAt: 1, createMachineId: 'm1' };
  let callbackStatus = null;
  let callbackResult = null;
  let completed = null;
  const queue = {
    claim: async () => ({ jobId: 'j2', partitionId: 0, paramStr: JSON.stringify(snap), maxRunMilliSecond: 1000 }),
    parseParam: async (job) => JSON.parse(job.paramStr),
    complete: async (id, r) => { completed = { id, ...r }; },
    listJobs: async () => [],
    getJob: async () => ({ jobId: 'j2', status: callbackStatus ?? 3, result: callbackResult }),
    applyCallback: async (_id, patch) => { callbackStatus = patch.status ?? callbackStatus; callbackResult = patch.result ?? callbackResult; return { ok: true }; },
  };
  let consumer = null;
  const runner = {
    run: async ({ spec }) => {
      const fi = spec.args.indexOf('--file');
      assert.ok(fi > 0);
      assert.match(fs.readFileSync(spec.args[fi + 1], 'utf8'), /do it/);
      await consumer.handleCallback('j2', spec.env.DEVFLOW_JOB_TOKEN, { status: 'success', result: { reportMarkdown: '# ai report' } });
      return { exitCode: 0, timedOut: false, durationMs: 4, stdout: '' };
    },
    stop: () => true,
  };
  consumer = createConsumer({
    queue, store, runner, worker: { id: 'm1:scheduler.jobs', hostport: 'w:1', machineId: 'm1' },
    aiPromptLoader: () => '', now: () => 1000, pollMs: 999999,
  });
  await consumer.runOnce(0);
  assert.equal(callbackStatus, 1);
  assert.ok(callbackResult.includes('ai report'));
  assert.equal(completed, null);
});

test('一次性 AI 任务：执行数据库记录的临时工作流目录（不扫描）', async () => {
  const dir = tmp();
  const store = new SchedulerStore({ dir });
  const wf = createAiWorkflow({ dataDir: path.dirname(store.dir), prompt: '写一段说明' });
  const task = store.createTask({
    name: 'once-ai', type: 'ai',
    ai: { source: 'prompt', prompt: '写一段说明', workflowDir: wf.dir },
    once: true, schedule: { mode: 'interval', interval: { every: 365, unit: 'day' } },
  }).task;
  const snap = { task, trigger: 'manual', scheduledAt: 1, createMachineId: 'm1' };
  let completed = null;
  const queue = {
    claim: async () => ({ jobId: 'j9', partitionId: 0, paramStr: JSON.stringify(snap), maxRunMilliSecond: 1000 }),
    parseParam: async (job) => JSON.parse(job.paramStr),
    complete: async (id, r) => { completed = { id, ...r }; },
    listJobs: async () => [],
    getJob: async () => ({ jobId: 'j9', status: 3, result: null }),
  };
  const specs = [];
  const runner = {
    run: async ({ spec }) => { specs.push(spec); return { exitCode: 0, timedOut: false, durationMs: 2, stdout: '' }; },
    stop: () => true,
  };
  const c = createConsumer({
    queue, store, runner, worker: { id: 'm1:scheduler.jobs', hostport: 'w:1', machineId: 'm1' },
    aiPromptLoader: () => '', now: () => 1000, pollMs: 999999,
  });
  await c.runOnce(0);
  assert.equal(specs.length, 1);
  assert.equal(specs[0].bin, process.execPath);
  assert.ok(String(specs[0].args[0]).endsWith('run-workflow-steps.mjs'));
  assert.ok(specs[0].args.includes(`--dir=${path.dirname(wf.dir)}`));
  assert.ok(specs[0].args.includes(`--workflow=${path.basename(wf.dir)}`));
  assert.equal(specs[0].env.DEVFLOW_CODEGEN_AGENT, 'opencode');
  assert.ok(fs.existsSync(path.join(wf.dir, '100_提示词.md')), '工作流文件应保留');
  assert.equal(completed.status, 1);
});

test('工作流任务带已有 sessionId 与 workflowStart 续跑，并回读 workflow-state', async () => {
  const dir = tmp();
  const store = new SchedulerStore({ dir });
  const wfDir = fs.mkdtempSync(path.join(os.tmpdir(), 'wfs-'));
  fs.writeFileSync(path.join(wfDir, '100_a.md'), 'a');
  fs.writeFileSync(path.join(wfDir, '200_b.md'), 'b');
  const task = store.createTask({
    name: 'wf-continue', type: 'ai',
    ai: { source: 'prompt', prompt: 'guide', workflowDir: wfDir, sessionId: 'ses_prev', workflowStart: 1 },
    once: true, schedule: { mode: 'interval', interval: { every: 1, unit: 'hour' } },
  }).task;
  const snap = { task, trigger: 'manual', scheduledAt: 1, createMachineId: 'm1' };
  const queue = {
    claim: async () => ({ jobId: 'jw', partitionId: 0, paramStr: JSON.stringify(snap), maxRunMilliSecond: 1000 }),
    parseParam: async (job) => JSON.parse(job.paramStr),
    complete: async () => {},
    listJobs: async () => [],
    getJob: async () => ({ jobId: 'jw', status: 3, result: null }),
  };
  const specs = [];
  const runner = {
    run: async ({ spec }) => {
      specs.push(spec);
      const stArg = spec.args.find((a) => String(a).startsWith('--state='));
      if (stArg) {
        const stFile = stArg.slice('--state='.length);
        fs.mkdirSync(path.dirname(stFile), { recursive: true });
        fs.writeFileSync(stFile, JSON.stringify({ total: 2, startIndex: 1, currentIndex: 1, completedThrough: 0, sessionId: 'ses_prev', status: 'done' }));
      }
      return { exitCode: 0, timedOut: false, durationMs: 1, stdout: '' };
    },
    stop: () => true,
  };
  const c = createConsumer({
    queue, store, runner, worker: { id: 'm1:scheduler.jobs', hostport: 'w:1', machineId: 'm1' },
    aiPromptLoader: () => '', now: () => 1000, pollMs: 999999,
  });
  await c.runOnce(0);
  assert.equal(specs.length, 1);
  assert.ok(specs[0].args.includes('--session=ses_prev'));
  assert.ok(specs[0].args.includes('--start=1'));
});

test('一次性任务把最近一次 session 绑定回衍生它的定时任务', async () => {
  const dir = tmp();
  const store = new SchedulerStore({ dir });
  const timer = store.createTask({
    name: 'timer', type: 'ai', ai: { source: 'prompt', prompt: 'p' },
    schedule: { mode: 'interval', interval: { every: 1, unit: 'hour' } },
  }).task;
  const task = store.createTask({
    name: 'one', type: 'ai', ai: { source: 'prompt', prompt: 'p' }, once: true, timerTaskId: timer.id,
    schedule: { mode: 'interval', interval: { every: 365, unit: 'day' } },
  }).task;
  const snap = { task, trigger: 'manual', scheduledAt: 1, createMachineId: 'm1' };
  const queue = {
    claim: async () => ({ jobId: 'jb', partitionId: 0, paramStr: JSON.stringify(snap), maxRunMilliSecond: 1000 }),
    parseParam: async (job) => JSON.parse(job.paramStr),
    complete: async () => {},
    listJobs: async () => [],
    getJob: async () => ({ jobId: 'jb', status: 3, result: null }),
  };
  const runner = {
    run: async ({ onData }) => { onData?.('{"type":"text","sessionID":"ses_bound"}\n'); return { exitCode: 0, timedOut: false, durationMs: 1, stdout: '' }; },
    stop: () => true,
  };
  const c = createConsumer({
    queue, store, runner, worker: { id: 'm1:scheduler.jobs', hostport: 'w:1', machineId: 'm1' },
    aiPromptLoader: () => '', now: () => 1000, pollMs: 999999,
  });
  await c.runOnce(0);
  assert.equal(store.getTask(timer.id).lastSessionId, 'ses_bound');
});

test('AI 任务无动作被 nudge 时用同一 session 重新发送继续提示词', async () => {
  const dir = tmp();
  const store = new SchedulerStore({ dir });
  const task = store.createTask({
    name: 'nudge-ai', type: 'ai', ai: { source: 'prompt', prompt: 'do it' },
    schedule: { mode: 'interval', interval: { every: 1, unit: 'hour' } },
  }).task;
  const snap = { task, trigger: 'manual', scheduledAt: 1, createMachineId: 'm1' };
  const specs = [];
  let resolveFirst = null;
  let completed = null;
  const queue = {
    parseParam: async (job) => JSON.parse(job.paramStr),
    complete: async (id, r) => { completed = { id, ...r }; },
    listJobs: async () => [],
    getJob: async () => ({ jobId: 'jn1', status: 3, result: null }),
  };
  const runner = {
    run: async ({ spec, onData }) => {
      specs.push(spec);
      if (specs.length === 1) {
        onData?.('{"type":"text","sessionID":"ses_n1"}\n');
        await new Promise((resolve) => { resolveFirst = resolve; });
        return { exitCode: null, timedOut: false, durationMs: 1, stdout: '' };
      }
      try {
        const ctx = JSON.parse(fs.readFileSync(spec.env.DEVFLOW_RUN_CONTEXT, 'utf8'));
        fs.writeFileSync(ctx.agentResultPath, JSON.stringify({ status: 'success', summary: 'ok' }), 'utf8');
      } catch { /* ignore */ }
      return { exitCode: 0, timedOut: false, durationMs: 1, stdout: '' };
    },
    stop: () => { try { resolveFirst?.(); } catch { /* ignore */ } return true; },
  };
  const consumer = createConsumer({
    queue, store, runner, worker: { id: 'm1:scheduler.jobs', hostport: 'w:1', machineId: 'm1' },
    aiPromptLoader: () => '', pollMs: 999999,
  });
  const running = consumer.execute({ jobId: 'jn1', paramStr: JSON.stringify(snap), maxRunMilliSecond: 60000 });
  for (let i = 0; i < 50 && !specs.length; i += 1) await new Promise((r) => setTimeout(r, 10));
  assert.equal(specs.length, 1);
  assert.equal(await consumer.nudgeJob('jn1', { prompt: 'continue' }), true);
  await running;
  assert.equal(specs.length, 2);
  const si = specs[1].args.indexOf('--session');
  assert.ok(si > 0, '续跑应带同一 session');
  assert.equal(specs[1].args[si + 1], 'ses_n1');
  assert.ok(specs[1].args.join(' ').includes('继续执行') || specs[1].args.join(' ').includes('Continue executing'));
  assert.equal(completed?.status, 1);
});

test('AI 任务缺少固定格式结果时后台追问；返回 failed 时即使 exit 0 也判失败', async () => {
  const dir = tmp();
  const store = new SchedulerStore({ dir });
  const task = store.createTask({
    name: 'result-check', type: 'ai', ai: { source: 'prompt', prompt: 'run this' },
    once: true, schedule: { mode: 'interval', interval: { every: 1, unit: 'hour' } },
  }).task;
  const snap = { task, trigger: 'manual', scheduledAt: 1, createMachineId: 'm1' };
  let completed = null;
  const queue = {
    claim: async () => ({ jobId: 'jr', partitionId: 0, paramStr: JSON.stringify(snap), maxRunMilliSecond: 1000 }),
    parseParam: async (job) => JSON.parse(job.paramStr),
    complete: async (id, r) => { completed = { id, ...r }; },
    listJobs: async () => [],
    getJob: async () => ({ jobId: 'jr', status: 3, result: null }),
  };
  const prompts = [];
  const runner = {
    run: async ({ spec, onData }) => {
      const fi = spec.args.indexOf('--file');
      const jf = spec.args.indexOf('--format');
      const promptText = fi > 0 ? fs.readFileSync(spec.args[fi + 1], 'utf8') : String((jf > 0 ? spec.args[jf - 1] : spec.args.at(-1)) || '');
      prompts.push(promptText);
      if (prompts.length === 1) {
        onData?.('{"type":"text","sessionID":"ses_res"}\n');
        return { exitCode: 0, timedOut: false, durationMs: 1, stdout: '' };
      }
      const ctxFile = spec.env && spec.env.DEVFLOW_RUN_CONTEXT;
      const ctx = ctxFile ? JSON.parse(fs.readFileSync(ctxFile, 'utf8')) : {};
      if (ctx.agentResultPath) fs.writeFileSync(ctx.agentResultPath, JSON.stringify({ status: 'failed', summary: 'bad', error: 'verify failed' }), 'utf8');
      return { exitCode: 0, timedOut: false, durationMs: 1, stdout: '' };
    },
    stop: () => true,
  };
  const c = createConsumer({
    queue, store, runner, worker: { id: 'm1:scheduler.jobs', hostport: 'w:1', machineId: 'm1' },
    aiPromptLoader: () => '', now: () => 1000, pollMs: 999999,
  });
  await c.runOnce(0);
  assert.equal(prompts.length, 2, '第一次执行未写结果后应自动追问一次');
  assert.match(prompts[0], /result_contract|结果输出要求|Result output requirement/i);
  assert.match(prompts[1], /agent-result\.json/);
  assert.equal(completed.status, 2);
  assert.equal(completed.result.status, 'failed');
  assert.equal(completed.result.error, 'verify failed');
  assert.equal(completed.result.agentResultStatus, 'failed');
});

test('AI 任务退出但未写结果时定期用同一 session 发送继续命令直到写出 success', async () => {
  const dir = tmp();
  const store = new SchedulerStore({ dir });
  const task = store.createTask({
    name: 'result-retry', type: 'ai', ai: { source: 'prompt', prompt: 'do it' },
    once: true, schedule: { mode: 'interval', interval: { every: 1, unit: 'hour' } },
  }).task;
  const snap = { task, trigger: 'manual', scheduledAt: 1, createMachineId: 'm1' };
  let completed = null;
  const queue = {
    claim: async () => ({ jobId: 'jrr', partitionId: 0, paramStr: JSON.stringify(snap), maxRunMilliSecond: 60000 }),
    parseParam: async (job) => JSON.parse(job.paramStr),
    complete: async (id, r) => { completed = { id, ...r }; },
    listJobs: async () => [],
    getJob: async () => ({ jobId: 'jrr', status: 3, result: null }),
  };
  const prompts = [];
  const sessions = [];
  const runner = {
    run: async ({ spec, onData }) => {
      const fi = spec.args.indexOf('--file');
      prompts.push(fi > 0 ? fs.readFileSync(spec.args[fi + 1], 'utf8') : String(spec.args.at(-3) || ''));
      const si = spec.args.indexOf('--session');
      sessions.push(si >= 0 ? spec.args[si + 1] : '');
      if (prompts.length === 1) {
        onData?.('{"type":"text","sessionID":"ses_rr"}\n');
        return { exitCode: 0, timedOut: false, durationMs: 1, stdout: '' };
      }
      const ctx = JSON.parse(fs.readFileSync(spec.env.DEVFLOW_RUN_CONTEXT, 'utf8'));
      if (prompts.length >= 3) fs.writeFileSync(ctx.agentResultPath, JSON.stringify({ status: 'success', summary: 'ok' }), 'utf8');
      return { exitCode: 0, timedOut: false, durationMs: 1, stdout: '' };
    },
    stop: () => true,
  };
  const oldWait = process.env.DEVFLOW_RESULT_WAIT_MS;
  process.env.DEVFLOW_RESULT_WAIT_MS = '10';
  try {
    const c = createConsumer({
      queue, store, runner, worker: { id: 'm1:scheduler.jobs', hostport: 'w:1', machineId: 'm1' },
      aiPromptLoader: () => '', pollMs: 999999,
    });
    await c.runOnce(0);
  } finally {
    if (oldWait == null) delete process.env.DEVFLOW_RESULT_WAIT_MS;
    else process.env.DEVFLOW_RESULT_WAIT_MS = oldWait;
  }
  assert.equal(prompts.length, 3, '未写结果应被定期追问，写成功后停止');
  assert.equal(sessions[1], 'ses_rr', '续跑应带同一 session');
  assert.equal(sessions[2], 'ses_rr');
  assert.match(prompts[1], /agent-result\.json/);
  assert.equal(completed?.status, 1);
  assert.equal(completed.result.agentResultStatus, 'success');
});

test('定时任务一次性副本：先跑引导词，再按编号从前到后、用 sessionId 续跑提示词', async () => {
  const dir = tmp();
  const store = new SchedulerStore({ dir });
  const wfDir = fs.mkdtempSync(path.join(os.tmpdir(), 'wfg-'));
  fs.writeFileSync(path.join(wfDir, '100_a.md'), 'a');
  fs.writeFileSync(path.join(wfDir, '200_b.md'), 'b');
  const task = store.createTask({
    name: 't', type: 'ai',
    ai: { source: 'prompt', prompt: '引导内容', workflowDir: wfDir, guide: true },
    once: true, schedule: { mode: 'interval', interval: { every: 1, unit: 'hour' } },
  }).task;
  const snap = { task, trigger: 'manual', scheduledAt: 1, createMachineId: 'm1' };
  const queue = {
    claim: async () => ({ jobId: 'jg', partitionId: 0, paramStr: JSON.stringify(snap), maxRunMilliSecond: 1000 }),
    parseParam: async (job) => JSON.parse(job.paramStr),
    complete: async () => {},
    listJobs: async () => [],
    getJob: async () => ({ jobId: 'jg', status: 3, result: null }),
  };
  const specs = [];
  const runner = {
    run: async ({ spec, onData }) => {
      specs.push(spec);
      if (specs.length === 1) onData?.('{"type":"text","sessionID":"ses_g"}\n');
      return { exitCode: 0, timedOut: false, durationMs: 1, stdout: '' };
    },
    stop: () => true,
  };
  const c = createConsumer({
    queue, store, runner, worker: { id: 'm1:scheduler.jobs', hostport: 'w:1', machineId: 'm1' },
    aiPromptLoader: () => '', now: () => 1000, pollMs: 999999,
  });
  await c.runOnce(0);
  assert.equal(specs.length, 2, '先引导词再工作流');
  assert.ok(specs[0].args.includes('--file'), '第一步是引导词');
  assert.ok(String(specs[1].args[0]).endsWith('run-workflow-steps.mjs'));
  assert.ok(specs[1].args.includes('--session=ses_g'), '按引导得到的 sessionId 续跑');
});

test('published workflow: claudecode 默认 agent 使用 -p 模板并标记 claude family', async () => {
  const dir = tmp();
  const store = new SchedulerStore({ dir });
  const wf = createAiWorkflow({ dataDir: path.dirname(store.dir), prompt: 'do it' });
  const projectCwd = path.join(dir, 'project');
  const task = store.createTask({
    name: 'pub-claude', type: 'ai', runCwd: wf.dir,
    ai: { source: 'prompt', prompt: '', workflowDir: wf.dir, workflowProjectCwd: projectCwd, workflowPublishTaskId: 'pub-c' },
    once: true, schedule: { mode: 'interval', interval: { every: 365, unit: 'day' } },
  }).task;
  const snap = { task, trigger: 'manual', scheduledAt: 1, createMachineId: 'm1' };
  const queue = {
    claim: async () => ({ jobId: 'jpc', partitionId: 0, paramStr: JSON.stringify(snap), maxRunMilliSecond: 1000 }),
    parseParam: async (job) => JSON.parse(job.paramStr),
    complete: async () => {},
    listJobs: async () => [],
    getJob: async () => ({ jobId: 'jpc', status: 3, result: null }),
    applyCallback: async () => ({ ok: true }),
  };
  const specs = [];
  const runner = {
    run: async ({ spec }) => {
      specs.push(spec);
      const st = spec.args.find((a) => String(a).startsWith('--state='));
      if (st) fs.writeFileSync(String(st).slice(8), JSON.stringify({ workflow: path.basename(wf.dir), total: 1, completedThrough: 0, sessionId: '11111111-1111-4111-8111-111111111111', status: 'done' }), 'utf8');
      const ar = spec.env && spec.env.DEVFLOW_AGENT_RESULT_PATH;
      if (ar) fs.writeFileSync(ar, JSON.stringify({ status: 'success', summary: 'ok' }), 'utf8');
      return { exitCode: 0, timedOut: false, durationMs: 2, stdout: '' };
    },
    stop: () => true,
  };
  const resolveAgent = () => ({ id: 'claudecode', cmd: 'claudecode', bin: 'claudecode', resume: 'claude', runArgs: '' });
  const c = createConsumer({
    queue, store, runner, worker: { id: 'm1:scheduler.jobs', hostport: 'w:1', machineId: 'm1' },
    aiPromptLoader: () => '', now: () => 1000, pollMs: 999999, resolveAgent,
  });
  await c.runOnce(0);
  assert.equal(specs.length, 1);
  assert.equal(specs[0].env.DEVFLOW_CODEGEN_AGENT, 'claudecode');
  assert.equal(specs[0].env.DEVFLOW_CODEGEN_ARGS, '-p {prompt}');
  assert.equal(specs[0].env.DEVFLOW_CODEGEN_AGENT_FAMILY, 'claude');
  assert.equal(specs[0].cwd, wf.dir, '任务工作目录为正在执行的任务目录');
  assert.ok(specs[0].args.includes(`--cwd=${wf.dir}`));
  const hint = fs.readFileSync(path.join(wf.dir, '000_系统提示词.md'), 'utf8');
  assert.ok(hint.includes(projectCwd), '原项目工作目录保留在提示词中');
});

test('published workflow: strict agent-result contract enabled, records agentId/session in result and registry', async () => {
  const dir = tmp();
  const store = new SchedulerStore({ dir });
  const wf = createAiWorkflow({ dataDir: path.dirname(store.dir), prompt: 'do it' });
  const task = store.createTask({
    name: 'pub-wf', type: 'ai',
    ai: { source: 'prompt', prompt: '', workflowDir: wf.dir, workflowPublishTaskId: 'pub-1' },
    once: true, schedule: { mode: 'interval', interval: { every: 365, unit: 'day' } },
  }).task;
  const snap = { task, trigger: 'manual', scheduledAt: 1, createMachineId: 'm1' };
  let completed = null;
  const queue = {
    claim: async () => ({ jobId: 'jpub', partitionId: 0, paramStr: JSON.stringify(snap), maxRunMilliSecond: 1000 }),
    parseParam: async (job) => JSON.parse(job.paramStr),
    complete: async (id, r) => { completed = { id, ...r }; },
    listJobs: async () => [],
    getJob: async () => ({ jobId: 'jpub', status: 3, result: null }),
    applyCallback: async () => ({ ok: true }),
  };
  const specs = [];
  const runner = {
    run: async ({ spec }) => {
      specs.push(spec);
      const st = spec.args.find((a) => String(a).startsWith('--state='));
      if (st) fs.writeFileSync(String(st).slice(8), JSON.stringify({ workflow: path.basename(wf.dir), total: 1, completedThrough: 0, sessionId: 'ses_pub', status: 'done' }), 'utf8');
      const ar = spec.env && spec.env.DEVFLOW_AGENT_RESULT_PATH;
      if (ar) fs.writeFileSync(ar, JSON.stringify({ status: 'success', summary: 'ok' }), 'utf8');
      return { exitCode: 0, timedOut: false, durationMs: 2, stdout: '' };
    },
    stop: () => true,
  };
  const recorded = [];
  const registry = { recordSession: (sid, entry) => { recorded.push({ sid, entry }); } };
  const c = createConsumer({
    queue, store, runner, agentId: 'nga', agentRegistry: registry,
    worker: { id: 'm1:scheduler.jobs', hostport: 'w:1', machineId: 'm1' },
    aiPromptLoader: () => '', now: () => 1000, pollMs: 999999,
  });
  await c.runOnce(0);
  assert.equal(specs.length, 1);
  assert.ok(String(specs[0].env.DEVFLOW_AGENT_RESULT_PATH).endsWith('agent-result.json'), 'published workflow must enforce agent-result.json');
  assert.equal(completed.status, 1);
  assert.equal(completed.result.agentId, 'nga');
  assert.equal(completed.result.workflowState.sessionId, 'ses_pub');
  assert.equal(completed.result.agentResultStatus, 'success');
  assert.equal(completed.result.agentResultMissing, undefined);
  assert.equal(recorded.length, 1);
  assert.equal(recorded[0].sid, 'ses_pub');
  assert.equal(recorded[0].entry.agentId, 'nga');
});

test('任务工作目录优先取任务声明的项目路径而非进程安装目录', () => {
  assert.equal(resolveTaskCwd({ type: 'init', init: { base: 'D:/root/victoria' } }), path.resolve('D:/root/victoria'));
  assert.equal(resolveTaskCwd({ type: 'docscan', docscan: { base: 'D:/root/victoria' } }), path.resolve('D:/root/victoria'));
  assert.equal(resolveTaskCwd({ type: 'codegen', codegen: { codeDir: 'D:/root/victoria' } }), path.resolve('D:/root/victoria'));
  assert.equal(resolveTaskCwd({ type: 'ai', ai: { workflowProjectCwd: 'D:/root/victoria' } }), path.resolve('D:/root/victoria'));
  assert.equal(resolveTaskCwd({ type: 'init', init: { base: 'D:/root/victoria' }, runCwd: 'D:/other' }), 'D:/other');
});

test('urgent lane: claims weight>=800 across partitions via claimUrgent and caps concurrency', async () => {
  const dir = tmp();
  const store = new SchedulerStore({ dir });
  const task = store.createTask({
    name: 'scan', type: 'shell', command: 'echo', noAi: true,
    schedule: { mode: 'interval', interval: { every: 1, unit: 'hour' } },
  }).task;
  const makeJob = (jobId, partitionId = 0) => ({
    jobId, partitionId, maxRunMilliSecond: 10000,
    paramStr: JSON.stringify({ task, trigger: 'manual' }),
  });
  const waitFor = async (cond, ms = 5) => {
    for (let i = 0; i < 200 && !cond(); i += 1) await new Promise((r) => setTimeout(r, ms));
  };
  const pending = [makeJob('u1'), makeJob('u2'), makeJob('u3', 3)];
  const claimed = [];
  const urgentCalls = [];
  const completed = [];
  const gates = [];
  const queue = {
    claim: async () => null,
    claimUrgent: async (args) => {
      urgentCalls.push(args);
      const j = pending.shift() || null;
      if (j) claimed.push(j.jobId);
      return j;
    },
    parseParam: async (job) => JSON.parse(job.paramStr),
    complete: async (id, r) => { completed.push({ id, ...r }); },
    listJobs: async () => [],
    getJob: async () => null,
  };
  const runner = {
    run: ({ runId }) => new Promise((resolve) => {
      gates.push({ runId, resolve: () => resolve({ exitCode: 0, timedOut: false, durationMs: 1, stdout: '' }) });
    }),
    stop: () => true,
  };
  const c = createConsumer({
    queue, store, runner, worker: { id: 'm1:scheduler.jobs', hostport: 'w:1', machineId: 'm1' },
    aiPromptLoader: () => '', now: () => 1000, pollMs: 999999,
    urgentConcurrency: 2, urgentMinWeight: 800,
  });
  await c.runUrgentOnce();
  await waitFor(() => gates.length === 2);
  assert.deepEqual(claimed, ['u1', 'u2']);
  assert.equal(gates.length, 2);
  assert.equal(urgentCalls[0].minWeight, 800);
  assert.equal(urgentCalls[0].worker.machineId, 'm1');
  gates.shift().resolve();
  for (let i = 0; i < 200 && !claimed.includes('u3'); i += 1) {
    await c.runUrgentOnce();
    await new Promise((r) => setTimeout(r, 5));
  }
  assert.deepEqual(claimed, ['u1', 'u2', 'u3']);
  await waitFor(() => gates.length === 2);
  while (gates.length) gates.shift().resolve();
  await waitFor(() => completed.length === 3, 10);
  assert.equal(completed.length, 3);
  assert.ok(completed.every((r) => r.status === 1));
});

test('urgent lane: failed urgent job frees concurrency slot for the next job', async () => {
  const dir = tmp();
  const store = new SchedulerStore({ dir });
  const task = store.createTask({
    name: 'scan-fail', type: 'shell', command: 'echo', noAi: true,
    schedule: { mode: 'interval', interval: { every: 1, unit: 'hour' } },
  }).task;
  const makeJob = (jobId) => ({
    jobId, partitionId: 0, maxRunMilliSecond: 10000,
    paramStr: JSON.stringify({ task, trigger: 'manual' }),
  });
  const waitFor = async (cond, ms = 5) => {
    for (let i = 0; i < 200 && !cond(); i += 1) await new Promise((r) => setTimeout(r, ms));
  };
  const pending = [makeJob('f1'), makeJob('f2')];
  const claimed = [];
  const completed = [];
  const queue = {
    claim: async () => null,
    claimUrgent: async () => {
      const j = pending.shift() || null;
      if (j) claimed.push(j.jobId);
      return j;
    },
    parseParam: async (job) => JSON.parse(job.paramStr),
    complete: async (id, r) => { completed.push({ id, ...r }); },
    listJobs: async () => [],
    getJob: async () => null,
  };
  const runner = {
    run: async () => { throw new Error('boom'); },
    stop: () => true,
  };
  const c = createConsumer({
    queue, store, runner, worker: { id: 'm1:scheduler.jobs', hostport: 'w:1', machineId: 'm1' },
    aiPromptLoader: () => '', now: () => 1000, pollMs: 999999,
    urgentConcurrency: 1, urgentMinWeight: 800,
  });
  await c.runUrgentOnce();
  await waitFor(() => completed.length >= 1);
  assert.equal(claimed[0], 'f1');
  assert.equal(completed[0].id, 'f1');
  for (let i = 0; i < 200 && claimed.length < 2; i += 1) {
    await c.runUrgentOnce();
    await new Promise((r) => setTimeout(r, 5));
  }
  assert.deepEqual(claimed, ['f1', 'f2']);
  await waitFor(() => completed.length >= 2);
  assert.equal(completed.length, 2);
  assert.equal(completed[0].status, 2);
  c.stop();
});

test('urgent lane: timer starts on setPartitions, stays single on repeat calls, and stops cleanly', async () => {
  const dir = tmp();
  const store = new SchedulerStore({ dir });
  let calls = 0;
  const queue = {
    claim: async () => null,
    claimUrgent: async () => { calls += 1; return null; },
    parseParam: async () => ({}),
    complete: async () => {},
    listJobs: async () => [],
    getJob: async () => null,
  };
  const runner = { run: async () => ({ exitCode: 0, timedOut: false, durationMs: 1, stdout: '' }), stop: () => true };
  const c = createConsumer({
    queue, store, runner, worker: { id: 'm1:scheduler.jobs', hostport: 'w:1', machineId: 'm1' },
    aiPromptLoader: () => '', now: () => 1000, pollMs: 10,
  });
  try {
    c.setPartitions([0]);
    for (let i = 0; i < 200 && calls < 1; i += 1) await new Promise((r) => setTimeout(r, 5));
    assert.ok(calls >= 1, 'urgent loop should claim immediately after setPartitions');
    c.setPartitions([0]);
    const before = calls;
    for (let i = 0; i < 200 && calls <= before; i += 1) await new Promise((r) => setTimeout(r, 5));
    assert.ok(calls > before, 'urgent loop should keep polling after idempotent setPartitions');
  } finally {
    c.stop();
  }
  const atStop = calls;
  await new Promise((r) => setTimeout(r, 50));
  assert.equal(calls, atStop, 'urgent timer should stop after stop()');
});
