// 按顺序执行一个工作流的所有步骤（提示词），从前往后逐条跑（运行时脚本，随绿色包发布）。
// 用法：
//   node server/run-workflow-steps.mjs --dir=<工作流根目录> --workflow=<工作流目录名> [--cwd=<代码仓>] \
//        [--until=<截止步骤名>] [--context=<注入到每步前的上下文>] [--agent=opencode] [--agent-args="run {prompt}"]
// 说明：步骤按 .md 文件名数字前缀升序；每条提示词交给 Agent 执行，某步失败即停；
//      --until 指定的步骤（不含）之前停止；--context 会前置到每一步提示词。
//      每一步会监控输出空闲时间，超过 --idle-continue-ms（默认 5 分钟）无任何输出则重启该步 Agent 继续（默认最多 3 次）。
// 可用环境变量覆盖：DEVFLOW_CODEGEN_AGENT / DEVFLOW_CODEGEN_ARGS（含 {prompt} 占位）、
//      DEVFLOW_CODEGEN_IDLE_MS、DEVFLOW_CODEGEN_MAX_RETRIES。
import { spawn, spawnSync } from 'node:child_process';
import { readWorkflowsDir } from './workflow-store.js';

export const DEFAULT_IDLE_CONTINUE_MS = 5 * 60 * 1000;
export const DEFAULT_MAX_CONTINUE_RETRIES = 3;

function arg(name, def = '') {
  const a = process.argv.find((x) => x.startsWith('--' + name + '='));
  return a ? a.slice(name.length + 3) : def;
}

// 纯计算：按 until 截止、注入 context，返回 [{ stage, prompt }]。
export function buildSteps(dir, workflow, { until = '', context = '', language = '' } = {}) {
  const all = readWorkflowsDir(dir, console, language ? { language } : {});
  const wf = all.find((w) => w.id === workflow || w.label === workflow)
    || all.find((w) => String(w.id).includes(workflow) || String(w.label).includes(workflow));
  if (!wf) return [];
  const steps = [];
  for (const st of wf.stages || []) {
    const label = st.label || st.id;
    if (until && label === until) break;
    for (const p of st.prompts || []) {
      if (!p || !p.trim()) continue;
      const prompt = context ? `${context}\n\n---\n\n${p}` : p;
      steps.push({ stage: label, prompt });
    }
  }
  return steps;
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
export function runAgentStep({
  agent, args, cwd, label = '',
  idleMs = DEFAULT_IDLE_CONTINUE_MS, maxRestarts = DEFAULT_MAX_CONTINUE_RETRIES,
  out = process.stdout, err = process.stderr, now = Date.now,
} = {}) {
  return new Promise((resolve) => {
    let restarts = 0;
    let finished = false;

    function start() {
      let child;
      try {
        child = spawn(agent, args, { cwd, stdio: ['ignore', 'pipe', 'pipe'], windowsHide: true });
      } catch (e) {
        finished = true;
        resolve({ error: e, status: 1, restarts });
        return;
      }
      let lastOutput = now();
      let idleTimer = null;
      let killedForRetry = false;
      const stopIdle = () => { if (idleTimer) { clearInterval(idleTimer); idleTimer = null; } };

      if (idleMs > 0) {
        const tick = Math.max(50, Math.min(1000, Math.floor(idleMs / 4) || 50));
        idleTimer = setInterval(() => {
          if (finished) return;
          if (now() - lastOutput < idleMs) return;
          stopIdle();
          if (restarts >= maxRestarts) {
            try { err.write(`[run-workflow] ${label} 空闲超时且已达重试上限（${maxRestarts} 次），停止\n`); } catch { /* ignore */ }
            finished = true;
            killTree(child);
            resolve({ status: 1, restarts });
            return;
          }
          restarts += 1;
          try { out.write(`[run-workflow] ${label} 空闲超时，重启 Agent 继续（第 ${restarts}/${maxRestarts} 次）\n`); } catch { /* ignore */ }
          killedForRetry = true;
          killTree(child);
          start();
        }, tick);
      }

      child.stdout?.on('data', (c) => {
        lastOutput = now();
        try { out.write(c); } catch { /* ignore */ }
      });
      child.stderr?.on('data', (c) => {
        lastOutput = now();
        try { err.write(c); } catch { /* ignore */ }
      });
      child.on('error', (e) => {
        if (killedForRetry || finished) return;
        stopIdle();
        finished = true;
        resolve({ error: e, status: 1, restarts });
      });
      child.on('close', (code) => {
        stopIdle();
        if (killedForRetry || finished) return;
        finished = true;
        resolve({ status: typeof code === 'number' ? code : 1, restarts });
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
  const session = arg('session');
  const idleMs = Number(arg('idle-continue-ms') || process.env.DEVFLOW_CODEGEN_IDLE_MS || DEFAULT_IDLE_CONTINUE_MS);
  const maxRestarts = Number(arg('max-continue-retries') || process.env.DEVFLOW_CODEGEN_MAX_RETRIES || DEFAULT_MAX_CONTINUE_RETRIES);
  if (!dir || !workflow) { console.error('缺少 --dir 或 --workflow'); process.exit(2); }

  const steps = buildSteps(dir, workflow, { until, context, language });
  if (!steps.length) { console.error('工作流没有可执行提示词：', workflow); process.exit(2); }

  (async () => {
    console.log(`[run-workflow] ${workflow} 共 ${steps.length} 步，agent=${agent}`);
    const baseArgs = argsTpl.split(/\s+/).filter(Boolean);
    for (let i = 0; i < steps.length; i += 1) {
      const step = steps[i];
      console.log(`[run-workflow] (${i + 1}/${steps.length}) ${step.stage}`);
      const args = baseArgs.map((a) => (a === '{prompt}' ? step.prompt : a.replace(/\{prompt\}/g, step.prompt)));
      if (session) args.splice(1, 0, '--session', session);
      const r = await runAgentStep({ agent, args, cwd, label: `第 ${i + 1} 步`, idleMs, maxRestarts });
      if (r.error) { console.error('[run-workflow] 启动 Agent 失败：', r.error.message); process.exit(3); }
      if (r.status !== 0) { console.error(`[run-workflow] 第 ${i + 1} 步失败（exit ${r.status}），停止`); process.exit(r.status || 1); }
    }
    console.log('[run-workflow] 全部步骤完成');
  })().catch((e) => {
    console.error('[run-workflow] 执行失败：', (e && e.message) || e);
    process.exit(1);
  });
}
