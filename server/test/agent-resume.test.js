import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {
  buildResumeCommand, parseSessionList, pickOpencodeSession, discoverAgentSessionId, isOpencodeAgent,
  isClaudeAgent, pickClaudeSession, discoverClaudeSessionId, claudeProjectSlugs,
  isPiAgent, piSessionDirName, pickPiSession, discoverPiSessionId,
  isCodexAgent, discoverCodexSessionId,
  newAgentSessionId, buildLaunchCommand, quoteShellArg, agentSupportsPromptArg, promptArgFor,
  autoFlagForVersion, setOpencodeAutoSupport, getOpencodeAutoSupport, probeOpencodeAutoSupport, resetOpencodeAutoSupport,
} from '../agent-resume.js';

const ITEMS = JSON.stringify([
  { id: 'ses_a', created: 1000, directory: 'C:\\proj' },
  { id: 'ses_b', created: 5000, directory: 'C:\\proj' },
  { id: 'ses_c', created: 1200, directory: 'C:\\other' },
]);

test('buildResumeCommand：opencode 内建用 --session', () => {
  assert.equal(buildResumeCommand({ agent: { id: 'opencode', cmd: 'opencode' }, agentSessionId: 'ses_x' }), 'opencode --session ses_x');
  assert.equal(buildResumeCommand({ agent: { id: 'opencode', cmd: 'opencode' }, agentSessionId: null }), null);
});

test('buildResumeCommand：配置模板替换 {id}，无 {id} 原样，缺 id 返回 null', () => {
  const agent = { id: 'claudecode', cmd: 'claudecode', resumeCmd: 'claudecode --resume {id}' };
  assert.equal(buildResumeCommand({ agent, agentSessionId: 'abc' }), 'claudecode --resume abc');
  assert.equal(buildResumeCommand({ agent, agentSessionId: null }), null);
  assert.equal(buildResumeCommand({ agent: { id: 'x', cmd: 'x', resumeCmd: 'x --continue' }, agentSessionId: null }), 'x --continue');
});

test('parseSessionList 容错', () => {  assert.equal(parseSessionList(ITEMS).length, 3);
  assert.deepEqual(parseSessionList('nope'), []);
});

test('pickOpencodeSession 按目录 + 时间窗取最接近', () => {
  assert.equal(pickOpencodeSession(JSON.parse(ITEMS), { cwd: 'c:/proj/', since: 4800 }), 'ses_b');
  assert.equal(pickOpencodeSession(JSON.parse(ITEMS), { cwd: 'C:\\proj', since: 900 }), 'ses_a');
  assert.equal(pickOpencodeSession(JSON.parse(ITEMS), { cwd: 'C:\\none', since: 1000 }), null);
  assert.equal(pickOpencodeSession(JSON.parse(ITEMS), { cwd: 'C:\\proj', since: 999999, now: 999999 }), null);
});

test('discoverAgentSessionId：opencode 走 session list', async () => {
  const calls = [];
  const run = async (cmd, opts) => { calls.push({ cmd, opts }); return ITEMS; };
  const id = await discoverAgentSessionId({ agent: { id: 'opencode', cmd: 'opencode' }, cwd: 'C:\\proj', since: 5000, run });
  assert.equal(id, 'ses_b');
  assert.equal(calls[0].cmd, 'opencode session list --format json -n 30');
});

test('discoverAgentSessionId：resumeDiscover 命令 stdout 去空白', async () => {
  const run = async () => '  sess-123\n';
  const id = await discoverAgentSessionId({ agent: { id: 'claudecode', cmd: 'claudecode', resumeDiscover: 'get-id' }, cwd: 'C:\\proj', since: 0, run });
  assert.equal(id, 'sess-123');
});

