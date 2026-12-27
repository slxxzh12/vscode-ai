import test from 'node:test';
import assert from 'node:assert/strict';
import { createAgentTaskMonitor } from '../monitor/agent-task-monitor.js';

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
