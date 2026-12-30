import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createCodegenExecutor } from '../workflow-pipeline/executor.js';
import { createStateStore } from '../workflow-pipeline/state.js';

test('executor 成功：提交/Push/PR + 写 state 与 void.done', async () => {
  const docs = fs.mkdtempSync(path.join(os.tmpdir(), 'exd-'));
  const code = fs.mkdtempSync(path.join(os.tmpdir(), 'exc-'));
  const us = 'US000002-20260102-y';
  fs.mkdirSync(path.join(docs, us), { recursive: true });
  const file = path.join(docs, 'state.json');
  const state = createStateStore({ file });
  state.write({ solutionDir: docs, baseline: [], revs: {}, items: {} });
  const calls = [];
  const exec = createCodegenExecutor({
    dir: path.dirname(file), appDir: path.resolve('.'),
    workflowsDir: path.join(docs, 'workflows'),
    stateFor: () => state,
    resolveBranchUser: () => 'zhangsan',
    now: () => 1000,
    docAuthorOf: async () => ({ name: '张三', email: 'z@example.com' }),
    validatePregate: async () => ({ ok: true }),
    git: {
      prepareWorkOnBase: async () => ({ workBranch: 'master' }),
      commitAll: async () => ({ commit: 'abc123' }),
      pushToUserBranch: async () => ({ ok: true, target: 'feature/zhangsan' }),
      branchFor: (u) => `feature/${u}`,
    },
    merge: async () => ({ ok: true, url: 'https://h/pr/1', provider: 'gitee', merged: true }),
  });
  const r = await exec({
    task: { codegen: { id: 'repo_x', us, docsDir: docs, codeDir: code, base: 'master', autoMerge: true, gateCheck: false, agent: '' } },
    job: { jobId: 'j_1' },
    runner: { run: async () => { calls.push('ai'); return { exitCode: 0 }; } },
    logPath: path.join(docs, 'ai.log'), remaining: () => 60000, now: () => 1000,
  });
  assert.equal(r.ok, true);
  assert.equal(calls.length, 1);
  const it = state.read().items[us];
  assert.equal(it.status, 'success');
  assert.equal(it.commit, 'abc123');
  assert.equal(it.mergeStatus, 'merged');
  assert.ok(fs.existsSync(path.join(docs, us, 'void.done')));
});

test('executor autoMerge=false 发起合并请求：写 void.doing 记录 prUrl、不写 void.done', async () => {
  const docs = fs.mkdtempSync(path.join(os.tmpdir(), 'exd-doing-'));
  const code = fs.mkdtempSync(path.join(os.tmpdir(), 'exc-doing-'));
  const us = 'US000012-20260112-m';
  const usDir = path.join(docs, us);
  fs.mkdirSync(usDir, { recursive: true });
  fs.writeFileSync(path.join(usDir, 'void.done'), 'status=success\n', 'utf8');
  const file = path.join(docs, 'state.json');
  const state = createStateStore({ file });
  state.write({ solutionDir: docs, baseline: [], revs: {}, items: {} });
  const exec = createCodegenExecutor({
    appDir: path.resolve('.'), workflowsDir: path.join(docs, 'workflows'), stateFor: () => state,
    resolveBranchUser: () => 'zhangsan', now: () => 1000,
    docAuthorOf: async () => ({ name: '张三', email: 'z@example.com' }),
    validatePregate: async () => ({ ok: true }),
    git: {
      prepareWorkOnBase: async () => ({ workBranch: 'master' }),
      commitAll: async () => ({ commit: 'abc123' }),
      pushToUserBranch: async () => ({ ok: true, target: 'feature/zhangsan' }),
    },
    merge: async () => ({ ok: true, url: 'https://gitee.com/o/r/pulls/9', provider: 'gitee', merged: false }),
  });
  const r = await exec({
    task: { codegen: { id: 'repo_x', us, docsDir: docs, codeDir: code, base: 'master', autoMerge: false, gateCheck: false } },
    job: { jobId: 'j_m' },
    runner: { run: async () => ({ exitCode: 0 }) },
    logPath: path.join(docs, 'ai.log'), remaining: () => 60000,
  });
  assert.equal(r.ok, true);
  assert.equal(r.result.mergeStatus, 'opened');
  assert.equal(fs.existsSync(path.join(usDir, 'void.done')), false, '监控期间不应留下 void.done');
  const doing = fs.readFileSync(path.join(usDir, 'void.doing'), 'utf8');
  assert.match(doing, /prUrl=https:\/\/gitee\.com\/o\/r\/pulls\/9/);
  assert.match(doing, /branch=feature\/zhangsan/);
  assert.match(doing, /base=master/);
  assert.equal(state.read().items[us].mergeStatus, 'opened');
});

