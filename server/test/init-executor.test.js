import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createInitExecutor, prepareInitWorkflow, findInitWorkflowDir, INIT_WF_NAME } from '../workflow-pipeline/init-executor.js';

function tmpBase() {
  const base = fs.mkdtempSync(path.join(os.tmpdir(), 'df-init-'));
  fs.mkdirSync(path.join(base, 'docs'), { recursive: true });
  fs.writeFileSync(path.join(base, 'docs', 'readme.md'), [
    'repo one: https://github.com/a/one.git',
    'repo two: https://github.com/a/two.git',
    'again: git@github.com:a/two.git',
  ].join('\n'), 'utf8');
  return base;
}

function fakeFetchRepos(base, urls) {
  const codeDir = path.join(base, 'code');
  fs.mkdirSync(codeDir, { recursive: true });
  const results = [];
  for (const url of urls) {
    const tail = url.split('/').pop().replace(/\.git$/, '').replace(/^.*:/, '');
    const dir = path.join(codeDir, tail);
    fs.mkdirSync(path.join(dir, 'docs'), { recursive: true });
    fs.writeFileSync(path.join(dir, 'docs', `${tail}.md`), `# ${tail}\n`, 'utf8');
    fs.writeFileSync(path.join(dir, 'AGENTS.md'), `See docs/${tail}.md\n`, 'utf8');
    results.push({ url, name: tail, path: dir, action: 'cloned', reason: null, error: null });
  }
  fakeFetchRepos.calls.push({ base, urls });
  return { ok: true, codeDir, results, legacyCodeRepo: false };
}
fakeFetchRepos.calls = [];

function argOf(spec, name) {
  const hit = (spec.args || []).find((a) => String(a).startsWith(`--${name}=`));
  return hit ? String(hit).slice(name.length + 3) : '';
}
function isWorkflowSpec(spec) {
  return (spec.args || []).some((a) => String(a).includes('run-workflow-steps.mjs'));
}

function runnerWith(handlers) {
  const calls = [];
  let i = 0;
  return {
    calls,
    runner: {
      async run({ spec }) {
        calls.push(spec);
        const wf = isWorkflowSpec(spec);
        const prompt = wf ? spec.args.join(' ') : spec.args[spec.args.length - 1];
        const h = handlers[i++] || (() => ({ exitCode: 0, stdout: '' }));
        return h(prompt, spec);
      },
    },
  };
}

