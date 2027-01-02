import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { EventEmitter } from 'node:events';
import { createChannelStore } from '../channels/store.js';
import { createChannels } from '../channels/core.js';
import { parseSlashCommand, parseCronSpec, parseWorkflowCommand, splitMessageText } from '../channels/commands.js';
import { SchedulerStore } from '../scheduler/store.js';
import { createEngine } from '../scheduler/engine.js';
import { setLocale } from '../i18n.js';
import { setOpencodeAutoSupport } from '../agent-resume.js';

setLocale('zh-CN');
process.env.DEVFLOW_DINGTALK_CONFIG_FILE = path.join(os.tmpdir(), `df-no-dingtalk-${process.pid}.ini`);
process.env.DEVFLOW_WEIXIN_CONFIG_FILE = path.join(os.tmpdir(), `df-no-weixin-${process.pid}.ini`);

const tmp = () => fs.mkdtempSync(path.join(os.tmpdir(), 'channels-'));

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
    if (String(data).includes('DF_DONE:')) {
      const m = String(data).match(/DF_DONE:\\?"[、,，]\\?"([0-9a-f]+)/);
      if (m) {
        const id = m[1];
        const startTok = `DFREPLYSTART${id}`;
        const endTok = `DFREPLYEND${id}`;
        const marker = `DF_DONE:${id}:0`;
        setTimeout(() => this.emit('data', s, `${startTok}\r\n中间过程\r\n`), 5);
        setTimeout(() => this.emit('data', s, `${JSON.stringify({ status: 'ok', reply: '最终答案内容' })}\r\n${endTok}\r\n${marker}\r\n`), 15);
      }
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

function fakeScheduler() {
  const dir = tmp();
  const store = new SchedulerStore({ dir });
  let seq = 0;
  const jobs = [];
  const queue = {
    jobs,
    async enqueueTask(task, opts = {}) {
      const job = { jobId: `j${++seq}`, taskId: task.id, status: 0, trigger: opts.trigger || 'schedule', result: null };
      jobs.unshift(job);
      return { job };
    },
    async listJobs({ taskIds = null } = {}) { return taskIds ? jobs.filter((j) => taskIds.includes(j.taskId)) : jobs.slice(); },
    async recordPrompt() { return { ok: true }; },
    async summary() { return { queued: jobs.length, running: 0, pending: 0, success: 1, failed: 0, total: jobs.length }; },
    async getJob(id) { return jobs.find((j) => j.jobId === id) || null; },
  };
  const engine = createEngine({ store, queue, now: () => 1000 });
  return { store, engine, queue, jobs };
}

function writePlugin(root, name = 'plugin.js') {
  fs.writeFileSync(path.join(root, name), `module.exports = {
    name: 'test-channel', implemented: true,
    async start({ onMessage, config, logger }) { globalThis.__chOnMessage = onMessage; globalThis.__chConfig = config; },
    async stop() {},
    async send(msg) { if (!globalThis.__chSent) globalThis.__chSent = []; globalThis.__chSent.push(msg); },
  };`, 'utf8');
}

function wait(ms) { return new Promise((r) => setTimeout(r, ms)); }

test('channels store：保存脱敏、访问模式、绑定、任务来源', () => {
  const dir = tmp();
  const s = createChannelStore({ dir });
  s.update({ accessMode: 'whitelist', whitelist: [{ channel: 'dingtalk', userId: 'u1', conversationId: '' }], bindings: [{ channel: 'dingtalk', userId: 'u1', projectId: 'p1' }], dingtalk: { enabled: true, appKey: 'ak', appSecret: 'sec' } });
  const pub = s.publicConfig();
  const dtPub = pub.channels.find((c) => c.id === 'dingtalk');
  assert.ok(dtPub);
  assert.equal(dtPub.config.appSecret, undefined);
  assert.equal(dtPub.secretsSet.appSecret, true);
  assert.equal(dtPub.config.appKey, 'ak');
  assert.equal(dtPub.enabled, true);
  assert.equal(s.isAllowed('dingtalk', { userId: 'u1' }), true);
  assert.equal(s.isAllowed('dingtalk', { userId: 'u2' }), false);
  assert.equal(s.findBinding('dingtalk', 'u1'), 'p1');
  s.update({ accessMode: 'all' });
  assert.equal(s.isAllowed('dingtalk', { userId: 'u2' }), true);
  s.recordTaskOrigin('t1', { channel: 'custom', userId: 'u9', conversationId: 'c9' });
  assert.equal(s.getTaskOrigin('t1').channel, 'custom');
  // 再次保存不覆盖已有 secret
  s.update({ dingtalk: { appKey: 'ak2', appSecret: '' } });
  assert.equal(s.effectiveChannel('dingtalk').config.appSecret, 'sec');
  s.update({ dingtalk: { clearAppSecret: true } });
  assert.equal(s.effectiveChannel('dingtalk').config.appSecret, '');
  assert.equal(s.getProjectSession('p1'), null);
  const ps = s.setProjectSession('p1', { cwd: '/tmp/p1', sessionId: 's1', agentId: 'a1', agentCmd: 'a1' });
  assert.equal(ps.projectId, 'p1');
  assert.equal(ps.sessionId, 's1');
  assert.equal(createChannelStore({ dir }).getProjectSession('p1').agentId, 'a1');
  s.clearProjectSession('p1');
  assert.equal(s.getProjectSession('p1'), null);
  // 会话按「通道 + 群/会话 ID」持久化
  assert.equal(s.getConversationSession('custom:c1'), null);
  const cs = s.setConversationSession('custom:c1', { channel: 'custom', conversationId: 'c1', projectId: 'p1', cwd: '/tmp/p1', sessionId: 'cs1', agentId: 'a1', agentCmd: 'a1' });
  assert.equal(cs.key, 'custom:c1');
  assert.equal(cs.sessionId, 'cs1');
  assert.equal(createChannelStore({ dir }).getConversationSession('custom:c1').sessionId, 'cs1');
  s.clearConversationSession('custom:c1');
  assert.equal(s.getConversationSession('custom:c1'), null);
  assert.equal(s.effectiveChannel('dingtalk').enabled, false);
});

test('channels core：会话名称按通道与群聊名称展示（微信）', () => {
  const dir = tmp();
  const core = createChannels({ dir, root: tmp(), logger: { info() {}, warn() {} } });
  core.store.setConversationSession('weixin:wr1', {
    channel: 'weixin', conversationId: 'wr1', name: '研发群', projectId: 'p1', cwd: tmp(),
    sessionId: 's_wx', agentId: 'opencode', agentCmd: 'opencode',
  });
  assert.equal(core.sessionNameFor('s_wx'), '微信会话 · 研发群');
  core.store.setConversationSession('weixin:wr2', {
    channel: 'weixin', conversationId: 'wr2', projectId: 'p1', cwd: tmp(), sessionId: 's_wx2',
  });
  assert.equal(core.sessionNameFor('s_wx2'), '微信会话 · wr2');
  assert.equal(core.sessionNameFor('s_none'), '');
});

test('channels store：通道顺序为 WeLink、钉钉', () => {
  const s = createChannelStore({ dir: tmp() });
  const ids = s.publicConfig().channels.map((c) => c.id);
  const expected = ['welink', 'dingtalk'].filter((id) => ids.includes(id));
  assert.deepEqual(ids.filter((id) => expected.includes(id)), expected);
});

test('channels store：从 env ini 的 [dingtalk] 块读取配置并自动启用；无配置默认不启用', () => {
  const dir = tmp();
  const noCfg = createChannelStore({ dir, envFile: path.join(dir, 'missing.ini') });
  assert.equal(noCfg.effectiveChannel('dingtalk').enabled, false);
  assert.equal(noCfg.publicConfig().channels.find((c) => c.id === 'dingtalk').enabled, false);

  const ini = path.join(dir, 'release.ini');
  fs.writeFileSync(ini, '[gitee]\ntoken=x\n\n[dingtalk]\napp_id=app-1\nagent_id=agent-1\napp_key=key-1\napp_secret=sec-1\n', 'utf8');
  const s = createChannelStore({ dir, envFile: ini });
  const eff = s.effectiveChannel('dingtalk');
  assert.equal(eff.enabled, true);
  assert.equal(eff.meta.fromFile, true);
  assert.equal(eff.config.appKey, 'key-1');
  assert.equal(eff.config.appSecret, 'sec-1');
  const pub = s.publicConfig().channels.find((c) => c.id === 'dingtalk');
  assert.equal(pub.enabled, true);
  assert.equal(pub.config.appKey, 'key-1');
  assert.equal(pub.config.appSecret, undefined);
  assert.equal(pub.secretsSet.appSecret, true);
  // 界面显式关闭后，即使 ini 有配置也不再启用
  s.update({ dingtalk: { enabled: false } });
  assert.equal(s.effectiveChannel('dingtalk').enabled, false);
});

test('commands：解析斜杠指令与定时语法', () => {
  assert.deepEqual(parseSlashCommand('/task 写周报'), { command: 'task', rest: '写周报', arg: '写周报' });
  assert.equal(parseSlashCommand('普通消息'), null);
  assert.deepEqual(parseCronSpec('every 30m 巡检'), { schedule: { mode: 'interval', interval: { every: 30, unit: 'minute' } }, prompt: '巡检' });
  assert.deepEqual(parseCronSpec('every 2 hour 巡检'), { schedule: { mode: 'interval', interval: { every: 2, unit: 'hour' } }, prompt: '巡检' });
  assert.deepEqual(parseCronSpec('daily 9:30 巡检'), { schedule: { mode: 'daily', daily: { at: '09:30', weekdays: [] } }, prompt: '巡检' });
  assert.equal(parseCronSpec('bad').error, 'bad-schedule');
  assert.deepEqual(parseWorkflowCommand(''), { action: 'list', query: '', jobId: '' });
  assert.deepEqual(parseWorkflowCommand('run 测试流'), { action: 'run', query: '测试流', jobId: '' });
  assert.deepEqual(parseWorkflowCommand('测试流'), { action: 'run', query: '测试流', jobId: '' });
  assert.deepEqual(parseWorkflowCommand('status j1'), { action: 'status', query: '', jobId: 'j1' });
  assert.deepEqual(splitMessageText('a'.repeat(500), 200), ['a'.repeat(200), 'a'.repeat(200), 'a'.repeat(100)]);
});

test('channels core：插件收消息、白名单、绑定、收到回执并在完成后回最终结果', async () => {
  const dir = tmp();
  const root = tmp();
  const projectRoot = tmp();
  writePlugin(root);
  globalThis.__chSent = [];
  delete globalThis.__chOnMessage;
  const sm = new FakeSessionManager();
  const sch = fakeScheduler();
  const projects = { listProjects: () => [{ id: 'p1', name: 'P1', root: projectRoot, exists: true }] };
  const core = createChannels({ dir, root, sessionManager: sm, scheduler: sch, projects, logger: { info() {}, warn() {} }, launchDelayMs: 0, turnIdleMs: 400 });
  await core.updateConfig({
    accessMode: 'whitelist',
    whitelist: [{ channel: 'custom', userId: 'u1', conversationId: '' }],
    bindings: [{ channel: 'custom', userId: 'u1', projectId: 'p1' }],
    custom: { enabled: true, pluginPath: 'plugin.js', config: { hello: 'world' } },
  });
  await core.start();
  assert.equal(typeof globalThis.__chOnMessage, 'function');
  assert.deepEqual(globalThis.__chConfig, { hello: 'world' });
  assert.equal(core.status().channels.custom.running, true);

  // 未授权用户被拒绝
  await globalThis.__chOnMessage({ userId: 'u2', conversationId: 'c2', text: 'hi' });
  assert.match(globalThis.__chSent[0].text, /未授权/);
  globalThis.__chSent.length = 0;

  // 已授权 + 已绑定 → 创建 PTY 会话，完成后只回最终抽取内容
  await globalThis.__chOnMessage({ userId: 'u1', conversationId: 'c1', text: '你好', extra: { msgId: 'm1', sessionWebhook: 'http://x' } });
  assert.equal(sm.writes.length >= 1, true);
  assert.ok(sm.writes.some((w) => w.data.includes('--prompt') && w.data.includes('你好')));
  assert.ok(sm.writes.some((w) => w.data.includes('DF_DONE:')));
  await wait(80);
  assert.equal(globalThis.__chSent.length, 1);
  assert.equal(globalThis.__chSent[0].text, '最终答案内容');
  assert.ok(!globalThis.__chSent[0].text.includes('DF_DONE'));
  assert.equal(globalThis.__chSent[0].conversationId, 'c1');
  assert.deepEqual(globalThis.__chSent[0].extra, { msgId: 'm1', sessionWebhook: 'http://x' });
  const sess = sm.get('s1');
  assert.equal(sess.kind, 'agent');
  assert.ok(sess.env.DEVFLOW_CHANNEL_TOKEN);
  assert.equal(core.verifyToken(sess.env.DEVFLOW_CHANNEL_TOKEN).userId, 'u1');

  await core.stop();
  assert.equal(core.status().channels.custom.running, false);
});

test('channels core：每条用户消息先在 .opencode/workflows_temp 下创建临时工作流再执行', async () => {
  const dir = tmp();
  const root = tmp();
  const projectRoot = tmp();
  writePlugin(root);
  globalThis.__chSent = [];
  delete globalThis.__chOnMessage;
  const sm = new FakeSessionManager();
  const sch = fakeScheduler();
  const projects = { listProjects: () => [{ id: 'p1', name: 'P1', root: projectRoot, exists: true }] };
  const core = createChannels({ dir, root, sessionManager: sm, scheduler: sch, projects, logger: { info() {}, warn() {} }, launchDelayMs: 0, turnIdleMs: 400 });
  await core.updateConfig({
    accessMode: 'whitelist',
    whitelist: [{ channel: 'custom', userId: 'u1', conversationId: '' }],
    bindings: [{ channel: 'custom', userId: 'u1', projectId: 'p1' }],
    custom: { enabled: true, pluginPath: 'plugin.js', config: {} },
  });
  await core.start();
  await globalThis.__chOnMessage({ userId: 'u1', conversationId: 'c1', text: '帮我修一个 bug' });
  const wfRoot = path.join(projectRoot, '.opencode', 'workflows_temp');
  const dirs = fs.readdirSync(wfRoot, { withFileTypes: true }).filter((e) => e.isDirectory()).map((e) => e.name);
  assert.equal(dirs.length, 1);
  const wfDir = path.join(wfRoot, dirs[0]);
  const promptFile = path.join(wfDir, '100_提示词.md');
  assert.ok(fs.existsSync(promptFile), '应创建 100_提示词.md');
  assert.match(fs.readFileSync(promptFile, 'utf8'), /帮我修一个 bug/);
  assert.ok(fs.existsSync(path.join(wfDir, '000_系统提示词.md')), '应写入工作流目录提示');
  assert.ok(sm.writes.some((w) => w.data.includes('帮我修一个 bug') && w.data.includes('DF_DONE:')));
  assert.ok(sm.writes.some((w) => w.data.includes(wfDir) || w.data.includes(wfDir.replace(/\\/g, '/'))));
  await wait(80);
  assert.equal(globalThis.__chSent[0].text, '最终答案内容');
  await core.stop();
});

test('channels core：Claude 系 Agent（codeagentcli）用 claude 命令启动并带 --session-id', async () => {
  const dir = tmp();
  const root = tmp();
  const projectRoot = tmp();
  writePlugin(root);
  globalThis.__chSent = [];
  delete globalThis.__chOnMessage;
  const sm = new FakeSessionManager();
  const origCreate = sm.create.bind(sm);
  sm.create = async (opts = {}) => {
    const s = await origCreate(opts);
    if (opts.kind === 'agent' && opts.agentId === 'codeagentcli') s.agentSessionId = '11111111-1111-4111-8111-111111111111';
    return s;
  };
  const codeagent = { id: 'codeagentcli', name: 'codeagentcli', cmd: 'codeagentcli', resume: 'claude' };
  const projects = { listProjects: () => [{ id: 'p1', name: 'P1', root: projectRoot, exists: true }] };
  const core = createChannels({
    dir, root, sessionManager: sm, scheduler: fakeScheduler(), projects,
    resolveAgent: () => codeagent, listAgents: () => [codeagent],
    logger: { info() {}, warn() {} }, launchDelayMs: 0, turnIdleMs: 400,
  });
  await core.updateConfig({
    accessMode: 'whitelist',
    whitelist: [{ channel: 'custom', userId: 'u1', conversationId: '' }],
    bindings: [{ channel: 'custom', userId: 'u1', projectId: 'p1' }],
    custom: { enabled: true, pluginPath: 'plugin.js', config: {} },
  });
  await core.start();
  await globalThis.__chOnMessage({ userId: 'u1', conversationId: 'c1', text: '你好' });
  const launch = sm.writes.find((w) => String(w.data).startsWith('claude'));
  assert.ok(launch, 'codeagentcli 应用 claude 命令启动会话');
  assert.ok(launch.data.includes('claude --session-id 11111111-1111-4111-8111-111111111111'), '启动命令带 --session-id');
  await core.stop();
});

test('channels core：/task 入队、任务完成回发结果，/project 切换绑定', async () => {
  const dir = tmp();
  const root = tmp();
  const p1 = tmp();
  const p2 = tmp();
  writePlugin(root);
  globalThis.__chSent = [];
  delete globalThis.__chOnMessage;
  const sm = new FakeSessionManager();
  const sch = fakeScheduler();
  const projects = { listProjects: () => [{ id: 'p1', name: 'P1', root: p1, exists: true }, { id: 'p2', name: 'P2', root: p2, exists: true }] };
  const core = createChannels({ dir, root, sessionManager: sm, scheduler: sch, projects, logger: { info() {}, warn() {} }, turnIdleMs: 200 });
  await core.updateConfig({
    accessMode: 'whitelist',
    whitelist: [{ channel: 'custom', userId: 'u1', conversationId: '' }],
    bindings: [{ channel: 'custom', userId: 'u1', projectId: 'p1' }],
    custom: { enabled: true, pluginPath: 'plugin.js', config: {} },
  });
  await core.start();
  await globalThis.__chOnMessage({ userId: 'u1', conversationId: 'c1', text: '/help' });
  assert.match(globalThis.__chSent.at(-1).text, /\/task/);

  await globalThis.__chOnMessage({ userId: 'u1', conversationId: 'c1', text: '/task 生成周报' });
  assert.equal(sch.store.listTasks().length, 1);
  const task = sch.store.listTasks()[0];
  assert.equal(task.type, 'ai');
  assert.equal(task.ai.prompt, '生成周报');
  assert.equal(task.cwd, p1);
  assert.equal(sch.queue.jobs.length, 1);
  assert.match(globalThis.__chSent.at(-1).text, /已加入任务队列/);

  // 任务结束通知回发到来源会话
  const job = sch.queue.jobs[0];
  job.result = JSON.stringify({ reportMarkdown: '# 周报完成' });
  await core.handleSchedulerEvent('run-end', { taskId: task.id, jobId: job.jobId, status: 1 });
  assert.match(globalThis.__chSent.at(-1).text, /任务「生成周报」执行成功/);
  assert.match(globalThis.__chSent.at(-1).text, /周报完成/);

  await globalThis.__chOnMessage({ userId: 'u1', conversationId: 'c1', text: '/project p2' });
  assert.match(globalThis.__chSent.at(-1).text, /已绑定项目：p2/);
  assert.equal(core.store.findBinding('custom', 'u1'), 'p2');

  await globalThis.__chOnMessage({ userId: 'u1', conversationId: 'c1', text: '/cron every 2 hour 巡检' });
  const tasks = sch.store.listTasks();
  assert.equal(tasks.length, 2);
  assert.equal(tasks[1].schedule.interval.every, 2);
  assert.equal(tasks[1].schedule.interval.unit, 'hour');
  await core.stop();
});

test('channels core：同一目录下不同群复用同一会话，同群继续复用并持久化', async () => {
  const dir = tmp();
  const root = tmp();
  const projectRoot = tmp();
  writePlugin(root);
  globalThis.__chSent = [];
  const sm = new FakeSessionManager();
  const sch = fakeScheduler();
  const projects = { listProjects: () => [{ id: 'p1', name: 'P1', root: projectRoot, exists: true }] };
  const core = createChannels({ dir, root, sessionManager: sm, scheduler: sch, projects, logger: { info() {}, warn() {} }, launchDelayMs: 0, turnIdleMs: 400 });
  await core.updateConfig({
    accessMode: 'whitelist',
    whitelist: [{ channel: 'custom', userId: 'u1' }, { channel: 'custom', userId: 'u2' }],
    bindings: [{ channel: 'custom', userId: 'u1', projectId: 'p1' }, { channel: 'custom', userId: 'u2', projectId: 'p1' }],
    custom: { enabled: true, pluginPath: 'plugin.js', config: {} },
  });
  await core.start();
  await globalThis.__chOnMessage({ userId: 'u1', conversationId: 'c1', text: '第一条' });
  await globalThis.__chOnMessage({ userId: 'u2', conversationId: 'c2', text: '第二条' });
  assert.equal(sm.n, 1);
  const rec1 = core.store.getConversationSession('custom:c1');
  const rec2 = core.store.getConversationSession('custom:c2');
  assert.equal(rec1.sessionId, 's1');
  assert.equal(rec2.sessionId, 's1');
  assert.equal(rec1.agentId, 'opencode');
  assert.ok(sm.get('s1').name.includes('c2'));
  // 同一群再来消息时复用同一个会话
  await globalThis.__chOnMessage({ userId: 'u1', conversationId: 'c1', text: '第三条' });
  assert.equal(sm.n, 1);
  assert.equal(core.store.getConversationSession('custom:c1').sessionId, 's1');
  assert.ok(fs.existsSync(path.join(dir, 'sessions.json')));
  assert.ok(sm.writes.filter((w) => w.id === 's1' && w.data.includes('第一条')).length >= 1);
  assert.ok(sm.writes.filter((w) => w.id === 's1' && w.data.includes('第三条')).length >= 1);
  await core.stop();
});

test('channels core：每个 Agent 对应自己的会话，切换 Agent 不销毁旧会话且可切回', async () => {
  const dir = tmp();
  const root = tmp();
  const projectRoot = tmp();
  writePlugin(root);
  globalThis.__chSent = [];
  const sm = new FakeSessionManager();
  const sch = fakeScheduler();
  const projects = { listProjects: () => [{ id: 'p1', name: 'P1', root: projectRoot, exists: true }] };
  const agents = [{ id: 'a1', name: 'Alpha', cmd: 'agent-one' }, { id: 'a2', name: 'Beta', cmd: 'agent-two' }];
  const core = createChannels({
    dir, root, sessionManager: sm, scheduler: sch, projects,
    resolveAgent: () => ({ id: 'a1', cmd: 'agent-one' }),
    listAgents: () => agents,
    logger: { info() {}, warn() {} }, launchDelayMs: 0, turnIdleMs: 400,
  });
  await core.updateConfig({
    accessMode: 'whitelist',
    whitelist: [{ channel: 'custom', userId: 'u1' }],
    bindings: [{ channel: 'custom', userId: 'u1', projectId: 'p1' }],
    custom: { enabled: true, pluginPath: 'plugin.js', config: {} },
  });
  await core.start();
  await globalThis.__chOnMessage({ userId: 'u1', conversationId: 'c1', text: '你好' });
  assert.equal(sm.n, 1);
  assert.equal(core.store.getConversationSession('custom:c1').agentId, 'a1');
  await globalThis.__chOnMessage({ userId: 'u1', conversationId: 'c1', text: '/agent' });
  assert.match(globalThis.__chSent.at(-1).text, /a2/);
  await globalThis.__chOnMessage({ userId: 'u1', conversationId: 'c1', text: '/agent Beta' });
  assert.match(globalThis.__chSent.at(-1).text, /已切换项目 p1 的 Agent：a2/);
  await wait(150);
  const rec = core.store.getConversationSession('custom:c1');
  assert.equal(rec.agentId, 'a2');
  assert.notEqual(rec.sessionId, 's1');
  assert.ok(sm.writes.some((w) => w.id === rec.sessionId && w.data.includes('agent-two')));
  assert.equal(sm.sessions.size, 2);
  assert.ok(core.store.getAgentSession('custom', 'c1', 'a1'));
  assert.ok(core.store.getAgentSession('custom', 'c1', 'a2'));
  await globalThis.__chOnMessage({ userId: 'u1', conversationId: 'c1', text: '继续' });
  assert.equal(core.store.getConversationSession('custom:c1').sessionId, rec.sessionId);
  assert.equal(sm.n, 2);
  await globalThis.__chOnMessage({ userId: 'u1', conversationId: 'c1', text: '/agent Alpha' });
  await wait(150);
  assert.equal(core.store.getConversationSession('custom:c1').sessionId, 's1');
  assert.equal(core.store.getConversationSession('custom:c1').agentId, 'a1');
  assert.equal(sm.n, 2);
  await core.stop();
});

test('channels core：重启后按持久化会话恢复，恢复失败自动重建并提示', async () => {
  const dir = tmp();
  const root = tmp();
  const projectRoot = tmp();
  writePlugin(root);
  const projects = { listProjects: () => [{ id: 'p1', name: 'P1', root: projectRoot, exists: true }] };
  const makeCore = (sm, restoreSessionById) => createChannels({
    dir, root, sessionManager: sm, scheduler: fakeScheduler(), projects,
    restoreSessionById, logger: { info() {}, warn() {} }, launchDelayMs: 0, restoreDelayMs: 0, restoreReadyTimeoutMs: 0, turnIdleMs: 400,
  });
  const cfg = {
    accessMode: 'whitelist',
    whitelist: [{ channel: 'custom', userId: 'u1' }],
    bindings: [{ channel: 'custom', userId: 'u1', projectId: 'p1' }],
    custom: { enabled: true, pluginPath: 'plugin.js', config: {} },
  };
  const convRec = (sessionId) => ({ channel: 'custom', conversationId: 'c1', projectId: 'p1', cwd: projectRoot, sessionId, agentId: 'opencode', agentCmd: 'opencode' });

  // 恢复成功：按「通道 + 群 ID」找回同一个会话并复用 s_old
  const sm1 = new FakeSessionManager();
  const restored = [];
  const core1 = makeCore(sm1, async (id) => {
    restored.push(id);
    const s = { id, alive: true };
    sm1.sessions.set(id, s);
    return { ok: true, session: s };
  });
  core1.store.setConversationSession('custom:c1', convRec('s_old'));
  globalThis.__chSent = [];
  await core1.updateConfig(cfg);
  await core1.start();
  await globalThis.__chOnMessage({ userId: 'u1', conversationId: 'c1', text: '恢复一下' });
  assert.deepEqual(restored, ['s_old']);
  assert.equal(sm1.n, 0);
  assert.equal(core1.store.getConversationSession('custom:c1').sessionId, 's_old');
  assert.ok(sm1.writes.some((w) => w.id === 's_old' && w.data.includes('恢复一下')));
  await core1.stop();

  // 恢复返回了兜底 shell 会话：不能复用，必须重建 agent 会话
  const smShell = new FakeSessionManager();
  const coreShell = makeCore(smShell, async (id) => {
    const s = { id, alive: true, kind: 'shell', cwd: projectRoot };
    smShell.sessions.set(id, s);
    return { ok: true, session: s };
  });
  coreShell.store.setConversationSession('custom:c1', convRec('s_shell'));
  globalThis.__chSent = [];
  await coreShell.updateConfig(cfg);
  await coreShell.start();
  await globalThis.__chOnMessage({ userId: 'u1', conversationId: 'c1', text: '重建 shell' });
  assert.notEqual(coreShell.store.getConversationSession('custom:c1').sessionId, 's_shell');
  assert.ok(smShell.writes.some((w) => w.data.includes('opencode')));
  assert.ok(globalThis.__chSent.some((m) => m.text.includes('最终答案内容')));
  await coreShell.stop();

  // 恢复失败：重建新会话并提示
  const sm2 = new FakeSessionManager();
  const core2 = makeCore(sm2, async () => ({ ok: false, reason: 'missing' }));
  core2.store.setConversationSession('custom:c1', convRec('s_gone'));
  globalThis.__chSent = [];
  await core2.updateConfig(cfg);
  await core2.start();
  await globalThis.__chOnMessage({ userId: 'u1', conversationId: 'c1', text: '重建一下' });
  assert.equal(sm2.n, 1);
  assert.equal(core2.store.getConversationSession('custom:c1').sessionId, 's1');
  assert.ok(!globalThis.__chSent.some((m) => m.text.includes('原会话无法恢复')));
  assert.ok(globalThis.__chSent.some((m) => m.text.includes('最终答案内容')));
  await core2.stop();
});

test('channels core：不发送回执与过程进度，只回抽取后的最终结果', async () => {
  const dir = tmp();
  const root = tmp();
  const projectRoot = tmp();
  writePlugin(root);
  globalThis.__chSent = [];
  const sm = new FakeSessionManager();
  const projects = { listProjects: () => [{ id: 'p1', name: 'P1', root: projectRoot, exists: true }] };
  const core = createChannels({
    dir, root, sessionManager: sm, scheduler: fakeScheduler(), projects,
    logger: { info() {}, warn() {} }, launchDelayMs: 0, turnIdleMs: 400,
    progressIntervalMs: 0, progressMaxPerTurn: 3, progressMaxLen: 20,
  });
  await core.updateConfig({
    accessMode: 'whitelist',
    whitelist: [{ channel: 'custom', userId: 'u1' }],
    bindings: [{ channel: 'custom', userId: 'u1', projectId: 'p1' }],
    custom: { enabled: true, pluginPath: 'plugin.js', config: {} },
  });
  await core.start();
  await globalThis.__chOnMessage({ userId: 'u1', conversationId: 'c1', text: '写点东西' });
  assert.equal(globalThis.__chSent.length, 1);
  assert.equal(globalThis.__chSent[0].text, '最终答案内容');
  assert.ok(!globalThis.__chSent.some((m) => m.text.includes('DF_DONE')));
  await core.stop();
});

test('channels core：/workflow 列表、触发、步骤进度与状态查询', async () => {
  const dir = tmp();
  const root = tmp();
  const projectRoot = tmp();
  writePlugin(root);
  globalThis.__chSent = [];
  const sm = new FakeSessionManager();
  const sch = fakeScheduler();
  const projects = { listProjects: () => [{ id: 'p1', name: 'P1', root: projectRoot, exists: true }] };
  const wfDir = projectRoot;
  const resolveWorkflow = async ({ query }) => {
    if (!query) return { workflows: [{ id: 'wf1', label: '测试流', steps: 2, dir: wfDir }] };
    if (query === '测试流' || query === 'wf1') return { workflow: { id: 'wf1', label: '测试流', dir: wfDir, steps: 2 } };
    return { error: 'not-found' };
  };
  const core = createChannels({
    dir, root, sessionManager: sm, scheduler: sch, projects, resolveWorkflow,
    logger: { info() {}, warn() {} }, launchDelayMs: 0, turnIdleMs: 400, workflowPollMs: 20,
  });
  await core.updateConfig({
    accessMode: 'whitelist',
    whitelist: [{ channel: 'custom', userId: 'u1' }],
    bindings: [{ channel: 'custom', userId: 'u1', projectId: 'p1' }],
    custom: { enabled: true, pluginPath: 'plugin.js', config: {} },
  });
  await core.start();
  await globalThis.__chOnMessage({ userId: 'u1', conversationId: 'c1', text: '你好' });
  await globalThis.__chOnMessage({ userId: 'u1', conversationId: 'c1', text: '/workflow' });
  assert.match(globalThis.__chSent.at(-1).text, /wf1/);
  await globalThis.__chOnMessage({ userId: 'u1', conversationId: 'c1', text: '/workflow run 测试流' });
  assert.match(globalThis.__chSent.at(-1).text, /已入队执行/);
  const task = sch.store.listTasks().find((t) => t.ai && t.ai.workflowDir === wfDir);
  assert.ok(task);
  const job = sch.queue.jobs.find((j) => j.taskId === task.id);
  assert.ok(job);
  const runDir = sch.store.runDirFor(task.id, job.jobId);
  fs.mkdirSync(runDir, { recursive: true });
  fs.writeFileSync(path.join(runDir, 'workflow-state.json'), JSON.stringify({ workflow: 'wf1', total: 2, currentIndex: 0, completedThrough: -1, status: 'running' }), 'utf8');
  await wait(70);
  assert.ok(globalThis.__chSent.some((m) => m.text.includes('进度') && m.text.includes('1/2')));
  await globalThis.__chOnMessage({ userId: 'u1', conversationId: 'c1', text: `/workflow status ${job.jobId}` });
  assert.match(globalThis.__chSent.at(-1).text, new RegExp(job.jobId));
  job.result = JSON.stringify({ reportMarkdown: '# 工作流完成', workflowState: { workflow: 'wf1', total: 2, completedThrough: 1, status: 'done' } });
  await core.handleSchedulerEvent('run-end', { taskId: task.id, jobId: job.jobId, status: 1 });
  assert.match(globalThis.__chSent.at(-1).text, /工作流完成/);
  await core.stop();

  // 未找到工作流
  await core.start();
  await globalThis.__chOnMessage({ userId: 'u1', conversationId: 'c1', text: '/workflow run nope' });
  assert.match(globalThis.__chSent.at(-1).text, /未找到工作流/);
  await core.stop();
});

test('channels core：同一会话可反复发送并收到对应回复', async () => {
  const dir = tmp();
  const root = tmp();
  const projectRoot = tmp();
  writePlugin(root);
  globalThis.__chSent = [];
  const sm = new FakeSessionManager();
  const projects = { listProjects: () => [{ id: 'p1', name: 'P1', root: projectRoot, exists: true }] };
  const core = createChannels({
    dir, root, sessionManager: sm, scheduler: fakeScheduler(), projects,
    logger: { info() {}, warn() {} }, launchDelayMs: 0, turnIdleMs: 400,
  });
  await core.updateConfig({
    accessMode: 'all',
    bindings: [{ channel: 'custom', userId: 'u1', projectId: 'p1' }],
    custom: { enabled: true, pluginPath: 'plugin.js', config: {} },
  });
  await core.start();
  await globalThis.__chOnMessage({ userId: 'u1', conversationId: 'c1', text: '第一轮' });
  await globalThis.__chOnMessage({ userId: 'u1', conversationId: 'c1', text: '第二轮' });
  assert.equal(sm.n, 1);
  assert.equal(core.store.getConversationSession('custom:c1').sessionId, 's1');
  const finals = globalThis.__chSent.filter((m) => m.text.includes('最终答案内容'));
  assert.equal(finals.length, 2);
  assert.ok(sm.writes.filter((w) => w.id === 's1' && w.data.includes('第一轮')).length >= 1);
  assert.ok(sm.writes.filter((w) => w.id === 's1' && w.data.includes('第二轮')).length >= 1);
  await core.stop();
});

test('channels core：未显式绑定用户时回退到默认项目', async () => {
  const dir = tmp();
  const root = tmp();
  const projectRoot = tmp();
  writePlugin(root);
  globalThis.__chSent = [];
  const sm = new FakeSessionManager();
  const projects = { listProjects: () => [{ id: 'p1', name: 'P1', root: projectRoot, exists: true }] };
  const core = createChannels({
    dir, root, sessionManager: sm, scheduler: fakeScheduler(), projects,
    getDefaultProjectId: () => 'p1',
    logger: { info() {}, warn() {} }, launchDelayMs: 0, turnIdleMs: 400,
  });
  await core.updateConfig({ accessMode: 'all', custom: { enabled: true, pluginPath: 'plugin.js', config: {} } });
  await core.start();
  await globalThis.__chOnMessage({ userId: 'u1', conversationId: 'c1', text: '用默认项目' });
  const sess = sm.get('s1');
  assert.ok(sess);
  assert.equal(sess.projectId, 'p1');
  assert.equal(sess.cwd, projectRoot);
  assert.ok(globalThis.__chSent.some((m) => m.text.includes('最终答案内容')));
  await core.stop();
});

test('channels core：未实现通道不会启动并显示 not-implemented', async () => {
  const dir = tmp();
  const root = tmp();
  fs.writeFileSync(path.join(root, 'unimpl.js'), `module.exports = {
    id: 'unimpl', name: 'unimpl', implemented: false,
    async start() {}, async stop() {}, async send() {},
  };`, 'utf8');
  const core = createChannels({ dir, root, logger: { info() {}, warn() {} } });
  await core.updateConfig({ unimpl: { enabled: true, pluginPath: 'unimpl.js', config: {} } });
  await core.start();
  const st = core.status();
  assert.equal(st.channels.unimpl.running, false);
  assert.equal(st.channels.unimpl.implemented, false);
  assert.equal(st.channels.unimpl.error, 'not-implemented');
});

test('channels core：新建 opencode 系会话通过 --prompt 首轮投递，避免启动期丢消息', async () => {
  setOpencodeAutoSupport('nga', '--auto');
  const dir = tmp();
  const root = tmp();
  const projectRoot = tmp();
  writePlugin(root);
  globalThis.__chSent = [];
  const sm = new FakeSessionManager();
  const agents = [{ id: 'nga', name: 'nga', cmd: 'nga', resume: 'opencode' }];
  const projects = { listProjects: () => [{ id: 'p1', name: 'P1', root: projectRoot, exists: true }] };
  const core = createChannels({
    dir, root, sessionManager: sm, scheduler: fakeScheduler(), projects,
    resolveAgent: () => agents[0], listAgents: () => agents,
    logger: { info() {}, warn() {} }, launchDelayMs: 0, turnIdleMs: 400,
  });
  await core.updateConfig({
    accessMode: 'all',
    bindings: [{ channel: 'custom', userId: 'u1', projectId: 'p1' }],
    custom: { enabled: true, pluginPath: 'plugin.js', config: {} },
  });
  await core.start();
  await globalThis.__chOnMessage({ userId: 'u1', conversationId: 'c1', text: '你好钉钉' });
  assert.equal(sm.writes.length, 1);
  assert.ok(sm.writes[0].data.includes('nga --auto --prompt '));
  assert.ok(sm.writes[0].data.includes('你好钉钉'));
  assert.ok(sm.writes[0].data.endsWith('\r'));
  assert.ok(globalThis.__chSent.some((m) => m.text.includes('最终答案内容')));
  await core.stop();
});

test('channels core：恢复会话先等重放就绪标记再写提示词', async () => {
  const dir = tmp();
  const root = tmp();
  const projectRoot = tmp();
  writePlugin(root);
  globalThis.__chSent = [];
  const sm = new FakeSessionManager();
  const projects = { listProjects: () => [{ id: 'p1', name: 'P1', root: projectRoot, exists: true }] };
  let writesBeforeReplay = -1;
  const core = createChannels({
    dir, root, sessionManager: sm, scheduler: fakeScheduler(), projects,
    restoreSessionById: async (id) => {
      const s = { id, alive: true, restored: true, restoredAt: Date.now() };
      sm.sessions.set(id, s);
      setTimeout(() => {
        writesBeforeReplay = sm.writes.length;
        sm.emit('data', s, '\x1b[29;4H⬝⬝⬝⬝\x1b[25;6H\r\nDF_DONE:old1:0\r\n');
      }, 30);
      return { ok: true, session: s };
    },
    logger: { info() {}, warn() {} }, launchDelayMs: 0, restoreReadyTimeoutMs: 500, turnIdleMs: 400,
  });
  await core.updateConfig({
    accessMode: 'all',
    bindings: [{ channel: 'custom', userId: 'u1', projectId: 'p1' }],
    custom: { enabled: true, pluginPath: 'plugin.js', config: {} },
  });
  core.store.setConversationSession('custom:c1', {
    channel: 'custom', conversationId: 'c1', projectId: 'p1', cwd: projectRoot,
    sessionId: 's_old', agentId: 'opencode', agentCmd: 'opencode', lastDoneToken: 'DF_DONE:old1:0',
  });
  await core.start();
  await globalThis.__chOnMessage({ userId: 'u1', conversationId: 'c1', text: '恢复消息' });
  assert.equal(writesBeforeReplay, 0);
  assert.ok(sm.writes.some((w) => w.id === 's_old' && w.data.includes('恢复消息')));
  assert.ok(globalThis.__chSent.some((m) => m.text.includes('最终答案内容')));
  await core.stop();
});

test('channels core：回复解析按标记提取并剔除 TUI 噪声', async () => {
  const dir = tmp();
  const root = tmp();
  const projectRoot = tmp();
  writePlugin(root);
  globalThis.__chSent = [];
  const sm = new FakeSessionManager();
  sm.write = function write(id, data) {
    this.writes.push({ id, data: String(data) });
    const s = this.sessions.get(id);
    if (!s) return false;
    const m = String(data).match(/DF_DONE:\\?"[、,，]\\?"([0-9a-f]+)/);
    if (m) {
      const mid = m[1];
      setTimeout(() => {
        const body = JSON.stringify({ status: 'ok', reply: '答案第一行\n答案第二行' });
        this.emit('data', s, `\x1b[20;6HDFREPLYSTART${mid}\r\n\x1b[38;2;238;238;238m${body}\x1b[29;4H⬝⬝⬝⬝\r\nDFREPLYEND${mid}\r\nDF_DONE\x1b[29;4H⬝⬝⬝⬝\x1b[20;13H:${mid}:0\x1b[0m`);
      }, 10);
    }
    return true;
  };
  const projects = { listProjects: () => [{ id: 'p1', name: 'P1', root: projectRoot, exists: true }] };
  const core = createChannels({
    dir, root, sessionManager: sm, scheduler: fakeScheduler(), projects,
    logger: { info() {}, warn() {} }, launchDelayMs: 0, turnIdleMs: 400, progressIntervalMs: -1,
  });
  await core.updateConfig({
    accessMode: 'all',
    bindings: [{ channel: 'custom', userId: 'u1', projectId: 'p1' }],
    custom: { enabled: true, pluginPath: 'plugin.js', config: {} },
  });
  await core.start();
  await globalThis.__chOnMessage({ userId: 'u1', conversationId: 'c1', text: '问题' });
  const last = globalThis.__chSent.at(-1);
  assert.ok(last.text.includes('答案第一行'));
  assert.ok(last.text.includes('答案第二行'));
  assert.ok(!last.text.includes('DF_DONE'));
  assert.ok(!last.text.includes('DFREPLY'));
  assert.ok(!last.text.includes('⬝'));
  await core.stop();
});

test('channels core：TUI 吞掉完成标记尾字符或路径反斜杠时仍能快速解析发送', async () => {
  const dir = tmp();
  const root = tmp();
  const projectRoot = tmp();
  writePlugin(root);
  globalThis.__chSent = [];
  const sm = new FakeSessionManager();
  sm.write = function write(id, data) {
    this.writes.push({ id, data: String(data) });
    const s = this.sessions.get(id);
    if (!s) return false;
    const m = String(data).match(/DF_DONE:\\?"[、,，]\\?"([0-9a-f]+)/);
    if (m) {
      const mid = m[1];
      setTimeout(() => {
        const body = '{"status":"ok","reply":"路径 D:\\root\\victoria"}';
        this.emit('data', s, `DFREPLYSTART${mid}\r\n${body}\r\nDFREPLYEND${mid}\r\nDF_DONE:${mid.slice(0, -1)}:0\r\n`);
      }, 10);
    }
    return true;
  };
  const projects = { listProjects: () => [{ id: 'p1', name: 'P1', root: projectRoot, exists: true }] };
  const core = createChannels({
    dir, root, sessionManager: sm, scheduler: fakeScheduler(), projects,
    logger: { info() {}, warn() {} }, launchDelayMs: 0, turnIdleMs: 5000, turnReplyIdleMs: 5000,
  });
  await core.updateConfig({
    accessMode: 'all',
    bindings: [{ channel: 'custom', userId: 'u1', projectId: 'p1' }],
    custom: { enabled: true, pluginPath: 'plugin.js', config: {} },
  });
  await core.start();
  const t0 = Date.now();
  await globalThis.__chOnMessage({ userId: 'u1', conversationId: 'c1', text: '路径' });
  assert.ok(Date.now() - t0 < 1000, '完成标记容错后应立即结束当前轮次');
  assert.equal(globalThis.__chSent.at(-1).text, '路径 D:\\root\\victoria');
  await core.stop();
});

test('channels core：完成标记缺失但已见回答开始标记时，短静默兜底返回最终结果', async () => {
  const dir = tmp();
  const root = tmp();
  const projectRoot = tmp();
  writePlugin(root);
  globalThis.__chSent = [];
  const sm = new FakeSessionManager();
  sm.write = function write(id, data) {
    this.writes.push({ id, data: String(data) });
    const s = this.sessions.get(id);
    if (!s) return false;
    const m = String(data).match(/DF_DONE:\\?"[、,，]\\?"([0-9a-f]+)/);
    if (m) {
      const mid = m[1];
      setTimeout(() => {
        this.emit('data', s, `提示示例 {"status":"ok","reply":"给用户的最终回复"} DFREPLYSTART${mid}\r\n{"status":"ok","reply":"真实答案"}\r\n`);
      }, 10);
    }
    return true;
  };
  const projects = { listProjects: () => [{ id: 'p1', name: 'P1', root: projectRoot, exists: true }] };
  const core = createChannels({
    dir, root, sessionManager: sm, scheduler: fakeScheduler(), projects,
    logger: { info() {}, warn() {} }, launchDelayMs: 0, turnIdleMs: 5000, turnReplyIdleMs: 80,
  });
  await core.updateConfig({
    accessMode: 'all',
    bindings: [{ channel: 'custom', userId: 'u1', projectId: 'p1' }],
    custom: { enabled: true, pluginPath: 'plugin.js', config: {} },
  });
  await core.start();
  const t0 = Date.now();
  await globalThis.__chOnMessage({ userId: 'u1', conversationId: 'c1', text: '问题' });
  assert.ok(Date.now() - t0 < 1500, '应走短静默兜底而不是 5s 空闲超时');
  assert.equal(globalThis.__chSent.at(-1).text, '真实答案');
  await core.stop();
});

test('channels core：思考过程引用完成标记时不提前结束，等到最终 JSON 再回复', async () => {
  const dir = tmp();
  const root = tmp();
  const projectRoot = tmp();
  writePlugin(root);
  globalThis.__chSent = [];
  const sm = new FakeSessionManager();
  sm.write = function write(id, data) {
    this.writes.push({ id, data: String(data) });
    const s = this.sessions.get(id);
    if (!s) return false;
    const m = String(data).match(/DF_DONE:\\?"[、,，]\\?"([0-9a-f]+)/);
    if (m) {
      const mid = m[1];
      setTimeout(() => {
        this.emit('data', s, `思考：先输出 DFREPLYSTART${mid}，再输出 DFREPLYEND${mid}，最后 DF_DONE:${mid}:0\r\n`);
      }, 10);
      setTimeout(() => {
        this.emit('data', s, `DFREPLYSTART${mid}\r\n{"status":"ok","reply":"最终答案"}\r\nDFREPLYEND${mid}\r\nDF_DONE:${mid}:0\r\n`);
      }, 80);
    }
    return true;
  };
  const projects = { listProjects: () => [{ id: 'p1', name: 'P1', root: projectRoot, exists: true }] };
  const core = createChannels({
    dir, root, sessionManager: sm, scheduler: fakeScheduler(), projects,
    logger: { info() {}, warn() {} }, launchDelayMs: 0, turnIdleMs: 1000,
  });
  await core.updateConfig({
    accessMode: 'all',
    bindings: [{ channel: 'custom', userId: 'u1', projectId: 'p1' }],
    custom: { enabled: true, pluginPath: 'plugin.js', config: {} },
  });
  await core.start();
  await globalThis.__chOnMessage({ userId: 'u1', conversationId: 'c1', text: '问题' });
  assert.equal(globalThis.__chSent.at(-1).text, '最终答案');
  await core.stop();
});

test('channels core：模拟用户请求可截获回复，并按开关决定是否转发真实通道', async () => {
  const dir = tmp();
  const root = tmp();
  const projectRoot = tmp();
  writePlugin(root);
  globalThis.__chSent = [];
  const sm = new FakeSessionManager();
  const projects = { listProjects: () => [{ id: 'p1', name: 'P1', root: projectRoot, exists: true }] };
  const core = createChannels({
    dir, root, sessionManager: sm, scheduler: fakeScheduler(), projects,
    logger: { info() {}, warn() {} }, launchDelayMs: 0, turnIdleMs: 400,
  });
  await core.updateConfig({
    accessMode: 'all',
    bindings: [{ channel: 'custom', userId: 'u1', projectId: 'p1' }],
    custom: { enabled: true, pluginPath: 'plugin.js', config: {} },
  });
  await core.start();
  const r1 = await core.simulateIncoming('custom', { userId: 'u1', conversationId: 'sim-1', text: '你好' }, { forward: false });
  assert.ok(r1.replies.length >= 1);
  assert.equal(r1.replies.at(-1).text, '最终答案内容');
  assert.equal(globalThis.__chSent.length, 0, 'forward=false 不应真正发送到通道');
  const r2 = await core.simulateIncoming('custom', { userId: 'u1', conversationId: 'sim-2', text: '你好' }, { forward: true });
  assert.equal(r2.replies.at(-1).text, '最终答案内容');
  assert.ok(globalThis.__chSent.some((m) => m.text === '最终答案内容'), 'forward=true 应同时发送到通道');
  await core.stop();
});

test('channels core：默认工作目录/默认 Agent 与群目录覆盖，JSON 回复抽取', async () => {
  const dir = tmp();
  const root = tmp();
  const defDir = tmp();
  const grpDir = tmp();
  writePlugin(root);
  globalThis.__chSent = [];
  const sm = new FakeSessionManager();
  const agents = [{ id: 'a1', name: 'Alpha', cmd: 'agent-one' }, { id: 'a2', name: 'Beta', cmd: 'agent-two' }];
  const projects = { listProjects: () => [] };
  const core = createChannels({
    dir, root, sessionManager: sm, scheduler: fakeScheduler(), projects,
    resolveAgent: () => agents[0], listAgents: () => agents,
    logger: { info() {}, warn() {} }, launchDelayMs: 0, turnIdleMs: 400,
  });
  await core.updateConfig({
    accessMode: 'all',
    workDir: defDir,
    defaultAgent: 'a2',
    conversations: [{ channel: 'custom', conversationId: 'c2', workDir: grpDir }],
    custom: { enabled: true, pluginPath: 'plugin.js', config: {} },
  });
  await core.start();
  await globalThis.__chOnMessage({ userId: 'u1', conversationId: 'c1', text: '默认群' });
  await globalThis.__chOnMessage({ userId: 'u1', conversationId: 'c2', text: '指定群' });
  assert.equal(sm.get('s1').cwd, defDir);
  assert.equal(sm.get('s2').cwd, grpDir);
  assert.equal(sm.get('s1').agentId, 'a2');
  assert.equal(sm.get('s2').agentId, 'a2');
  assert.equal(core.publicConfig().workDir, defDir);
  assert.equal(core.publicConfig().defaultAgent, 'a2');
  assert.equal(core.publicConfig().conversations.length, 1);
  assert.equal(core.store.conversationWorkDir('custom', 'c2'), grpDir);
  assert.equal(core.store.conversationWorkDir('custom', 'c1'), '');

  // 工作目录不存在时给出明确提示
  await core.updateConfig({ workDir: path.join(defDir, 'not-exists') });
  globalThis.__chSent = [];
  await globalThis.__chOnMessage({ userId: 'u1', conversationId: 'c1', text: '错误目录' });
  assert.match(globalThis.__chSent.at(-1).text, /工作目录不存在/);

  // JSON 解析失败/失败状态走兜底失败文案，不泄露原始输出
  const sm3 = new FakeSessionManager();
  sm3.write = function write(id, data) {
    this.writes.push({ id, data: String(data) });
    const s = this.sessions.get(id);
    if (!s) return false;
    const m = String(data).match(/DF_DONE:\\?"[、,，]\\?"([0-9a-f]+)/);
    if (m) {
      const mid = m[1];
      setTimeout(() => this.emit('data', s, `DFREPLYSTART${mid}\r\n\r\nDFREPLYEND${mid}\r\nDF_DONE:${mid}:0\r\n`), 10);
    }
    return true;
  };
  const core3 = createChannels({
    dir: tmp(), root, sessionManager: sm3, scheduler: fakeScheduler(), projects: { listProjects: () => [] },
    resolveAgent: () => agents[0], listAgents: () => agents, getDefaultProjectId: () => '',
    logger: { info() {}, warn() {} }, launchDelayMs: 0, turnIdleMs: 400,
  });
  await core3.updateConfig({ accessMode: 'all', workDir: defDir, custom: { enabled: true, pluginPath: 'plugin.js', config: {} } });
  await core3.start();
  globalThis.__chSent = [];
  await globalThis.__chOnMessage({ userId: 'u1', conversationId: 'c9', text: '坏 json' });
  const failOut = globalThis.__chSent.at(-1).text;
  assert.ok(!failOut.includes('not-json'));
  assert.ok(failOut.includes('处理失败'));
  await core3.stop();
  await core.stop();
});

test('channels core：Agent 未输出 JSON/标记时把纯文本当最终回复发出', async () => {
  const dir = tmp();
  const root = tmp();
  const projectRoot = tmp();
  writePlugin(root);
  globalThis.__chSent = [];
  const sm = new FakeSessionManager();
  const emitted = new Set();
  sm.write = function write(id, data) {
    this.writes.push({ id, data: String(data) });
    const s = this.sessions.get(id);
    if (!s) return false;
    if (!emitted.has(id)) {
      emitted.add(id);
      setTimeout(() => this.emit('data', s, '现在是 12:20。'), 10);
    }
    return true;
  };
  const core = createChannels({
    dir, root, sessionManager: sm, scheduler: fakeScheduler(),
    projects: { listProjects: () => [{ id: 'p1', name: 'P1', root: projectRoot, exists: true }] },
    resolveAgent: () => ({ id: 'a1', name: 'Alpha', cmd: 'agent-one' }), listAgents: () => [{ id: 'a1', name: 'Alpha', cmd: 'agent-one' }],
    logger: { info() {}, warn() {} }, launchDelayMs: 0, turnIdleMs: 200,
  });
  await core.updateConfig({
    accessMode: 'all', workDir: projectRoot,
    custom: { enabled: true, pluginPath: 'plugin.js', config: {} },
  });
  await core.start();
  await globalThis.__chOnMessage({ userId: 'u1', conversationId: 'c-plain', text: '现在几点' });
  assert.equal(globalThis.__chSent.at(-1).text, '现在是 12:20。');
  const recs = core.messages({ channel: 'custom' });
  assert.equal(recs.length, 1);
  assert.equal(recs[0].question, '现在几点');
  assert.equal(recs[0].answer, '现在是 12:20。');
  assert.ok(recs[0].sessionId.startsWith('s'));
  assert.ok(recs[0].receivedAt > 0);
  assert.ok(recs[0].repliedAt >= recs[0].receivedAt);
  assert.equal(recs[0].status, 'done');
  assert.equal(createChannelStore({ dir }).listMessages({ channel: 'custom' })[0].answer, '现在是 12:20。');
  await core.stop();
});

test('channels core：渠道启动即主动发群通知（带 Agent 与工作目录），每次拉起/重载都发', async () => {
  const dir = tmp();
  const root = tmp();
  const dirA = tmp();
  const dirB = tmp();
  writePlugin(root);
  globalThis.__chSent = [];
  const sm = new FakeSessionManager();
  const agents = [{ id: 'a1', name: 'Alpha', cmd: 'agent-one' }, { id: 'a2', name: 'Beta', cmd: 'agent-two' }];
  const core = createChannels({
    dir, root, port: 33333, version: 'v-test-1',
    sessionManager: sm, scheduler: fakeScheduler(), projects: { listProjects: () => [] },
    resolveAgent: () => agents[0], listAgents: () => agents,
    logger: { info() {}, warn() {} }, launchDelayMs: 0, turnIdleMs: 400, startupNoticeDelayMs: 0,
  });
  await core.updateConfig({
    accessMode: 'all',
    workDir: dirA,
    defaultAgent: 'a1',
    conversations: [{ channel: 'custom', conversationId: 'c1', workDir: dirA }],
    custom: { enabled: true, pluginPath: 'plugin.js', config: {} },
  });
  await core.start();
  assert.equal(globalThis.__chSent.length, 1, '启动后无需用户消息即主动发送通知');
  assert.equal(globalThis.__chSent[0].conversationId, 'c1');
  assert.ok(globalThis.__chSent[0].text.includes('a1'));
  assert.ok(globalThis.__chSent[0].text.includes(dirA));
  assert.ok(globalThis.__chSent[0].text.includes('33333'));
  assert.ok(globalThis.__chSent[0].text.includes('v-test-1'));
  assert.equal(core.publicConfig().port, 33333);
  assert.equal(core.publicConfig().version, 'v-test-1');
  // 修改目录与 Agent 后重载，再次启动时再发一条新通知
  await core.updateConfig({
    defaultAgent: 'a2',
    conversations: [{ channel: 'custom', conversationId: 'c1', workDir: dirB }],
  });
  const notices = globalThis.__chSent.filter((m) => m.text.includes('自定义渠道已启动'));
  assert.equal(notices.length, 2, '每次拉起都重新发送启动通知');
  assert.ok(notices.at(-1).text.includes('a2'));
  assert.ok(notices.at(-1).text.includes(dirB));
  await core.stop();
});

test('channels core：重启后等系统稳定再发启动通知，未稳定即停止时不再发', async () => {
  const dir = tmp();
  const root = tmp();
  const dirA = tmp();
  writePlugin(root);
  globalThis.__chSent = [];
  const sm = new FakeSessionManager();
  const core = createChannels({
    dir, root, sessionManager: sm, scheduler: fakeScheduler(), projects: { listProjects: () => [] },
    logger: { info() {}, warn() {} }, launchDelayMs: 0, turnIdleMs: 400, startupNoticeDelayMs: 120,
  });
  await core.updateConfig({
    accessMode: 'all',
    workDir: dirA,
    conversations: [{ channel: 'custom', conversationId: 'c1', workDir: dirA }],
    custom: { enabled: true, pluginPath: 'plugin.js', config: {} },
  });
  await core.start();
  await wait(50);
  assert.equal(globalThis.__chSent.length, 0, '稳定等待期间不发启动通知');
  await wait(150);
  const notices = globalThis.__chSent.filter((m) => m.text.includes('自定义渠道已启动'));
  assert.equal(notices.length, 1, '稳定后只发一次启动通知');
  // 重载后未等稳定就停止（模拟快速重启），不应发出通知
  globalThis.__chSent = [];
  await core.updateConfig({ workDir: dirA });
  await wait(40);
  await core.stop();
  await wait(150);
  assert.equal(globalThis.__chSent.length, 0, '未稳定就停止时不发启动通知');
});

test('channels core：工作目录或 Agent 与已有会话不一致时强制新建 Agent 会话再回复', async () => {
  const dir = tmp();
  const root = tmp();
  const dirA = tmp();
  const dirB = tmp();
  writePlugin(root);
  globalThis.__chSent = [];
  const sm = new FakeSessionManager();
  const agents = [{ id: 'a1', name: 'Alpha', cmd: 'agent-one' }, { id: 'a2', name: 'Beta', cmd: 'agent-two' }];
  const core = createChannels({
    dir, root, sessionManager: sm, scheduler: fakeScheduler(), projects: { listProjects: () => [] },
    resolveAgent: () => agents[0], listAgents: () => agents,
    logger: { info() {}, warn() {} }, launchDelayMs: 0, turnIdleMs: 400,
  });
  await core.updateConfig({
    accessMode: 'all',
    workDir: dirA,
    defaultAgent: 'a1',
    custom: { enabled: true, pluginPath: 'plugin.js', config: {} },
  });
  await core.start();
  await globalThis.__chOnMessage({ userId: 'u1', conversationId: 'c1', text: '第一问' });
  const rec1 = core.store.getConversationSession('custom:c1');
  assert.equal(sm.get(rec1.sessionId).cwd, dirA);
  assert.equal(sm.get(rec1.sessionId).agentId, 'a1');

  // 切换工作目录：旧会话必须被结束并新建会话
  await core.updateConfig({ workDir: dirB });
  await globalThis.__chOnMessage({ userId: 'u1', conversationId: 'c1', text: '第二问' });
  const rec2 = core.store.getConversationSession('custom:c1');
  assert.notEqual(rec2.sessionId, rec1.sessionId);
  assert.equal(sm.get(rec1.sessionId), null, '旧会话已结束');
  assert.equal(sm.get(rec2.sessionId).cwd, dirB);
  assert.equal(sm.get(rec2.sessionId).agentId, 'a1');

  // 切换 Agent：新建该 Agent 自己的会话，旧 Agent 会话保留
  await core.updateConfig({ defaultAgent: 'a2' });
  await globalThis.__chOnMessage({ userId: 'u1', conversationId: 'c1', text: '第三问' });
  const rec3 = core.store.getConversationSession('custom:c1');
  assert.notEqual(rec3.sessionId, rec2.sessionId);
  assert.ok(sm.get(rec2.sessionId), '旧 Agent 会话保留');
  assert.equal(core.store.getAgentSession('custom', 'c1', 'a1').sessionId, rec2.sessionId);
  assert.equal(sm.get(rec3.sessionId).cwd, dirB);
  assert.equal(sm.get(rec3.sessionId).agentId, 'a2');
  assert.ok(sm.writes.some((w) => w.id === rec3.sessionId && w.data.includes('agent-two')));
  await core.stop();
});

test('channels core：TUI 重绘带出上一轮旧回答 JSON 时仍返回本轮答案', async () => {
  const dir = tmp();
  const root = tmp();
  const projectRoot = tmp();
  writePlugin(root);
  globalThis.__chSent = [];
  const sm = new FakeSessionManager();
  const oldMid = 'aaaa1111';
  sm.write = function write(id, data) {
    this.writes.push({ id, data: String(data) });
    const s = this.sessions.get(id);
    if (!s) return false;
    const m = String(data).match(/DF_DONE:\\?"[、,，]\\?"([0-9a-f]+)/);
    if (m) {
      const mid = m[1];
      setTimeout(() => {
        const cur = `DFREPLYSTART${mid}\r\n{"status":"ok","reply":"本轮新答案"}\r\n`;
        const stale = `DFREPLYSTART${oldMid}\r\n{"status":"ok","reply":"上一轮旧答案"}\r\nDFREPLYEND${oldMid}\r\nDF_DONE:${oldMid}:0\r\n`;
        this.emit('data', s, `${cur}${stale}DFREPLYEND${mid}\r\nDF_DONE:${mid}:0\r\n`);
      }, 10);
    }
    return true;
  };
  const projects = { listProjects: () => [{ id: 'p1', name: 'P1', root: projectRoot, exists: true }] };
  const core = createChannels({
    dir, root, sessionManager: sm, scheduler: fakeScheduler(), projects,
    logger: { info() {}, warn() {} }, launchDelayMs: 0, turnIdleMs: 400,
  });
  await core.updateConfig({
    accessMode: 'all',
    bindings: [{ channel: 'custom', userId: 'u1', projectId: 'p1' }],
    custom: { enabled: true, pluginPath: 'plugin.js', config: {} },
  });
  await core.start();
  await globalThis.__chOnMessage({ userId: 'u1', conversationId: 'c1', text: '问题' });
  assert.equal(globalThis.__chSent.at(-1).text, '本轮新答案');
  await core.stop();
});

test('channels core：sendMessage 复用通道 adapter 并按群聊 extra 发送', async () => {
  const dir = tmp();
  const root = tmp();
  const projectRoot = tmp();
  writePlugin(root);
  globalThis.__chSent = [];
  const sm = new FakeSessionManager();
  const projects = { listProjects: () => [{ id: 'p1', name: 'P1', root: projectRoot, exists: true }] };
  const core = createChannels({
    dir, root, sessionManager: sm, scheduler: fakeScheduler(), projects,
    logger: { info() {}, warn() {} }, launchDelayMs: 0, turnIdleMs: 400,
  });
  await core.updateConfig({
    accessMode: 'all',
    bindings: [{ channel: 'dingtalk', userId: 'u1', projectId: 'p1' }],
    dingtalk: { enabled: true, pluginPath: 'plugin.js', config: {} },
  });
  await core.start();
  const r = await core.sendMessage({ channel: 'dingtalk', conversationId: 'cid1', userId: 'u1', text: 'hello' });
  assert.deepEqual(r, { ok: true, channel: 'dingtalk', conversationId: 'cid1' });
  assert.equal(globalThis.__chSent.length, 1);
  assert.equal(globalThis.__chSent[0].text, 'hello');
  assert.equal(globalThis.__chSent[0].conversationId, 'cid1');
  assert.deepEqual(globalThis.__chSent[0].extra, { conversationType: '2' });
  const empty = await core.sendMessage({ channel: 'dingtalk', conversationId: 'cid1', text: '   ' });
  assert.equal(empty.status, 400);
  assert.equal(empty.error, 'text-required');
  await core.stop();
  const stopped = await core.sendMessage({ channel: 'dingtalk', conversationId: 'cid1', text: 'hi' });
  assert.equal(stopped.status, 409);
  assert.equal(stopped.error, 'channel-not-running');
});

test('channels core：模拟会话标记 simulated，publicConfig 暴露会话名与标记', async () => {
  const dir = tmp();
  const root = tmp();
  const projectRoot = tmp();
  writePlugin(root);
  globalThis.__chSent = [];
  const sm = new FakeSessionManager();
  const projects = { listProjects: () => [{ id: 'p1', name: 'P1', root: projectRoot, exists: true }] };
  const core = createChannels({
    dir, root, sessionManager: sm, scheduler: fakeScheduler(), projects,
    logger: { info() {}, warn() {} }, launchDelayMs: 0, turnIdleMs: 400,
  });
  await core.updateConfig({
    accessMode: 'all',
    bindings: [{ channel: 'custom', userId: 'u1', projectId: 'p1' }],
    custom: { enabled: true, pluginPath: 'plugin.js', config: {} },
  });
  await core.start();
  await core.simulateIncoming('custom', { userId: 'u1', conversationId: 'sim-c', text: '模拟问题', extra: { simulated: true, msgId: 's1' } }, { forward: false });
  await globalThis.__chOnMessage({ userId: 'u1', conversationId: 'realc', text: '真实问题' });
  const list = core.publicConfig().conversationSessions;
  const sim = list.find((s) => s.key === 'custom:sim-c');
  const real = list.find((s) => s.key === 'custom:realc');
  assert.ok(sim);
  assert.equal(sim.simulated, true);
  assert.equal(typeof sim.name, 'string');
  assert.ok(real);
  assert.notEqual(real.simulated, true);
  await core.stop();
});

test('channels store：群会话可单独配置 Agent 并持久化', () => {
  const dir = tmp();
  const s = createChannelStore({ dir });
  s.update({
    conversations: [
      { channel: 'dingtalk', conversationId: 'g1', workDir: '', agentId: 'opencode' },
      { channel: 'dingtalk', conversationId: 'g2', workDir: '/tmp/x', agentId: '' },
    ],
  });
  assert.equal(s.conversationAgent('dingtalk', 'g1'), 'opencode');
  assert.equal(s.conversationAgent('dingtalk', 'g2'), '');
  assert.equal(s.conversationWorkDir('dingtalk', 'g2'), '/tmp/x');
  assert.equal(createChannelStore({ dir }).conversationAgent('dingtalk', 'g1'), 'opencode');
  s.setAgentSession('dingtalk', 'g1', 'opencode', {
    sessionId: 's_agent1', agentCmd: 'opencode', cwd: '/tmp/p',
    workflowPaths: ['/wf/a', '/wf/b'], lastWorkflowJobId: 'j1',
  });
  const reloaded = createChannelStore({ dir }).getAgentSession('dingtalk', 'g1', 'opencode');
  assert.equal(reloaded.sessionId, 's_agent1');
  assert.deepEqual(reloaded.workflowPaths, ['/wf/a', '/wf/b']);
  assert.equal(reloaded.lastWorkflowJobId, 'j1');
});

test('channels core：重启后可从已恢复会话的 ring 中恢复被中断消息的结果', async () => {
  const dir = tmp();
  const root = tmp();
  const projectRoot = tmp();
  const marker = 'DF_DONE:abcd1234:0';
  fs.writeFileSync(path.join(dir, 'messages.json'), JSON.stringify({
    messages: [{
      id: 'm_rec1', channel: 'custom', userId: 'u1', conversationId: 'c1', conversationName: 'c1',
      question: '问题', status: 'running', simulated: true, sessionId: 's1', marker,
      receivedAt: Date.now() - 1000, repliedAt: 0,
    }],
  }), 'utf8');
  const sm = new FakeSessionManager();
  sm.sessions.set('s1', {
    id: 's1', alive: true,
    ring: { content: 'DFREPLYSTARTabcd1234\r\n{"status":"ok","reply":"恢复结果"}\r\nDFREPLYENDabcd1234\r\nDF_DONE:abcd1234:0\r\n' },
  });
  const projects = { listProjects: () => [{ id: 'p1', name: 'P1', root: projectRoot, exists: true }] };
  const core = createChannels({
    dir, root, sessionManager: sm, scheduler: fakeScheduler(), projects,
    logger: { info() {}, warn() {} }, launchDelayMs: 0, turnIdleMs: 400,
  });
  await core.recoverInterrupted();
  const rec = core.messages({ channel: 'custom' })[0];
  assert.equal(rec.status, 'done');
  assert.equal(rec.answer, '恢复结果');
});

test('channels core：默认 Agent 命令不存在时回退到可用 Agent 并写警告日志', async () => {
  const dir = tmp();
  const root = tmp();
  const projectRoot = tmp();
  writePlugin(root);
  const bin = tmp();
  fs.writeFileSync(path.join(bin, 'fallback-agent'), '');
  fs.writeFileSync(path.join(bin, 'fallback-agent.cmd'), '');
  fs.writeFileSync(path.join(bin, 'fallback-agent.bat'), '');
  const prevPath = process.env.PATH;
  const prevPathAlt = process.env.Path;
  process.env.PATH = `${bin};${prevPath || ''}`;
  process.env.Path = process.env.PATH;
  try {
    globalThis.__chSent = [];
    delete globalThis.__chOnMessage;
    const sm = new FakeSessionManager();
    const ghost = { id: 'ghost', name: 'ghost', cmd: 'ghost-not-exist-xyz' };
    const good = { id: 'fallback', name: 'fallback', cmd: 'fallback-agent' };
    const projects = { listProjects: () => [{ id: 'p1', name: 'P1', root: projectRoot, exists: true }] };
    const core = createChannels({
      dir, root, sessionManager: sm, scheduler: fakeScheduler(), projects,
      resolveAgent: () => ghost, listAgents: () => [ghost, good],
      logger: { info() {}, warn() {} }, launchDelayMs: 0, turnIdleMs: 400,
    });
    await core.updateConfig({
      accessMode: 'all',
      bindings: [{ channel: 'custom', userId: 'u1', projectId: 'p1' }],
      custom: { enabled: true, pluginPath: 'plugin.js', config: {} },
    });
    await core.start();
    await globalThis.__chOnMessage({ userId: 'u1', conversationId: 'c1', text: '你好' });
    const sess = sm.get('s1');
    assert.equal(sess.agentId, 'fallback');
    assert.ok(sm.writes.some((w) => w.data.startsWith('fallback-agent')));
    assert.ok(core.logs().some((l) => /fallback to fallback/.test(l.text)));
    await core.stop();
  } finally {
    process.env.PATH = prevPath;
    if (prevPathAlt !== undefined) process.env.Path = prevPathAlt;
    else delete process.env.Path;
  }
});

test('channels core：checkChannelAuth 调用插件 probeLogin 并返回登录状态（含二维码）', async () => {
  const require = (await import('node:module')).createRequire(import.meta.url);
  const welink = require('../../demo_plugins/msg/welink.js');
  const origProbe = welink.probeLogin;
  const origGet = welink.getState;
  const seen = [];
  welink.probeLogin = async ({ cliPath, launch } = {}) => {
    seen.push({ cliPath, launch });
    return {
      ok: false,
      status: 'need_login',
      state: { auth: 'need_login', loginQr: '██', loginPending: true, loginCli: cliPath },
    };
  };
  welink.getState = () => ({ auth: 'need_login', loginQr: '██', loginPending: true });
  try {
    const root = path.resolve(path.dirname(new URL(import.meta.url).pathname.replace(/^\/([A-Za-z]:)/, '$1')), '../..');
    const core = createChannels({ dir: tmp(), root, logger: { info() {}, warn() {} } });
    const r = await core.checkChannelAuth('welink', { cliPath: 'my-cli' }, { launch: true });
    assert.equal(r.ok, false);
    assert.equal(r.status, 'need_login');
    assert.equal(r.state.loginQr, '██');
    assert.deepEqual(seen.at(-1), { cliPath: 'my-cli', launch: true });
    const noLog = await core.checkChannelAuth('welink', { cliPath: 'my-cli' }, { launch: false });
    assert.equal(noLog.status, 'need_login');
    assert.deepEqual(seen.at(-1), { cliPath: 'my-cli', launch: false });
    const missing = await core.checkChannelAuth('', {});
    assert.equal(missing.ok, false);
    assert.equal(missing.code, 'bad_channel');
  } finally {
    welink.probeLogin = origProbe;
    welink.getState = origGet;
  }
});