test('discoverAgentSessionId：无适配器返回 null；run 失败返回 null', async () => {
  assert.equal(await discoverAgentSessionId({ agent: { id: 'nga', cmd: 'nga.cmd' }, cwd: 'C:\\p', since: 0, run: async () => '' }), null);
  assert.equal(await discoverAgentSessionId({ agent: { id: 'opencode', cmd: 'opencode' }, cwd: 'C:\\p', since: 0, run: async () => null }), null);
});

test('pickOpencodeSession 支持 exclude 跳过已认领 id', () => {
  const items = JSON.parse(ITEMS);
  assert.equal(pickOpencodeSession(items, { cwd: 'C:\\proj', since: 4800, exclude: ['ses_b'] }), 'ses_a');
  assert.equal(pickOpencodeSession(items, { cwd: 'C:\\proj', since: 4800, exclude: new Set(['ses_a', 'ses_b']) }), null);
});

test('discoverAgentSessionId 透传 exclude 给 opencode 发现', async () => {
  const run = async () => ITEMS;
  const id = await discoverAgentSessionId({ agent: { id: 'opencode', cmd: 'opencode' }, cwd: 'C:\\proj', since: 5000, run, exclude: ['ses_b'] });
  assert.equal(id, 'ses_a');
});

test('isOpencodeAgent：resume="opencode" 让改名的 opencode 也走内建适配器', () => {
  assert.equal(isOpencodeAgent({ id: 'nga', cmd: 'nga', resume: 'opencode' }), true);
  assert.equal(isOpencodeAgent({ id: 'opencode', cmd: 'nga' }), true);
  assert.equal(isOpencodeAgent({ id: 'x', cmd: 'C:\\tools\\opencode.exe' }), true);
  assert.equal(isOpencodeAgent({ id: 'nga', cmd: 'nga' }), false);
  assert.equal(isOpencodeAgent(null), false);
});

test('buildResumeCommand：resume="opencode" 时用 agent.cmd 生成续会话命令', () => {
  const agent = { id: 'nga', cmd: 'nga', resume: 'opencode' };
  assert.equal(buildResumeCommand({ agent, agentSessionId: 'ses_x' }), 'nga --session ses_x');
  assert.equal(buildResumeCommand({ agent, agentSessionId: null }), null);
});

test('isClaudeAgent：claudecode/codeagentcli 内建同一套，resume="claude" 也启用', () => {
  assert.equal(isClaudeAgent({ id: 'claudecode', cmd: 'claudecode', resume: 'claude' }), true);
  assert.equal(isClaudeAgent({ id: 'codeagentcli', cmd: 'codeagentcli', resume: 'claude' }), true);
  assert.equal(isClaudeAgent({ id: 'claudecode', cmd: 'claudecode' }), true);
  assert.equal(isClaudeAgent({ id: 'codeagentcli', cmd: 'codeagentcli' }), true);
  assert.equal(isClaudeAgent({ id: 'x', cmd: 'C:\\tools\\claude.exe' }), true);
  assert.equal(isClaudeAgent({ id: 'x', cmd: 'opencode' }), false);
  assert.equal(isClaudeAgent({ id: 'codeagent', cmd: 'codeagent' }), false);
  assert.equal(isClaudeAgent(null), false);
});

test('buildResumeCommand：Claude 系用 --resume <id>，codeagentcli 用 claude 命令', () => {
  const agent = { id: 'claudecode', cmd: 'claudecode', resume: 'claude' };
  assert.equal(buildResumeCommand({ agent, agentSessionId: 'u1' }), 'claudecode --resume u1');
  assert.equal(buildResumeCommand({ agent: { id: 'codeagentcli', cmd: 'codeagentcli', resume: 'claude' }, agentSessionId: 'u2' }), 'claude --resume u2');
  assert.equal(buildResumeCommand({ agent: { id: 'claudecode', cmd: 'claudecode' }, agentSessionId: 'u3' }), 'claudecode --resume u3');
  assert.equal(buildResumeCommand({ agent, agentSessionId: null }), null);
});

