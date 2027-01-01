import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {
  createDocAnalyzeExecutor, findDocScanWorkflowDir, prepareDocScanWorkflow, DOC_SCAN_WF_NAME,
} from '../workflow-pipeline/doc-analyze-executor.js';
import { taskTempWorkflowRoot } from '../workflow-local.js';

function tmp(prefix = 'df-docscan-') {
  return fs.mkdtempSync(path.join(os.tmpdir(), prefix));
}

function makeWorkflow(root, sub = 'inner') {
  const dir = path.join(root, 'workflows_timer', sub, DOC_SCAN_WF_NAME);
  fs.mkdirSync(dir, { recursive: true });
  fs.writeFileSync(path.join(dir, '100_任务提示词.md'), '# task {{base}} {{outFile}}\n', 'utf8');
  fs.writeFileSync(path.join(dir, '200_分析目录与文档.md'), 'analyze {{base}} docs={{docsPath}}\n', 'utf8');
  fs.writeFileSync(path.join(dir, '300_输出JSON.md'), 'write {{outFile}}\n', 'utf8');
  return dir;
}

test('taskTempWorkflowRoot：路径带扫描标题与临时数字，同毫秒也不冲突', () => {
  const base = tmp();
  const now = 1767225600123;
  const a = taskTempWorkflowRoot(base, '文档目录识别', now);
  const b = taskTempWorkflowRoot(base, '文档目录识别', now);
  assert.ok(a.startsWith(path.join(base, '.opencode', 'workflows_temp')));
  assert.match(path.basename(a), /^文档目录识别_\d{17}[0-9a-f]{4}$/);
  assert.notEqual(a, b, '并发/同毫秒调用必须生成不同目录');
  const c = taskTempWorkflowRoot(base, 'a:b\\c', now);
  assert.match(path.basename(c), /^a_b_c_\d{17}[0-9a-f]{4}$/);
});

test('findDocScanWorkflowDir prefers workflowsDir/inner/code_pipeline_scan and falls back to seed', () => {
  const dir = tmp();
  const inner = makeWorkflow(dir);
  const hit = findDocScanWorkflowDir({ workflowsDir: path.join(dir, 'workflows_timer') });
  assert.equal(hit, inner);
  const legacyDir = tmp();
  const legacy = makeWorkflow(legacyDir, '');
  const legacyHit = findDocScanWorkflowDir({ workflowsDir: path.join(legacyDir, 'workflows_timer') });
  assert.equal(legacyHit, legacy);
  const fallback = findDocScanWorkflowDir({ workflowsDir: '' });
  assert.ok(fallback.endsWith(path.join('inner', DOC_SCAN_WF_NAME)));
});

test('prepareDocScanWorkflow copies steps and renders placeholders', () => {
  const dir = tmp();
  const src = makeWorkflow(dir);
  const base = path.join(dir, 'base');
  fs.mkdirSync(base, { recursive: true });
  const outFile = path.join(dir, 'out', 'doc-analyze.json');
  const wf = prepareDocScanWorkflow({ sourceDir: src, destRoot: path.join(dir, 'scratch'), base, docsDir: 'docs', outFile });
  const p100 = fs.readFileSync(path.join(wf.dir, '100_任务提示词.md'), 'utf8');
  const p200 = fs.readFileSync(path.join(wf.dir, '200_分析目录与文档.md'), 'utf8');
  const p300 = fs.readFileSync(path.join(wf.dir, '300_输出JSON.md'), 'utf8');
  assert.ok(p100.includes(base) && p100.includes(outFile));
  assert.ok(p200.includes(base) && !p200.includes('{{docsPath}}'));
  assert.ok(p300.includes(outFile) && !p300.includes('{{outFile}}'));
});

