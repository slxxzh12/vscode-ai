import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { exec } from 'node:child_process';
import { detectDocsDir } from '../pipeline/doc-defaults.js';
import { applyCodeRepos } from '../pipeline/code-repo-fetch.js';
import {
  buildDocAnalyzePrompt, parseDocAnalyzeJson, validateDocAnalyzeResult, enrichDetectedRepos, stripAnsi, docAnalyzeOutFile,
} from '../pipeline/doc-analyze-agent.js';
import {
  DOC_AUDIT_WF_NAME, DOC_AUDIT_WRITE_WF_NAME, parseAuditReport, parseAuditWriteResult,
} from '../pipeline/doc-audit-agent.js';
import { ensureDocsAgents, ensureLayoutSection } from '../docs-agents.js';
import { AGENT_ENV, withAgentEnv } from '../agent-env.js';
import { discoverAgentSessionId } from '../agent-resume.js';
import { resolveAgentRunArgsTemplate, agentRunFamily } from '../agent-run-args.js';
import { providerFromUrls } from '../pipeline/us-merge.js';
import { taskTempWorkflowRoot } from '../workflow-local.js';

const SERVER_DIR = path.dirname(path.dirname(fileURLToPath(import.meta.url)));
const RUN_WORKFLOW_STEPS = path.join(SERVER_DIR, 'run-workflow-steps.mjs');
export const DOC_SCAN_WF_NAME = 'code_pipeline_scan';
const PACKAGE_ROOT = path.dirname(SERVER_DIR);
const WF_SEED_ROOTS = [
  path.join(PACKAGE_ROOT, '.opencode', 'workflows_timer', 'inner', DOC_SCAN_WF_NAME),
  path.join(PACKAGE_ROOT, '.opencode', 'workflows_timer', DOC_SCAN_WF_NAME),
];

function isDir(p) {
  try { return fs.statSync(p).isDirectory(); } catch { return false; }
}

function hasMd(dir) {
  try {
    return fs.readdirSync(dir, { withFileTypes: true }).some((e) => e.isFile() && e.name.toLowerCase().endsWith('.md'));
  } catch { return false; }
}

// 查找默认识别工作流：优先数据目录 workflows_timer/inner 下的内部工作流，
// 兼容旧的 workflows_timer 根目录或语言子目录；最后回退包内种子目录。
export function findDocScanWorkflowDir({ workflowsDir = '' } = {}) {
  const roots = [];
  if (workflowsDir) {
    roots.push(path.join(workflowsDir, 'inner', DOC_SCAN_WF_NAME));
    roots.push(path.join(workflowsDir, DOC_SCAN_WF_NAME));
    roots.push(path.join(workflowsDir, 'zh-CN', DOC_SCAN_WF_NAME));
    roots.push(path.join(workflowsDir, 'en', DOC_SCAN_WF_NAME));
  }
  roots.push(...WF_SEED_ROOTS);
  for (const dir of roots) {
    if (isDir(dir) && hasMd(dir)) return dir;
  }
  return '';
}