test('executor 在上次 interrupted 重试时允许保留脏工作区继续执行', async () => {
  const docs = fs.mkdtempSync(path.join(os.tmpdir(), 'exd-resume-'));
  const code = fs.mkdtempSync(path.join(os.tmpdir(), 'exc-resume-'));
  const us = 'US000009-20260109-r';
  fs.mkdirSync(path.join(docs, us), { recursive: true });
  const file = path.join(docs, 'state.json');
  const state = createStateStore({ file });
  state.write({ solutionDir: docs, baseline: [], revs: {}, items: { [us]: { status: 'pending', error: 'interrupted', attempts: 1 } } });
  let prepArgs = null;
  const exec = createCodegenExecutor({
    appDir: path.resolve('.'), workflowsDir: path.join(docs, 'workflows'), stateFor: () => state,
    resolveBranchUser: () => 'u', now: () => 1, docAuthorOf: async () => ({ name: 'a', email: 'a@x' }),
    validatePregate: async () => ({ ok: true }),
    git: {
      prepareWorkOnBase: async (_cwd, args) => { prepArgs = args; return { workBranch: 'master' }; },
      commitAll: async () => ({ commit: 'c' }), pushToUserBranch: async () => ({ ok: true, target: 'feature/u' }),
    },
    merge: async () => ({ ok: true, merged: true, provider: 'gitee' }),
  });
  const r = await exec({
    task: { codegen: { id: 'repo_x', us, docsDir: docs, codeDir: code, base: 'master', autoMerge: true, gateCheck: false } },
    job: { jobId: 'j_resume' },
    runner: { run: async () => ({ exitCode: 0 }) },
    logPath: path.join(docs, 'ai.log'), remaining: () => 60000,
  });
  assert.equal(r.ok, true);
  assert.equal(prepArgs.allowDirty, true);
});

test('executor provider=workflow：完整执行工作流并注入上下文/环境变量，不执行内置提交推送合并', async () => {
  const docs = fs.mkdtempSync(path.join(os.tmpdir(), 'exd-wf-'));
  const code = fs.mkdtempSync(path.join(os.tmpdir(), 'exc-wf-'));
  const us = 'US000011-20260111-w';
  fs.mkdirSync(path.join(docs, us), { recursive: true });
  const parent = fs.mkdtempSync(path.join(os.tmpdir(), 'subwf-'));
  const subtaskDir = path.join(parent, '20261214_120000_abcdef');
  fs.mkdirSync(subtaskDir, { recursive: true });
  const file = path.join(docs, 'state.json');
  const state = createStateStore({ file });
  state.write({ solutionDir: docs, baseline: [], revs: {}, items: {} });
  let captured = null;
  let commitCalls = 0;
  let pushCalls = 0;
  let mergeCalls = 0;
  const exec = createCodegenExecutor({
    appDir: path.resolve('.'), workflowsDir: path.join(docs, 'workflows'), stateFor: () => state,
    resolveBranchUser: () => 'u', now: () => 1, docAuthorOf: async () => ({ name: 'a', email: 'a@x' }),
    validatePregate: async () => ({ ok: true }),
    git: {
      prepareWorkOnBase: async () => ({ workBranch: 'master' }),
      commitAll: async () => { commitCalls += 1; return { commit: 'c' }; },
      pushToUserBranch: async () => { pushCalls += 1; return { ok: true, target: 'feature/u' }; },
      headCommit: async () => 'head123',
      branchFor: (u) => `feature/${u}`,
    },
    merge: async () => { mergeCalls += 1; return { ok: true, merged: true, provider: 'auto' }; },
  });
  const r = await exec({
    task: { codegen: { id: 'repo_x', us, docsDir: docs, codeDir: code, base: 'master', autoMerge: false, gateCheck: false, provider: 'workflow', subtaskDir } },
    job: { jobId: 'j_wf' },
    runner: { run: async (o) => { captured = o.spec; return { exitCode: 0 }; } },
    logPath: path.join(docs, 'ai.log'), remaining: () => 60000,
  });
  assert.equal(r.ok, true);
  assert.equal(commitCalls, 0);
  assert.equal(pushCalls, 0);
  assert.equal(mergeCalls, 0);
  assert.ok(!captured.args.some((a) => String(a).startsWith('--until=')));
  const ctx = captured.args.find((a) => String(a).startsWith('--context='));
  assert.ok(ctx && ctx.includes('代码托管/交付方式：workflow'));
  assert.ok(ctx.includes('自动合并：否'));
  assert.equal(captured.env.DEVFLOW_GIT_PROVIDER, 'workflow');
  assert.equal(captured.env.DEVFLOW_PIPELINE_AUTO_MERGE, '0');
  assert.equal(captured.env.DEVFLOW_PIPELINE_BASE, 'master');
  assert.equal(captured.env.DEVFLOW_PIPELINE_BRANCH_USER, 'u');
  const it = state.read().items[us];
  assert.equal(it.status, 'success');
  assert.equal(it.mergeStatus, 'workflow');
  assert.equal(it.commit, 'head123');
  assert.equal(it.branch, 'feature/u');
});

