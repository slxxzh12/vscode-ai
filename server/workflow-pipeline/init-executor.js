import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { exec } from 'node:child_process';
import { detectDocsDir, detectDocDefaults } from '../pipeline/doc-defaults.js';
import {
  detectReadmeRepoUrl, validateRemoteUrl, normalizeRemote, normalizeBranch, extractRepoUrls, fetchCodeRepos, applyCodeRepos, getRepoGitInfo,
} from '../pipeline/code-repo-fetch.js';
import { syncAgentsRules } from '../pipeline/agents-rules-sync.js';
import { parseAgentRepoUrls } from '../pipeline/init-agent.js';
import { parseDocAnalyzeJson, validateDocAnalyzeResult } from '../pipeline/doc-analyze-agent.js';
import { findDocScanWorkflowDir, prepareDocScanWorkflow } from './doc-analyze-executor.js';
import { findInnerWorkflowDir, prepareInnerWorkflow } from './inner-workflow.js';
import { ensureDocsAgents, ensureLayoutSection } from '../docs-agents.js';
import { providerFromUrls } from '../pipeline/us-merge.js';
import { AGENT_ENV, withAgentEnv } from '../agent-env.js';
import { discoverAgentSessionId } from '../agent-resume.js';
import { resolveAgentRunArgsTemplate, agentRunFamily } from '../agent-run-args.js';
import { resolveLangRoot } from '../workflow-store.js';
import { writeWorkflowDirHintFile } from '../workflow-guard.js';
import { taskTempWorkflowRoot } from '../workflow-local.js';

const SERVER_DIR = path.dirname(path.dirname(fileURLToPath(import.meta.url)));
const RUN_WORKFLOW_STEPS = path.join(SERVER_DIR, 'run-workflow-steps.mjs');
export const INIT_WF_NAME = '500_cmo-\u6587\u6863\u521d\u59cb\u5316';
export const INIT_WF_NAME_EN = '500_CMO_Docs_Initialization';
const INIT_WF_FALLBACK_ROOT = path.join(path.dirname(SERVER_DIR), '.opencode', 'workflows');

function isDir(p) {
  try { return fs.statSync(p).isDirectory(); } catch { return false; }
}

function findWorkflowInBase(base) {
  if (!base || !isDir(base)) return '';
  for (const name of [INIT_WF_NAME, INIT_WF_NAME_EN]) {
    const direct = path.join(base, name);
    if (isDir(direct)) return direct;
  }
  let entries = [];
  try { entries = fs.readdirSync(base, { withFileTypes: true }); } catch { return ''; }
  for (const e of entries) {
    if (!e.isDirectory()) continue;
    if (!/\u521d\u59cb\u5316\u5de5\u4f5c\u6d41|Docs_Repo_Initialization/i.test(e.name)) continue;
    const cand = path.join(base, e.name);
    if (isDir(cand)) return cand;
  }
  return '';
}

function expandLangRoots(root) {
  const out = [];
  if (!root) return out;
  const preferred = resolveLangRoot(root);
  if (preferred) out.push(preferred);
  if (root !== preferred) out.push(root);
  let entries = [];
  try { entries = fs.readdirSync(root, { withFileTypes: true }); } catch { entries = []; }
  for (const e of entries) {
    if (!e.isDirectory()) continue;
    if (!/^(zh|zh-cn|en)$/i.test(e.name)) continue;
    const p = path.join(root, e.name);
    if (!out.includes(p)) out.push(p);
  }
  return out;
}

// \u5b9a\u4f4d\u521d\u59cb\u5316\u5de5\u4f5c\u6d41\u76ee\u5f55\uff1a\u4f18\u5148\u5f53\u524d\u7aef\u53e3 workflows \u76ee\u5f55\uff08\u5148\u5f53\u524d\u8bed\u8a00\uff0c\u518d\u5176\u5b83\u8bed\u8a00\uff09\uff0c\u518d\u56de\u9000\u5305\u5185\u9ed8\u8ba4 workflows\u3002
export function findInitWorkflowDir({ workflowsDir = '' } = {}) {
  const roots = [];
  if (workflowsDir) roots.push(...expandLangRoots(workflowsDir));
  roots.push(...expandLangRoots(INIT_WF_FALLBACK_ROOT));
  const seen = new Set();
  for (const root of roots) {
    const key = path.resolve(root).toLowerCase();
    if (seen.has(key)) continue;
    seen.add(key);
    const hit = findWorkflowInBase(root);
    if (hit) return hit;
  }
  return '';
}

