import test from 'node:test';
import assert from 'node:assert/strict';
import { createAgentTaskMonitor } from '../monitor/agent-task-monitor.js';

test('agent-task-monitor：本地运行中任务长时间无动作时先定时 nudge 让 Agent 继续，不立即判失败', async () => {
  const now = Date.now();
  const nudges = [];
  const updated = [];
  const quietSince = now - 3 * 60 * 1000;
  const queue = {
    topic: 'scheduler.jobs',
    listJobs: async () => ([
      {
        jobId: 'j_quiet', taskId: 't_quiet', status: 3, workIP: '127.0.0.1:33333', methodName: 'init',
        createTime: quietSince, startTime: quietSince, lastUpdateTime: quietSince,
        maxRunMilliSecond: 3600000, parentJobId: null, result: '{}',
        paramStr: JSON.stringify({ task: { type: 'init', name: '初始化任务' } }),
      },
    ]),
    repo: {
      updateJob: async (id, patch) => { updated.push({ id, patch }); },
      listWorkers: async () => [],
    },
    retry: async () => ({ job: { jobId: 'retry' } }),
  };
  let stopped = false;
  const scheduler = {
    queue,
    store: { logFileFor: () => ({}), logPath: () => '' },
    consumer: {
      isJobRunning: () => true,
      nudgeJob: async (id, payload) => { nudges.push({ id, payload }); return true; },
      stopJob: async () => { stopped = true; return true; },
    },
    registry: { list: async () => [] },
  };
  const mon = createAgentTaskMonitor({
    scheduler, channels: null, hostport: '127.0.0.1:33333', stateFile: '', intervalMs: 100000,
    nudgeIdleMs: 60 * 1000, nudgeIntervalMs: 60 * 1000, pauseMs: 5 * 60 * 1000, nudgeMax: 5,
  });
  const st = await mon.scan();
  const job = st.schedulerJobs.find((j) => j.jobId === 'j_quiet');
  assert.ok(job);
  assert.equal(job.state, 'nudging');
  assert.equal(job.nudgeCount, 1);
  assert.equal(nudges.length, 1);
  assert.equal(nudges[0].id, 'j_quiet');
  assert.equal(stopped, false);
  assert.ok(!updated.some((u) => u.id === 'j_quiet' && u.patch.status === 2));
  assert.ok(st.lastActions.some((a) => a.action === 'nudge#1'));
});

test('agent-task-monitor：记录最近进行中任务，忽略未来任务，孤儿作业失败并重试一次', async () => {
  const now = Date.now();
  const updated = [];
  const retried = [];
  const queue = {
    topic: 'scheduler.jobs',
    listJobs: async () => ([
      {
        jobId: 'j_run', taskId: 't1', status: 3, workIP: '127.0.0.1:9999', methodName: 'ai',
        createTime: now - 60000, startTime: now - 60000, lastUpdateTime: now - 60000,
        maxRunMilliSecond: 3600000, parentJobId: null, result: '{"sessionId":"s1"}',
        paramStr: JSON.stringify({ task: { type: 'ai', name: 'AI任务', agentId: 'opencode' } }),
      },
      { jobId: 'j_future', taskId: 't2', status: 0, createTime: now + 3600000, lastUpdateTime: now, paramStr: '{}' },
      { jobId: 'j_old', taskId: 't3', status: 3, workIP: '127.0.0.1:9999', methodName: 'ai', createTime: now - 7200000, startTime: now - 7200000, lastUpdateTime: now - 7200000, maxRunMilliSecond: 3600000, paramStr: '{}' },
    ]),
    repo: {
      updateJob: async (id, patch) => { updated.push({ id, patch }); },
      listWorkers: async () => [],
    },
    retry: async (id) => { retried.push(id); return { job: { jobId: `retry_${id}` } }; },
  };
  const scheduler = {
    queue,
    store: { logFileFor: () => ({}), logPath: () => '' },
    consumer: { isJobRunning: () => false },
    registry: { list: async () => [] },
  };
  const channels = {
    messages: () => [{
      id: 'm1', channel: 'dingtalk', conversationId: 'c1', status: 'running',
      receivedAt: now - 1000, sessionId: 's_chan', agentId: 'opencode', question: '测试问题',
    }],
    recoverInterrupted: async () => {},
  };
  const mon = createAgentTaskMonitor({ scheduler, channels, hostport: '127.0.0.1:33333', stateFile: '', intervalMs: 100000 });
  const st = await mon.scan();
  assert.equal(st.channelAgents.length, 1);
  assert.equal(st.channelAgents[0].sessionId, 's_chan');
  const job = st.schedulerJobs.find((j) => j.jobId === 'j_run');
  assert.ok(job);
  assert.equal(job.state, 'orphaned');
  assert.ok(!st.schedulerJobs.some((j) => j.jobId === 'j_future'));
  assert.ok(updated.some((u) => u.id === 'j_run' && u.patch.status === 2));
  assert.ok(retried.includes('j_run'));
});

