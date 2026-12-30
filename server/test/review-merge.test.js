import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createReviewMergeStore, normalizeRule } from '../review-merge/store.js';
import { parseRepoRemote } from '../review-merge/remote.js';
import { createReviewMergeScanner, prepareReviewWorkflow, findReviewWorkflowDir, buildFixTaskPrompt } from '../review-merge/scan.js';

function tmp(prefix = 'df-rm-') {
  return fs.mkdtempSync(path.join(os.tmpdir(), prefix));
}

test('review-merge store：规则默认值、保存、重复校验与删除', () => {
  const dir = tmp();
  const store = createReviewMergeStore({ dir });
  const repoDir = path.join(dir, 'repo');
  fs.mkdirSync(repoDir, { recursive: true });
  const r = store.saveRule({ repoDir, branch: 'master', reviewAgent: 'claude', fixAgent: 'nga' });
  assert.ok(r.rule && r.rule.id);
  assert.equal(r.rule.enabled, true);
  assert.equal(r.rule.pollSec, 60);
  assert.deepEqual(r.rule.checks, { comments: true, conflict: true, review: true });
  assert.equal(r.rule.reviewAgent, 'claude');
  assert.equal(r.rule.fixAgent, 'nga');
  const dup = store.saveRule({ repoDir, branch: 'master' });
  assert.equal(dup.error, 'duplicate-rule');
  const saved = store.saveRule({ id: r.rule.id, repoDir, branch: 'release', enabled: false, pollSec: 5, checks: { review: false } });
  assert.equal(saved.rule.branch, 'release');
  assert.equal(saved.rule.enabled, false);
  assert.equal(saved.rule.pollSec, 10);
  assert.deepEqual(saved.rule.checks, { comments: true, conflict: true, review: false });
  assert.equal(store.listRules().length, 1);
  assert.equal(store.removeRule(r.rule.id).ok, true);
  assert.equal(store.listRules().length, 0);
});

test('review-merge store：normalizeRule 空分支回退 master、未知字段忽略', () => {
  const n = normalizeRule({ repoDir: 'repo', branch: '  ' }, { now: 123 });
  assert.equal(n.branch, 'master');
  assert.equal(n.createdAt, 123);
  assert.equal(n.updatedAt, 123);
});

test('parseRepoRemote：解析 GitHub/Gitee/GitLab 的 https 与 ssh 地址', () => {
  assert.deepEqual(parseRepoRemote('https://gitee.com/owner/repo.git'), {
    provider: 'gitee', host: 'gitee.com', protocol: 'https:', owner: 'owner', repo: 'repo', repoPath: 'owner/repo', url: 'https://gitee.com/owner/repo.git',
  });
  assert.deepEqual(parseRepoRemote('git@github.com:owner/repo.git'), {
    provider: 'github', host: 'github.com', protocol: 'https:', owner: 'owner', repo: 'repo', repoPath: 'owner/repo', url: 'git@github.com:owner/repo.git',
  });
  const gl = parseRepoRemote('ssh://git@gitlab.example.com/group/sub/repo.git');
  assert.equal(gl.provider, 'gitlab');
  assert.equal(gl.repoPath, 'group/sub/repo');
  assert.equal(gl.repo, 'repo');
  assert.throws(() => parseRepoRemote('https://example.com/a/b'), /unsupported/);
});

test('prepareReviewWorkflow：复制工作流并把上下文前置到首个提示词', () => {
  const root = tmp();
  const src = path.join(root, 'src-wf');
  fs.mkdirSync(src, { recursive: true });
  fs.writeFileSync(path.join(src, '200_审查.md'), '# 审查\n', 'utf8');
  fs.writeFileSync(path.join(src, '100_范围.md'), '# 范围\n', 'utf8');
  const aiRoot = path.join(root, 'ai');
  const wf = prepareReviewWorkflow({ workflowDir: src, aiWorkflowRoot: aiRoot, contextText: '## 上下文\n', now: 1000 });
  assert.ok(wf.dir && fs.existsSync(wf.dir));
  const first = fs.readFileSync(path.join(wf.dir, '100_范围.md'), 'utf8');
  assert.ok(first.startsWith('## 上下文'));
  assert.ok(first.includes('# 范围'));
  assert.equal(fs.readFileSync(path.join(wf.dir, '200_审查.md'), 'utf8'), '# 审查\n');
});

test('findReviewWorkflowDir：优先语言目录按 350_ 前缀匹配', () => {
  const root = tmp();
  const zh = path.join(root, 'workflows', 'zh-CN', '350_代码Review工作流');
  const en = path.join(root, 'workflows', 'en', '350_Code_Review_Workflow');
  fs.mkdirSync(zh, { recursive: true });
  fs.mkdirSync(en, { recursive: true });
  assert.equal(findReviewWorkflowDir({ workflowsDir: path.join(root, 'workflows'), language: 'zh-CN' }), zh);
  assert.equal(findReviewWorkflowDir({ workflowsDir: path.join(root, 'workflows'), language: 'en' }), en);
});

