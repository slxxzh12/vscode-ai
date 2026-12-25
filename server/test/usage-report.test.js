import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {
  parseInviteLink, nextSlot, loadReportConfig, saveReportConfig, createUsageReporter, pickVoidSessionDays, pickVoidMonths,
} from '../usage-report.js';

function tmpFile() {
  return path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'df-report-')), 'usage-report.json');
}

test('parseInviteLink：解析 master 访问链接的 host/port/token，并解出 pk 里的群主公钥', () => {
  assert.deepEqual(parseInviteLink('http://192.168.1.5:22222/?access=abc123'),
    { masterUrl: 'http://192.168.1.5:22222', token: 'abc123', masterPublicKey: '' });
  assert.deepEqual(parseInviteLink('  http://127.0.0.1:12345/?access=tk  '),
    { masterUrl: 'http://127.0.0.1:12345', token: 'tk', masterPublicKey: '' });
  const pem = '-----BEGIN PUBLIC KEY-----\nabc\n-----END PUBLIC KEY-----';
  const pk = Buffer.from(pem, 'utf8').toString('base64url');
  assert.deepEqual(parseInviteLink(`http://127.0.0.1:12345/?access=tk&pk=${pk}`),
    { masterUrl: 'http://127.0.0.1:12345', token: 'tk', masterPublicKey: pem });
});

test('parseInviteLink：缺 token / 非 http / 空串都报 bad-link', () => {
  assert.deepEqual(parseInviteLink('http://127.0.0.1:22222/'), { error: 'bad-link' });
  assert.deepEqual(parseInviteLink('ftp://127.0.0.1:22222/?access=tk'), { error: 'bad-link' });
  assert.deepEqual(parseInviteLink(''), { error: 'bad-link' });
  assert.deepEqual(parseInviteLink('随便一串'), { error: 'bad-link' });
});

test('nextSlot：每 4 小时（0/4/8/12/16/20 点窗口）各安排一次', () => {
  const at = (h, m = 0, day = 19) => new Date(2026, 9, day, h, m, 0, 0).getTime();
  // 12 点窗口内：未跑过立即执行；跑过后等 16 点
  assert.deepEqual(nextSlot(at(12, 30), ''), { key: '2026-10-19:12', at: at(12, 30) });
  assert.deepEqual(nextSlot(at(12, 30), '2026-10-19:12'), { key: '2026-10-19:16', at: at(16, 0) });
  // 窗口外：等下一个时间点
  assert.deepEqual(nextSlot(at(11, 30), ''), { key: '2026-10-19:12', at: at(12, 0) });
  assert.deepEqual(nextSlot(at(13, 5), ''), { key: '2026-10-19:16', at: at(16, 0) });
  // 16 点窗口内：未跑过立即执行；跑过后等 20 点
  assert.deepEqual(nextSlot(at(16, 30), ''), { key: '2026-10-19:16', at: at(16, 30) });
  assert.deepEqual(nextSlot(at(16, 30), '2026-10-19:16'), { key: '2026-10-19:20', at: at(20, 0) });
  assert.deepEqual(nextSlot(at(17, 5), ''), { key: '2026-10-19:20', at: at(20, 0) });
  // 20 点窗口内：未跑过立即执行；跑过后等次日 0 点
  assert.deepEqual(nextSlot(at(20, 30), ''), { key: '2026-10-19:20', at: at(20, 30) });
  assert.deepEqual(nextSlot(at(20, 30), '2026-10-19:20'), { key: '2026-10-20:0', at: at(0, 0, 20) });
  assert.deepEqual(nextSlot(at(21, 0), ''), { key: '2026-10-20:0', at: at(0, 0, 20) });
  assert.deepEqual(nextSlot(at(23, 30), ''), { key: '2026-10-20:0', at: at(0, 0, 20) });
  assert.deepEqual(nextSlot(at(1, 30, 20), ''), { key: '2026-10-20:4', at: at(4, 0, 20) });
});

test('loadReportConfig 默认值与 saveReportConfig 落盘读回', () => {
  const file = tmpFile();
  assert.deepEqual(loadReportConfig(file), { masterUrl: '', token: '', days: 60, masterPublicKey: '', lastSlot: '' });
  saveReportConfig(file, { masterUrl: 'http://a:1', token: 'tk', days: 3 });
  assert.deepEqual(loadReportConfig(file), { masterUrl: 'http://a:1', token: 'tk', days: 3, masterPublicKey: '', lastSlot: '' });
  fs.writeFileSync(file, 'broken', 'utf8');
  assert.deepEqual(loadReportConfig(file), { masterUrl: '', token: '', days: 60, masterPublicKey: '', lastSlot: '' });
});