test('detect: runs workflow via runner, validates JSON output and falls back missing slots', async () => {
  const dir = tmp();
  makeWorkflow(dir);
  const base = path.join(dir, 'base');
  fs.mkdirSync(path.join(base, 'docs', 'knowledge'), { recursive: true });
  const outputDir = path.join(dir, 'out');
  fs.mkdirSync(outputDir, { recursive: true });
  const outFile = path.join(base, '.devflow-doc-analyze-j_test.json');
  const seen = {};
  const runner = {
    run: async ({ spec, runId }) => {
      seen.spec = spec;
      seen.runId = runId;
      fs.writeFileSync(outFile, JSON.stringify({
        slots: { knowledge: 'docs/knowledge', solution: null, workflow: null, experience: null, skills: null, rules: null, code: null },
        repos: [{ url: 'https://example.com/a/repo.git', branch: 'dev', name: 'repo' }],
      }), 'utf8');
      return { exitCode: 0, stdout: '', timedOut: false };
    },
  };
  const exec = createDocAnalyzeExecutor({
    logger: null,
    workflowsDir: path.join(dir, 'workflows_timer'),
    resolveAgent: () => ({ cmd: 'opencode' }),
  });
  const r = await exec({
    task: { docscan: { base, mode: 'detect' } },
    job: { jobId: 'j_test' }, runner, ctx: { outputDir }, logPath: path.join(dir, 'logs', 'x.log'),
    remaining: () => 1000,
  });
  assert.equal(r.ok, true);
  assert.equal(r.result.ok, true);
  assert.equal(r.result.slots.knowledge, path.join(base, 'docs', 'knowledge'));
  assert.equal(r.result.sources.knowledge, 'ai');
  assert.equal(r.result.sources.solution, 'default');
  assert.ok(fs.statSync(path.join(base, 'docs', 'version')).isDirectory());
  assert.equal(r.result.codePath, path.join(base, 'code'));
  assert.equal(r.result.repos.length, 1);
  assert.equal(r.result.repos[0].branch, 'dev');
  const wfParent = path.dirname(path.resolve(r.result.workflowPath));
  assert.equal(path.basename(path.resolve(r.result.workflowPath)), DOC_SCAN_WF_NAME);
  assert.ok(wfParent.startsWith(path.join(base, '.opencode', 'workflows_temp')));
  assert.match(path.basename(wfParent), new RegExp(`^${DOC_SCAN_WF_NAME}_\\d{17}[0-9a-f]{4}$`));
  assert.ok(seen.spec.args.includes(`--dir=${wfParent}`));
  assert.ok(seen.spec.args.includes(`--workflow=${DOC_SCAN_WF_NAME}`));
  assert.equal(fs.existsSync(outFile), false, 'temp output file should be removed after reading');
  const resultFile = path.join(base, 'doc-analyze.json');
  assert.equal(r.result.resultFile, resultFile);
  assert.equal(fs.existsSync(resultFile), true, 'doc-analyze.json should be persisted in docs repo');
  const persisted = JSON.parse(fs.readFileSync(resultFile, 'utf8'));
  assert.equal(persisted.slots.knowledge, path.join(base, 'docs', 'knowledge'));
  assert.equal(persisted.repos.length, 1);
});

test('detect: 通过 agentRegistry 发现会话并写入 <jobId>.session 与结果 agentSessionId', async () => {
  const dir = tmp();
  makeWorkflow(dir);
  const base = path.join(dir, 'base');
  fs.mkdirSync(path.join(base, 'docs', 'knowledge'), { recursive: true });
  const outputDir = path.join(dir, 'out');
  const outFile = path.join(base, '.devflow-doc-analyze-j_disc.json');
  const logPath = path.join(dir, 'logs', 'j_disc.log');
  const runner = {
    run: async () => {
      fs.writeFileSync(outFile, JSON.stringify({
        slots: { knowledge: 'docs/knowledge' },
        repos: [],
      }), 'utf8');
      return { exitCode: 0, stdout: '', timedOut: false };
    },
  };
  const attached = [];
  const agentRegistry = {
    recordLaunch() {},
    attachSession: (jobId, sid) => attached.push({ jobId, sid }),
  };
  const exec = createDocAnalyzeExecutor({
    logger: null,
    workflowsDir: path.join(dir, 'workflows_timer'),
    resolveAgent: () => ({ id: 'nga', cmd: 'nga' }),
    agentRegistry,
    discover: async () => 'ses_doc_1',
  });
  const r = await exec({
    task: { docscan: { base, mode: 'detect' } },
    job: { jobId: 'j_disc' }, runner, ctx: { outputDir }, logPath,
    remaining: () => 1000,
  });
  assert.equal(r.ok, true);
  assert.equal(r.result.agentSessionId, 'ses_doc_1');
  assert.equal(fs.readFileSync(path.join(dir, 'logs', 'j_disc.session'), 'utf8'), 'ses_doc_1');
  assert.deepEqual(attached[0], { jobId: 'j_disc', sid: 'ses_doc_1' });
});