test('agent-task-monitor：本机 worker 刚领取尚未进入 running 表的作业不按 worker-offline 误杀', async () => {
  const now = Date.now();
  const updated = [];
  const queue = {
    topic: 'scheduler.jobs',
    listJobs: async () => ([{
      jobId: 'j_local_claim', taskId: 't_claim', status: 3, workIP: '127.0.0.1:33333', methodName: 'docscan',
      createTime: now - 1000, startTime: now - 1000, lastUpdateTime: now - 1000,
      maxRunMilliSecond: 1800000, parentJobId: null, result: '{}',
      paramStr: JSON.stringify({ task: { type: 'docscan', name: '文档目录识别' } }),
    }]),
    repo: {
      updateJob: async (id, patch) => { updated.push({ id, patch }); },
      listWorkers: async () => [],
    },
    retry: async () => ({ job: { jobId: 'retry' } }),
  };
  const scheduler = {
    queue,
    store: { logFileFor: () => ({}), logPath: () => '' },
    consumer: { isJobRunning: () => false },
    registry: { list: async () => [] },
  };
  const mon = createAgentTaskMonitor({ scheduler, channels: null, hostport: '127.0.0.1:33333', stateFile: '', intervalMs: 100000 });
  const st = await mon.scan();
  const job = st.schedulerJobs.find((j) => j.jobId === 'j_local_claim');
  assert.ok(job);
  assert.notEqual(job.state, 'orphaned');
  assert.ok(!updated.some((u) => u.id === 'j_local_claim' && u.patch.status === 2));
});

test('agent-task-monitor：运行超过 maxRunMilliSecond 自动停止并判失败（保留会话等信息）', async () => {
  const now = Date.now();
  const updated = [];
  const ended = [];
  const startedAt = now - 40 * 60 * 1000;
  const queue = {
    topic: 'scheduler.jobs',
    listJobs: async () => ([{
      jobId: 'j_over', taskId: 't_over', status: 3, workIP: '127.0.0.1:33333', methodName: 'init',
      createTime: startedAt, startTime: startedAt, lastUpdateTime: now - 1000,
      maxRunMilliSecond: 30 * 60 * 1000, parentJobId: null, result: '{"sessionId":"ses_x"}',
      paramStr: JSON.stringify({ task: { type: 'init', name: '初始化任务' } }),
    }]),
    repo: {
      updateJob: async (id, patch) => { updated.push({ id, patch }); },
      listWorkers: async () => [],
    },
    retry: async () => ({ job: { jobId: 'should_not_retry' } }),
  };
  let stopped = false;
  const scheduler = {
    queue,
    store: { logFileFor: () => ({}), logPath: () => '' },
    consumer: {
      isJobRunning: () => true,
      nudgeJob: async () => true,
      stopJob: async () => { stopped = true; return true; },
    },
    registry: { list: async () => [] },
  };
  const mon = createAgentTaskMonitor({
    scheduler, channels: null, hostport: '127.0.0.1:33333', stateFile: '', intervalMs: 100000,
    onJobEnd: (p) => ended.push(p),
  });
  const st = await mon.scan();
  const job = st.schedulerJobs.find((j) => j.jobId === 'j_over');
  assert.ok(job);
  assert.equal(job.state, 'timeout');
  assert.equal(stopped, true);
  const hit = updated.find((u) => u.id === 'j_over' && u.patch.status === 2);
  assert.ok(hit);
  const res = JSON.parse(hit.patch.result);
  assert.equal(res.reason, 'timeout');
  assert.equal(res.error, 'timeout');
  assert.equal(res.sessionId, 'ses_x');
  assert.equal(ended[0].status, 2);
});
