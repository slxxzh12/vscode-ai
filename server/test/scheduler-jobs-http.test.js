import test from 'node:test';
import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import { createJobsMount } from '../scheduler/jobs-mount.js';

function call(mount, method, url, body) {
  const req = new EventEmitter();
  req.method = method; req.url = url; req.destroy = () => {};
  const res = { status: 0, body: '' };
  const p = new Promise((r) => { res.writeHead = (s) => { res.status = s; }; res.end = (s) => { res.body = s || ''; r(res); }; });
  const ret = mount(req, res);
  if (body !== undefined) req.emit('data', Buffer.from(JSON.stringify(body)));
  req.emit('end');
  return Promise.resolve(ret).then(() => p);
}

function setup(role = 'master', store = null) {
  const calls = [];
  const q = {
    listJobs: async (opts) => { calls.push({ fn: 'listJobs', opts }); return [{ jobId: 'j1', status: 0 }]; },
    summary: async (filters) => { calls.push({ fn: 'summary', filters }); return { queued: 1, running: 0, pending: 0, success: 0, failed: 0, total: 1 }; },
    partitionStats: async () => [{ id: 0, queued: 1, running: 0, pending: 0 }],
    partitionCount: async () => 16,
    getRetentionDays: async () => 90,
    getRecordRetentionDays: async () => 30,
    getOnceRetentionDays: async () => 15,
    setRetentionDays: async (days) => (days === 999 ? { error: 'invalid-days' } : { ok: true, days }),
    setRecordRetentionDays: async (days) => (days === 999 ? { error: 'invalid-days' } : { ok: true, days }),
    setOnceRetentionDays: async (days) => (days === 999 ? { error: 'invalid-days' } : { ok: true, days }),
    setJobPriority: async (id, weight) => (id === 'bad' ? { error: 'not-adjustable' } : { ok: true, weight }),
    getJob: async (id) => ({ jobId: id, status: 4 }),
    approve: async () => ({ ok: true }),
    reject: async () => ({ ok: true }),
    cancel: async () => ({ ok: true }),
    retry: async () => ({ job: { jobId: 'j2' } }),
    runNow: async (id) => (id === 'bad' ? { error: 'not-active' } : { job: { jobId: 'j_new' } }),
    cleanupFinished: async () => 1,
    cleanupExpired: async () => 2,
    cleanupByCleanTime: async () => 4,
    countFinished: async () => 3,
    setPartitionCount: async (n) => ({ ok: true, count: n }),
    jobStats: async (filters) => {
      calls.push({ fn: 'jobStats', filters });
      return { total: 2, byStatus: [{ status: 1, count: 2 }], byType: [{ type: 'ai', total: 2, peak: 1, offPeak: 1, success: 2, failed: 0 }], byPeriod: { peak: 1, offPeak: 1 }, daily: [] };
    },
    config: { publicConfig: () => ({ backend: 'sqlite', hasPassword: false }), save: () => ({ ok: true }) },
  };
  return { mount: createJobsMount({ queue: q, role, logger: console, store }), q, calls };
}

test('GET /api/scheduler/jobs 返回作业与统计', async () => {
  const { mount } = setup();
  const r = await call(mount, 'GET', '/api/scheduler/jobs?status=0&partition=0');
  assert.equal(r.status, 200);
  assert.equal(JSON.parse(r.body).jobs.length, 1);
});

test('GET /jobs 列表与汇总使用同一筛选条件', async () => {
  const { mount, calls } = setup();
  await call(mount, 'GET', '/api/scheduler/jobs?status=0&partition=2&jobId=j_abc&taskId=t1&from=1000&to=2000');
  const list = calls.find((c) => c.fn === 'listJobs');
  const sum = calls.find((c) => c.fn === 'summary');
  assert.deepEqual(list.opts.status, 0);
  assert.deepEqual(list.opts.partitionId, 2);
  assert.deepEqual(list.opts.jobId, 'j_abc');
  assert.deepEqual(list.opts.taskIds, ['t1']);
  assert.deepEqual(list.opts.from, 1000);
  assert.deepEqual(list.opts.to, 2000);
  assert.deepEqual(sum.filters.status, 0);
  assert.deepEqual(sum.filters.partitionId, 2);
  assert.deepEqual(sum.filters.jobId, 'j_abc');
  assert.deepEqual(sum.filters.taskIds, ['t1']);
  assert.deepEqual(sum.filters.from, 1000);
  assert.deepEqual(sum.filters.to, 2000);
});

