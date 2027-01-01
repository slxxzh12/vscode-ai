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

function writeReadmeOut(base, jobId, value) {
  const safeJob = String(jobId || 'init').replace(/[^A-Za-z0-9_-]/g, '_');
  fs.writeFileSync(path.join(base, `.devflow-readme-${safeJob}.json`), JSON.stringify(value), 'utf8');
}

function initWorkflowSpec(calls) {
  return calls.find((s) => isWorkflowSpec(s) && argOf(s, 'workflow') === INIT_WF_NAME);
}

function readTaskPrompt(wfDir) {
  const name = fs.readdirSync(wfDir).find((n) => /^100_.*\.md$/i.test(n));
  assert.ok(name, '缺少 100_ 任务提示词');
  return fs.readFileSync(path.join(wfDir, name), 'utf8');
}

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
    (_p, spec) => {
      assert.equal(argOf(spec, 'workflow'), 'code_pipeline_readme', 'README 提取应走 workflows_timer 工作流');
      writeReadmeOut(base, 'j_1', ['https://github.com/a/one.git', 'bad-url', 'git@github.com:a/two.git', 'https://github.com/a/one']);
      return { exitCode: 0, stdout: '' };
    },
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
  const doneTxt = fs.readFileSync(path.join(base, 'void.done'), 'utf8');
  assert.ok(doneTxt.includes('status=success'), '初始化成功后应在根目录写入 void.done 完成标记');
  assert.equal(calls.filter(isWorkflowSpec).length, 2, 'README 提取 + 生成各跑一个工作流');
  const wfSpec = initWorkflowSpec(calls);
  assert.ok(wfSpec, '生成阶段应走 run-workflow-steps');
  const wfParent = path.resolve(argOf(wfSpec, 'dir'));
  assert.ok(wfParent.startsWith(path.join(base, '.opencode', 'workflows_temp')));
  assert.match(path.basename(wfParent), /^init_\d{17}[0-9a-f]{4}$/);
  assert.equal(argOf(wfSpec, 'workflow'), INIT_WF_NAME);
  assert.ok(argOf(wfSpec, 'agent-result').endsWith('agent-result.json'), '初始化生成阶段应启用 agent-result 完成判定');
  assert.ok(String(wfSpec.env && wfSpec.env.DEVFLOW_AGENT_RESULT_PATH).endsWith('agent-result.json'));
  assert.equal(wfSpec.env.DEVFLOW_AGENT_RESULT_PATH, argOf(wfSpec, 'agent-result'));
  const wfDir = path.join(argOf(wfSpec, 'dir'), INIT_WF_NAME);
  const taskPrompt = readTaskPrompt(wfDir);
  assert.ok(taskPrompt.includes('one'));
  assert.ok(taskPrompt.includes('two'));
  assert.ok(taskPrompt.includes('docs/knowledge'));
  assert.ok(/禁止生成任何 demo|Do not generate any demo/i.test(taskPrompt));
  const step2Name = ['200_分析.md', '200_Analyze.md'].find((n) => fs.existsSync(path.join(wfDir, n)));
  const step2 = fs.readFileSync(path.join(wfDir, step2Name), 'utf8');
  assert.ok(step2.includes(base), '步骤提示词应替换 base 占位符');
  assert.ok(step2.includes(`${base}/${'docs'}`) || step2.includes(`${base}\\docs`) || step2.includes(`${base.replace(/\\/g, '/')}/docs`));
  assert.ok(fs.existsSync(path.join(outDir, 'init-progress.json')));
  assert.equal(path.resolve(String(r.result.workflowPath || '')), path.resolve(wfDir), '结果带工作流路径，任务/会话界面可展示初始化工作流');
  assert.ok(fs.existsSync(path.join(wfDir, '100_任务.md')) || fs.existsSync(path.join(wfDir, '100_Task.md')), '工作流目录内有工作流文件');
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
  const wfSpec = initWorkflowSpec(calls);
  const wfDir = path.join(argOf(wfSpec, 'dir'), INIT_WF_NAME);
  assert.ok(readTaskPrompt(wfDir).includes(base));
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
  const wfSpec = initWorkflowSpec(calls);
  assert.ok(readTaskPrompt(path.join(argOf(wfSpec, 'dir'), INIT_WF_NAME)).includes(codeDir));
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
      if (argOf(spec, 'workflow') === 'code_pipeline_readme') writeReadmeOut(base, 'j_cc', ['https://github.com/a/one.git']);
      return { exitCode: 0, stdout: isWorkflowSpec(spec) ? '' : '["https://github.com/a/one.git"]' };
    },
  };
  const r = await exec({ task: { init: { base } }, job: { jobId: 'j_cc' }, runner, remaining: () => 60000 });
  assert.equal(r.ok, true);
  assert.equal(calls.length, 2, 'readme + generate 各一次');
  assert.equal(argOf(calls[0], 'agent'), 'claudecode');
  assert.equal(argOf(calls[0], 'agent-args'), '-p {prompt}');
  const wfSpec = initWorkflowSpec(calls);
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
      if (argOf(spec, 'workflow') === 'code_pipeline_readme') writeReadmeOut(base, 'j_custom', []);
      return { exitCode: 0, stdout: '[]' };
    },
  };
  const r = await exec({ task: { init: { base } }, job: { jobId: 'j_custom' }, runner, remaining: () => 60000 });
  assert.equal(r.ok, true);
  assert.equal(argOf(calls[0], 'agent'), 'codeagentcli');
  assert.equal(argOf(calls[0], 'agent-args'), '--print {prompt} --yes');
  const wfSpec = initWorkflowSpec(calls);
  assert.equal(argOf(wfSpec, 'agent'), 'codeagentcli');
  assert.equal(argOf(wfSpec, 'agent-args'), '--print {prompt} --yes');
});