test('detect: missing JSON output fails with bad-json and creates no default dirs', async () => {
  const dir = tmp();
  makeWorkflow(dir);
  const base = path.join(dir, 'base');
  fs.mkdirSync(base, { recursive: true });
  const outputDir = path.join(dir, 'out');
  const runner = { run: async () => ({ exitCode: 0, stdout: 'no json here', timedOut: false }) };
  const exec = createDocAnalyzeExecutor({ logger: null, workflowsDir: path.join(dir, 'workflows_timer') });
  const r = await exec({ task: { docscan: { base, mode: 'detect' } }, job: { jobId: 'j2' }, runner, ctx: { outputDir } });
  assert.equal(r.ok, false);
  assert.equal(r.error, 'bad-json');
  assert.equal(fs.existsSync(path.join(base, 'docs')), false);
  assert.equal(fs.existsSync(path.join(base, 'doc-analyze.json')), false);
});

test('apply: clones via applyRepos, updates AGENTS.md layout with relative paths', async () => {
  const base = tmp('df-docscan-apply-');
  fs.mkdirSync(path.join(base, 'docs', 'knowledge'), { recursive: true });
  let captured = null;
  const applyRepos = async (b, repos) => {
    captured = { b, repos };
    return {
      ok: true,
      codeDir: path.join(b, 'code'),
      results: [{ url: repos[0].url, name: 'repo', branch: 'main', path: path.join(b, 'code', 'repo'), action: 'cloned', reason: null, error: null }],
    };
  };
  const exec = createDocAnalyzeExecutor({ logger: null, applyRepos });
  const slots = {
    knowledge: path.join(base, 'docs', 'knowledge'),
    code: path.join(base, 'code'),
  };
  const r = await exec({
    task: { docscan: { base, mode: 'apply', repos: [{ url: 'https://example.com/a/repo.git', branch: 'main' }], slots } },
    job: { jobId: 'ja' }, runner: { run: async () => ({ exitCode: 0 }) },
  });
  assert.equal(r.ok, true);
  assert.equal(r.result.ok, true);
  assert.equal(r.result.agentsMd.updated, true);
  assert.equal(captured.repos.length, 1);
  const text = fs.readFileSync(path.join(base, 'AGENTS.md'), 'utf8');
  assert.ok(text.includes('code/repo'));
  assert.ok(text.includes('main'));
  assert.ok(text.includes('docs/knowledge'));
  assert.equal(text.includes(base), false, 'AGENTS.md must not contain absolute base path');
});

test('apply: repo failures mark result failed but still update AGENTS.md', async () => {
  const base = tmp('df-docscan-apply2-');
  const applyRepos = async (b) => ({
    ok: true,
    codeDir: path.join(b, 'code'),
    results: [{ url: 'https://example.com/a/repo.git', name: 'repo', branch: null, path: path.join(b, 'code', 'repo'), action: 'failed', reason: null, error: 'clone-failed' }],
  });
  const exec = createDocAnalyzeExecutor({ logger: null, applyRepos });
  const r = await exec({ task: { docscan: { base, mode: 'apply', repos: [], slots: {} } }, job: { jobId: 'jb' }, runner: { run: async () => ({ exitCode: 0 }) } });
  assert.equal(r.ok, false);
  assert.equal(r.result.ok, false);
  assert.equal(r.result.errors.length, 1);
  assert.equal(r.result.agentsMd.updated, true);
});