test('未配置 master 时：仍采集并本地落库自己那份，但不 POST', async () => {
  const file = tmpFile();
  const local = [];
  const calls = [];
  const r = createUsageReporter({
    file, identity: () => ({ machineId: 'm1', username: 'u1', host: '10.0.0.2', port: 33333 }),
    peers: { upsert: (u) => { local.push(u); return u; } },
    collect: async ({ cmd, days }) => ({ agent: cmd, days, sessions: 9, input: 500 }),
    fetchFn: async () => { calls.push('fetch'); return { ok: true, json: async () => ({ ok: true }) }; },
  });
  const out = await r.reportNow();
  assert.equal(out.ok, false);
  assert.equal(out.error, 'not-configured');
  assert.deepEqual(calls, []);
  assert.equal(local.length, 1);
  assert.equal(local[0].machineId, 'm1');
  assert.equal(local[0].host, '10.0.0.2');
  assert.equal(local[0].sessions, 9);
  assert.equal(local[0].input, 500);
});

test('reportNow：把 agent 的 statsCmd 原样传给采集器', async () => {
  const file = tmpFile();
  let seenArgs = null;
  const r = createUsageReporter({
    file, identity: () => ({ machineId: 'm1' }),
    cmd: 'nga.cmd', statsCmd: 'nga.cmd stats --days {days}',
    collect: async (args) => { seenArgs = args; return { sessions: 1 }; },
  });
  await r.reportNow();
  assert.equal(seenArgs.cmd, 'nga.cmd');
  assert.equal(seenArgs.statsCmd, 'nga.cmd stats --days {days}');
});

test('onLocal：本地落库后回调（供写快照/广播）', async () => {
  const file = tmpFile();
  const seen = [];
  const r = createUsageReporter({
    file, identity: () => ({ machineId: 'm1' }),
    peers: { upsert: (u) => u },
    onLocal: (rec) => seen.push(rec && rec.machineId),
    collect: async () => ({ sessions: 1 }),
  });
  await r.reportNow();
  assert.deepEqual(seen, ['m1']);
});

test('reportNow：带 X-DF-Token POST 到 /api/usage/report，body 带机器身份与用量，同时本地落库', async () => {
  const file = tmpFile();
  saveReportConfig(file, { masterUrl: 'http://10.0.0.9:22222', token: 'tk', days: 7 });
  const seen = [];
  const local = [];
  const r = createUsageReporter({
    file,
    identity: () => ({ machineId: 'm1', employeeId: 'e1', username: 'u1', host: '10.0.0.2', port: 22222, hostname: 'alice-pc' }),
    peers: { upsert: (u) => { local.push(u); return u; } },
    collect: async ({ cmd, days }) => ({ agent: cmd, days, sessions: 4, messages: 8, input: 1000, output: 100 }),
    fetchFn: async (url, opts) => { seen.push({ url, opts }); return { ok: true, json: async () => ({ ok: true }) }; },
    cmd: 'opencode',
  });
  const out = await r.reportNow();
  assert.equal(out.ok, true);
  assert.equal(seen.length, 1);
  assert.equal(seen[0].url, 'http://10.0.0.9:22222/api/usage/report');
  assert.equal(seen[0].opts.method, 'POST');
  assert.equal(seen[0].opts.headers['X-DF-Token'], 'tk');
  const body = JSON.parse(seen[0].opts.body);
  assert.equal(body.machineId, 'm1');
  assert.equal(body.employeeId, 'e1');
  assert.equal(body.host, '10.0.0.2');
  assert.equal(body.port, 22222);
  assert.equal(body.hostname, 'alice-pc');
  assert.equal(body.usage.sessions, 4);
  assert.equal(local.length, 1);
  assert.equal(local[0].sessions, 4);
  assert.equal(local[0].hostname, 'alice-pc');
  assert.equal(r.status().lastOk, true);
  assert.equal(r.status().lastError, '');
});

