import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { EventEmitter } from 'node:events';
import { Readable } from 'node:stream';
import { fileURLToPath } from 'node:url';
import { createChannelStore } from '../channels/store.js';
import { createChannels } from '../channels/core.js';
import { createChannelsMount } from '../channels/mount.js';
import { SchedulerStore } from '../scheduler/store.js';
import { createEngine } from '../scheduler/engine.js';
import { setLocale } from '../i18n.js';

setLocale('zh-CN');
process.env.DEVFLOW_DINGTALK_CONFIG_FILE = path.join(os.tmpdir(), `df-no-dingtalk-${process.pid}.ini`);
process.env.DEVFLOW_WEIXIN_CONFIG_FILE = path.join(os.tmpdir(), `df-no-weixin-${process.pid}.ini`);

const REPO_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');
const tmp = () => fs.mkdtempSync(path.join(os.tmpdir(), 'channels-js-'));

class FakeSessionManager extends EventEmitter {
  constructor() {
    super();
    this.sessions = new Map();
    this.writes = [];
    this.n = 0;
  }
  async create(opts = {}) {
    const s = { id: `s${++this.n}`, alive: true, ...opts };
    this.sessions.set(s.id, s);
    return s;
  }
  get(id) { return this.sessions.get(id) || null; }
  write(id, data) {
    this.writes.push({ id, data: String(data) });
    const s = this.sessions.get(id);
    if (!s) return false;
    const m = String(data).match(/DF_DONE[:：]\\?"[、,，]\\?"([0-9a-f]+)/);
    if (m) {
      const idPart = m[1];
      const startTok = `DFREPLYSTART${idPart}`;
      const endTok = `DFREPLYEND${idPart}`;
      const marker = `DF_DONE:${idPart}:0`;
      const reply = globalThis.__jsReply || { status: 'ok', reply: '最终答案内容' };
      setTimeout(() => this.emit('data', s, `${startTok}\r\n`), 5);
      setTimeout(() => this.emit('data', s, `${JSON.stringify(reply)}\r\n${endTok}\r\n${marker}\r\n`), 15);
    }
    return true;
  }
  kill(id) {
    const s = this.sessions.get(id);
    if (s) s.alive = false;
    this.sessions.delete(id);
    return true;
  }
}

test('js 通道：默认启用、免配置；用户显式关闭后生效', () => {
  const dir = tmp();
  const store = createChannelStore({ dir, root: REPO_ROOT, logger: { info() {}, warn() {} } });
  const pub = store.publicConfig();
  const js = pub.channels.find((c) => c.id === 'js');
  assert.ok(js, '应自动发现 demo_plugins/msg/js.js');
  assert.equal(js.enabled, true, '默认已连通');
  assert.equal(store.effectiveChannel('js').enabled, true);
  store.update({ js: { enabled: false } });
  assert.equal(store.effectiveChannel('js').enabled, false);
});

test('js 接口：默认用默认 Agent/默认工作目录处理并返回固定 JSON', async () => {
  const dir = tmp();
  const workDir = tmp();
  globalThis.__jsReply = { status: 'ok', reply: '当前工作目录是 ' + workDir };
  const sm = new FakeSessionManager();
  const agents = [{ id: 'a1', name: 'Alpha', cmd: 'agent-one' }];
  const core = createChannels({
    dir, root: REPO_ROOT, sessionManager: sm,
    projects: { listProjects: () => [] },
    resolveAgent: () => agents[0], listAgents: () => agents,
    logger: { info() {}, warn() {} }, launchDelayMs: 0, turnIdleMs: 1000, enableChannelGateway: false,
  });
  await core.updateConfig({ accessMode: 'all', workDir, defaultAgent: 'a1' });
  await core.start();
  const r = await core.jsRequest({ text: '当前工作目录是什么？' });
  assert.deepEqual(r, { status: 'ok', reply: '当前工作目录是 ' + workDir });
  const session = [...sm.sessions.values()][0];
  assert.ok(session, '应创建默认 Agent 会话');
  assert.equal(session.agentId, 'a1');
  assert.equal(session.cwd, workDir);
  const wfRoot = path.join(workDir, '.opencode', 'workflows_temp');
  const wfDirs = fs.readdirSync(wfRoot, { withFileTypes: true }).filter((e) => e.isDirectory()).map((e) => e.name);
  assert.equal(wfDirs.length, 1, 'JS 接入的每条问题应在工作目录下创建工作流');
  const wfPrompt = fs.readFileSync(path.join(wfRoot, wfDirs[0], '100_提示词.md'), 'utf8');
  assert.match(wfPrompt, /当前工作目录是什么/);
  assert.ok(sm.writes.some((w) => w.data.includes(wfRoot) || w.data.includes(wfRoot.replace(/\\/g, '/'))));
  await core.stop();
});

