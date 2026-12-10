import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createUsDev } from '../pipeline/us-dev.js';

function tmpRoot() {
  return fs.mkdtempSync(path.join(os.tmpdir(), 'df-us-gate-'));
}

function setup() {
  const root = tmpRoot();
  const solution = path.join(root, 'solution');
  const code = path.join(root, 'code');
  fs.mkdirSync(solution, { recursive: true });
  fs.mkdirSync(code, { recursive: true });
  fs.writeFileSync(path.join(root, 'template.md'), 'US={{us}}');
  const dir = path.join(root, 'pipeline');
  fs.mkdirSync(dir, { recursive: true });
  fs.writeFileSync(path.join(dir, 'config.json'), JSON.stringify({ autoDev: true, gateCheck: true }));
  fs.writeFileSync(path.join(dir, 'us-state.json'), JSON.stringify({
    solutionDir: solution, baseline: ['US000001-2021-A'], items: {},
  }));
  fs.mkdirSync(path.join(solution, 'US000001-2021-A'));
  return { root, solution, code, dir };
}

const docsState = (f) => () => ({
  solution: { selected: true, path: f.solution },
  code: { selected: true, path: f.code },
});

test('us-dev 门禁：不合格不执行，写失败报告并提交', async () => {
  const f = setup();
  const us = 'US000002-2022-B';
  fs.mkdirSync(path.join(f.solution, us));
  let ran = 0;
  const commits = [];
  const dev = createUsDev({
    dir: f.dir,
    templateFile: path.join(f.root, 'template.md'),
    docsState: docsState(f),
    git: { getGitUserName: async () => 'zhangsan' },
    requireGate: true,
    validatePregate: async () => ({
      ok: false,
      reason: 'gate_skills_missing:plan-eng-review',
      marker: { appliedSkills: [{ skill: 'brainstorming', status: 'pass' }] },
      details: { requiredSkills: ['brainstorming', 'plan-ceo-review', 'plan-eng-review'], planHashExpected: 'h', planHashComputed: 'h' },
    }),
    commitGateReport: async (dir, usArg, opts) => { commits.push({ dir, us: usArg, opts }); return { ok: true }; },
    runOne: async () => { ran++; throw new Error('should not run'); },
  });
  const r = await dev({ logDir: path.join(f.root, 'run'), runId: 'g1', docResults: [] });

  assert.equal(ran, 0);
  assert.equal(r.failed, 1);
  const state = JSON.parse(fs.readFileSync(path.join(f.dir, 'us-state.json'), 'utf8'));
  assert.equal(state.items[us].status, 'failed');
  assert.equal(state.items[us].error, 'doc-gate:gate_skills_missing:plan-eng-review');
  assert.equal(state.items[us].gateBlocked, true);

  const reportPath = path.join(f.solution, us, 'doc-gate-failed.json');
  assert.ok(fs.existsSync(reportPath));
  const report = JSON.parse(fs.readFileSync(reportPath, 'utf8'));
  assert.equal(report.reason, 'gate_skills_missing:plan-eng-review');
  assert.deepEqual(report.requiredSkills, ['brainstorming', 'plan-ceo-review', 'plan-eng-review']);
  assert.equal(commits.length, 1);
  assert.equal(commits[0].us, us);
});

test('us-dev 门禁：报告内容不变时不重复重写/提交', async () => {
  const f = setup();
  const us = 'US000002-2022-B';
  fs.mkdirSync(path.join(f.solution, us));
  const commits = [];
  const fail = async () => ({
    ok: false, reason: 'gate_missing', marker: null, details: null,
  });
  const make = () => createUsDev({
    dir: f.dir,
    templateFile: path.join(f.root, 'template.md'),
    docsState: docsState(f),
    git: { getGitUserName: async () => 'zhangsan' },
    requireGate: true,
    validatePregate: fail,
    commitGateReport: async (_dir, usArg) => { commits.push(usArg); return { ok: true }; },
    runOne: async () => { throw new Error('should not run'); },
  });

  await make()({ logDir: path.join(f.root, 'run'), runId: 'g2a', docResults: [] });
  assert.equal(commits.length, 1);

  // 手工把该方案重新置为 pending，模拟再次扫描
  const stateFile = path.join(f.dir, 'us-state.json');
  const state = JSON.parse(fs.readFileSync(stateFile, 'utf8'));
  state.items[us].status = 'pending';
  fs.writeFileSync(stateFile, JSON.stringify(state));

  await make()({ logDir: path.join(f.root, 'run'), runId: 'g2b', docResults: [] });
  assert.equal(commits.length, 1); // 内容未变 → 不再提交
});

test('us-dev 门禁：合格方案正常执行', async () => {
  const f = setup();
  const us = 'US000002-2022-B';
  fs.mkdirSync(path.join(f.solution, us));
  const seen = [];
  const dev = createUsDev({
    dir: f.dir,
    templateFile: path.join(f.root, 'template.md'),
    docsState: docsState(f),
    git: { getGitUserName: async () => 'zhangsan' },
    requireGate: true,
    validatePregate: async () => ({ ok: true, reason: '', marker: {}, details: {} }),
    commitGateReport: async () => { throw new Error('should not commit'); },
    runOne: async ({ us: u }) => { seen.push(u); return { us: u, status: 'success', branch: 'feature/zhangsan', commit: 'c' }; },
  });
  const r = await dev({ logDir: path.join(f.root, 'run'), runId: 'g3', docResults: [] });
  assert.deepEqual(seen, [us]);
  assert.equal(r.failed, 0);
});

test('us-dev 门禁：单个被拦不影响其余方案执行', async () => {
  const f = setup();
  const blocked = 'US000002-2022-B';
  const ok = 'US000003-2023-C';
  fs.mkdirSync(path.join(f.solution, blocked));
  fs.mkdirSync(path.join(f.solution, ok));
  const seen = [];
  const dev = createUsDev({
    dir: f.dir,
    templateFile: path.join(f.root, 'template.md'),
    docsState: docsState(f),
    git: { getGitUserName: async () => 'zhangsan' },
    requireGate: true,
    validatePregate: async (usDir) => (usDir.endsWith(blocked)
      ? { ok: false, reason: 'gate_missing', marker: null, details: null }
      : { ok: true, reason: '', marker: {}, details: {} }),
    commitGateReport: async () => ({ ok: true }),
    runOne: async ({ us: u }) => { seen.push(u); return { us: u, status: 'success', branch: 'feature/zhangsan', commit: 'c' }; },
  });
  const r = await dev({ logDir: path.join(f.root, 'run'), runId: 'g4', docResults: [] });
  assert.deepEqual(seen, [ok]);
  assert.equal(r.failed, 1);
});