test('GET /jobs type=pipeline 按流水线任务筛选（codegen 或 groupName=pipeline）', async () => {
  const { mount, calls } = setup();
  await call(mount, 'GET', '/api/scheduler/jobs?type=pipeline');
  const list = calls.find((c) => c.fn === 'listJobs');
  const sum = calls.find((c) => c.fn === 'summary');
  assert.equal(list.opts.pipeline, true);
  assert.equal(list.opts.methodName, null);
  assert.equal(sum.filters.pipeline, true);
  assert.equal(sum.filters.methodName, null);
});

test('按父任务查作业时包含派生的子任务作业', async () => {
  const store = { getTask: (id) => (id === 't_parent' ? { id: 't_parent', oneOffTaskIds: ['t_child'], lastOneOffTaskId: 't_child' } : null) };
  const { mount, calls } = setup('master', store);
  await call(mount, 'GET', '/api/scheduler/jobs?taskId=t_parent');
  const list = calls.find((c) => c.fn === 'listJobs');
  assert.deepEqual(list.opts.taskIds, ['t_parent', 't_child']);
  const sum = calls.find((c) => c.fn === 'summary');
  assert.deepEqual(sum.filters.taskIds, ['t_parent', 't_child']);
});

test('GET /jobs/stats 返回聚合统计并透传筛选条件', async () => {
  const { mount, calls } = setup();
  const r = await call(mount, 'GET', '/api/scheduler/jobs/stats?status=1&category=peak&jobId=j_abc&taskId=t1&from=1000&to=2000');
  assert.equal(r.status, 200);
  const body = JSON.parse(r.body);
  assert.equal(body.total, 2);
  assert.equal(body.byType[0].type, 'ai');
  const stat = calls.find((c) => c.fn === 'jobStats');
  assert.deepEqual(stat.filters.status, 1);
  assert.deepEqual(stat.filters.category, 'peak');
  assert.deepEqual(stat.filters.jobId, 'j_abc');
  assert.deepEqual(stat.filters.taskIds, ['t1']);
  assert.deepEqual(stat.filters.from, 1000);
  assert.deepEqual(stat.filters.to, 2000);
});

test('GET /queue/config 带保留天数', async () => {
  const { mount } = setup();
  const r = await call(mount, 'GET', '/api/scheduler/queue/config');
  assert.equal(r.status, 200);
  const body = JSON.parse(r.body);
  assert.equal(body.retentionDays, 90);
  assert.equal(body.recordRetentionDays, 30);
  assert.equal(body.onceRetentionDays, 15);
});

test('PUT /queue/retention：master 生效，slave 403，非法 400', async () => {
  const master = setup();
  assert.equal((await call(master.mount, 'PUT', '/api/scheduler/queue/retention', { days: 30 })).status, 200);
  assert.equal((await call(master.mount, 'PUT', '/api/scheduler/queue/retention', { days: 999 })).status, 400);
  const slave = setup('slave');
  assert.equal((await call(slave.mount, 'PUT', '/api/scheduler/queue/retention', { days: 30 })).status, 403);
});

test('PUT /jobs/:id/priority 路由可达、权限与错误', async () => {
  const master = setup();
  assert.equal((await call(master.mount, 'PUT', '/api/scheduler/jobs/j1/priority', { weight: 5 })).status, 200);
  assert.equal((await call(master.mount, 'PUT', '/api/scheduler/jobs/bad/priority', { weight: 5 })).status, 409);
  const slave = setup('slave');
  assert.equal((await call(slave.mount, 'PUT', '/api/scheduler/jobs/j1/priority', { weight: 5 })).status, 403);
});

test('slave 不能审批', async () => {
  const { mount } = setup('slave');
  const r = await call(mount, 'POST', '/api/scheduler/jobs/j1/approve');
  assert.equal(r.status, 403);
});

test('master 审批与重试', async () => {
  const { mount } = setup();
  assert.equal((await call(mount, 'POST', '/api/scheduler/jobs/j1/approve')).status, 200);
  assert.equal((await call(mount, 'POST', '/api/scheduler/jobs/j1/retry')).status, 200);
});

test('POST /jobs/:id/run-now 立即执行并映射错误', async () => {
  const { mount } = setup();
  const ok = await call(mount, 'POST', '/api/scheduler/jobs/j1/run-now');
  assert.equal(ok.status, 200);
  assert.equal(JSON.parse(ok.body).job.jobId, 'j_new');
  assert.equal((await call(mount, 'POST', '/api/scheduler/jobs/bad/run-now')).status, 409);
});

