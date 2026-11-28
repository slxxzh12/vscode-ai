import fs from 'node:fs';
import path from 'node:path';
import { collectUsDocs, renderUsPrompt } from './us-prompt.js';
import { extractUsCommands } from './us-commands.js';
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
  now = Date.now,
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
  const commands = extractUsCommands(files);
  if (commands.error) {
    item.error = commands.error;
    item.finishedAt = now();
    return item;
  }

  const prompt = renderUsPrompt(template, {
    us, branch: workBranch, base: baseBranch, cwd: codeDir, docs: collected.docs, commands,
  });
  const aiLog = path.join(logDir, 'ai.log');
  let aiOk = false;
  if (runAi) {
    const ai = await runAi({ us, solutionDir, cwd: codeDir, prompt, logPath: aiLog, timeoutMs: AI_TIMEOUT_MS });
    item.logFiles.push('ai.log');
    aiOk = !!ai?.ok;
    if (!aiOk) item.error = ai?.error || 'ai-failed';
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

  const ok = aiOk && commandsOk;
  const { code, title } = commitSubject(us);
  const message = ok ? `feat(${code}): ${title}` : `wip(${code}): ${title} [failed]`;
  const committed = await git.commitAll(codeDir, message);
  if (committed.error) {
    item.error = committed.error;
  } else {
    item.commit = committed.commit || null;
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
