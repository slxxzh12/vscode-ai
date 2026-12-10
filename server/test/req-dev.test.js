import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createReqDev, loadReqSteps } from '../pipeline/req-dev.js';

function makeSeed() {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'df-req-'));
  const wf = path.join(root, '000_需求工作流');
  fs.mkdirSync(wf, { recursive: true });
  fs.writeFileSync(path.join(wf, '100_基础环境检查.md'), 'ENV');
  fs.writeFileSync(path.join(wf, '200_需求拆解.md'), 'SPLIT');
  fs.writeFileSync(path.join(wf, 'agents.json'), JSON.stringify({ '基础环境检查': 'document', '需求拆解': 'doc_reviewer' }));
  return root;
}

test('loadReqSteps：按前缀顺序读取步骤与 agents.json 中的 agent', () => {
  const steps = loadReqSteps(makeSeed(), '需求工作流');
  assert.deepEqual(steps.map((s) => s.label), ['基础环境检查', '需求拆解']);
  assert.equal(steps[0].agent, 'document');
  assert.equal(steps[1].agent, 'doc_reviewer');
});

test('reqDev.run：逐步调用、共享同一 session、每步切 agent', async () => {
  const seed = makeSeed();
  const specs = [];
  const runner = {
    run: async ({ spec, onData }) => {
      specs.push(spec);
      if (specs.length === 1) onData('{"sessionID":"ses_1"}');
      return { exitCode: 0 };
    },
  };
  const logDir = fs.mkdtempSync(path.join(os.tmpdir(), 'df-req-log-'));
  const dev = createReqDev({ workflowSeedDir: seed, runner, aiBin: 'opencode' });
  const state = await dev.run({ requirement: '做个功能', cwd: logDir, logDir, workflowLabel: '需求工作流' });
  assert.equal(state.status, 'success');
  assert.equal(specs.length, 2);
  assert.ok(specs[0].args.includes('--agent') && specs[0].args.includes('document'));
  assert.equal(specs[0].args.includes('--session'), false);
  assert.ok(specs[1].args.includes('--agent') && specs[1].args.includes('doc_reviewer'));
  assert.ok(specs[1].args.includes('--session') && specs[1].args.includes('ses_1'));
  assert.equal(state.sessionId, 'ses_1');
});

test('reqDev.run：某步失败即中止', async () => {
  const seed = makeSeed();
  let calls = 0;
  const runner = { run: async () => { calls += 1; return { exitCode: 1 }; } };
  const logDir = fs.mkdtempSync(path.join(os.tmpdir(), 'df-req-log-'));
  const dev = createReqDev({ workflowSeedDir: seed, runner, aiBin: 'opencode' });
  const state = await dev.run({ requirement: 'x', cwd: logDir, logDir, workflowLabel: '需求工作流' });
  assert.equal(state.status, 'failed');
  assert.equal(calls, 1);
});