function copyTree(from, to) {
  fs.mkdirSync(to, { recursive: true });
  for (const entry of fs.readdirSync(from, { withFileTypes: true })) {
    const src = path.join(from, entry.name);
    const dest = path.join(to, entry.name);
    if (entry.isDirectory()) copyTree(src, dest);
    else if (entry.isFile()) fs.copyFileSync(src, dest);
  }
}

function renderTemplate(text, vars) {
  return String(text || '').replace(/\{\{(\w+)\}\}/g, (all, key) => (
    Object.prototype.hasOwnProperty.call(vars, key) ? String(vars[key]) : all
  ));
}

// 生成本次初始化的临时工作流快照：复制工作流步骤并替换路径占位符（任务提示词即工作流内的 100_ 步骤）。
export function prepareInitWorkflow({ sourceDir, destRoot, base, docsDir, codeDir, repos = [], language = '' } = {}) {
  const wfDir = path.join(destRoot, INIT_WF_NAME);
  copyTree(sourceDir, wfDir);
  const repoList = Array.isArray(repos) ? repos.filter(Boolean) : [];
  const vars = {
    base,
    docsDir,
    docsPath: `${String(base || '').replace(/[\\/]+$/, '')}/${docsDir}`,
    codeDir,
    codeRoot: codeDir,
    reposList: repoList.length ? repoList.map((r) => `- ${r}`).join('\n') : '- \uff08\u65e0\uff09',
  };
  for (const name of fs.readdirSync(wfDir)) {
    if (!name.toLowerCase().endsWith('.md')) continue;
    const file = path.join(wfDir, name);
    const text = fs.readFileSync(file, 'utf8');
    fs.writeFileSync(file, renderTemplate(text, vars), 'utf8');
  }
  writeWorkflowDirHintFile(wfDir, base || codeDir, language);
  return { dir: wfDir, parentDir: destRoot, name: INIT_WF_NAME };
}

function extractSessionIdFromText(text) {
  const m = String(text || '').match(/"sessionID"\s*:\s*"([^"]+)"/);
  return m ? m[1] : '';
}

// README \u65e0\u4ee3\u7801\u4ed3\u5730\u5740\u65f6\uff1a\u82e5 <base> \u672c\u8eab\u662f git \u4ed3\u5e93\uff0c\u89c6\u4e3a\u6587\u6863\u4e0e\u4ee3\u7801\u540c\u4ed3\uff08\u4ee3\u7801\u6839=<base>\uff09\uff1b
// \u5426\u5219\u82e5 <base>/code \u5df2\u5b58\u5728\u4e14\u975e\u7a7a\uff0c\u590d\u7528\u4e3a\u4ee3\u7801\u6839\u3002
function detectExistingCode(base, codeDir) {
  try {
    if (fs.existsSync(path.join(base, '.git'))) return { kind: 'root', path: base, name: '.' };
  } catch { /* ignore */ }
  if (isDir(codeDir)) {
    try {
      if (fs.readdirSync(codeDir).length > 0) return { kind: 'code-dir', path: codeDir, name: 'code' };
    } catch { /* ignore */ }
  }
  return null;
}

function hasClueDocs(base, docsDir) {
  try {
    if (fs.existsSync(path.join(base, 'AGENTS.md'))) return true;
    if (fs.existsSync(path.join(base, 'profile.json'))) return true;
    const docsPath = path.join(base, docsDir || 'docs');
    if (!isDir(docsPath)) return false;
    return fs.readdirSync(docsPath).length > 0;
  } catch { return false; }
}

