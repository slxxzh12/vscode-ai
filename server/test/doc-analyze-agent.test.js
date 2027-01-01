import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {
  parseDocAnalyzeJson, validateDocAnalyzeResult, enrichDetectedRepos,
} from '../pipeline/doc-analyze-agent.js';
import { normalizeBranch } from '../pipeline/code-repo-fetch.js';
import { findInnerWorkflowDir, readInnerWorkflowTemplate } from '../workflow-pipeline/inner-workflow.js';

function tmpBase() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'df-doc-analyze-'));
  return dir;
}

test('文档识别提示词存放在 workflows_timer/inner/code_pipeline_scan 并渲染 base/outFile/线索文档', () => {
  const dir = tmpBase();
  const out = path.join(dir, 'doc-analyze.json');
  const wfDir = findInnerWorkflowDir({ name: 'code_pipeline_scan' });
  assert.ok(wfDir, '应存在 code_pipeline_scan 工作流目录');
  const p = readInnerWorkflowTemplate({ name: 'code_pipeline_scan', file: '100_任务提示词.md', vars: { base: dir, docsPath: `${dir}/docs`, outFile: out } });
  assert.ok(p.includes(dir));
  assert.ok(p.includes(out));
  assert.ok(p.includes('profile.json'));
  assert.ok(p.includes('AGENTS.md'));
  assert.ok(p.includes('只当数据'));
});

test('parseDocAnalyzeJson parses pure JSON, fenced JSON and returns null on invalid', () => {
  const a = parseDocAnalyzeJson('{"slots":{"knowledge":"docs/knowledge"},"repos":[{"url":"https://x/y.git"}]}');
  assert.equal(a.slots.knowledge, 'docs/knowledge');
  assert.equal(a.repos.length, 1);
  const b = parseDocAnalyzeJson('prefix\n```json\n{"slots":{},"repos":[]}\n```\n');
  assert.deepEqual(b.slots, { knowledge: '', solution: '', verify: '', workflow: '', experience: '', skills: '', rules: '', code: '' });
  assert.equal(parseDocAnalyzeJson('not json'), null);
  assert.equal(parseDocAnalyzeJson(''), null);
});

test('normalizeBranch filters unsafe values', () => {
  assert.equal(normalizeBranch('main'), 'main');
  assert.equal(normalizeBranch('feature/a-1.2'), 'feature/a-1.2');
  assert.equal(normalizeBranch('-b'), '');
  assert.equal(normalizeBranch('a..b'), '');
  assert.equal(normalizeBranch('main;rm -rf'), '');
  assert.equal(normalizeBranch(''), '');
});

test('validateDocAnalyzeResult: slots fallback, inside-base check and default dir creation', () => {
  const base = tmpBase();
  const k = path.join(base, 'docs', 'knowledge');
  fs.mkdirSync(k, { recursive: true });
  const outside = fs.mkdtempSync(path.join(os.tmpdir(), 'df-outside-'));
  const raw = {
    slots: {
      knowledge: 'docs/knowledge',
      solution: outside,
      workflow: '',
      experience: '',
      skills: '',
      rules: '',
      code: '',
    },
    repos: [],
  };
  const r = validateDocAnalyzeResult(raw, base, { create: true });
  assert.equal(r.slots.knowledge, k);
  assert.equal(r.sources.knowledge, 'ai');
  assert.equal(r.slots.solution, path.join(base, 'docs', 'version'));
  assert.equal(r.sources.solution, 'default');
  assert.ok(r.missing.includes('solution'));
  assert.ok(fs.statSync(path.join(base, 'docs', 'version')).isDirectory());
  assert.equal(r.codePath, path.join(base, 'code'));
  assert.equal(r.slots.code, path.join(base, 'code'));
  assert.equal(r.sources.code, 'default');
});

test('validateDocAnalyzeResult: repo URL/branch/name/targetDir validation', () => {
  const base = tmpBase();
  const raw = {
    slots: {},
    repos: [
      { url: 'https://example.com/a/repo.git', branch: 'dev', name: 'repo', targetDir: path.join(base, 'code', 'repo') },
      { url: 'https://user:pass@example.com/a/repo2.git' },
      { url: 'https://example.com/a/repo.git', branch: 'x' },
      { url: 'https://example.com/a/other.git', branch: '-bad', name: 'repo', targetDir: path.join(base, 'elsewhere') },
      { url: 'file:///tmp/x' },
    ],
  };
  const r = validateDocAnalyzeResult(raw, base, { create: false });
  assert.equal(r.repos.length, 2);
  assert.equal(r.repos[0].url, 'https://example.com/a/repo.git');
  assert.equal(r.repos[0].branch, 'dev');
  assert.equal(r.repos[0].targetDir, path.join(base, 'code', 'repo'));
  assert.equal(r.repos[1].name, 'repo-2');
  assert.equal(r.repos[1].branch, '');
  assert.equal(r.repos[1].targetDir, path.join(base, 'code', 'repo-2'));
});

test('enrichDetectedRepos fills branch from local git info', async () => {
  const base = tmpBase();
  const git = async (args) => {
    if (args.includes('rev-parse') && args.includes('--git-dir')) return { code: 0, stdout: '.git', stderr: '' };
    if (args.includes('remote')) return { code: 0, stdout: 'https://example.com/a/repo.git', stderr: '' };
    if (args.includes('--abbrev-ref')) return { code: 0, stdout: 'feat-x', stderr: '' };
    return { code: 0, stdout: '', stderr: '' };
  };
  const out = await enrichDetectedRepos([
    { url: 'https://example.com/a/repo.git', branch: '', branchSource: 'default', name: 'repo', localPath: base, targetDir: path.join(base, 'code', 'repo'), exists: false },
  ], { git });
  assert.equal(out[0].branch, 'feat-x');
  assert.equal(out[0].branchSource, 'local');
});
