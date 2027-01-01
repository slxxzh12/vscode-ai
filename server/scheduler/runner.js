import fs from 'node:fs';
import path from 'node:path';
import { spawn } from 'node:child_process';
import { wrapCmdBin } from '../win-spawn.js';
import { AGENT_ENV } from '../agent-env.js';
import { isClaudeAgent } from '../agent-resume.js';
import { resolveAgentRunArgsTemplate, buildAgentRunArgs, isClaudeSessionId } from '../agent-run-args.js';
import { tLang } from '../i18n.js';

export function resolveCwd(task, projectRoot, fallback) {
  return task.cwd || projectRoot || fallback;
}

// 去掉开头的 YAML frontmatter，避免 prompt 以 `---` 开头被当成命令行参数
export function stripFrontmatter(s) {
  return String(s ?? '').replace(/^\s*---\r?\n[\s\S]*?\r?\n---\r?\n?/, '');
}

export function buildSpawnSpec(task, { cwd, aiBin = 'opencode', aiPrompt = null, opencodeDataDir = null, runContextPath = null, jobCallback = null, promptFilePath = null, jsonFormat = false, agent = null } = {}) {
  const jsonArgs = jsonFormat ? ['--format', 'json'] : [];
  const ocEnv = {
    ...AGENT_ENV,
    ...(opencodeDataDir ? { XDG_DATA_HOME: opencodeDataDir } : {}),
    ...(jobCallback ? {
      DEVFLOW_JOB_ID: jobCallback.jobId,
      DEVFLOW_JOB_TOKEN: jobCallback.token,
      DEVFLOW_JOB_CALLBACK: jobCallback.url,
    } : {}),
  };
  const withContext = (spec) => {
    if (!runContextPath) return spec;
    return { ...spec, env: { ...(spec.env || {}), DEVFLOW_RUN_CONTEXT: runContextPath } };
  };
  if (task.type === 'shell') {
    if (process.platform === 'win32') return withContext({ bin: 'powershell.exe', args: ['-NoProfile', '-NonInteractive', '-Command', task.command], cwd });
    return withContext({ bin: '/bin/sh', args: ['-c', task.command], cwd });
  }
  if (task.type === 'ai') {
    // Claude 系（claudecode/codeagentcli）：不支持 opencode 的 `run --file/--format/--session`，
    // 改用配置的 runArgs 或默认 `-p {prompt}`（非交互），续会话用 `--resume <id>`。
    const agentCfg = agent || (aiBin ? { cmd: aiBin } : null);
    if (isClaudeAgent(agentCfg)) {
      let prompt = '';
      if (task.ai && task.ai.source === 'command' && task.ai.commandName) {
        prompt = String(aiPrompt || task.ai.commandName).replace(/\.md$/i, '');
      } else if (task.ai && task.ai.source === 'file' && task.filePath) {
        const msg = String(task.ai.prompt || '').trim();
        prompt = `${msg}\n\nFile: ${task.filePath}`.trim();
      } else if (task.ai && task.ai.source === 'prompt' && promptFilePath) {
        try { prompt = fs.readFileSync(promptFilePath, 'utf8'); } catch { prompt = String(aiPrompt ?? ''); }
      } else {
        prompt = stripFrontmatter(aiPrompt ?? '');
      }
      let args = buildAgentRunArgs(resolveAgentRunArgsTemplate(agentCfg), prompt);
      // 非交互运行需放开权限，并把 prompt/结果文件所在目录加入授权（agent-result.json 在 cwd 之外的运行目录）。
      const pre = [];
      if (!args.includes('--permission-mode')) pre.push('--permission-mode', 'bypassPermissions');
      const addDirs = [];
      if (promptFilePath) addDirs.push(path.dirname(promptFilePath));
      if (task.ai && task.ai.source === 'file' && task.filePath) addDirs.push(path.dirname(task.filePath));
      for (const d of Array.from(new Set(addDirs))) {
        if (!args.includes(d)) pre.push('--add-dir', d);
      }
      if (pre.length) args = [...pre, ...args];
      const rawSid = task.ai && task.ai.sessionId ? String(task.ai.sessionId) : '';
      // Claude 只接受 UUID 会话；跨 Agent 家族复用的历史 id（如 opencode 的 ses_...）直接忽略，避免启动即失败。
      const sid = isClaudeSessionId(rawSid) ? rawSid : '';
      if (sid && !args.includes('--resume')) args = ['--resume', sid, ...args];
      return withContext({ bin: aiBin, args, cwd, env: ocEnv });
    }
    // 指定 agent（如代码生成用 developer）：opencode run --agent <name>
    const agentProfile = task.ai && task.ai.agent ? String(task.ai.agent) : '';
    const agentArgs = agentProfile ? ['--agent', agentProfile] : [];
    // 续接已存在的 agent 会话：opencode / nga 均使用 run --session <id>
    const sid = task.ai && task.ai.sessionId ? String(task.ai.sessionId) : '';
    const sessionArgs = sid ? ['--session', sid] : [];
    // 非交互 run 需放行「未显式拒绝」的权限：agent-result.json 在运行目录（cwd 之外），否则会被自动拒绝。
    const autoArgs = ['--auto'];
    if (task.ai && task.ai.source === 'command' && task.ai.commandName) {
      const name = String(task.ai.commandName).replace(/\.md$/i, '');
      return withContext({ bin: aiBin, args: ['run', ...autoArgs, '--command', name, ...agentArgs, ...sessionArgs, ...jsonArgs], cwd, env: ocEnv });
    }
    if (task.ai && task.ai.source === 'file' && task.filePath) {
      // 注意：--file 是数组型，会把其后的位置参数也当成文件；消息必须放在 --file 之前
      const msg = String(task.ai.prompt || '').trim();
      const args = ['run', ...autoArgs, ...agentArgs, ...sessionArgs];
      if (msg) args.push(msg);
      args.push('--file', task.filePath, ...jsonArgs);
      return withContext({ bin: aiBin, args, cwd, env: ocEnv });
    }
    if (task.ai && task.ai.source === 'prompt' && promptFilePath) {
      return withContext({ bin: aiBin, args: ['run', ...autoArgs, ...agentArgs, ...sessionArgs, tLang(task.language, 'sched.ai.prompt_file_message'), '--file', promptFilePath, ...jsonArgs], cwd, env: ocEnv });
    }
    return withContext({ bin: aiBin, args: ['run', ...autoArgs, ...agentArgs, ...sessionArgs, stripFrontmatter(aiPrompt ?? ''), ...jsonArgs], cwd, env: ocEnv });
  }
  throw Object.assign(new Error('unknown task type'), { code: 'bad-task' });
}