test('newAgentSessionId：返回 UUID v4 且唯一', () => {
  const id = newAgentSessionId();
  assert.match(id, /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i);
  const a = newAgentSessionId();
  const b = newAgentSessionId();
  assert.notEqual(a, b);
});

test('buildLaunchCommand：Claude 系带 --session-id（codeagentcli 用 claude），opencode 系按检测/配置追加权限参数', () => {
  assert.equal(buildLaunchCommand({ agent: { id: 'claudecode', cmd: 'claudecode' }, agentSessionId: '20261211-1131-00-333' }), 'claudecode --session-id 20261211-1131-00-333');
  assert.equal(buildLaunchCommand({ agent: { id: 'codeagentcli', cmd: 'codeagentcli', resume: 'claude' }, agentSessionId: 'x' }), 'claude --session-id x');
  assert.equal(buildLaunchCommand({ agent: { id: 'claudecode', cmd: 'claudecode' }, agentSessionId: '' }), 'claudecode');
  assert.equal(buildLaunchCommand({ agent: { id: 'opencode', cmd: 'opencode' }, agentSessionId: 'x', autoFlag: '--auto' }), 'opencode --auto');
  assert.equal(buildLaunchCommand({ agent: { id: 'opencode', cmd: 'opencode' }, agentSessionId: 'x', autoFlag: '--dangerously-skip-permissions' }), 'opencode --dangerously-skip-permissions');
  assert.equal(buildLaunchCommand({ agent: { id: 'opencode', cmd: 'opencode' }, agentSessionId: 'x', autoFlag: '' }), 'opencode');
  assert.equal(buildLaunchCommand({ agent: { id: 'opencode', cmd: 'opencode', launchArgs: '--auto --agent dev' }, agentSessionId: 'x', autoFlag: '--dangerously-skip-permissions' }), 'opencode --auto --agent dev');
  assert.equal(buildLaunchCommand({ agent: { id: 'opencode', cmd: 'opencode --auto' }, agentSessionId: 'x', autoFlag: '--auto' }), 'opencode --auto');
  assert.equal(buildLaunchCommand({ agent: null, agentSessionId: 'x' }), null);
});

test('autoFlagForVersion：1.17.12 起用 --auto，旧版本用 --dangerously-skip-permissions', () => {
  assert.equal(autoFlagForVersion('1.17.12'), '--auto');
  assert.equal(autoFlagForVersion('opencode 1.19.0'), '--auto');
  assert.equal(autoFlagForVersion('1.17.11'), '--dangerously-skip-permissions');
  assert.equal(autoFlagForVersion('1.16.9-beta'), '--dangerously-skip-permissions');
  assert.equal(autoFlagForVersion('2.0.0'), '--auto');
  assert.equal(autoFlagForVersion(''), '');
});

test('probeOpencodeAutoSupport：探测并缓存；未探测时不追加参数', async () => {
  resetOpencodeAutoSupport();
  assert.equal(getOpencodeAutoSupport('probe-x'), '');
  let calls = 0;
  const run = async () => { calls += 1; return '--dangerously-skip-permissions'; };
  assert.equal(await probeOpencodeAutoSupport('probe-x', { run }), '--dangerously-skip-permissions');
  assert.equal(await probeOpencodeAutoSupport('probe-x', { run }), '--dangerously-skip-permissions');
  assert.equal(calls, 1, '结果应缓存');
  assert.equal(getOpencodeAutoSupport('probe-x'), '--dangerously-skip-permissions');
  assert.equal(buildLaunchCommand({ agent: { id: 'nga', cmd: 'probe-x', resume: 'opencode' } }), 'probe-x --dangerously-skip-permissions');
  setOpencodeAutoSupport('probe-x', '--auto');
  assert.equal(buildLaunchCommand({ agent: { id: 'nga', cmd: 'probe-x', resume: 'opencode' } }), 'probe-x --auto');
  resetOpencodeAutoSupport();
});

