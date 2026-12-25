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

setLocale('zh-CN');
process.env.DEVFLOW_DINGTALK_CONFIG_FILE = path.join(os.tmpdir(), `df-no-dingtalk-${process.pid}.ini`);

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
      const m = String(data).match(/"DF_DONE:"、"([^"]+)"、":0"/);
      if (m) {
        const id = m[1];
        const startTok = `DFREPLYSTART${id}`;
        const endTok = `DFREPLYEND${id}`;
        const marker = `DF_DONE:${id}:0`;
        setTimeout(() => this.emit('data', s, `${startTok}\r\n中间过程\r\n`), 5);
        setTimeout(() => this.emit('data', s, `最终答案内容\r\n${endTok}\r\n${marker}\r\n`), 15);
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

test('channels store：通道顺序为钉钉、WeLink、自定义', () => {
  const s = createChannelStore({ dir: tmp() });
  const ids = s.publicConfig().channels.map((c) => c.id);
  const expected = ['dingtalk', 'welink', 'custom'].filter((id) => ids.includes(id));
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

  // 已授权 + 已绑定 → 创建 PTY 会话，先回执，完成后回最终结果
  await globalThis.__chOnMessage({ userId: 'u1', conversationId: 'c1', text: '你好', extra: { msgId: 'm1', sessionWebhook: 'http://x' } });
  assert.equal(sm.writes.length >= 1, true);
  assert.ok(sm.writes.some((w) => w.data.includes('--prompt') && w.data.includes('你好')));
  assert.ok(sm.writes.some((w) => w.data.includes('DF_DONE:')));
  await wait(80);
  assert.equal(globalThis.__chSent.length, 2);
  assert.ok(globalThis.__chSent[0].text.includes('已收到'));
  assert.ok(globalThis.__chSent[1].text.includes('最终答案内容'));
  assert.ok(!globalThis.__chSent[1].text.includes('DF_DONE'));
  assert.equal(globalThis.__chSent[1].conversationId, 'c1');
  assert.deepEqual(globalThis.__chSent[1].extra, { msgId: 'm1', sessionWebhook: 'http://x' });
  const sess = sm.get('s1');
  assert.equal(sess.kind, 'agent');
  assert.ok(sess.env.DEVFLOW_CHANNEL_TOKEN);
  assert.equal(core.verifyToken(sess.env.DEVFLOW_CHANNEL_TOKEN).userId, 'u1');

  await core.stop();
  assert.equal(core.status().channels.custom.running, false);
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

test('channels core：不同群各自拉起会话（标题带群 ID）、同一群复用并持久化', async () => {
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
  assert.equal(sm.n, 2);
  const rec1 = core.store.getConversationSession('custom:c1');
  const rec2 = core.store.getConversationSession('custom:c2');
  assert.equal(rec1.sessionId, 's1');
  assert.equal(rec2.sessionId, 's2');
  assert.equal(rec1.agentId, 'opencode');
  assert.ok(sm.get('s1').name.includes('c1'));
  assert.ok(sm.get('s2').name.includes('c2'));
  // 同一群再来消息时复用同一个会话
  await globalThis.__chOnMessage({ userId: 'u1', conversationId: 'c1', text: '第三条' });
  assert.equal(sm.n, 2);
  assert.equal(core.store.getConversationSession('custom:c1').sessionId, 's1');
  assert.ok(fs.existsSync(path.join(dir, 'sessions.json')));
  assert.ok(sm.writes.filter((w) => w.id === 's1' && w.data.includes('第一条')).length >= 1);
  assert.ok(sm.writes.filter((w) => w.id === 's1' && w.data.includes('第三条')).length >= 1);
  await core.stop();
});

test('channels core：/agent 切换复用同一会话记录（同目录仍只有一个会话）', async () => {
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
  assert.equal(rec.sessionId, 's1');
  assert.equal(rec.agentId, 'a2');
  assert.ok(sm.writes.some((w) => w.id === 's1' && w.data.includes('agent-two')));
  assert.equal(sm.sessions.size, 1);
  await globalThis.__chOnMessage({ userId: 'u1', conversationId: 'c1', text: '继续' });
  assert.equal(core.store.getConversationSession('custom:c1').sessionId, 's1');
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
  assert.ok(globalThis.__chSent.some((m) => m.text.includes('原会话无法恢复')));
  assert.ok(globalThis.__chSent.some((m) => m.text.includes('最终答案内容')));
  await core2.stop();
});

test('channels core：回执后按节流发送过程进度，完成回最终结果', async () => {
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
  assert.equal(globalThis.__chSent.length, 3);
  assert.match(globalThis.__chSent[0].text, /已收到/);
  assert.match(globalThis.__chSent[1].text, /执行进度/);
  assert.match(globalThis.__chSent[1].text, /中间过程/);
  assert.match(globalThis.__chSent[2].text, /最终答案内容/);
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

test('channels core：未实现模板不会启动并显示 not-implemented', async () => {
  const dir = tmp();
  const root = path.resolve(path.dirname(new URL(import.meta.url).pathname.replace(/^\/([A-Za-z]:)/, '$1')), '..', '..');
  const core = createChannels({ dir, root, logger: { info() {}, warn() {} } });
  await core.updateConfig({ custom: { enabled: true, pluginPath: 'demo_plugins/msg/channel.js', config: {} } });
  await core.start();
  const st = core.status();
  assert.equal(st.channels.custom.running, false);
  assert.equal(st.channels.custom.implemented, false);
  assert.equal(st.channels.custom.error, 'not-implemented');
});

test('channels core：新建 opencode 系会话通过 --prompt 首轮投递，避免启动期丢消息', async () => {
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
  assert.ok(sm.writes[0].data.includes('nga --prompt '));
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
    const m = String(data).match(/"DF_DONE:"、"([^"]+)"、":0"/);
    if (m) {
      const mid = m[1];
      setTimeout(() => {
        this.emit('data', s, `\x1b[20;6HDFREPLYSTART${mid}\r\n\x1b[38;2;238;238;238m答案第一行\x1b[29;4H⬝⬝⬝⬝\r\n答案第二行\r\nDFREPLYEND${mid}\r\nDF_DONE\x1b[29;4H⬝⬝⬝⬝\x1b[20;13H:${mid}:0\x1b[0m`);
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