// 解析手动填写的代码仓列表（task.init.repos / 兼容 urls 文本），返回去重后的 [{ url, branch }]。
function parseManualRepos(init) {
  const list = [];
  const rawRepos = init?.repos;
  if (Array.isArray(rawRepos)) {
    for (const item of rawRepos) {
      if (!item) continue;
      if (typeof item === 'string') list.push({ url: item, branch: '' });
      else if (typeof item === 'object') list.push({ url: item.url, branch: item.branch || '' });
    }
  }
  if (!list.length && init?.urls != null) {
    const text = Array.isArray(init.urls) ? init.urls.map((x) => String(x == null ? '' : x)).join('\n') : String(init.urls);
    let cur = null;
    for (const tk of text.split(/[\s,;]+/).map((s) => s.trim()).filter(Boolean)) {
      if (validateRemoteUrl(tk)) { cur = { url: tk, branch: '' }; list.push(cur); }
      else if (cur && !cur.branch) cur.branch = tk;
    }
  }
  const out = [];
  const seen = new Set();
  for (const item of list) {
    const url = validateRemoteUrl(String(item.url == null ? '' : item.url).trim());
    if (!url) continue;
    const key = normalizeRemote(url);
    if (!key || seen.has(key)) continue;
    seen.add(key);
    out.push({ url, branch: normalizeBranch(item.branch) || '' });
  }
  return out;
}

function sanitizeErr(text) {
  return String(text == null ? '' : text)
    .replace(/\/\/[^/@\s]+:[^/@\s]+@/g, '//***@')
    .trim()
    .slice(0, 500);
}

function dedupeUrls(list) {
  const out = [];
  const seen = new Set();
  for (const raw of list || []) {
    const url = validateRemoteUrl(raw);
    if (!url) continue;
    const key = normalizeRemote(url);
    if (!key || seen.has(key)) continue;
    seen.add(key);
    out.push(url);
  }
  return out;
}