test('POST /jobs/:id/continue 调用续跑回调并映射错误', async () => {
  const seen = [];
  const mount = createJobsMount({
    queue: setup().q,
    role: 'master',
    logger: console,
    continueJob: async (id) => {
      seen.push(id);
      if (id === 'done') return { error: 'workflow-complete' };
      if (id === 'missing') return { error: 'not-found' };
      return { job: { jobId: 'j9' } };
    },
  });
  const ok = await call(mount, 'POST', '/api/scheduler/jobs/j1/continue');
  assert.equal(ok.status, 200);
  assert.equal(JSON.parse(ok.body).job.jobId, 'j9');
  assert.equal((await call(mount, 'POST', '/api/scheduler/jobs/done/continue')).status, 409);
  assert.equal((await call(mount, 'POST', '/api/scheduler/jobs/missing/continue')).status, 404);
  assert.deepEqual(seen, ['j1', 'done', 'missing']);
});

test('AI 回调：令牌正确返回 200，错误令牌返回 403', async () => {
  const seen = [];
  const mount = createJobsMount({
    queue: setup().q,
    role: 'slave',
    logger: console,
    onCallback: async (id, token, body) => {
      seen.push({ id, token, body });
      return token === 'good' ? { ok: true } : { error: 'bad-token' };
    },
  });
  assert.equal((await call(mount, 'POST', '/api/scheduler/jobs/j2/callback', { token: 'good', status: 1 })).status, 200);
  assert.equal((await call(mount, 'POST', '/api/scheduler/jobs/j2/callback', { token: 'bad', status: 1 })).status, 403);
  assert.equal(seen.length, 2);
});

test('GET /api/scheduler/jobs/:id/log 返回作业日志', async () => {
  const fs = await import('node:fs');
  const os = await import('node:os');
  const path = await import('node:path');
  const file = path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'job-log-')), 'run.log');
  fs.writeFileSync(file, 'line-1\nline-2');
  const q = { ...setup().q, getJob: async () => ({ jobId: 'j1', status: 2, result: JSON.stringify({ logPath: file }) }) };
  const mount = createJobsMount({ queue: q, role: 'master', logger: console });
  const r = await call(mount, 'GET', '/api/scheduler/jobs/j1/log');
  assert.equal(r.status, 200);
  assert.match(r.body, /line-1/);
  assert.match(r.body, /line-2/);
});

test('GET /jobs/cleanup/preview 返回将删除数量', async () => {
  const { mount } = setup();
  const r = await call(mount, 'GET', '/api/scheduler/jobs/cleanup/preview?days=30');
  assert.equal(r.status, 200);
  assert.deepEqual(JSON.parse(r.body), { count: 3, days: 30 });
  const slave = setup('slave');
  assert.equal((await call(slave.mount, 'GET', '/api/scheduler/jobs/cleanup/preview')).status, 403);
});

test('POST /jobs/cleanup 按天数清过期；0 不清空；all 清空', async () => {
  const { mount } = setup();
  let r = await call(mount, 'POST', '/api/scheduler/jobs/cleanup', { days: 30 });
  assert.deepEqual(JSON.parse(r.body), { deleted: 6, days: 30 });
  r = await call(mount, 'POST', '/api/scheduler/jobs/cleanup', { days: 0 });
  assert.equal(JSON.parse(r.body).deleted, 4);
  assert.equal(JSON.parse(r.body).skipped, 'retention-off');
  r = await call(mount, 'POST', '/api/scheduler/jobs/cleanup', { all: true });
  assert.deepEqual(JSON.parse(r.body), { deleted: 1, all: true });
});

test('PUT /queue/cleanup-config：job 需 master，once/record 任意角色', async () => {
  const master = setup();
  const r = await call(master.mount, 'PUT', '/api/scheduler/queue/cleanup-config', {
    jobRetentionDays: 30, recordRetentionDays: 10, onceRetentionDays: 7,
  });
  assert.equal(r.status, 200);
  assert.deepEqual(JSON.parse(r.body), { ok: true, jobRetentionDays: 30, recordRetentionDays: 10, onceRetentionDays: 7 });
  const slave = setup('slave');
  assert.equal((await call(slave.mount, 'PUT', '/api/scheduler/queue/cleanup-config', { jobRetentionDays: 30 })).status, 403);
  assert.equal((await call(slave.mount, 'PUT', '/api/scheduler/queue/cleanup-config', { recordRetentionDays: 10 })).status, 200);
  assert.equal((await call(slave.mount, 'PUT', '/api/scheduler/queue/cleanup-config', { onceRetentionDays: 999 })).status, 400);
});