test('executor 使用 codegen.subtaskDir：--dir=父目录、--workflow=目录名、无 --context', async () => {
  const docs = fs.mkdtempSync(path.join(os.tmpdir(), 'exd2-'));
  const code = fs.mkdtempSync(path.join(os.tmpdir(), 'exc2-'));
  const us = 'US000003-20260103-z';
  fs.mkdirSync(path.join(docs, us), { recursive: true });
  const parent = fs.mkdtempSync(path.join(os.tmpdir(), 'subp-'));
  const subtaskDir = path.join(parent, '20261214_120000_abcdef');
  fs.mkdirSync(subtaskDir, { recursive: true });
  const file = path.join(docs, 'state.json');
  const state = createStateStore({ file });
  state.write({ solutionDir: docs, baseline: [], revs: {}, items: {} });
  let captured = null;
  const exec = createCodegenExecutor({
    appDir: path.resolve('.'), workflowsDir: path.join(docs, 'workflows'), stateFor: () => state,
    resolveBranchUser: () => 'u', now: () => 1, docAuthorOf: async () => ({ name: 'a', email: 'a@x' }),
    validatePregate: async () => ({ ok: true }),
    git: { prepareWorkOnBase: async () => ({ workBranch: 'master' }), commitAll: async () => ({ commit: 'c' }), pushToUserBranch: async () => ({ ok: true, target: 'feature/u' }) },
    merge: async () => ({ ok: true, merged: true, provider: 'gitee' }),
  });
  const r = await exec({
    task: { codegen: { id: 'repo_x', us, docsDir: docs, codeDir: code, base: 'master', autoMerge: true, gateCheck: false, subtaskDir } },
    job: { jobId: 'j_2' },
    runner: { run: async (o) => { captured = o.spec; return { exitCode: 0 }; } },
    logPath: path.join(docs, 'ai.log'), remaining: () => 60000,
  });
  assert.equal(r.ok, true);
  assert.equal(captured.args.find((a) => a.startsWith('--dir=')), `--dir=${parent}`);
  assert.equal(captured.args.find((a) => a.startsWith('--workflow=')), '--workflow=20261214_120000_abcdef');
  assert.ok(!captured.args.some((a) => a.startsWith('--context=')));
});