test('buildFixTaskPrompt：冲突与意见都生成带源/目标分支和修复说明的提示词', () => {
  const appDir = tmp();
  const rule = { repoDir: path.join(appDir, 'repo'), branch: 'master' };
  const item = { number: 8, title: 'Open PR', url: 'https://gitee.com/o/r/pulls/8', sourceBranch: 'feat/b', sourceSha: 'bbb' };
  const conflictPrompt = buildFixTaskPrompt({ appDir, rule, item, kind: 'conflict', comments: [], repoName: 'r' });
  assert.ok(conflictPrompt.includes('feat/b'));
  assert.ok(conflictPrompt.includes('master'));
  assert.ok(conflictPrompt.includes('冲突'));
  const commentPrompt = buildFixTaskPrompt({ appDir, rule, item, kind: 'review', comments: [{ id: 'c1', comment: '请修复', file: 'a.js', line: 3, author: 'u' }], repoName: 'r' });
  assert.ok(commentPrompt.includes('请修复'));
  assert.ok(commentPrompt.includes('a.js'));
});

test('review-merge 扫描：合并后 Review + 冲突/意见修复走不同 Agent，游标去重并按间隔跳过', async () => {
  const root = tmp();
  const repoDir = path.join(root, 'repo');
  fs.mkdirSync(repoDir, { recursive: true });
  const appDir = path.join(root, 'app');
  const wfDir = path.join(appDir, '.opencode', 'workflows', 'zh-CN', '350_代码Review工作流');
  fs.mkdirSync(wfDir, { recursive: true });
  fs.writeFileSync(path.join(wfDir, '100_范围.md'), '# 范围\n', 'utf8');
  fs.writeFileSync(path.join(wfDir, '200_审查.md'), '# 审查\n', 'utf8');

  const store = createReviewMergeStore({ dir: path.join(root, 'rm') });
  const saved = store.saveRule({ repoDir, branch: 'master', reviewAgent: 'claude', fixAgent: 'nga', pollSec: 10 });
  const rule = saved.rule;

  const calls = [];
  const createTaskFromInput = async ({ input }) => {
    calls.push(input);
    return { task: { id: `t_${calls.length}` } };
  };
  const scheduler = {
    store: { deleteTask() {} },
    engine: { manualRun: async (id) => ({ job: { jobId: `j_${id}` } }) },
  };
  const remote = { provider: 'gitee', host: 'gitee.com', protocol: 'https:', owner: 'o', repo: 'r', repoPath: 'o/r' };
  const fetchFn = async () => ({
    ok: true,
    json: async () => ([
      {
        number: 7, title: 'Merged PR', state: 'closed', merged_at: '2026-12-29T10:00:00Z',
        html_url: 'https://gitee.com/o/r/pulls/7', head: { ref: 'feat/a', sha: 'aaa' }, base: { ref: 'master' },
      },
      {
        number: 8, title: 'Open PR', state: 'open', merged_at: null, mergeable: false,
        html_url: 'https://gitee.com/o/r/pulls/8', head: { ref: 'feat/b', sha: 'bbb' }, base: { ref: 'master' },
      },
    ]),
  });
  let clock = 1_000_000;
  const scanner = createReviewMergeScanner({
    store, scheduler, appDir,
    workflowsDir: path.join(appDir, '.opencode', 'workflows'),
    aiWorkflowRoot: path.join(root, 'ai-wf'),
    reviewerRoot: appDir,
    fetchFn,
    now: () => clock,
    language: 'zh-CN',
    resolveRemote: async () => ({ remote }),
    listComments: async ({ mergeUrl }) => ({
      items: mergeUrl.endsWith('/8') ? [{ id: 'c1', comment: '请修复', file: 'a.js', line: 3, author: 'u' }] : [],
    }),
    createTaskFromInput,
  });

  const r1 = await scanner.scanAll({ force: true });
  assert.equal(r1.results[0].scheduled, 3);
  assert.equal(calls.length, 3);
  const reviewTask = calls.find((x) => x.uniqueKey.endsWith(':7'));
  const conflictTask = calls.find((x) => x.uniqueKey.includes(':conflict:'));
  const commentTask = calls.find((x) => x.uniqueKey.startsWith('reviewmerge:review:') && x.uniqueKey.includes(':8:'));
  assert.ok(reviewTask && conflictTask && commentTask);
  assert.equal(reviewTask.agentId, 'claude');
  assert.equal(conflictTask.agentId, 'nga');
  assert.equal(commentTask.agentId, 'nga');
  assert.ok(reviewTask.ai.workflowDir && fs.existsSync(reviewTask.ai.workflowDir));
  const firstPrompt = fs.readFileSync(path.join(reviewTask.ai.workflowDir, '100_范围.md'), 'utf8');
  assert.ok(firstPrompt.includes(repoDir), '审查上下文应包含代码仓目录');
  assert.ok(firstPrompt.includes('#7'), '审查上下文应包含合并请求引用');
  assert.ok(conflictTask.ai.prompt.includes('feat/b'));
  assert.ok(commentTask.ai.prompt.includes('请修复'));

  const st = store.readState(rule.id);
  assert.equal(st.records.length, 3);
  assert.ok(st.seenMerged.includes('gitee:7'));

  // 相同数据再次强制扫描：已处理记录与意见都不重复触发
  const r2 = await scanner.scanAll({ force: true });
  assert.equal(r2.results[0].scheduled, 0);
  assert.equal(calls.length, 3);

  // 未到轮询间隔时跳过，到间隔后才扫描
  clock += 1000;
  const r3 = await scanner.scanAll({ force: false });
  assert.equal(r3.results[0].skipped, true);
  assert.equal(r3.results[0].reason, 'interval');
  clock += 20_000;
  const r4 = await scanner.scanAll({ force: false });
  assert.equal(r4.results[0].scheduled, 0);
});
