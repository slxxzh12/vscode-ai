import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createCodegenExecutor } from '../workflow-pipeline/executor.js';
import { createStateStore } from '../workflow-pipeline/state.js';

async function runWith(folderMeta, codegenAgent, resolveAgent = null, aiBin = undefined) {
  const docs = fs.mkdtempSync(path.join(os.tmpdir(), 'exa-docs-'));
  const code = fs.mkdtempSync(path.join(os.tmpdir(), 'exa-code-'));
  const us = 'US000099-20260101-a';
  fs.mkdirSync(path.join(docs, us), { recursive: true });
  const parent = fs.mkdtempSync(path.join(os.tmpdir(), 'exa-sub-'));
  const subtaskDir = path.join(parent, '20261214_120000_abcdef');
  fs.mkdirSync(subtaskDir, { recursive: true });
  if (folderMeta) fs.writeFileSync(path.join(subtaskDir, '.workflow.json'), JSON.stringify(folderMeta));
  const file = path.join(docs, 'state.json');
  const state = createStateStore({ file });
  state.write({ solutionDir: docs, baseline: [], revs: {}, items: {} });
  let captured = null;
  const exec = createCodegenExecutor({
    extractCommands: () => ({ commands: { test: 'echo test', build: 'echo build', package: '' } }),
    runCommand: async () => ({ ok: true, exitCode: 0, stdout: '', stderr: '' }),
    appDir: path.resolve('.'), workflowsDir: path.join(docs, 'workflows'), stateFor: () => state,
    resolveBranchUser: () => 'u', now: () => 1, docAuthorOf: async () => ({ name: 'a', email: 'a@x' }),
    validatePregate: async () => ({ ok: true }),
    git: {
      prepareUserWorktree: async (_cwd, args) => ({ workBranch: `feature/${args.user}` }),
      commitAll: async () => ({ commit: 'c' }),
      pushToUserBranch: async () => ({ ok: true, target: 'feature/u' }),
    },
    merge: async () => ({ ok: true, merged: true, provider: 'gitee' }),
    ...(resolveAgent ? { resolveAgent } : {}),
  });
  const r = await exec({
    task: { codegen: { id: 'repo_x', us, docsDir: docs, codeDir: code, base: 'master', autoMerge: true, gateCheck: false, agent: codegenAgent, subtaskDir } },
    job: { jobId: 'j_agent' },
    runner: { run: async (o) => { captured = o.spec; return { exitCode: 0 }; } },
    logPath: path.join(docs, 'ai.log'), remaining: () => 60000,
    ...(aiBin !== undefined ? { aiBin } : {}),
  });
  assert.equal(r.ok, true);
  return { arg: captured.args.find((a) => a.startsWith('--agent-args=')) || '', env: captured.env };
}

test('codegen 流水线配置的 agent 覆盖工作流文件夹 .workflow.json 的 agent', async () => {
  const { arg } = await runWith({ agent: 'gitee_developer' }, 'developer');
  assert.equal(arg, '--agent-args=run --agent developer {prompt}');
});

test('codegen 流水线未配置 agent 时使用工作流文件夹 .workflow.json 的 agent', async () => {
  const { arg } = await runWith({ agent: 'gitee_developer' }, '');
  assert.equal(arg, '--agent-args=run --agent gitee_developer {prompt}');
});

test('codegen 工作流文件夹未配置 agent 时沿用流水线配置（默认 developer）', async () => {
  const withEmpty = await runWith({}, 'developer');
  assert.equal(withEmpty.arg, '--agent-args=run --agent developer {prompt}');
  const noFile = await runWith(null, 'developer');
  assert.equal(noFile.arg, '--agent-args=run --agent developer {prompt}');
});

test('codegen 默认 agent 为 claudecode/codeagentcli 时使用 -p 模板并标记 claude family', async () => {
  const claude = { id: 'claudecode', cmd: 'claudecode', resume: 'claude', runArgs: '' };
  const r = await runWith({ agent: 'developer' }, 'developer', () => claude, 'claudecode');
  assert.equal(r.arg, '--agent-args=-p {prompt}');
  assert.equal(r.env.DEVFLOW_CODEGEN_AGENT, 'claudecode');
  assert.equal(r.env.DEVFLOW_CODEGEN_AGENT_FAMILY, 'claude');
});