test('js 接口：消息记录到服务端并支持会话名称', async () => {
  const dir = tmp();
  const workDir = tmp();
  globalThis.__jsReply = { status: 'ok', reply: '回答内容' };
  const sm = new FakeSessionManager();
  const agents = [{ id: 'a1', name: 'Alpha', cmd: 'agent-one' }];
  const core = createChannels({
    dir, root: REPO_ROOT, sessionManager: sm,
    projects: { listProjects: () => [] },
    resolveAgent: () => agents[0], listAgents: () => agents,
    logger: { info() {}, warn() {} }, launchDelayMs: 0, turnIdleMs: 1000, enableChannelGateway: false,
  });
  await core.updateConfig({ accessMode: 'all', workDir, defaultAgent: 'a1' });
  await core.start();
  const r = await core.jsRequest({ text: '外部问题', conversationId: 'ext-1', conversationName: '外部会话' });
  assert.equal(r.status, 'ok');
  const list = core.messages({ channel: 'js' });
  assert.equal(list.length, 1);
  assert.equal(list[0].conversationId, 'ext-1');
  assert.equal(list[0].conversationName, '外部会话');
  assert.equal(list[0].question, '外部问题');
  assert.equal(list[0].answer, '回答内容');
  assert.equal(list[0].status, 'done');
  assert.ok(list[0].workflowPath, '消息应记录对应工作流路径');
  assert.ok(list[0].workflowPath.includes('workflows_temp'));
  assert.ok(fs.existsSync(list[0].workflowPath));
  await core.stop();
});

test('js 接口：Agent 返回 failed 时透传 failed 状态与 reply', async () => {
  const dir = tmp();
  const workDir = tmp();
  globalThis.__jsReply = { status: 'failed', reply: '处理不了' };
  const sm = new FakeSessionManager();
  const agents = [{ id: 'a1', name: 'Alpha', cmd: 'agent-one' }];
  const core = createChannels({
    dir, root: REPO_ROOT, sessionManager: sm,
    projects: { listProjects: () => [] },
    resolveAgent: () => agents[0], listAgents: () => agents,
    logger: { info() {}, warn() {} }, launchDelayMs: 0, turnIdleMs: 1000, enableChannelGateway: false,
  });
  await core.updateConfig({ accessMode: 'all', workDir, defaultAgent: 'a1' });
  await core.start();
  const r = await core.jsRequest({ text: '问一下' });
  assert.deepEqual(r, { status: 'failed', reply: '处理不了' });
  const r2 = await core.jsRequest({ text: '' });
  assert.equal(r2.status, 'failed');
  await core.stop();
});

function fakeScheduler() {
  const dir = tmp();
  const store = new SchedulerStore({ dir });
  let seq = 0;
  const jobs = [];
  const queue = {
    jobs,
    async enqueueTask(task, opts = {}) {
      const job = { jobId: `j${++seq}`, taskId: task.id, status: 0, trigger: opts.trigger || 'schedule', result: null, createTime: Date.now() + seq };
      jobs.unshift(job);
      return { job };
    },
    async listJobs({ taskIds = null } = {}) { return taskIds ? jobs.filter((j) => taskIds.includes(j.taskId)) : jobs.slice(); },
    async recordPrompt() { return { ok: true }; },
    async summary() { return { queued: jobs.length, running: 0, pending: 0, success: 0, failed: 0, total: jobs.length }; },
    async getJob(id) { return jobs.find((j) => j.jobId === id) || null; },
  };
  const engine = createEngine({ store, queue, now: () => 1000 });
  return { store, engine, queue, jobs };
}