// 查找文档梳理工作流（report / write）：优先数据目录 workflows_timer/inner，再回退包内种子目录。
export function findAuditWorkflowDir({ workflowsDir = '', name = DOC_AUDIT_WF_NAME } = {}) {
  const roots = [];
  if (workflowsDir) {
    roots.push(path.join(workflowsDir, 'inner', name));
    roots.push(path.join(workflowsDir, name));
    roots.push(path.join(workflowsDir, 'zh-CN', name));
    roots.push(path.join(workflowsDir, 'en', name));
  }
  roots.push(path.join(PACKAGE_ROOT, '.opencode', 'workflows_timer', 'inner', name));
  roots.push(path.join(PACKAGE_ROOT, '.opencode', 'workflows_timer', name));
  for (const dir of roots) {
    if (isDir(dir) && hasMd(dir)) return dir;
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

export function prepareDocScanWorkflow({ sourceDir, destRoot, base, docsDir, outFile } = {}) {
  const wfDir = path.join(destRoot, DOC_SCAN_WF_NAME);
  copyTree(sourceDir, wfDir);
  const vars = {
    base,
    docsPath: `${String(base || '').replace(/[\\/]+$/, '')}/${docsDir || 'docs'}`,
    outFile,
  };
  for (const name of fs.readdirSync(wfDir)) {
    if (!name.toLowerCase().endsWith('.md')) continue;
    const file = path.join(wfDir, name);
    if (/^100_.*\.md$/i.test(name)) {
      fs.writeFileSync(file, renderTemplate(buildDocAnalyzePrompt({ base, docsDir, outFile }), vars), 'utf8');
      continue;
    }
    const text = fs.readFileSync(file, 'utf8');
    fs.writeFileSync(file, renderTemplate(text, vars), 'utf8');
  }
  return { dir: wfDir, parentDir: destRoot, name: DOC_SCAN_WF_NAME };
}

export function prepareAuditWorkflow({
  sourceDir, destRoot, name = DOC_AUDIT_WF_NAME, vars = {},
} = {}) {
  const wfDir = path.join(destRoot, name);
  copyTree(sourceDir, wfDir);
  for (const fileName of fs.readdirSync(wfDir)) {
    if (!fileName.toLowerCase().endsWith('.md')) continue;
    const file = path.join(wfDir, fileName);
    const text = fs.readFileSync(file, 'utf8');
    fs.writeFileSync(file, renderTemplate(text, vars), 'utf8');
  }
  return { dir: wfDir, parentDir: destRoot, name };
}

function readSessionId({ stateFile, sessionFile, stdout } = {}) {
  let sid = '';
  try {
    const st = JSON.parse(fs.readFileSync(stateFile, 'utf8'));
    sid = String((st && st.sessionId) || '').trim();
  } catch { /* ignore */ }
  if (!sid) {
    try { sid = String(fs.readFileSync(sessionFile, 'utf8') || '').trim(); } catch { /* ignore */ }
  }
  if (!sid) {
    const m = stripAnsi(stdout || '').match(/"sessionID"\s*:\s*"([^"]+)"/);
    if (m) sid = m[1];
  }
  return sid;
}

function sanitizeErr(text) {
  return String(text == null ? '' : text)
    .replace(/\/\/[^/@\s]+:[^/@\s]+@/g, '//***@')
    .trim()
    .slice(0, 500);
}

function writeJsonResultFile(file, data) {
  try {
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.writeFileSync(file, JSON.stringify(data, null, 2) + '\n', 'utf8');
    return file;
  } catch { return ''; }
}

export function createDocAnalyzeExecutor({
  logger = console, resolveAgent = () => null, workflowsDir = '', applyRepos = applyCodeRepos, git = null,
  agentRegistry = null, discover = discoverAgentSessionId,
} = {}) {
  return async function runDocAnalyze({
    task, job, runner, ctx = null, aiBin = 'opencode', agentId = '', opencodeDataDir = null, logPath = '', remaining = () => 0,
  } = {}) {
    const rawBase = String(task?.docscan?.base || '').trim();
    const base = rawBase ? path.resolve(rawBase) : '';
    if (!base || !isDir(base)) {
      return { ok: false, error: 'bad-base', result: { ok: false, base: base || '', error: 'bad-base' } };
    }
    const rawMode = String(task?.docscan?.mode || '');
    const mode = ['apply', 'audit', 'audit-write'].includes(rawMode) ? rawMode : 'detect';
    const timeoutFor = () => {
      try {
        const v = Number(remaining());
        return Number.isFinite(v) && v > 0 ? v : 0;
      } catch { return 0; }
    };
    // Agent 会话发现：运行期间把发现到的会话 ID 落到 <jobId>.session，供任务队列展示并打开会话。
    const startSessionDiscovery = ({ agentCfg, sessionFile, cwd, launchAt, name, source }) => {
      let sid = '';
      let busy = false;
      const agentEnv = opencodeDataDir ? { XDG_DATA_HOME: String(opencodeDataDir) } : {};
      const runDiscovery = async () => {
        if (!agentRegistry || !agentCfg) return sid;
        if (busy) return sid;
        busy = true;
        try {
          const found = await discover({
            agent: agentCfg, cwd, since: launchAt, exclude: null,
            run: (command, { cwd: rcwd, timeoutMs = 20000 } = {}) => new Promise((resolve) => {
              try {
                exec(command, {
                  cwd: rcwd, timeout: timeoutMs, windowsHide: true, maxBuffer: 4 * 1024 * 1024,
                  env: withAgentEnv({ ...process.env, ...agentEnv }),
                }, (err, stdout) => resolve(err && !stdout ? null : String(stdout || '')));
              } catch { resolve(null); }
            }),
          });
          if (!found) return sid;
          sid = found;
          try {
            if (sessionFile) {
              fs.mkdirSync(path.dirname(sessionFile), { recursive: true });
              fs.writeFileSync(sessionFile, sid, 'utf8');
            }
          } catch { /* ignore */ }
          agentRegistry.attachSession?.(job?.jobId || '', sid, {
            source, agentId: agentCfg.id || '', agentCmd: agentCfg.cmd || '', cwd, env: agentEnv, name,
          });
          return sid;
        } catch { return sid; } finally { busy = false; }
      };
      try {
        agentRegistry?.recordLaunch?.({
          source, jobId: job?.jobId || '', agentId: agentCfg?.id || '', agentCmd: agentCfg?.cmd || '',
          cwd, env: agentEnv, name, startedAt: launchAt,
        });
      } catch { /* ignore */ }
      const timers = [];
      if (agentRegistry && agentCfg) {
        for (const ms of [2000, 5000, 10000, 20000, 60000, 300000]) {
          const t = setTimeout(() => { void runDiscovery(); }, ms);
          t.unref?.();
          timers.push(t);
        }
      }
      return { runDiscovery, clear: () => { for (const t of timers) clearTimeout(t); } };
    };

    if (mode === 'apply') {
      const repos = Array.isArray(task?.docscan?.repos) ? task.docscan.repos : [];
      const slots = task?.docscan?.slots && typeof task.docscan.slots === 'object' ? task.docscan.slots : {};
      let r;
      try {
        r = await applyRepos(base, repos, { logger, ...(git ? { git } : {}) });
      } catch (e) {
        const err = sanitizeErr(e && e.message ? e.message : e);
        return { ok: false, error: err, result: { ok: false, base, error: err } };
      }
      if (!r || !r.ok) {
        const err = (r && r.error) || 'apply-failed';
        return { ok: false, error: err, result: { ok: false, base, error: err } };
      }
      try { ensureDocsAgents(base); } catch { /* best-effort */ }
      let layout = { ok: false, path: path.join(base, 'AGENTS.md') };
      try { layout = ensureLayoutSection(base, slots, r.results); } catch (e) {
        layout = { ok: false, path: path.join(base, 'AGENTS.md'), error: sanitizeErr(e && e.message ? e.message : e) };
      }
      const repoResults = Array.isArray(r.results) ? r.results : [];
      const errors = repoResults
        .filter((x) => x && x.action === 'failed')
        .map((x) => `${x.name || x.url || ''}: ${x.error || 'failed'}`.trim());
      const ok = errors.length === 0;
      const gitProvider = providerFromUrls(repoResults.map((x) => x && x.url).filter(Boolean));
      const result = {
        ok,
        base,
        codePath: r.codeDir || path.join(base, 'code'),
        repos: repoResults,
        agentsMd: { updated: !!layout.ok, file: layout.path || path.join(base, 'AGENTS.md') },
        warnings: [],
        errors,
        ...(gitProvider ? { gitProvider } : {}),
      };
      return { ok, error: ok ? null : errors[0], result };
    }

    if (mode === 'audit' || mode === 'audit-write') {
      const docsDir = detectDocsDir(base);
      const docsPath = path.join(base, docsDir);
      const codeRaw = String(task?.docscan?.codePath || '').trim();
      const codePath = codeRaw ? path.resolve(codeRaw) : path.join(base, 'code');
      if (!isDir(codePath)) {
        return { ok: false, error: 'no-code', result: { ok: false, base, error: 'no-code' } };
      }
      const knowledgePath = String(task?.docscan?.slots?.knowledge || '').trim() || path.join(docsPath, 'knowledge');
      const agentsFile = path.join(base, 'AGENTS.md');
      const outDir = ctx && ctx.outputDir ? String(ctx.outputDir) : fs.mkdtempSync(path.join(path.dirname(logPath || base), 'df-docaudit-'));
      try { fs.mkdirSync(outDir, { recursive: true }); } catch { /* ignore */ }
      const safeJob = String(job?.jobId || 'docaudit').replace(/[^A-Za-z0-9_-]/g, '_');
      const outFile = path.join(base, `.devflow-doc-audit-${safeJob}.json`);
      const reportFile = path.join(base, `.devflow-doc-audit-report-${safeJob}.json`);
      try { fs.rmSync(outFile, { force: true }); } catch { /* ignore */ }
      if (mode === 'audit-write') {
        const report = task?.docscan?.report && typeof task.docscan.report === 'object' ? task.docscan.report : {};
        try { fs.writeFileSync(reportFile, JSON.stringify(report, null, 2), 'utf8'); } catch { /* ignore */ }
      } else {
        try { fs.rmSync(reportFile, { force: true }); } catch { /* ignore */ }
      }
      const wfName = mode === 'audit' ? DOC_AUDIT_WF_NAME : DOC_AUDIT_WRITE_WF_NAME;
      const sourceDir = findAuditWorkflowDir({ workflowsDir, name: wfName });
      if (!sourceDir) {
        try { fs.rmSync(reportFile, { force: true }); } catch { /* ignore */ }
        return { ok: false, error: 'no-workflow', result: { ok: false, base, error: 'no-workflow' } };
      }
      const stateFile = path.join(outDir, 'workflow-state.json');
      const sessionFile = logPath
        ? path.join(path.dirname(logPath), `${job?.jobId || wfName}.session`)
        : path.join(outDir, `${job?.jobId || wfName}.session`);
      let wf;
      try {
        wf = prepareAuditWorkflow({
          sourceDir,
          destRoot: taskTempWorkflowRoot(base, task?.name || wfName),
          name: wfName,
          vars: {
            base, docsPath, codePath, knowledgePath, agentsFile,
            reportFile: mode === 'audit-write' ? reportFile : '',
            outFile,
          },
        });
      } catch (e) {
        try { fs.rmSync(reportFile, { force: true }); } catch { /* ignore */ }
        const err = sanitizeErr(e && e.message ? e.message : e);
        return { ok: false, error: err, result: { ok: false, base, error: err } };
      }
      const agentCfg = (() => { try { return resolveAgent(agentId); } catch { return null; } })();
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
      ...(ctx && ctx.outputDir ? { DEVFLOW_CONTINUE_NUDGE_FILE: path.join(outDir, 'continue-nudge.json') } : {}),
      ...(ctx && ctx.agentResultPath ? { DEVFLOW_AGENT_RESULT_PATH: String(ctx.agentResultPath) } : {}),
    },
  };
  const launchAt = Date.now();
      const discovery = startSessionDiscovery({ agentCfg, sessionFile, cwd: base, launchAt, name: base, source: 'docscan' });
      let res;
      try {
        res = await runner.run({ runId: job?.jobId || wfName, spec, logPath, timeoutMs: timeoutFor() });
      } catch (e) {
        discovery.clear();
        try { fs.rmSync(reportFile, { force: true }); } catch { /* ignore */ }
        const err = sanitizeErr(e && e.message ? e.message : e);
        return { ok: false, error: err, result: { ok: false, base, error: err } };
      }
      discovery.clear();
      await discovery.runDiscovery();
      let sid = readSessionId({ stateFile, sessionFile, stdout: res?.stdout });
      const sessionInfo = sid ? { agentSessionId: sid, ...(agentCfg?.id ? { agentId: String(agentCfg.id) } : {}) } : {};
      let rawText = '';
      try {
        if (fs.existsSync(outFile)) rawText = String(fs.readFileSync(outFile, 'utf8') || '');
      } catch { rawText = ''; }
      if (!rawText) rawText = String(res?.stdout || '');
      try { fs.rmSync(outFile, { force: true }); } catch { /* ignore */ }
      try { fs.rmSync(reportFile, { force: true }); } catch { /* ignore */ }
      if (res?.spawnError || res?.timedOut || (res?.exitCode !== undefined && res?.exitCode !== null && res.exitCode !== 0)) {
        const err = res?.timedOut ? 'timeout' : (res?.spawnError ? sanitizeErr(res.spawnError) : 'agent-failed');
        return { ok: false, error: err, result: { ok: false, base, error: err, workflowPath: wf.dir, ...sessionInfo } };
      }
      if (mode === 'audit') {
        const report = parseAuditReport(rawText);
        if (!report) {
          return { ok: false, error: 'bad-json', result: { ok: false, base, error: 'bad-json', workflowPath: wf.dir, ...sessionInfo } };
        }
        const resultFile = writeJsonResultFile(path.join(base, 'doc-audit.json'), report);
        const result = {
          ok: true, error: null, base, docsPath, codePath, workflowPath: wf.dir, report,
          ...(resultFile ? { resultFile } : {}),
          ...sessionInfo,
        };
        return { ok: true, error: null, result };
      }
      const writeRes = parseAuditWriteResult(rawText);
      if (!writeRes) {
        return { ok: false, error: 'bad-json', result: { ok: false, base, error: 'bad-json', workflowPath: wf.dir, ...sessionInfo } };
      }
      const ok = writeRes.ok !== false;
      const writeResult = { ok, summary: writeRes.summary, updatedFiles: writeRes.updatedFiles };
      const resultFile = writeJsonResultFile(path.join(base, 'doc-audit-write.json'), writeResult);
      const result = {
        ok,
        error: ok ? null : 'write-failed',
        base, docsPath, codePath,
        workflowPath: wf.dir,
        summary: writeRes.summary,
        updatedFiles: writeRes.updatedFiles,
        ...(resultFile ? { resultFile } : {}),
        ...sessionInfo,
      };
      return { ok, error: ok ? null : 'write-failed', result };
    }

    const outDir = ctx && ctx.outputDir ? String(ctx.outputDir) : fs.mkdtempSync(path.join(path.dirname(logPath || base), 'df-docscan-'));
    try { fs.mkdirSync(outDir, { recursive: true }); } catch { /* ignore */ }
    const safeJob = String(job?.jobId || 'docscan').replace(/[^A-Za-z0-9_-]/g, '_');
    // 输出文件放在 base 内（agent 对 cwd 外目录可能被权限拒绝），读取后立即删除。
    const outFile = path.join(base, `.devflow-doc-analyze-${safeJob}.json`);
    try { fs.rmSync(outFile, { force: true }); } catch { /* ignore */ }
    const explicitWf = String(task?.ai?.workflowDir || task?.workflowDir || task?.workflowPath || '').trim();
    const sourceDir = explicitWf && isDir(explicitWf) ? explicitWf : findDocScanWorkflowDir({ workflowsDir });
    if (!sourceDir) {
      return { ok: false, error: 'no-workflow', result: { ok: false, base, error: 'no-workflow' } };
    }
    const docsDir = detectDocsDir(base);
    const stateFile = path.join(outDir, 'workflow-state.json');
    const sessionFile = logPath
      ? path.join(path.dirname(logPath), `${job?.jobId || 'docscan'}.session`)
      : path.join(outDir, `${job?.jobId || 'docscan'}.session`);
    let wf;
    try {
      wf = prepareDocScanWorkflow({ sourceDir, destRoot: taskTempWorkflowRoot(base, task?.name || DOC_SCAN_WF_NAME), base, docsDir, outFile });
    } catch (e) {
      const err = sanitizeErr(e && e.message ? e.message : e);
      return { ok: false, error: err, result: { ok: false, base, error: err } };
    }
    const agentCfg = (() => { try { return resolveAgent(agentId); } catch { return null; } })();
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
          ...(ctx && ctx.outputDir ? { DEVFLOW_CONTINUE_NUDGE_FILE: path.join(outDir, 'continue-nudge.json') } : {}),
          ...(ctx && ctx.agentResultPath ? { DEVFLOW_AGENT_RESULT_PATH: String(ctx.agentResultPath) } : {}),
        },
      };
      const launchAt = Date.now();
    const discovery = startSessionDiscovery({ agentCfg, sessionFile, cwd: base, launchAt, name: base, source: 'docscan' });
    let res;
    try {
      res = await runner.run({ runId: job?.jobId || 'docscan', spec, logPath, timeoutMs: timeoutFor() });
    } catch (e) {
      discovery.clear();
      const err = sanitizeErr(e && e.message ? e.message : e);
      return { ok: false, error: err, result: { ok: false, base, error: err } };
    }
    discovery.clear();
    await discovery.runDiscovery();
    const sid = readSessionId({ stateFile, sessionFile, stdout: res?.stdout });
    const sessionInfo = sid ? { agentSessionId: sid, ...(agentCfg?.id ? { agentId: String(agentCfg.id) } : {}) } : {};
    let raw = null;
    try {
      if (fs.existsSync(outFile)) raw = parseDocAnalyzeJson(fs.readFileSync(outFile, 'utf8'));
    } catch { raw = null; }
    try { fs.rmSync(outFile, { force: true }); } catch { /* ignore */ }
    if (res?.spawnError || res?.timedOut || (res?.exitCode !== undefined && res?.exitCode !== null && res.exitCode !== 0)) {
      const err = res?.timedOut ? 'timeout' : (res?.spawnError ? sanitizeErr(res.spawnError) : 'agent-failed');
      return { ok: false, error: err, result: { ok: false, base, error: err, workflowPath: wf.dir, ...sessionInfo } };
    }
    if (!raw) raw = parseDocAnalyzeJson(res?.stdout || '');
    if (!raw) {
      return { ok: false, error: 'bad-json', result: { ok: false, base, error: 'bad-json', workflowPath: wf.dir, ...sessionInfo } };
    }
    const validated = validateDocAnalyzeResult(raw, base, { create: true });
    let repos = validated.repos;
    try { repos = await enrichDetectedRepos(repos, { ...(git ? { git } : {}) }); } catch { /* keep raw */ }
    const gitProvider = providerFromUrls(repos.map((x) => x && x.url).filter(Boolean));
    const resultPayload = {
      ok: true,
      base,
      workflowPath: wf.dir,
      slots: validated.slots,
      sources: validated.sources,
      missing: validated.missing,
      codePath: validated.codePath,
      repos,
      warnings: validated.warnings,
      errors: [],
      ...(gitProvider ? { gitProvider } : {}),
    };
    const resultFile = writeJsonResultFile(docAnalyzeOutFile(base), resultPayload);
    const result = {
      ...resultPayload,
      ...(resultFile ? { resultFile } : {}),
      ...sessionInfo,
    };
    return { ok: true, error: null, result };
  };
}
