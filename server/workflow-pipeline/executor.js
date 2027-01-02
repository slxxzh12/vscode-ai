import fs from 'node:fs';
import path from 'node:path';
import { exec, spawn } from 'node:child_process';
import { runGitRaw } from '../git-log.js';
import * as defaultGit from '../pipeline/us-git.js';
import { mergeUsBranch } from '../pipeline/us-merge.js';
import { validateUsStructure as defaultValidateStructure } from '../pipeline/doc-gate.js';
import { extractUsCommands } from '../pipeline/us-commands.js';
import { parseAcceptance, buildVerifyReport, writeVerifyReport, localTimestamp, ACCEPT_DOC } from '../pipeline/us-verify.js';
import { discoverAgentSessionId, isClaudeAgent } from '../agent-resume.js';
import { resolveAgentRunArgsTemplate, agentRunFamily } from '../agent-run-args.js';
import { AGENT_ENV, withAgentEnv } from '../agent-env.js';
import { readWorkflowMeta } from '../workflow-store.js';
import { docAuthorOf as defaultDocAuthorOf } from './detect.js';
import { findCodegenWorkflow, safeUs } from './subtask.js';
import { applySelfVerifySetup, listVerifyDocs, resolveVerifyDir, buildVerifyDocsHint, listVerifyImages, verifyShotsDir } from '../pipeline/self-verify.js';
import { writeDoingMarker, DOING_FILE } from '../pipeline/merge-monitor.js';
import { t } from '../i18n.js';

function commitMessageFor(us) {
  const scope = String(us).split(/[-/]/)[0] || 'codegen';
  return `feat(${scope}): ${us}`;
}

function writeDoneMarker(docsDir, us, item) {
  const lines = [
    '# void.done - plan progress marker (auto-generated, do not edit)',
    `us=${us}`,
    `status=${item.status || ''}`,
    `commit=${item.commit || ''}`,
    `branch=${item.branch || ''}`,
    `mergeStatus=${item.mergeStatus || ''}`,
    `prUrl=${item.prUrl || ''}`,
    `error=${item.error || ''}`,
    `updatedAt=${new Date().toISOString()}`,
  ];
  try {
    const dir = path.join(docsDir, us);
    fs.mkdirSync(dir, { recursive: true });
    fs.writeFileSync(path.join(dir, 'void.done'), lines.join('\n') + '\n', 'utf8');
    try { fs.rmSync(path.join(dir, DOING_FILE), { force: true }); } catch { /* best-effort */ }
  } catch { /* best-effort */ }
}

function defaultRunCommand(command, { cwd, timeoutMs = 0, env = null } = {}) {
  return new Promise((resolve) => {
    let stdout = '';
    let stderr = '';
    let timedOut = false;
    let done = false;
    const finish = (r) => { if (done) return; done = true; resolve(r); };
    let child;
    try {
      child = spawn(command, { cwd, shell: true, windowsHide: true, env: env ? { ...process.env, ...env } : process.env });
    } catch (e) {
      finish({ exitCode: null, timedOut: false, ok: false, stdout: '', stderr: String((e && e.message) || e) });
      return;
    }
    const timer = timeoutMs > 0 ? setTimeout(() => {
      timedOut = true;
      try { child.kill('SIGKILL'); } catch { /* ignore */ }
    }, timeoutMs) : null;
    if (timer) timer.unref?.();
    child.stdout?.on('data', (c) => { if (stdout.length < 200000) stdout += String(c); });
    child.stderr?.on('data', (c) => { if (stderr.length < 200000) stderr += String(c); });
    child.on('error', (e) => {
      if (timer) clearTimeout(timer);
      finish({ exitCode: null, timedOut, ok: false, stdout, stderr: String((e && e.message) || e) });
    });
    child.on('close', (code) => {
      if (timer) clearTimeout(timer);
      const exitCode = Number.isInteger(code) ? code : -1;
      finish({ exitCode, timedOut, ok: exitCode === 0 && !timedOut, stdout, stderr });
    });
  });
}