test('js 任务接口：按工作目录添加 AI 任务（一次性立即入队），不同目录不同会话 trace', async () => {
  const dir = tmp();
  const dirA = tmp();
  const dirB = tmp();
  const sch = fakeScheduler();
  const core = createChannels({
    dir, root: REPO_ROOT, sessionManager: new FakeSessionManager(), scheduler: sch,
    projects: { listProjects: () => [] },
    resolveAgent: () => ({ id: 'a1', name: 'Alpha', cmd: 'agent-one' }), listAgents: () => [{ id: 'a1', name: 'Alpha', cmd: 'agent-one' }],
    logger: { info() {}, warn() {} }, enableChannelGateway: false,
  });
  const rA = await core.jsTaskCreate({ prompt: '实现 A 功能', workDir: dirA, name: '任务A' });
  assert.equal(rA.status, 'ok');
  assert.equal(rA.task.type, 'ai');
  assert.equal(rA.task.cwd, path.resolve(dirA));
  assert.equal(rA.task.ai.prompt, '实现 A 功能');
  assert.equal(rA.task.once, true);
  assert.ok(rA.job && rA.job.jobId, '默认立即入队执行');
  const rB = await core.jsTaskCreate({ prompt: '实现 B 功能', workDir: dirB });
  assert.equal(rB.status, 'ok');
  assert.notEqual(rB.task.traceId, rA.task.traceId, '不同工作目录不同 traceId/session');
  const rSame = await core.jsTaskCreate({ prompt: '同目录第二个任务', workDir: dirA });
  assert.equal(rSame.task.traceId, rA.task.traceId, '同目录复用 traceId/session');
  const bad = await core.jsTaskCreate({ prompt: 'x', workDir: path.join(dirA, 'not-exist') });
  assert.equal(bad.status, 'failed');
  const missingPrompt = await core.jsTaskCreate({ prompt: '', workDir: dirA });
  assert.equal(missingPrompt.status, 'failed');
  const list = await core.jsTasksList();
  assert.equal(list.status, 'ok');
  assert.ok(list.tasks.length >= 3);
  const itemA = list.tasks.find((x) => x.id === rA.task.id);
  assert.equal(itemA.cwd, path.resolve(dirA));
  assert.ok(itemA.lastJobId);
  assert.equal(itemA.source, 'js');
});

test('JS 接口任务路由：POST /api/channels/js/task 与 GET /api/channels/js/tasks', async () => {
  const seen = [];
  const mount = createChannelsMount({
    channels: {
      jsTaskCreate: async (body) => {
        seen.push(body);
        return { status: 'ok', reply: '已添加', task: { id: 't1', name: body.name || 'n' }, job: { jobId: 'j1' } };
      },
      jsTasksList: async () => ({ status: 'ok', tasks: [{ id: 't1', name: 'n', lastJobId: 'j1' }] }),
    },
    logger: { error() {} },
  });
  const created = callMount(mount, { path: '/api/channels/js/task', body: { prompt: '功能', workDir: 'D:/x' } });
  await mount(created.req, created.res);
  assert.equal(created.res.status, 200);
  assert.deepEqual(JSON.parse(created.res.body), { status: 'ok', reply: '已添加', task: { id: 't1', name: 'n' }, job: { jobId: 'j1' } });
  assert.deepEqual(seen.at(-1), { prompt: '功能', workDir: 'D:/x' });

  const remote = callMount(mount, { path: '/api/channels/js/task', body: { prompt: '功能' }, ip: '10.0.0.8' });
  await mount(remote.req, remote.res);
  assert.equal(remote.res.status, 403);

  const listed = callMount(mount, { method: 'GET', path: '/api/channels/js/tasks' });
  await mount(listed.req, listed.res);
  assert.equal(listed.res.status, 200);
  assert.equal(JSON.parse(listed.res.body).tasks[0].id, 't1');
});

function callMount(mount, { method = 'POST', path: p = '/', body = null, ip = '127.0.0.1' } = {}) {
  const payload = body == null ? '' : JSON.stringify(body);
  const req = body == null ? Readable.from([]) : Readable.from([Buffer.from(payload, 'utf8')]);
  req.method = method;
  req.url = p;
  req.headers = { 'content-type': 'application/json' };
  req.socket = { remoteAddress: ip };
  const res = {
    status: 0, headers: null, body: '',
    writeHead(s, h) { this.status = s; this.headers = h; },
    end(s) { if (s != null) this.body += String(s); },
  };
  return { req, res };
}

test('JS 接口路由：本机返回固定 JSON，非本机拒绝', async () => {
  const mount = createChannelsMount({
    channels: {
      jsRequest: async (body) => ({ status: 'ok', reply: `收到: ${body.text}` }),
    },
    logger: { error() {} },
  });
  const a = callMount(mount, { path: '/api/channels/js/message', body: { text: '你好' } });
  await mount(a.req, a.res);
  assert.equal(a.res.status, 200);
  assert.deepEqual(JSON.parse(a.res.body), { status: 'ok', reply: '收到: 你好' });

  const b = callMount(mount, { path: '/api/channels/js/message', body: { text: '你好' }, ip: '10.0.0.8' });
  await mount(b.req, b.res);
  assert.equal(b.res.status, 403);
  assert.equal(JSON.parse(b.res.body).status, 'failed');
});
