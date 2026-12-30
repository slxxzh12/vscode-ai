import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import crypto from 'node:crypto';
import { fileURLToPath } from 'node:url';
import { buildSpawnSpec } from '../runner.js';
import { updateGitDirs } from '../../git-update.js';
import { AGENT_ENV } from '../../agent-env.js';
import { isClaudeAgent } from '../../agent-resume.js';
import { resolveAgentRunArgsTemplate, agentRunFamily } from '../../agent-run-args.js';
import { writeRunContext, ensureReport, writeRunResult, stripAnsi, archiveReport } from '../report.js';
import { readAgentResult, agentResultError } from '../../agent-result.js';
import { SchedulerJobStatus as S, SCHED_REPORT_MAX_BYTES, SCHED_URGENT_MIN_WEIGHT, SCHED_URGENT_CONCURRENCY_DEFAULT } from '@devflow/shared/scheduler';
import { tLang } from '../../i18n.js';
import { writeWorkflowDirHintFile, writeWorkflowHintIntoDir } from '../../workflow-guard.js';

// server/run-workflow-steps.mjs（本文件位于 server/scheduler/queue/）。
const RUN_WORKFLOW_STEPS = path.join(path.dirname(fileURLToPath(import.meta.url)), '..', '..', 'run-workflow-steps.mjs');

function readReport(store, reportFile) {
  if (!reportFile) return '';
  try { return fs.readFileSync(store.reportPath(reportFile), 'utf8'); } catch { return ''; }
}

function writePromptFile(promptPath, text) {
  fs.mkdirSync(path.dirname(promptPath), { recursive: true });
  fs.writeFileSync(promptPath, String(text ?? ''), 'utf8');
  return promptPath;
}

