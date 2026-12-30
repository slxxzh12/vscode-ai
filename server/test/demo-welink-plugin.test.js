import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);
const plugin = require('../../demo_plugins/msg/welink.js');
const { MessageChannel } = require('../../demo_plugins/msg/interface.js');

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
async function waitFor(fn, timeoutMs = 1500) {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    if (fn()) return true;
    await sleep(10);
  }
  return false;
}

function withRunCli(fn) {
  const orig = plugin.runCli;
  const origLaunch = plugin.launchLogin;
  return {
    set: (impl) => { plugin.runCli = impl; },
    setLaunch: (impl) => { plugin.launchLogin = impl; },
    restore: () => { plugin.runCli = orig; plugin.launchLogin = origLaunch; },
  };
}

test('demo_plugins/msg：welink 实现 MessageChannel 接口与群配置字段', () => {
  assert.ok(plugin instanceof MessageChannel);
  assert.equal(plugin.name, 'welink');
  assert.equal(plugin.implemented, true);
  assert.equal(plugin.id, 'welink');
  assert.equal(typeof plugin.start, 'function');
  assert.equal(typeof plugin.stop, 'function');
  assert.equal(typeof plugin.send, 'function');
  const keys = (plugin.meta.fields || []).map((f) => f.key);
  assert.deepEqual(keys, ['groupId', 'cliPath', 'pollIntervalMs']);
  assert.equal(plugin.meta.fields.find((f) => f.key === 'groupId').placeholder['zh-CN'], '例如 11111111');
});

test('demo_plugins/msg/welink：环境变量 > 界面配置 > ini，默认 CLI 路径与扫描频率', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'welink-cfg-'));
  const ini = path.join(dir, 'gitee-release.ini');
  fs.writeFileSync(ini, '[welink]\ngroup_id=11111111\ncli_path=welink-cli\npoll_interval_ms=10000\nenabled=true\n', 'utf8');
  const saved = {
    group: process.env.DEVFLOW_WELINK_GROUP_ID,
    cli: process.env.DEVFLOW_WELINK_CLI_PATH,
    poll: process.env.DEVFLOW_WELINK_POLL_MS,
    file: process.env.DEVFLOW_WELINK_CONFIG_FILE,
  };
  const restore = (name, value) => {
    if (value === undefined) delete process.env[name];
    else process.env[name] = value;
  };
  try {
    delete process.env.DEVFLOW_WELINK_GROUP_ID;
    delete process.env.DEVFLOW_WELINK_CLI_PATH;
    delete process.env.DEVFLOW_WELINK_POLL_MS;
    delete process.env.DEVFLOW_WELINK_CONFIG_FILE;

    const fromFile = plugin.resolveConfig({ envFile: ini });
    assert.equal(fromFile.config.groupId, '11111111');
    assert.equal(fromFile.config.cliPath, 'welink-cli');
    assert.equal(fromFile.config.pollIntervalMs, 10000);
    assert.equal(fromFile.meta.source, 'file');
    assert.equal(fromFile.enabled, true);

    const defaults = plugin.resolveConfig({ storedConfig: {}, envFile: path.join(dir, 'missing.ini') });
    assert.equal(defaults.config.cliPath, 'welink-cli');
    assert.equal(defaults.config.pollIntervalMs, 10000);
    assert.equal(defaults.enabled, false);

    const fromStored = plugin.resolveConfig({
      storedConfig: { groupId: '22222222', cliPath: 'custom-cli', pollIntervalMs: '50' },
      envFile: ini,
    });
    assert.equal(fromStored.config.groupId, '22222222');
    assert.equal(fromStored.config.cliPath, 'custom-cli');
    assert.equal(fromStored.config.pollIntervalMs, 100, '过小扫描频率应钳制到下限');
    assert.equal(fromStored.meta.source, 'config');
    assert.equal(fromStored.enabled, true);

    const badPoll = plugin.resolveConfig({ storedConfig: { groupId: 'g', pollIntervalMs: 'abc' }, envFile: path.join(dir, 'missing.ini') });
    assert.equal(badPoll.config.pollIntervalMs, 10000, '非法扫描频率回落到默认值');

    const disabledByUser = plugin.resolveConfig({
      storedConfig: { groupId: 'g' },
      storedEnabled: false,
      enabledByUser: true,
      envFile: ini,
    });
    assert.equal(disabledByUser.enabled, false);

    process.env.DEVFLOW_WELINK_GROUP_ID = '33333333';
    process.env.DEVFLOW_WELINK_CLI_PATH = 'env-cli';
    process.env.DEVFLOW_WELINK_POLL_MS = '1500';
    const fromEnv = plugin.resolveConfig({ storedConfig: { groupId: '22222222' }, envFile: ini });
    assert.equal(fromEnv.config.groupId, '33333333');
    assert.equal(fromEnv.config.cliPath, 'env-cli');
    assert.equal(fromEnv.config.pollIntervalMs, 1500);
    assert.equal(fromEnv.meta.source, 'env');
    assert.equal(fromEnv.meta.envOverride, true);
  } finally {
    restore('DEVFLOW_WELINK_GROUP_ID', saved.group);
    restore('DEVFLOW_WELINK_CLI_PATH', saved.cli);
    restore('DEVFLOW_WELINK_POLL_MS', saved.poll);
    restore('DEVFLOW_WELINK_CONFIG_FILE', saved.file);
  }
});