// 单 US 执行器：AI 跑 300 工作流前三步 + 确定性测试/构建 + 确定性 commit/push/PR/合并。
export function createCodegenExecutor({
  appDir, workflowsDir, stateFor, logger = console, resolveBranchUser = () => '',
  git = defaultGit, merge = mergeUsBranch, validatePregate = defaultValidateStructure,
  docAuthorOf = defaultDocAuthorOf, now = Date.now,
  resolveAgent = () => null, agentRegistry = null, discover = discoverAgentSessionId,
  verifyDirFor = () => '', applySelfVerify = applySelfVerifySetup, sendEmailReport = null,
  extractCommands = (usDir) => extractUsCommands(usDir), runCommand = defaultRunCommand,
} = {}) {
  return async function runCodegen({ task, job, runner, ctx = null, logPath, remaining, aiBin, agentId = '', opencodeDataDir, stateFile = '' }) {
    const c = task.codegen || {};
    const { id, us, docsDir, codeDir: origCodeDir } = c;
    const workDir = String(c.workDir || '').trim();
    const codeDir = workDir || origCodeDir;
    const base = c.base || 'master';
    const state = stateFor(id);
    const st = state.read();
    const prevItem = st.items[us] || {};
    // 重试（含自动重试）时允许工作区带上次失败留下的改动，避免直接撞 dirty-worktree 白耗一次尝试。
    const resumeDirty = prevItem.error === 'interrupted' || prevItem.status === 'running' || (Number(prevItem.attempts) || 0) > 0;
    const item = { ...prevItem, status: 'running', attempts: (Number(prevItem.attempts) || 0) + 1, lastJobId: job.jobId, lastRunAt: now() };
    st.items[us] = item;
    state.write(st);

    const fail = (error, extra = {}) => {
      const cur = state.read();
      cur.items[us] = { ...(cur.items[us] || item), status: 'failed', error, finishedAt: now(), ...extra };
      state.write(cur);
      writeDoneMarker(docsDir, us, cur.items[us]);
      return { ok: false, error, result: cur.items[us] };
    };
    let discoveredSessionId = '';

    // 1) 标准 US 结构校验（方案设计/验收清单，涉及接口/数据库时要求 api.yaml/db.sql）；界面可取消勾选跳过
    if (c.gateCheck !== false) {
      const gate = await validatePregate(path.join(docsDir, us));
      if (!gate.ok) {
        const reason = `us-structure:${gate.reason || 'gate_failed'}`;
        const checkedAt = new Date(now()).toISOString();
        const reportMd = [
          `# ${t('pipeline.structure_failed_report_title')}`,
          '',
          `- ${t('pipeline.structure_failed_report_us')}: ${us}`,
          `- ${t('pipeline.structure_failed_report_reason')}: ${reason}`,
          `- ${t('pipeline.structure_failed_report_time')}: ${checkedAt}`,
          `- ${t('pipeline.structure_failed_report_requirement')}: ${t('pipeline.structure_failed_report_requirement_text')}`,
          '',
        ].join('\n');
        try {
          const dir = path.join(docsDir, us);
          fs.mkdirSync(dir, { recursive: true });
          fs.writeFileSync(path.join(dir, 'doc-gate-failed.json'), JSON.stringify({ us, reason: gate.reason || 'gate_failed', checkedAt }, null, 2));
          fs.writeFileSync(path.join(dir, 'doc-gate-failed.md'), reportMd, 'utf8');
          await runGitRaw(['-C', docsDir, 'add', '--', `${us}/doc-gate-failed.json`, `${us}/doc-gate-failed.md`], { timeout: 15000 });
          await runGitRaw(['-C', docsDir, 'commit', '-m', `chore(doc-gate): ${us} generation failed`, '--', `${us}/doc-gate-failed.json`, `${us}/doc-gate-failed.md`], { timeout: 30000 });
        } catch { /* best-effort */ }
        try { if (logPath) fs.writeFileSync(path.join(path.dirname(logPath), 'report.md'), reportMd, 'utf8'); } catch { /* best-effort */ }
        return fail(reason, { gateBlocked: true });
      }
    }

    // 2) 作者 → 分支用户（上传分支 feature/<工号>）
    const author = await docAuthorOf(docsDir, us);
    const c2 = state.read();
    c2.items[us] = { ...(c2.items[us] || item), docAuthor: author.name || null };
    state.write(c2);
    let branchUser = String(c.branchUser || resolveBranchUser(author.name, author.email) || author.name || '').trim();
    if (!branchUser && typeof git.getGitUserName === 'function') {
      try { branchUser = String((await git.getGitUserName(origCodeDir)) || '').trim(); } catch { branchUser = ''; }
    }
    if (!branchUser) return fail('missing-user-name');

    // 3) 切到最后要上传的用户分支 feature/<工号>（独立 worktree），合并最新目标分支后再按文档开发
    let prep;
    if (typeof git.prepareUserWorktree === 'function') {
      prep = await git.prepareUserWorktree(codeDir, { repoDir: origCodeDir, base, user: branchUser, allowDirty: resumeDirty });
    } else if (workDir && typeof git.ensureWorktree === 'function') {
      const workBranch = typeof git.branchFor === 'function' ? git.branchFor(branchUser) : `feature/${branchUser}`;
      prep = await git.ensureWorktree(workDir, { repoDir: origCodeDir, base, branch: workBranch, allowDirty: resumeDirty });
    } else {
      prep = { error: 'worktree-unsupported' };
    }
    if (prep.error) return fail(prep.error);

    // 3.5) 通过流水线配置的目录找到「开发自验证」环境（测试启动环境），先按 verify.config.json 设置代码仓
    const verifyDir = (() => {
      const given = String(c.verifyDir || '').trim();
      if (given) { try { if (fs.statSync(given).isDirectory()) return given; } catch { /* fall through */ } }
      try {
        const resolved = typeof verifyDirFor === 'function' ? verifyDirFor(id, { docsDir, codeDir }) : '';
        if (resolved) return String(resolved);
      } catch { /* fall through */ }
      return resolveVerifyDir({ solutionDir: docsDir });
    })();
    const verifyDocs = verifyDir ? listVerifyDocs(verifyDir) : [];
    const shotsDir = verifyShotsDir(codeDir, us);
    const logInfo = (text) => { try { logger?.info?.(text); } catch { /* ignore */ } };
    logInfo(`[codegen] ${us} 开发自验证目录=${verifyDir || '（未配置）'}，验证文档=${verifyDocs.length ? verifyDocs.join(', ') : '（无）'}，截图目录=${shotsDir}`);
    const shotAbsPaths = (list) => (Array.isArray(list) ? list : [])
      .map((rel) => path.join(shotsDir, String(rel || '').replace(/\//g, path.sep)))
      .filter((p) => { try { return fs.statSync(p).isFile(); } catch { return false; } });
    const notifyVerifyEmail = async (ok, extra = {}) => {
      if (typeof sendEmailReport !== 'function') return;
      const stage = String(extra.stage || (ok ? '自验证完成' : '自验证失败'));
      const errorText = String(extra.error || '');
      const shots = Array.isArray(extra.screenshots) ? extra.screenshots : [];
      const lines = [
        `方案：${us}`,
        `代码仓：${codeDir}`,
        `文档仓：${docsDir}`,
        `阶段：${stage}`,
        `结果：${ok ? '通过' : '失败'}`,
        `开发自验证目录：${verifyDir || '（未配置）'}`,
        '验证文档：',
        ...(verifyDocs.length ? verifyDocs.map((d) => `- ${verifyDir}/${d}`) : ['- （无）']),
        ...(shots.length ? ['验证截图：', ...shots.map((s) => `- ${s}`)] : []),
        ...(errorText ? [`失败原因：${errorText}`] : []),
        `时间：${new Date(now()).toISOString()}`,
      ];
      try {
        const r = await sendEmailReport({
          title: `[DevFlow] ${ok ? '自验证完成' : '自验证失败'}：${us}`,
          body: lines.join('\n'),
          attachments: shotAbsPaths(shots),
          to: String(author.email || '').trim(),
        });
        if (r && r.ok) logInfo(`[codegen] ${us} 自验证邮件已发送：${r.to || recipientOf(r) || ''}`);
        else if (r && r.skipped) logInfo(`[codegen] ${us} 跳过自验证邮件：${r.reason || 'skipped'}`);
        else if (r && r.error) logInfo(`[codegen] ${us} 自验证邮件发送失败：${r.error}`);
      } catch (e) { try { logger?.warn?.('verify email failed', (e && e.message) || e); } catch { /* ignore */ } }
    };
    function recipientOf(r) { return String((r && (r.to || r.recipient)) || ''); }
    let verifySetup = null;
    if (verifyDir) {
      try {
        verifySetup = await applySelfVerify({ verifyDir, codeDir });
      } catch (e) {
        verifySetup = { ok: false, error: String((e && e.message) || e) };
      }
      if (verifySetup && verifySetup.ok === false) {
        const err = `self-verify-setup:${verifySetup.error || 'failed'}`;
        logInfo(`[codegen] ${us} 自验证环境设置失败：${err}`);
        await notifyVerifyEmail(false, { stage: '自验证环境设置', error: err });
        return fail(err);
      }
      logInfo(`[codegen] ${us} 自验证环境设置完成：文件 ${(verifySetup?.files || []).length} 个，命令 ${(verifySetup?.commands || []).length} 条`);
    }
    const verifyHint = verifyDir || verifyDocs.length
      ? buildVerifyDocsHint({ verifyDir, docs: verifyDocs, setup: verifySetup, shotsDir })
      : '';

    // 4) AI 步骤（优先用入队时生成的子工作流快照）
    const provider = String(c.provider || 'auto').trim().toLowerCase() || 'auto';
    const workflowDelivery = provider === 'workflow';
    const deliveryFrom = String(c.deliveryFrom || '提交代码').trim() || '提交代码';
    const script = path.join(appDir, 'server', 'run-workflow-steps.mjs');
    const subtaskDir = String(c.subtaskDir || '').trim();
    const useSubtask = !!subtaskDir && fs.existsSync(subtaskDir);
    const codegenWf = useSubtask ? null : findCodegenWorkflow(workflowsDir);
    const ctxLines = [
      `本次方案：${us}`,
      `文档仓：${docsDir}`,
      `代码仓：${codeDir}`,
      `基准分支：${base}`,
      `代码托管/交付方式：${provider}`,
      `自动合并：${c.autoMerge !== false ? '是' : '否'}`,
      `提交者分支用户：${branchUser || '（由工作流从方案提交者 git 用户名解析）'}`,
    ];
    if (verifyDir) ctxLines.push(`开发自验证目录：${verifyDir}`);
    const ctxText = ctxLines.join('\n') + (verifyHint ? `\n\n${verifyHint}` : '');
    const retryNote = (Number(prevItem.attempts) || 0) > 0 && prevItem.error
      ? `\n\n上次执行失败（error=${prevItem.error}），当前是自动重试：请先检查当前工作区已有改动与 git 状态，沿着已有进度继续完成并修复该失败原因，不要从头重复已完成工作。`
      : '';
    const untilArgs = workflowDelivery ? [] : [`--until=${deliveryFrom}`];
    const workflowStart = Number.isInteger(c.workflowStart) && c.workflowStart >= 0 ? c.workflowStart : 0;
    const resumeArgs = [
      ...(workflowStart > 0 ? [`--start=${workflowStart}`] : []),
      ...(stateFile ? [`--state=${stateFile}`] : []),
      ...(stateFile ? [`--prompt-log=${path.join(path.dirname(stateFile), 'prompts.json')}`] : []),
    ];
    const baseArgs = useSubtask
      ? [script, `--dir=${path.dirname(subtaskDir)}`, `--workflow=${path.basename(subtaskDir)}`, ...untilArgs, ...resumeArgs]
      : (codegenWf
          ? [script, `--dir=${codegenWf.parentDir}`, `--workflow=${codegenWf.name}`, ...untilArgs, ...resumeArgs]
          : [script, `--dir=${workflowsDir}`, '--workflow=300_代码生成工作流', ...untilArgs, ...resumeArgs]);
    const wfFolder = useSubtask ? subtaskDir : (codegenWf ? codegenWf.dir : '');
    const folderAgent = wfFolder ? String(readWorkflowMeta(wfFolder).agent || '').trim().replace(/[【】\s]/g, '') : '';
    const effectiveAgent = String(c.agent || '').trim() || folderAgent;
    const cliAgentId = String(agentId || task.agentId || '').trim();
    const agentConfig = (() => { try { return (typeof resolveAgent === 'function' ? resolveAgent(cliAgentId) : null) || null; } catch { return null; } })();
    const runAgentCfg = agentConfig || (aiBin ? { id: agentId || '', cmd: aiBin } : null);
    const agentClaude = isClaudeAgent(runAgentCfg);
    const agentArgsTpl = String(agentConfig?.runArgs || '').trim()
      ? resolveAgentRunArgsTemplate(agentConfig)
      : (agentClaude ? '-p {prompt}' : `run${effectiveAgent ? ` --agent ${effectiveAgent}` : ''} {prompt}`);
    const agentFamily = agentRunFamily(runAgentCfg) || (agentClaude ? 'claude' : '');
    const agentEnv = opencodeDataDir ? { XDG_DATA_HOME: String(opencodeDataDir) } : {};
    const launchAt = now();
    try {
      agentRegistry?.recordLaunch?.({
        source: 'codegen', jobId: job.jobId, us,
        agentId: agentConfig?.id || '', agentCmd: agentConfig?.cmd || '', profile: effectiveAgent,
        cwd: codeDir, env: agentEnv, name: us, startedAt: launchAt,
      });
    } catch { /* best-effort */ }
    const sessionFile = logPath ? path.join(path.dirname(logPath), `${job.jobId}.session`) : '';
    const writeSessionFile = (sid) => {
      if (!sessionFile || !sid) return;
      try {
        fs.mkdirSync(path.dirname(sessionFile), { recursive: true });
        fs.writeFileSync(sessionFile, String(sid), 'utf8');
      } catch { /* best-effort */ }
    };
    // 重试（含自动重试）沿用上一次作业的 agent 会话：把旧 job 的会话 ID 种到本 job 的 session 文件，
    // run-workflow-steps 第一步即用 --session 续接，让 Agent 基于已有对话/工作区识别状态并继续修复。
    const prevJobId = String(prevItem.lastJobId || '').trim();
    if (!task.freshSession && sessionFile && prevJobId && prevJobId !== job.jobId) {
      const prevSessionFile = path.join(path.dirname(sessionFile), `${prevJobId}.session`);
      try {
        const prevSid = fs.readFileSync(prevSessionFile, 'utf8').trim();
        if (prevSid) {
          discoveredSessionId = prevSid;
          writeSessionFile(prevSid);
        }
      } catch { /* no previous session */ }
    }
    let discoveryBusy = false;
    const runDiscovery = async () => {
      if (!agentRegistry || !agentConfig) return discoveredSessionId;
      if (discoveryBusy) return discoveredSessionId;
      discoveryBusy = true;
      try {
        const sid = await discover({
          agent: agentConfig, cwd: codeDir, since: launchAt, exclude: null,
          run: (command, { cwd, timeoutMs = 20000 } = {}) => new Promise((resolve) => {
            try {
              exec(command, {
                cwd, timeout: timeoutMs, windowsHide: true, maxBuffer: 4 * 1024 * 1024,
                env: withAgentEnv({ ...process.env, ...agentEnv }),
              }, (err, stdout) => resolve(err && !stdout ? null : String(stdout || '')));
            } catch { resolve(null); }
          }),
        });
        if (!sid) return discoveredSessionId;
        discoveredSessionId = sid;
        writeSessionFile(sid);
        agentRegistry.attachSession?.(job.jobId, sid, {
          source: 'codegen', agentId: agentConfig.id || '', agentCmd: agentConfig.cmd || '',
          cwd: codeDir, env: agentEnv, name: us, us,
        });
        return sid;
      } catch { return discoveredSessionId; } finally { discoveryBusy = false; }
    };
    const discoveryTimers = [];
    if (agentRegistry && agentConfig) {
      for (const ms of [2000, 5000, 10000, 20000, 60000, 300000]) {
        const t = setTimeout(() => { void runDiscovery(); }, ms);
        t.unref?.();
        discoveryTimers.push(t);
      }
    }
    const spec = {
      bin: process.execPath,
      args: [
        ...baseArgs,
        `--us=${us}`, `--docs-dir=${docsDir}`, `--code-dir=${codeDir}`,
        `--cwd=${codeDir}`,
        ...(useSubtask && !workflowDelivery ? ((retryNote || verifyHint) ? [`--context=${ctxText}${retryNote}`] : []) : [`--context=${ctxText}${retryNote}`]),
        `--agent-args=${agentArgsTpl}`,
      ],
      cwd: codeDir,
      // 让 run-workflow-steps 用「已解析的 agent 可执行文件」而不是写死的 opencode，
      // 避免本机默认 agent 为 nga/自定义时 spawn opencode ENOENT。
      env: {
        ...AGENT_ENV,
        ...(aiBin ? { DEVFLOW_CODEGEN_AGENT: String(aiBin) } : {}),
        ...(agentFamily ? { DEVFLOW_CODEGEN_AGENT_FAMILY: agentFamily } : {}),
        ...(opencodeDataDir ? { XDG_DATA_HOME: String(opencodeDataDir) } : {}),
        ...(sessionFile ? { DEVFLOW_CODEGEN_SESSION_FILE: sessionFile } : {}),
        ...(ctx && ctx.outputDir ? { DEVFLOW_CONTINUE_NUDGE_FILE: path.join(String(ctx.outputDir), 'continue-nudge.json') } : {}),
        ...(ctx && ctx.agentResultPath ? { DEVFLOW_AGENT_RESULT_PATH: String(ctx.agentResultPath) } : {}),
        ...(verifyDir ? { DEVFLOW_VERIFY_DIR: verifyDir } : {}),
        ...(verifyDocs.length ? { DEVFLOW_VERIFY_DOCS: verifyDocs.join(';') } : {}),
        DEVFLOW_VERIFY_SHOTS_DIR: shotsDir,
        ...(workflowDelivery ? {
          DEVFLOW_GIT_PROVIDER: provider,
          DEVFLOW_PIPELINE_US: us,
          DEVFLOW_PIPELINE_BASE: base,
          DEVFLOW_PIPELINE_AUTO_MERGE: c.autoMerge !== false ? '1' : '0',
          DEVFLOW_PIPELINE_BRANCH_USER: branchUser || '',
          DEVFLOW_PIPELINE_DOCS_DIR: docsDir,
          DEVFLOW_PIPELINE_CODE_DIR: codeDir,
        } : {}),
      },
    };
    let ai;
    try {
      ai = await runner.run({ runId: job.jobId, spec, logPath, timeoutMs: remaining() });
    } finally {
      for (const t of discoveryTimers) clearTimeout(t);
    }
    await runDiscovery();
    if (ai.spawnError || ai.timedOut || ai.exitCode !== 0) {
      const err = ai.timedOut ? 'timeout' : (ai.spawnError ? 'spawn-error' : `ai-failed(exit=${ai.exitCode})`);
      await notifyVerifyEmail(false, { stage: '开发与自验证', error: err });
      const sessionInfo = discoveredSessionId
        ? { agentSessionId: discoveredSessionId, agentId: agentConfig?.id || '' }
        : {};
      return fail(ai.timedOut ? 'timeout' : 'ai-failed', sessionInfo);
    }
    const screenshots = listVerifyImages(shotsDir);
    logInfo(`[codegen] ${us} 开发完成，验证截图=${screenshots.length ? screenshots.join(', ') : '（无）'}`);

    // 4.5) 每个方案开发完成后，按方案文档执行确定性测试/构建（test/build/package），失败不进入提交/合并
    const failSession = () => (discoveredSessionId
      ? { agentSessionId: discoveredSessionId, agentId: agentConfig?.id || '' }
      : {});
    const cmdInfo = extractCommands(path.join(docsDir, us)) || {};
    if (cmdInfo.error) {
      const err = String(cmdInfo.error);
      logInfo(`[codegen] ${us} 缺少测试/构建命令：${err}`);
      await notifyVerifyEmail(false, { stage: '测试与构建', error: err });
      return fail(err, failSession());
    }
    const commandResults = {};
    const verifyLogDir = ctx && ctx.outputDir
      ? path.join(String(ctx.outputDir), 'us', us)
      : (logPath ? path.dirname(logPath) : '');
    if (verifyLogDir) { try { fs.mkdirSync(verifyLogDir, { recursive: true }); } catch { /* ignore */ } }
    let verifyFailReason = '';
    for (const name of ['test', 'build', 'package']) {
      const command = cmdInfo.commands && cmdInfo.commands[name];
      if (!command) continue;
      const rem = typeof remaining === 'function' ? Number(remaining()) : 0;
      const timeoutMs = Number.isFinite(rem) && rem > 0 ? Math.max(1000, Math.min(rem, 30 * 60 * 1000)) : 0;
      logInfo(`[codegen] ${us} 执行 ${name}：${command}`);
      const r = await runCommand(command, { cwd: codeDir, timeoutMs, env: agentEnv });
      const exitCode = r && Number.isInteger(r.exitCode) ? r.exitCode : (r && r.exitCode != null ? r.exitCode : null);
      commandResults[name] = { command, exitCode, timedOut: !!(r && r.timedOut), ok: !!(r && r.ok) };
      if (verifyLogDir) {
        try {
          fs.writeFileSync(path.join(verifyLogDir, `${name}.log`), `${String((r && r.stdout) || '')}${r && r.stderr ? `\n${r.stderr}` : ''}`, 'utf8');
        } catch { /* ignore */ }
      }
      if (!commandResults[name].ok) {
        verifyFailReason = `${name}:${commandResults[name].timedOut ? 'timeout' : (exitCode == null ? 'failed' : `exit ${exitCode}`)}`;
        break;
      }
    }
    let changedFiles = [];
    try {
      if (git && typeof git.changedFilesSince === 'function') changedFiles = await git.changedFilesSince(codeDir, base);
    } catch { changedFiles = []; }
    let acceptance = [];
    try { acceptance = parseAcceptance(fs.readFileSync(path.join(docsDir, us, ACCEPT_DOC), 'utf8')); } catch { acceptance = []; }
    const preBranch = prep?.workBranch
      || (branchUser && typeof git.branchFor === 'function' ? git.branchFor(branchUser) : (branchUser ? `feature/${branchUser}` : ''));
    let preCommit = '';
    if (typeof git.headCommit === 'function') { try { preCommit = await git.headCommit(codeDir); } catch { preCommit = ''; } }
    const { report, failed } = buildVerifyReport({
      us, branch: preBranch || null, commit: preCommit || null, base, changedFiles,
      commands: commandResults, acceptance, generatedAt: localTimestamp(new Date(now())),
    });
    try {
      if (verifyLogDir) writeVerifyReport({ report, logDir: verifyLogDir });
    } catch { /* report best-effort */ }
    if (verifyFailReason || (report && report.result === 'fail')) {
      const detail = verifyFailReason || (failed && failed.join('; ')) || 'verify-failed';
      logInfo(`[codegen] ${us} 测试/构建未通过：${detail}`);
      await notifyVerifyEmail(false, { stage: '测试与构建', error: detail });
      return fail('verify-failed', { ...failSession(), verifyError: detail });
    }
    logInfo(`[codegen] ${us} 测试与构建通过`);
    await notifyVerifyEmail(true, { stage: '开发与自验证完成', screenshots });

    // 5) 收尾：workflow 模式由工作流提示词/脚本完成提交、Push、PR/MR、合并；其余由执行器确定性地完成
    if (workflowDelivery) {
      const sessionInfo = discoveredSessionId
        ? { agentSessionId: discoveredSessionId, agentId: agentConfig?.id || '' }
        : {};
      let head = '';
      if (typeof git.headCommit === 'function') {
        try { head = await git.headCommit(codeDir); } catch { head = ''; }
      }
      const branch = prep?.workBranch
        || (branchUser && typeof git.branchFor === 'function' ? git.branchFor(branchUser) : (branchUser ? `feature/${branchUser}` : ''));
      const fin = state.read();
      const done = {
        ...(fin.items[us] || item),
        status: 'success',
        commit: head || null,
        branch: branch || null,
        prUrl: null,
        mergeStatus: 'workflow',
        mergeProvider: provider,
        error: null,
        finishedAt: now(),
      };
      fin.items[us] = done;
      state.write(fin);
      writeDoneMarker(docsDir, us, done);
      return {
        ok: true,
        result: {
          commit: done.commit, branch: done.branch, prUrl: null,
          mergeStatus: 'workflow', delivery: 'workflow', ...sessionInfo,
        },
      };
    }
    // 提交前再拉取一次最新基准分支并自动合并，避免长任务期间远端有新提交导致冲突/落后
    if (typeof git.syncBaseBeforeCommit === 'function') {
      const synced = await git.syncBaseBeforeCommit(codeDir, { base });
      if (synced && synced.error) {
        const sessionInfo = discoveredSessionId
          ? { agentSessionId: discoveredSessionId, agentId: agentConfig?.id || '' }
          : {};
        return fail(synced.error, sessionInfo);
      }
    }
    const committed = await git.commitAll(codeDir, commitMessageFor(us));
    if (committed.error) return fail(committed.error);
    // 方案对应的代码已存在于基准分支（重复执行/续跑已完成后半段）时无新提交，按成功处理，不创建空 PR。
    if (!committed.commit) {
      const fin = state.read();
      let head = '';
      if (typeof git.headCommit === 'function') { try { head = await git.headCommit(codeDir); } catch { head = ''; } }
      const done = {
        ...(fin.items[us] || item),
        status: 'success',
        commit: head || null,
        branch: null,
        prUrl: null,
        mergeStatus: 'no-changes',
        mergeProvider: provider || null,
        error: null,
        finishedAt: now(),
      };
      fin.items[us] = done;
      state.write(fin);
      writeDoneMarker(docsDir, us, done);
      return {
        ok: true,
        result: { commit: done.commit, branch: null, prUrl: null, mergeStatus: 'no-changes', delivery: 'no-changes' },
      };
    }
    const user = branchUser;
    const pushed = typeof git.pushBranch === 'function'
      ? await git.pushBranch(codeDir, prep.workBranch)
      : await git.pushToUserBranch(codeDir, prep.workBranch, user);
    if (!pushed || pushed.error || pushed.ok === false) return fail((pushed && pushed.error) || 'push-failed');
    const branch = pushed.target || prep.workBranch;
    const autoMerge = c.autoMerge !== false;
    const screenshotRelPaths = screenshots.map((rel) => `.devflow/verify/${safeUs(us)}/${rel}`);
    logInfo(`[codegen] ${us} 发起合并，附验证截图 ${screenshotRelPaths.length} 张`);
    const m = await merge({
      codeDir, branch, us, base, autoMerge, logger,
      screenshots: screenshotRelPaths,
      ...(provider !== 'auto' ? { provider } : {}),
    });
    let mergeStatus = null;
    let statusOk = true;
    if (m.ok) mergeStatus = m.merged ? 'merged' : 'opened';
    else if (autoMerge) statusOk = false;
    else if (m.url) mergeStatus = 'opened';
    else statusOk = false;

    const fin = state.read();
    const done = {
      ...(fin.items[us] || item),
      status: statusOk ? 'success' : 'failed',
      commit: committed.commit || null,
      branch,
      prUrl: m.url || null,
      mergeStatus,
      mergeProvider: m.provider || null,
      error: statusOk ? null : (m.error || 'merge-failed'),
      finishedAt: now(),
    };
    fin.items[us] = done;
    state.write(fin);
    const monitorMerge = statusOk && !m.merged && autoMerge === false && !!done.prUrl;
    if (monitorMerge) {
      writeDoingMarker(path.join(docsDir, us), {
        us,
        status: 'monitoring',
        prUrl: done.prUrl,
        provider: done.mergeProvider || '',
        branch: done.branch || '',
        base,
        commit: done.commit || '',
        updatedAt: new Date(now()).toISOString(),
      });
    } else {
      writeDoneMarker(docsDir, us, done);
    }
    return statusOk
      ? {
        ok: true,
        result: {
          commit: done.commit, branch, prUrl: done.prUrl, mergeStatus,
          ...(discoveredSessionId ? { agentSessionId: discoveredSessionId, agentId: agentConfig?.id || '' } : {}),
        },
      }
      : { ok: false, error: done.error, result: done };
  };
}