function safeTaskFolder(v, fallback = 'task') {
  const s = String(v || '').replace(/[\\/:*?"<>|\u0000-\u001f]/g, '_').replace(/^\.+|\.+$/g, '').trim();
  return s || fallback;
}

// 任务自身声明的工作目录（init=文档仓根、docscan=文档仓根、codegen=代码仓根），
// 优先于兜底的 process.cwd()，避免执行器把软件安装目录当成项目工作目录。
function taskDeclaredCwd(task) {
  const type = String(task && task.type || '');
  const raw = type === 'init' ? task?.init?.base
    : type === 'docscan' ? task?.docscan?.base
      : type === 'codegen' ? task?.codegen?.codeDir
        : String(task?.ai?.workflowProjectCwd || '');
  const s = String(raw || '').trim();
  if (!s) return '';
  try { return path.resolve(s); } catch { return s; }
}

export function resolveTaskCwd(task, projectResolver = () => null) {
  const explicit = String((task && (task.runCwd || task.cwd)) || '').trim();
  if (explicit) return explicit;
  const declared = taskDeclaredCwd(task);
  if (declared) return declared;
  return projectResolver(task && task.projectId) || process.cwd();
}

// 每个任务都是工作流：在共享临时目录 <data>/temp/<taskId>/<任务名>/100_prompt.md 落一份工作流文件，供界面按 session 展示与执行。
function writeTaskWorkflowFile({ tempRoot, cwd, task, prompt }) {
  try {
    const baseRoot = String(tempRoot || path.join(os.tmpdir(), 'devflow-temp'));
    const root = path.join(baseRoot, safeTaskFolder(task && task.id, 'task'));
    const wfName = safeTaskFolder((task && task.name) || 'task', 'task');
    const dir = path.join(root, wfName);
    fs.rmSync(root, { recursive: true, force: true });
    fs.mkdirSync(dir, { recursive: true });
    const text = String(prompt || '').trim();
    if (text) fs.writeFileSync(path.join(dir, '100_prompt.md'), `${text}\n`, 'utf8');
    writeWorkflowHintIntoDir(dir, dir, cwd, task && task.language ? String(task.language) : '');
    return dir;
  } catch { return ''; }
}

function promptWithOutput(text, ctx, language = '') {
  const base = String(text ?? '').trim();
  const agentResultPath = ctx.agentResultPath || path.join(ctx.outputDir, 'agent-result.json');
  const hint = tLang(language, 'sched.prompt.output_hint', {
    outputDir: ctx.outputDir,
    reportPath: ctx.reportPath,
    resultPath: ctx.resultPath,
    contextPath: ctx.contextPath,
  });
  const contract = tLang(language, 'sched.prompt.result_contract', { agentResultPath });
  return `${contract}\n\n${hint}${base ? `\n\n---\n\n${base}` : ''}`;
}

// 从 Nga --format json 事件流里提取最终文本，作为 Markdown 报告。
function markdownFromEvents(text) {
  const parts = [];
  const normalized = String(text || '').replace(/}\s*{/g, '}\n{');
  for (const line of normalized.split(/\r?\n/)) {
    const s = line.trim();
    if (!s) continue;
    try {
      const evt = JSON.parse(s);
      if (evt.type === 'text' && evt.part && typeof evt.part.text === 'string' && evt.part.text.trim()) {
        parts.push(evt.part.text.trim());
      }
    } catch { /* not a JSON event line */ }
  }
  return parts.join('\n\n');
}

function writeAiReport(store, task, jobId, output) {
  const markdown = markdownFromEvents(output);
  if (!markdown) return;
  const file = store.reportPath(store.reportFileFor(task.id, jobId));
  if (fs.existsSync(file)) return;
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, `${markdown}\n`, 'utf8');
}

function parseResult(job) {
  if (!job || !job.result) return {};
  try { return JSON.parse(job.result); } catch { return {}; }
}

function baseUrlOf(hostport) {
  const m = String(hostport || '').match(/:(\d+)$/);
  return `http://127.0.0.1:${m ? m[1] : '22222'}`;
}

function lanAddress() {
  try {
    const ifs = os.networkInterfaces();
    for (const name of Object.keys(ifs)) {
      for (const ni of ifs[name] || []) {
        if (ni.family === 'IPv4' && !ni.internal) return ni.address;
      }
    }
  } catch { /* ignore */ }
  return '127.0.0.1';
}

function shareBaseOf(hostport, publicBaseUrl = null) {
  if (publicBaseUrl) return String(publicBaseUrl).replace(/\/+$/, '');
  const m = String(hostport || '').match(/:(\d+)$/);
  return `http://${lanAddress()}:${m ? m[1] : '22222'}`;
}

function normalizeStatus(v) {
  if (v === 'success') return S.SUCCESS;
  if (v === 'failed') return S.FAILED;
  if (v === 'running') return S.RUNNING;
  const n = Number(v);
  return n === S.SUCCESS || n === S.FAILED || n === S.RUNNING ? n : null;
}

function readAiResult(file) {
  try {
    const data = JSON.parse(fs.readFileSync(file, 'utf8'));
    if (!data || typeof data !== 'object') return {};
    if (data.writer === 'system' && (data.status === S.RUNNING || data.status === 'running')) return {};
    return data;
  } catch { return {}; }
}

function aiStatusOf(ai) {
  const v = ai && ai.status;
  if (v === S.SUCCESS || v === 'success' || v === 'ok' || v === true || ai?.success === true || ai?.ok === true) return S.SUCCESS;
  if (v === S.FAILED || v === 'failed' || v === 'error' || v === false || ai?.success === false || ai?.ok === false) return S.FAILED;
  return null;
}

export function createConsumer({
  queue, store, runner, aiPromptLoader = () => '',
  worker, logger = console, now = () => Date.now(), pollMs = 1000,
  urgentConcurrency = SCHED_URGENT_CONCURRENCY_DEFAULT, urgentMinWeight = SCHED_URGENT_MIN_WEIGHT,
  aiBin = 'opencode', agentId = '', resolveAgent = null, agentRegistry = null, opencodeDataDir = null, projectResolver = () => null, publicBaseUrl = null, onEvent = () => {}, docDirs = () => [], runUsDev = null, runCodegen = null, runInit = null, runDocAnalyze = null, tempRoot = '',
}) {
  const shareBase = shareBaseOf(worker.hostport, publicBaseUrl);
  // 执行期解析 CLI Agent：优先任务快照里的 agentId 覆盖，其次当前配置的默认 Agent；
  // 每次执行都实时解析，设置里切换默认 Agent 后无需重启即可生效。
  function runtimeAgentOf(task) {
    const overrideId = String((task && task.agentId) || '').trim();
    try {
      if (typeof resolveAgent === 'function') {
        const r = resolveAgent(overrideId);
        if (r) {
          const bin = String(r.bin || r.cmd || '').trim();
          return { id: String(r.id || '').trim() || agentId, bin: bin || aiBin, config: r };
        }
      }
    } catch { /* fallback below */ }
    return { id: agentId, bin: aiBin, config: null };
  }
  const loops = new Map();
  const running = new Map();
  const callbacks = new Map();
  const controls = new Map();
  let stopped = false;
  const urgent = { timer: null, busy: false, running: 0 };

  // 监控发现任务长时间无动作时触发“继续执行”：脚本型任务写 nudge 文件，
  // 直接 AI 任务终止当前子进程并用同一会话 + 继续提示词重启。
  async function nudgeJob(jobId, { prompt = '' } = {}) {
    const id = String(jobId || '');
    const ctl = controls.get(id);
    if (!ctl) return false;
    if (ctl.type === 'file' && ctl.file) {
      try {
        fs.mkdirSync(path.dirname(ctl.file), { recursive: true });
        const tmp = `${ctl.file}.tmp`;
        fs.writeFileSync(tmp, JSON.stringify({ at: Date.now(), prompt: String(prompt || '') }, null, 2), 'utf8');
        fs.renameSync(tmp, ctl.file);
        return true;
      } catch { return false; }
    }
    if (ctl.type === 'direct' && typeof ctl.trigger === 'function') {
      try { return ctl.trigger({ prompt: String(prompt || '') }) !== false; } catch { return false; }
    }
    return false;
  }

  function issueCallback(jobId) {
    const token = crypto.randomUUID();
    callbacks.set(jobId, token);
    return {
      jobId,
      token,
      url: `${baseUrlOf(worker.hostport)}/api/scheduler/jobs/${encodeURIComponent(jobId)}/callback`,
    };
  }

  async function handleCallback(jobId, token, body = {}) {
    if (!token || callbacks.get(jobId) !== token) return { error: 'bad-token' };
    const status = normalizeStatus(body.status);
    const patch = {};
    if (status !== null) patch.status = status;
    if (body.result !== undefined || body.reportMarkdown !== undefined) {
      const cur = await queue.getJob(jobId);
      const prev = parseResult(cur);
      const merged = { ...prev, ...(body.result || {}) };
      if (body.reportMarkdown !== undefined) merged.reportMarkdown = String(body.reportMarkdown || '');
      patch.result = JSON.stringify(merged);
    }
    if (!Object.keys(patch).length) return { error: 'empty-callback' };
    const r = await queue.applyCallback(jobId, patch);
    if (r && r.error) return r;
    return { ok: true };
  }

  async function execute(job) {
    let snap;
    try { snap = await queue.parseParam(job); } catch {
      await queue.complete(job.jobId, {
        status: S.FAILED, runtime: 0, workIP: worker.hostport,
        result: { error: 'bad-snapshot', reason: 'failed', reportMarkdown: '' },
      });
      return;
    }
    const task = snap.task;
    const runtimeAgent = runtimeAgentOf(task);
    const effAiBin = runtimeAgent.bin || aiBin || 'opencode';
    const effAgentId = runtimeAgent.id || agentId || '';
    const agentCfg = runtimeAgent.config || { id: effAgentId, cmd: effAiBin };
    const startedAt = now();
    const logFile = store.logFileFor(task.id, job.jobId);
    const run = { id: job.jobId, taskId: task.id, status: 'running', trigger: snap.trigger, startedAt, logFile };
    const callback = issueCallback(job.jobId);
    let ctx;
    try {
      ctx = writeRunContext({ store, task, run, callback });
      writeRunResult({ store, task, run, data: { writer: 'system', status: S.RUNNING, statusText: 'running' } });
    } catch (e) {
      callbacks.delete(job.jobId);
      await queue.complete(job.jobId, {
        status: S.FAILED, runtime: 0, workIP: worker.hostport,
        result: { error: String(e?.message || e), reason: 'failed', reportMarkdown: '' },
      });
      return;
    }
    const cwd = resolveTaskCwd(task, projectResolver);
    const logPath = store.logPath(logFile);
    const deadline = job.maxRunMilliSecond > 0 ? startedAt + job.maxRunMilliSecond : Infinity;
    const wallDeadline = job.maxRunMilliSecond > 0 ? Date.now() + Number(job.maxRunMilliSecond) : Infinity;
    const remaining = () => Math.max(1, deadline - now());
    const remainingWall = () => wallDeadline - Date.now();
    const nudgeFile = path.join(ctx.outputDir, 'continue-nudge.json');
    const agentResultPath = ctx.agentResultPath || path.join(ctx.outputDir, 'agent-result.json');
    const resultWaitMs = Math.max(0, Number(process.env.DEVFLOW_RESULT_WAIT_MS) || 2 * 60 * 1000);
    const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
    controls.set(job.jobId, { type: 'file', file: nudgeFile });

    running.set(job.jobId, run);
    let status = S.FAILED;
    let result = { exitCode: null, error: null, durationMs: null, reason: 'failed' };
    let ngaSessionId = task.ai && task.ai.sessionId ? String(task.ai.sessionId) : null;
    let aiBuf = '';
    const captureSessionId = (chunk) => {
      aiBuf += String(chunk || '');
      if (ngaSessionId) return;
      const m = aiBuf.match(/"sessionID"\s*:\s*"([^"]+)"/);
      if (!m) return;
      ngaSessionId = m[1];
      void (async () => {
        try {
          const curJob = queue.getJob ? await queue.getJob(job.jobId) : null;
          const prev = parseResult(curJob);
          await queue.applyCallback(job.jobId, { result: JSON.stringify({ ...prev, ngaSessionId }) });
        } catch { /* best-effort */ }
      })();
    };
    // 普通 AI 任务（不经过 run-workflow-steps）的续跑：监控 nudge 时终止当前进程，
    // 或 agent 退出但未写出有效结果时，定期用同一 sessionId 重新发送“继续执行/追问结果”提示词，
    // 直到写出有效 agent-result.json 或任务总超时。
    const runDirectAiWithNudge = async ({ buildSpec }) => {
      let attempt = 0;
      let lastRes = null;
      let continueText = tLang(task.language, 'sched.prompt.continue_nudge');
      const missingFailure = (res) => ({
        ...(res || {}),
        exitCode: res && res.exitCode !== 0 && res.exitCode != null ? res.exitCode : 1,
        error: (res && res.error) || 'agent-result-missing',
        timedOut: !!(res && res.timedOut),
      });
      for (;;) {
        if (attempt > 0 && ((Number.isFinite(deadline) && remaining() <= 1) || (Number.isFinite(wallDeadline) && remainingWall() <= 1))) {
          return missingFailure(lastRes);
        }
        let nudged = false;
        let settled = false;
        const trigger = () => {
          if (settled) return false;
          nudged = true;
          try { runner.stop(job.jobId); } catch { /* ignore */ }
          return true;
        };
        controls.set(job.jobId, { type: 'direct', trigger });
        const sessionId = String(ngaSessionId || (task.ai && task.ai.sessionId) || '');
        const spec = buildSpec({ attempt, sessionId, continueText });
        const res = await runner.run({
          runId: job.jobId,
          spec,
          logPath,
          timeoutMs: Number.isFinite(deadline) ? remaining() : 0,
          onData: captureSessionId,
        });
        settled = true;
        lastRes = res;
        if (res.spawnError || res.timedOut) return res;
        const ar = readAgentResult(agentResultPath);
        if (ar && ar.present && ar.valid) return res;
        const canContinue = !!(ngaSessionId || sessionId);
        if (!nudged && !canContinue) return res;
        try {
          const cur = queue.getJob ? await queue.getJob(job.jobId) : null;
          if (cur && cur.status != null && Number(cur.status) !== S.RUNNING) return res;
        } catch { /* best-effort */ }
        if ((Number.isFinite(deadline) && remaining() <= 1) || (Number.isFinite(wallDeadline) && remainingWall() <= 1)) {
          return attempt > 0 ? missingFailure(res) : res;
        }
        if (!nudged && attempt > 0 && resultWaitMs > 0) {
          const wait = Number.isFinite(wallDeadline) ? Math.min(resultWaitMs, Math.max(0, remainingWall())) : resultWaitMs;
          try { fs.appendFileSync(logPath, `[nudge] agent exited without valid result, retry with same session in ${wait}ms (attempt ${attempt + 1})\n`, 'utf8'); } catch { /* ignore */ }
          if (wait > 0) await sleep(wait);
        }
        attempt += 1;
        continueText = nudged
          ? tLang(task.language, 'sched.prompt.continue_nudge')
          : tLang(task.language, 'sched.prompt.result_inquiry', { agentResultPath });
        try {
          fs.appendFileSync(
            logPath,
            `[nudge] ${nudged ? 'monitor requested continue' : 'agent not done'}, resend prompt with same session (attempt ${attempt})\n`,
            'utf8',
          );
        } catch { /* ignore */ }
      }
    };
    try {
      if (task.type === 'docs') {
        const dirs = (typeof docDirs === 'function' ? docDirs() : []) || [];
        if (!dirs.length) {
          // 还没在「代码统计 → 更新文档」勾选目录：按空跑成功处理，避免每分钟刷失败记录
          status = S.SUCCESS;
          result = { exitCode: 0, durationMs: now() - startedAt, reason: 'no-dirs' };
        } else {
          const r = await updateGitDirs(dirs, { autoRebase: true });
          const failed = r.results.filter((x) => !x.ok);
          status = failed.length ? S.FAILED : S.SUCCESS;
          result = {
            exitCode: failed.length ? 1 : 0,
            error: failed.length ? failed.map((f) => `${f.dir}: ${f.message || f.code}`).join('\n') : null,
            durationMs: now() - startedAt,
            reason: failed.length ? 'failed' : 'success',
            docResults: r.results,
          };
          try {
            fs.mkdirSync(path.dirname(logPath), { recursive: true });
            fs.appendFileSync(logPath, r.results.map((x) => `[${x.ok ? 'ok' : 'fail'}] ${x.dir}\n${x.message || ''}`).join('\n\n') + '\n', 'utf8');
          } catch { /* best-effort */ }
          if (runUsDev) {
            try {
              const usDev = await runUsDev({
                runner, aiBin: effAiBin, agentId: effAgentId, opencodeDataDir, job, runId: job.jobId,
                logDir: ctx.outputDir, deadline, remaining, now,
                docResults: r.results,
              });
              if (usDev) {
                result.usDev = usDev;
                if (usDev.failed > 0) status = S.FAILED;
              }
            } catch (e) {
              result.usDev = { items: [], failed: 1, error: String(e?.message || e) };
              status = S.FAILED;
            }
          }
        }
      } else if (task.type === 'shell') {
        const shellRes = await runner.run({
          runId: job.jobId,
          spec: buildSpawnSpec(task, { cwd, runContextPath: ctx.contextPath }),
          logPath,
          timeoutMs: Number.isFinite(deadline) ? remaining() : 0,
        });
        if (shellRes.spawnError || shellRes.timedOut || shellRes.exitCode !== 0) {
          status = S.FAILED;
          result = {
            exitCode: shellRes.exitCode ?? null,
            shellExitCode: shellRes.exitCode ?? null,
            error: shellRes.error || (shellRes.timedOut ? 'timeout' : 'shell-failed'),
            durationMs: now() - startedAt,
            reason: shellRes.timedOut ? 'timeout' : 'shell-failed',
          };
        } else if (task.noAi) {
          // 纯命令任务：只执行命令，不把 stdout 再喂给 AI。
          status = S.SUCCESS;
          result = { exitCode: 0, shellExitCode: 0, reason: 'success', durationMs: now() - startedAt };
        } else {
          const prompt = stripAnsi(shellRes.stdout || '').trim();
          if (!prompt) {
            status = S.FAILED;
            result = { exitCode: 0, shellExitCode: 0, error: 'empty-output', durationMs: now() - startedAt, reason: 'empty-output' };
          } else {
            const taskWorkflowPath = writeTaskWorkflowFile({ tempRoot, cwd, task, prompt });
            const promptFile = writePromptFile(ctx.promptPath, promptWithOutput(prompt, ctx, task.language));
            const aiRes = await runDirectAiWithNudge({
              buildSpec: ({ attempt, sessionId, continueText }) => {
                if (attempt > 0) {
                  const continuePrompt = promptWithOutput(continueText, ctx, task.language);
                  return buildSpawnSpec(
                    { type: 'ai', language: task.language, ai: { source: 'prompt', prompt: continuePrompt, ...(sessionId ? { sessionId } : {}) } },
                    {
                      cwd, aiPrompt: continuePrompt, aiBin: effAiBin, agent: agentCfg, opencodeDataDir,
                      runContextPath: ctx.contextPath, jobCallback: callback, jsonFormat: true,
                    },
                  );
                }
                return buildSpawnSpec({ type: 'ai', language: task.language, ai: { source: 'prompt' } }, {
                  cwd, aiPrompt: prompt, aiBin: effAiBin, agent: agentCfg, opencodeDataDir,
                  runContextPath: ctx.contextPath, jobCallback: callback, promptFilePath: promptFile, jsonFormat: true,
                });
              },
            });
            status = aiRes.spawnError || aiRes.timedOut || aiRes.exitCode !== 0 ? S.FAILED : S.SUCCESS;
            result = {
              exitCode: aiRes.exitCode ?? null,
              shellExitCode: shellRes.exitCode ?? 0,
              aiExitCode: aiRes.exitCode ?? null,
              error: aiRes.error || (aiRes.timedOut ? 'timeout' : null),
              durationMs: now() - startedAt,
              reason: aiRes.timedOut ? 'timeout' : (aiRes.exitCode === 0 ? 'success' : 'failed'),
              ...(taskWorkflowPath ? { workflowPath: taskWorkflowPath } : {}),
            };
          }
        }
      } else if (task.type === 'codegen') {
        if (typeof runCodegen !== 'function') {
          status = S.FAILED;
          result = { exitCode: null, error: 'no-codegen', durationMs: now() - startedAt, reason: 'failed' };
        } else {
          const r = await runCodegen({
            task, job, run, ctx, runner, aiBin: effAiBin, agentId: effAgentId, opencodeDataDir,
            logPath, deadline, remaining, now, logger,
            stateFile: path.join(ctx.outputDir, 'workflow-state.json'),
          });
          status = r && r.ok ? S.SUCCESS : S.FAILED;
          result = {
            exitCode: r && r.ok ? 0 : 1,
            error: (r && r.error) || null,
            durationMs: now() - startedAt,
            reason: r && r.ok ? 'success' : 'failed',
            ...((r && r.result) || {}),
          };
        }
      } else if (task.type === 'init') {
        if (typeof runInit !== 'function') {
          status = S.FAILED;
          result = { exitCode: null, error: 'no-init', durationMs: now() - startedAt, reason: 'failed' };
        } else {
          const r = await runInit({
            task, job, run, ctx, runner, aiBin: effAiBin, agentId: effAgentId, opencodeDataDir,
            logPath, deadline, remaining, now, logger,
          });
          status = r && r.ok ? S.SUCCESS : S.FAILED;
          result = {
            exitCode: r && r.ok ? 0 : 1,
            error: (r && r.error) || null,
            durationMs: now() - startedAt,
            reason: r && r.ok ? 'success' : 'failed',
            ...((r && r.result) || {}),
          };
        }
      } else if (task.type === 'docscan') {
        if (typeof runDocAnalyze !== 'function') {
          status = S.FAILED;
          result = { exitCode: null, error: 'no-docscan', durationMs: now() - startedAt, reason: 'failed' };
        } else {
          const r = await runDocAnalyze({
            task, job, run, ctx, runner, aiBin: effAiBin, agentId: effAgentId, opencodeDataDir,
            logPath, deadline, remaining, now, logger,
          });
          status = r && r.ok ? S.SUCCESS : S.FAILED;
          result = {
            exitCode: r && r.ok ? 0 : 1,
            error: (r && r.error) || null,
            durationMs: now() - startedAt,
            reason: r && r.ok ? 'success' : 'failed',
            ...((r && r.result) || {}),
          };
        }
      } else if (task.ai && task.ai.workflowDir && fs.existsSync(task.ai.workflowDir)) {
        // 一次性 AI 任务：只带「引导词 + 提示词目录指针」。
        // 先执行引导词（若配置），再按共享提示词目录从前到后执行；不拷贝共享提示词。
        const wfDir = String(task.ai.workflowDir);
        const projectCwd = String(task.ai.workflowProjectCwd || '').trim() || cwd;
        writeWorkflowDirHintFile(wfDir, projectCwd, task.language || '');
        const guide = task.ai.guide ? String(task.ai.prompt || '').trim() : '';
        let gateOk = true;
        if (guide) {
          const bootFile = writePromptFile(ctx.promptPath, promptWithOutput(guide, ctx, task.language));
          const bootRes = await runner.run({
            runId: job.jobId,
            spec: buildSpawnSpec(task, { cwd, aiPrompt: guide, aiBin: effAiBin, agent: agentCfg, opencodeDataDir, runContextPath: ctx.contextPath, jobCallback: callback, promptFilePath: bootFile, jsonFormat: true }),
            logPath,
            timeoutMs: Number.isFinite(deadline) ? remaining() : 0,
            onData: captureSessionId,
          });
          if (bootRes.spawnError || bootRes.timedOut || bootRes.exitCode !== 0) {
            gateOk = false;
            status = S.FAILED;
            result = {
              exitCode: bootRes.exitCode ?? null,
              aiExitCode: bootRes.exitCode ?? null,
              error: bootRes.error || (bootRes.timedOut ? 'timeout' : 'bootstrap-failed'),
              durationMs: bootRes.durationMs ?? (now() - startedAt),
              reason: bootRes.timedOut ? 'timeout' : 'bootstrap-failed',
            };
          }
        }
        if (gateOk) {
          const wfClaude = isClaudeAgent(agentCfg);
          const wfFamily = agentRunFamily(agentCfg) || (wfClaude ? 'claude' : '');
          let wfArgsTpl;
          if (String(agentCfg.runArgs || '').trim()) wfArgsTpl = resolveAgentRunArgsTemplate(agentCfg);
          else if (wfClaude) wfArgsTpl = '-p {prompt}';
          else {
            const profile = task.ai && task.ai.agent ? String(task.ai.agent).trim() : '';
            wfArgsTpl = `run${profile ? ` --agent ${profile}` : ''} --format json {prompt}`;
          }
          const wfEnv = {
            ...AGENT_ENV,
            ...((task.ai && task.ai.env && typeof task.ai.env === 'object' && !Array.isArray(task.ai.env)) ? task.ai.env : {}),
            ...(opencodeDataDir ? { XDG_DATA_HOME: opencodeDataDir } : {}),
            DEVFLOW_CONTINUE_NUDGE_FILE: path.join(ctx.outputDir, 'continue-nudge.json'),
            ...(callback ? { DEVFLOW_JOB_ID: callback.jobId, DEVFLOW_JOB_TOKEN: callback.token, DEVFLOW_JOB_CALLBACK: callback.url } : {}),
            ...(ctx.contextPath ? { DEVFLOW_RUN_CONTEXT: ctx.contextPath } : {}),
            ...(ctx.agentResultPath ? { DEVFLOW_AGENT_RESULT_PATH: ctx.agentResultPath } : {}),
            DEVFLOW_CODEGEN_AGENT: effAiBin,
            DEVFLOW_CODEGEN_ARGS: wfArgsTpl,
            ...(wfFamily ? { DEVFLOW_CODEGEN_AGENT_FAMILY: wfFamily } : {}),
          };
          const wfStatePath = path.join(ctx.outputDir, 'workflow-state.json');
          const wfPromptLog = path.join(ctx.outputDir, 'prompts.json');
          const wfArgs = [RUN_WORKFLOW_STEPS, `--dir=${path.dirname(wfDir)}`, `--workflow=${path.basename(wfDir)}`, `--cwd=${cwd}`, `--state=${wfStatePath}`, `--prompt-log=${wfPromptLog}`];
          if (task.language) wfArgs.push(`--language=${task.language}`);
          if (ngaSessionId) wfArgs.push(`--session=${ngaSessionId}`);
          if (Number.isInteger(task.ai && task.ai.workflowStart)) wfArgs.push(`--start=${task.ai.workflowStart}`);
          const wfRes = await runner.run({
            runId: job.jobId,
            spec: { bin: process.execPath, args: wfArgs, cwd, env: wfEnv },
            logPath,
            timeoutMs: Number.isFinite(deadline) ? remaining() : 0,
            onData: captureSessionId,
          });
          let wfState = null;
          try {
            const st = JSON.parse(fs.readFileSync(wfStatePath, 'utf8'));
            if (st && typeof st === 'object') wfState = st;
          } catch { wfState = null; }
          if (wfState && wfState.sessionId && !ngaSessionId) ngaSessionId = String(wfState.sessionId);
          if (ngaSessionId && typeof agentRegistry?.recordSession === 'function') {
            try {
              agentRegistry.recordSession(ngaSessionId, {
                source: 'workflow', agentId: effAgentId || '', agentCmd: effAiBin,
                jobId: job.jobId, cwd, name: task.name || '',
                ...(opencodeDataDir ? { env: { XDG_DATA_HOME: opencodeDataDir } } : {}),
              });
            } catch { /* best-effort */ }
          }
          status = wfRes.spawnError || wfRes.timedOut || wfRes.exitCode !== 0 ? S.FAILED : S.SUCCESS;
          result = {
            exitCode: wfRes.exitCode ?? null,
            aiExitCode: wfRes.exitCode ?? null,
            error: wfRes.error || (wfRes.timedOut ? 'timeout' : null),
            durationMs: wfRes.durationMs ?? (now() - startedAt),
            reason: wfRes.timedOut ? 'timeout' : (wfRes.exitCode === 0 ? 'success' : 'failed'),
            ...(effAgentId ? { agentId: effAgentId } : {}),
            ...(wfState ? { workflowState: wfState } : {}),
          };
        }
      } else {
        let prompt = null;
        if (task.ai?.source === 'command') prompt = aiPromptLoader(task.ai.commandName) || '';
        else if (task.ai?.promptFile) {
          try { prompt = fs.readFileSync(String(task.ai.promptFile), 'utf8'); } catch { prompt = task.ai?.prompt || ''; }
        } else prompt = task.ai?.prompt || '';
        const taskWorkflowPath = !(task.ai && task.ai.workflowDir) ? writeTaskWorkflowFile({ tempRoot, cwd, task, prompt }) : '';
        const promptFile = task.ai?.source === 'prompt' ? writePromptFile(ctx.promptPath, promptWithOutput(prompt, ctx, task.language)) : null;
        const aiRes = await runDirectAiWithNudge({
          buildSpec: ({ attempt, sessionId, continueText }) => {
            if (attempt > 0) {
              const continuePrompt = promptWithOutput(continueText, ctx, task.language);
              const continueTask = {
                ...task, type: 'ai',
                ai: {
                  ...(task.ai && typeof task.ai === 'object' ? task.ai : {}),
                  source: 'prompt', commandName: '', prompt: continuePrompt,
                  ...(sessionId ? { sessionId } : {}),
                },
              };
              return buildSpawnSpec(continueTask, {
                cwd, aiPrompt: continuePrompt, aiBin: effAiBin, agent: agentCfg, opencodeDataDir,
                runContextPath: ctx.contextPath, jobCallback: callback, jsonFormat: true,
              });
            }
            return buildSpawnSpec(task, {
              cwd, aiPrompt: prompt, aiBin: effAiBin, agent: agentCfg, opencodeDataDir,
              runContextPath: ctx.contextPath, jobCallback: callback, promptFilePath: promptFile, jsonFormat: true,
            });
          },
        });
        status = aiRes.spawnError || aiRes.timedOut || aiRes.exitCode !== 0 ? S.FAILED : S.SUCCESS;
        result = {
          exitCode: aiRes.exitCode ?? null,
          aiExitCode: aiRes.exitCode ?? null,
          error: aiRes.error || (aiRes.timedOut ? 'timeout' : null),
          durationMs: aiRes.durationMs ?? (now() - startedAt),
          reason: aiRes.timedOut ? 'timeout' : (aiRes.exitCode === 0 ? 'success' : 'failed'),
          ...(taskWorkflowPath ? { workflowPath: taskWorkflowPath } : {}),
        };
      }
    } catch (e) {
      result = { exitCode: null, error: String(e?.message || e), durationMs: now() - startedAt, reason: 'failed' };
    } finally {
      if (cwd) result.cwd = cwd;
      if (effAgentId && !result.agentId) result.agentId = effAgentId;
      if (!result.workflowPath) {
        const wf = String((task.ai && task.ai.workflowDir) || task.workflowDir || (task.codegen && task.codegen.subtaskDir) || '').trim();
        if (wf) result.workflowPath = wf;
      }
      if (ngaSessionId) result.ngaSessionId = ngaSessionId;
      running.delete(job.jobId);
      callbacks.delete(job.jobId);
      controls.delete(job.jobId);
    }

    // 一次性任务：本次执行完成后打完成标记，清理期按当前保留天数计算（成功/失败/中止都算）。
    if (task.once) {
      try { store.updateTask(task.id, { completedAt: now(), deleteAfter: null }); } catch { /* ignore */ }
      // 把本次会话绑定回派生它的定时任务；下次到点派生的一次性任务复用最近 session。
      if (task.timerTaskId && ngaSessionId) {
        try { store.updateTask(task.timerTaskId, { lastSessionId: ngaSessionId }); } catch { /* ignore */ }
      }
    }

    const cur = queue.getJob ? await queue.getJob(job.jobId).catch(() => null) : null;
    if (cur && cur.status !== S.RUNNING) {
      onEvent('run-end', { jobId: job.jobId, taskId: task.id, status: cur.status });
      return;
    }
    let agentResult = readAgentResult(agentResultPath);
    // 工作流由 run-workflow-steps 脚本自行做结果采集与追问，这里只处理普通 AI/命令转 AI 任务
    const usesAgent = (task.type === 'ai' || (task.type === 'shell' && !task.noAi))
      && !(task.ai && task.ai.workflowDir);
    if (usesAgent && !agentResult.valid) {
      const sid = String(ngaSessionId || (task.ai && task.ai.sessionId) || '');
      if (sid) {
        try {
          const inquiryText = tLang(task.language, 'sched.prompt.result_inquiry', { agentResultPath });
          const inquiryTask = {
            ...task, type: 'ai',
            ai: { ...(task.ai || {}), source: 'prompt', prompt: '', sessionId: sid, guide: false },
          };
          const spec = buildSpawnSpec(inquiryTask, {
            cwd, aiPrompt: inquiryText, aiBin: effAiBin, agent: agentCfg, opencodeDataDir,
            runContextPath: ctx.contextPath, jobCallback: callback, jsonFormat: true,
          });
          await runner.run({
            runId: job.jobId, spec, logPath,
            timeoutMs: Number.isFinite(deadline) ? remaining() : 0,
            onData: captureSessionId,
          });
          agentResult = readAgentResult(agentResultPath);
        } catch { /* best-effort：询问失败仍按原有状态判定 */ }
      }
    }
    const aiResult = readAiResult(ctx.resultPath);
    const aiStatus = aiStatusOf(aiResult);
    if (aiStatus !== null) status = aiStatus;
    if (agentResult.present) {
      const ok = !!(agentResult.valid && agentResult.ok);
      if (!ok) {
        status = S.FAILED;
        if (!result.error) result.error = agentResultError(agentResult);
      } else if (status !== S.SUCCESS) {
        status = S.FAILED;
      }
      result = {
        ...result,
        agentResult: agentResult.data || null,
        agentResultStatus: ok ? 'success' : 'failed',
      };
    } else {
      result = { ...result, agentResultMissing: true };
    }
    const statusText = status === S.SUCCESS ? 'success' : 'failed';
    try { writeAiReport(store, task, job.jobId, aiBuf); } catch { /* best-effort */ }
    let info = null;
    try {
      info = ensureReport({
        store, task,
        run: { ...run, status, exitCode: result.exitCode, durationMs: result.durationMs, error: result.error },
        result,
        reportPathHint: aiResult.reportPath || aiResult.reportFile || null,
      });
    } catch (e) { logger?.error?.('scheduler report failed', e); }
    const reportMarkdown = (readReport(store, info?.reportFile) || '').slice(0, SCHED_REPORT_MAX_BYTES);
    const reported = parseResult(cur);
    const reportPath = info?.reportFile ? store.reportPath(info.reportFile) : null;
    const reportUrl = info?.reportFile
      ? `${shareBase}/api/scheduler/jobs/${encodeURIComponent(job.jobId)}/report`
      : null;
    const archive = archiveReport({
      store, task, jobId: job.jobId, reportFile: info?.reportFile || null,
      result: { status: statusText, error: result.error || null }, now: now(),
    });
    const final = {
      ...result,
      ...reported,
      ...aiResult,
      status: statusText,
      statusCode: status,
      reportId: archive.reportId,
      reportArchivePath: archive.reportArchivePath || null,
      reportArchiveFile: archive.reportArchiveFile || null,
      reportFile: info?.reportFile || reported.reportFile || null,
      reportPath,
      reportUrl,
      reportMarkdown: reportMarkdown || reported.reportMarkdown || String(aiResult.reportMarkdown || ''),
      logPath,
    };
    try {
      writeRunResult({
        store, task, run,
        data: {
          ...aiResult,
          status: statusText,
          statusCode: status,
          writer: 'app',
          finishedAt: now(),
          durationMs: final.durationMs ?? null,
          exitCode: final.exitCode ?? null,
          error: final.error || null,
          reason: final.reason || null,
          reportId: final.reportId,
          reportFile: final.reportFile,
          reportPath,
          reportUrl,
          reportArchivePath: final.reportArchivePath,
          reportArchiveFile: final.reportArchiveFile,
          ...(final.workflowPath ? { workflowPath: final.workflowPath } : {}),
          ngaSessionId: final.ngaSessionId || null,
          ...(final.agentResult !== undefined ? { agentResult: final.agentResult, agentResultStatus: final.agentResultStatus } : {}),
          logPath,
        },
      });
    } catch (e) {
      logger?.error?.('scheduler result.json write failed', e);
    }
    await queue.complete(job.jobId, { status, runtime: result.durationMs, workIP: worker.hostport, result: final });
    onEvent('run-end', { jobId: job.jobId, taskId: task.id, status });
  }

  async function runOnce(partitionId) {
    const loop = loops.get(partitionId) || {};
    if (stopped || loop.busy) return;
    loop.busy = true;
    loops.set(partitionId, loop);
    try {
      const job = await queue.claim({ partitionId, worker });
      if (job) await execute(job);
    } catch (e) {
      logger?.error?.('scheduler consumer failed', e);
    } finally {
      loop.busy = false;
    }
  }

  // 急件通道：跨分区领取 weight>=urgentMinWeight 的排队作业，与分区 loop 并行执行，不受分区 busy 限制。
  async function runUrgentOnce() {
    if (stopped || urgent.busy || typeof queue.claimUrgent !== 'function') return;
    urgent.busy = true;
    try {
      while (!stopped && urgent.running < urgentConcurrency) {
        const job = await queue.claimUrgent({ worker, minWeight: urgentMinWeight });
        if (!job) break;
        urgent.running += 1;
        void execute(job)
          .catch((e) => logger?.error?.('scheduler urgent consumer failed', e))
          .finally(() => {
            urgent.running = Math.max(0, urgent.running - 1);
            void runUrgentOnce();
          });
      }
    } catch (e) {
      logger?.error?.('scheduler urgent consumer failed', e);
    } finally {
      urgent.busy = false;
    }
  }

  function ensureUrgentLoop() {
    if (urgent.timer || stopped) return;
    urgent.timer = setInterval(() => { void runUrgentOnce(); }, pollMs);
    urgent.timer.unref?.();
    void runUrgentOnce();
  }

  // 新作业入队后立即触发对应分区领取，避免默认轮询间隔带来的调度延迟。
  function wake(partitionId) {
    if (stopped) return false;
    const loop = loops.get(partitionId);
    if (!loop || loop.busy) return false;
    void runOnce(partitionId);
    return true;
  }

  function setPartitions(ids) {
    for (const [pid, loop] of loops) {
      if (!ids.includes(pid)) { clearInterval(loop.timer); loops.delete(pid); }
    }
    for (const pid of ids) {
      if (loops.has(pid)) continue;
      const loop = { busy: false, timer: null };
      loops.set(pid, loop);
      loop.timer = setInterval(() => { void runOnce(pid); }, pollMs);
      loop.timer.unref?.();
      void runOnce(pid);
    }
    ensureUrgentLoop();
  }

  async function stopJob(jobId) {
    const h = running.get(jobId);
    if (h) runner.stop(jobId);
    await queue.complete(jobId, { status: S.FAILED, runtime: null, workIP: worker.hostport, result: { error: 'cancelled', reason: 'cancelled' } });
    return true;
  }

  async function stopTask(taskId) {
    const jobs = await queue.listJobs({ taskIds: [taskId], status: S.RUNNING, limit: 1 });
    const job = jobs[0];
    if (!job) return false;
    return stopJob(job.jobId);
  }

  function verifyJobToken(jobId, token) {
    if (!jobId || !token) return false;
    const cur = callbacks.get(String(jobId));
    return !!cur && cur === String(token);
  }

  function stop() {
    stopped = true;
    for (const loop of loops.values()) clearInterval(loop.timer);
    loops.clear();
    if (urgent.timer) { clearInterval(urgent.timer); urgent.timer = null; }
    callbacks.clear();
  }
  function isJobRunning(jobId) {
    const id = String(jobId || '');
    if (!id) return false;
    if (running.has(id)) return true;
    try { return !!(runner && typeof runner.isRunning === 'function' && runner.isRunning(id)); } catch { return false; }
  }

  return { execute, runOnce, runUrgentOnce, wake, setPartitions, stopJob, stopTask, handleCallback, verifyJobToken, nudgeJob, stop, isJobRunning, runningJobIds: () => [...running.keys()] };
}