test('init-executor：生成失败保留 clone/init 结果并报错', async () => {
  fakeFetchRepos.calls = [];
  const base = tmpBase();
  const { runner } = runnerWith([
    (_p, spec) => {
      if (argOf(spec, 'workflow') === 'code_pipeline_readme') writeReadmeOut(base, 'j_4', ['https://github.com/a/one.git']);
      return { exitCode: 0, stdout: 'ok' };
    },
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
  assert.equal(fs.existsSync(path.join(base, 'void.done')), false, '初始化失败不写 void.done 完成标记');
});

test('prepareInitWorkflow：复制步骤并替换占位符', () => {
  const src = fs.mkdtempSync(path.join(os.tmpdir(), 'df-wf-src-'));
  fs.writeFileSync(path.join(src, '100_任务.md'), 'base={{base}} code={{codeRoot}} repos={{reposList}}\n', 'utf8');
  fs.writeFileSync(path.join(src, '200_步骤.md'), 'base={{base}} docs={{docsPath}} repos={{reposList}}\n', 'utf8');
  const dest = fs.mkdtempSync(path.join(os.tmpdir(), 'df-wf-dest-'));
  const wf = prepareInitWorkflow({
    sourceDir: src, destRoot: dest, base: 'B', docsDir: 'docs', codeDir: 'B/code', repos: ['r1', 'r2'],
  });
  assert.equal(wf.name, INIT_WF_NAME);
  const step = fs.readFileSync(path.join(wf.dir, '200_步骤.md'), 'utf8');
  assert.ok(step.includes('base=B'));
  assert.ok(step.includes('docs=B/docs'));
  assert.ok(step.includes('- r1'));
  assert.ok(step.includes('- r2'));
  const task = fs.readFileSync(path.join(wf.dir, '100_任务.md'), 'utf8');
  assert.ok(task.includes('B/code'));
  assert.ok(task.includes('- r1'));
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
    (_p, spec) => {
      if (argOf(spec, 'workflow') === 'code_pipeline_readme') writeReadmeOut(base, 'j_disc', ['https://github.com/a/one.git']);
      return { exitCode: 0, stdout: 'ok' };
    },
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
  assert.ok(fs.existsSync(path.join(fallback, '200_分析.md')) || fs.existsSync(path.join(fallback, '200_Analyze.md')));
});

test('初始化工作流提示词：先盘点现有文档并在现有基础上补足/补正（中英一致）', () => {
  const fallback = findInitWorkflowDir({});
  assert.ok(fallback, '应找到包内初始化工作流');
  const wfRoot = path.dirname(path.dirname(fallback));
  const zhDir = path.join(wfRoot, 'zh-CN', INIT_WF_NAME);
  const enDir = path.join(wfRoot, 'en', '500_CMO_Docs_Initialization');
  assert.ok(fs.existsSync(zhDir), '应存在中文初始化工作流');
  const step2 = fs.readFileSync(path.join(zhDir, '200_分析.md'), 'utf8');
  const step3 = fs.readFileSync(path.join(zhDir, '300_知识.md'), 'utf8');
  const step4 = fs.readFileSync(path.join(zhDir, '400_配置.md'), 'utf8');
  assert.ok(step2.includes('盘点现有文档'));
  assert.ok(step2.includes('不要从零重写'));
  assert.ok(step3.includes('补足'));
  assert.ok(step3.includes('不要新建平行目录'));
  assert.ok(step4.includes('现有基础上'));
  assert.ok(step3.includes('相对文档仓根目录的') && step3.includes('禁止写绝对路径'));
  assert.ok(step4.includes('相对路径') && step4.includes('保证整体 copy 到其它目录后仍可用'));

  assert.ok(fs.existsSync(enDir), '应存在英文初始化工作流');
  const en2 = fs.readFileSync(path.join(enDir, '200_Analyze.md'), 'utf8');
  const en3 = fs.readFileSync(path.join(enDir, '300_Knowledge.md'), 'utf8');
  const en4 = fs.readFileSync(path.join(enDir, '400_Config.md'), 'utf8');
  assert.ok(en2.includes('Inventory existing documentation'));
  assert.ok(en2.includes('do not rewrite from scratch'));
  assert.ok(en3.includes('Supplement'));
  assert.ok(en3.includes('parallel directories'));
  assert.ok(en3.includes('relative to the docs repository root'));
  assert.ok(en4.includes('on top of existing docs'));
  assert.ok(en4.includes('relative paths'));
});

test('init-executor：手动填写多个代码仓地址与分支 → 优先 clone 并记录来源 manual', async () => {
  fakeFetchRepos.calls = [];
  const base = fs.mkdtempSync(path.join(os.tmpdir(), 'df-init-manual-'));
  fs.mkdirSync(path.join(base, 'docs'), { recursive: true });
  fs.writeFileSync(path.join(base, 'docs', 'readme.md'), 'repo: https://github.com/a/fromreadme.git\n', 'utf8');
  const applyCalls = [];
  const fakeApplyRepos = async (b, repos) => {
    applyCalls.push({ b, repos });
    const codeDir = path.join(b, 'code');
    fs.mkdirSync(path.join(codeDir, 'one'), { recursive: true });
    fs.writeFileSync(path.join(codeDir, 'one', 'a.js'), '1\n', 'utf8');
    fs.mkdirSync(path.join(codeDir, 'two'), { recursive: true });
    return {
      ok: true,
      codeDir,
      results: [
        { url: repos[0].url, name: 'one', branch: repos[0].branch || null, path: path.join(codeDir, 'one'), action: 'cloned', reason: null, error: null },
        { url: repos[1].url, name: 'two', branch: repos[1].branch || null, path: path.join(codeDir, 'two'), action: 'cloned', reason: null, error: null },
      ],
    };
  };
  const { runner } = runnerWith([
    () => ({ exitCode: 0, stdout: 'ok' }),
  ]);
  const exec = createInitExecutor({ logger: null, fetchRepos: fakeFetchRepos, applyRepos: fakeApplyRepos });
  const r = await exec({
    task: {
      init: {
        base,
        repos: [
          { url: 'https://github.com/a/one.git', branch: 'master' },
          { url: 'https://github.com/a/two.git', branch: 'develop' },
        ],
      },
    },
    job: { jobId: 'j_man' }, runner, remaining: () => 60000,
  });
  assert.equal(r.ok, true);
  assert.equal(fakeFetchRepos.calls.length, 0, '手动填写仓库时不再读 README');
  assert.equal(applyCalls.length, 1);
  assert.deepEqual(applyCalls[0].repos.map((x) => [x.url, x.branch]), [
    ['https://github.com/a/one.git', 'master'],
    ['https://github.com/a/two.git', 'develop'],
  ]);
  const readmeP = r.result.phases.find((p) => p.id === 'readme');
  assert.equal(readmeP.status, 'done');
  assert.equal(readmeP.source, 'manual');
  assert.equal(readmeP.urls.length, 2);
  const cloneP = r.result.phases.find((p) => p.id === 'clone');
  assert.equal(cloneP.status, 'done');
  assert.deepEqual(cloneP.repos.map((x) => x.branch), ['master', 'develop']);
  assert.equal(r.result.gitProvider, 'github', '按代码仓地址自动识别代码托管平台');
});

test('init-executor：README 无地址但已有文档 → AI 从文档识别地址后 clone', async () => {
  fakeFetchRepos.calls = [];
  const base = fs.mkdtempSync(path.join(os.tmpdir(), 'df-init-ai-'));
  fs.mkdirSync(path.join(base, 'docs', 'knowledge'), { recursive: true });
  fs.writeFileSync(path.join(base, 'docs', 'knowledge', 'arch.md'), '代码仓：https://github.com/a/one.git\n', 'utf8');
  const { runner, calls } = runnerWith([
    () => {
      fs.writeFileSync(
        path.join(base, '.devflow-doc-analyze-j_ai.json'),
        JSON.stringify({ slots: {}, repos: [{ url: 'https://github.com/a/one.git' }] }),
        'utf8',
      );
      return { exitCode: 0, stdout: '' };
    },
    () => ({ exitCode: 0, stdout: 'ok' }),
  ]);
  const exec = createInitExecutor({ logger: null, fetchRepos: fakeFetchRepos });
  const r = await exec({
    task: { init: { base } }, job: { jobId: 'j_ai' }, runner, remaining: () => 60000,
  });
  assert.equal(r.ok, true);
  const readmeP = r.result.phases.find((p) => p.id === 'readme');
  assert.equal(readmeP.status, 'done');
  assert.equal(readmeP.source, 'ai');
  assert.deepEqual(readmeP.urls, ['https://github.com/a/one.git']);
  assert.equal(fakeFetchRepos.calls.length, 1);
  assert.deepEqual(fakeFetchRepos.calls[0].urls, ['https://github.com/a/one.git']);
  assert.equal(calls.filter(isWorkflowSpec).length, 2, '应先跑 code_pipeline_scan 识别工作流，再跑生成工作流');
});

test('init-executor：README 地址与 <base> 根仓同源时直接复用根仓，不再 clone', async () => {
  fakeFetchRepos.calls = [];
  const base = fs.mkdtempSync(path.join(os.tmpdir(), 'df-init-rootrepo-'));
  fs.mkdirSync(path.join(base, 'docs'), { recursive: true });
  fs.mkdirSync(path.join(base, '.git'), { recursive: true });
  fs.writeFileSync(path.join(base, 'docs', 'readme.md'), 'repo: https://gitee.com/wglj/victoria.git\n', 'utf8');
  fs.writeFileSync(path.join(base, 'app.py'), 'print(1)\n', 'utf8');
  const inspected = [];
  const credOrigin = 'https' + '://' + 'user' + ':' + 'pass' + '@gitee.com/wglj/victoria.git';
  const { runner, calls } = runnerWith([
    (_p, spec) => {
      if (argOf(spec, 'workflow') === 'code_pipeline_readme') writeReadmeOut(base, 'j_rootrepo', ['https://gitee.com/wglj/victoria.git']);
      return { exitCode: 0, stdout: 'ok' };
    },
    () => ({ exitCode: 0, stdout: 'ok' }),
  ]);
  const exec = createInitExecutor({
    logger: null, fetchRepos: fakeFetchRepos,
    inspectRepo: async (dir) => {
      inspected.push(dir);
      return { isRepo: true, origin: credOrigin, branch: 'master' };
    },
  });
  const r = await exec({
    task: { init: { base } }, job: { jobId: 'j_rootrepo' }, runner, remaining: () => 60000,
  });
  assert.equal(r.ok, true);
  assert.deepEqual(inspected, [base]);
  assert.equal(fakeFetchRepos.calls.length, 0, '同源根仓不应重复 clone');
  const cloneP = r.result.phases.find((p) => p.id === 'clone');
  assert.equal(cloneP.status, 'done');
  assert.equal(path.resolve(cloneP.codeDir), path.resolve(base));
  assert.equal(cloneP.repos.length, 1);
  assert.equal(cloneP.repos[0].action, 'exists');
  assert.equal(cloneP.repos[0].name, '.');
  assert.equal(cloneP.repos[0].path, path.resolve(base));
  assert.equal(cloneP.repos[0].branch, 'master');
  assert.equal(r.result.phases.find((p) => p.id === 'generate').status, 'done');
  const wfSpec = initWorkflowSpec(calls);
  assert.ok(wfSpec, '应执行生成工作流');
  assert.ok(wfSpec.args.includes('--transient-retries=3'), '生成阶段应启用连接中断重试');
  assert.ok(readTaskPrompt(path.join(argOf(wfSpec, 'dir'), INIT_WF_NAME)).includes(path.resolve(base)));
});

test('init-executor：非法 base 返回 bad-base', async () => {
  const exec = createInitExecutor({ logger: null, fetchRepos: fakeFetchRepos });
  const r = await exec({ task: { init: { base: path.join(os.tmpdir(), 'df-missing-' + Date.now()) } }, job: { jobId: 'j' }, runner: {} });
  assert.equal(r.ok, false);
  assert.equal(r.error, 'bad-base');
});