test('executor 无 subtaskDir 回退全局 300 且带 --context', async () => {
  const docs = fs.mkdtempSync(path.join(os.tmpdir(), 'exd3-'));
  const code = fs.mkdtempSync(path.join(os.tmpdir(), 'exc3-'));
  const us = 'US000004-20260104-w';
  fs.mkdirSync(path.join(docs, us), { recursive: true });
  const workflowsDir = path.join(docs, 'workflows_timer');
  const file = path.join(docs, 'state.json');
  const state = createStateStore({ file });
  state.write({ solutionDir: docs, baseline: [], revs: {}, items: {} });
  let captured = null;
  const exec = createCodegenExecutor({
    appDir: path.resolve('.'), workflowsDir, stateFor: () => state,
    resolveBranchUser: () => 'u', now: () => 1, docAuthorOf: async () => ({ name: 'a', email: 'a@x' }),
    validatePregate: async () => ({ ok: true }),
    git: { prepareWorkOnBase: async () => ({ workBranch: 'master' }), commitAll: async () => ({ commit: 'c' }), pushToUserBranch: async () => ({ ok: true, target: 'feature/u' }) },
    merge: async () => ({ ok: true, merged: true, provider: 'gitee' }),
  });
  const r = await exec({
    task: { codegen: { id: 'repo_x', us, docsDir: docs, codeDir: code, base: 'master', autoMerge: true, gateCheck: false } },
    job: { jobId: 'j_3' },
    runner: { run: async (o) => { captured = o.spec; return { exitCode: 0 }; } },
    logPath: path.join(docs, 'ai.log'), remaining: () => 60000,
  });
  assert.equal(r.ok, true);
  assert.equal(captured.args.find((a) => a.startsWith('--dir=')), `--dir=${workflowsDir}`);
  assert.equal(captured.args.find((a) => a.startsWith('--workflow=')), '--workflow=300_代码生成工作流');
  assert.ok(captured.args.some((a) => a.startsWith('--context=')));
});

test('executor 启动时记录 Agent 元数据并在发现会话 ID 后挂账', async () => {
  const docs = fs.mkdtempSync(path.join(os.tmpdir(), 'exd4-'));
  const code = fs.mkdtempSync(path.join(os.tmpdir(), 'exc4-'));
  const us = 'US000005-20260105-v';
  fs.mkdirSync(path.join(docs, us), { recursive: true });
  const file = path.join(docs, 'state.json');
  const state = createStateStore({ file });
  state.write({ solutionDir: docs, baseline: [], revs: {}, items: {} });
  const launched = [];
  const attached = [];
  const registry = {
    recordLaunch: (e) => launched.push(e),
    attachSession: (jobId, sid, extra) => attached.push({ jobId, sid, extra }),
  };
  let discoverArgs = null;
  const exec = createCodegenExecutor({
    appDir: path.resolve('.'), workflowsDir: path.join(docs, 'workflows_timer'), stateFor: () => state,
    resolveBranchUser: () => 'u', now: () => 1000, docAuthorOf: async () => ({ name: 'a', email: 'a@x' }),
    validatePregate: async () => ({ ok: true }),
    git: { prepareWorkOnBase: async () => ({ workBranch: 'master' }), commitAll: async () => ({ commit: 'c' }), pushToUserBranch: async () => ({ ok: true, target: 'feature/u' }) },
    merge: async () => ({ ok: true, merged: true, provider: 'gitee' }),
    resolveAgent: () => ({ id: 'nga', cmd: 'nga', resume: 'opencode' }),
    agentRegistry: registry,
    discover: async (args) => { discoverArgs = args; return 'ses_codegen_1'; },
  });
  const r = await exec({
    task: { codegen: { id: 'repo_x', us, docsDir: docs, codeDir: code, base: 'master', autoMerge: true, gateCheck: false, agent: 'developer' } },
    job: { jobId: 'j_4' },
    runner: { run: async () => ({ exitCode: 0 }) },
    logPath: path.join(docs, 'ai.log'), remaining: () => 60000,
    opencodeDataDir: 'D:/port/opencode-data',
  });
  assert.equal(r.ok, true);
  assert.equal(launched.length, 1);
  assert.equal(launched[0].jobId, 'j_4');
  assert.equal(launched[0].agentId, 'nga');
  assert.equal(launched[0].cwd, code);
  assert.deepEqual(launched[0].env, { XDG_DATA_HOME: 'D:/port/opencode-data' });
  assert.equal(discoverArgs.cwd, code);
  assert.equal(attached.length, 1);
  assert.equal(attached[0].sid, 'ses_codegen_1');
  assert.deepEqual(attached[0].extra.env, { XDG_DATA_HOME: 'D:/port/opencode-data' });
  assert.equal(r.result.agentSessionId, 'ses_codegen_1');
  assert.equal(r.result.agentId, 'nga');
});