function defaultKill(child) {
  if (!child) return;
  try {
    if (process.platform === 'win32' && child.pid) spawn('taskkill', ['/PID', String(child.pid), '/T', '/F'], { stdio: 'ignore', windowsHide: true });
    else child.kill('SIGKILL');
  } catch { /* ignore */ }
}

export function createRunner({ spawnFn = spawn, killChild = defaultKill } = {}) {
  const running = new Map();

  function run({ runId, spec, logPath, timeoutMs = 0, onData, onExit }) {
    return new Promise((resolve) => {
      fs.mkdirSync(path.dirname(logPath), { recursive: true });
      const stream = fs.createWriteStream(logPath, { flags: 'a' });
      let child;
      try {
        const { bin, args } = wrapCmdBin(spec.bin, spec.args);   // .cmd/.bat 在 Windows 上必须经 cmd.exe
        child = spawnFn(bin, args, { cwd: spec.cwd, env: spec.env ? { ...process.env, ...spec.env } : undefined, stdio: ['ignore', 'pipe', 'pipe'], windowsHide: true });
      } catch (e) {
        stream.end();
        const result = { exitCode: -1, timedOut: false, spawnError: true, error: String(e && e.message || e), durationMs: 0 };
        onExit?.(result);
        return resolve(result);
      }
      running.set(runId, child);
      const startedAt = Date.now();
      let done = false;
      let timedOut = false;
      let stdout = '';
      const timer = timeoutMs > 0 ? setTimeout(() => { timedOut = true; killChild(child); finish(null); }, timeoutMs) : null;
      const write = (c) => { stream.write(c); onData?.(String(c)); };
      child.stdout?.on('data', (c) => { stdout += String(c); write(c); });
      child.stderr?.on('data', write);
      const finish = (code, spawnError = false, errMsg = null) => {
        if (done) return;
        done = true;
        if (timer) clearTimeout(timer);
        running.delete(runId);
        const result = { exitCode: code ?? null, timedOut, spawnError, error: errMsg, durationMs: Date.now() - startedAt, stdout };
        onExit?.(result);
        stream.end(() => resolve(result));
      };
      child.on('error', (e) => finish(-1, true, String(e && e.message || e)));
      child.on('close', (code) => finish(code, false, null));
    });
  }

  function stop(runId) {
    const child = running.get(runId);
    if (!child) return false;
    killChild(child);
    return true;
  }
  return { run, stop, isRunning: (id) => running.has(id), count: () => running.size };
}