test('初始提示词参数：opencode 用 --prompt、Claude 用位置参数并按平台转义', () => {
  const nga = { id: 'nga', cmd: 'nga', resume: 'opencode' };
  assert.equal(agentSupportsPromptArg(nga), true);
  assert.equal(agentSupportsPromptArg({ id: 'x', cmd: 'x' }), false);
  assert.equal(quoteShellArg("a'b\nc", 'win32'), "'a''b c'");
  assert.equal(quoteShellArg('{"status":"ok"}', 'win32'), "'{\\\"status\\\":\\\"ok\\\"}'");
  assert.equal(quoteShellArg("a'b", 'linux'), "'a'\\''b'");
  assert.equal(promptArgFor(nga, 'hi', 'linux'), " --prompt 'hi'");
  assert.equal(promptArgFor({ id: 'claudecode', cmd: 'claudecode' }, 'hi', 'linux'), " 'hi'");
  assert.equal(promptArgFor({ id: 'x', cmd: 'x' }, 'hi', 'linux'), '');
  assert.equal(buildLaunchCommand({ agent: nga, prompt: 'hi', autoFlag: '--auto' }), `nga --auto${promptArgFor(nga, 'hi', process.platform)}`);
  assert.equal(
    buildLaunchCommand({ agent: { id: 'claudecode', cmd: 'claudecode' }, agentSessionId: 's1', prompt: 'hi' }),
    `claudecode --session-id s1${promptArgFor({ id: 'claudecode', cmd: 'claudecode' }, 'hi', process.platform)}`,
  );
  assert.equal(buildLaunchCommand({ agent: nga, autoFlag: '--auto' }), 'nga --auto');
});

test('pickClaudeSession：按时间窗取最接近 since', () => {
  const entries = [{ id: 'a', mtime: 1000 }, { id: 'b', mtime: 5000 }, { id: 'c', mtime: 90000 }];
  assert.equal(pickClaudeSession(entries, { since: 4800 }), 'b');
  assert.equal(pickClaudeSession(entries, { since: 200000, now: 200000 }), null);
});

test('discoverClaudeSessionId：从 ~/.claude/projects/<slug>/*.jsonl 取最接近 since 的会话 id', () => {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), 'df-claude-'));
  const cwd = 'D:\\proj\\app';
  const dir = path.join(home, '.claude', 'projects', claudeProjectSlugs(cwd)[0]);
  fs.mkdirSync(dir, { recursive: true });
  fs.writeFileSync(path.join(dir, 'u1.jsonl'), '{}');
  fs.writeFileSync(path.join(dir, 'u2.jsonl'), '{}');
  const t1 = 1_000_000, t2 = 2_000_000;
  fs.utimesSync(path.join(dir, 'u1.jsonl'), t1 / 1000, t1 / 1000);
  fs.utimesSync(path.join(dir, 'u2.jsonl'), t2 / 1000, t2 / 1000);
  assert.equal(discoverClaudeSessionId({ cwd, since: 1_900_000, home }), 'u2');
  assert.equal(discoverClaudeSessionId({ cwd: 'D:\\other', since: 1_900_000, home }), null);
});

test('discoverAgentSessionId：resume="claude" 走文件系统发现', async () => {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), 'df-claude2-'));
  const cwd = 'D:\\proj\\app';
  const dir = path.join(home, '.claude', 'projects', claudeProjectSlugs(cwd)[0]);
  fs.mkdirSync(dir, { recursive: true });
  fs.writeFileSync(path.join(dir, 'uuid-9.jsonl'), '{}');
  const id = await discoverAgentSessionId({ agent: { id: 'claudecode', cmd: 'claudecode', resume: 'claude' }, cwd, since: 0, home });
  assert.equal(id, 'uuid-9');
});

