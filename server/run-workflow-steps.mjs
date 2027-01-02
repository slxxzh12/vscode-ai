// 按顺序执行一个工作流的所有步骤（提示词），从前往后逐条跑（运行时脚本，随绿色包发布）。
// 用法：
//   node server/run-workflow-steps.mjs --dir=<工作流根目录> --workflow=<工作流目录名> [--cwd=<代码仓>] \
//        [--until=<截止步骤名>] [--context=<注入到每步前的上下文>] [--agent=opencode] [--agent-args="run {prompt}"]
// 说明：步骤按 .md 文件名数字前缀升序；每条提示词交给 Agent 执行，某步失败即停；
//      --until 指定的步骤（不含）之前停止；--context 会前置到每一步提示词。
//      每一步会监控输出空闲时间，超过 --idle-continue-ms（默认 5 分钟）无任何输出则重启该步 Agent 继续（默认最多 3 次）。
//      配置了 --agent-result 时，每步必须在该文件写出 status=success 才算完成；结果缺失/无效/失败时
//      会用同一 session 重新打开会话继续询问（首次立即，之后每 --result-wait-ms 定期重试，默认 2 分钟），
//      全部步骤都 success 才结束，避免 Agent 中途停下被误判为完成。
// 可用环境变量覆盖：DEVFLOW_CODEGEN_AGENT / DEVFLOW_CODEGEN_ARGS（含 {prompt} 占位）、
//      DEVFLOW_CODEGEN_IDLE_MS、DEVFLOW_CODEGEN_MAX_RETRIES、DEVFLOW_CODEGEN_RESULT_WAIT_MS。
import fs from 'node:fs';
import path from 'node:path';
import { randomUUID } from 'node:crypto';
import { spawn, spawnSync } from 'node:child_process';
import { readWorkflowsDir } from './workflow-store.js';
import { tLang } from './i18n.js';
import { readAgentResult, agentResultError } from './agent-result.js';
import { wrapCmdBin } from './win-spawn.js';
import { resolveAgentBin } from './collaboration/agent-stats.js';
import { withAgentEnv } from './agent-env.js';
import { WORKFLOW_HINT_FILE } from './workflow-guard.js';

export const DEFAULT_IDLE_CONTINUE_MS = 5 * 60 * 1000;
// 0 表示不限制自动续跑次数（由任务总超时兜底，避免任务因空闲重试耗尽而失败）
export const DEFAULT_MAX_CONTINUE_RETRIES = 0;
// 结果缺失/无效时定期重开同一会话继续询问的间隔（毫秒）
export const DEFAULT_RESULT_WAIT_MS = 2 * 60 * 1000;

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

function arg(name, def = '') {
  const a = process.argv.find((x) => x.startsWith('--' + name + '='));
  return a ? a.slice(name.length + 3) : def;
}

