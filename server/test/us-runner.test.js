import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { runOneUs } from '../pipeline/us-runner.js';

function fixtures() {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'df-us-runner-'));
  const solutionDir = path.join(root, 'solution');
  const codeDir = path.join(root, 'code');
  const us = 'US000001-2021-增加一个用户管理系统';
  const usDir = path.join(solutionDir, us);
  fs.mkdirSync(usDir, { recursive: true });
  fs.mkdirSync(codeDir, { recursive: true });
  fs.writeFileSync(path.join(usDir, '01-需求分析.md'), '# 需求');
  fs.writeFileSync(path.join(usDir, 'pipeline.json'), JSON.stringify({ build: 'npm run build', test: 'npm test' }));
  const logDir = path.join(root, 'logs', 'us', us);
  return { root, solutionDir, codeDir, us, logDir };
}

const template = 'US={{us}} B={{branch}} C={{cwd}}\n{{docs}}';

test('us-runner：特性文件夹下的 US 提交正确编号', async () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'df-us-runner-'));
  const solutionDir = path.join(root, 'solution');
  const codeDir = path.join(root, 'code');
  const us = 'F0001-用户管理/US000009-2022-Z';
  const usDir = path.join(solutionDir, 'F0001-用户管理', 'US000009-2022-Z');
  fs.mkdirSync(usDir, { recursive: true });
  fs.mkdirSync(codeDir, { recursive: true });
  fs.writeFileSync(path.join(usDir, 'pipeline.json'), JSON.stringify({ build: 'b', test: 't' }));
  let message = '';
  const git = {
    prepareUserBranch: async () => ({ branch: 'feature/z' }),
    commitAll: async (_cwd, msg) => { message = msg; return { commit: 'c' }; },
    pushBranch: async () => ({ ok: true }),
  };
  const item = await runOneUs({
    us, solutionDir, codeDir, user: 'z',
    logDir: path.join(root, 'logs', 'us', us), runId: 'j_test', template, git,
    exec: async () => ({ ok: true, exitCode: 0 }),
    runAi: async () => ({ ok: true, exitCode: 0 }),
  });
  assert.equal(item.status, 'success');
  assert.equal(message, 'feat(US000009): Z');
});

test('us-runner：成功时提交 feat 并推送', async () => {
  const f = fixtures();
  const calls = [];
  const git = {
    prepareUserBranch: async () => ({ branch: 'feature/zhangsan' }),
    commitAll: async (_cwd, msg) => { calls.push(msg); return { commit: 'a'.repeat(40) }; },
    pushBranch: async () => ({ ok: true }),
  };
  const exec = async ({ command }) => ({ ok: true, exitCode: 0, command });
  const runAi = async ({ logPath }) => { fs.writeFileSync(logPath, 'ai ok'); return { ok: true, exitCode: 0 }; };
  const item = await runOneUs({
    us: f.us, solutionDir: f.solutionDir, codeDir: f.codeDir, user: 'zhangsan',
    logDir: f.logDir, runId: 'j_test', template, git, exec, runAi,
  });
  assert.equal(item.status, 'success');
  assert.equal(item.branch, 'feature/zhangsan');
  assert.equal(item.commit, 'a'.repeat(40));
  assert.deepEqual(item.commands.test.exitCode, 0);
  assert.deepEqual(item.commands.build.exitCode, 0);
  assert.match(calls[0], /^feat\(US000001\):/);
  assert.ok(fs.existsSync(path.join(f.logDir, 'ai.log')));
  assert.equal(item.verify?.result, 'pass');
  const report = JSON.parse(fs.readFileSync(path.join(f.logDir, 'verify-report.json'), 'utf8'));
  assert.equal(report.result, 'pass');
  assert.ok(fs.existsSync(path.join(f.logDir, 'verify-report.md')));
});

test('us-runner：构建失败提交 wip 并标记 failed', async () => {
  const f = fixtures();
  let message = '';
  const git = {
    prepareUserBranch: async () => ({ branch: 'feature/zhangsan' }),
    commitAll: async (_cwd, msg) => { message = msg; return { commit: 'b'.repeat(40) }; },
    pushBranch: async () => ({ ok: true }),
  };
  const exec = async ({ command }) => ({ ok: !command.includes('build'), exitCode: command.includes('build') ? 1 : 0 });
  const runAi = async () => ({ ok: true, exitCode: 0 });
  const item = await runOneUs({
    us: f.us, solutionDir: f.solutionDir, codeDir: f.codeDir, user: 'zhangsan',
    logDir: f.logDir, runId: 'j_test', template, git, exec, runAi,
  });
  assert.equal(item.status, 'failed');
  assert.match(message, /^wip\(US000001\):.*\[failed\]$/);
  assert.equal(item.error, 'verify-failed');
  assert.equal(item.verify?.result, 'fail');
  const report = JSON.parse(fs.readFileSync(path.join(f.logDir, 'verify-report.json'), 'utf8'));
  assert.equal(report.result, 'fail');
  assert.equal(report.commands.build.ok, false);
});

