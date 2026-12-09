import fs from 'node:fs';
import path from 'node:path';
import { collectUsDocs, renderUsPrompt } from './us-prompt.js';
import { extractUsCommands } from './us-commands.js';
import {
  ACCEPT_DOC, parseAcceptance, buildVerifyReport, writeVerifyReport,
} from './us-verify.js';
import * as defaultGit from './us-git.js';
import { runCommand as defaultExec } from './us-exec.js';

const AI_TIMEOUT_MS = 30 * 60 * 1000;
const CMD_TIMEOUT_MS = 10 * 60 * 1000;

function commitSubject(us) {
  // us 可能是 US000001-...，也可能是 F0001-特性/US000001-...；统一取最后一段。
  const base = String(us).split(/[\\/]/).pop() || String(us);
  const code = (base.match(/US\d{6}/i) || [])[0]?.toUpperCase() || base;
  const title = base.replace(/^US\d{6}-(?:\d{8}|\d{4})-/i, '') || base;
  return { code, title };
}

export async function runOneUs({
  us, solutionDir, codeDir, user, logDir, runId,
  template, baseBranch = 'master', git = defaultGit, exec = defaultExec, runAi = null,
  now = Date.now, workflowSteps = [],
}) {
  fs.mkdirSync(logDir, { recursive: true });
  const item = {
    us, status: 'failed', branch: null, commit: null, error: null,
    logFiles: [], commands: {}, startedAt: now(), finishedAt: null,
  };

  const prepared = git.prepareWorkOnBase
    ? await git.prepareWorkOnBase(codeDir, { base: baseBranch })
    : await git.prepareUserBranch(codeDir, user);
  if (prepared.error) {
    item.error = prepared.error;
    item.finishedAt = now();
    return item;
  }
  // 在目标分支（base，默认 master）上工作；用户分支只作为提交后的推送目标。
  const workBranch = prepared.workBranch || baseBranch;
  item.branch = (git.branchFor ? git.branchFor(user) : '') || prepared.branch || '';

  const collected = collectUsDocs(path.join(solutionDir, us));
  const files = Object.fromEntries(collected.docs.map((d) => [d.rel, d.text]));
  const acceptance = parseAcceptance(files[ACCEPT_DOC] || '');
  const commands = extractUsCommands(files);
  if (commands.error) {
    item.error = commands.error;
    item.finishedAt = now();
    return item;
  }

  const prompt = renderUsPrompt(template, {
    us, branch: workBranch, base: baseBranch, cwd: codeDir, docs: collected.docs, commands,
  });
  let aiOk = false;
  if (runAi) {
    if (Array.isArray(workflowSteps) && workflowSteps.length) {
      // 代码逐步驱动：每个步骤单独一次 AI 调用（共享同一 session），模型无法跳过；
      // 任一步失败立即中止。提交/Push/合并等交付步骤随后由 shell 确定性执行。
      item.aiSteps = workflowSteps.map((s) => s.label);
      let sid = '';
      for (let i = 0; i < workflowSteps.length; i += 1) {
        const step = workflowSteps[i];
        const header = i === 0
          ? `${prompt}\n\n## 本步（${i + 1}/${workflowSteps.length}）：${step.label}\n${step.content}`
          : `## 本步（${i + 1}/${workflowSteps.length}）：${step.label}\n${step.content}\n\n（同一会话，承接上一步；US=${us}；cwd=${codeDir}；分支=${workBranch}）`;
        const logName = `ai-${String(i + 1).padStart(2, '0')}.log`;
        const ai = await runAi({ us, solutionDir, cwd: codeDir, prompt: header, logPath: path.join(logDir, logName), timeoutMs: AI_TIMEOUT_MS, sessionId: sid });
        item.logFiles.push(logName);
        sid = ai?.sessionId || sid;
        if (!ai?.ok) { aiOk = false; item.error = ai?.error || 'ai-failed'; break; }
        aiOk = true;
      }
      if (aiOk && sid) item.aiSessionId = sid;
    } else {
      const aiLog = path.join(logDir, 'ai.log');
      const ai = await runAi({ us, solutionDir, cwd: codeDir, prompt, logPath: aiLog, timeoutMs: AI_TIMEOUT_MS });
      item.logFiles.push('ai.log');
      aiOk = !!ai?.ok;
      if (ai?.sessionId) item.aiSessionId = ai.sessionId;
      if (!aiOk) item.error = ai?.error || 'ai-failed';
    }
  } else {
    item.error = 'missing-ai-runner';
  }

  let commandsOk = aiOk;
  if (aiOk) {
    for (const name of ['test', 'build', 'package']) {
      const command = commands[name];
      if (!command) continue;
      const logPath = path.join(logDir, `${name}.log`);
      const r = await exec({ cwd: codeDir, command, logPath, timeoutMs: CMD_TIMEOUT_MS });
      item.logFiles.push(`${name}.log`);
      item.commands[name] = {
        command, exitCode: r.exitCode ?? null, timedOut: !!r.timedOut, ok: !!r.ok,
      };
      if (!r.ok) {
        commandsOk = false;
        item.error = `${name}-failed`;
        break;
      }
    }
  }

  // 代码生成后自验证：命令结果 + 验收清单逐项（默认 unknown）+ 改动文件 → verify-report.json/.md。
  let verifyOk = true;
  let verifyReport = null;
  if (aiOk) {
    let changedFiles = [];
    try {
      if (typeof git.changedFilesSince === 'function') changedFiles = await git.changedFilesSince(codeDir, baseBranch);
    } catch { changedFiles = []; }
    const built = buildVerifyReport({
      us, branch: workBranch, commit: null, base: baseBranch,
      changedFiles, commands: item.commands, acceptance,
    });
    verifyReport = built.report;
    verifyOk = verifyReport.result === 'pass';
    let written = { jsonPath: '', mdPath: '', archived: false };
    try {
      written = writeVerifyReport({ report: verifyReport, logDir, solutionDir, us });
    } catch { /* 报告落盘失败不阻断主流程 */ }
    item.verify = {
      result: verifyReport.result,
      jsonPath: written.jsonPath || null,
      mdPath: written.mdPath || null,
      archived: !!written.archived,
      failed: built.failed,
    };
    if (!verifyOk) item.error = 'verify-failed';
  }

  const ok = aiOk && commandsOk && verifyOk;
  const { code, title } = commitSubject(us);
  const message = ok ? `feat(${code}): ${title}` : `wip(${code}): ${title} [failed]`;
  const committed = await git.commitAll(codeDir, message);
  if (committed.error) {
    item.error = committed.error;
  } else {
    item.commit = committed.commit || null;
    // 提交后回填 commit sha 并重写报告（运行目录 + 方案目录），便于归档追溯。
    if (verifyReport && item.commit) {
      try {
        verifyReport.commit = item.commit;
        const rewritten = writeVerifyReport({ report: verifyReport, logDir, solutionDir, us });
        if (item.verify) {
          item.verify.jsonPath = rewritten.jsonPath || item.verify.jsonPath;
          item.verify.mdPath = rewritten.mdPath || item.verify.mdPath;
          item.verify.archived = !!rewritten.archived;
        }
      } catch { /* best-effort */ }
    }
    if (item.commit && (git.pushToUserBranch || git.pushBranch)) {
      const pushed = git.pushToUserBranch
        ? await git.pushToUserBranch(codeDir, workBranch, user)
        : await git.pushBranch(codeDir, prepared.branch);
      if (!pushed.ok) item.error = pushed.error || 'push-failed';
      else item.status = ok && !item.error ? 'success' : 'failed';
    } else if (!item.error) {
      item.status = ok ? 'success' : 'failed';
    }
  }

  item.finishedAt = now();
  return item;
}