test('init-executor：agent 读 README → 多仓 clone → 初始化目录（无 demo）→ 工作流生成知识并记录会话', async () => {
  fakeFetchRepos.calls = [];
  const base = tmpBase();
  const outDir = path.join(base, 'run-out');
  const { runner, calls } = runnerWith([
    () => ({ exitCode: 0, stdout: '["https://github.com/a/one.git","bad-url","git@github.com:a/two.git","https://github.com/a/one"]' }),
    (_p, spec) => {
      const state = argOf(spec, 'state');
      fs.mkdirSync(path.dirname(state), { recursive: true });
      fs.writeFileSync(state, JSON.stringify({ workflow: INIT_WF_NAME, status: 'done', sessionId: 'ses_init_1' }), 'utf8');
      return { exitCode: 0, stdout: 'ok' };
    },
  ]);
  const exec = createInitExecutor({ logger: null, fetchRepos: fakeFetchRepos });
  const r = await exec({
    task: { init: { base } }, job: { jobId: 'j_1' }, runner, ctx: { outputDir: outDir }, remaining: () => 60000,
  });
  assert.equal(r.ok, true);
  assert.equal(r.result.phases.length, 4);
  assert.deepEqual(r.result.phases.map((p) => [p.id, p.status]), [
    ['readme', 'done'], ['clone', 'done'], ['init', 'done'], ['generate', 'done'],
  ]);
  assert.equal(r.result.agentSessionId, 'ses_init_1');
  assert.equal(r.result.phases[0].source, 'agent');
  assert.equal(fakeFetchRepos.calls[0].urls.length, 2);
  const roles = r.result.phases[2];
  assert.equal(roles.createdDirs > 0, true);
  assert.equal(roles.rules.copied, 2);
  assert.equal(fs.existsSync(path.join(base, 'docs', 'knowledge', 'README.md')), false, '不再生成样例 README');
  assert.equal(fs.existsSync(path.join(base, 'docs', 'knowledge', 'demo')), false, '不再生成 demo 目录');
  assert.equal(fs.existsSync(path.join(base, 'docs', 'version')), true);
  assert.ok(fs.existsSync(path.join(base, '.opencode', 'rules', 'docs', 'one.md')));
  assert.ok(fs.existsSync(path.join(base, 'AGENTS.md')));
  const wfSpec = calls.find(isWorkflowSpec);
  assert.ok(wfSpec, '生成阶段应走 run-workflow-steps');
  assert.ok(argOf(wfSpec, 'dir').endsWith('workflows'));
  assert.equal(argOf(wfSpec, 'workflow'), INIT_WF_NAME);
  const wfDir = path.join(argOf(wfSpec, 'dir'), INIT_WF_NAME);
  const taskPrompt = fs.readFileSync(path.join(wfDir, '100_任务提示词.md'), 'utf8');
  assert.ok(taskPrompt.includes('one'));
  assert.ok(taskPrompt.includes('two'));
  assert.ok(taskPrompt.includes('docs/knowledge'));
  assert.ok(/禁止生成任何 demo/.test(taskPrompt));
  const step2Name = ['200_分析代码仓.md', '200_Analyze_code_repos.md'].find((n) => fs.existsSync(path.join(wfDir, n)));
  const step2 = fs.readFileSync(path.join(wfDir, step2Name), 'utf8');
  assert.ok(step2.includes(base), '步骤提示词应替换 base 占位符');
  assert.ok(step2.includes(`${base}/${'docs'}`) || step2.includes(`${base}\\docs`) || step2.includes(`${base.replace(/\\/g, '/')}/docs`));
  assert.ok(fs.existsSync(path.join(outDir, 'init-progress.json')));
});

test('init-executor：README agent 失败回退正则并提取全部地址', async () => {
  fakeFetchRepos.calls = [];
  const base = tmpBase();
  const { runner } = runnerWith([
    () => ({ exitCode: 1, error: 'boom', stdout: '' }),
    () => ({ exitCode: 0, stdout: 'ok' }),
  ]);
  const exec = createInitExecutor({ logger: null, fetchRepos: fakeFetchRepos });
  const r = await exec({
    task: { init: { base } }, job: { jobId: 'j_2' }, runner, remaining: () => 60000,
  });
  assert.equal(r.ok, true);
  const readmeP = r.result.phases[0];
  assert.equal(readmeP.status, 'fallback');
  assert.equal(readmeP.source, 'regex');
  assert.equal(readmeP.urls.length, 2);
  assert.deepEqual(fakeFetchRepos.calls[0].urls, ['https://github.com/a/one.git', 'https://github.com/a/two.git']);
});

test('init-executor：无 README 时跳过 clone/generate，仅执行文档目录初始化', async () => {
  fakeFetchRepos.calls = [];
  const base = fs.mkdtempSync(path.join(os.tmpdir(), 'df-init-noreadme-'));
  const { runner, calls } = runnerWith([]);
  const exec = createInitExecutor({ logger: null, fetchRepos: fakeFetchRepos });
  const r = await exec({
    task: { init: { base } }, job: { jobId: 'j_3' }, runner, remaining: () => 60000,
  });
  assert.equal(r.ok, true);
  assert.deepEqual(r.result.phases.map((p) => [p.id, p.status]), [
    ['readme', 'skipped'], ['clone', 'skipped'], ['init', 'done'], ['generate', 'skipped'],
  ]);
  assert.equal(r.result.phases[0].reason, 'no-readme');
  assert.equal(r.result.phases[3].reason, 'no-code');
  assert.equal(calls.length, 0);
  assert.equal(fakeFetchRepos.calls.length, 0);
  assert.equal(fs.existsSync(path.join(base, 'docs', 'knowledge', 'demo')), false);
});