test('demo_plugins/msg/welink：按扫描频率用 CLI 拉群消息、去重并用 send-to-group 发送', async () => {
  const h = withRunCli();
  const calls = [];
  let round = 0;
  h.set(async (args, opts = {}) => {
    calls.push({ args: [...args], opts });
    if (args[0] === 'auth' && args[1] === 'status') return { stdout: JSON.stringify({ loggedIn: true }), stderr: '' };
    if (args[0] === 'im' && args[1] === 'send-to-group') return { stdout: 'ok', stderr: '' };
    round++;
    if (round === 1) {
      return {
        stdout: JSON.stringify({
          respData: {
            chatInfo: [
              { msgId: 'm1', sender: 'u1', content: '@小微助手:你好', serverSendTime: 1000, contentType: 'TEXT_MSG', groupId: '11111111', at: true, atAccountList: ['p_welinkathena'] },
              { msgId: 'm2', sender: 'u2', content: '@小微助手：群里好', serverSendTime: 2000, groupName: '研发群' },
              { msgId: 'm3', sender: 'u3', content: '   ', serverSendTime: 3000 },
              { msgId: 'm0', sender: 'u0', content: '没有 @ 的普通消息', serverSendTime: 1500 },
            ],
          },
        }),
        stderr: '',
      };
    }
    if (round === 2) {
      return {
        stdout: JSON.stringify({
          messages: [
            { msgId: 'm1', senderId: 'u1', content: '@小微助手:你好', sendTime: 1000 },
            { msgId: 'm2', sender: { id: 'u2' }, content: { text: '@小微助手：群里好' }, sendTime: 2000 },
            { msgId: 'm5', senderId: 'u5', content: '普通消息不回复', sendTime: 3000 },
            { msgId: 'm4', senderId: 'u4', content: '@小微助手: 新消息', sendTime: 4000 },
          ],
        }),
        stderr: '',
      };
    }
    return { stdout: JSON.stringify({ messages: [] }), stderr: '' };
  });
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'welink-poll-'));
  fs.writeFileSync(path.join(dir, 'welink-cursor-11111111.json'), JSON.stringify({ groupId: '11111111', since: 0, seenIds: [] }), 'utf8');
  const got = [];
  const logs = [];
  try {
    await plugin.start({
      dir,
      config: { groupId: '11111111', cliPath: 'welink-cli', pollIntervalMs: 50 },
      onMessage: (m) => got.push(m),
      logger: { info: (m) => logs.push(['info', m]), warn: (m) => logs.push(['warn', m]) },
    });
    assert.ok(await waitFor(() => got.length === 2), '应轮询到两条 @小微助手 的有效消息');
    assert.ok(await waitFor(() => got.length === 3), '应去重并继续收到新消息');
    assert.equal(got[0].userId, 'u1');
    assert.equal(got[0].conversationId, '11111111');
    assert.equal(got[0].text, '你好');
    assert.equal(got[0].extra.requestId, 'm1');
    assert.equal(got[0].extra.timestamp, 1000);
    assert.equal(got[1].userId, 'u2');
    assert.equal(got[1].conversationId, '11111111');
    assert.equal(got[1].text, '群里好');
    assert.equal(got[1].extra.chatName, '研发群');
    assert.equal(got[2].extra.requestId, 'm4');
    assert.equal(got[2].text, '新消息');
    await sleep(120);
    assert.equal(got.length, 3, '未 @小微助手 的消息不应处理');
    const queryCall = calls.find((c) => c.args[0] === 'im' && c.args[1] === 'query-history-message');
    assert.deepEqual(queryCall.args, ['im', 'query-history-message', '--group-id', '11111111', '--query-count', '5', '--query-direction', '0']);
    assert.equal(queryCall.opts.cliPath, undefined);

    await plugin.send({ conversationId: '11111111', userId: 'u1', text: '回复', extra: { requestId: 'm1' } });
    const sendCall = calls.find((c) => c.args[0] === 'im' && c.args[1] === 'send-to-group');
    assert.deepEqual(sendCall.args, ['im', 'send-to-group', '--group-id', '11111111', '--text', '回复']);

    const beforeBlank = calls.length;
    await plugin.send({ conversationId: '11111111', userId: 'u1', text: '   ' });
    assert.equal(calls.length, beforeBlank, '空白文本不发送');
    await plugin.stop();
    assert.equal(plugin.running, false);
    const countAfterStop = calls.length;
    await sleep(160);
    assert.equal(calls.length, countAfterStop, 'stop 后不应继续轮询');
  } finally {
    await plugin.stop();
    h.restore();
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('demo_plugins/msg/welink：启用并配置群 ID 后默认立即处理查到的消息，跳过自身/自回显，重启靠游标去重', async () => {
  const h = withRunCli();
  let round = 0;
  h.set(async (args) => {
    if (args[0] === 'auth' && args[1] === 'status') return { stdout: JSON.stringify({ loggedIn: true }), stderr: '' };
    if (args[0] === 'im' && args[1] === 'send-to-group') return { stdout: 'ok', stderr: '' };
    round++;
    if (round === 1) {
      return {
        stdout: JSON.stringify({
          messages: [
            { msgId: 'm1', senderId: 'u1', content: '@小微助手:已有消息', sendTime: 1000 },
            { msgId: 'm0', senderId: 'u0', content: '普通群消息', sendTime: 2000 },
            { msgId: 'self1', senderId: 'bot', content: '机器人回复', sendTime: 3000, isSelf: true },
          ],
        }),
        stderr: '',
      };
    }
    return { stdout: JSON.stringify({ messages: [{ msgId: 'm1', senderId: 'u1', content: '@小微助手:已有消息', sendTime: 1000 }] }), stderr: '' };
  });
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'welink-baseline-'));
  const got = [];
  const logs = [];
  try {
    await plugin.start({
      dir,
      config: { groupId: '11111111', cliPath: 'welink-cli', pollIntervalMs: 50 },
      onMessage: (m) => got.push(m),
      logger: { info: (m) => logs.push(m), warn: (m) => logs.push(m) },
    });
    assert.ok(await waitFor(() => got.length >= 1));
    assert.equal(got[0].extra.requestId, 'm1', '启用后默认处理查到的消息');
    assert.equal(got.some((m) => m.extra.requestId === 'self1'), false, '自身消息应跳过');
    await sleep(120);
    assert.equal(got.length, 1, '同一 msgId 不重复处理');
    await plugin.send({ conversationId: '11111111', userId: 'u1', text: '回复内容' });
    // 模拟重启：游标已落盘，重复查询不再处理已经处理过的消息
    await plugin.stop();
    const got2 = [];
    await plugin.start({
      dir,
      config: { groupId: '11111111', cliPath: 'welink-cli', pollIntervalMs: 50 },
      onMessage: (m) => got2.push(m),
      logger: { info: () => {}, warn: () => {} },
    });
    await sleep(160);
    assert.equal(got2.length, 0, '重启后靠游标去重，不重复处理旧消息');
  } finally {
    await plugin.stop();
    h.restore();
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('demo_plugins/msg/welink：启用后先 auth status；未登录拉起 auth login 等扫码/手动登录后再轮询', async () => {
  const h = withRunCli();
  const loginCalls = [];
  const events = [];
  let loggedIn = false;
  let queries = 0;
  const logs = [];
  h.setLaunch((cliPath) => { loginCalls.push(cliPath); events.push('launch-login'); return true; });
  h.set(async (args) => {
    if (args[0] === 'auth' && args[1] === 'status') {
      events.push(`auth-status:${loggedIn}`);
      return { stdout: loggedIn ? JSON.stringify({ status: 'logged_in' }) : '未登录，请先登录', stderr: '' };
    }
    if (args[0] === 'im' && args[1] === 'query-history-message') {
      queries++;
      events.push('query');
      return { stdout: JSON.stringify({ messages: [] }), stderr: '' };
    }
    return { stdout: '', stderr: '' };
  });
  try {
    await plugin.start({
      config: { groupId: '11111111', cliPath: 'my-welink-cli', pollIntervalMs: 50 },
      onMessage: () => {},
      logger: { info: (m) => logs.push(m), warn: (m) => logs.push(m) },
    });
    assert.ok(await waitFor(() => loginCalls.length === 1), '未登录应拉起一次 auth login');
    assert.equal(loginCalls[0], 'my-welink-cli');
    assert.ok(logs.some((m) => String(m).includes('auth login') && String(m).includes('扫码登录')));
    assert.equal(queries, 0, '登录完成前不应拉消息');
    loggedIn = true;
    assert.ok(await waitFor(() => queries >= 1 && logs.some((m) => String(m).includes('login completed'))));
    assert.ok(events.indexOf('launch-login') < events.indexOf('query'), '登录命令应在首次查询之前拉起');
    await plugin.stop();
  } finally {
    await plugin.stop();
    h.restore();
  }
});

test('demo_plugins/msg/welink：登录后按 20 分钟周期静默执行 auth login 保持活跃（不弹窗）', async () => {
  const h = withRunCli();
  const calls = [];
  let launches = 0;
  h.set(async (args) => {
    calls.push([...args]);
    if (args[0] === 'auth' && args[1] === 'status') return { stdout: JSON.stringify({ loggedIn: true }), stderr: '' };
    if (args[0] === 'auth' && args[1] === 'login') return { stdout: 'ok', stderr: '' };
    if (args[0] === 'im' && args[1] === 'query-history-message') return { stdout: JSON.stringify({ messages: [] }), stderr: '' };
    return { stdout: '', stderr: '' };
  });
  h.setLaunch(() => { launches++; return true; });
  const old = process.env.DEVFLOW_WELINK_AUTH_KEEPALIVE_MS;
  process.env.DEVFLOW_WELINK_AUTH_KEEPALIVE_MS = '40';
  try {
    await plugin.start({
      config: { groupId: '11111111', cliPath: 'welink-cli', pollIntervalMs: 50 },
      onMessage: () => {},
      logger: { info: () => {}, warn: () => {} },
    });
    assert.ok(await waitFor(() => calls.filter((a) => a[0] === 'auth' && a[1] === 'login').length >= 2), '应定期调用 auth login');
    assert.equal(launches, 0, '已登录时不应拉起登录窗口');
    await plugin.stop();
    const countAfterStop = calls.filter((a) => a[0] === 'auth' && a[1] === 'login').length;
    await sleep(120);
    assert.equal(calls.filter((a) => a[0] === 'auth' && a[1] === 'login').length, countAfterStop, 'stop 后不再保活');
  } finally {
    if (old === undefined) delete process.env.DEVFLOW_WELINK_AUTH_KEEPALIVE_MS;
    else process.env.DEVFLOW_WELINK_AUTH_KEEPALIVE_MS = old;
    await plugin.stop();
    h.restore();
  }
});

test('demo_plugins/msg/welink：解析登录输出里的二维码并暴露给页面状态，登录后清空', async () => {
  const h = withRunCli();
  let loggedIn = false;
  h.set(async (args) => {
    if (args[0] === 'auth' && args[1] === 'status') return { stdout: JSON.stringify({ loggedIn }), stderr: '' };
    if (args[0] === 'im' && args[1] === 'query-history-message') return { stdout: JSON.stringify({ messages: [] }), stderr: '' };
    return { stdout: '', stderr: '' };
  });
  h.setLaunch(() => { plugin.state = { ...plugin.state, auth: 'need_login', loginPending: true }; return true; });
  try {
    await plugin.start({
      config: { groupId: '11111111', cliPath: 'welink-cli', pollIntervalMs: 50 },
      onMessage: () => {},
      logger: { info: () => {}, warn: () => {} },
    });
    assert.ok(await waitFor(() => plugin.getState().loginPending === true));
    // 终端 ANSI 背景块输出（深色/浅色块）→ 文本二维码
    plugin.ingestLoginOutput('\x1b[40m  \x1b[47m  \x1b[40m  \x1b[0m\n');
    plugin.ingestLoginOutput('\x1b[47m  \x1b[40m  \x1b[47m  \x1b[0m\n');
    plugin.ingestLoginOutput('\x1b[40m  \x1b[47m  \x1b[40m  \x1b[0m\n');
    let st = plugin.getState();
    assert.ok(st.loginQr.includes('█'), '应解析出二维码文本');
    assert.equal(st.loginPending, true);
    // Unicode 块字符二维码
    plugin.ingestLoginOutput('\n██  ██\n  ████\n██  ██\n');
    st = plugin.getState();
    assert.ok(st.loginQr.includes('██  ██'), '应保留块字符二维码');
    loggedIn = true;
    assert.ok(await waitFor(() => plugin.getState().loginQr === '' && plugin.getState().loginPending === false, 1000));
    await plugin.stop();
  } finally {
    await plugin.stop();
    h.restore();
  }
});

test('demo_plugins/msg/welink：接口测试检查群配置、CLI 查询与发送命令', async () => {
  const h = withRunCli();
  const calls = [];
  let queryOut = JSON.stringify({
    messages: [
      { msgId: 'm1', senderId: 'u1', content: 'hi' },
      { msgId: 'm2', senderId: 'u2', content: 'ok' },
    ],
  });
  let sendFail = false;
  let authStatus = JSON.stringify({ loggedIn: true });
  const launches = [];
  h.set(async (args, opts = {}) => {
    calls.push({ args: [...args], opts });
    if (args[0] === 'auth' && args[1] === 'status') return { stdout: authStatus, stderr: '' };
    if (args[0] === 'im' && args[1] === 'send-to-group') {
      if (sendFail) throw new Error('cli boom');
      return { stdout: 'ok', stderr: '' };
    }
    return { stdout: queryOut, stderr: '' };
  });
  h.setLaunch((cliPath) => { launches.push(cliPath); return true; });
  try {
    const missing = await plugin.testInterface({});
    assert.equal(missing.ok, false);
    assert.equal(missing.code, 'missing_config');
    assert.ok(missing.checks.every((c) => c.error === 'missing_url'));

    const ok = await plugin.testInterface({ groupId: '11111111', cliPath: 'welink-cli' });
    assert.equal(ok.ok, true);
    assert.equal(ok.code, '');
    const getCheck = ok.checks.find((c) => c.name === 'get');
    const sendCheck = ok.checks.find((c) => c.name === 'send');
    assert.equal(getCheck.ok, true);
    assert.equal(getCheck.count, 2);
    assert.equal(getCheck.invalid, 0);
    assert.equal(sendCheck.ok, true);
    assert.deepEqual(calls[0].args, ['auth', 'status']);
    const queryCall = calls.find((c) => c.args[0] === 'im' && c.args[1] === 'query-history-message');
    const sendCall = calls.find((c) => c.args[0] === 'im' && c.args[1] === 'send-to-group');
    assert.deepEqual(queryCall.args, ['im', 'query-history-message', '--group-id', '11111111', '--query-count', '5', '--query-direction', '0']);
    assert.deepEqual(sendCall.args, ['im', 'send-to-group', '--group-id', '11111111', '--text', 'DevFlow interface test']);

    queryOut = 'not json';
    sendFail = true;
    const bad = await plugin.testInterface({ groupId: '11111111' });
    assert.equal(bad.ok, false);
    assert.equal(bad.checks.find((c) => c.name === 'get').error, 'invalid_json');
    assert.equal(bad.checks.find((c) => c.name === 'send').error, 'cli boom');

    queryOut = JSON.stringify({ foo: 1 });
    const badShape = await plugin.testInterface({ groupId: '11111111' });
    assert.equal(badShape.checks.find((c) => c.name === 'get').error, 'invalid_shape');

    queryOut = JSON.stringify([{ msgId: 'm1', senderId: 'u1', content: 'hi' }, { foo: 1 }]);
    const badMsgs = await plugin.testInterface({ groupId: '11111111' });
    assert.equal(badMsgs.checks.find((c) => c.name === 'get').error, 'invalid_messages');
    assert.equal(badMsgs.checks.find((c) => c.name === 'get').invalid, 1);

    authStatus = 'not logged in';
    const needLogin = await plugin.testInterface({ groupId: '11111111' });
    assert.equal(needLogin.ok, false);
    assert.equal(needLogin.checks.find((c) => c.name === 'get').error, 'need_login');
    assert.equal(needLogin.checks.find((c) => c.name === 'send').error, 'need_login');
    assert.deepEqual(launches, ['welink-cli'], '未登录时应拉起 auth login');
  } finally {
    h.restore();
  }
});

test('demo_plugins/msg/welink：发送失败抛出错误，轮询失败记录告警后重试', async () => {
  const h = withRunCli();
  let queries = 0;
  let shouldFail = true;
  h.set(async (args) => {
    if (args[0] === 'auth' && args[1] === 'status') return { stdout: JSON.stringify({ loggedIn: true }), stderr: '' };
    if (args[0] === 'im' && args[1] === 'send-to-group') throw new Error('send cli error');
    queries++;
    if (shouldFail) throw new Error('connect refused');
    return { stdout: JSON.stringify({ messages: [] }), stderr: '' };
  });
  const logs = [];
  try {
    await plugin.start({
      config: { groupId: '11111111', cliPath: 'welink-cli', pollIntervalMs: 50 },
      onMessage: () => {},
      logger: { info: (m) => logs.push(m), warn: (m) => logs.push(m) },
    });
    assert.ok(await waitFor(() => logs.some((m) => String(m).includes('welink poll failed'))));
    shouldFail = false;
    assert.ok(await waitFor(() => queries >= 2 && logs.some((m) => String(m).includes('welink poll recovered'))));
    await assert.rejects(() => plugin.send({ conversationId: '11111111', userId: 'u1', text: 'x' }), /welink send failed/);
  } finally {
    await plugin.stop();
    h.restore();
  }
});

test('demo_plugins/msg/welink：probeLogin 查询登录状态、拉起登录并暴露二维码，登录后清空', async () => {
  const h = withRunCli();
  let loggedIn = false;
  h.set(async (args) => {
    if (args[0] === 'auth' && args[1] === 'status') return { stdout: JSON.stringify({ loggedIn }), stderr: '' };
    return { stdout: '', stderr: '' };
  });
  h.setLaunch(() => {
    plugin.state = { ...plugin.state, auth: 'need_login', loginPending: true };
    plugin.ingestLoginOutput('██  ██\n  ████\n██  ██\n');
    return true;
  });
  try {
    const r1 = await plugin.probeLogin({ cliPath: 'welink-cli', launch: true });
    assert.equal(r1.ok, false);
    assert.equal(r1.status, 'need_login');
    assert.ok(String(r1.state.loginQr).includes('█'), '应暴露终端二维码文本');
    assert.equal(r1.state.loginPending, true);
    assert.equal(r1.state.loginCli, 'welink-cli');

    loggedIn = true;
    const r2 = await plugin.probeLogin({ cliPath: 'welink-cli', launch: false });
    assert.equal(r2.ok, true);
    assert.equal(r2.status, 'logged_in');
    assert.equal(r2.state.loginQr, '');
    assert.equal(r2.state.loginPending, false);
  } finally {
    await plugin.stop();
    h.restore();
  }
});

test('demo_plugins/msg/welink：auth status 文本输出（带冒号）能识别已登录与失效', async () => {
  const h = withRunCli();
  let statusOut = 'User Token: valid(expires in 9m44s)';
  h.set(async (args) => {
    if (args[0] === 'auth' && args[1] === 'status') return { stdout: statusOut, stderr: '' };
    return { stdout: '', stderr: '' };
  });
  try {
    const ok = await plugin.checkAuth('welink-cli');
    assert.equal(ok.status, 'logged_in');
    statusOut = 'User Token：valid(expires in 9m44s)';
    const full = await plugin.checkAuth('welink-cli');
    assert.equal(full.status, 'logged_in');
    statusOut = 'User Token: expired';
    const expired = await plugin.checkAuth('welink-cli');
    assert.equal(expired.status, 'need_login');
    statusOut = 'User Token: invalid';
    const invalid = await plugin.checkAuth('welink-cli');
    assert.equal(invalid.status, 'need_login');
  } finally {
    await plugin.stop();
    h.restore();
  }
});

test('demo_plugins/msg/welink：probeLogin 在 CLI 不可用时返回 error 状态', async () => {
  const h = withRunCli();
  h.set(async () => {
    const err = new Error('spawn welink-cli ENOENT');
    err.code = 'ENOENT';
    throw err;
  });
  try {
    const r = await plugin.probeLogin({ cliPath: 'no-such-cli', launch: false });
    assert.equal(r.ok, false);
    assert.equal(r.status, 'error');
    assert.equal(r.state.auth, 'error');
    assert.ok(String(r.state.loginError).length > 0);
  } finally {
    await plugin.stop();
    h.restore();
  }
});