test('reportNow：chatDaily 上报当天聊天数，并写入 usage.chatMessages 与每日落库', async () => {
  const file = tmpFile();
  saveReportConfig(file, { masterUrl: 'http://10.0.0.9:22222', token: 'tk' });
  const nowTs = new Date(2026, 9, 19, 10, 0, 0).getTime();
  const d = new Date(nowTs);
  const p = (n) => String(n).padStart(2, '0');
  const today = `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())}`;
  let wireBody = null;
  const chatDays = [];
  const r = createUsageReporter({
    file,
    identity: () => ({ machineId: 'm1' }),
    peers: {
      upsert: (u) => u,
      upsertChatDay: (id, day, n) => chatDays.push({ id, day, n }),
    },
    collect: async ({ cmd, days }) => ({ agent: cmd, days, sessions: 3 }),
    getChatDaily: () => ({ [today]: 7 }),
    now: () => nowTs,
    fetchFn: async (_url, opts) => { wireBody = JSON.parse(opts.body); return { ok: true, json: async () => ({ ok: true }) }; },
  });
  await r.reportNow();
  assert.equal(wireBody.chatDaily[today], 7);
  assert.equal(wireBody.usage.chatMessages, 7);
  assert.deepEqual(chatDays, [{ id: 'm1', day: today, n: 7 }]);
});

test('reportNow：onCollected 拿到带原文的采集结果，peers/上报体不含 raw/cmdline', async () => {
  const file = tmpFile();
  saveReportConfig(file, { masterUrl: 'http://10.0.0.9:22222', token: 'tk' });
  const collected = [];
  const local = [];
  let wireBody = null;
  const r = createUsageReporter({
    file,
    identity: () => ({ machineId: 'm1' }),
    peers: { upsert: (u) => { local.push(u); return u; } },
    collect: async ({ cmd, days }) => ({ agent: cmd, days, sessions: 4, raw: 'RAW OUTPUT', cmdline: 'opencode stats --days 7' }),
    onCollected: (u) => collected.push(u),
    fetchFn: async (_url, opts) => { wireBody = JSON.parse(opts.body); return { ok: true, json: async () => ({ ok: true }) }; },
  });
  await r.reportNow();
  assert.equal(collected.length, 1);
  assert.equal(collected[0].raw, 'RAW OUTPUT');
  assert.equal(wireBody.usage.raw, undefined);
  assert.equal(wireBody.usage.cmdline, undefined);
  assert.equal(wireBody.usage.sessions, 4);
  assert.equal(local[0].raw, undefined);
});

test('reportNow：403 bad-token 记入 lastError 且不抛错', async () => {
  const file = tmpFile();
  saveReportConfig(file, { masterUrl: 'http://10.0.0.9:22222', token: 'bad' });
  const r = createUsageReporter({
    file, identity: () => ({ machineId: 'm1' }),
    collect: async () => ({ sessions: 1 }),
    fetchFn: async () => ({ ok: false, status: 403, json: async () => ({ error: 'bad-token' }) }),
  });
  const out = await r.reportNow();
  assert.equal(out.ok, false);
  assert.equal(out.error, 'bad-token');
  assert.equal(r.status().lastOk, false);
  assert.equal(r.status().lastError, 'bad-token');
});

test('reportImage：图片识别用量上报带 source=image（本地 + 上报体）', async () => {
  const file = tmpFile();
  saveReportConfig(file, { masterUrl: 'http://10.0.0.9:22222', token: 'tk' });
  const local = [];
  let wireBody = null;
  const r = createUsageReporter({
    file, identity: () => ({ machineId: 'm1', username: 'u1', host: '10.0.0.2', port: 22222 }),
    peers: { upsert: (u) => { local.push(u); return u; } },
    fetchFn: async (_url, opts) => { wireBody = JSON.parse(opts.body); return { ok: true, json: async () => ({ ok: true }) }; },
  });
  const out = await r.reportImage({ agent: 'opencode', days: 60, sessions: 21, messages: 3986 });
  assert.equal(out.ok, true);
  assert.equal(wireBody.usage.source, 'image');
  assert.equal(wireBody.usage.sessions, 21);
  assert.equal(local[0].source, 'image');
  assert.equal(local[0].sessions, 21);
});

test('pickVoidSessionDays：按窗口过滤、按天/消息排序、字段规整', () => {
  const nowTs = new Date(2026, 9, 19, 10, 0, 0).getTime();
  const rows = [
    { day: '2026-10-19', sessionId: 's1', tabName: 'a', userId: 'u', messages: 2, chars: 5, extra: 'x' },
    { day: '2026-10-18', sessionId: 's1', tabName: 'a', messages: 5, chars: 9 },
    { day: '2026-01-01', sessionId: 'old', messages: 9, chars: 9 },
    { day: 'bad', messages: 1 },
    { day: '2026-10-19', sessionId: 'zero', messages: 0, chars: 0 },
  ];
  const out = pickVoidSessionDays(rows, { days: 30, nowTs });
  assert.deepEqual(out.map((r) => r.day), ['2026-10-19', '2026-10-18']);
  assert.deepEqual(Object.keys(out[0]).sort(), ['chars', 'day', 'messages', 'projectId', 'sessionId', 'tabName', 'userId', 'userName']);
  assert.equal(out[0].sessionId, 's1');
  assert.equal(out[0].messages, 2);
});