test('init-executor：README 无地址且 <base> 本身是 git 仓库 → 同仓不 clone，代码根=<base> 并生成', async () => {
  fakeFetchRepos.calls = [];
  const base = fs.mkdtempSync(path.join(os.tmpdir(), 'df-init-same-'));
  fs.mkdirSync(path.join(base, 'docs'), { recursive: true });
  fs.mkdirSync(path.join(base, '.git'));
  fs.mkdirSync(path.join(base, 'src'), { recursive: true });
  fs.writeFileSync(path.join(base, 'src', 'app.js'), 'export const a = 1;\n', 'utf8');
  const outDir = path.join(base, 'out');
  const { runner, calls } = runnerWith([
    () => ({ exitCode: 0, stdout: 'ok' }),
  ]);
  const exec = createInitExecutor({ logger: null, fetchRepos: fakeFetchRepos });
  const r = await exec({
    task: { init: { base } }, job: { jobId: 'j_same' }, runner, ctx: { outputDir: outDir }, remaining: () => 60000,
  });
  assert.equal(r.ok, true);
  assert.equal(fakeFetchRepos.calls.length, 0, '同仓不应 clone');
  const cloneP = r.result.phases.find((p) => p.id === 'clone');
  assert.equal(cloneP.status, 'skipped');
  assert.equal(cloneP.codeDir, base);
  assert.equal(cloneP.repos[0].action, 'exists');
  assert.equal(cloneP.repos[0].path, base);
  assert.equal(r.result.phases.find((p) => p.id === 'generate').status, 'done');
  assert.equal(calls.filter(isWorkflowSpec).length, 1, '应执行生成工作流');
  const wfSpec = calls.find(isWorkflowSpec);
  const wfDir = path.join(argOf(wfSpec, 'dir'), INIT_WF_NAME);
  assert.ok(fs.readFileSync(path.join(wfDir, '100_任务提示词.md'), 'utf8').includes(`代码仓根目录：${base}`));
});

test('init-executor：README 无地址但 <base>/code 已有代码 → 复用该目录并生成', async () => {
  fakeFetchRepos.calls = [];
  const base = fs.mkdtempSync(path.join(os.tmpdir(), 'df-init-codedir-'));
  fs.mkdirSync(path.join(base, 'docs'), { recursive: true });
  const codeDir = path.join(base, 'code');
  fs.mkdirSync(codeDir, { recursive: true });
  fs.writeFileSync(path.join(codeDir, 'main.js'), 'console.log(1)\n', 'utf8');
  const outDir = path.join(base, 'out');
  const { runner, calls } = runnerWith([
    () => ({ exitCode: 0, stdout: 'ok' }),
  ]);
  const exec = createInitExecutor({ logger: null, fetchRepos: fakeFetchRepos });
  const r = await exec({
    task: { init: { base } }, job: { jobId: 'j_codedir' }, runner, ctx: { outputDir: outDir }, remaining: () => 60000,
  });
  assert.equal(r.ok, true);
  assert.equal(fakeFetchRepos.calls.length, 0);
  const cloneP = r.result.phases.find((p) => p.id === 'clone');
  assert.equal(cloneP.codeDir, codeDir);
  assert.equal(cloneP.repos[0].action, 'exists');
  assert.equal(r.result.phases.find((p) => p.id === 'generate').status, 'done');
  const wfSpec = calls.find(isWorkflowSpec);
  assert.ok(fs.readFileSync(path.join(argOf(wfSpec, 'dir'), INIT_WF_NAME, '100_任务提示词.md'), 'utf8').includes(`代码仓根目录：${codeDir}`));
});