test('audit: runs audit workflow via runner, returns report JSON and cleans temp file', async () => {
  const dir = tmp('df-docaudit-');
  const base = path.join(dir, 'base');
  const codePath = path.join(base, 'code');
  fs.mkdirSync(path.join(base, 'docs', 'knowledge'), { recursive: true });
  fs.mkdirSync(path.join(codePath, 'src', 'utils'), { recursive: true });
  fs.writeFileSync(path.join(codePath, 'src', 'utils', 'date.js'), 'export function fmt() {}\n', 'utf8');
  const outputDir = path.join(dir, 'out');
  fs.mkdirSync(outputDir, { recursive: true });
  const outFile = path.join(base, '.devflow-doc-audit-j_audit.json');
  let seenArgs = [];
  const runner = {
    run: async ({ spec }) => {
      seenArgs = spec.args;
      fs.writeFileSync(outFile, JSON.stringify({
        summary: 'docs need util update',
        docsIssues: [{ doc: 'docs/knowledge/a.md', issue: 'stale', suggestion: 'update' }],
        utils: [{ path: 'src/utils/date.js', purpose: 'date format' }],
        reuseGuidelines: ['prefer existing utils', 'extract shared code'],
        proposedChanges: [{ file: 'docs/knowledge/代码工具与复用规范.md', reason: 'record utils' }],
      }), 'utf8');
      return { exitCode: 0, stdout: '', timedOut: false };
    },
  };
  const exec = createDocAnalyzeExecutor({ logger: null, workflowsDir: '' });
  const r = await exec({
    task: { docscan: { base, mode: 'audit', codePath } },
    job: { jobId: 'j_audit' }, runner, ctx: { outputDir }, logPath: path.join(dir, 'logs', 'x.log'),
    remaining: () => 1000,
  });
  assert.equal(r.ok, true);
  assert.equal(r.result.report.summary, 'docs need util update');
  assert.equal(r.result.report.utils[0].path, 'src/utils/date.js');
  assert.equal(r.result.report.reuseGuidelines.length, 2);
  assert.ok(seenArgs.includes('--workflow=code_pipeline_audit'));
  assert.equal(fs.existsSync(outFile), false, 'temp audit output should be removed');
  const resultFile = path.join(base, 'doc-audit.json');
  assert.equal(r.result.resultFile, resultFile);
  assert.equal(fs.existsSync(resultFile), true, 'doc-audit.json should be persisted in docs repo');
  const persisted = JSON.parse(fs.readFileSync(resultFile, 'utf8'));
  assert.equal(persisted.summary, 'docs need util update');
  assert.equal(persisted.utils[0].path, 'src/utils/date.js');
});

test('audit-write: passes report file to workflow and returns updated files', async () => {
  const dir = tmp('df-docauditw-');
  const base = path.join(dir, 'base');
  const codePath = path.join(base, 'code');
  fs.mkdirSync(path.join(base, 'docs', 'knowledge'), { recursive: true });
  fs.mkdirSync(codePath, { recursive: true });
  const outputDir = path.join(dir, 'out');
  fs.mkdirSync(outputDir, { recursive: true });
  const outFile = path.join(base, '.devflow-doc-audit-j_write.json');
  const reportFile = path.join(base, '.devflow-doc-audit-report-j_write.json');
  let seenReport = null;
  let seenArgs = [];
  const runner = {
    run: async ({ spec }) => {
      seenArgs = spec.args;
      seenReport = JSON.parse(fs.readFileSync(reportFile, 'utf8'));
      fs.writeFileSync(outFile, JSON.stringify({ ok: true, summary: 'updated', updatedFiles: ['docs/knowledge/代码工具与复用规范.md'] }), 'utf8');
      return { exitCode: 0, stdout: '', timedOut: false };
    },
  };
  const report = {
    summary: 's', docsIssues: [], utils: [{ path: 'src/utils', purpose: 'helpers' }],
    reuseGuidelines: ['prefer utils'], proposedChanges: [],
  };
  const exec = createDocAnalyzeExecutor({ logger: null, workflowsDir: '' });
  const r = await exec({
    task: { docscan: { base, mode: 'audit-write', codePath, report } },
    job: { jobId: 'j_write' }, runner, ctx: { outputDir }, logPath: path.join(dir, 'logs', 'x.log'),
    remaining: () => 1000,
  });
  assert.equal(r.ok, true);
  assert.deepEqual(r.result.updatedFiles, ['docs/knowledge/代码工具与复用规范.md']);
  assert.equal(seenReport.summary, 's');
  assert.ok(seenArgs.includes('--workflow=code_pipeline_audit_write'));
  assert.equal(fs.existsSync(reportFile), false, 'temp report input should be removed');
  assert.equal(fs.existsSync(outFile), false);
  const resultFile = path.join(base, 'doc-audit-write.json');
  assert.equal(r.result.resultFile, resultFile);
  assert.equal(fs.existsSync(resultFile), true, 'doc-audit-write.json should be persisted in docs repo');
  const persisted = JSON.parse(fs.readFileSync(resultFile, 'utf8'));
  assert.equal(persisted.ok, true);
  assert.deepEqual(persisted.updatedFiles, ['docs/knowledge/代码工具与复用规范.md']);
});