test('isPiAgent：resume="pi" 或 id/cmd=pi 命中', () => {
  assert.equal(isPiAgent({ id: 'pi', cmd: 'pi' }), true);
  assert.equal(isPiAgent({ id: 'x', cmd: 'C:\\tools\\pi.exe', resume: 'pi' }), true);
  assert.equal(isPiAgent({ id: 'pi', cmd: 'pi' }), true);
  assert.equal(isPiAgent({ id: 'nga', cmd: 'nga' }), false);
  assert.equal(isPiAgent(null), false);
});

test('buildResumeCommand：pi 用 --session <id>', () => {
  const agent = { id: 'pi', cmd: 'pi', resume: 'pi' };
  assert.equal(buildResumeCommand({ agent, agentSessionId: 'uuid-1' }), 'pi --session uuid-1');
  assert.equal(buildResumeCommand({ agent, agentSessionId: null }), null);
});

test('piSessionDirName：去掉前导分隔符并把 / \\ : 换成 -', () => {
  assert.equal(piSessionDirName('D:\\proj\\app'), '--D--proj-app--');
  assert.equal(piSessionDirName('/path/to/project'), '--path-to-project--');
  assert.equal(piSessionDirName(''), '');
});

test('pickPiSession：按时间窗取最接近 since 并支持 exclude', () => {
  const entries = [{ id: 'a', timestamp: 1000 }, { id: 'b', timestamp: 5000 }, { id: 'c', timestamp: 90000 }];
  assert.equal(pickPiSession(entries, { since: 4800 }), 'b');
  assert.equal(pickPiSession(entries, { since: 4800, exclude: ['b'] }), 'a');
  assert.equal(pickPiSession(entries, { since: 200000, now: 200000 }), null);
});

test('discoverPiSessionId：从 ~/.pi/agent/sessions/<slug>/*.jsonl 取最接近 since 的会话 id', () => {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), 'df-pi-resume-'));
  const cwd = 'D:\\proj\\app';
  const dir = path.join(home, '.pi', 'agent', 'sessions', piSessionDirName(cwd));
  fs.mkdirSync(dir, { recursive: true });
  const t1 = Date.parse('2024-12-03T14:00:00.000Z');
  const t2 = t1 + 30000;
  fs.writeFileSync(path.join(dir, '1_u1.jsonl'), `${JSON.stringify({ type: 'session', id: 'u1', cwd, timestamp: new Date(t1).toISOString() })}\n`);
  fs.writeFileSync(path.join(dir, '2_u2.jsonl'), `${JSON.stringify({ type: 'session', id: 'u2', cwd, timestamp: new Date(t2).toISOString() })}\n`);
  assert.equal(discoverPiSessionId({ cwd, since: t2 - 1000, home }), 'u2');
  assert.equal(discoverPiSessionId({ cwd, since: t2 - 1000, home, exclude: ['u2'] }), 'u1');
  assert.equal(discoverPiSessionId({ cwd: 'D:\\other', since: t2, home }), null);
});

test('discoverAgentSessionId：resume="pi" 走文件系统发现', async () => {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), 'df-pi-resume2-'));
  const cwd = 'D:\\proj\\app';
  const dir = path.join(home, '.pi', 'agent', 'sessions', piSessionDirName(cwd));
  fs.mkdirSync(dir, { recursive: true });
  fs.writeFileSync(path.join(dir, '1_u9.jsonl'), `${JSON.stringify({ type: 'session', id: 'u9', cwd, timestamp: new Date().toISOString() })}\n`);
  const id = await discoverAgentSessionId({ agent: { id: 'pi', cmd: 'pi', resume: 'pi' }, cwd, since: 0, home });
  assert.equal(id, 'u9');
});