test('reportNow：getVoidSessionDays 随上报体发送 voidSessionDays', async () => {
  const file = tmpFile();
  saveReportConfig(file, { masterUrl: 'http://h:22222', token: 'tk', days: 30 });
  const nowTs = new Date(2026, 9, 19, 10, 0, 0).getTime();
  let body = null;
  const r = createUsageReporter({
    file, identity: () => ({ machineId: 'm1' }),
    collect: async () => ({ sessions: 1 }),
    getVoidSessionDays: () => [
      { day: '2026-10-19', sessionId: 's1', tabName: 'a', messages: 2, chars: 5 },
      { day: '2026-01-01', sessionId: 'old', messages: 9 },
    ],
    now: () => nowTs,
    fetchFn: async (_u, opts) => { body = JSON.parse(opts.body); return { ok: true, json: async () => ({ ok: true }) }; },
  });
  await r.reportNow();
  assert.equal(body.voidSessionDays.length, 1);
  assert.equal(body.voidSessionDays[0].sessionId, 's1');
  assert.equal(body.voidSessionDays[0].messages, 2);
});

test('pickVoidMonths：校验月份、去零、按月份/消息排序、字段规整', () => {
  const rows = [
    { month: '2026-09', userId: 'u1', userName: 'Alice', messages: 2, chars: 5, extra: 'x' },
    { month: '2026-10', userId: 'u1', userName: 'Alice', messages: 5, chars: 9 },
    { month: '2026-11', userId: 'u2', messages: 5, chars: 9 },
    { month: 'bad', userId: 'u1', messages: 1 },
    { month: '2026-12', userId: 'u1', messages: 0, chars: 0 },
  ];
  const out = pickVoidMonths(rows);
  assert.deepEqual(out.map((r) => r.month), ['2026-11', '2026-10', '2026-09']);
  assert.deepEqual(Object.keys(out[0]).sort(), ['chars', 'messages', 'month', 'userId', 'userName']);
  assert.equal(out[1].messages, 5);
  assert.equal(out[1].chars, 9);
});

test('reportNow：getVoidMonths 随上报体发送 voidMonths（不受 days 窗口限制）', async () => {
  const file = tmpFile();
  saveReportConfig(file, { masterUrl: 'http://h:22222', token: 'tk', days: 7 });
  let body = null;
  const r = createUsageReporter({
    file, identity: () => ({ machineId: 'm1' }),
    collect: async () => ({ sessions: 1 }),
    getVoidMonths: () => [
      { month: '2025-01', userId: 'u1', userName: 'Alice', messages: 3, chars: 8 },
      { month: '2026-10', userId: 'u1', userName: 'Alice', messages: 2, chars: 5 },
    ],
    fetchFn: async (_u, opts) => { body = JSON.parse(opts.body); return { ok: true, json: async () => ({ ok: true }) }; },
  });
  await r.reportNow();
  assert.equal(body.voidMonths.length, 2);
  assert.equal(body.voidMonths[0].month, '2026-10');
  assert.equal(body.voidMonths[1].month, '2025-01');
});

test('setConfig：保存配置并回读', () => {
  const file = tmpFile();
  const r = createUsageReporter({ file, identity: () => ({ machineId: 'm1' }) });
  const cfg = r.setConfig({ masterUrl: 'http://a:22222', token: 'tk', days: 7 });
  assert.deepEqual(cfg, { masterUrl: 'http://a:22222', token: 'tk', days: 7, masterPublicKey: '', lastSlot: '' });
  assert.deepEqual(loadReportConfig(file), cfg);
});