test('us-runner：在 master 上编码并把提交推到用户分支（不切用户分支）', async () => {
  const f = fixtures();
  const pushCalls = [];
  let promptSeen = '';
  const git = {
    prepareWorkOnBase: async (_cwd, { base }) => { assert.equal(base, 'master'); return { workBranch: 'master' }; },
    branchFor: (u) => `feature/${u}`,
    commitAll: async () => ({ commit: 'c'.repeat(40) }),
    pushToUserBranch: async (cwd, from, user) => {
      pushCalls.push({ cwd, from, user });
      return { ok: true, target: `feature/${user}` };
    },
  };
  const runAi = async ({ prompt }) => { promptSeen = prompt; return { ok: true, exitCode: 0 }; };
  const item = await runOneUs({
    us: f.us, solutionDir: f.solutionDir, codeDir: f.codeDir, user: 'zhangsan',
    logDir: f.logDir, runId: 'j_test', template, git,
    exec: async () => ({ ok: true, exitCode: 0 }), runAi,
  });
  assert.equal(item.status, 'success');
  assert.equal(item.branch, 'feature/zhangsan');
  assert.equal(pushCalls.length, 1);
  assert.equal(pushCalls[0].from, 'master');
  assert.equal(pushCalls[0].user, 'zhangsan');
  assert.match(promptSeen, /B=master/);
});

test('us-runner：缺少 build 命令直接失败，不调用 AI', async () => {
  const f = fixtures();
  fs.writeFileSync(path.join(f.solutionDir, f.us, 'pipeline.json'), '{"test":"npm test"}');
  let aiCalled = false;
  const item = await runOneUs({
    us: f.us, solutionDir: f.solutionDir, codeDir: f.codeDir, user: 'zhangsan',
    logDir: f.logDir, runId: 'j_test', template,
    git: { prepareUserBranch: async () => ({ branch: 'feature/zhangsan' }) },
    exec: async () => ({ ok: true, exitCode: 0 }),
    runAi: async () => { aiCalled = true; return { ok: true, exitCode: 0 }; },
  });
  assert.equal(item.status, 'failed');
  assert.equal(item.error, 'missing_build');
  assert.equal(aiCalled, false);
});

test('us-runner：workflowSteps 逐步调用 runAi、共享同一 sessionId', async () => {
  const f = fixtures();
  const calls = [];
  const git = {
    prepareUserBranch: async () => ({ branch: 'feature/zhangsan' }),
    commitAll: async () => ({ commit: 'd'.repeat(40) }),
    pushBranch: async () => ({ ok: true }),
  };
  const runAi = async ({ prompt, sessionId }) => {
    calls.push({ prompt, sessionId });
    return { ok: true, exitCode: 0, sessionId: sessionId || 'ses_123' };
  };
  const workflowSteps = [
    { label: '读取需求与方案', content: 'READ' },
    { label: '编码实现', content: 'CODE' },
    { label: '自验证', content: 'VERIFY' },
  ];
  const item = await runOneUs({
    us: f.us, solutionDir: f.solutionDir, codeDir: f.codeDir, user: 'zhangsan',
    logDir: f.logDir, runId: 'j_test', template, git,
    exec: async () => ({ ok: true, exitCode: 0 }), runAi, workflowSteps,
  });
  assert.equal(item.status, 'success');
  assert.equal(calls.length, 3);
  assert.deepEqual(calls.map((c) => c.sessionId), ['', 'ses_123', 'ses_123']);
  assert.match(calls[0].prompt, /读取需求与方案/);
  assert.match(calls[1].prompt, /编码实现/);
  assert.match(calls[2].prompt, /自验证/);
  assert.equal(item.aiSessionId, 'ses_123');
});

test('us-runner：workflowSteps 任一步失败即中止后续步骤', async () => {
  const f = fixtures();
  const labels = [];
  const git = { prepareUserBranch: async () => ({ branch: 'b' }), commitAll: async () => ({ commit: null }), pushBranch: async () => ({ ok: true }) };
  const workflowSteps = [
    { label: '读取需求与方案', content: '1' },
    { label: '编码实现', content: '2' },
    { label: '自验证', content: '3' },
  ];
  const runAi = async ({ prompt }) => {
    const m = prompt.match(/本步（\d+\/\d+）：(.+)/);
    labels.push(m ? m[1].trim() : '');
    return { ok: labels.length < 2, exitCode: labels.length < 2 ? 0 : 1, sessionId: 's' };
  };
  const item = await runOneUs({
    us: f.us, solutionDir: f.solutionDir, codeDir: f.codeDir, user: 'zhangsan',
    logDir: f.logDir, runId: 'j_test', template, git,
    exec: async () => ({ ok: true, exitCode: 0 }), runAi, workflowSteps,
  });
  assert.equal(item.status, 'failed');
  assert.deepEqual(labels, ['读取需求与方案', '编码实现']);
});
