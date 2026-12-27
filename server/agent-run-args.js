import { isClaudeAgent, isOpencodeAgent, isCodexAgent } from './agent-resume.js';

// 非交互执行 Agent 的参数模板：优先使用 agent 配置的 runArgs（支持 {prompt} 占位），
// 其次按适配器默认：Claude 系（claudecode/codeagentcli，resume="claude"）用 `-p {prompt}`，
// opencode 系（opencode/nga）用 `run {prompt}`。
export function resolveAgentRunArgsTemplate(agent) {
  const custom = String(agent && agent.runArgs || '').trim();
  if (custom) return custom;
  if (agent && isClaudeAgent(agent)) return '-p {prompt}';
  if (agent && isCodexAgent(agent)) return 'exec --skip-git-repo-check --dangerously-bypass-approvals-and-sandbox {prompt}';
  if (agent && isOpencodeAgent(agent)) return 'run {prompt}';
  return 'run {prompt}';
}

export function agentRunFamily(agent) {
  if (agent && isClaudeAgent(agent)) return 'claude';
  if (agent && isCodexAgent(agent)) return 'codex';
  if (agent && isOpencodeAgent(agent)) return 'opencode';
  return '';
}

export function isClaudeSessionId(sid) {
  return /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(String(sid || '').trim());
}

// 按参数模板构造 argv：{prompt} 作为单个参数替换；模板不含占位符时把 prompt 追加到末尾。
export function buildAgentRunArgs(template, prompt) {
  const tokens = String(template || 'run {prompt}').trim().split(/\s+/).filter(Boolean);
  const hasPrompt = tokens.some((t) => t.includes('{prompt}'));
  const args = tokens.map((t) => (t === '{prompt}' ? prompt : t.replace(/\{prompt\}/g, prompt)));
  if (!hasPrompt) args.push(prompt);
  return args;
}