// 从 Agent 输出提取 sessionID：只认独立成行的 JSON 事件（opencode --format json 每行一个），
// 避免把工具输出/测试源码里的 `"sessionID":"ses_a"` 片段误当成真实会话 ID。
export function extractSessionId(text) {
  const raw = String(text || '');
  for (const rawLine of raw.split(/\r?\n/)) {
    const line = rawLine.replace(/\u001b\[[0-9;?]*[A-Za-z]/g, '').trim();
    if (!line.startsWith('{')) continue;
    try {
      const obj = JSON.parse(line);
      const sid = obj && (obj.sessionID || obj.sessionId);
      if (typeof sid === 'string' && sid.trim()) return sid.trim();
    } catch { /* not a JSON event line */ }
  }
  return '';
}

export function withSession(args, session, flag = '--session') {
  if (!session) return args;
  if (flag === 'codex') {
    if (args.includes('resume')) return args;
    const out = args.slice();
    const at = out.indexOf('exec');
    if (at >= 0) out.splice(at + 1, 0, 'resume', session);
    else out.push('resume', session);
    return out;
  }
  if (args.includes(flag)) return args;
  if (flag === '--resume' && args.includes('--session-id')) return args;
  const out = args.slice();
  // Claude 系（--resume）把全局选项放在 runArgs 之前，避免 `-p` 吃掉会话参数
  if (flag === '--resume') out.unshift(flag, session);
  else out.splice(1, 0, flag, session);
  return out;
}

function withNewSessionId(args, session) {
  if (!session || args.includes('--session-id') || args.includes('--resume')) return args;
  const out = args.slice();
  // Claude 系全局选项放在 runArgs 之前（如 `--session-id <id> -p <prompt>`）
  out.unshift('--session-id', session);
  return out;
}

function writeState(file, state) {
  if (!file) return;
  try {
    fs.mkdirSync(path.dirname(file), { recursive: true });
    const tmp = file + '.tmp';
    fs.writeFileSync(tmp, JSON.stringify(state, null, 2) + '\n', 'utf8');
    fs.renameSync(tmp, file);
  } catch { /* best-effort */ }
}

// 纯计算：按 until 截止、注入 context，返回 [{ stage, prompt }]。
export function buildSteps(dir, workflow, { until = '', context = '', language = '' } = {}) {
  const all = readWorkflowsDir(dir, console, language ? { language } : {});
  const wf = all.find((w) => w.id === workflow || w.label === workflow)
    || all.find((w) => String(w.id).includes(workflow) || String(w.label).includes(workflow));
  if (!wf) return [];
  const workflowDir = path.resolve(wf.dir || path.join(dir, wf.id || workflow));
  const untilLabels = new Set();
  if (until) {
    untilLabels.add(until);
    untilLabels.add(until.toLowerCase());
    if (until === '\u63d0\u4ea4\u4ee3\u7801') {
      for (const x of [
        'commit code', '400_commit_code.md',
        'push\u4ee3\u7801\u5230\u5206\u652f', '400_push\u4ee3\u7801\u5230\u5206\u652f.md',
        'push code to branch', '400_push_code_to_branch.md',
      ]) untilLabels.add(x.toLowerCase());
    }
  }
  const raw = [];
  for (const st of wf.stages || []) {
    const label = st.label || st.id;
    if (until && (untilLabels.has(label) || untilLabels.has(String(label).toLowerCase()) || untilLabels.has(String(st.id || '').toLowerCase()))) break;
    for (const p of st.prompts || []) {
      if (!p || !p.trim()) continue;
      raw.push({ id: String(st.id || ''), stage: label, text: p });
    }
  }
  // 000_系统提示词 是自动生成的目录提示，不是可执行任务；单列为一步会让 Claude 等
  // agentic CLI 在「没有任务」时自行翻仓库找活干。这里把它合并进紧随其后的首个真实步骤。
  const isHintStep = (s) => String(s.id || '').split('/').pop() === WORKFLOW_HINT_FILE;
  const merged = [];
  let pendingHint = '';
  for (const s of raw) {
    if (isHintStep(s)) {
      pendingHint = pendingHint ? `${pendingHint}\n\n${s.text}` : s.text;
      continue;
    }
    const hinted = !!pendingHint;
    const text = hinted ? `${pendingHint}\n\n---\n\n${s.text}` : s.text;
    pendingHint = '';
    merged.push({ ...s, text, hinted });
  }
  if (!merged.length && pendingHint) merged.push({ id: WORKFLOW_HINT_FILE, stage: '系统提示词', text: pendingHint, hinted: false });
  return merged.map((s) => ({
    id: s.id,
    stage: s.stage,
    prompt: context ? `${context}\n\n---\n\n${s.text}` : s.text,
    workflowDir,
    ...(s.hinted ? { hinted: true } : {}),
  }));
}

function killTree(child) {
  if (!child) return;
  try {
    if (process.platform === 'win32' && child.pid) {
      spawnSync('taskkill', ['/PID', String(child.pid), '/T', '/F'], { stdio: 'ignore', windowsHide: true });
    } else {
      child.kill('SIGKILL');
    }
  } catch { /* ignore */ }
}

// 运行一步 Agent；若长时间无输出则杀掉并从同一命令重试，避免卡死。
const DEFAULT_CONTINUE_PROMPT = '请先汇报当前进展与已完成的结果；如果遇到异常或卡住请说明原因；然后继续执行当前步骤，不要停下来等待用户输入，直到完成当前步骤。';

export function isTransientAgentFailure(text) {
  return /Transport:|ECONNRESET|ETIMEDOUT|ECONNREFUSED|ENOTFOUND|EPIPE|socket hang up|socket connection was closed|event stream disconnected|Timed out connecting to server/i.test(String(text || ''));
}

export function runAgentStep({
  agent, args, cwd, label = '',
  idleMs = DEFAULT_IDLE_CONTINUE_MS, maxRestarts = DEFAULT_MAX_CONTINUE_RETRIES,
  out = process.stdout, err = process.stderr, now = Date.now, onData = null,
  sessionFile = '', retryArgs = null, resultPath = '', heartbeatMs = 0, sessionFlag = '--session',
  nudgeFile = '',
} = {}) {
  return new Promise((resolve) => {
    let restarts = 0;
    let finished = false;
    const hbMs = Number(heartbeatMs) > 0 ? Number(heartbeatMs) : Number(idleMs) || 0;
    const readNudgeStamp = () => {
      if (!nudgeFile) return 0;
      try { return fs.statSync(nudgeFile).mtimeMs || 0; } catch { return 0; }
    };
    let lastNudgeSeen = readNudgeStamp();

    function start() {
      let spawnArgs = restarts > 0 && Array.isArray(retryArgs) && retryArgs.length ? retryArgs : args;
      if (sessionFile) {
        try {
          const sid = String(fs.readFileSync(sessionFile, 'utf8') || '').trim();
          if (sid) spawnArgs = withSession(spawnArgs, sid, sessionFlag);
        } catch { /* ignore */ }
      }
      let child;
      try {
        let bin = agent;
        try { bin = resolveAgentBin(agent) || agent; } catch { bin = agent; }
        const wrapped = wrapCmdBin(bin, spawnArgs);
        child = spawn(wrapped.bin, wrapped.args, { cwd, stdio: ['ignore', 'pipe', 'pipe'], windowsHide: true, env: withAgentEnv() });
      } catch (e) {
        finished = true;
        resolve({ error: e, status: 1, restarts });
        return;
      }
      let lastOutput = now();
      let idleTimer = null;
      let heartbeatTimer = null;
      let nudgeTimer = null;
      let killedForRetry = false;
      let successSeen = false;
      let outputTail = '';
      const stopIdle = () => {
        if (idleTimer) { clearInterval(idleTimer); idleTimer = null; }
        if (heartbeatTimer) { clearInterval(heartbeatTimer); heartbeatTimer = null; }
        if (nudgeTimer) { clearInterval(nudgeTimer); nudgeTimer = null; }
      };
      const tailText = (limit = 300) => {
        const clean = outputTail.replace(/\u001b\[[0-9;?]*[A-Za-z]/g, '').replace(/\s+/g, ' ').trim();
        return clean.length > limit ? clean.slice(-limit) : clean;
      };
      const resultOk = () => {
        if (!resultPath) return false;
        try {
          const ar = readAgentResult(resultPath);
          return !!(ar && ar.present && ar.valid && ar.ok);
        } catch { return false; }
      };
      const askContinue = (reason) => {
        if (finished || killedForRetry || successSeen) return;
        if (maxRestarts > 0 && restarts >= maxRestarts) {
          try { err.write(`[run-workflow] ${label} ${reason}且已达重试上限（${maxRestarts} 次），停止\n`); } catch { /* ignore */ }
          stopIdle();
          finished = true;
          killTree(child);
          resolve({ status: 1, restarts });
          return;
        }
        restarts += 1;
        const cap = maxRestarts > 0 ? maxRestarts : '∞';
        const tail = tailText();
        try { out.write(`[run-workflow] ${label} ${reason}，要求 Agent 继续执行（第 ${restarts}/${cap} 次）\n`); } catch { /* ignore */ }
        try { out.write(`[run-workflow] ${label} 输出检查：${tail || '(无输出)'}\n`); } catch { /* ignore */ }
        killedForRetry = true;
        stopIdle();
        killTree(child);
        start();
      };

      if (idleMs > 0) {
        const tick = Math.max(50, Math.min(1000, Math.floor(idleMs / 4) || 50));
        idleTimer = setInterval(() => {
          if (finished) return;
          if (now() - lastOutput < idleMs) return;
          if (resultOk()) { successSeen = true; stopIdle(); return; }
          askContinue('空闲超时');
        }, tick);
      }
      // 后台定时检查：读取最近输出与结果约定；未看到成功结果就要求 Agent 继续往下跑。
      if (hbMs > 0) {
        heartbeatTimer = setInterval(() => {
          if (finished || killedForRetry) return;
          if (resultOk()) {
            if (!successSeen) {
              successSeen = true;
              try { out.write(`[run-workflow] ${label} 检测到成功结果，停止心跳续跑检查\n`); } catch { /* ignore */ }
            }
            stopIdle();
            return;
          }
          if (resultPath) askContinue('心跳检查未检测到成功结果');
          else {
            try { out.write(`[run-workflow] ${label} 心跳检查输出：${tailText() || '(无输出)'}\n`); } catch { /* ignore */ }
          }
        }, Math.max(50, hbMs));
      }
      // 外部监控触发：监控发现长时间无动作时写入 nudgeFile，这里立刻要求 Agent 继续执行。
      if (nudgeFile) {
        nudgeTimer = setInterval(() => {
          if (finished || killedForRetry) return;
          const stamp = readNudgeStamp();
          if (!stamp || stamp <= lastNudgeSeen) return;
          lastNudgeSeen = stamp;
          if (resultOk()) { successSeen = true; stopIdle(); return; }
          try { out.write(`[run-workflow] ${label} 收到监控继续执行提示\n`); } catch { /* ignore */ }
          askContinue('监控触发继续执行');
        }, 500);
        nudgeTimer.unref?.();
      }

      child.stdout?.on('data', (c) => {
        lastOutput = now();
        outputTail = (outputTail + String(c)).slice(-8192);
        try { out.write(c); } catch { /* ignore */ }
        try { onData?.(String(c)); } catch { /* ignore */ }
      });
      child.stderr?.on('data', (c) => {
        lastOutput = now();
        outputTail = (outputTail + String(c)).slice(-8192);
        try { err.write(c); } catch { /* ignore */ }
        try { onData?.(String(c)); } catch { /* ignore */ }
      });
      child.on('error', (e) => {
        if (killedForRetry || finished) return;
        stopIdle();
        finished = true;
        resolve({ error: e, status: 1, restarts, outputTail: tailText(2000) });
      });
      child.on('close', (code) => {
        stopIdle();
        if (killedForRetry || finished) return;
        finished = true;
        resolve({ status: typeof code === 'number' ? code : 1, restarts, outputTail: tailText(2000) });
      });
    }

    start();
  });
}

const isMain = import.meta.url === `file://${process.argv[1]}` || process.argv[1]?.endsWith('run-workflow-steps.mjs');
if (isMain) {
  const dir = arg('dir');
  const workflow = arg('workflow');
  const cwd = arg('cwd') || dir;
  const until = arg('until');
  const context = arg('context');
  const language = arg('language');
  const agent = arg('agent') || process.env.DEVFLOW_CODEGEN_AGENT || 'opencode';
  const argsTpl = arg('agent-args') || process.env.DEVFLOW_CODEGEN_ARGS || 'run {prompt}';
  const agentFamily = String(arg('agent-family') || process.env.DEVFLOW_CODEGEN_AGENT_FAMILY || '').trim().toLowerCase();
  const claudeFamily = agentFamily === 'claude';
  const codexFamily = agentFamily === 'codex';
  const sessionFlag = claudeFamily ? '--resume' : (codexFamily ? 'codex' : '--session');
  let session = arg('session');
  const sessionFile = arg('session-file') || process.env.DEVFLOW_CODEGEN_SESSION_FILE || '';
  const nudgeFile = arg('nudge-file') || process.env.DEVFLOW_CONTINUE_NUDGE_FILE || '';
  const agentResultPath = arg('agent-result') || process.env.DEVFLOW_AGENT_RESULT_PATH || '';
  const promptLogFile = arg('prompt-log') || process.env.DEVFLOW_PROMPT_LOG || '';
  const stateFile = arg('state');
  const start = Math.max(0, Number(arg('start')) || 0);
  const idleMs = Number(arg('idle-continue-ms') || process.env.DEVFLOW_CODEGEN_HEARTBEAT_MS || process.env.DEVFLOW_CODEGEN_IDLE_MS || DEFAULT_IDLE_CONTINUE_MS);
  const heartbeatMs = Number(arg('heartbeat-ms') || process.env.DEVFLOW_CODEGEN_HEARTBEAT_MS || idleMs || 0);
  const maxRestarts = Number(arg('max-continue-retries') || process.env.DEVFLOW_CODEGEN_MAX_RETRIES || DEFAULT_MAX_CONTINUE_RETRIES);
  const transientRetries = Math.max(0, Number(arg('transient-retries') || process.env.DEVFLOW_CODEGEN_TRANSIENT_RETRIES || 0) || 0);
  const transientRetryDelayMs = Math.max(0, Number(arg('transient-retry-delay-ms') || process.env.DEVFLOW_CODEGEN_TRANSIENT_RETRY_DELAY_MS || 5000) || 0);
  const resultWaitMs = Math.max(0, Number(arg('result-wait-ms') || process.env.DEVFLOW_CODEGEN_RESULT_WAIT_MS || DEFAULT_RESULT_WAIT_MS));
  const continuePrompt = arg('continue-prompt') || process.env.DEVFLOW_CODEGEN_CONTINUE_PROMPT || tLang(language, 'sched.prompt.continue_nudge') || DEFAULT_CONTINUE_PROMPT;
  if (!dir || !workflow) { console.error('缺少 --dir 或 --workflow'); process.exit(2); }

  const steps = buildSteps(dir, workflow, { until, context, language });
  if (!steps.length) { console.error('工作流没有可执行提示词：', workflow); process.exit(2); }
  if (start > steps.length) { console.error(`起始步骤超出范围：${start}/${steps.length}`); process.exit(2); }

  const readSessionFile = () => {
    if (!sessionFile) return '';
    try { return String(fs.readFileSync(sessionFile, 'utf8') || '').trim(); } catch { return ''; }
  };
  if (!session) session = readSessionFile();
  if (claudeFamily && session && !/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(String(session).trim())) {
    session = '';
  }
  // Claude 系（claudecode/codeagentcli）：新会话需用 `--session-id <uuid>` 指定会话 ID，
  // 续会话用 `--resume <uuid>`；这里先生成并落盘，保证后续步骤/续跑能精确接续同一会话。
  let claudeSessionFresh = false;
  if (claudeFamily && !session) {
    session = randomUUID();
    claudeSessionFresh = true;
    try {
      if (sessionFile) {
        fs.mkdirSync(path.dirname(sessionFile), { recursive: true });
        fs.writeFileSync(sessionFile, session, 'utf8');
      }
    } catch { /* ignore */ }
  }

  const state = {
    workflow,
    total: steps.length,
    startIndex: start,
    currentIndex: start,
    completedThrough: start - 1,
    sessionId: session || '',
    status: 'running',
    updatedAt: Date.now(),
  };

  const resultContract = agentResultPath
    ? tLang(language, 'sched.prompt.result_contract', { agentResultPath })
    : '';
  const withResultContract = (text) => (resultContract ? `${resultContract}\n\n---\n\n${text}` : text);
  const workflowDir = String((steps[0] && steps[0].workflowDir) || path.resolve(dir, workflow));
  const dirHint = tLang(language, 'workflow.dirHint', { dir: workflowDir, cwd });
  const hasHintStep = steps.some((s) => s.hinted || String(s.id || '').split('/').pop() === WORKFLOW_HINT_FILE);
  const withDirHint = (i, text) => (i === start && !hasHintStep ? `${dirHint}\n\n${text}` : text);
  if (promptLogFile) {
    try {
      const payload = {
        workflow, dir, cwd, agent, language: language || '',
        context: context || '',
        steps: steps.map((st, i) => ({ index: i, stage: st.stage || '', prompt: withResultContract(withDirHint(i, st.prompt || '')) })),
        updatedAt: Date.now(),
      };
      fs.mkdirSync(path.dirname(promptLogFile), { recursive: true });
      const tmp = promptLogFile + '.tmp';
      fs.writeFileSync(tmp, JSON.stringify(payload, null, 2) + '\n', 'utf8');
      fs.renameSync(tmp, promptLogFile);
    } catch { /* best-effort */ }
  }

  (async () => {
    console.log(`[run-workflow] ${workflow} · ${steps.length} 个步骤，从第 ${start + 1} 步开始，agent=${agent}`);
    const baseArgs = argsTpl.split(/\s+/).filter(Boolean);
    // Claude 系非交互执行：默认权限会拦截 Write/Bash 与 cwd 外的文件访问（工作流目录、agent-result.json
    // 都在 cwd 之外），需要放开权限并把这两个目录加入授权列表。
    const claudeAddDirs = [];
    if (claudeFamily) {
      if (dir) claudeAddDirs.push(path.resolve(dir));
      if (agentResultPath) claudeAddDirs.push(path.resolve(path.dirname(agentResultPath)));
    }
    const withFamilyArgs = (args) => {
      if (claudeFamily) {
        const out = args.slice();
        const pre = [];
        if (!out.includes('--permission-mode')) pre.push('--permission-mode', 'bypassPermissions');
        for (const d of Array.from(new Set(claudeAddDirs))) {
          if (!out.includes(d)) pre.push('--add-dir', d);
        }
        return pre.length ? [...pre, ...out] : out;
      }
      // opencode 系非交互 run：agent-result.json 与运行目录在 cwd 之外，未显式放行时会被自动拒绝；
      // 加 --auto 放行「未显式拒绝」的权限（与 Claude 的 bypassPermissions 对应）。
      if (agentFamily === 'codex') return args;
      const runIdx = args.indexOf('run');
      if (runIdx < 0 || args.includes('--auto')) return args;
      const out = args.slice();
      out.splice(runIdx + 1, 0, '--auto');
      return out;
    };
    let sessionBuf = '';
    for (let i = start; i < steps.length; i += 1) {
      const step = steps[i];
      // sessionFile 由执行器发现写入，优先级高于 stdout 里抓到的片段；每步开始先对齐。
      const fileSid = readSessionFile();
      if (fileSid) session = fileSid;
      state.currentIndex = i;
      state.status = 'running';
      state.updatedAt = Date.now();
      state.sessionId = session || '';
      writeState(stateFile, state);
      console.log(`[run-workflow] (${i + 1}/${steps.length}) ${step.stage}`);
      if (agentResultPath) { try { fs.rmSync(agentResultPath, { force: true }); } catch { /* ignore */ } }
      const makeArgs = (promptText) => {
        let mapped = baseArgs.map((a) => (a === '{prompt}' ? promptText : a.replace(/\{prompt\}/g, promptText)));
        if (session) {
          if (claudeFamily && claudeSessionFresh) {
            claudeSessionFresh = false;
            mapped = withNewSessionId(mapped, session);
          } else {
            mapped = withSession(mapped, session, sessionFlag);
          }
        }
        return withFamilyArgs(mapped);
      };
      const onData = (chunk) => {
        if (session) return;
        const fsid = readSessionFile();
        if (fsid) {
          session = fsid;
          state.sessionId = fsid;
          state.updatedAt = Date.now();
          writeState(stateFile, state);
          return;
        }
        sessionBuf = (sessionBuf + chunk).slice(-65536);
        const sid = extractSessionId(sessionBuf);
        if (!sid) return;
        session = sid;
        try { if (sessionFile) fs.writeFileSync(sessionFile, sid, 'utf8'); } catch { /* ignore */ }
        state.sessionId = sid;
        state.updatedAt = Date.now();
        writeState(stateFile, state);
      };
      let r;
      let transientAttempt = 0;
      for (;;) {
        if (transientAttempt > 0) {
          session = '';
          try { if (sessionFile) fs.rmSync(sessionFile, { force: true }); } catch { /* ignore */ }
          state.sessionId = '';
          state.updatedAt = Date.now();
          writeState(stateFile, state);
          sessionBuf = '';
        }
        const args = makeArgs(withResultContract(withDirHint(i, step.prompt)));
        const retryArgs = makeArgs(withResultContract(continuePrompt));
        r = await runAgentStep({
          agent, args, retryArgs, cwd, label: `第 ${i + 1} 步`, idleMs, maxRestarts, sessionFile, onData,
          resultPath: agentResultPath, heartbeatMs, sessionFlag, nudgeFile,
        });
        if (r && !r.error && r.status !== 0 && transientAttempt < transientRetries && isTransientAgentFailure(r.outputTail)) {
          transientAttempt += 1;
          console.error(`[run-workflow] 第 ${i + 1} 步疑似连接中断（exit ${r.status}），${transientRetryDelayMs}ms 后重置会话重试 ${transientAttempt}/${transientRetries}`);
          if (transientRetryDelayMs > 0) await sleep(transientRetryDelayMs);
          continue;
        }
        break;
      }
      if (r.error) {
        state.status = 'failed';
        state.error = r.error.message || String(r.error);
        state.updatedAt = Date.now();
        writeState(stateFile, state);
        console.error('[run-workflow] 启动 Agent 失败：', r.error.message);
        process.exit(3);
      }
      if (r.status !== 0) {
        state.status = 'failed';
        state.failedIndex = i;
        state.updatedAt = Date.now();
        writeState(stateFile, state);
        console.error(`[run-workflow] 第 ${i + 1} 步失败（exit ${r.status}），停止后续步骤`);
        process.exit(r.status || 1);
      }
      if (agentResultPath) {
        let ar = readAgentResult(agentResultPath);
        let resultAsks = 0;
        while (!(ar.present && ar.valid && ar.ok)) {
          if (maxRestarts > 0 && resultAsks >= maxRestarts) break;
          const failedResult = !!(ar.present && ar.valid && ar.ok === false);
          if (resultAsks > 0 && resultWaitMs > 0) {
            state.updatedAt = Date.now();
            writeState(stateFile, state);
            console.log(`[run-workflow] 第 ${i + 1} 步尚未确认完成，${resultWaitMs}ms 后重开同一会话继续询问`);
            await sleep(resultWaitMs);
          }
          resultAsks += 1;
          const askPrompt = failedResult
            ? tLang(language, 'sched.prompt.result_continue', { agentResultPath, error: agentResultError(ar) })
            : tLang(language, 'sched.prompt.result_inquiry', { agentResultPath });
          const askArgs = makeArgs(withResultContract(askPrompt));
          console.log(`[run-workflow] 第 ${i + 1} 步${failedResult ? '结果未成功' : '结果缺失/无效'}，要求 Agent 继续执行（第 ${resultAsks} 次）`);
          const askRes = await runAgentStep({
            agent, args: askArgs, retryArgs: askArgs, cwd,
            label: `第 ${i + 1} 步结果续跑`, idleMs, maxRestarts, sessionFile, onData,
            resultPath: agentResultPath, heartbeatMs, sessionFlag, nudgeFile,
          });
          if (askRes.error) {
            state.status = 'failed';
            state.error = askRes.error.message || String(askRes.error);
            state.updatedAt = Date.now();
            writeState(stateFile, state);
            console.error('[run-workflow] 启动 Agent 失败：', askRes.error.message);
            process.exit(3);
          }
          if (askRes.status !== 0) {
            state.status = 'failed';
            state.failedIndex = i;
            state.updatedAt = Date.now();
            writeState(stateFile, state);
            console.error(`[run-workflow] 第 ${i + 1} 步续跑失败（exit ${askRes.status}）`);
            process.exit(askRes.status || 1);
          }
          ar = readAgentResult(agentResultPath);
        }
        if (!ar.present || !ar.valid || !ar.ok) {
          state.status = 'failed';
          state.failedIndex = i;
          state.error = agentResultError(ar);
          state.updatedAt = Date.now();
          writeState(stateFile, state);
          console.error(`[run-workflow] 第 ${i + 1} 步结果不符合约定：${state.error}`);
          process.exit(1);
        }
        state.agentResult = ar.data;
      }
      state.completedThrough = i;
      state.updatedAt = Date.now();
      state.sessionId = session || '';
      writeState(stateFile, state);
    }
    state.status = 'done';
    state.updatedAt = Date.now();
    writeState(stateFile, state);
    console.log('[run-workflow] 全部步骤完成');
  })().catch((e) => {
    state.status = 'failed';
    state.error = (e && e.message) || String(e);
    state.updatedAt = Date.now();
    writeState(stateFile, state);
    console.error('[run-workflow] 执行失败：', (e && e.message) || e);
    process.exit(1);
  });
}