test('init-executor：默认 agent 为 claude 系时工作流传入 -p 参数模板', async () => {
  fakeFetchRepos.calls = [];
  const base = tmpBase();
  const calls = [];
  const exec = createInitExecutor({
    logger: null,
    fetchRepos: fakeFetchRepos,
    resolveAgent: () => ({ id: 'claudecode', cmd: 'claudecode', resume: 'claude' }),
  });
  const runner = {
    async run({ spec }) {
      calls.push(spec);
      return { exitCode: 0, stdout: isWorkflowSpec(spec) ? '' : '["https://github.com/a/one.git"]' };
    },
  };
  const r = await exec({ task: { init: { base } }, job: { jobId: 'j_cc' }, runner, remaining: () => 60000 });
  assert.equal(r.ok, true);
  assert.equal(calls.length, 2, 'readme + generate 各一次');
  assert.equal(calls[0].bin, 'claudecode');
  assert.equal(calls[0].args[0], '-p');
  assert.ok(calls[0].args[1].includes('README'));
  const wfSpec = calls.find(isWorkflowSpec);
  assert.equal(argOf(wfSpec, 'agent'), 'claudecode');
  assert.equal(argOf(wfSpec, 'agent-args'), '-p {prompt}');
});

test('init-executor：agent 配置 runArgs 可覆盖非交互参数模板', async () => {
  fakeFetchRepos.calls = [];
  const base = tmpBase();
  const calls = [];
  const exec = createInitExecutor({
    logger: null,
    fetchRepos: fakeFetchRepos,
    resolveAgent: () => ({ id: 'custom', cmd: 'codeagentcli', runArgs: '--print {prompt} --yes' }),
  });
  const runner = {
    async run({ spec }) {
      calls.push(spec);
      return { exitCode: 0, stdout: '[]' };
    },
  };
  const r = await exec({ task: { init: { base } }, job: { jobId: 'j_custom' }, runner, remaining: () => 60000 });
  assert.equal(r.ok, true);
  assert.equal(calls[0].bin, 'codeagentcli');
  assert.equal(calls[0].args[0], '--print');
  assert.equal(calls[0].args[calls[0].args.length - 1], '--yes');
  assert.ok(calls[0].args[1].includes('README'));
  const wfSpec = calls.find(isWorkflowSpec);
  assert.equal(argOf(wfSpec, 'agent'), 'codeagentcli');
  assert.equal(argOf(wfSpec, 'agent-args'), '--print {prompt} --yes');
});

test('init-executor：生成失败保留 clone/init 结果并报错', async () => {
  fakeFetchRepos.calls = [];
  const base = tmpBase();
  const { runner } = runnerWith([
    () => ({ exitCode: 0, stdout: '["https://github.com/a/one.git"]' }),
    () => ({ exitCode: 1, error: 'gen-boom', stdout: '' }),
  ]);
  const exec = createInitExecutor({ logger: null, fetchRepos: fakeFetchRepos });
  const r = await exec({
    task: { init: { base } }, job: { jobId: 'j_4' }, runner, remaining: () => 60000,
  });
  assert.equal(r.ok, false);
  assert.equal(r.result.phases.find((p) => p.id === 'clone').status, 'done');
  assert.equal(r.result.phases.find((p) => p.id === 'init').status, 'done');
  const gen = r.result.phases.find((p) => p.id === 'generate');
  assert.equal(gen.status, 'failed');
  assert.ok(gen.error);
  assert.ok(r.result.errors.some((e) => e.includes('generate')));
  assert.ok(fs.existsSync(path.join(base, 'code', 'one', 'docs', 'one.md')));
  assert.equal(fs.existsSync(path.join(base, 'docs', 'knowledge', 'README.md')), false);
});