test('executor 按配置目录找到开发自验证环境：设置代码仓、注入退出条件上下文、发送邮件并把截图传给合并请求', async () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'exd-verify-'));
  const docs = path.join(root, 'docs', 'version');
  const verifyDir = path.join(root, 'docs', 'verify');
  const code = path.join(root, 'code');
  const us = 'US000021-20261227-demo';
  fs.mkdirSync(path.join(docs, us), { recursive: true });
  fs.mkdirSync(verifyDir, { recursive: true });
  fs.mkdirSync(code, { recursive: true });
  fs.writeFileSync(path.join(verifyDir, '01-启动与验证.md'), '# 启动\n退出条件：全部通过\n');
  const file = path.join(root, 'state.json');
  const state = createStateStore({ file });
  state.write({ solutionDir: docs, baseline: [], revs: {}, items: {} });
  let captured = null;
  let setupArgs = null;
  let emailArgs = null;
  let mergeArgs = null;
  const exec = createCodegenExecutor({
    appDir: path.resolve('.'), workflowsDir: path.join(root, 'workflows_timer'), stateFor: () => state,
    resolveBranchUser: () => 'u', now: () => 1000, docAuthorOf: async () => ({ name: 'a', email: 'a@example.com' }),
    validatePregate: async () => ({ ok: true }),
    git: {
      prepareWorkOnBase: async () => ({ workBranch: 'master' }),
      commitAll: async () => ({ commit: 'c' }),
      pushToUserBranch: async () => ({ ok: true, target: 'feature/u' }),
    },
    applySelfVerify: async (args) => { setupArgs = args; return { ok: true, files: [{}], commands: [] }; },
    sendEmailReport: async (args) => { emailArgs = args; return { ok: true }; },
    merge: async (args) => { mergeArgs = args; return { ok: true, merged: true, provider: 'gitee', url: 'https://gitee.com/o/r/pulls/1' }; },
  });
  const r = await exec({
    task: { codegen: { id: 'repo_x', us, docsDir: docs, codeDir: code, base: 'master', autoMerge: true, gateCheck: false } },
    job: { jobId: 'j_verify' },
    runner: {
      run: async (o) => {
        captured = o.spec;
        const shotDir = path.join(code, '.devflow', 'verify', us);
        fs.mkdirSync(shotDir, { recursive: true });
        fs.writeFileSync(path.join(shotDir, '01-home.png'), 'png');
        return { exitCode: 0 };
      },
    },
    logPath: path.join(root, 'ai.log'), remaining: () => 60000,
  });
  assert.equal(r.ok, true);
  assert.equal(path.resolve(setupArgs.verifyDir), path.resolve(verifyDir));
  assert.ok(setupArgs.codeDir);
  const ctx = captured.args.find((a) => String(a).startsWith('--context='));
  assert.ok(ctx.includes('开发自验证目录'));
  assert.ok(ctx.includes('01-启动与验证.md'));
  assert.ok(ctx.includes('退出条件'));
  assert.equal(path.resolve(captured.env.DEVFLOW_VERIFY_DIR), path.resolve(verifyDir));
  assert.ok(captured.env.DEVFLOW_VERIFY_DOCS.includes('01-启动与验证.md'));
  assert.ok(captured.env.DEVFLOW_VERIFY_SHOTS_DIR.endsWith(`.devflow/verify/${us}`) || captured.env.DEVFLOW_VERIFY_SHOTS_DIR.endsWith(path.join('.devflow', 'verify', us)));
  assert.equal(emailArgs.to, 'a@example.com');
  assert.ok(emailArgs.title.includes(us));
  assert.ok(emailArgs.body.includes('01-启动与验证.md'));
  assert.ok(emailArgs.body.includes('01-home.png'));
  assert.equal(emailArgs.attachments.length, 1);
  assert.ok(emailArgs.attachments[0].endsWith(path.join('.devflow', 'verify', us, '01-home.png')));
  assert.deepEqual(mergeArgs.screenshots, [`.devflow/verify/${us}/01-home.png`]);
});