export function createInitExecutor({
  logger = console, fetchRepos = fetchCodeRepos, applyRepos = applyCodeRepos, inspectRepo = getRepoGitInfo,
  resolveAgent = () => null, workflowsDir = '',
  agentRegistry = null, discover = discoverAgentSessionId,
} = {}) {
  return async function runInit({
    task, job, runner, ctx = null, aiBin = 'opencode', agentId = '', opencodeDataDir = null, logPath = '', remaining = () => 0,
  } = {}) {
    const baseRaw = String(task?.init?.base || '').trim();
    const base = baseRaw ? path.resolve(baseRaw) : '';
    const phases = [];
    const warnings = [];
    const errors = [];
    let sessionInfo = {};
    let workflowPath = '';
    const progressDir = ctx && ctx.outputDir ? String(ctx.outputDir) : '';
    const writeProgress = () => {
      if (!progressDir) return;
      try {
        fs.mkdirSync(progressDir, { recursive: true });
        fs.writeFileSync(
          path.join(progressDir, 'init-progress.json'),
          JSON.stringify({ ok: false, base, phases, warnings, errors }, null, 2),
          'utf8',
        );
      } catch { /* best-effort */ }
    };
    const pushPhase = (p) => {
      const i = phases.findIndex((x) => x.id === p.id);
      if (i >= 0) phases[i] = p;
      else phases.push(p);
      writeProgress();
    };
    if (!base || !isDir(base)) {
      return {
        ok: false,
        error: 'bad-base',
        result: { ok: false, base: base || '', phases, warnings, errors: ['bad-base'] },
      };
    }

    const resolveAgentCfg = () => {
      try { return typeof resolveAgent === 'function' ? resolveAgent(agentId) : null; } catch { return null; }
    };
    const timeoutFor = () => {
      try {
        const v = Number(remaining());
        return Number.isFinite(v) && v > 0 ? v : 0;
      } catch { return 0; }
    };
    const runTempWorkflow = async ({ wf, cwd, tag }) => {
      let scratchRoot = progressDir;
      if (!scratchRoot) {
        try { scratchRoot = fs.mkdtempSync(path.join(os.tmpdir(), `df-init-${tag}-`)); } catch { scratchRoot = ''; }
      }
      const stateFile = path.join(scratchRoot, `${tag}-state.json`);
      const sessionFile = logPath
        ? path.join(path.dirname(logPath), `${job?.jobId || 'init'}-${tag}.session`)
        : path.join(scratchRoot, `${job?.jobId || 'init'}-${tag}.session`);
      const agentCfg = resolveAgentCfg();
      const agentBin = String(agentCfg?.bin || agentCfg?.cmd || aiBin || 'opencode').trim();
      const argsTpl = resolveAgentRunArgsTemplate(agentCfg);
      const spec = {
        bin: process.execPath,
        args: [
          RUN_WORKFLOW_STEPS,
          `--dir=${wf.parentDir}`,
          `--workflow=${wf.name}`,
          `--cwd=${cwd}`,
          `--state=${stateFile}`,
          `--session-file=${sessionFile}`,
          `--agent=${agentBin}`,
          `--agent-args=${argsTpl}`,
          ...(agentRunFamily(agentCfg) ? [`--agent-family=${agentRunFamily(agentCfg)}`] : []),
        ],
        cwd,
        env: {
          ...AGENT_ENV,
          ...(opencodeDataDir ? { XDG_DATA_HOME: String(opencodeDataDir) } : {}),
          DEVFLOW_AGENT_RESULT_PATH: ctx && ctx.agentResultPath
            ? String(ctx.agentResultPath)
            : path.join(scratchRoot, `${tag}-agent-result.json`),
        },
      };
      const res = await runner.run({ runId: job?.jobId || 'init', spec, logPath, timeoutMs: timeoutFor() });
      return res;
    };

    const docsDir = detectDocsDir(base);
    const manualRepos = parseManualRepos(task?.init);
    const manualBranches = new Map();
    for (const r of manualRepos) {
      const key = normalizeRemote(r.url);
      if (key && r.branch && !manualBranches.has(key)) manualBranches.set(key, r.branch);
    }
    const manualUrls = manualRepos.map((r) => r.url);
    const readme = detectReadmeRepoUrl(base);
    let urls = [];
    if (manualUrls.length) {
      urls = manualUrls;
      pushPhase({ id: 'readme', status: 'done', source: 'manual', urls, error: null });
    } else if (!readme) {
      pushPhase({ id: 'readme', status: 'skipped', reason: 'no-readme', source: 'none', urls: [], error: null });
    } else {
      let agentUrls = [];
      let agentError = null;
      const readmeWfName = 'code_pipeline_readme';
      const readmeSource = findInnerWorkflowDir({ workflowsDir, name: readmeWfName });
      try {
        const readmeRel = path.relative(base, readme.file).split(path.sep).join('/');
        const safeJob = String(job?.jobId || 'init').replace(/[^A-Za-z0-9_-]/g, '_');
        const outFile = path.join(base, `.devflow-readme-${safeJob}.json`);
        if (!readmeSource) {
          agentError = 'no-workflow';
        } else {
          try { fs.rmSync(outFile, { force: true }); } catch { /* ignore */ }
          const wf = prepareInnerWorkflow({
            sourceDir: readmeSource,
            destRoot: taskTempWorkflowRoot(base, `readme-${safeJob}`),
            name: readmeWfName,
            vars: { readmeRel, outFile },
          });
          const res = await runTempWorkflow({ wf, cwd: base, tag: 'readme' });
          let rawText = '';
          try { if (fs.existsSync(outFile)) rawText = fs.readFileSync(outFile, 'utf8'); } catch { rawText = ''; }
          try { fs.rmSync(outFile, { force: true }); } catch { /* ignore */ }
          if (res && !res.spawnError && !res.timedOut && res.exitCode === 0) {
            agentUrls = dedupeUrls(parseAgentRepoUrls(rawText.trim() ? rawText : (res.stdout || '')));
          } else {
            agentError = res?.timedOut ? 'timeout' : sanitizeErr(res?.error || 'agent-failed');
          }
        }
        if (agentError) warnings.push(`readme-agent: ${agentError}`);
      } catch (e) {
        agentError = sanitizeErr(e?.message || e);
        warnings.push(`readme-agent: ${agentError}`);
      }
      if (agentUrls.length) {
        urls = agentUrls;
        pushPhase({ id: 'readme', status: 'done', source: 'agent', urls, error: null });
      } else {
        const regexUrls = dedupeUrls(extractRepoUrls(readme.text || ''));
        if (regexUrls.length) {
          urls = regexUrls;
          pushPhase({ id: 'readme', status: 'fallback', source: 'regex', urls, error: agentError });
        } else {
          const reason = readme.hasCandidate ? 'bad-url' : 'no-url';
          pushPhase({ id: 'readme', status: 'skipped', reason, source: 'none', urls: [], error: agentError });
        }
      }
    }

    // 仍无地址且存在已有文档时：复用 code_pipeline_scan 工作流（按 AGENTS.md 描述的文档）识别全部代码仓地址。
    if (!urls.length && hasClueDocs(base, docsDir)) {
      let aiUrls = [];
      let aiError = null;
      const scanSource = findDocScanWorkflowDir({ workflowsDir });
      if (!scanSource) {
        aiError = 'no-workflow';
      } else {
        const safeJob = String(job?.jobId || 'init').replace(/[^A-Za-z0-9_-]/g, '_');
        const outFile = path.join(base, `.devflow-doc-analyze-${safeJob}.json`);
        try { fs.rmSync(outFile, { force: true }); } catch { /* ignore */ }
        try {
          let scratchRoot = progressDir;
          if (!scratchRoot) {
            try { scratchRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'df-init-scan-')); } catch { scratchRoot = ''; }
          }
          const wf = prepareDocScanWorkflow({
            sourceDir: scanSource,
            destRoot: taskTempWorkflowRoot(base, task?.name || 'init-scan'),
            base,
            docsDir,
            outFile,
          });
          const stateFile = path.join(scratchRoot, 'scan-state.json');
          const sessionFile = logPath
            ? path.join(path.dirname(logPath), `${job?.jobId || 'init'}-scan.session`)
            : path.join(scratchRoot, `${job?.jobId || 'init'}-scan.session`);
          const agentCfg = resolveAgentCfg();
          const agentBin = String(agentCfg?.bin || agentCfg?.cmd || aiBin || 'opencode').trim();
          const argsTpl = resolveAgentRunArgsTemplate(agentCfg);
          const spec = {
            bin: process.execPath,
            args: [
              RUN_WORKFLOW_STEPS,
              `--dir=${wf.parentDir}`,
              `--workflow=${wf.name}`,
              `--cwd=${base}`,
              `--state=${stateFile}`,
              `--session-file=${sessionFile}`,
              `--agent=${agentBin}`,
              `--agent-args=${argsTpl}`,
              ...(agentRunFamily(agentCfg) ? [`--agent-family=${agentRunFamily(agentCfg)}`] : []),
            ],
            cwd: base,
            env: {
              ...AGENT_ENV,
              ...(opencodeDataDir ? { XDG_DATA_HOME: String(opencodeDataDir) } : {}),
              DEVFLOW_AGENT_RESULT_PATH: ctx && ctx.agentResultPath
                ? String(ctx.agentResultPath)
                : path.join(scratchRoot, 'scan-agent-result.json'),
            },
          };
          const res = await runner.run({ runId: job?.jobId || 'init', spec, logPath, timeoutMs: timeoutFor() });
          let raw = null;
          try {
            if (fs.existsSync(outFile)) raw = parseDocAnalyzeJson(fs.readFileSync(outFile, 'utf8'));
          } catch { raw = null; }
          try { fs.rmSync(outFile, { force: true }); } catch { /* ignore */ }
          if (res && !res.spawnError && !res.timedOut && res.exitCode === 0) {
            if (!raw) raw = parseDocAnalyzeJson(res.stdout || '');
            if (raw) {
              const validated = validateDocAnalyzeResult(raw, base, { create: false });
              aiUrls = dedupeUrls(validated.repos.map((r) => r.url));
              for (const r of validated.repos) {
                const key = normalizeRemote(r.url);
                if (key && r.branch && !manualBranches.has(key)) manualBranches.set(key, r.branch);
              }
            }
          } else {
            aiError = res?.timedOut ? 'timeout' : sanitizeErr(res?.error || 'agent-failed');
          }
        } catch (e) {
          aiError = sanitizeErr(e?.message || e);
        }
      }
      if (aiError && !aiUrls.length) warnings.push(`docs-agent: ${aiError}`);
      if (aiUrls.length) {
        urls = aiUrls;
        pushPhase({ id: 'readme', status: 'done', source: 'ai', urls, error: null });
      } else if (aiError) {
        const prev = phases.find((p) => p.id === 'readme');
        if (prev && prev.source === 'none') pushPhase({ ...prev, error: aiError });
      }
    }

    const codeDir = path.join(base, 'code');
    let effectiveCodeDir = codeDir;
    let repoResults = [];
    let legacyCodeRepo = false;
    let existingCode = null;
    if (!urls.length) {
      const readmePhase = phases.find((p) => p.id === 'readme') || {};
      existingCode = detectExistingCode(base, codeDir);
      if (existingCode) {
        effectiveCodeDir = existingCode.path;
        repoResults = [{
          url: null, name: existingCode.name, path: existingCode.path,
          action: 'exists', reason: null, error: null, originMismatch: false,
        }];
      }
      pushPhase({
        id: 'clone', status: 'skipped',
        reason: readmePhase.reason === 'bad-url' ? 'bad-url' : (readmePhase.reason || 'no-url'),
        codeDir: effectiveCodeDir, repos: repoResults, error: null,
      });
    } else {
      let baseMatchesSingle = false;
      if (urls.length === 1) {
        let info = null;
        try { info = await inspectRepo(base); } catch { info = null; }
        baseMatchesSingle = !!(info && info.isRepo && info.origin && normalizeRemote(info.origin) === normalizeRemote(urls[0]));
        if (baseMatchesSingle) {
          effectiveCodeDir = base;
          repoResults = [{
            url: urls[0], name: '.', branch: info.branch || null, path: base,
            action: 'exists', reason: null, error: null, originMismatch: false,
          }];
          pushPhase({ id: 'clone', status: 'done', codeDir: effectiveCodeDir, repos: repoResults, error: null });
        }
      }
      if (baseMatchesSingle) {
        // 文档仓本身已是同源 git 仓库：直接复用根目录，不再重复 clone 到 <base>/code。
      } else {
        const repoEntries = urls.map((u) => ({ url: u, branch: manualBranches.get(normalizeRemote(u)) || '' }));
        const useBranch = repoEntries.some((r) => !!r.branch);
        const r = useBranch
          ? await applyRepos(base, repoEntries, { logger })
          : await fetchRepos(base, urls, { logger });
        if (!r.ok) {
          const err = r.error || 'clone-failed';
          errors.push(`clone: ${err}`);
          pushPhase({ id: 'clone', status: 'failed', codeDir: r.path || codeDir, repos: [], error: err });
        } else {
          repoResults = Array.isArray(r.results) ? r.results : [];
          legacyCodeRepo = !!r.legacyCodeRepo;
          effectiveCodeDir = r.codeDir || codeDir;
          const failed = repoResults.filter((x) => x && x.action === 'failed');
          for (const f of failed) errors.push(`clone ${f.name || f.url || ''}: ${f.error || 'failed'}`.trim());
          pushPhase({
            id: 'clone',
            status: failed.length ? 'failed' : 'done',
            codeDir: effectiveCodeDir,
            repos: repoResults.map((x) => ({
              url: x.url || null,
              name: x.name || null,
              branch: x.branch || null,
              path: x.path || null,
              action: x.action || 'failed',
              reason: x.reason || null,
              originMismatch: !!x.originMismatch,
              error: x.error || null,
              ...(x.message ? { message: sanitizeErr(x.message) } : {}),
            })),
            error: failed.length ? 'some-repos-failed' : null,
          });
        }
      }
    }

    const availableRepos = repoResults.filter((x) => x && ['cloned', 'pulled', 'exists'].includes(x.action));
    const repoNames = availableRepos.map((x) => x.name).filter(Boolean);
    const hasCode = repoNames.length > 0 || legacyCodeRepo || !!existingCode;

    const defaults = detectDocDefaults(base, { create: true });
    if (defaults.error) {
      errors.push(`init: ${defaults.error}`);
      pushPhase({
        id: 'init', status: 'failed', createdDirs: 0, created: 0, skipped: 0,
        agents: null, rules: { copied: 0, skipped: 0 }, error: defaults.error,
      });
    } else {
      const agents = ensureDocsAgents(base);
      try { ensureLayoutSection(base, defaults.paths, repoResults); } catch { /* best-effort */ }
      let rules = { copied: 0, skipped: 0 };
      const ruleSources = [];
      if (legacyCodeRepo) ruleSources.push(effectiveCodeDir);
      for (const repo of availableRepos) {
        if (repo.path && path.resolve(repo.path) !== base) ruleSources.push(repo.path);
      }
      for (const src of ruleSources) {
        const rr = syncAgentsRules(src, defaults.paths.rules);
        if (rr && rr.ok) {
          rules.copied += Number(rr.copied) || 0;
          rules.skipped += Number(rr.skipped) || 0;
        } else {
          rules.skipped += 1;
        }
      }
      const initFailed = agents?.ok === false;
      if (initFailed) errors.push(`init: ${agents?.error || 'agents-failed'}`);
      pushPhase({
        id: 'init',
        status: initFailed ? 'failed' : 'done',
        createdDirs: Array.isArray(defaults.created) ? defaults.created.length : 0,
        created: 0,
        skipped: 0,
        agents,
        rules,
        error: initFailed ? (agents?.error || 'agents-failed') : null,
      });
    }

    if (!hasCode) {
      pushPhase({ id: 'generate', status: 'skipped', reason: 'no-code', error: null });
    } else {
      const explicitWf = String(task?.ai?.workflowDir || task?.workflowDir || task?.workflowPath || '').trim();
      const sourceDir = explicitWf && isDir(explicitWf) ? explicitWf : findInitWorkflowDir({ workflowsDir });
      if (!sourceDir) {
        const err = 'no-init-workflow';
        errors.push(`generate: ${err}`);
        pushPhase({ id: 'generate', status: 'failed', error: err });
      } else {
        pushPhase({ id: 'generate', status: 'running', error: null });
        let scratchRoot = progressDir;
        if (!scratchRoot) {
          try { scratchRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'df-init-')); } catch { scratchRoot = ''; }
        }
        let wf = null;
        try {
          wf = prepareInitWorkflow({
            sourceDir,
            destRoot: taskTempWorkflowRoot(base, task?.name || 'init'),
            base,
            docsDir,
            codeDir: effectiveCodeDir,
            repos: existingCode ? ['.'] : (repoNames.length ? repoNames : ['.']),
            language: task?.language || '',
          });
        } catch (e) {
          const err = sanitizeErr(e?.message || e);
          errors.push(`generate: ${err}`);
          pushPhase({ id: 'generate', status: 'failed', error: err });
        }
        if (wf) {
          workflowPath = wf.dir;
          const agentCfg = resolveAgentCfg();
          const agentBin = String(agentCfg?.bin || agentCfg?.cmd || aiBin || 'opencode').trim();
          const argsTpl = resolveAgentRunArgsTemplate(agentCfg);
          const stateFile = path.join(scratchRoot, 'workflow-state.json');
          const agentResultPath = ctx && ctx.agentResultPath
            ? String(ctx.agentResultPath)
            : path.join(scratchRoot, 'agent-result.json');
          const sessionFile = logPath
            ? path.join(path.dirname(logPath), `${job?.jobId || 'init'}.session`)
            : path.join(scratchRoot, `${job?.jobId || 'init'}.session`);
          const agentEnv = opencodeDataDir ? { XDG_DATA_HOME: String(opencodeDataDir) } : {};
          const launchAt = Date.now();
          let discoveredSessionId = '';
          let discoveryBusy = false;
          const runDiscovery = async () => {
            if (!agentRegistry || !agentCfg) return discoveredSessionId;
            if (discoveryBusy) return discoveredSessionId;
            discoveryBusy = true;
            try {
              const sid = await discover({
                agent: agentCfg, cwd: base, since: launchAt, exclude: null,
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
              try {
                fs.mkdirSync(path.dirname(sessionFile), { recursive: true });
                fs.writeFileSync(sessionFile, sid, 'utf8');
              } catch { /* ignore */ }
              agentRegistry.attachSession?.(job?.jobId || '', sid, {
                source: 'init', agentId: agentCfg.id || '', agentCmd: agentCfg.cmd || '',
                cwd: base, env: agentEnv, name: String(task?.init?.base || base),
              });
              return sid;
            } catch { return discoveredSessionId; } finally { discoveryBusy = false; }
          };
          const discoveryTimers = [];
          if (agentRegistry && agentCfg) {
            try {
              agentRegistry.recordLaunch?.({
                source: 'init', jobId: job?.jobId || '', agentId: agentCfg.id || '', agentCmd: agentCfg.cmd || '',
                cwd: base, env: agentEnv, name: String(task?.init?.base || base), startedAt: launchAt,
              });
            } catch { /* ignore */ }
            for (const ms of [2000, 5000, 10000, 20000, 60000, 300000]) {
              const t = setTimeout(() => { void runDiscovery(); }, ms);
              t.unref?.();
              discoveryTimers.push(t);
            }
          }
          const spec = {
            bin: process.execPath,
            args: [
              RUN_WORKFLOW_STEPS,
              `--dir=${wf.parentDir}`,
              `--workflow=${wf.name}`,
              `--cwd=${base}`,
              `--state=${stateFile}`,
              `--session-file=${sessionFile}`,
              `--agent=${agentBin}`,
              `--agent-args=${argsTpl}`,
              ...(agentRunFamily(agentCfg) ? [`--agent-family=${agentRunFamily(agentCfg)}`] : []),
              `--agent-result=${agentResultPath}`,
              ...(task?.language ? [`--language=${task.language}`] : []),
              '--transient-retries=3',
            ],
            cwd: base,
            env: {
              ...AGENT_ENV,
              ...(opencodeDataDir ? { XDG_DATA_HOME: String(opencodeDataDir) } : {}),
              ...(progressDir ? { DEVFLOW_CONTINUE_NUDGE_FILE: path.join(progressDir, 'continue-nudge.json') } : {}),
              DEVFLOW_AGENT_RESULT_PATH: agentResultPath,
            },
          };
          try {
            const res = await runner.run({ runId: job?.jobId || 'init', spec, logPath, timeoutMs: timeoutFor() });
            for (const t of discoveryTimers) clearTimeout(t);
            await runDiscovery();
            let wfState = null;
            try { wfState = JSON.parse(fs.readFileSync(stateFile, 'utf8')); } catch { wfState = null; }
            let sid = String((wfState && wfState.sessionId) || '').trim();
            if (!sid) {
              try { sid = String(fs.readFileSync(sessionFile, 'utf8') || '').trim(); } catch { sid = ''; }
            }
            if (!sid) sid = discoveredSessionId;
            if (!sid) sid = extractSessionIdFromText(res?.stdout);
            if (sid) {
              sessionInfo = {
                agentSessionId: sid,
                ...(agentCfg?.id ? { agentId: String(agentCfg.id) } : {}),
              };
            }
            if (res && !res.spawnError && !res.timedOut && res.exitCode === 0) {
              pushPhase({ id: 'generate', status: 'done', error: null, ...(sid ? { sessionId: sid } : {}) });
            } else {
              const err = res?.timedOut ? 'timeout' : sanitizeErr(res?.error || 'agent-failed');
              errors.push(`generate: ${err}`);
              pushPhase({ id: 'generate', status: 'failed', error: err, ...(sid ? { sessionId: sid } : {}) });
            }
          } catch (e) {
            for (const t of discoveryTimers) clearTimeout(t);
            const err = sanitizeErr(e?.message || e);
            errors.push(`generate: ${err}`);
            pushPhase({ id: 'generate', status: 'failed', error: err });
          }
        }
      }
    }

    const ok = errors.length === 0;
    if (ok) {
      try {
        const lines = [
          '# void.done - docs init done marker (auto-generated, do not edit)',
          'status=success',
          `updatedAt=${new Date().toISOString()}`,
        ];
        fs.writeFileSync(path.join(base, 'void.done'), lines.join('\n') + '\n', 'utf8');
      } catch { /* best-effort */ }
    }
    const gitProvider = providerFromUrls(urls.length ? urls : repoResults.map((x) => x && x.url).filter(Boolean));
    return {
      ok,
      error: ok ? null : errors[0],
      result: {
        ok, base, phases, warnings, errors,
        ...(workflowPath ? { workflowPath } : {}),
        ...(gitProvider ? { gitProvider } : {}),
        ...sessionInfo,
      },
    };
  };
}