test('start：窗口内启动立即上报并记住本窗口，下一窗口不重复', async () => {
  const file = tmpFile();
  saveReportConfig(file, { masterUrl: 'http://a:22222', token: 'tk' });
  const delays = [];
  let reported = 0;
  const nowTs = new Date(2026, 9, 19, 12, 30, 0, 0).getTime();
  const r = createUsageReporter({
    file, identity: () => ({ machineId: 'm1' }),
    collect: async () => ({ sessions: 1 }),
    fetchFn: async () => { reported += 1; return { ok: true, json: async () => ({ ok: true }) }; },
    now: () => nowTs,
    scheduleFn: (fn, ms) => { delays.push(ms); if (ms === 0) setTimeout(fn, 0); return { unref() {} }; },
  });
  r.start();
  await new Promise((res) => setTimeout(res, 20));
  assert.equal(reported, 1);
  assert.equal(delays[0], 0);
  assert.equal(loadReportConfig(file).lastSlot, '2026-10-19:12');
  assert.equal(delays[1], new Date(2026, 9, 19, 16, 0, 0, 0).getTime() - nowTs);
  r.stop();
});

test('start：窗口外启动不立即上报，等到下一个窗口', async () => {
  const file = tmpFile();
  saveReportConfig(file, { masterUrl: 'http://a:22222', token: 'tk' });
  const delays = [];
  let reported = 0;
  const nowTs = new Date(2026, 9, 19, 15, 0, 0, 0).getTime();
  const r = createUsageReporter({
    file, identity: () => ({ machineId: 'm1' }),
    collect: async () => ({ sessions: 1 }),
    fetchFn: async () => { reported += 1; return { ok: true, json: async () => ({ ok: true }) }; },
    now: () => nowTs,
    scheduleFn: (fn, ms) => { delays.push(ms); return { unref() {} }; },
  });
  r.start();
  await new Promise((res) => setTimeout(res, 20));
  assert.equal(reported, 0);
  assert.deepEqual(delays, [new Date(2026, 9, 19, 16, 0, 0, 0).getTime() - nowTs]);
  r.stop();
});

test('reportNow：resolveAgent 提供时每次上报动态取默认 agent', async () => {
  const file = tmpFile();
  const seen = [];
  let current = { cmd: 'opencode', statsCmd: 'opencode stats --days {days}' };
  const r = createUsageReporter({
    file, identity: () => ({ machineId: 'm1' }),
    resolveAgent: () => current,
    collect: async (args) => { seen.push(args); return { sessions: 1 }; },
  });
  await r.reportNow();
  current = { cmd: 'codeagentcli', statsCmd: 'codeagentcli stats --days {days}' };
  await r.reportNow();
  assert.equal(seen.length, 2);
  assert.equal(seen[0].cmd, 'opencode');
  assert.equal(seen[0].statsCmd, 'opencode stats --days {days}');
  assert.equal(seen[1].cmd, 'codeagentcli');
  assert.equal(seen[1].statsCmd, 'codeagentcli stats --days {days}');
});

test('reportNow：读 statsFile 解析上报，并触发一次后台刷新', async () => {
  const file = tmpFile();
  saveReportConfig(file, { masterUrl: 'http://h:22222', token: 'tk' });
  const refreshed = [];
  let wireBody = null;
  const r = createUsageReporter({
    file, identity: () => ({ machineId: 'm1' }),
    statsFile: '/data/stats.txt',
    readStats: () => ({ exists: true, raw: 'RAW', mtimeMs: 123, parsed: { sessions: 5, messages: 50 } }),
    refresh: (args) => { refreshed.push(args); },
    fetchFn: async (_u, opts) => { wireBody = JSON.parse(opts.body); return { ok: true, json: async () => ({ ok: true }) }; },
  });
  const out = await r.reportNow();
  assert.equal(out.ok, true);
  assert.equal(wireBody.usage.sessions, 5);
  assert.equal(wireBody.usage.raw, undefined);
  assert.equal(refreshed.length, 1);
  assert.equal(refreshed[0].statsFile, '/data/stats.txt');
});

test('reportNow：无 statsFile 数据时跳过上报但仍触发刷新', async () => {
  const file = tmpFile();
  saveReportConfig(file, { masterUrl: 'http://h:22222', token: 'tk' });
  let posted = 0;
  const refreshed = [];
  const r = createUsageReporter({
    file, identity: () => ({ machineId: 'm1' }),
    statsFile: '/data/stats.txt',
    readStats: () => ({ exists: false, raw: '', mtimeMs: null, parsed: {} }),
    refresh: (args) => { refreshed.push(args); },
    fetchFn: async () => { posted += 1; return { ok: true, json: async () => ({ ok: true }) }; },
  });
  const out = await r.reportNow();
  assert.equal(out.ok, false);
  assert.equal(out.error, 'no-data');
  assert.equal(posted, 0);
  assert.equal(refreshed.length, 1);
});