test('prepareInitWorkflow：复制步骤、替换占位符并写入任务提示词', () => {
  const src = fs.mkdtempSync(path.join(os.tmpdir(), 'df-wf-src-'));
  fs.writeFileSync(path.join(src, '100_旧提示词.md'), 'old\n', 'utf8');
  fs.writeFileSync(path.join(src, '200_步骤.md'), 'base={{base}} docs={{docsPath}} repos={{reposList}}\n', 'utf8');
  const dest = fs.mkdtempSync(path.join(os.tmpdir(), 'df-wf-dest-'));
  const wf = prepareInitWorkflow({
    sourceDir: src, destRoot: dest, base: 'B', docsDir: 'docs', codeDir: 'B/code', repos: ['r1', 'r2'],
  });
  assert.equal(wf.name, INIT_WF_NAME);
  assert.equal(fs.existsSync(path.join(wf.dir, '100_旧提示词.md')), false);
  const step = fs.readFileSync(path.join(wf.dir, '200_步骤.md'), 'utf8');
  assert.ok(step.includes('base=B'));
  assert.ok(step.includes('docs=B/docs'));
  assert.ok(step.includes('- r1'));
  assert.ok(step.includes('- r2'));
  const task = fs.readFileSync(path.join(wf.dir, '100_任务提示词.md'), 'utf8');
  assert.ok(task.includes('B/code'));
  assert.ok(task.includes('r1'));
  assert.ok(task.includes('禁止生成任何 demo'));
  const hintFile = path.join(wf.dir, '000_系统提示词.md');
  assert.ok(fs.existsSync(hintFile), '初始化工作流必须带 000_ 系统提示词');
  assert.ok(fs.readFileSync(hintFile, 'utf8').includes(wf.dir));
});

test('init-executor：发现 agent 会话后写入 log 目录的 session 文件并记录 agentId', async () => {
  fakeFetchRepos.calls = [];
  const base = tmpBase();
  const logDir = path.join(base, 'logs');
  const attachCalls = [];
  const discoverCalls = [];
  const { runner } = runnerWith([
    () => ({ exitCode: 0, stdout: '["https://github.com/a/one.git"]' }),
    () => ({ exitCode: 0, stdout: 'ok' }),
  ]);
  const exec = createInitExecutor({
    logger: null,
    fetchRepos: fakeFetchRepos,
    resolveAgent: () => ({ id: 'nga', cmd: 'nga', resume: 'opencode' }),
    agentRegistry: {
      recordLaunch: () => {},
      attachSession: (...args) => { attachCalls.push(args); },
    },
    discover: async (args) => { discoverCalls.push(args); return 'ses_init_disc'; },
  });
  const r = await exec({
    task: { init: { base } },
    job: { jobId: 'j_disc' },
    runner,
    logPath: path.join(logDir, 'wpi_x', 'j_disc.log'),
    remaining: () => 60000,
  });
  assert.equal(r.ok, true);
  assert.equal(r.result.agentSessionId, 'ses_init_disc');
  assert.equal(r.result.agentId, 'nga');
  assert.equal(discoverCalls[0].agent.resume, 'opencode');
  assert.equal(attachCalls[0][1], 'ses_init_disc');
  assert.equal(attachCalls[0][2].agentId, 'nga');
  assert.equal(fs.readFileSync(path.join(logDir, 'wpi_x', 'j_disc.session'), 'utf8'), 'ses_init_disc');
});

test('findInitWorkflowDir：优先传入的 workflows 目录，回退包内 .opencode/workflows', () => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'df-wf-init-'));
  const wfDir = path.join(tmp, 'zh-CN', INIT_WF_NAME);
  fs.mkdirSync(wfDir, { recursive: true });
  fs.writeFileSync(path.join(wfDir, '200_步骤.md'), 'step\n', 'utf8');
  assert.equal(path.resolve(findInitWorkflowDir({ workflowsDir: tmp })), path.resolve(wfDir));
  const fallback = findInitWorkflowDir({});
  assert.ok(fallback, '应回退到包内 workflows 工作流');
  assert.ok(fallback.replace(/\\/g, '/').includes('.opencode/workflows/'));
  assert.ok(fs.existsSync(path.join(fallback, '200_分析代码仓.md')) || fs.existsSync(path.join(fallback, '200_Analyze_code_repos.md')));
});

test('init-executor：非法 base 返回 bad-base', async () => {
  const exec = createInitExecutor({ logger: null, fetchRepos: fakeFetchRepos });
  const r = await exec({ task: { init: { base: path.join(os.tmpdir(), 'df-missing-' + Date.now()) } }, job: { jobId: 'j' }, runner: {} });
  assert.equal(r.ok, false);
  assert.equal(r.error, 'bad-base');
});
