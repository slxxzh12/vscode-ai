import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { EventEmitter } from 'node:events';
import { createChannelStore } from '../channels/store.js';
import { createChannels } from '../channels/core.js';
import { parseSlashCommand, parseCronSpec, splitMessageText } from '../channels/commands.js';
import { SchedulerStore } from '../scheduler/store.js';
import { createEngine } from '../scheduler/engine.js';
import { setLocale } from '../i18n.js';

setLocale('zh-CN');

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
        const marker = `DF_DONE:${m[1]}:0`;
        setTimeout(() => this.emit('data', s, '中间过程\r\n'), 5);
        setTimeout(() => this.emit('data', s, `最终答案内容\r\n${marker}\r\n`), 15);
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
  assert.equal(pub.dingtalk.appSecret, '');
  assert.equal(pub.dingtalk.appSecretSet, true);
  assert.equal(pub.dingtalk.appKey, 'ak');
  assert.equal(pub.dingtalk.enabled, true);
  assert.equal(s.isAllowed('dingtalk', { userId: 'u1' }), true);
  assert.equal(s.isAllowed('dingtalk', { userId: 'u2' }), false);
  assert.equal(s.findBinding('dingtalk', 'u1'), 'p1');
  s.update({ accessMode: 'all' });
  assert.equal(s.isAllowed('dingtalk', { userId: 'u2' }), true);
  s.recordTaskOrigin('t1', { channel: 'custom', userId: 'u9', conversationId: 'c9' });
  assert.equal(s.getTaskOrigin('t1').channel, 'custom');
  // 再次保存不覆盖已有 secret
  s.update({ dingtalk: { appKey: 'ak2', appSecret: '' } });
  assert.equal(s.effectiveDingtalk().appSecret, 'sec');
  s.update({ dingtalk: { clearAppSecret: true } });
  assert.equal(s.effectiveDingtalk().appSecret, '');
});

test('commands：解析斜杠指令与定时语法', () => {
  assert.deepEqual(parseSlashCommand('/task 写周报'), { command: 'task', rest: '写周报', arg: '写周报' });
  assert.equal(parseSlashCommand('普通消息'), null);
  assert.deepEqual(parseCronSpec('every 30m 巡检'), { schedule: { mode: 'interval', interval: { every: 30, unit: 'minute' } }, prompt: '巡检' });
  assert.deepEqual(parseCronSpec('every 2 hour 巡检'), { schedule: { mode: 'interval', interval: { every: 2, unit: 'hour' } }, prompt: '巡检' });
  assert.deepEqual(parseCronSpec('daily 9:30 巡检'), { schedule: { mode: 'daily', daily: { at: '09:30', weekdays: [] } }, prompt: '巡检' });
  assert.equal(parseCronSpec('bad').error, 'bad-schedule');
  assert.deepEqual(splitMessageText('a'.repeat(500), 200), ['a'.repeat(200), 'a'.repeat(200), 'a'.repeat(100)]);
});

test('channels core：插件收消息、白名单、绑定、整轮完成后一次性回复', async () => {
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

  // 已授权 + 已绑定 → 创建 PTY 会话，完整回答后只发送一次
  await globalThis.__chOnMessage({ userId: 'u1', conversationId: 'c1', text: '你好', extra: { msgId: 'm1', sessionWebhook: 'http://x' } });
  assert.equal(sm.writes.length >= 2, true);
  assert.ok(sm.writes.some((w) => w.data.includes('DF_DONE:')));
  await wait(80);
  assert.equal(globalThis.__chSent.length, 1);
  assert.ok(globalThis.__chSent[0].text.includes('最终答案内容'));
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

test('channels core：未实现模板不会启动并显示 not-implemented', async () => {
  const dir = tmp();
  const root = path.resolve(path.dirname(new URL(import.meta.url).pathname.replace(/^\/([A-Za-z]:)/, '$1')), '..', '..');
  const core = createChannels({ dir, root, logger: { info() {}, warn() {} } });
  await core.updateConfig({ custom: { enabled: true, pluginPath: 'demo_plugins/channel.js', config: {} } });
  await core.start();
  const st = core.status();
  assert.equal(st.channels.custom.running, false);
  assert.equal(st.channels.custom.implemented, false);
  assert.equal(st.channels.custom.error, 'not-implemented');
});