test('GET /jobs/:id/verify-report 返回自验证 JSON/Markdown，缺失 404，非法 jobId 400', async () => {
  const fs = await import('node:fs');
  const os = await import('node:os');
  const path = await import('node:path');
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'verify-report-'));
  try {
    const runDir = path.join(dir, 'tasks', 'auto_docs_update', 'j_abc123');
    const usDir = path.join(runDir, 'us', 'US000001-x');
    fs.mkdirSync(usDir, { recursive: true });
    fs.writeFileSync(path.join(usDir, 'verify-report.json'), JSON.stringify({ us: 'US000001-x', result: 'pass' }), 'utf8');
    fs.writeFileSync(path.join(usDir, 'verify-report.md'), '# Self-verification report\n', 'utf8');
    const store = { runDirFor: (taskId, runId) => path.join(dir, 'tasks', taskId, runId) };
    const mount = createJobsMount({ queue: setup().q, role: 'master', logger: console, store });

    let r = await call(mount, 'GET', '/api/scheduler/jobs/j_abc123/verify-report?us=US000001-x');
    assert.equal(r.status, 200);
    assert.equal(JSON.parse(r.body).result, 'pass');

    r = await call(mount, 'GET', '/api/scheduler/jobs/j_abc123/verify-report.md');
    assert.equal(r.status, 200);
    assert.match(r.body, /Self-verification/);

    r = await call(mount, 'GET', '/api/scheduler/jobs/j_abc123/verify-report?us=../secret');
    assert.equal(r.status, 404);

    r = await call(mount, 'GET', '/api/scheduler/jobs/j_missing/verify-report');
    assert.equal(r.status, 404);

    r = await call(mount, 'GET', '/api/scheduler/jobs/bad!id/verify-report');
    assert.equal(r.status, 400);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('POST /records/cleanup 按记录保留天数清理本机', async () => {
  const fs = await import('node:fs');
  const os = await import('node:os');
  const path = await import('node:path');
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'rec-clean-'));
  try {
    const old = path.join(dir, 'tasks', 't1', 'r1');
    fs.mkdirSync(old, { recursive: true });
    const past = new Date(Date.now() - 30 * 86400000);
    fs.utimesSync(old, past, past);
    const recent = path.join(dir, 'tasks', 't2', 'r2');
    fs.mkdirSync(recent, { recursive: true });
    const mount = createJobsMount({ queue: setup().q, role: 'slave', logger: console, store: { dir } });
    const r = await call(mount, 'POST', '/api/scheduler/records/cleanup', { days: 1 });
    assert.equal(r.status, 200);
    assert.equal(JSON.parse(r.body).deleted.tasks, 1);
    assert.equal(fs.existsSync(old), false);
    assert.equal(fs.existsSync(recent), true);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('GET /api/scheduler/jobs/:id/prompt 返回落盘提示词明细与任务上下文', async () => {
  const fs = await import('node:fs');
  const os = await import('node:os');
  const path = await import('node:path');
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'job-prompt-'));
  const runDir = path.join(dir, 'tasks', 't_pub', 'j_pub');
  fs.mkdirSync(runDir, { recursive: true });
  fs.writeFileSync(path.join(runDir, 'prompts.json'), JSON.stringify({
    context: 'ctx body',
    steps: [{ index: 0, stage: '第一步', prompt: 'execute step 1' }],
  }), 'utf8');
  const store = { runDirFor: (taskId, runId) => path.join(dir, 'tasks', taskId, runId) };
  const job = {
    jobId: 'j_pub', taskId: 't_pub', status: 1,
    paramStr: JSON.stringify({ task: { id: 't_pub', name: 'scan task', type: 'codegen', codegen: { us: 'US1', docsDir: 'D:/docs', codeDir: 'D:/code', subtaskDir: 'D:/wf' } } }),
  };
  const q = { ...setup().q, getJob: async () => job };
  const mount = createJobsMount({ queue: q, role: 'master', logger: console, store });
  const r = await call(mount, 'GET', '/api/scheduler/jobs/j_pub/prompt');
  assert.equal(r.status, 200);
  const body = JSON.parse(r.body);
  assert.equal(body.jobId, 'j_pub');
  assert.equal(body.context, 'ctx body');
  assert.equal(body.steps[0].prompt, 'execute step 1');
  assert.equal(body.details.us, 'US1');
  assert.equal(body.details.subtaskDir, 'D:/wf');
});
