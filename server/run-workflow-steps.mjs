// 按顺序执行一个工作流的所有步骤（提示词），从前往后逐条跑（运行时脚本，随绿色包发布）。
// 用法：
//   node server/run-workflow-steps.mjs --dir=<工作流根目录> --workflow=<工作流目录名> [--cwd=<代码仓>] \
//        [--until=<截止步骤名>] [--context=<注入到每步前的上下文>] [--agent=opencode] [--agent-args="run {prompt}"]
// 说明：步骤按 .md 文件名数字前缀升序；每条提示词交给 Agent 执行，某步失败即停；
//      --until 指定的步骤（不含）之前停止；--context 会前置到每一步提示词。
// 可用环境变量覆盖：DEVFLOW_CODEGEN_AGENT / DEVFLOW_CODEGEN_ARGS（含 {prompt} 占位）。
import { spawnSync } from 'node:child_process';
import { readWorkflowsDir } from './workflow-store.js';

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
  if (!dir || !workflow) { console.error('缺少 --dir 或 --workflow'); process.exit(2); }

  const steps = buildSteps(dir, workflow, { until, context, language });
  if (!steps.length) { console.error('工作流没有可执行提示词：', workflow); process.exit(2); }

  console.log(`[run-workflow] ${workflow} 共 ${steps.length} 步，agent=${agent}`);
  const baseArgs = argsTpl.split(/\s+/).filter(Boolean);
  for (let i = 0; i < steps.length; i += 1) {
    const step = steps[i];
    console.log(`[run-workflow] (${i + 1}/${steps.length}) ${step.stage}`);
    const args = baseArgs.map((a) => (a === '{prompt}' ? step.prompt : a.replace(/\{prompt\}/g, step.prompt)));
    if (session) args.splice(1, 0, '--session', session);
    const r = spawnSync(agent, args, { cwd, stdio: 'inherit', windowsHide: true });
    if (r.error) { console.error('[run-workflow] 启动 Agent 失败：', r.error.message); process.exit(3); }
    if (r.status !== 0) { console.error(`[run-workflow] 第 ${i + 1} 步失败（exit ${r.status}），停止`); process.exit(r.status || 1); }
  }
  console.log('[run-workflow] 全部步骤完成');
}