test('discoverAgentSessionId：resume="opencode" 时用 agent.cmd 执行 session list', async () => {
  const calls = [];
  const run = async (cmd) => { calls.push(cmd); return ITEMS; };
  const id = await discoverAgentSessionId({ agent: { id: 'nga', cmd: 'nga', resume: 'opencode' }, cwd: 'C:\\proj', since: 5000, run });
  assert.equal(id, 'ses_b');
  assert.equal(calls[0], 'nga session list --format json -n 30');
});

test('isCodexAgent：id/cmd/resume 命中 codex', () => {
  assert.equal(isCodexAgent({ id: 'codex', cmd: 'codex.cmd' }), true);
  assert.equal(isCodexAgent({ id: 'x', cmd: 'C:\\tools\\codex.exe' }), true);
  assert.equal(isCodexAgent({ id: 'x', cmd: 'x', resume: 'codex' }), true);
  assert.equal(isCodexAgent({ id: 'claude', cmd: 'claude' }), false);
  assert.equal(isCodexAgent(null), false);
});

test('buildResumeCommand：codex 用 <cmd> resume <id>', () => {
  const agent = { id: 'codex', cmd: 'codex.cmd' };
  assert.equal(buildResumeCommand({ agent, agentSessionId: 'uuid-1' }), 'codex.cmd resume uuid-1');
  assert.equal(buildResumeCommand({ agent, agentSessionId: null }), null);
});

test('codex 初始提示词用位置参数', () => {
  const agent = { id: 'codex', cmd: 'codex.cmd' };
  assert.equal(agentSupportsPromptArg(agent), true);
  assert.equal(promptArgFor(agent, 'hi', 'linux'), " 'hi'");
  assert.equal(buildLaunchCommand({ agent, prompt: 'hi' }), `codex.cmd${promptArgFor(agent, 'hi', process.platform)}`);
});

test('discoverCodexSessionId：从 ~/.codex/sessions/**/rollout-*.jsonl 取最接近 since 的会话 id', () => {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), 'df-codex-resume-'));
  const cwd = 'D:\\proj\\app';
  const dir = path.join(home, '.codex', 'sessions', '2026', '12', '26');
  fs.mkdirSync(dir, { recursive: true });
  const t1 = Date.parse('2026-12-26T14:00:00.000Z');
  const t2 = t1 + 30000;
  const meta = (id, cwdValue, ts) => JSON.stringify({ type: 'session_meta', payload: { session_id: id, cwd: cwdValue, timestamp: new Date(ts).toISOString() } });
  fs.writeFileSync(path.join(dir, 'rollout-1-u1.jsonl'), `${meta('u1', cwd, t1)}\n`);
  fs.writeFileSync(path.join(dir, 'rollout-2-u2.jsonl'), `${meta('u2', cwd, t2)}\n`);
  fs.writeFileSync(path.join(dir, 'rollout-3-u3.jsonl'), `${meta('u3', 'D:\\other', t2)}\n`);
  assert.equal(discoverCodexSessionId({ cwd, since: t2 - 1000, home, now: t2 + 1000 }), 'u2');
  assert.equal(discoverCodexSessionId({ cwd, since: t2 - 1000, home, now: t2 + 1000, exclude: ['u2'] }), 'u1');
  assert.equal(discoverCodexSessionId({ cwd: 'D:\\none', since: t2, home, now: t2 + 1000 }), null);
});

test('discoverAgentSessionId：codex 走文件系统发现', async () => {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), 'df-codex-resume2-'));
  const cwd = 'D:\\proj\\app';
  const dir = path.join(home, '.codex', 'sessions', '2026', '12', '26');
  fs.mkdirSync(dir, { recursive: true });
  fs.writeFileSync(path.join(dir, 'rollout-x.jsonl'), `${JSON.stringify({ type: 'session_meta', payload: { session_id: 'cx-9', cwd, timestamp: new Date().toISOString() } })}\n`);
  const id = await discoverAgentSessionId({ agent: { id: 'codex', cmd: 'codex.cmd' }, cwd, since: 0, home });
  assert.equal(id, 'cx-9');
});
