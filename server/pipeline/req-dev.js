// 需求开发流水线：读取「需求工作流」步骤，由代码逐步驱动（每个步骤单独一次 AI 调用、共享同一 session），
// 每步的 agent 由工作流目录下的 agents.json 决定（自动切换，不写死在代码里）。
import fs from 'node:fs';
import path from 'node:path';
import { buildSpawnSpec, createRunner } from '../scheduler/runner.js';

function stripNumPrefix(name) {
  return String(name || '').replace(/^\d+[_-]?/, '');
}

function loadAgentsMap(wfDir) {
  try {
    const raw = JSON.parse(fs.readFileSync(path.join(wfDir, 'agents.json'), 'utf8'));
    return raw && typeof raw === 'object' ? raw : {};
  } catch { return {}; }
}

// 找到工作流目录（按去掉数字前缀的标签匹配）。
function findWorkflowDir(seedDir, workflowLabel) {
  if (!seedDir || !workflowLabel) return '';
  let dirs = [];
  try { dirs = fs.readdirSync(seedDir, { withFileTypes: true }).filter((e) => e.isDirectory()).map((e) => e.name); } catch { return ''; }
  const folder = dirs.find((n) => stripNumPrefix(n) === workflowLabel);
  return folder ? path.join(seedDir, folder) : '';
}

// 读取工作流步骤（.md，按数字前缀排序），并附带该步 agent。
export function loadReqSteps(seedDir, workflowLabel = '需求工作流') {
  const wfDir = findWorkflowDir(seedDir, workflowLabel);
  if (!wfDir) return [];
  const agents = loadAgentsMap(wfDir);
  let names = [];
  try { names = fs.readdirSync(wfDir).filter((n) => /\.md$/i.test(n)); } catch { return []; }
  names.sort((a, b) => (parseInt(a, 10) || 0) - (parseInt(b, 10) || 0) || a.localeCompare(b));
  return names.map((n) => {
    const label = stripNumPrefix(n.replace(/\.md$/i, ''));
    let content = '';
    try { content = fs.readFileSync(path.join(wfDir, n), 'utf8'); } catch { /* keep empty */ }
    return { label, agent: String(agents[label] || '').trim(), content };
  });
}

export function createReqDev({ logger = console, workflowSeedDir = null, aiBin = 'opencode', opencodeDataDir = null, runner = null, now = Date.now } = {}) {
  const r = runner || createRunner();
  const runs = new Map();

  function getRun(id) {
    return runs.get(String(id || '')) || null;
  }

  async function run({ id: provideId = '', requirement, cwd, logDir, timeoutMs = 30 * 60 * 1000, workflowLabel = '需求工作流', basePrompt = '' } = {}) {
    const id = provideId || `req-${now()}-${Math.random().toString(36).slice(2, 8)}`;
    const state = { id, status: 'running', startedAt: now(), finishedAt: 0, cwd: String(cwd || ''), steps: [], error: '', sessionId: '' };
    runs.set(id, state);
    try { fs.mkdirSync(logDir, { recursive: true }); } catch { /* ignore */ }

    const steps = loadReqSteps(workflowSeedDir, workflowLabel);
    if (!steps.length) { state.status = 'failed'; state.error = 'no-steps'; state.finishedAt = now(); return state; }

    const req = String(requirement || '').trim();
    let sid = '';
    for (let i = 0; i < steps.length; i += 1) {
      const step = steps[i];
      const header = i === 0
        ? `${basePrompt ? basePrompt + '\n\n' : ''}## 需求原文\n${req}\n\n## 本步（${i + 1}/${steps.length}）：${step.label}\n${step.content}`
        : `## 本步（${i + 1}/${steps.length}）：${step.label}\n${step.content}\n\n（同一会话，承接上一步；需求见首步；cwd=${cwd}）`;
      const promptFile = path.join(logDir, `prompt-${String(i + 1).padStart(2, '0')}.md`);
      fs.writeFileSync(promptFile, header, 'utf8');
      const logPath = path.join(logDir, `ai-${String(i + 1).padStart(2, '0')}.log`);
      const spec = buildSpawnSpec(
        { type: 'ai', ai: { source: 'prompt', ...(step.agent ? { agent: step.agent } : {}), ...(sid ? { sessionId: sid } : {}) } },
        { cwd, aiBin, opencodeDataDir, promptFilePath: promptFile, jsonFormat: true },
      );
      let captured = '';
      let res = {};
      try {
        res = await r.run({
          runId: id, spec, logPath, timeoutMs,
          onData: (chunk) => {
            captured += String(chunk || '');
            if (sid) return;
            const m = captured.match(/"sessionID"\s*:\s*"([^"]+)"/);
            if (m) sid = m[1];
          },
        });
      } catch (e) {
        res = { spawnError: e, exitCode: null };
      }
      const ok = !res.spawnError && !res.timedOut && res.exitCode === 0;
      state.steps.push({ label: step.label, agent: step.agent || '', ok, exitCode: res.exitCode ?? null, logPath });
      state.sessionId = sid;
      if (!ok) { state.status = 'failed'; state.error = 'ai-failed'; break; }
    }
    if (state.status === 'running') state.status = 'success';
    state.finishedAt = now();
    return state;
  }

  return { run, getRun, loadSteps: (label) => loadReqSteps(workflowSeedDir, label) };
}
