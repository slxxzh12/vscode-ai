import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import fs from 'node:fs';
import crypto from 'node:crypto';
import { fileURLToPath } from 'node:url';
import { SessionManager } from './session-manager.js';
import { WorkflowRunner } from './workflow-runner.js';
import { createWorkflowRunStore } from './workflow-run-store.js';
import { createGateway } from './ws-gateway.js';
import { createHttpApi, requireAuthHttp } from './http-api.js';
import { Projects } from './projects.js';
import { createLogger } from './log.js';
import { writeWorkflowDirHintFile } from './workflow-guard.js';
import { revealInOs } from './reveal.js';
import { createStaticServer } from './static.js';
import { isMarkdownViewerAsset, serveMarkdownViewerAsset } from './markdown-viewer-assets.js';
import { serveStatic } from './proxy/proxy-static.js';
import { ensureDefaults, loadProjects } from './config.js';
import { createCodeGroups } from './code-groups.js';
import { createCodePrefs } from './code-prefs.js';
import { createDocUpdateStore, selectedDocDirs } from './doc-update-store.js';
import { createPipelineRegistry } from './pipeline/pipeline-store.js';
import { createStateStore } from './workflow-pipeline/state.js';
import { createCodegenExecutor } from './workflow-pipeline/executor.js';
import { createInitExecutor } from './workflow-pipeline/init-executor.js';
import { createDocAnalyzeExecutor } from './workflow-pipeline/doc-analyze-executor.js';
import { createWorkflowPipelineMount } from './workflow-pipeline/mount.js';
import { resolveVerifyDir } from './pipeline/self-verify.js';
import { ensureAgentDocsConstraint } from './agent-docs.js';
import { buildDocsAgentsSection, docsRepoRootOf } from './docs-agents.js';
import { createComposerPrefs } from './composer-prefs.js';
import { createSessionProjects } from './session-projects.js';
import { createWindowState } from './window-state.js';
import { createStartupPrefs } from './startup-prefs.js';
import { createCurrentProjectStore } from './current-project.js';
import { createSessionLedger } from './session-ledger.js';
import { restoreSessions, restoreSession, restoreAgentSession } from './session-restore.js';
import { resumeSessionWorkflow } from './session-workflow-resume.js';
import { resolveAgentSessionInfo } from './agent-session-info.js';
import { createAgentSessionRegistry } from './agent-session-registry.js';
import { discoverAgentSessionId, isClaudeAgent, isOpencodeAgent, newAgentSessionId, buildLaunchCommand, warmOpencodeAutoSupport, probeOpencodeAutoSupport } from './agent-resume.js';
import { createAgentStartupGuard } from './agent-startup-guard.js';
import { claimedAgentSessionIds, findClaimOwner } from './session-claims.js';
import { CollabStore } from './collaboration/store.js';
import { loadIdentity, detectHost, rememberAuthEmployeeId } from './collaboration/identity.js';
import { CollabEngine } from './collaboration/engine.js';
import { createCollabMount } from './collaboration/http-mount.js';
import { makePeerClient } from './collaboration/peer-client.js';
import { createEventBus } from './collaboration/event-bus.js';
import { UsagePeersStore } from './usage-peers.js';
import { createSeedStore } from './seed-store.js';
import { createTaskStore } from './task-store.js';
import { createDownloadStore } from './download-store.js';
import { createSyncStore } from './sync-store.js';
import { mergeWorkflowList } from './collaboration/workflow-merge.js';
import { createCollabDb } from './collab-db.js';
import { createUsageReporter } from './usage-report.js';
import { createMemberHeartbeat } from './collaboration/member-heartbeat.js';
import { createUsageMount } from './usage-mount.js';
import { createUsageVision, callChat } from './usage-vision.js';
import { recognizeViaMaster } from './usage-recognize.js';
import { loadProbe, saveProbe, toProbeRecord } from './usage-probe-store.js';
import { createNotepadStore } from './notepad-store.js';
import { ensureAgentOnPath, probeAgentStats } from './collaboration/agent-stats.js';
import { createOpencodeInstaller } from './opencode-install.js';
import { createOpencodeMount } from './opencode-mount.js';
import { projectDir } from './project-data.js';
import { createTranslator, createTranslateMount, defaultCatalog, defaultProviderResolver } from './translate.js';
import { loadRemoteAccess, saveRemoteAccess, isRemoteEnabled, isRemoteWebAllowed, resolveRemoteTtlMs, REMOTE_TTL_DEFAULT_MS, REMOTE_TTL_MAX_MS } from './remote-access.js';
import { loadServerMode, saveServerMode, loadServerName, saveServerName } from './server-mode.js';
import { CollabS2C } from '@devflow/shared/collab';
import { SchedulerS2C } from '@devflow/shared/scheduler';
import { S2C, resolveDefaultPorts } from '@devflow/shared';
import { createScheduler } from './scheduler/index.js';
import { resolveActiveConfigFile, loadDevflowConfig, ensureConfigFile, updateServerAttrs, parseDevflowConfig, setDefaultAgent, updateAgents } from './devflow-config.js';
import { createWorkflowSeedStore } from './workflow-seed.js';
import { createWorkflowStore, readWorkflowsDir, safeName } from './workflow-store.js';
import { backupWorkflowDir, canMigrateFromVersion, restoreNonOfficial } from './workflow-upgrade.js';
import { syncTimerWorkflowTasks } from './workflow-timer-sync.js';
import { localWorkflowDir, localWorkflowDirs, globalWorkflowDirs, readLocalWorkflows, resolveWorkflowsByPriority, resolveWorkflowSource, workflowKey } from './workflow-local.js';
import { syncLocalWorkflowState, workflowLabelKey } from './workflow-local-state.js';
import { skillsStatus, installSkills, defaultSkillTarget, isFirstRunForVersion, markSkillsChecked } from './skills-install.js';
import { installVoid } from './void-install.js';
import { fallbackWorkflows } from './workflow-xml.js';
import { setLocale, getLocale, t } from './i18n.js';
import { isPeerRequest, resolveBindHost, hostRestartNeeded } from './remote-gate.js';
import { createEmbedAuth, isEmbedShellPath } from './embed-auth.js';
import { createAuditLog } from './audit-log.js';
import { createRemotePipelineMount } from './pipeline/remote-mount.js';
import { LOCALES } from '@devflow/shared/i18n';
import { readHistory, writeHistory, appendHistory, applyHistoryOps as applyHistoryOpsToList } from './message-history.js';
import { summarizeHistory, dayKey } from './history-stats.js';
import { collectStatsAuthUsers, statsDisplayName, remapStatsNames } from './stats-auth.js';
import { createInputStats } from './input-stats.js';
import { installAgentAssetsAtStartup } from './agent-assets-install.js';
import { dataHome, instanceName, instanceSeedDir, instanceFpRoot } from './data-home.js';
import { APP_DIR, resolvePort, validPort, writePortFile, writeRuntimePort, writeRuntimePid, readPortFile } from './port-file.js';
import { seedPlugins } from './proxy/relay-plugins.js';
import { publicFingerprint } from './collaboration/identity.js';
import { createVault } from './llm-vault.js';
import { createUsageStore, normalizeUsage } from './usage-store.js';
import { collectMemberOnlineUsers, collectMemberUserInfo } from './auth/online.js';
import { createLlmMount } from './proxy/llm-mount.js';
import { createLlmRelayServer } from './llm-relay-server.js';
import { detectEmployeeId, resolveRelayModel, opencodeConfigDir } from './llm-config.js';
import { listAgentProfiles, agentProfileDirs } from './agent-profiles.js';
import { createWorkflowExtraDirs } from './workflow-extra-dirs.js';
import { portPaths, ensurePortDirs } from './port-paths.js';
import { restartGuard, spawnRestart } from './port-restart.js';
import { quitAfterKill, killAllAgents } from './quit.js';
import { available as fileAssocAvailable, getState as getFileAssocState, loadPref as loadFileAssocPref, savePref as saveFileAssocPref, runAssoc as runFileAssoc } from './file-assoc.js';
import { askPortConflict, pickSqliteFile } from './native-dialog.js';
import { findPidsOnPort, killPids, isPortFree } from './port-conflict.js';
import { VERSION } from './version.js';
import { createNotice } from './notice.js';
import { createUpgradeChecker } from './upgrade.js';
import { createSelfUpgrader } from './self-upgrade.js';
import { readUpgradeConfig, writeUpgradeConfig, checkLocalDir, upgradeConfigFile } from './upgrade-local.js';
import { createPostmanHistory } from './postman-history.js';
import { createNavicatCrypto } from './navicat-crypto.js';
import { createNavicatStore } from './navicat-store.js';
import { createNavicatHistory } from './navicat-history.js';
import { createNavicatExec } from './navicat-exec.js';
import { createNavicatMount } from './navicat-mount.js';
import { buildNcx, connectionString } from './navicat-ncx.js';
import { createProxyStore, deepseekFlashSample } from './proxy/proxy-store.js';
import { createProxyCapture } from './proxy/proxy-capture.js';
import { createProxyEngine } from './proxy/proxy-engine.js';
import { createProxyMount } from './proxy/proxy-mount.js';
import { createAccessLog, userFromRequest } from './proxy/access-log.js';
import { createReportMount } from './report-mount.js';
import { createStaticUploadMount } from './static-upload-mount.js';
import { createAiSite } from './ai-site/index.js';
import { createChannels } from './channels/core.js';
import { createChannelsMount } from './channels/mount.js';
import { createAgentTaskMonitor } from './monitor/agent-task-monitor.js';
import { createAuth, createAuthMount } from './auth/index.js';
import { createAgentCleanupMount } from './disk-clean/mount.js';
import { discoverOpencodeDirs, discoverClaudeDirs, scanAgentData, createAgentCleaner } from './disk-clean/agent-cleanup.js';
import { createDiskCleanMount } from './disk-clean/system-mount.js';
import { createDiskCleanStore } from './disk-clean/store.js';
import { createDiskCleanScanner } from './disk-clean/scan.js';
import { createDiskCleanCleaner } from './disk-clean/clean.js';
import { listCategories, resolveTargets } from './disk-clean/catalog.js';
import { validateCustomDir } from './disk-clean/validate.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const log = createLogger('[server]');
const notice = createNotice();
const UPGRADE_BUNDLED_OPENCODE = (() => {
  try {
    return fs.existsSync(path.join(APP_DIR, 'opencode', 'opencode.exe'))
      || fs.existsSync(path.join(APP_DIR, 'opencode', 'opencode'));
  } catch { return false; }
})();
const upgradeConfigPath = upgradeConfigFile();
const upgradeCheckStateFile = path.join(portPaths(resolvePort()).dir, 'upgrade-last-check.json');
const upgradeChecker = createUpgradeChecker({
  currentVersion: VERSION,
  platform: process.platform,
  arch: process.arch,
  bundledOpencode: UPGRADE_BUNDLED_OPENCODE,
  getLocalDir: () => readUpgradeConfig(upgradeConfigPath).dir,
  getMasterUrls: () => {
    try {
      const list = ws?.engine?.store?.listJoinIdentities?.() || [];
      return [...new Set(list.map((it) => String(it && it.masterUrl || '').trim()).filter(Boolean))];
    } catch { return []; }
  },
  stateFile: upgradeCheckStateFile,
});
let configFile = resolveActiveConfigFile(APP_DIR, resolvePort());
// 包内自带的默认工作流目录（种子）：只读展示 / 恢复默认的来源，避免多处内联路径漂移
const WORKFLOW_SEED_DIR = path.join(__dirname, '..', '.opencode', 'workflows');
// 定时工作流库的种子目录（与 workflows 并列，同样 2 级结构）
const WORKFLOW_TIMER_SEED_DIR = path.join(__dirname, '..', '.opencode', 'workflows_timer');
let BOOT_CFG = loadDevflowConfig(configFile);
warmOpencodeAutoSupport(BOOT_CFG.agents.list || []);
const BOOT_PATHS = portPaths(resolvePort());
const HOST = resolveBindHost({
  masterOn: loadServerMode(BOOT_PATHS.serverModeFile) || isRemoteEnabled(loadRemoteAccess(BOOT_PATHS.remoteFile)),
  envHost: process.env.DEVFLOW_HOST,
});
const PORT = resolvePort();
const PORT_SOURCE = validPort(process.env.DEVFLOW_PORT) ? 'env' : (readPortFile() ? 'file' : 'default');
const selfUpgrader = createSelfUpgrader({
  appDir: APP_DIR,
  version: VERSION,
  getPort: () => actualPort || PORT,
  check: () => upgradeChecker.check(true, { manual: true }),
  env: process.env,
  platform: process.platform,
  launchNext: ({ targetDir }) => {
    spawnRestart({ appDir: APP_DIR, nextAppDir: targetDir, pid: process.pid, platform: process.platform });
    log.info('self upgrade prepared: ' + targetDir + '; exiting so the new version can start');
    setTimeout(() => quitAfterKill({ sessionManager: ws?.sessionManager, logger: log }), 400);
  },
  logger: log,
});
setLocale(BOOT_CFG.server.language);
const NODE = instanceName();
// 所有内建附加端口从主端口连续向上排：主端口+1 LLM 中转、+2 反向代理、+3 站点、+4 通道网关
const DEFAULT_PORTS = resolveDefaultPorts(PORT);
const LLM_RELAY_PORT = validPort(process.env.DEVFLOW_LLM_PORT) || DEFAULT_PORTS.llmRelay;
let llmRelayMount = null;
const llmRelay = createLlmRelayServer({ getMount: () => llmRelayMount, host: HOST, port: LLM_RELAY_PORT, logger: log });

// 默认 agent 配置（终端启动命令 + 用量采集命令 statsCmd 共用同一份）；每次实时读配置，
// 设置默认 agent 后无需重启即生效
function defaultAgent() {
  const c = loadDevflowConfig(configFile);
  const a = (c.agents.list || []).find((x) => x.id === c.agents.default) || {};
  return { ...a, id: a.id || '', cmd: a.cmd || 'opencode', statsCmd: a.statsCmd || '' };
}

// 按「当前配置的默认 Agent」或显式指定 id 解析运行期 CLI Agent：
// 每次调用实时读配置（设置里切默认 Agent 后无需重启），并把命中的可执行目录放进 PATH。
function resolveConfiguredAgent(agentId = '') {
  const c = loadDevflowConfig(configFile);
  const list = c.agents.list || [];
  const wanted = String(agentId || '').trim();
  const a = (wanted ? list.find((x) => x.id === wanted) : null)
    || list.find((x) => x.id === c.agents.default)
    || {};
  const cmd = String(a.cmd || 'opencode').trim() || 'opencode';
  const bin = ensureAgentOnPath(cmd) || cmd;
  return { ...a, id: a.id || '', cmd, bin };
}

process.on('uncaughtException', (err) => log.error('uncaughtException', err));   // 三层兜底 #3
process.on('unhandledRejection', (err) => log.error('unhandledRejection', err));

// ---- 远程访问门禁：非回环客户端必须持邀请令牌（?access=token → HttpOnly Cookie）----
const LOOPBACK = new Set(['127.0.0.1', '::1', '::ffff:127.0.0.1']);
function isLocalReq(req) {
  const ip = (req.socket && req.socket.remoteAddress) || '';
  return LOOPBACK.has(ip) || ip.startsWith('127.');
}
function parseCookies(req) {
  const out = {};
  const raw = (req.headers && req.headers.cookie) || '';
  for (const part of raw.split(';')) {
    const i = part.indexOf('=');
    if (i > 0) out[part.slice(0, i).trim()] = decodeURIComponent(part.slice(i + 1).trim());
  }
  return out;
}
const ACCESS_COOKIE = 'devflow-access';
// 网页访问Server：默认关闭（落盘 collab/remote.json）；开启后限时授权（默认 30 分钟、最长 4 小时，到期自动关闭）；
// 且默认不允许网页访问，需再勾选并允许「网页版 Server」后才放行远程网页/API
let remoteAccess = { enabled: false, expiresAt: 0, webEnabled: false, accessToken: '' };
let serverModeEnabled = false;   // Server 模式开关（落盘 collab/server-mode.json），与远程访问相互独立
let remoteCloseTimer = null;
function serverModeOn() { return serverModeEnabled === true; }
function publicBindNeeded() { return serverModeOn() || remoteActive(); }
function clearRemoteCloseTimer() {
  if (remoteCloseTimer) { clearTimeout(remoteCloseTimer); remoteCloseTimer = null; }
}
function closeRemoteAccess() {
  clearRemoteCloseTimer();
  remoteAccess = { enabled: false, expiresAt: 0, webEnabled: false, accessToken: '' };
  remoteSessions.clear();
  try { if (ws?.paths) saveRemoteAccess(ws.paths.remoteFile, remoteAccess); } catch { /* ignore */ }
}
function scheduleRemoteClose() {
  clearRemoteCloseTimer();
  if (!remoteAccess.enabled) return;
  const ms = Math.max(0, Number(remoteAccess.expiresAt) - Date.now());
  remoteCloseTimer = setTimeout(() => {
    if (!isRemoteEnabled(remoteAccess, Date.now())) closeRemoteAccess();
  }, ms);
  remoteCloseTimer.unref?.();
}
function remoteActive() {
  if (isRemoteEnabled(remoteAccess, Date.now())) return true;
  if (remoteAccess.enabled) closeRemoteAccess();
  return false;
}
function remoteWebAllowedNow() {
  if (!remoteActive()) return false;
  return isRemoteWebAllowed(remoteAccess, Date.now());
}
const REMOTE_SESSION_MS = 24 * 3600 * 1000;   // 登录会话最长 24 小时（活跃也最多 1 天）
const remoteSessions = new Map();             // sid -> { userId, employeeId, username, jwt, ip, createdAt, lastSeen }
function createRemoteSession(user = null, jwt = '', ip = '') {
  const now = Date.now();
  for (const [sid, s] of remoteSessions) if (now - s.createdAt >= REMOTE_SESSION_MS) remoteSessions.delete(sid);
  const userId = typeof user === 'string' ? user : String(user?.id || '');
  const employeeId = typeof user === 'string' ? '' : String(user?.employeeId || '');
  const username = typeof user === 'string' ? '' : String(user?.username || user?.name || '');
  const sid = crypto.randomBytes(24).toString('hex');
  remoteSessions.set(sid, {
    userId,
    employeeId,
    username,
    jwt: String(jwt || ''),
    ip: String(ip || ''),
    hostname: (() => { try { return os.hostname() || ''; } catch { return ''; } })(),
    version: VERSION,
    createdAt: now,
    lastSeen: now,
  });
  try { log.info(`remote login: user=${employeeId || username || userId} id=${userId} ip=${ip || '-'}`); } catch { /* ignore */ }
  return sid;
}
function remoteSessionOf(req) {
  const sid = parseCookies(req)[ACCESS_COOKIE];
  if (!sid) return null;
  const s = remoteSessions.get(sid);
  if (!s) return null;
  if (Date.now() - s.createdAt >= REMOTE_SESSION_MS) { remoteSessions.delete(sid); return null; }
  if (s.jwt && !verifyJwtUser(s.jwt, { touch: false })) { remoteSessions.delete(sid); return null; }
  s.lastSeen = Date.now();
  return s;
}
const REMOTE_ONLINE_WINDOW_MS = 11 * 60 * 1000;
let memberOnlineProvider = null;
let memberInfoProvider = null;
function setMemberOnlineProvider(fn) { memberOnlineProvider = typeof fn === 'function' ? fn : null; }
function setMemberInfoProvider(fn) { memberInfoProvider = typeof fn === 'function' ? fn : null; }
function onlineUsersMap(now = Date.now()) {
  const out = {};
  for (const [sid, s] of remoteSessions) {
    if (!s) continue;
    if (now - Number(s.createdAt || 0) >= REMOTE_SESSION_MS) { remoteSessions.delete(sid); continue; }
    if (!s.userId) continue;
    if (now - Number(s.lastSeen || 0) > REMOTE_ONLINE_WINDOW_MS) continue;
    out[s.userId] = Math.max(Number(out[s.userId]) || 0, Number(s.lastSeen) || 0);
  }
  try {
    const extra = memberOnlineProvider ? (memberOnlineProvider(now) || {}) : {};
    for (const [key, at] of Object.entries(extra)) {
      const ts = Number(at) || 0;
      if (ts > 0) out[key] = Math.max(Number(out[key]) || 0, ts);
    }
  } catch { /* best-effort */ }
  return out;
}
// 用户授权列表展示用：在线/最近在线时间 + IP+端口 + 黑洞版本（合并远程网页会话与群成员资料）
function authUserInfoMap(now = Date.now()) {
  const out = {};
  const put = (key, info = {}) => {
    const k = String(key || '').trim();
    if (!k) return;
    const incoming = {
      online: !!info.online,
      lastSeenAt: Number(info.lastSeenAt) || 0,
      host: String(info.host || '').trim(),
      port: Number(info.port) || 0,
      hostname: String(info.hostname || '').trim(),
      version: String(info.version || '').trim(),
    };
    const prev = out[k];
    if (!prev) { out[k] = incoming; return; }
    const preferNew = (incoming.online !== prev.online)
      ? incoming.online
      : incoming.lastSeenAt >= prev.lastSeenAt;
    const pick = (field) => (preferNew ? (incoming[field] || prev[field]) : (prev[field] || incoming[field]));
    out[k] = {
      online: prev.online || incoming.online,
      lastSeenAt: Math.max(prev.lastSeenAt, incoming.lastSeenAt),
      host: pick('host'),
      port: pick('port'),
      hostname: pick('hostname'),
      version: pick('version'),
    };
  };
  for (const [, s] of remoteSessions) {
    if (!s) continue;
    if (now - Number(s.createdAt || 0) >= REMOTE_SESSION_MS) continue;
    const online = now - Number(s.lastSeen || 0) <= REMOTE_ONLINE_WINDOW_MS;
    const rawIp = String(s.ip || '').trim().replace(/^::ffff:/, '');
    const host = rawIp && rawIp !== '::1' && rawIp !== '::' && rawIp !== '0.0.0.0' && !rawIp.startsWith('127.') ? rawIp : '';
    const info = { online, lastSeenAt: Number(s.lastSeen) || 0, host, port: 0, hostname: s.hostname || '', version: s.version || VERSION };
    if (s.userId) put(s.userId, info);
    if (s.employeeId) put(s.employeeId, info);
  }
  try {
    const extra = memberInfoProvider ? (memberInfoProvider(now) || {}) : {};
    for (const [key, info] of Object.entries(extra)) put(key, info);
  } catch { /* best-effort */ }
  return out;
}
function verifyJwtUser(token, opts = undefined) {
  const raw = String(token || '').trim();
  if (!raw) return null;
  try { return ws?.auth ? ws.auth.verify(raw, opts) : null; } catch { return null; }
}
// 开启网页访问Server 时生成专用授权用户的 JWT Token（有效期与本次授权一致）
function issueRemoteAccessToken(expMs) {
  const AUTH = ws && ws.auth;
  if (!AUTH) return '';
  const employeeId = 'remote-access';
  try {
    let u = typeof AUTH.getUserByEmployeeId === 'function' ? AUTH.getUserByEmployeeId(employeeId) : null;
    if (!u) {
      try {
        u = AUTH.createUser({ employeeId, name: 'Remote Access', enabled: true, expiresAt: expMs });
      } catch {
        u = typeof AUTH.getUserByEmployeeId === 'function' ? AUTH.getUserByEmployeeId(employeeId) : null;
      }
    } else {
      try {
        if (u.revoked) AUTH.revokeUser(u.id, false);
        if (!u.enabled) AUTH.setEnabled(u.id, true);
        AUTH.updateUser(u.id, { expiresAt: expMs });
      } catch { /* ignore */ }
    }
    const tok = AUTH.issueToken(employeeId, { exp: Math.floor(expMs / 1000) });
    return tok && tok.jwt ? String(tok.jwt) : '';
  } catch (e) {
    log.warn?.('issue remote access token failed', (e && e.message) || e);
    return '';
  }
}
// 开启/关闭远程访问、重置远程会话都属于「主机侧」操作：只允许本机访问
function denyRemote(res) {
  res.writeHead(403, { 'Content-Type': 'application/json; charset=utf-8' });
  res.end(JSON.stringify({ error: 'local-only' }));
}
let embedAuthResolver = null;
function resolveEmbedReq(req) {
  if (typeof embedAuthResolver === 'function') return embedAuthResolver(req);
  if (embedAuthResolver && typeof embedAuthResolver.resolve === 'function') return embedAuthResolver.resolve(req);
  const auth = ws && ws.embedAuth;
  if (typeof auth === 'function') return auth(req);
  if (auth && typeof auth.resolve === 'function') return auth.resolve(req);
  return null;
}
function remoteAllowed(req) {
  return remoteActive() && remoteWebAllowedNow() && !!remoteSessionOf(req);
}
// 当前请求对应的登录用户（本机返回 null，视为主机本人）
function remoteUserOf(req) {
  if (isLocalReq(req)) return null;
  const embed = resolveEmbedReq(req);
  if (embed && embed.user) return { ...embed.user, via: 'embed' };
  const session = remoteSessionOf(req);
  if (!session?.userId) return null;
  try { return ws?.auth?.getUser(session.userId) || null; } catch { return null; }
}
function clientIpOf(req) {
  const normalize = (v) => String(v || '').trim().replace(/^::ffff:/, '');
  const isLoop = (ip) => !ip || ip === '::1' || LOOPBACK.has(ip) || ip.startsWith('127.');
  const sock = normalize(req.socket && req.socket.remoteAddress);
  if (sock && !isLoop(sock)) return sock;
  const xff = normalize(String((req.headers && req.headers['x-forwarded-for']) || '').split(',')[0]);
  if (xff && !isLoop(xff)) return xff;
  return sock || xff;
}
// 文档请求（打开/刷新页面）即使持 Cookie 也要求重新验证 JWT：登录后发一次性页面令牌随 302 带回
const PAGE_TOKEN_MS = 60 * 1000;
const pageTokens = new Map();   // token -> expiresAt
function issuePageToken() {
  const t = crypto.randomBytes(16).toString('hex');
  for (const [k, exp] of pageTokens) if (exp <= Date.now()) pageTokens.delete(k);
  pageTokens.set(t, Date.now() + PAGE_TOKEN_MS);
  return t;
}
function consumePageToken(t) {
  if (!t) return false;
  const exp = pageTokens.get(t);
  if (!exp) return false;
  pageTokens.delete(t);
  return exp > Date.now();
}
// 页面文档请求：GET 且无扩展名（SPA fallback），排除 /api、/ws
function isDocumentReq(url, method) {
  if (method !== 'GET') return false;
  const p = url.pathname;
  if (p.startsWith('/api/') || p.startsWith('/ws')) return false;
  if (p === '/index.html') return true;
  return !/\.[^/]+$/.test(p);
}
function lanAddress() {
  const ifs = os.networkInterfaces();
  for (const name of Object.keys(ifs)) {
    for (const ni of (ifs[name] || [])) {
      if (ni.family === 'IPv4' && !ni.internal) return ni.address;
    }
  }
  return null;
}
// 登录后要回跳的本地路径：只允许站内绝对路径，剥掉 access/pk/password 等敏感参数
function safeNextPath(raw) {
  const s = String(raw || '');
  if (!s.startsWith('/') || s.startsWith('//')) return '/';
  try {
    const u = new URL(s, 'http://localhost');
    u.searchParams.delete('access');
    u.searchParams.delete('pk');
    u.searchParams.delete('password');
    u.searchParams.delete('__df');
    return u.pathname + (u.search ? u.search : '');
  } catch { return '/'; }
}
// 页面级请求（首页）才回跳原查询串；静态资源请求一律回首页，避免把 login 后重定向到资源
function pageNext(url) {
  return url.pathname === '/' || url.pathname === '/index.html'
    ? safeNextPath(url.pathname + url.search)
    : '/';
}
function escapeAttr(v) {
  return String(v).replace(/&/g, '&amp;').replace(/"/g, '&quot;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
}
function pageShell(title, body) {
  return `<!doctype html><html lang="zh-CN"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>${title}</title><style>body{font-family:system-ui,Segoe UI,sans-serif;background:#1e1e1e;color:#ddd;display:flex;align-items:center;justify-content:center;height:100vh;margin:0}.box{max-width:520px;padding:28px 32px;background:#252526;border:1px solid #3c3c3c;border-radius:10px;text-align:center}.box h1{font-size:18px;margin:0 0 12px}.box p{color:#aaa;line-height:1.7;font-size:13px}.box input{width:100%;box-sizing:border-box;margin:14px 0 10px;padding:10px 12px;background:#1e1e1e;border:1px solid #3c3c3c;border-radius:6px;color:#eee;font-size:14px}.box button{width:100%;padding:10px;background:#0e639c;border:none;border-radius:6px;color:#fff;font-size:14px;cursor:pointer}.err{color:#f48771;margin-top:10px}</style></head><body><div class="box"><h1>${title}</h1>${body}</div></body></html>`;
}
function remoteBlockPage() {
  return pageShell(t('remote.block_title'), `<p>${t('remote.need_invite')}</p>`);
}
function remoteWebBlockPage() {
  return pageShell(t('remote.web_block_title'), `<p>${t('remote.web_block_body')}</p>`);
}
function remoteLoginPage(showError, next = '/') {
  const note = showError ? `<p class="err">${t('remote.login_wrong')}</p>` : '';
  return pageShell(t('remote.login_title'),
    `<p>${t('remote.login_hint')}</p><form method="POST" action="/__access"><input type="hidden" name="next" value="${escapeAttr(next)}" /><input type="password" name="token" autocomplete="off" placeholder="${t('remote.jwt_token')}" /><button type="submit">${t('remote.login_submit')}</button></form>${note}`);
}

function readJsonBody(req, limit = 1024 * 1024) {
  return new Promise((resolve) => {
    let raw = '';
    req.on('data', (c) => { raw += c; if (raw.length > limit) req.destroy(); });
    req.on('end', () => { try { resolve(raw ? JSON.parse(raw) : {}); } catch { resolve({}); } });
    req.on('error', () => resolve({}));
  });
}

// requireAuth 占位钩子（spec §11）：HTTP 用 requireAuthHttp；WS 走 upgrade 处，远程需登录会话
const requireAuthWs = (req) => {
  if (isLocalReq(req)) return true;
  if (remoteAllowed(req)) return true;
  const embed = resolveEmbedReq(req);
  return !!embed;
};

let gateway = null;                                  // createGateway 赋值（档案就绪后）
const broadcastCollab = (type, payload) => {
  if (!gateway) return;
  for (const c of gateway.conns) c.send({ type, ...payload });
};
const broadcastSched = (type, payload) => {
  if (!gateway) return;
  for (const c of gateway.conns) c.send({ type, ...payload });
};
const broadcastNginx = (ev) => {
  if (!gateway) return;
  for (const c of gateway.conns) c.send({ type: 'nginx', ...ev });
};

// ---- 由档案路径构建所有数据模块（不监听端口、不建 gateway）----
// 项目级工作流：会话目录与服务启动目录下，同时读取 .opencode/workflows 与 .void/workflows
// （.opencode 优先、打包只带它），合并进系统默认（同名以本地为准），本地优先排在最前；只读、不写盘。
function workflowProjectRoot(ws, projectId = '') {
  if (!projectId) return '';
  const hit = (ws?.projects?.listProjects?.() || []).find((p) => p && p.id === projectId);
  return hit && hit.root ? hit.root : '';
}

// 收集工作流来源目录：当前会话 cwd、当前项目根目录、服务启动目录（去重、保持优先级）。
function workflowBaseRoots(ws, sessionId, projectId = '') {
  const dirs = [];
  const add = (dir) => { if (dir && !dirs.includes(dir)) dirs.push(dir); };
  if (sessionId) {
    const session = ws?.sessionManager?.get(sessionId);
    if (session && session.cwd) add(session.cwd);
  }
  add(workflowProjectRoot(ws, projectId));
  add(process.cwd());
  return dirs;
}

// 会话关联的临时工作流根目录（任务队列解压到 <cwd>/temp/<任务目录>，仅随对应 session 展示，不永久显示）
function sessionWorkflowDirs(ws, sessionId) {
  if (!sessionId) return [];
  let dir = '';
  try { dir = String(ws?.sessionManager?.get?.(sessionId)?.workflowDir || '').trim(); } catch { dir = ''; }
  if (!dir) {
    try {
      const rec = (ws?.sessionLedger?.read?.().sessions || []).find((s) => s && s.id === sessionId);
      dir = String(rec?.workflowDir || '').trim();
    } catch { dir = ''; }
  }
  if (!dir) return [];
  try { if (!fs.statSync(dir).isDirectory()) return []; } catch { return []; }
  return [dir];
}

function workflowsForSession(ws, sessionId, logger = console, language = '', projectId = '', workflowPath = '') {
  const opts = language ? { language } : {};
  const rootEntries = [];
  const projectDirs = [];
  for (const root of workflowBaseRoots(ws, sessionId, projectId)) {
    const localDirs = localWorkflowDirs(root);
    projectDirs.push(...localDirs);
    const labels = readLocalWorkflows(localDirs, logger, opts).map(workflowKey).filter(Boolean);
    rootEntries.push({ key: root, labels });
  }
  // 按优先级分层：项目 .opencode > 用户目录 ~/.config/opencode > 手动添加目录 > 会话临时 > 服务器（数据目录）。
  // 同名只保留最高优先级来源，服务器（数据目录）里的同名工作流不再显示。
  const layers = [readLocalWorkflows(projectDirs, logger, opts)];
  try {
    const globalDirs = globalWorkflowDirs();
    if (globalDirs.length) layers.push(readLocalWorkflows(globalDirs, logger, opts));
  } catch { /* ignore */ }
  try {
    const extra = ws?.workflowExtraDirs?.list?.() || [];
    if (Array.isArray(extra) && extra.length) {
      layers.push(readLocalWorkflows(extra, logger, opts).map((w) => ({ ...w, extra: true })));
    }
  } catch { /* ignore */ }
  // 仅当前会话关联的临时工作流目录（或 URL 传入的 workflowPath 所属临时目录）
  const rawTemp = sessionWorkflowDirs(ws, sessionId);
  if (sessionId) {
    try {
      const sessCwd = String(ws?.sessionManager?.get?.(sessionId)?.cwd || '').trim();
      const cwdTemp = sessCwd ? path.join(sessCwd, '.opencode', 'workflows_temp') : '';
      if (cwdTemp) {
        try { if (fs.statSync(cwdTemp).isDirectory()) rawTemp.push(cwdTemp); } catch { /* ignore */ }
      }
    } catch { /* ignore */ }
  }
  const wfPathParam = String(workflowPath || '').trim();
  if (wfPathParam) {
    try {
      const st = fs.statSync(wfPathParam);
      rawTemp.push(st.isDirectory() ? wfPathParam : path.dirname(wfPathParam));
    } catch { /* ignore */ }
  }
  const tempDirs = [...new Set(rawTemp.filter(Boolean).map((d) => path.resolve(d)))];
  if (tempDirs.length) {
    layers.push(readLocalWorkflows(tempDirs, logger, opts).map((w) => ({ ...w, temp: true })));
  }
  layers.push(ws?.workflowStore?.readAll(opts) || []);
  const merged = resolveWorkflowsByPriority(layers);
  const stateFile = ws?.paths?.dir ? path.join(ws.paths.dir, 'workflows-local-state.json') : '';
  const deleted = syncLocalWorkflowState({ file: stateFile, roots: rootEntries, logger });
  return merged.filter((w) => (w.stages || []).length > 0 && !deleted.has(workflowLabelKey(w)));
}

// 工作流目录展示：优先用户项目内的 .opencode/workflows（打包后即包内工作目录），没有再回落到数据目录
function localWorkflowRoot(ws, sessionId, projectId = '') {
  for (const root of workflowBaseRoots(ws, sessionId, projectId)) {
    const dir = localWorkflowDir(root);
    if (!dir) continue;
    try { if (fs.statSync(dir).isDirectory()) return dir; } catch { /* next */ }
  }
  return '';
}

function workflowDisplayRoot(ws, sessionId, projectId = '') {
  const temp = sessionWorkflowDirs(ws, sessionId);
  if (temp.length) return temp[0];
  return localWorkflowRoot(ws, sessionId, projectId) || ws?.workflowStore?.dir || '';
}

// 初始化基准目录：有会话且会话存在则用其 cwd，否则用当前项目根，最后回落服务启动目录
function workflowInitBaseDir(ws, sessionId, projectId = '') {
  const roots = workflowBaseRoots(ws, sessionId, projectId);
  return roots[0] || process.cwd();
}

// 在 <base>/.opencode/workflows 幂等初始化一个示例工作流（含示例提示词）。
// 目录已存在且有工作流时不覆盖、不重复；否则创建目录并写入示例。
function initLocalWorkflows(ws, sessionId, projectId = '') {
  const base = workflowInitBaseDir(ws, sessionId, projectId);
  const dir = localWorkflowDir(base);
  if (!dir) throw new Error('no-base-dir');
  const existing = readWorkflowsDir(dir, log);
  if (existing.length) return { root: dir, workflows: existing };
  fs.mkdirSync(dir, { recursive: true });
  const wf = safeName(t('wfe.init_sample_workflow'), 'workflow');
  const group = safeName(t('wfe.init_sample_group'), 'group');
  const stage = safeName(t('wfe.init_sample_stage'), 'stage');
  const prompt = safeName(t('wfe.init_sample_prompt'), 'prompt');
  const stageDir = path.join(dir, `100_${wf}`, `200_${group}`, `300_${stage}`);
  fs.mkdirSync(stageDir, { recursive: true });
  const promptFile = path.join(stageDir, `100_${prompt}.md`);
  if (!fs.existsSync(promptFile)) fs.writeFileSync(promptFile, t('wfe.init_sample_body'), 'utf8');
  return { root: dir, workflows: readWorkflowsDir(dir, log) };
}

// 编辑器操作 .opencode/workflows：只读源仍是同一目录，写操作（删除/移动/恢复默认）落在这里；
// seed=false 避免打开编辑器时把默认工作流灌进 .void。
const localWorkflowStores = new Map();
function editorWorkflowStore(ws, sessionId, local, projectId = '') {
  if (!local) return ws?.workflowStore || null;
  const dir = localWorkflowRoot(ws, sessionId, projectId);
  if (!dir) return null;
  let store = localWorkflowStores.get(dir);
  if (!store) {
    store = createWorkflowStore({
      dir,
      seedDir: WORKFLOW_SEED_DIR,
      seed: false,
      logger: log,
    });
    localWorkflowStores.set(dir, store);
  }
  return store;
}

// 提示词增改落点：优先当前项目本地 .opencode/workflows（前端展示的本地工作流优先于默认工作流），
// 本地找不到该工作流/阶段时回落到数据目录里的默认工作流。同名本地工作流会覆盖默认内容，
// 而合并列表保留默认 id，所以除 id 外还要按 label 匹配一次。
function promptTargetStore(ws, sessionId, { workflowId, workflowLabel, stageId, projectId = '' }) {
  const localStore = editorWorkflowStore(ws, sessionId, true, projectId);
  const globalStore = ws?.workflowStore;
  const hit = resolveWorkflowSource(localStore?.readAll() || [], globalStore?.readAll() || [], {
    workflowId, workflowLabel, stageId,
  });
  if (!hit) return null;
  const store = hit.source === 'local' ? localStore : globalStore;
  return store ? { store, workflowId: hit.workflowId } : null;
}

// 项目级 skills 来源：会话 cwd 与服务启动目录下的 .opencode/skills
function skillsSourceDirs(ws, sessionId) {
  const dirs = [];
  if (sessionId) {
    const session = ws?.sessionManager?.get(sessionId);
    if (session && session.cwd) dirs.push(path.join(session.cwd, '.opencode', 'skills'));
  }
  dirs.push(path.join(process.cwd(), '.opencode', 'skills'));
  return dirs;
}

// 安装目标：devflow.xml 当前默认的 agent（未显式配置 skillsDir 时按其类型落对应工具目录）
function configuredSkillTargets() {
  const c = loadDevflowConfig(configFile);
  const list = c.agents.list || [];
  const agent = list.find((a) => a.id === c.agents.default) || list[0] || { id: 'opencode', cmd: 'opencode' };
  const t = defaultSkillTarget(agent);
  return t ? [t] : [];
}

// 启动时把 workflows/agents 装进已存在的 opencode / Claude Code 目录；
// skills 不静默安装，由前端首次启动/升级到新版本时弹窗让用户确认安装。
function autoInstallSkillsAtStartup() {
  try {
    const r = installAgentAssetsAtStartup({ sourceRoot: process.cwd(), subdirs: ['workflows', 'agents'], logger: log });
    if (r && r.installed) log.info(`agent assets installed: ${r.installed}`);
  } catch (e) {
    log.warn('agent assets install failed', (e && e.message) || e);
  }
}

function buildWorkspace({ paths, port }) {
  // 所有表共用一个 SQLite 文件：<数据目录>/void.db（usage / seed / member / member_command / message）
  const usageDbFile = path.join(paths.dir, 'void.db');
  // 老库兼容：曾用名 usage.db，存在则改名迁移（不丢数据）
  try {
    const legacyDb = path.join(paths.dir, 'usage.db');
    if (!fs.existsSync(usageDbFile) && fs.existsSync(legacyDb)) fs.renameSync(legacyDb, usageDbFile);
  } catch { /* 迁移失败就按新库启动 */ }
  // usage 表既是 agent 明细，也存每台每天的合计行（agent='*'，原 peer_daily），故先建 store 供各方共用
  const usageStore = createUsageStore({ file: usageDbFile, logger: log });
  const inputStats = createInputStats({ file: paths.inputStatsFile, logger: log });
  const taskStore = createTaskStore({ file: usageDbFile, logger: log });
  // 协作元数据（下载索引/同步种子/工作流种子）一律进 void.db，不再落 json 文件
  const downloadStore = createDownloadStore({ file: usageDbFile, logger: log });
  const syncStore = createSyncStore({ file: usageDbFile, logger: log });
  const workflowSeedStore = createWorkflowSeedStore({ file: usageDbFile, logger: log });
  // 版本升级：先备份 workflows / workflows_timer（按升级时间精确到秒，保留最近 5 个版本），
  // 再清空并用新包官方内容重建；旧版本晚于 2026-12-28 且备份中含官方 void.done 标记时，
  // 才把非官方文件 copy 回来（首次升级/老版本直接丢弃旧数据）。
  const workflowVersionFile = path.join(paths.dir, 'workflows-version.txt');
  let prevWorkflowVersion = '';
  try { prevWorkflowVersion = fs.readFileSync(workflowVersionFile, 'utf8').trim(); } catch { /* first run */ }
  const workflowUpgrade = prevWorkflowVersion !== VERSION;
  const workflowBackups = {};
  if (workflowUpgrade) {
    const upgradeNow = Date.now();
    for (const name of ['workflows', 'workflows_timer']) {
      const dir = path.join(paths.dir, name);
      try { workflowBackups[name] = backupWorkflowDir(dir, { now: upgradeNow }); } catch (e) {
        workflowBackups[name] = '';
        log.warn?.(`workflow upgrade backup ${name} failed`, (e && e.message) || e);
      }
      try { if (fs.existsSync(dir)) fs.rmSync(dir, { recursive: true, force: true }); } catch (e) {
        log.warn?.(`workflow upgrade clear ${name} failed`, (e && e.message) || e);
      }
    }
  }
  // 工作流改为每端口一个目录、单文件存一条；首次启动从包内 .opencode/workflows 复制种子
  const workflowStore = createWorkflowStore({ dir: paths.workflowsDir, configFile, seedDir: WORKFLOW_SEED_DIR, seedStore: workflowSeedStore, logger: log });
  workflowStore.migrateFromConfigXml();
  if (!workflowStore.readAll().length) workflowStore.writeAll(fallbackWorkflows());
  // 额外的「定时工作流」目录：<数据目录>/workflows_timer，与 workflows 并列、同样 2 级结构；
  // 启动时从包内 .opencode/workflows_timer 补齐（不存在则仅创建空目录，供用户自行放入工作流）。
  const workflowTimerStore = createWorkflowStore({ dir: paths.workflowsTimerDir, seedDir: WORKFLOW_TIMER_SEED_DIR, logger: log });
  if (workflowUpgrade) {
    if (canMigrateFromVersion(prevWorkflowVersion)) {
      for (const name of ['workflows', 'workflows_timer']) {
        const bak = workflowBackups[name];
        if (!bak) continue;
        try {
          const r = restoreNonOfficial({ backupDir: bak, targetDir: path.join(paths.dir, name) });
          if (r.copied) log.info(`workflow upgrade restored ${name}: ${r.copied} file(s) from ${path.basename(bak)}`);
          else if (r.skipped) log.info(`workflow upgrade skipped restore ${name}: no official marker`);
        } catch (e) {
          log.warn?.(`workflow upgrade restore ${name} failed`, (e && e.message) || e);
        }
      }
    } else {
      log.info(`workflow upgrade discarded old data (prev version ${prevWorkflowVersion || 'unknown'} <= 2026-12-28)`);
    }
    try { fs.writeFileSync(workflowVersionFile, VERSION, 'utf8'); } catch (e) {
      log.warn?.('workflow version write failed', (e && e.message) || e);
    }
  }
  const workflowExtraDirs = createWorkflowExtraDirs({
    file: paths.workflowExtraDirsFile || path.join(paths.dir, 'workflow-extra-dirs.json'),
    logger: log,
  });
  const projectsFile = process.env.DEVFLOW_PROJECTS || paths.projectsFile;
  ensureDefaults(projectsFile);
  const projects = new Projects({ projects: loadProjects(projectsFile), logger: log });
  const saveProjects = () => {
    try { fs.writeFileSync(projectsFile, JSON.stringify({ projects: projects.rawProjects() }, null, 2), 'utf8'); }
    catch (e) { log.warn?.('save projects failed', e && e.message); }
  };
  // 用户还没有任何工作目录时，内置 demo_ppt 样例目录作为默认工作目录。
  // 用户可删除；删除后不保留，下次启动若仍无目录会再次加入。
  const demoPptRoot = path.join(__dirname, '..', 'demo_ppt');
  if (!projects.listProjects().length && fs.existsSync(demoPptRoot)) {
    projects.addProject({ id: 'demo_ppt', name: 'demo_ppt', root: demoPptRoot }, true);
    saveProjects();
  }
  // projectId → 项目根目录（权威来源 projects 列表）；对话数据按项目分目录存，键 = sha256(根路径)
  const projectRootOf = (projectId) => {
    if (!projectId) return '';
    const p = projects.listProjects().find((x) => x.id === projectId);
    return p ? p.root : '';
  };
  // 项目数据目录：<port>/projects/<sha256(root)>；无项目（全局）落 <port>/projects/_global
  const projectDataDirOf = (projectId) => {
    const root = projectRootOf(projectId);
    return root ? projectDir(paths.dir, root) : path.join(paths.projectsDataDir, '_global');
  };
  // 所有项目数据目录（含 _global）：供按项目分片存储的会话账本/消息历史合并读取
  const listProjectDataDirs = () => {
    const dirs = new Set([path.join(paths.projectsDataDir, '_global')]);
    for (const p of projects.listProjects()) dirs.add(projectDir(paths.dir, p.root));
    return [...dirs];
  };
  // 一次性迁移：老单文件 sessions.json 按 projectId 拆到各项目目录（在 sessionLedger 加载前执行）
  function migrateSessionsToProjects() {
    const old = paths.sessionsFile;
    if (!fs.existsSync(old)) return;
    let sessions = [];
    try { const j = JSON.parse(fs.readFileSync(old, 'utf8')); sessions = Array.isArray(j && j.sessions) ? j.sessions : []; } catch { sessions = []; }
    const buckets = new Map();
    for (const s of sessions) {
      const projectId = (s && typeof s.projectId === 'string' && s.projectId) || '';
      if (!buckets.has(projectId)) buckets.set(projectId, []);
      buckets.get(projectId).push(s);
    }
    for (const [projectId, list] of buckets) {
      const f = path.join(projectDataDirOf(projectId), 'sessions.json');
      try {
        fs.mkdirSync(path.dirname(f), { recursive: true });
        fs.writeFileSync(f, JSON.stringify({ sessions: list }, null, 2), 'utf8');
      } catch (e) { log.warn?.('sessions migrate failed', f, (e && e.message) || e); }
    }
    try { fs.rmSync(old, { force: true }); } catch { /* ignore */ }
  }
  migrateSessionsToProjects();
  // 统计采集公用一个目录（与 projectId 无关）：用户选中目录根，从它向上找 .git 执行，找不到回退用户主目录
  let statsStartDir = '';
  const setStatsCwd = (root) => { statsStartDir = String(root || ''); };
  const getStatsStartDir = () => statsStartDir || os.homedir();
  const codeGroups = createCodeGroups({ file: paths.codeGroupsFile, logger: log });
  const codePrefs = createCodePrefs({ file: paths.codePrefsFile, logger: log });
  const docUpdateStore = createDocUpdateStore({ file: paths.docUpdateFile, logger: log });
  // 多流水线（多代码仓）：注册表 + 每仓一个 usDev 实例（各自目录/state）。
  // 定时任务 auto_docs_update 每次 tick 会遍历所有流水线各跑一遍，pending 所在仓才会真正执行。
  const pipelineDir = path.join(paths.dir, 'pipeline');
  const pipelineRegistry = createPipelineRegistry({ dir: pipelineDir, logger: log });
  const workflowPipelineDir = path.join(paths.dir, 'pipeline-wt');
  const wpStateFor = (id) => createStateStore({ file: path.join(workflowPipelineDir, `state-${String(id || 'default').replace(/[^A-Za-z0-9_]/g, '_')}.json`), logger: log });
  const resolveBranchUser = (name, email) => {
    const n = String(name || '').trim();
    const local = String(email || '').trim().split('@')[0];
    const key = (s) => String(s || '').trim().toLowerCase();
    let members = [];
    try { members = collabDb.listMembers(); } catch { members = []; }
    const byEmp = members.find((m) => m.employeeId && (key(m.employeeId) === key(n) || (local && key(m.employeeId) === key(local))));
    if (byEmp) return String(byEmp.employeeId);
    const byName = members.find((m) => m.username && (key(m.username) === key(n) || (local && key(m.username) === key(local))));
    if (byName && byName.employeeId) return String(byName.employeeId);
    try {
      const authUsers = auth && typeof auth.listUsers === 'function' ? auth.listUsers('') : [];
      const hit = (Array.isArray(authUsers) ? authUsers : []).find((u) => {
        if (!u || !u.employeeId) return false;
        return key(u.employeeId) === key(n)
          || (local && key(u.employeeId) === key(local))
          || (u.username && (key(u.username) === key(n) || (local && key(u.username) === key(local))))
          || (u.name && (key(u.name) === key(n) || (local && key(u.name) === key(local))));
      });
      if (hit) return String(hit.employeeId);
    } catch { /* auth not ready */ }
    return n || local;
  };
  const agentSessionRegistry = createAgentSessionRegistry({ file: path.join(paths.dir, 'agent-sessions.json'), logger: log });
  // 流水线开发工作流：按配置的文档/方案/验证目录定位「开发自验证」测试启动环境。
  const pipelineVerifyDir = (id, info = {}) => {
    const ent = (() => { try { return pipelineRegistry.get(id) || {}; } catch { return {}; } })();
    const solutionDir = String((info && (info.solutionDir || info.docsDir)) || ent.solutionDir || '').trim();
    const ds = (() => { try { return docUpdateStore.read() || {}; } catch { return {}; } })();
    return resolveVerifyDir({
      solutionDir,
      verifyPath: String(ent.verifyDir || ds.verify?.path || '').trim(),
      docsRoot: String(ds.base?.path || '').trim(),
    });
  };
  const runCodegen = createCodegenExecutor({
    appDir: path.join(__dirname, '..'),
    workflowsDir: paths.workflowsDir,
    stateFor: wpStateFor,
    resolveBranchUser,
    resolveAgent: (agentId = '') => resolveConfiguredAgent(agentId),
    agentRegistry: agentSessionRegistry,
    verifyDirFor: pipelineVerifyDir,
    sendEmailReport: (payload) => (channels && typeof channels.sendEmailReport === 'function' ? channels.sendEmailReport(payload) : null),
    logger: log,
  });
  const runInit = createInitExecutor({
    logger: log,
    resolveAgent: (agentId = '') => resolveConfiguredAgent(agentId),
    workflowsDir: paths.workflowsDir,
    agentRegistry: agentSessionRegistry,
  });
  const runDocAnalyze = createDocAnalyzeExecutor({
    logger: log,
    resolveAgent: (agentId = '') => resolveConfiguredAgent(agentId),
    workflowsDir: paths.workflowsTimerDir,
    agentRegistry: agentSessionRegistry,
  });
  const composerPrefs = createComposerPrefs({ file: paths.composerPrefsFile, logger: log });
  const sessionProjects = createSessionProjects({ file: paths.sessionProjectsFile, logger: log });
  const windowState = createWindowState({ file: paths.windowStateFile, logger: log });
  const startupPrefs = createStartupPrefs({ file: paths.startupPrefsFile, logger: log });
  const currentProject = createCurrentProjectStore({ file: path.join(paths.dir, 'current-project.json') });
  // 新建 Agent（kind=agent）时，只有在「代码仓 + 文档仓都已选、且初始化后基础目录已存在」、
  // 并且 Agent 工作目录就在代码仓内时，才注入文档编写约束；默认不加：
  // 没有 .void 就创建；约束正文写 .void/devflow-docs-rules.md；AGENTS.md 最前面插入指向该文件的路径。
  function prepareAgentCreate(msg = {}) {
    if ((msg.kind || 'shell') !== 'agent') return null;
    const ds = docUpdateStore.read() || {};
    const codeDir = ds.code?.selected ? String(ds.code.path || '').trim() : '';
    const solDir = ds.solution?.selected ? String(ds.solution.path || '').trim() : '';
    const isDir = (p) => { try { return fs.statSync(p).isDirectory(); } catch { return false; } };
    if (!codeDir || !solDir || !isDir(codeDir) || !isDir(solDir)) return null;
    const projectRoot = msg.projectId ? (projects.listProjects().find((p) => p.id === msg.projectId)?.root || '') : '';
    const dir = String(msg.cwd || projectRoot || '').trim();
    if (!dir) return null;
    // 仅当 Agent 工作目录位于流水线代码仓内时才处理（其它项目默认不动）。
    const rel = path.relative(path.resolve(codeDir), path.resolve(dir));
    const inside = rel === '' || (!rel.startsWith('..') && !path.isAbsolute(rel));
    if (!inside) return null;
    try {
      return ensureAgentDocsConstraint(dir, { section: buildDocsAgentsSection() });
    } catch (e) {
      log.warn?.('prepareAgentCreate failed', (e && e.message) || e);
      return null;
    }
  }
  const sessionLedger = createSessionLedger({ file: paths.sessionsFile, logsDir: paths.sessionLogsDir, logDirFor: (projectId) => path.join(projectDataDirOf(projectId), 'session-logs'), sessionsDirs: listProjectDataDirs, sessionsDirFor: projectDataDirOf, logger: log });
  // 一次性迁移：老单文件 message-history.jsonc 搬到按项目分目录的位置（按 sessionId 归属，无归属落 _global）
  function migrateHistoryToProjects() {
    const old = paths.historyFile;
    if (!fs.existsSync(old)) return;
    let msgs;
    try { msgs = readHistory(old); } catch { msgs = []; }
    if (!msgs.length) { try { fs.rmSync(old, { force: true }); } catch { /* ignore */ } return; }
    const byId = new Map(sessionLedger.read().sessions.map((s) => [s.id, s.projectId || '']));
    const buckets = new Map();
    for (const m of msgs) {
      const projectId = (m.sessionId && byId.get(m.sessionId)) || '';
      if (!buckets.has(projectId)) buckets.set(projectId, []);
      buckets.get(projectId).push(m);
    }
    for (const [projectId, list] of buckets) {
      const file = path.join(projectDataDirOf(projectId), 'message-history.jsonc');
      if (!fs.existsSync(file)) writeHistory(file, list);
    }
    try { fs.rmSync(old, { force: true }); } catch { /* ignore */ }
  }
  sessionLedger.migrateLogs();
  migrateHistoryToProjects();
  // 合并读取：所有项目 + _global 的 message-history（前端一次拉全量再按项目筛选，保持旧行为）
  // 登录用户各用一份文件（message-history.<userId>.jsonc），主机本人沿用原文件
  function historyFileName(userId) { return userId ? `message-history.${userId}.jsonc` : 'message-history.jsonc'; }
  function historyFileFor(projectId, userId = '') { return path.join(projectDataDirOf(projectId), historyFileName(userId)); }
  function readHistoryAll(userId = '') {
    const all = [];
    for (const dir of listProjectDataDirs()) all.push(...readHistory(path.join(dir, historyFileName(userId))));
    return all.sort((a, b) => (Number(b.ts) || 0) - (Number(a.ts) || 0));
  }
  // 拆分写入：按 sessionId 归属项目，把全量列表写回各项目文件（无归属落 _global）
  // 未出现在本次列表里的项目也要写空，避免删除/清空最后一个会话后旧文件残留。
  function writeHistorySplit(messages, userId = '') {
    const list = Array.isArray(messages) ? messages : [];
    const byId = new Map(sessionLedger.read().sessions.map((s) => [s.id, s.projectId || '']));
    const buckets = new Map();
    for (const m of list) {
      const rawPid = (m && m.sessionId && byId.get(m.sessionId)) || '';
      const projectId = rawPid && projectRootOf(rawPid) ? rawPid : '';
      if (!buckets.has(projectId)) buckets.set(projectId, []);
      buckets.get(projectId).push(m);
    }
    for (const scope of listHistoryScopes()) {
      const items = buckets.get(scope.projectId) || [];
      const file = path.join(scope.dir, historyFileName(userId));
      if (items.length) writeHistory(file, items);
      else if (fs.existsSync(file)) writeHistory(file, []);
    }
    return readHistoryAll(userId);
  }
  // 服务端权威应用前端操作（append/remove/rename/clear），不再用客户端整表覆盖磁盘。
  function applyHistoryOpsForUser(ops, userId = '') {
    const list = applyHistoryOpsToList(readHistoryAll(userId), ops);
    writeHistorySplit(list, userId);
    return readHistoryAll(userId);
  }
  const localUsername = (() => { try { return os.userInfo().username || 'host'; } catch { return 'host'; } })();
  function listHistoryScopes() {
    const out = [{ projectId: '', dir: path.join(paths.projectsDataDir, '_global') }];
    for (const p of projects.listProjects()) out.push({ projectId: p.id, dir: projectDataDirOf(p.id) });
    return out;
  }
  function historyFileList() {
    const files = [];
    const remote = ws?.auth ? ws.auth.listUsers() : [];
    const authUsers = collectStatsAuthUsers(ws?.auth, onlineUsersMap);
    const localName = statsDisplayName(authUsers, '', localUsername);
    for (const scope of listHistoryScopes()) {
      files.push({ file: path.join(scope.dir, historyFileName('')), userId: '', userName: localName, projectId: scope.projectId });
      for (const u of remote) files.push({ file: path.join(scope.dir, historyFileName(u.id)), userId: u.id, userName: u.employeeId || u.username || '', projectId: scope.projectId });
    }
    return files;
  }
  // 合并本机会话账本与历史记录：历史行带消息/字符数，账本补齐未被历史覆盖的会话（消息数为 0）。
  function mergeLocalSessions(historyRows) {
    const rows = Array.isArray(historyRows) ? historyRows.slice() : [];
    const seen = new Set();
    for (const r of rows) if (r && r.sessionId) seen.add(r.sessionId);
    let ledger = [];
    try { ledger = sessionLedger.read().sessions || []; } catch { ledger = []; }
    for (const s of ledger) {
      if (!s || !s.id || seen.has(s.id)) continue;
      const created = Number(s.createdAt) || 0;
      let last = Math.max(Number(s.updatedAt) || 0, created);
      try { const m = sessionLedger.logMtime(s.id); if (m > last) last = m; } catch { /* ignore */ }
      rows.push({
        userId: '',
        userName: '',
        projectId: s.projectId || '',
        sessionId: s.id,
        tabName: s.name && s.name !== s.id ? s.name : '',
        messages: 0,
        chars: 0,
        firstTs: created,
        lastTs: last,
      });
      seen.add(s.id);
    }
    rows.sort((a, b) => (Number(b.lastTs) || 0) - (Number(a.lastTs) || 0) || (Number(b.messages) || 0) - (Number(a.messages) || 0));
    return rows;
  }
  function historyStats() {
    const base = summarizeHistory(historyFileList());
    // 会话汇总以本机会话账本为准：历史记录提供消息/字符数，账本补齐未进入历史（被 200 条上限截掉或从未有输入）的会话，
    // 避免汇总会话数远小于本地实际会话数。
    const sessions = mergeLocalSessions(base.sessions);
    if (!inputStats.seeded()) inputStats.seed(base.days);
    const exact = inputStats.summary();
    const merged = new Map();
    const ensure = (userId, userName) => {
      const id = String(userId || '');
      if (!merged.has(id)) merged.set(id, { userId: id, userName: '', messages: 0, chars: 0, sessions: 0, firstTs: 0, lastTs: 0 });
      const u = merged.get(id);
      if (userName && !u.userName) u.userName = userName;
      return u;
    };
    for (const u of base.users) {
      const m = ensure(u.userId, u.userName);
      m.messages = u.messages;
      m.chars = u.chars;
      m.sessions = u.sessions;
      m.firstTs = u.firstTs;
      m.lastTs = u.lastTs;
    }
    for (const u of exact.users) {
      const m = ensure(u.userId, u.userName);
      m.messages = u.messages;
      m.chars = u.chars;
    }
    const users = [...merged.values()];
    const hasExact = exact.users.length > 0;
    const authUsers = collectStatsAuthUsers(ws?.auth, onlineUsersMap);
    const out = {
      totals: {
        messages: hasExact ? exact.totals.messages : base.totals.messages,
        chars: hasExact ? exact.totals.chars : base.totals.chars,
        sessions: sessions.length,
        users: hasExact ? users.length : base.totals.users,
      },
      users,
      sessions,
      months: hasExact ? exact.months : base.months,
      days: hasExact ? exact.days : base.days,
      voidSessionDays: exact.sessionDays || [],
      authUsers,
    };
    return remapStatsNames(out, authUsers);
  }
  function chatDailyCounts() {
    const nowTs = Date.now();
    const wanted = new Set([dayKey(nowTs), dayKey(nowTs - 24 * 3600 * 1000)]);
    const out = {};
    for (const d of historyStats().days) {
      if (wanted.has(d.day)) out[d.day] = (out[d.day] || 0) + d.messages;
    }
    return out;
  }
  const agentList = () => {
    const list = loadDevflowConfig(configFile).agents.list || [];
    warmOpencodeAutoSupport(list);
    return list;
  };
  let discoveryQueue = Promise.resolve();
  function runDiscovery(session, { requireAlive = true } = {}) {
    // 串行化：避免同批会话并发读到同一份旧「已认领」集合而错配
    discoveryQueue = discoveryQueue.then(async () => {
      if (requireAlive) {
        const cur = sessionManager.get(session.id);
        if (!cur || !cur.alive) return;
      }
      const rows = sessionLedger.read().sessions;
      const already = rows.find((r) => r.id === session.id);
      if (already && already.agentSessionId) return;
      const agent = agentList().find((a) => a.id === session.agentId) || null;
      const exclude = claimedAgentSessionIds(rows, session.id);
      const sid = await discoverAgentSessionId({ agent, cwd: session.cwd, since: session.createdAt, sinceActive: Date.now(), exclude });
      if (!sid) return;
      const fresh = sessionLedger.read().sessions;
      if (claimedAgentSessionIds(fresh, session.id).has(sid)) return;   // 竞态兜底：已被别会话认领
      const row = fresh.find((r) => r.id === session.id);
      if (row) sessionLedger.upsert({ ...row, agentSessionId: sid, updatedAt: Date.now() });
    }).catch(() => { /* 发现失败不影响使用 */ });
  }
  function scheduleAgentDiscovery(session) {
    const known = sessionLedger.read().sessions.find((r) => r.id === session.id);
    if (known && known.agentSessionId) return;
    // 多次重试：agent 自己的会话可能在某次尝试时还没出现在 session list 里（首次发现越早越好）
    for (const delay of [15000, 60000, 300000, 900000]) {
      setTimeout(() => { void runDiscovery(session); }, delay).unref?.();
    }
  }
  let startupGuard = null;   // 构造 SessionManager 后立即赋值；onCreated 触发时已就绪
  const sessionManager = new SessionManager({
    logger: log,
    projectResolver: (id) => projects.listProjects().find((p) => p.id === id)?.root ?? null,
    onCreated: (s) => {
      sessionProjects.record(s.id, s.projectId);
      if (s.kind === 'workflow') return;
      // Claude 系（claudecode/codeagentcli）在创建时就定下 agent 会话 id 并拼好启动命令，
      // 立即落账本 → 恢复时 --resume 一定带得上 id；opencode 系（opencode/nga）启动命令带 --auto。
      // 随后前端按 launchCommand 启动。
      let agentSessionId = null;
      if (s.kind === 'agent') {
        const agent = agentList().find((a) => a.id === s.agentId) || null;
        if (agent && isClaudeAgent(agent) && !s.agentSessionId) {
          agentSessionId = newAgentSessionId();
          s.agentSessionId = agentSessionId;
        }
        if (agent && (isClaudeAgent(agent) || isOpencodeAgent(agent))) {
          s.launchCommand = buildLaunchCommand({ agent, agentSessionId: agentSessionId || s.agentSessionId || '' });
        }
      }
      sessionLedger.upsert({
        id: s.id, name: s.name, projectId: s.projectId, cwd: s.cwd, kind: s.kind,
        agentId: s.agentId, agentCmd: s.agentCmd, cols: s.cols, rows: s.rows,
        createdAt: s.createdAt, updatedAt: Date.now(), state: 'running',
        ...(agentSessionId ? { agentSessionId } : {}),
      });
      if (s.background) {
        try {
          for (const conn of (gateway?.conns || [])) {
            conn.send({ type: S2C.SESSION_CREATED, session: sessionManager.summary(s), background: true });
          }
        } catch { /* ignore broadcast errors */ }
      }
      if (s.kind === 'agent') {
        if (!agentSessionId) scheduleAgentDiscovery(s);
        startupGuard?.arm(s);
      }
    },
  });
  startupGuard = createAgentStartupGuard({ sessionManager, logger: log });
  sessionManager.on('data', (s, chunk) => sessionLedger.appendLog(s.id, chunk));
  sessionManager.on('exit', (s) => {
    startupGuard.disarm(s.id);
    sessionLedger.flushLog(s.id);
    const row = sessionLedger.read().sessions.find((r) => r.id === s.id);
    if (row) sessionLedger.upsert({ ...row, state: 'exited', updatedAt: Date.now() });
    // 退出/关闭时补一次 agent 会话发现：避免在 15s/60s 定时发现前就关闭而丢失 agentSessionId，
    // 导致下次恢复只能重开 agent、不能续回原对话。
    if (s.kind === 'agent') runDiscovery(s, { requireAlive: false });
  });
  sessionManager.on('removed', (id) => {
    startupGuard.disarm(id);
    sessionLedger.close(id);
    const row = sessionLedger.read().sessions.find((r) => r.id === id);
    if (row) sessionLedger.upsert({ ...row, state: 'exited', updatedAt: Date.now() });
  });
  function findLiveByAgentSessionId(agentSessionId, exceptDevflowId) {
    return findClaimOwner(sessionManager.live(), sessionLedger.read().sessions, agentSessionId, exceptDevflowId);
  }
  function isAgentSessionIdTaken(agentSessionId, exceptDevflowId) {
    return !!findLiveByAgentSessionId(agentSessionId, exceptDevflowId);
  }
  // 账本缺 agentSessionId 时现场发现一次：启动重建与左侧点击恢复共用，确保续会话命令带上 --session <id>
  async function discoverForRecord(rec) {
    const agent = (loadDevflowConfig(configFile).agents.list || []).find((a) => a.id === rec.agentId) || null;
    if (!agent) return null;
    const exclude = claimedAgentSessionIds(sessionLedger.read().sessions, rec.id);
    const sinceActive = Math.max(Number(rec.updatedAt) || 0, Number(rec.createdAt) || 0);
    return await discoverAgentSessionId({ agent, cwd: rec.cwd, since: rec.createdAt, sinceActive, exclude });
  }
  // URL 深链按「agent 类型 + agent 会话 ID」恢复：优先查我们自己启动时记录的信息，
  // 没有再去 opencode/nga 会话库找，找到后回写到自己的记录里，后续不再依赖外部存储格式。
  function resolveAgentSessionInfoForUrl({ agent, agentSessionId }) {
    const agentId = agent?.id || '';
    const own = agentSessionRegistry.find(agentSessionId, { agentId });
    if (own && own.cwd) {
      return {
        cwd: own.cwd, name: own.name || '', projectId: own.projectId || null,
        ...(own.env && Object.keys(own.env).length ? { env: own.env } : {}),
      };
    }
    const info = resolveAgentSessionInfo({
      agent, agentSessionId, portDataDir: paths.dir, projects: projects.listProjects(),
    });
    if (!info) return null;
    const out = {
      cwd: info.cwd, name: info.title || '', projectId: info.projectId || null,
      ...(info.xdgDataHome ? { env: { XDG_DATA_HOME: info.xdgDataHome } } : {}),
    };
    try {
      agentSessionRegistry.recordSession(agentSessionId, {
        source: 'resolved', agentId, cwd: out.cwd, name: out.name, projectId: out.projectId,
        ...(out.env ? { env: out.env } : {}), startedAt: Date.now(),
      });
    } catch { /* best-effort */ }
    return out;
  }
  async function restoreSessionById(id, { name, draft, agent, workflowDir, workflowId } = {}) {
    const agentId = typeof agent === 'string' ? agent.trim() : '';
    if (agentId) {
      const rows = sessionLedger.read().sessions || [];
      // 传了 agent 且 id 不是已有 devflow 会话：把 id 当作外部 agent 会话 ID 直接续接恢复。
      if (!rows.some((r) => r.id === id)) {
        return restoreAgentSession({
          ledger: sessionLedger, sessionManager, agents: agentList(), logger: log,
          agentId, agentSessionId: id, name,
          isAgentSessionIdTaken, findOwner: findLiveByAgentSessionId, discover: discoverForRecord,
          resolveInfo: resolveAgentSessionInfoForUrl,
          onRestored: handleSessionRestored,
        });
      }
    }
    return restoreSession({
      ledger: sessionLedger, sessionManager, agents: agentList(), logger: log,
      id, name, draft, projectId: sessionProjects.read()[id] || null,
      isAgentSessionIdTaken, findOwner: findLiveByAgentSessionId, discover: discoverForRecord,
      resolveInfo: resolveAgentSessionInfoForUrl,
      nameFor: (rec) => { try { return channels?.sessionNameFor?.(rec.id) || String(name || '') || ''; } catch { return String(name || '') || ''; } },
      onRestored: handleSessionRestored,
      workflowDir: typeof workflowDir === 'string' ? workflowDir : '',
      workflowId: typeof workflowId === 'string' ? workflowId : '',
    });
  }
  setInterval(() => sessionLedger.flushAll(), 10000).unref?.();
  const workflowRunStore = createWorkflowRunStore({ file: path.join(paths.dir, 'workflow-runs.json'), logger: log });
  // 交互式工作流对应的任务队列记录：sessionId → { jobId, workflowId, workflowPath, startedAt }
  const interactiveWorkflowJobs = new Map();
  const workflowCtx = () => ({ workflowStore, workflowExtraDirs, sessionManager, sessionLedger, projects, paths });
  const workflowRunner = new WorkflowRunner({
    sessionManager,
    getWorkflows: (sessionId) => workflowsForSession(
      workflowCtx(), sessionId, log, getLocale(), sessionManager.get(sessionId)?.projectId || '',
    ),
    doneMarker: (token, { runId, index }) => t('wf.done_marker', { runId, index }),
    runStore: workflowRunStore,
    logger: log,
  });
  // 恢复会话后的统一回调：会话挂钩了工作流且存在未完成进度时，续跑并跳过已完成步骤。
  const handleSessionRestored = (info = {}) => resumeSessionWorkflow({
    session: info.session,
    rec: info.rec,
    workflowRunner,
    runStore: workflowRunStore,
    listWorkflows: (sessionId) => workflowsForSession(
      workflowCtx(), sessionId, log, getLocale(), info?.session?.projectId || info?.rec?.projectId || '',
    ),
    getRunState: (q) => workflowRunStateFor(q),
    logger: log,
  });

  // 每个应用实例独立身份：machineId 取启动时 IP+端口，公私钥各自落盘（不再整机共享）
  const identity = loadIdentity({ file: paths.identityFile, employeeId: detectEmployeeId(), host: HOST, port });
  const eventBus = createEventBus();
  const collabDb = createCollabDb({ file: usageDbFile, logger: log });
  const engine = new CollabEngine({
    store: new CollabStore({ file: paths.storeFile, logger: log }),
    identity,
    peers: new UsagePeersStore({ file: paths.usagePeersFile, usageStore, logger: log }),
    seedStore: createSeedStore({ file: usageDbFile, logger: log }),
    collabDb,
    taskStore,
    downloadStore,
    syncStore,
    getWorkflowsUpdatedAt: () => { try { return fs.statSync(configFile).mtimeMs; } catch { return 0; } },
    skillsRoot: paths.skillsRoot,
    uploadDir: paths.uploadDir,
    downloadDir: paths.downloadDir,
    downloadsDir: paths.downloadsDir,
    workflowsTimerDir: paths.workflowsTimerDir,
    shareWorkflowDir: paths.shareWorkflowDir,
    events: eventBus,
    logger: log,
    getWorkflows: () => workflowStore.readAll(),
    getAgents: () => loadDevflowConfig(configFile).agents,
    mergeWorkflows: (incoming) => workflowStore.writeAll(mergeWorkflowList(workflowStore.readAll(), incoming)),
  });
  engine.peer = makePeerClient();
  setMemberOnlineProvider((now) => collectMemberOnlineUsers({ engine, now }));
  setMemberInfoProvider((now) => collectMemberUserInfo({ engine, now }));
  engine.cleanupStagedImports();
  const collabMount = createCollabMount({ engine, logger: log });
  const usagePeers = engine.peers;
  // agent 可执行文件解析：显式配置(DEVFLOW_OPENCODE) → PATH → 包内 opencode/、env/；命中后把目录插到 PATH
  // 这样用量采集（execFile）与 pty 终端命中同一份，绿色包直启也不会因 PATH 缺失而 ENOENT
  const agent = defaultAgent();
  const agentBin = ensureAgentOnPath(agent.cmd);
  if (agentBin) log.info(`agent bin resolved: ${agentBin}`);
  else log.warn(`agent "${agent.cmd}" not found on PATH; usage collection will fail (set DEVFLOW_OPENCODE to override)`);
  const opencodeInstaller = createOpencodeInstaller({
    appRoot: APP_DIR,
    getAgents: () => loadDevflowConfig(configFile).agents.list || [],
    // 下载地址走配置（devflow.xml 的 <opencode downloadUrl>）；DEVFLOW_OPENCODE_URL 优先级最高
    url: process.env.DEVFLOW_OPENCODE_URL || loadDevflowConfig(configFile).opencode?.downloadUrl || '',
    logger: log,
  });
  const opencodeMount = createOpencodeMount({ installer: opencodeInstaller });
  const opencodeStatus = opencodeInstaller.status();
  if (!opencodeStatus.anyInstalled) log.warn('no agent executable detected; opencode install prompt will be shown');
  const usageReporter = createUsageReporter({
    file: paths.usageReportFile,
    identity: () => ({ ...engine.pub }),
    peers: usagePeers,
    cmd: agent.cmd,
    statsCmd: agent.statsCmd,
    resolveAgent: () => defaultAgent(),
    getStartDir: getStatsStartDir,
    statsFile: paths.statsFile,
    getChatDaily: () => chatDailyCounts(),
    getSessions: () => historyStats().sessions,
    getVoidTotals: () => { const tt = historyStats().totals; return { messages: tt.messages, chars: tt.chars }; },
    getVoidSessionDays: () => historyStats().voidSessionDays,
    getVoidMonths: () => historyStats().months,
    onCollected: (u) => saveProbe(paths.usageProbeFile, toProbeRecord(u)),
  });
  engine.setLocalUsageSnapshot?.(() => {
    const hs = historyStats();
    const a = defaultAgent();
    return {
      agent: a.cmd || a.id || '',
      voidMessages: hs.totals.messages, voidChars: hs.totals.chars,
      voidSessionDays: hs.voidSessionDays || [],
      voidMonths: hs.months || [],
    };
  });
  engine.setAuthUsersProvider?.(() => collectStatsAuthUsers(ws?.auth, onlineUsersMap));
  const usageMount = createUsageMount({
    peers: usagePeers,
    reporter: usageReporter,
    checkToken: (tk) => { if (!serverModeOn()) return false; try { return !!(auth && auth.verify(String(tk || ''))); } catch { return false; } },
    pullFromHub: async (masterId, opts = {}) => {
      const owned = engine.store.ownedGroup(engine.pub.machineId);
      if (owned && (!masterId || owned.hubId === masterId)) {
        return { code: 'ok', ...engine.serverSnapshot(Date.now(), { days: Number(opts && opts.days) || 0 }) };
      }
      return engine.pullUsageFrom(masterId, opts);
    },
    probe: () => probeAgentStats({ ...defaultAgent(), days: usageReporter.config().days, startDir: getStatsStartDir(), statsFile: paths.statsFile }),
    isHub: (groupId) => { try { const g = engine.store.findGroup(groupId); return !!g && g.hubId === engine.pub.machineId; } catch { return false; } },
    selfId: () => engine.pub.machineId,
    loadProbe: () => loadProbe(paths.usageProbeFile),
    saveProbe: (r) => saveProbe(paths.usageProbeFile, r),
    setCwd: setStatsCwd,
    onImage: async ({ data, mime }) => {
      const cfg = usageReporter.config();
      if (cfg && cfg.masterUrl && cfg.token) {
        return recognizeViaMaster({ masterUrl: cfg.masterUrl, token: cfg.token, data, mime, identity: engine.pub, days: usageReporter.config().days });
      }
      const vision = createUsageVision({ resolveProvider: defaultProviderResolver() });
      const { metrics, model } = await vision.recognize({ data, mime });
      const a = defaultAgent();
      const usage = { agent: a.cmd, ...metrics, days: usageReporter.config().days };
      const rep = await usageReporter.reportImage(usage);
      return { metrics, model, reported: !!rep.ok, reportError: rep.error || '' };
    },
    onMultimodal: async ({ messages, model }) => {
      const r = resolveRelayModel(model);
      if (!r) { const e = new Error('bad-model'); e.code = 'bad-model'; throw e; }
      return callChat({ resolveProvider: async () => r.provider, messages, model: r.model || 'image' });
    },
    logger: log,
  });
  // 默认上报目标：入群时记住 master 的地址与邀请令牌（无需手填链接）；
  // 不在入群时立即采集，交给每 4 小时的定时窗口（或用户手动「立即上报」）。
  engine.onJoined = ({ host, port, token, user }) => {
    if (!host || !port || !token) return;
    const cfg = usageReporter.setConfig({ masterUrl: `http://${host}:${port}`, token });
    log.info(`usage report target set: ${cfg.masterUrl}`);
    // 记住邀请码里的工号并落盘：非 opencode 环境也能在重启后沿用同一身份
    try { rememberAuthEmployeeId({ file: paths.identityFile, identity: engine.identity, user }); }
    catch (e) { log.warn?.('persist joined employeeId failed', (e && e.message) || e); }
    void engine.pollDistTasks?.().catch((e) => log.warn?.('poll after join failed', (e && e.message) || e));
  };
  // 兼容旧数据：没在 collab.json 存 token 时，用用量上报配置里的 token 重连
  engine.fallbackJoinToken = () => {
    try { return String(usageReporter.config().token || ''); } catch { return ''; }
  };
  // 成员接入 Server 后定期（随机 3-5 分钟）发送心跳
  const memberHeartbeat = createMemberHeartbeat({ engine, logger: log });
  eventBus.on('friend-request', (payload) => broadcastCollab(CollabS2C.COLLAB_FRIEND_REQ, payload));
  eventBus.on('group-invite', (payload) => broadcastCollab(CollabS2C.COLLAB_GROUP_INVITE, payload));
  eventBus.on('inbox', (payload) => broadcastCollab(CollabS2C.COLLAB_INBOX, payload));
  eventBus.on('synced', () => broadcastCollab(CollabS2C.COLLAB_SYNCED, {}));
  eventBus.on('chat', (payload) => broadcastCollab(CollabS2C.COLLAB_CHAT, { groupId: payload.groupId, msg: payload.msg }));
  eventBus.on('cmd-pending', (payload) => broadcastCollab(CollabS2C.COLLAB_CMD_PENDING, payload));
  eventBus.on('heartbeat', () => broadcastCollab(CollabS2C.COLLAB_HEARTBEAT, {}));
  eventBus.on('tasks', (payload) => broadcastCollab(CollabS2C.COLLAB_TASKS, payload));
  eventBus.on('workflow-autorun', (payload) => broadcastCollab(CollabS2C.COLLAB_WORKFLOW_AUTORUN, payload));
  eventBus.on('workflow-prompt', (payload) => broadcastCollab(CollabS2C.COLLAB_WORKFLOW_PROMPT, payload));

  const groups = engine.store.listGroups();
  const isHub = groups.some((g) => g.hubId === engine.pub.machineId);
  let channels = null;
  const operatorOf = (req) => ({
    createIP: clientIpOf(req),
    employeeId: String(remoteUserOf(req)?.employeeId || remoteUserOf(req)?.username || engine.pub.employeeId || identity.employeeId || engine.pub.username || identity.username || ''),
  });
  const scheduler = createScheduler({
    dir: paths.schedulerDir,
    manifestRoot: path.join(paths.schedulerDir, 'manifests'),
    projectResolver: (id) => projects.listProjects().find((p) => p.id === id)?.root ?? null,
    logger: log,
    agentCmd: agentBin || agent?.cmd || 'opencode',
    agentId: agent?.id || '',
    resolveAgent: (agentId = '') => resolveConfiguredAgent(agentId),
    agentRegistry: agentSessionRegistry,
    opencodeDataDir: path.join(paths.dir, 'opencode-data'),
    machineId: engine.pub.machineId,
    hostport: `${HOST}:${port}`,
    role: isHub || !groups.length ? 'master' : 'slave',
    version: VERSION,
    dbFile: usageDbFile,
    pullQueueConfig: () => engine.pullQueueConfig?.(),
    operatorOf,
    defaultOperator: { createIP: '127.0.0.1', employeeId: String(engine.pub.employeeId || identity.employeeId || engine.pub.username || identity.username || '') },
    isLocal: isLocalReq,
    onLeaderChange: (isLeader) => {
      if (isLeader) {
        void (async () => {
          try { await channels?.store?.syncFromDb?.(); } catch { /* ignore */ }
          await channels?.start?.();
        })().catch((e) => log.warn?.('channels leader start failed', (e && e.message) || e));
      } else {
        void channels?.stop?.().catch((e) => log.warn?.('channels leader stop failed', (e && e.message) || e));
      }
    },
    verifyChannelToken: (token) => (channels ? channels.verifyToken(token) : null),
    onChannelTaskCreated: (task, origin, opts) => channels?.recordTaskOrigin(task, origin, opts),
    agentProfiles: () => listAgentProfiles(agentProfileDirs({
      appDir: APP_DIR,
      cwd: process.cwd(),
      configRoot: opencodeConfigDir(),
    })),
    docDirs: () => selectedDocDirs(docUpdateStore.read()),
    runCodegen,
    runInit,
    runDocAnalyze,
    onJobEvent: (evt, payload) => {
      broadcastSched(evt === 'run-end' ? SchedulerS2C.SCHED_RUN_END : SchedulerS2C.SCHED_RUN_START, payload);
      try { void channels?.handleSchedulerEvent(evt, payload); } catch { /* ignore */ }
      if (evt === 'run-end' && payload && payload.taskId) {
        try {
          const st = scheduler.store.getTask(payload.taskId);
          const publishTaskId = st && st.ai && st.ai.workflowPublishTaskId;
          if (publishTaskId) {
            const ok = Number(payload.status) === 1;
            void (async () => {
              let err = null;
              let result = null;
              try {
                const job = payload.jobId ? await scheduler.queue.getJob(payload.jobId) : null;
                let r = {};
                try { r = JSON.parse((job && job.result) || '{}'); } catch { r = {}; }
                if (!ok) err = r.error || r.reason || 'workflow-failed';
                else if (job && job.result) result = String(job.result).slice(0, 50000);
                else if (r && Object.keys(r).length) result = JSON.stringify(r).slice(0, 50000);
              } catch { if (!ok) err = 'workflow-failed'; }
              engine.handleWorkflowJobDone({
                publishTaskId: String(publishTaskId),
                schedulerTaskId: String(payload.taskId),
                jobId: String(payload.jobId || ''),
                status: ok ? 'done' : 'failed',
                error: err,
                result,
              }).catch((e) => log.warn?.('workflow job report failed', (e && e.message) || e));
            })();
          }
        } catch { /* ignore */ }
      }
    },
  });
  pipelineRegistry.attachKv({
    get: (k) => scheduler.queue.getKv(k),
    set: (k, v) => scheduler.queue.setKv(k, v),
    list: (prefix) => scheduler.queue.listKv(prefix),
  });
  const finalizeInteractiveWorkflowJob = async (sessionId, patch) => {
    const key = String(sessionId || '').trim();
    if (!key) return;
    const rec = interactiveWorkflowJobs.get(key);
    if (!rec) return;
    interactiveWorkflowJobs.delete(key);
    try {
      await scheduler.queue.updateExternalJob(rec.jobId, patch);
    } catch (e) { log.warn?.('finalize interactive workflow job failed', (e && e.message) || e); }
    if (rec.taskId) {
      try { scheduler.store.updateTask(rec.taskId, { completedAt: Date.now() }); } catch { /* ignore */ }
    }
  };
  workflowRunner.onStatus((run) => {
    if (!run) return;
    const status = String(run.status || '');
    if (status !== 'done' && status !== 'failed' && status !== 'aborted') return;
    const rec = interactiveWorkflowJobs.get(String(run.sessionId || ''));
    if (!rec) return;
    if (rec.workflowId && run.workflowId && rec.workflowId !== run.workflowId) return;
    const ok = status === 'done';
    void finalizeInteractiveWorkflowJob(run.sessionId, {
      status: ok ? 1 : 2,
      runtime: Math.max(0, Date.now() - rec.startedAt),
      result: {
        sessionId: run.sessionId, workflowPath: rec.workflowPath, workflowId: rec.workflowId || String(run.workflowId || ''),
        status, success: ok,
        ...(run.errorMessage ? { error: String(run.errorMessage) } : {}),
      },
    });
  });
  try {
    const failInteractiveJob = (session) => {
      const id = session && typeof session === 'object' ? session.id : session;
      if (!id) return;
      void finalizeInteractiveWorkflowJob(id, {
        status: 2,
        runtime: Math.max(0, Date.now() - (interactiveWorkflowJobs.get(String(id))?.startedAt || Date.now())),
        result: { sessionId: String(id), error: 'session-exited', success: false },
      });
    };
    sessionManager.on('exit', failInteractiveJob);
    sessionManager.on('removed', failInteractiveJob);
  } catch { /* ignore */ }
  const chCrypto1 = createNavicatCrypto({ keyFile: path.join(paths.channelsDir, '.key') });
  const chCrypto2 = createNavicatCrypto({ keyFile: path.join(paths.channelsDir, '.key2') });
  const channelsSec = {
    seal: (text) => chCrypto2.seal(JSON.stringify(chCrypto1.seal(String(text)))),
    open: (box) => chCrypto1.open(JSON.parse(chCrypto2.open(box))),
  };
  channels = createChannels({
    dir: paths.channelsDir,
    root: APP_DIR,
    port,
    sessionManager,
    scheduler,
    kv: {
      getChannelConfig: () => scheduler.queue.getChannelConfig(),
      setChannelConfig: (v) => scheduler.queue.setChannelConfig(v),
    },
    sec: channelsSec,
    isLeader: () => { try { return !!scheduler.isLeader?.(); } catch { return false; } },
    projects,
    resolveAgent: () => defaultAgent(),
    listAgents: () => agentList().map((a) => ({
      id: a.id,
      name: a.name || a.id,
      cmd: a.cmd || a.id,
      ...(a.resume ? { resume: a.resume } : {}),
      ...(a.resumeCmd ? { resumeCmd: a.resumeCmd } : {}),
      ...(a.resumeDiscover ? { resumeDiscover: a.resumeDiscover } : {}),
    })),
    getDefaultProjectId: () => { try { return currentProject?.read?.() || ''; } catch { return ''; } },
    resolveWorkflow: async ({ projectId = '', query = '' } = {}) => {
      try {
        const ctx = { workflowStore, workflowExtraDirs, sessionManager, sessionLedger, projects, paths };
        const list = workflowsForSession(ctx, '', log, getLocale(), projectId).filter((w) => (w.stages || []).length > 0);
        const stepCount = (w) => (w.stages || []).reduce((n, s) => n + (Array.isArray(s.prompts) ? s.prompts.length : 0), 0);
        if (!query) {
          return {
            workflows: list.map((w) => ({ id: w.id, label: w.label || w.id, steps: stepCount(w), dir: w.dir || '' })),
          };
        }
        const q = String(query).trim();
        const ql = q.toLowerCase();
        const strip = (s) => String(s || '').replace(/^\d+_/, '').toLowerCase();
        let hits = list.filter((w) => String(w.id) === q || String(w.label || '') === q || String(w.id).toLowerCase() === ql || String(w.label || '').toLowerCase() === ql);
        if (!hits.length) hits = list.filter((w) => strip(w.id) === ql || strip(w.label) === ql);
        if (!hits.length) hits = list.filter((w) => String(w.id).toLowerCase().includes(ql) || String(w.label || '').toLowerCase().includes(ql) || strip(w.id).includes(ql));
        if (!hits.length) return { error: 'not-found' };
        if (hits.length > 1) {
          const exact = hits.filter((w) => String(w.id) === q || String(w.label || '') === q);
          if (exact.length === 1) hits = exact;
          else return { error: 'ambiguous', candidates: hits.map((w) => ({ id: w.id, label: w.label || w.id })) };
        }
        const wf = hits[0];
        const dir = String(wf.dir || '').trim();
        if (!dir || !fs.existsSync(dir)) return { error: 'workflow-dir-missing' };
        const steps = stepCount(wf);
        if (!steps) return { error: 'no-steps' };
        return { workflow: { id: wf.id, label: wf.label || wf.id, dir, steps } };
      } catch (e) {
        return { error: String((e && e.message) || e) };
      }
    },
    restoreSessionById,
    stopJob: (jobId) => scheduler.consumer?.stopJob?.(jobId) || false,
    prepareAgentCreate,
    logger: log,
  });
  const channelsMount = createChannelsMount({ channels, projects, root: APP_DIR, logger: log });
  const agentTaskMonitor = createAgentTaskMonitor({
    scheduler,
    channels,
    hostport: `${HOST}:${port}`,
    stateFile: path.join(paths.dir, 'monitor', 'active-agents.json'),
    logger: log,
    onJobEnd: (payload) => {
      try { broadcastSched(SchedulerS2C.SCHED_RUN_END, payload); } catch { /* ignore */ }
      try { void channels?.handleSchedulerEvent('run-end', payload); } catch { /* ignore */ }
    },
  });
  engine.setQueueConfigProvider?.(() => scheduler.queue.config.syncConfig());
  engine.setWorkflowCwdResolver(() => {
    try {
      const pid = currentProject?.read?.();
      const p = pid ? projects.listProjects().find((x) => x.id === pid) : null;
      if (p && p.root && fs.existsSync(p.root)) return p.root;
    } catch { /* fallback */ }
    return process.cwd();
  });
  engine.setWorkflowExecutor(async ({ taskId, workflowIds, workflowDir, cwd, taskName }) => {
    const jobs = [];
    for (const workflowId of workflowIds) {
      const wfPath = path.join(workflowDir, workflowId);
      if (!fs.existsSync(wfPath)) return { ok: false, error: 'workflow-dir-missing', jobs };
      writeWorkflowDirHintFile(wfPath, cwd, getLocale());
      const label = String(workflowId).replace(/^\d+_/, '');
      // Client 执行服务端下发的命令/工作流时，任务工作目录直接指定为正在执行的任务目录（解压出的工作流目录）：
      // 随附脚本与提示词都在 cwd 内，Agent 访问不会被外部目录权限拦截；原项目目录仍保留在任务字段与提示词中。
      const input = {
        name: `${t('sched.type.workflow')} · ${label}`,
        type: 'ai', once: true, enabled: false, runCwd: wfPath, onlyLocal: true,
        ai: { source: 'prompt', prompt: '', workflowDir: wfPath, workflowProjectCwd: cwd, workflowPublishTaskId: taskId, workflowPublishWorkflowId: workflowId },
        schedule: { mode: 'interval', interval: { every: 1, unit: 'day' } },
      };
      const created = scheduler.store.createTask(input, {});
      if (created.error) return { ok: false, error: created.error, jobs };
      const run = await scheduler.engine.manualRun(created.task.id).catch((e) => ({ error: String((e && e.message) || e) }));
      if (run && run.error) {
        try { scheduler.store.deleteTask(created.task.id); } catch { /* ignore */ }
        return { ok: false, error: run.error, jobs };
      }
      jobs.push({ workflowId, schedulerTaskId: created.task.id, jobId: run && run.job ? run.job.jobId : '' });
    }
    return { ok: true, jobs };
  });
  // 删除发布任务时，一并清理它派生的内部调度任务与作业，避免残留
  engine.setWorkflowCleaner((publishTaskId) => {
    const tasks = scheduler.store.listTasks().filter((tk) => tk && tk.ai && tk.ai.workflowPublishTaskId === publishTaskId);
    for (const tk of tasks) {
      try { scheduler.store.deleteTask(tk.id); } catch { /* ignore */ }
      try { Promise.resolve(scheduler.queue.purgeTaskJobs?.(tk.id)).catch(() => {}); } catch { /* ignore */ }
    }
  });
  // 定时任务来源：workflows_timer 里的【Every/Daily/Weekly/Monthly】工作流 → 调度任务定义。
  // 启动先同步一次，之后定期重扫：新增/更新/删除（工作流被删则对应定时任务也消失）。
  // 这里只维护「任务定义」，到点由调度引擎把作业加入任务队列执行，不在此直接跑工作流。
  const resyncTimerWorkflowTasks = (force = false, dirOverride = '') => {
    try {
      const dir = dirOverride ? String(dirOverride) : paths.workflowsTimerDir;
      // 默认目录重扫时移除已消失工作流的任务；指定外部目录时只加/更新，不误删其它来源。
      const r = syncTimerWorkflowTasks({ dir, store: scheduler.store, logger: log, port, language: getLocale(), removeMissing: !dirOverride });
      const changed = !!(r && (r.created || r.updated || r.removed));
      if (changed) {
        log.info(`timer workflows resynced: +${r.created} ~${r.updated} -${r.removed} skip ${r.skipped}`);
        broadcastSched(SchedulerS2C.SCHED_TASKS_CHANGED, { reason: 'timer-resync' });
      }
      // 仅在真变化或启动时重排期，避免周期重扫反复重置 nextAt 打乱节奏。
      if (changed || force) scheduler.engine?.refreshAll?.();
      return r;
    } catch (e) { log.warn?.('resync timer workflows failed', (e && e.message) || e); return { error: String((e && e.message) || e) }; }
  };
  resyncTimerWorkflowTasks(true);
  setInterval(() => resyncTimerWorkflowTasks(false), 30 * 1000).unref?.();
  // 任务队列「继续会话」：按作业记录的 agent 会话 ID 恢复/新建会话，并注入续会话命令。
  async function resumeJobSession(jobId) {
    const job = await scheduler.queue.getJob(jobId);
    if (!job) return { ok: false, error: 'not-found' };
    let snap = {}; try { snap = JSON.parse(job.paramStr || '{}'); } catch { snap = {}; }
    let result = {}; try { result = JSON.parse(job.result || '{}'); } catch { result = {}; }
    let workflowPath = '';
    let workflowRoot = '';
    let workflowId = '';
    try {
      const task = snap.task || {};
      const wfRaw = String(result.workflowPath || task.workflowPath || task.ai?.workflowDir || task.workflowDir || task.codegen?.subtaskDir || '').trim();
      if (wfRaw && fs.existsSync(wfRaw)) {
        workflowPath = wfRaw;
        workflowRoot = path.dirname(wfRaw);
        workflowId = path.basename(wfRaw);
      }
    } catch { /* ignore */ }
    const regHit = agentSessionRegistry.findByJob?.(jobId) || null;
    const agentSessionId = String(
      result.sessionId
      || result.agentSessionId
      || result.ngaSessionId
      || (result.workflowState && result.workflowState.sessionId)
      || snap.sessionId
      || (snap.task && snap.task.ai && snap.task.ai.sessionId)
      || (regHit && regHit.agentSessionId)
      || '',
    );
    const hadSession = !!agentSessionId;
    if (hadSession) {
      try { agentSessionRegistry.recordSession(agentSessionId, { jobId }); } catch { /* best-effort */ }
    }
    const existing = hadSession ? (sessionLedger.read().sessions || []).find((s) => s.agentSessionId === agentSessionId) : null;
    if (existing && existing.id && existing.kind !== 'workflow' && existing.agentId) {
      const r = await restoreSessionById(existing.id, {
        name: existing.name,
        ...(workflowRoot ? { workflowDir: workflowRoot, ...(workflowId ? { workflowId } : {}) } : {}),
      });
      if (r && r.ok) {
        if (workflowRoot) {
          try { sessionLedger.upsert({ id: existing.id, workflowDir: workflowRoot, workflowId: workflowId || undefined }); } catch { /* ignore */ }
          try { if (r.session) { r.session.workflowDir = workflowRoot; r.session.workflowId = workflowId; } } catch { /* ignore */ }
        }
        return {
          ok: true, sessionId: r.session.id, agentSessionId, resumed: !!r.resumed, created: false,
          agent: existing.agentId || undefined, workflowPath: workflowPath || undefined, workflowId: workflowId || undefined,
        };
      }
    }
    const projectRoot = snap.task?.projectId ? (projects.listProjects().find((p) => p.id === snap.task.projectId)?.root || '') : '';
    const agents = agentList();
    const explicitAgentId = String(result.agentId || (regHit && regHit.agentId) || (snap.task?.codegen?.agent || '')).trim();
    const agentObj = (explicitAgentId ? agents.find((a) => a.id === explicitAgentId) : null)
      || (regHit && regHit.agentCmd ? agents.find((a) => a.cmd === regHit.agentCmd) : null)
      || defaultAgent();
    const taskType = String(snap.task?.type || '');
    const taskBaseCwd = taskType === 'init' ? snap.task?.init?.base
      : taskType === 'docscan' ? snap.task?.docscan?.base
        : taskType === 'codegen' ? snap.task?.codegen?.codeDir
          : '';
    const explicitCwd = String(taskBaseCwd || (regHit && regHit.cwd) || result.cwd || snap.runDir || snap.task?.runCwd || snap.task?.cwd || projectRoot || '').trim();
    let cwd = explicitCwd;
    let info = null;
    if (hadSession && (!cwd || !fs.existsSync(cwd) || !agentObj || !agentObj.id) && agentObj) {
      try { info = (await resolveAgentSessionInfoForUrl({ agent: agentObj, agentSessionId })) || null; } catch { info = null; }
      if (info && info.cwd && (!cwd || !fs.existsSync(cwd))) cwd = String(info.cwd);
    }
    if (!cwd) return { ok: false, error: 'cwd-missing' };
    if (!fs.existsSync(cwd)) {
      try { fs.mkdirSync(cwd, { recursive: true }); } catch { return { ok: false, error: 'cwd-missing' }; }
      if (!fs.existsSync(cwd)) return { ok: false, error: 'cwd-missing' };
    }
    let sessionEnv = (regHit && regHit.env) || (info && info.env) || null;
    if (hadSession && !sessionEnv && agentObj) {
      if (!info) {
        try { info = (await resolveAgentSessionInfoForUrl({ agent: agentObj, agentSessionId })) || null; } catch { info = null; }
      }
      if (info && info.env) sessionEnv = info.env;
    }
    if (!sessionEnv && agentObj && isOpencodeAgent(agentObj)) {
      sessionEnv = { XDG_DATA_HOME: path.join(paths.dir, 'opencode-data') };
    }
    // 没有对应账本记录时先落一条 draft，后续统一 restoreSessionById 走重建终端、注入日志、状态与正文同一套逻辑
    const id = `s_${crypto.randomBytes(4).toString('hex')}`;
    const draft = {
      name: snap.task?.name || (info && info.name) || (regHit && regHit.name) || '',
      projectId: snap.task?.projectId || (info && info.projectId) || null,
      cwd,
      kind: 'agent',
      agentId: agentObj?.id || explicitAgentId || null,
      agentCmd: agentObj?.cmd || String((regHit && regHit.agentCmd) || result.agentCmd || '') || 'opencode',
      ...(sessionEnv ? { env: sessionEnv } : {}),
      createdAt: Date.now(),
      updatedAt: Date.now(),
      state: 'running',
      ...(hadSession ? { agentSessionId } : {}),
      ...(workflowRoot ? { workflowDir: workflowRoot, workflowId } : {}),
    };
    const r = await restoreSessionById(id, { draft });
    if (r && r.ok) {
      if (workflowRoot) {
        try { if (r.session) { r.session.workflowDir = workflowRoot; r.session.workflowId = workflowId; } } catch { /* ignore */ }
      }
      return {
        ok: true, sessionId: r.session.id, agentSessionId: agentSessionId || undefined, resumed: !!r.resumed, created: !hadSession,
        agent: agentObj?.id || undefined, workflowPath: workflowPath || undefined, workflowId: workflowId || undefined,
      };
    }
    // 恢复失败不要把 draft 留在「running」，否则下次启动又会尝试拉起。
    sessionLedger.upsert({ id, state: 'exited', updatedAt: Date.now() });
    return { ok: false, error: r?.reason || 'restore-failed' };
  }
  // 会话关联任务的工作流执行状态（步骤完成到哪一步/失败步骤），供底部工作流步骤显示结果。
  async function workflowRunStateFor({ sessionId = '', workflowPath = '' } = {}) {
    const sid = String(sessionId || '').trim();
    const wantPath = String(workflowPath || '').trim();
    let agentSid = '';
    if (sid) {
      try { agentSid = String(sessionManager.get(sid)?.agentSessionId || '').trim(); } catch { agentSid = ''; }
      if (!agentSid) {
        try {
          const rec = (sessionLedger.read().sessions || []).find((s) => s && s.id === sid);
          agentSid = String(rec?.agentSessionId || '').trim();
        } catch { agentSid = ''; }
      }
    }
    if (!agentSid) return null;
    let jobId = '';
    try { jobId = String(agentSessionRegistry.find(agentSid)?.jobId || '').trim(); } catch { jobId = ''; }
    let job = null;
    if (jobId) {
      try { job = await scheduler.queue.getJob(jobId); } catch { job = null; }
    }
    // 运行中的调度作业可能还没把 agentSessionId+jobId 落进 registry：按运行目录的 workflow-state.json 反查。
    if (!job && agentSid) {
      try {
        const rows = await scheduler.queue.listJobs({ status: [3, 4], limit: 20 });
        for (const row of Array.isArray(rows) ? rows : []) {
          const rid = String(row?.jobId || '').trim();
          const tid = String(row?.taskId || '').trim();
          if (!rid || !tid || !scheduler?.store?.runDirFor) continue;
          const sf = path.join(scheduler.store.runDirFor(tid, rid), 'workflow-state.json');
          if (!fs.existsSync(sf)) continue;
          try {
            const st = JSON.parse(fs.readFileSync(sf, 'utf8'));
            if (String(st?.sessionId || '').trim() !== agentSid) continue;
            const cand = await scheduler.queue.getJob(rid);
            if (cand) { job = cand; jobId = rid; break; }
          } catch { /* try next */ }
        }
      } catch { /* ignore */ }
    }
    if (!job) return null;
    let result = {};
    try { result = JSON.parse(job.result || '{}'); } catch { result = {}; }
    let snap = {};
    try { snap = JSON.parse(job.paramStr || '{}'); } catch { snap = {}; }
    let state = result.workflowState;
    // 运行中的作业结果尚未写回：优先读取运行目录里实时落盘的 workflow-state.json。
    try {
      const taskId = String(job.taskId || snap.task?.id || '').trim();
      const runDir = taskId && scheduler?.store?.runDirFor ? scheduler.store.runDirFor(taskId, job.jobId) : '';
      const stateFile = runDir ? path.join(runDir, 'workflow-state.json') : '';
      if (stateFile && fs.existsSync(stateFile)) {
        const st = JSON.parse(fs.readFileSync(stateFile, 'utf8'));
        if (st && typeof st === 'object') state = st;
      }
    } catch { /* fall back to job.result */ }
    if (!state || typeof state !== 'object') return null;
    const task = snap.task || {};
    const jobWf = String(result.workflowPath || task.ai?.workflowDir || task.workflowDir || task.codegen?.subtaskDir || '').trim();
    const jobWfName = jobWf ? path.basename(jobWf) : '';
    const stateWfName = String(state.workflow || '').trim();
    const wantName = wantPath ? path.basename(wantPath) : '';
    if (wantName && jobWfName && jobWfName !== wantName && stateWfName !== wantName) return null;
    if (wantName && stateWfName && stateWfName !== wantName && jobWfName !== wantName) return null;
    return {
      workflowId: stateWfName || jobWfName || wantName,
      workflowPath: jobWf || wantPath,
      status: String(state.status || ''),
      total: Number(state.total) || 0,
      startIndex: Number.isInteger(state.startIndex) ? state.startIndex : 0,
      currentIndex: Number.isInteger(state.currentIndex) ? state.currentIndex : 0,
      completedThrough: Number.isInteger(state.completedThrough) ? state.completedThrough : -1,
      failedIndex: Number.isInteger(state.failedIndex) ? state.failedIndex : null,
      error: state.error ? String(state.error) : null,
    };
  }
  // 当前会话的实时工作流运行快照（优先内存中的活动运行，其次落盘的最近一次进度）。
  function workflowRunSnapshotFor({ sessionId = '' } = {}) {
    const sid = String(sessionId || '').trim();
    if (!sid) return null;
    try { return workflowRunner.snapshotForSession(sid); } catch { return null; }
  }
  // 内置「自动更新文档」任务：启动时确保存在，默认每分钟按「代码统计 → 更新文档」勾选的目录拉取最新提交。
  try {
    const r = scheduler.store.ensureTask('auto_docs_update', {
      name: t('sched.docs.task_name'),
      enabled: true,
      type: 'docs',
      schedule: { mode: 'interval', interval: { every: 1, unit: 'minute' } },
      uniqueKey: 'auto_docs_update',
      onlyLocal: true,
      maxRunMilliSecond: 5 * 60 * 1000,
    });
    if (r && r.created) log.info('scheduler ensured auto docs update task');
      scheduler.store.updateTask('auto_docs_update', { maxRunMilliSecond: 60 * 60 * 1000 });
  } catch (e) { log.warn('ensure auto docs update task failed', (e && e.message) || e); }
  scheduler.store.setRuntimeProvider((id) => ({
    nextRunAt: scheduler.engine.nextRunAtOf(id),
    lastRun: null,
  }));
  scheduler.engine.onEvent((evt, payload) => {
    broadcastSched(SchedulerS2C.SCHED_TASKS_CHANGED, payload);
  });
  const pipelineMount = createWorkflowPipelineMount({
    dir: path.join(paths.dir, 'pipeline'),
    registry: pipelineRegistry,
    scheduler,
    stateFor: wpStateFor,
    workflowsDir: paths.workflowsDir,
    resolveBranchUser,
    operatorOf,
    logger: log,
    runCodegen,
    aiBin: agentBin || agent?.cmd || 'opencode',
    resolveAgent: (agentId = '') => resolveConfiguredAgent(agentId),
    opencodeDataDir: path.join(paths.dir, 'opencode-data'),
    verifyDirFor: pipelineVerifyDir,
  });

  const postmanHistory = createPostmanHistory({ dir: paths.postmanDir });
  const notepadStore = createNotepadStore({ dir: paths.notepadDir });
  // 左侧文件树：yaml/translate 各用独立目录；文本、Markdown、JS 共用 tools/notepad，方便互相打开
  const fileStores = {
    notepad: notepadStore,
    yaml: createNotepadStore({ dir: paths.yamlDir }),
    js: notepadStore,
    translate: createNotepadStore({ dir: paths.translateDir }),
    markdown: notepadStore,
  };
  const navicatCrypto = createNavicatCrypto({ keyFile: path.join(paths.navicatDir, '.key') });
  // 连接档案/文件夹/查询历史统一存 void.db（SQLite），旧的 profiles.json / history.json 首次启动自动迁移
  const navicatStore = createNavicatStore({
    file: usageDbFile,
    crypto: navicatCrypto,
    legacyFile: path.join(paths.navicatDir, 'profiles.json'),
  });
  const navicatHistory = createNavicatHistory({
    file: usageDbFile,
    legacyFile: path.join(paths.navicatDir, 'history.json'),
  });
  const navicatMount = createNavicatMount({
    store: navicatStore,
    exec: createNavicatExec({}),
    ncx: { buildNcx, connectionString },
    history: navicatHistory,
    pickFile: pickSqliteFile,
    logger: log,
  });
  let aiSite = null;
  const prefixOverlap = (a, b) => !!a && !!b && (a === b || String(a).startsWith(String(b) + '/') || String(b).startsWith(String(a) + '/'));
  const proxyStore = createProxyStore({
    file: path.join(paths.proxyDir, 'rules.json'),
    reservedPorts: [port, LLM_RELAY_PORT, DEFAULT_PORTS.site, DEFAULT_PORTS.gateway],
    seed: [deepseekFlashSample(DEFAULT_PORTS.proxy)],
    portPlan: DEFAULT_PORTS,
    isPrefixTaken: (prefix) => prefixOverlap(prefix, aiSite?.configStore?.get?.().pathPrefix),
  });
  const defaultPptRoot = path.join(APP_DIR, 'demo_ppt');
  const proxyCapture = createProxyCapture({ rootDir: paths.proxyCapturesDir, onEvent: broadcastNginx });
  const proxyAccessLog = createAccessLog({ file: paths.proxyAccessLogFile, logger: log });
  let authForLog = null;
  const proxyEngine = createProxyEngine({
    store: proxyStore,
    capture: proxyCapture,
    httpServer: server,
    onEvent: broadcastNginx,
    logger: log,
    defaultPptRoot,
    accessLog: proxyAccessLog,
    identifyUser: (req) => userFromRequest(req, authForLog),
  });
  const proxyMount = createProxyMount({
    store: proxyStore, engine: proxyEngine, capture: proxyCapture, logger: log,
    onRulesChanged: () => aiSite?.apply?.(),
    getSiteInfo: () => {
      const c = aiSite?.configStore?.get?.();
      return c ? { listenHost: c.listenHost, listenPort: c.listenPort, defaultStaticDir: defaultPptRoot, lanHost: detectHost() } : null;
    },
  });
  const reportMount = createReportMount({ store: proxyStore, logger: log });
  const llmVault = createVault({ file: path.join(paths.dir, 'llm.vault.json') });
  // 统一用户授权（AI 工具网站 + LLM 中转站共用）
  const auth = createAuth({
    dir: paths.authDir,
    logger: log,
    legacyAiSiteFile: path.join(paths.aiSiteDir, 'users.json'),
    legacyLlmFile: path.join(paths.dir, 'llm.vault.json'),
    getLegacyLlmTokens: () => {
      try {
        if (!llmVault.status().unlocked) return null;
        const d = llmVault.getData();
        return { tokens: Array.isArray(d.tokens) ? d.tokens : [] };
      } catch { return null; }
    },
    stripLegacyLlm: () => {
      try {
        if (!llmVault.status().unlocked) return;
        const d = llmVault.getData();
        if (!('jwtSecret' in d) && !(Array.isArray(d.tokens) && d.tokens.length)) return;
        llmVault.update((x) => { delete x.jwtSecret; x.tokens = []; });
      } catch (e) { log.warn?.('auth strip legacy vault failed', (e && e.message) || e); }
    },
  });
  authForLog = auth;
  // 启动时幂等迁移旧用户/令牌（失败不阻断启动）
  try { auth.migrateLegacy(); } catch (e) { log.warn?.('auth migrate failed', (e && e.message) || e); }
  const authMount = createAuthMount({ auth, isLocal: isLocalReq, logger: log, onlineUsers: onlineUsersMap, userInfo: authUserInfoMap });
  const staticUploadMount = createStaticUploadMount({
    auth,
    store: proxyStore,
    defaultStaticDir: defaultPptRoot,
    recordsFile: path.join(paths.dir, 'static-upload-records.json'),
    isLocal: isLocalReq,
    logger: log,
  });
  aiSite = createAiSite({
    dir: paths.aiSiteDir,
    auth,
    lanHost: () => detectHost(),
    localEmployeeId: () => detectEmployeeId(),
    apiBase: `http://127.0.0.1:${PORT}`,
    getPipelineInfo: () => {
      try {
        const act = pipelineRegistry.active() || {};
        const ds = (() => { try { return docUpdateStore.read() || {}; } catch { return {}; } })();
        const solutionDir = String(act.solutionDir || '').trim();
        const docsDir = String(ds.base?.path || '').trim() || docsRepoRootOf(solutionDir);
        return {
          id: String(act.id || ''),
          name: String(act.name || ''),
          docsDir,
          solutionDir,
          codeDir: String(act.codeDir || '').trim(),
          verifyDir: String(act.verifyDir || '').trim() || String(ds.verify?.path || '').trim(),
        };
      } catch { return null; }
    },
    defaultPort: DEFAULT_PORTS.site,
    defaultPluginRoot: path.join(APP_DIR, 'demo_plugins'),
    dataPluginRoot: path.join(paths.dir, 'demo_plugins'),
    webDist: path.join(APP_DIR, 'web', 'dist'),
    logger: log,
    staticDispatch: (req, res, url) => proxyEngine.dispatchStatic(req, res, url),
    hasStaticSites: () => proxyStore.list().some((r) => (r.staticDir || r.defaultStatic) && r.enabled),
    hasBuiltinStatic: () => { try { return fs.statSync(defaultPptRoot).isDirectory(); } catch { return false; } },
    isPrefixTaken: (prefix) => proxyStore.list().some((r) => r.mode === 'path' && prefixOverlap(prefix, r.pathPrefix)),
    onRunState: (st) => {
      const jobId = `ai_${st.id}`;
      const runLog = path.join(st.runDir, 'run.log');
      const runOut = path.join(st.runDir, 'output');
      const base = {
        groupName: 'ai-site', taskId: st.id, classname: 'ai-site', methodName: 'run',
        createIP: st.ip || `${HOST}:${port}`, workIP: `${HOST}:${port}`, createMachineId: engine.pub.machineId,
      };
      const result = { runId: st.id, sessionId: st.sessionId || '', executor: st.user || 'system', ip: st.ip || '', logPath: runLog, outputDir: runOut };
      if (st.phase === 'start') {
        void scheduler.queue.enqueueExternalJob({
          jobId, ...base, status: 3, createTime: st.startedAt,
          paramStr: { task: { name: st.pluginTitle || st.plugin }, plugin: st.plugin, user: st.user, executor: st.user || 'system', ip: st.ip || '', runId: st.id, sessionId: '', runDir: st.runDir },
          result,
        }).catch((e) => log.warn?.('ai-site queue enqueue failed', (e && e.message) || e));
      } else {
        void scheduler.queue.updateExternalJob(jobId, {
          status: st.status === 'success' ? 1 : 2,
          runtime: Math.max(0, Number(st.finishedAt) - Number(st.startedAt)),
          result: { ...result, sessionId: st.sessionId || '', status: st.status, error: st.error },
        }).catch((e) => log.warn?.('ai-site queue update failed', (e && e.message) || e));
      }
    },
  });
  // Agent 历史数据清理（/api/disk-clean/agent/*）
  const agentCleanMount = createAgentCleanupMount({
    discover: () => {
      const dh = dataHome();
      return {
        dataHome: dh,
        opencodeDirs: discoverOpencodeDirs({ dataHome: dh }),
        claudeDirs: discoverClaudeDirs({}),
        claudeDir: process.env.CLAUDE_CONFIG_DIR || null,
      };
    },
    scan: (opts) => scanAgentData(opts),
    cleaner: createAgentCleaner({ jobsDir: path.join(paths.diskCleanDir, 'jobs') }),
    killAgents: () => killAllAgents({ sessionManager, logger: log }),
  });
  // 系统清理（/api/disk-clean/scan|clean|overview|categories|settings|history）
  const diskCleanStore = createDiskCleanStore({ dir: paths.diskCleanDir });
  const diskCleanScanner = createDiskCleanScanner({
    listCategories,
    resolveTargets,
    readSettings: () => diskCleanStore.readSettings(),
  });
  const diskCleanCleaner = createDiskCleanCleaner({
    jobsDir: path.join(paths.diskCleanDir, 'jobs'),
    resolveTargets,
    appendHistory: (entry) => diskCleanStore.appendHistory(entry),
    logger: log,
  });
  const systemCleanMount = createDiskCleanMount({
    store: diskCleanStore,
    scanner: diskCleanScanner,
    cleaner: diskCleanCleaner,
    validateCustomDir,
    listCategories,
    forbiddenRoots: [APP_DIR, paths.dir, os.homedir(), process.env.SystemRoot || ''],
    logger: log,
  });
  // 合并分流：agent 路由走 agent 清理，其余走系统清理。
  const diskCleanMount = (req, res, url) => (
    url.pathname.startsWith('/api/disk-clean/agent')
      ? agentCleanMount(req, res, url)
      : systemCleanMount(req, res, url)
  );
  const httpApi = createHttpApi({
    projects, saveProjects, logger: log, repoRoot: path.join(__dirname, '..'),
    codeGroups, codePrefs, docUpdateStore, composerPrefs, sessionProjects, windowState, startupPrefs, currentProjectStore: currentProject,
    scanCacheDir: path.join(paths.dir, 'scan-repos'),
    uploadDir: paths.uploadDir,
    startupAvailable: () => process.platform === 'win32' && fs.existsSync(path.join(APP_DIR, 'start.bat')),
    sessionManager, sessionLedger, postmanHistory, notepadStore, fileStores,
  });
  seedPlugins(paths.relayPluginsDir, path.join(__dirname, '..', 'config', 'relay-plugins'));
  const llmMount = createLlmMount({ vault: llmVault, auth, host: detectHost(), port: LLM_RELAY_PORT, logger: log, pluginsDir: paths.relayPluginsDir, defaultPluginsDir: path.join(APP_DIR, 'demo_plugins', 'llm_proxy'), dataPluginsDir: path.join(paths.dir, 'demo_plugins', 'llm_proxy'), pluginStateFile: path.join(paths.dir, 'llm-proxy-plugin-state.json'), version: VERSION, relayTestsDir: path.join(paths.downloadsDir, 'relay-tests'), accessLog: proxyAccessLog });
  const translateMount = createTranslateMount({
    translator: createTranslator({ provider: defaultProviderResolver() }),
    catalog: defaultCatalog(),
    logger: log,
    isLocal: isLocalReq,
    projectRoots: () => projects.listProjects().map((p) => p.root),
  });
  const auditLog = createAuditLog({ file: path.join(paths.dir, 'logs', 'audit.log'), logger: log });
  const embedAuth = createEmbedAuth({
    auth,
    getGroups: () => { try { return engine.store.listGroups(); } catch { return []; } },
    getSelfId: () => (engine.pub && engine.pub.machineId) || '',
    isServerModeOn: () => serverModeOn(),
  });
  const remotePipelineMount = createRemotePipelineMount({ engine, isLocal: isLocalReq, logger: log });
  function resolveAuditActor(req) {
    if (isLocalReq(req)) {
      return {
        employeeId: String(engine.pub?.employeeId || identity.employeeId || identity.username || 'local'),
        username: String(engine.pub?.username || identity.username || ''),
        name: '',
        via: 'local',
      };
    }
    const u = remoteUserOf(req);
    if (u) {
      return {
        employeeId: String(u.employeeId || ''), username: String(u.username || ''), name: String(u.name || ''),
        via: u.via === 'embed' ? 'embed' : 'remote-web',
      };
    }
    return { employeeId: '', username: '', name: '', via: 'unknown' };
  }
  function auditRequest(req, res, url) {
    const method = String(req.method || 'GET').toUpperCase();
    if (method === 'GET' || method === 'HEAD' || method === 'OPTIONS') return;
    if (!(
      url.pathname.startsWith('/api/pipeline/')
      || url.pathname === '/api/doc-update'
      || url.pathname.startsWith('/api/scheduler/jobs')
      || url.pathname.startsWith('/api/scheduler/tasks')
      || url.pathname.startsWith('/api/scheduler/queue')
      || url.pathname.startsWith('/api/scheduler/cleanup')
    )) return;
    res.on('finish', () => {
      try {
        const status = Number(res.statusCode) || 0;
        const id = String(url.searchParams.get('id') || '').trim();
        const us = String(url.searchParams.get('us') || '').trim();
        auditLog.record({
          actor: resolveAuditActor(req),
          ip: clientIpOf(req),
          action: `${method} ${url.pathname}`,
          target: { type: 'api', id: url.pathname, name: us || id || '' },
          result: status >= 400 ? 'error' : 'ok',
          status,
          ...(status >= 400 ? { error: `http-${status}` } : {}),
        });
      } catch { /* ignore */ }
    });
  }
  return { projects, saveProjects, workflowStore, workflowExtraDirs, sessionManager, workflowRunner, interactiveWorkflowJobs, engine, collabMount, usageMount, usageReporter, memberHeartbeat, scheduler, channels, channelsMount, agentTaskMonitor, pipelineMount, pipelineRegistry, httpApi, llmMount, translateMount, llmVault, auth, authMount, staticUploadMount, usageStore, inputStats, taskStore, workflowSeedStore, sessionLedger, historyFile: paths.historyFile, paths, restoreSessionById, discoverForRecord, resumeJobSession, workflowRunStateFor, workflowRunSnapshotFor, workflowRunStore, resumeRestoredSessionWorkflow: handleSessionRestored, resolveAgentSessionInfoForUrl, navicatMount, proxyStore, proxyEngine, proxyMount, reportMount, aiSite, diskCleanMount, diskCleanStore, opencodeMount, projectDataDirOf, historyFileFor, readHistoryAll, writeHistorySplit, applyHistoryOpsForUser, historyStats, currentProject, prepareAgentCreate, resyncTimerWorkflowTasks, embedAuth, auditLog, auditRequest, remotePipelineMount };
}

// ---- 工作区（端口档案）----
let ws = null;               // ready 后指向 bundle
let actualPort = null;       // 实际监听端口

function initWorkspace(paths, port) {
  ws = buildWorkspace({ paths, port });
  embedAuthResolver = typeof ws.embedAuth === 'function'
    ? ws.embedAuth
    : (ws.embedAuth && typeof ws.embedAuth.resolve === 'function' ? ws.embedAuth.resolve : null);
  actualPort = port;
  llmRelayMount = ws.llmMount;
  void llmRelay.start();
  // 远程访问令牌校验注入：slave 入群时用统一授权 JWT 校验，并返回用户（含工号 employeeId）
  ws.engine.verifyAccessToken = (tk) => {
    if (!serverModeOn()) return false;
    try { return ws.auth ? ws.auth.verify(String(tk || '')) : false; } catch { return false; }
  };
  if (!gateway) {
    gateway = createGateway({ httpServer: server, sessionManager: ws.sessionManager, workflowRunner: ws.workflowRunner, requireAuthWs, log, restoreSessionById: ws.restoreSessionById, prepareAgentCreate: ws.prepareAgentCreate });
  }
  void ws.proxyEngine.startEnabled().catch((e) => log.warn('proxy start failed', (e && e.message) || e));
  void ws.aiSite.start().catch((e) => log.warn('ai-site start failed', (e && e.message) || e));
  const leaderNow = () => { try { return !!ws.scheduler?.isLeader?.(); } catch { return false; } };
  if (leaderNow()) void ws.channels.start().catch((e) => log.warn('channels start failed', (e && e.message) || e));
  else log.info('channels skipped on startup: not leader');
  void restoreSessions({
    ledger: ws.sessionLedger,
    sessionManager: ws.sessionManager,
    agents: loadDevflowConfig(configFile).agents.list || [],
    logger: log,
    // 账本缺 agentSessionId 时现场补发现：尽量续回原对话，而不是重开新对话
    discover: (rec) => ws.discoverForRecord(rec),
    resolveInfo: (q) => ws.resolveAgentSessionInfoForUrl(q),
    // 消息接入会话按通道生成展示名（如「微信会话 · 群聊名称」）
    nameFor: (rec) => { try { return ws.channels?.sessionNameFor?.(rec.id) || ''; } catch { return ''; } },
    // 恢复会话后若挂钩了工作流，续跑并跳过已完成步骤
    onRestored: (info) => ws.resumeRestoredSessionWorkflow?.(info),
  }).then((r) => {
    if (r.restored || r.skipped.length) log.info(`session restore: restored=${r.restored} skipped=${r.skipped.length}`);
  }).catch((e) => log.warn('session restore failed', (e && e.message) || e))
    .finally(() => { try { ws.channels?.recoverInterrupted?.(); } catch { /* ignore */ } });
  // 启动恢复：入群时保存的邀请身份（工号）优先沿用，非 opencode 环境无需本地探测
  try {
    const savedEmp = String(ws.engine.store?.latestJoinIdentity?.()?.employeeId || '').trim();
    if (savedEmp && ws.engine.identity.employeeId !== savedEmp) {
      rememberAuthEmployeeId({ file: paths.identityFile, identity: ws.engine.identity, user: { employeeId: savedEmp } });
    }
  } catch (e) { log.warn?.('restore joined employeeId failed', (e && e.message) || e); }
  ws.engine.setAdvertised({ host: HOST, port });
  // 启动后用入群时保存的邀请码自动重连已加入的 Server，刷新身份并补心跳（失败不阻断启动）
  void ws.engine.resumeJoinedGroups?.().then((r) => {
    if (Array.isArray(r) && r.some((x) => x && x.code === 'joined')) log.info?.('joined servers resumed');
  }).catch((e) => log.warn?.('resume joined servers failed', (e && e.message) || e));
  // 群主换了地址后重新上线：自动签名广播一次，成员据此把群主指到新地址
  Promise.resolve(ws.engine.announceIfMoved?.()).catch((e) => log.warn('announce group move failed', (e && e.message) || e));
  // 启动即把本机的 command 等资产注册到群里（hub 落 collab.db 的成员/命令表）
  Promise.resolve(ws.engine.registerSelfAssets?.()).then((r) => { if (r) log.info(`assets registered: groups=${r.groups} commands=${r.commands}`); }).catch((e) => log.warn('register assets failed', (e && e.message) || e));
  // 启动补扫：把离线期间错过的分发通知补成本机任务（拉不到就等下次）
  Promise.resolve(ws.engine.backfillDistTasks?.()).then((r) => { if (r) log.info(`dist backfill: groups=${r.groups} dist=${r.distMessages} pending=${r.pending}`); }).catch((e) => log.warn('dist backfill failed', (e && e.message) || e));
  // 分发任务定时轮询：补 master 下发的任务（非阻塞，默认 60s，可 DEVFLOW_DIST_POLL_MS 覆盖）
  const distPollMs = Number(process.env.DEVFLOW_DIST_POLL_MS) || 60000;
  void ws.engine.pollDistTasks?.().catch(() => { /* 轮询失败忽略 */ });
  const distPollTimer = setInterval(() => { ws.engine.pollDistTasks?.().catch(() => { /* 轮询失败忽略 */ }); }, distPollMs);
  distPollTimer.unref?.();
  remoteAccess = loadRemoteAccess(paths.remoteFile);   // 远程访问开关（默认关闭；到期自动关闭）
  if (remoteAccess.enabled && !isRemoteEnabled(remoteAccess)) closeRemoteAccess();
  else scheduleRemoteClose();
  serverModeEnabled = loadServerMode(paths.serverModeFile);   // Server 模式开关（持久化，独立于远程访问）
  if (ws && ws.engine) ws.engine.serverName = loadServerName(paths.serverModeFile);
  if (serverModeEnabled) ws.engine.ensureGroup();
  // 用量上报：每 4 小时（0/4/8/12/16/20 点窗口）各自动采集一次，其他时间不主动调用 stats
  if (ws.usageReporter) { ws.usageReporter.stop(); ws.usageReporter.start(); }
  if (ws.memberHeartbeat) { ws.memberHeartbeat.stop(); ws.memberHeartbeat.start(); }
  // 升级检测：启动查一次，之后每 10 天一次（非阻塞、失败静默）
  upgradeChecker.check().catch(() => { /* ignore */ });
  const upgradeTimer = setInterval(() => { upgradeChecker.check().catch(() => { /* ignore */ }); }, 3600 * 1000);
  upgradeTimer.unref?.();
  if (!['0', 'off', 'false'].includes(String(process.env.DEVFLOW_SCHEDULER || '').toLowerCase())) {
    ws.scheduler.start()
      .then(async () => {
        log.info('scheduler started');
        try { await ws.pipelineRegistry?.syncFromDb?.(); } catch (e) { log.warn?.('pipeline config db sync failed', (e && e.message) || e); }
        try { if (await ws.channels?.store?.syncFromDb?.()) await ws.channels.reload?.(); } catch (e) { log.warn?.('channels config db sync failed', (e && e.message) || e); }
        if (!leaderNow()) return;
        try {
          const r = await ws.pipelineMount?.recoverInterrupted?.();
          if (r && r.retried && r.retried.length) log.info('pipeline interrupted tasks requeued', r.retried.length);
        } catch (e) { log.warn?.('pipeline recover interrupted failed', (e && e.message) || e); }
      })
      .catch((e) => log.error('scheduler start failed', e));
  }
  const pipelineRecoverTimer = setInterval(() => {
    if (!leaderNow()) return;
    void (async () => {
      try { await ws.pipelineRegistry?.syncFromDb?.(); } catch { /* ignore */ }
      await ws.pipelineMount?.recoverInterrupted?.().catch?.((e) => log.warn?.('pipeline recover failed', (e && e.message) || e));
    })();
  }, 30 * 1000);
  const pipelineConfigSyncTimer = setInterval(() => {
    void ws.pipelineRegistry?.syncFromDb?.().catch(() => {});
  }, 10 * 1000);
  pipelineConfigSyncTimer.unref?.();
  pipelineRecoverTimer.unref?.();
  try { ws.agentTaskMonitor?.start?.(); } catch (e) { log.warn?.('agent monitor start failed', (e && e.message) || e); }
  const queueCfgTimer = setInterval(() => {
    if (ws.scheduler.getRole?.() === 'slave') ws.scheduler.syncQueueConfig?.().catch(() => { /* ignore */ });
  }, 60000);
  queueCfgTimer.unref?.();
  log.info(`workspace ready: port=${port} dataDir=${paths.dir}`);
}

const server = http.createServer(async (req, res) => {
  if (!(await requireAuthHttp(req, res))) { res.writeHead(401); res.end(); return; }
  const url = new URL(req.url, 'http://localhost');

  // AI 命令执行站点（路径模式）优先拦截：走站点自己的登录鉴权，不受 devflow 远程门禁影响
  if (ws && ws.aiSite && ws.aiSite.matchPath(url.pathname)) {
    ws.aiSite.handleHttp(req, res, url);
    return;
  }

  // 非回环请求门禁：机器↔机器 peer 端点由 Server 模式开关控制（鉴权交给信封签名 + JWT 令牌校验）；
  // 其余远程页面/API 由远程访问开关独立控制（限时授权，访问页面必须手动输入统一授权 JWT Token）
  if (!isLocalReq(req)) {
    const peerReq = isPeerRequest(url.pathname, req.method);
    if (peerReq) {
      if (!serverModeOn()) {
        res.writeHead(403, { 'Content-Type': 'application/json; charset=utf-8' });
        res.end(JSON.stringify({ error: 'server-mode-disabled' }));
        return;
      }
    } else {
      const embedHit = resolveEmbedReq(req);
      const shellAllowed = !embedHit && serverModeOn() && isEmbedShellPath(url.pathname);
      if (!embedHit && !shellAllowed) {
        if (!remoteActive()) {
          if (url.pathname.startsWith('/api/')) {
            res.writeHead(403, { 'Content-Type': 'application/json; charset=utf-8' });
            res.end(JSON.stringify({ error: 'remote-disabled' }));
            return;
          }
          res.writeHead(403, { 'Content-Type': 'text/html; charset=utf-8' });
          res.end(remoteBlockPage());
          return;
        }
        if (!remoteWebAllowedNow()) {
          if (url.pathname.startsWith('/api/')) {
            res.writeHead(403, { 'Content-Type': 'application/json; charset=utf-8' });
            res.end(JSON.stringify({ error: 'remote-web-disabled' }));
            return;
          }
          res.writeHead(403, { 'Content-Type': 'text/html; charset=utf-8' });
          res.end(remoteWebBlockPage());
          return;
        }
        // 远程访问必须手动输入有效 JWT Token 登录（不提供 ?access= 自动登录）
        if (isDocumentReq(url, req.method)) {
          // 每次打开/刷新页面都必须重新输入 JWT Token；一次性页面令牌只用于登录后的当次跳转
          if (!consumePageToken(url.searchParams.get('__df'))) {
            res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' });
            res.end(remoteLoginPage(false, pageNext(url)));
            return;
          }
        } else if (!remoteAllowed(req)) {
          if (url.pathname === '/__access' && req.method === 'POST') {
            let body = '';
            req.on('data', (c) => { body += c; });
            req.on('end', () => {
              const form = new URLSearchParams(body);
              const next = safeNextPath(form.get('next'));
              const token = form.get('token') || '';
              const u = verifyJwtUser(token);
              if (u) {
                // 会话 Cookie（最长 24 小时）；记录授权用户身份；每次打开/刷新页面仍需重新输入 JWT Token
                const sid = createRemoteSession(u, token, clientIpOf(req));
                const loc = new URL(next, 'http://localhost');
                loc.searchParams.set('__df', issuePageToken());
                res.writeHead(302, { 'Set-Cookie': `${ACCESS_COOKIE}=${sid}; HttpOnly; SameSite=Lax; Max-Age=${REMOTE_SESSION_MS / 1000}; Path=/`, Location: loc.pathname + (loc.search || '') });
                res.end();
              } else {
                try { log.warn(`remote login failed: ip=${clientIpOf(req)}`); } catch { /* ignore */ }
                res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' });
                res.end(remoteLoginPage(true, next));
              }
            });
            return;
          }
          if (url.pathname.startsWith('/api/')) {
            res.writeHead(403, { 'Content-Type': 'application/json; charset=utf-8' });
            res.end(JSON.stringify({ error: 'remote-auth-required' }));
            return;
          }
          res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' });
          res.end(remoteLoginPage(false, pageNext(url)));
          return;
        }
      }
    }
  }

  if (ws && typeof ws.auditRequest === 'function') {
    try { ws.auditRequest(req, res, url); } catch { /* ignore */ }
  }

  // 客户端心跳：远程请求已在上面门禁里刷新 remoteSessions.lastSeen；本地请求直接返回 ok。
  if (url.pathname === '/api/remote/heartbeat' && req.method === 'GET') {
    res.writeHead(200, { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store' });
    res.end(JSON.stringify({ ok: true, ts: Date.now() }));
    return;
  }
  if (url.pathname === '/api/audit/logs' && req.method === 'GET') {
    const q = {
      actor: url.searchParams.get('actor') || '',
      action: url.searchParams.get('action') || '',
      from: Number(url.searchParams.get('from') || 0) || 0,
      to: Number(url.searchParams.get('to') || 0) || 0,
      page: Number(url.searchParams.get('page') || 1) || 1,
      pageSize: Number(url.searchParams.get('pageSize') || 20) || 20,
    };
    const out = ws?.auditLog ? ws.auditLog.query(q) : { logs: [], total: 0, page: q.page, pageSize: q.pageSize };
    res.writeHead(200, { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store' });
    res.end(JSON.stringify(out));
    return;
  }
  if (url.pathname === '/api/workflows-extra-dirs' && req.method === 'GET') {
    let dirs = [];
    try { dirs = ws?.workflowExtraDirs?.list?.() || []; } catch { dirs = []; }
    res.writeHead(200, { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store' });
    res.end(JSON.stringify({ dirs }));
    return;
  }
  if (url.pathname === '/api/workflows-extra-dirs' && (req.method === 'POST' || req.method === 'DELETE')) {
    if (!ws) { res.writeHead(409, { 'Content-Type': 'application/json' }); res.end(JSON.stringify({ error: 'not-ready' })); return; }
    const body = await readJsonBody(req);
    const dir = typeof body?.dir === 'string' ? body.dir : '';
    const r = req.method === 'POST' ? ws.workflowExtraDirs.add(dir) : ws.workflowExtraDirs.remove(dir);
    const status = r?.error ? (r.error === 'not-found' ? 404 : 400) : 200;
    res.writeHead(status, { 'Content-Type': 'application/json; charset=utf-8' });
    res.end(JSON.stringify(r?.error ? { error: r.error } : { ok: true, dirs: r?.dirs || [] }));
    return;
  }
  // 配置类接口永远可用（不依赖档案）
  // 系统清理等入口：把固定源工作流（workflows_timer 下的系统清理工作流）加载为会话临时工作流
  if (url.pathname === '/api/workflows-temp' && req.method === 'POST') {
    if (!ws) { res.writeHead(409, { 'Content-Type': 'application/json; charset=utf-8' }); res.end(JSON.stringify({ error: 'not-ready' })); return; }
    const body = await readJsonBody(req);
    const sessionId = String(body?.sessionId || '').trim();
    const lang = String(body?.lang || '');
    if (!sessionId) { res.writeHead(400, { 'Content-Type': 'application/json; charset=utf-8' }); res.end(JSON.stringify({ error: 'bad-args' })); return; }
    const sess = ws.sessionManager?.get?.(sessionId) || null;
    if (!sess) { res.writeHead(404, { 'Content-Type': 'application/json; charset=utf-8' }); res.end(JSON.stringify({ error: 'session-not-found' })); return; }
    const isEn = /^en/i.test(lang);
    // 优先使用随包/仓库内的源工作流目录（路径直观可见），找不到再回落数据目录。
    const roots = [];
    if (WORKFLOW_TIMER_SEED_DIR) {
      roots.push(path.join(WORKFLOW_TIMER_SEED_DIR, isEn ? 'en' : 'zh-CN'));
      roots.push(path.join(WORKFLOW_TIMER_SEED_DIR, isEn ? 'zh-CN' : 'en'));
      roots.push(WORKFLOW_TIMER_SEED_DIR);
    }
    if (ws.paths?.workflowsTimerDir) {
      roots.push(path.join(ws.paths.workflowsTimerDir, isEn ? 'en' : 'zh-CN'));
      roots.push(path.join(ws.paths.workflowsTimerDir, isEn ? 'zh-CN' : 'en'));
      roots.push(ws.paths.workflowsTimerDir);
    }
    let src = '';
    for (const root of roots) {
      let names = [];
      try { names = fs.readdirSync(root, { withFileTypes: true }).filter((e) => e.isDirectory()).map((e) => e.name); } catch { continue; }
      for (const name of names) {
        const dir = path.join(root, name);
        try {
          const meta = JSON.parse(fs.readFileSync(path.join(dir, '.workflow.json'), 'utf8'));
          if (meta && meta.diskClean) { src = dir; break; }
        } catch { /* next */ }
      }
      if (src) break;
    }
    if (!src) { res.writeHead(404, { 'Content-Type': 'application/json; charset=utf-8' }); res.end(JSON.stringify({ error: 'workflow-not-found' })); return; }
    const wfName = path.basename(src);
    try {
      // 直接指向源工作流目录，不再拷贝到临时目录；会话工作流栏显示的就是源路径。
      try { sess.workflowDir = src; sess.workflowId = wfName; } catch { /* ignore */ }
      try { ws.sessionLedger?.upsert?.({ id: sessionId, workflowDir: src, workflowId: wfName }); } catch { /* ignore */ }
      // 往任务队列添加一条外部作业记录（由当前交互式终端会话执行，worker 不重复领取）。
      let taskId = '';
      let jobId = '';
      try {
        const sched = ws.scheduler;
        if (sched?.store && sched?.queue) {
          const prev = ws.interactiveWorkflowJobs?.get?.(sessionId);
          if (prev) {
            try {
              await sched.queue.updateExternalJob(prev.jobId, {
                status: 2,
                runtime: Math.max(0, Date.now() - prev.startedAt),
                result: { sessionId, workflowPath: prev.workflowPath, workflowId: prev.workflowId, status: 'aborted', error: 'superseded', success: false },
              });
            } catch { /* ignore */ }
            try { ws.interactiveWorkflowJobs.delete(sessionId); } catch { /* ignore */ }
          }
          const runCwd = String(sess.cwd || src).trim() || src;
          const language = isEn ? 'en' : 'zh-CN';
          const created = sched.store.createTask({
            name: t('diskclean.title'),
            type: 'ai',
            once: true,
            enabled: false,
            language,
            cwd: runCwd,
            runCwd,
            workflowDir: src,
            ai: { source: 'prompt', prompt: '', workflowDir: src },
            schedule: { mode: 'interval', interval: { every: 1, unit: 'day' } },
            groupName: 'default',
          }, {});
          if (!created?.error && created?.task) {
            taskId = created.task.id;
            jobId = 'j_' + crypto.randomBytes(8).toString('hex');
            const snapshot = {
              task: {
                id: created.task.id, name: created.task.name, type: 'ai', enabled: false, once: true,
                language: created.task.language, cwd: runCwd, runCwd,
                workflowDir: src, workflowPath: src, ai: created.task.ai,
                schedule: created.task.schedule, groupName: 'default',
              },
              trigger: 'manual', scheduledAt: null, executor: 'system', sessionId,
            };
            const enq = await sched.queue.enqueueExternalJob({
              jobId, taskId, groupName: 'default', methodName: 'ai',
              paramStr: JSON.stringify(snapshot), status: 3,
              result: JSON.stringify({ sessionId, workflowPath: src, workflowId: wfName, status: 'running' }),
              createIP: clientIpOf(req),
            });
            if (enq?.error) {
              jobId = '';
              try { sched.store.deleteTask(taskId); } catch { /* ignore */ }
              taskId = '';
            } else {
              try { ws.interactiveWorkflowJobs?.set?.(sessionId, { jobId, taskId, workflowId: wfName, workflowPath: src, startedAt: Date.now() }); } catch { /* ignore */ }
            }
          }
        }
      } catch (e) { log.warn?.('record disk-clean queue job failed', (e && e.message) || e); }
      res.writeHead(200, { 'Content-Type': 'application/json; charset=utf-8' });
      res.end(JSON.stringify({ ok: true, workflowId: wfName, dir: src, root: path.dirname(src), ...(taskId ? { taskId } : {}), ...(jobId ? { jobId } : {}) }));
    } catch (e) {
      res.writeHead(500, { 'Content-Type': 'application/json; charset=utf-8' });
      res.end(JSON.stringify({ error: String((e && e.message) || e) }));
    }
    return;
  }
  if (url.pathname === '/api/workflows-xml' && req.method === 'GET') {
    const sessionId = url.searchParams.get('sessionId') || '';
    const projectId = url.searchParams.get('projectId') || '';
    const local = url.searchParams.get('local') === '1';
    const language = url.searchParams.get('lang') || '';
    const workflowPath = url.searchParams.get('workflowPath') || '';
    const localDir = local ? localWorkflowRoot(ws, sessionId, projectId) : '';
    const workflows = local
      ? (localDir ? readWorkflowsDir(localDir, log, language ? { language } : {}).filter((w) => (w.stages || []).length > 0) : [])
      : (ws ? workflowsForSession(ws, sessionId, log, language, projectId, workflowPath) : []);
    let runState = null;
    let runSnapshot = null;
    if (!local && ws && typeof ws.workflowRunStateFor === 'function' && (sessionId || workflowPath)) {
      try { runState = await ws.workflowRunStateFor({ sessionId, workflowPath }); } catch { runState = null; }
    }
    if (!local && ws && typeof ws.workflowRunSnapshotFor === 'function' && sessionId) {
      try { runSnapshot = ws.workflowRunSnapshotFor({ sessionId }); } catch { runSnapshot = null; }
    }
    res.writeHead(200, { 'Content-Type': 'application/json; charset=utf-8' });
    res.end(JSON.stringify({
      workflows,
      ...(runState ? { runState } : {}),
      ...(runSnapshot ? { runSnapshot } : {}),
    }));
    return;
  }
  // 底部工作流步骤进度：轻量轮询接口（运行中/刷新/重跑后同步最新状态）；DELETE 清除当前会话的持久化进度。
  if (url.pathname === '/api/workflow-run-state' && (req.method === 'GET' || req.method === 'DELETE')) {
    const sessionId = url.searchParams.get('sessionId') || '';
    const workflowPath = url.searchParams.get('workflowPath') || '';
    if (req.method === 'DELETE') {
      if (ws && typeof ws.workflowRunStore?.clear === 'function' && sessionId) {
        try { ws.workflowRunStore.clear(sessionId); } catch { /* ignore */ }
      }
      res.writeHead(200, { 'Content-Type': 'application/json; charset=utf-8' });
      res.end(JSON.stringify({ ok: true }));
      return;
    }
    let runState = null;
    let runSnapshot = null;
    if (ws) {
      if (typeof ws.workflowRunStateFor === 'function' && (sessionId || workflowPath)) {
        try { runState = await ws.workflowRunStateFor({ sessionId, workflowPath }); } catch { runState = null; }
      }
      if (typeof ws.workflowRunSnapshotFor === 'function' && sessionId) {
        try { runSnapshot = ws.workflowRunSnapshotFor({ sessionId }); } catch { runSnapshot = null; }
      }
    }
    res.writeHead(200, { 'Content-Type': 'application/json; charset=utf-8' });
    res.end(JSON.stringify({ runState, runSnapshot }));
    return;
  }
  if (url.pathname === '/api/skills/status' && req.method === 'GET') {
    const sessionId = url.searchParams.get('sessionId') || '';
    const sourceDirs = skillsSourceDirs(ws, sessionId);
    const targets = configuredSkillTargets();
    const startup = url.searchParams.get('startup') === '1';
    const status = skillsStatus({ sourceDirs, targets });
    status.startupPrompt = false;
    // 首次启动或升级到新版本时检测：默认 agent 缺少 .opencode/skills 技能则弹窗提示用户安装；
    // 同一版本只提示一次，安装结果记录到 <当前目录>/.opencode/skills-checked.json。
    if (startup && isFirstRunForVersion(process.cwd(), VERSION)) {
      markSkillsChecked(process.cwd(), {
        version: VERSION,
        missing: status.missing,
        targets: status.targets.map((t) => ({ id: t.id, dir: t.dir, missing: t.missing.length })),
      });
      status.startupPrompt = status.missing > 0;
    }
    res.writeHead(200, { 'Content-Type': 'application/json; charset=utf-8' });
    res.end(JSON.stringify(status));
    return;
  }
  if (url.pathname === '/api/skills/install' && req.method === 'POST') {
    let raw = '';
    req.on('data', (c) => { raw += c; });
    req.on('end', () => {
      let body = {};
      try { body = JSON.parse(raw || '{}'); } catch { body = {}; }
      const sessionId = typeof body.sessionId === 'string' ? body.sessionId : '';
      const targetIds = Array.isArray(body.targets) ? body.targets : null;
      const result = installSkills({ sourceDirs: skillsSourceDirs(ws, sessionId), targetIds, logger: log });
      res.writeHead(200, { 'Content-Type': 'application/json; charset=utf-8' });
      res.end(JSON.stringify(result));
    });
    return;
  }
  if (url.pathname === '/api/workflows-tree' && req.method === 'GET') {
    const sessionId = url.searchParams.get('sessionId') || '';
    const projectId = url.searchParams.get('projectId') || '';
    const local = url.searchParams.get('local') === '1';
    const store = editorWorkflowStore(ws, sessionId, local, projectId);
    const tree = store?.tree(url.searchParams.get('workflowId') || '') || [];
    let root = local ? (store?.dir || '') : workflowDisplayRoot(ws, sessionId, projectId);
    const wfPathParam = String(url.searchParams.get('workflowPath') || '').trim();
    if (wfPathParam) {
      try { if (fs.statSync(wfPathParam).isDirectory()) root = path.dirname(wfPathParam); } catch { /* ignore */ }
    }
    let seedDir = '';
    try { if (fs.statSync(WORKFLOW_SEED_DIR).isDirectory()) seedDir = WORKFLOW_SEED_DIR; } catch { seedDir = ''; }
    res.writeHead(200, { 'Content-Type': 'application/json; charset=utf-8' });
    res.end(JSON.stringify({ tree, root, seedDir }));
    return;
  }
  if (url.pathname === '/api/workflows-file' && req.method === 'GET') {
    const store = editorWorkflowStore(ws, url.searchParams.get('sessionId') || '', url.searchParams.get('local') === '1', url.searchParams.get('projectId') || '');
    if (!store) { res.writeHead(409, { 'Content-Type': 'application/json' }); res.end(JSON.stringify({ error: 'not-ready' })); return; }
    try {
      const text = store.readFile(url.searchParams.get('path') || '');
      res.writeHead(200, { 'Content-Type': 'text/markdown; charset=utf-8', 'Cache-Control': 'no-store' });
      res.end(text);
    } catch (e) {
      res.writeHead(404, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ error: String(e && e.message || e) }));
    }
    return;
  }
  if (url.pathname === '/api/workflows-file-delete' && req.method === 'POST') {
    let raw = '';
    req.on('data', (c) => { raw += c; });
    req.on('end', () => {
      let body = {};
      try { body = JSON.parse(raw || '{}'); } catch { body = {}; }
      const local = body.local === true;
      const sessionId = typeof body.sessionId === 'string' ? body.sessionId : '';
      const projectId = typeof body.projectId === 'string' ? body.projectId : '';
      const store = editorWorkflowStore(ws, sessionId, local, projectId);
      if (!store) { res.writeHead(409, { 'Content-Type': 'application/json' }); res.end(JSON.stringify({ error: 'not-ready' })); return; }
      const rel = typeof body.path === 'string' ? body.path : '';
      if (!rel) { res.writeHead(400, { 'Content-Type': 'application/json' }); res.end(JSON.stringify({ error: 'path required' })); return; }
      try {
        store.deleteFile(rel);
      } catch (e) {
        const code = String((e && e.message) || 'delete-failed');
        const status = code === 'bad-path' || code === 'bad-file' ? 400 : (code === 'ENOENT' ? 404 : 500);
        res.writeHead(status, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ error: code === 'ENOENT' ? 'not-found' : code }));
        return;
      }
      for (const conn of (gateway?.conns || [])) conn.send({ type: S2C.CONFIG_CHANGED });
      const workflows = local ? store.readAll() : (ws?.workflowStore?.readAll() || []);
      res.writeHead(200, { 'Content-Type': 'application/json; charset=utf-8' });
      res.end(JSON.stringify({ ok: true, workflows }));
    });
    return;
  }
  if (url.pathname === '/api/workflows-file-move' && req.method === 'POST') {
    let raw = '';
    req.on('data', (c) => { raw += c; });
    req.on('end', () => {
      let body = {};
      try { body = JSON.parse(raw || '{}'); } catch { body = {}; }
      const local = body.local === true;
      const sessionId = typeof body.sessionId === 'string' ? body.sessionId : '';
      const projectId = typeof body.projectId === 'string' ? body.projectId : '';
      const store = editorWorkflowStore(ws, sessionId, local, projectId);
      if (!store) { res.writeHead(409, { 'Content-Type': 'application/json' }); res.end(JSON.stringify({ error: 'not-ready' })); return; }
      const from = typeof body.from === 'string' ? body.from : '';
      const to = typeof body.to === 'string' ? body.to : '';
      if (!from || !to) { res.writeHead(400, { 'Content-Type': 'application/json' }); res.end(JSON.stringify({ error: 'path required' })); return; }
      try {
        store.moveFile(from, to);
      } catch (e) {
        const code = String((e && e.message) || 'move-failed');
        const status = code === 'bad-path' || code === 'bad-file' || code === 'bad-target' ? 400
          : (code === 'not-found' ? 404 : (code === 'exists' ? 409 : 500));
        res.writeHead(status, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ error: code === 'ENOENT' ? 'not-found' : code }));
        return;
      }
      for (const conn of (gateway?.conns || [])) conn.send({ type: S2C.CONFIG_CHANGED });
      const workflows = local ? store.readAll() : (ws?.workflowStore?.readAll() || []);
      res.writeHead(200, { 'Content-Type': 'application/json; charset=utf-8' });
      res.end(JSON.stringify({ ok: true, workflows }));
    });
    return;
  }
  if (url.pathname === '/api/workflows-reveal' && req.method === 'POST') {
    let raw = '';
    req.on('data', (c) => { raw += c; });
    req.on('end', () => {
      let body = {};
      try { body = JSON.parse(raw || '{}'); } catch { body = {}; }
      // 打开默认（种子）工作流目录：绝对路径只由服务端常量给出，不接受前端传入的路径
      if (body.seed === true) {
        const abs = WORKFLOW_SEED_DIR;
        let st = null;
        try { st = fs.statSync(abs); } catch { res.writeHead(404, { 'Content-Type': 'application/json' }); res.end(JSON.stringify({ error: 'not-found' })); return; }
        if (!revealInOs(abs, st.isDirectory())) { res.writeHead(501, { 'Content-Type': 'application/json' }); res.end(JSON.stringify({ error: 'unsupported' })); return; }
        res.writeHead(200, { 'Content-Type': 'application/json; charset=utf-8' });
        res.end(JSON.stringify({ ok: true, abs }));
        return;
      }
      const rel = typeof body.path === 'string' ? body.path : '';
      const sessionId = typeof body.sessionId === 'string' ? body.sessionId : '';
      const projectId = typeof body.projectId === 'string' ? body.projectId : '';
      const local = body.local === true;
      const wfId = typeof body.workflowId === 'string' ? body.workflowId.trim() : '';
      const wfLabel = typeof body.workflowLabel === 'string' ? body.workflowLabel.trim() : '';
      const workflowPath = typeof body.workflowPath === 'string' ? body.workflowPath.trim() : '';
      if (wfId || wfLabel) {
        // 打开指定工作流所在目录：目录由服务端按当前会话/项目的工作流来源解析，不接受前端传入绝对路径
        const list = ws ? workflowsForSession(ws, sessionId, log, '', projectId, workflowPath) : [];
        const wf = (wfId ? list.find((w) => String(w.id) === wfId) : null)
          || (wfLabel ? list.find((w) => String(w.label || '').trim() === wfLabel) : null);
        const abs = String(wf?.dir || '').trim();
        if (!abs) { res.writeHead(404, { 'Content-Type': 'application/json' }); res.end(JSON.stringify({ error: 'not-found' })); return; }
        let st = null;
        try { st = fs.statSync(abs); } catch { res.writeHead(404, { 'Content-Type': 'application/json' }); res.end(JSON.stringify({ error: 'not-found' })); return; }
        if (!revealInOs(abs, st.isDirectory())) { res.writeHead(501, { 'Content-Type': 'application/json' }); res.end(JSON.stringify({ error: 'unsupported' })); return; }
        res.writeHead(200, { 'Content-Type': 'application/json; charset=utf-8' });
        res.end(JSON.stringify({ ok: true, abs }));
        return;
      }
      const store = editorWorkflowStore(ws, sessionId, local, projectId);
      if (!store) { res.writeHead(409, { 'Content-Type': 'application/json' }); res.end(JSON.stringify({ error: 'not-ready' })); return; }
      let abs = '';
      if (!rel) {
        abs = local ? store.dir : workflowDisplayRoot(ws, sessionId, projectId);
      } else {
        try { abs = store.absPath(rel); }
        catch { res.writeHead(400, { 'Content-Type': 'application/json' }); res.end(JSON.stringify({ error: 'bad-path' })); return; }
      }
      let st = null;
      try { st = fs.statSync(abs); } catch { res.writeHead(404, { 'Content-Type': 'application/json' }); res.end(JSON.stringify({ error: 'not-found' })); return; }
      if (!revealInOs(abs, st.isDirectory())) { res.writeHead(501, { 'Content-Type': 'application/json' }); res.end(JSON.stringify({ error: 'unsupported' })); return; }
      res.writeHead(200, { 'Content-Type': 'application/json; charset=utf-8' });
      res.end(JSON.stringify({ ok: true, abs }));
    });
    return;
  }
  if (url.pathname === '/api/workflows-init' && req.method === 'POST') {
    let raw = '';
    req.on('data', (c) => { raw += c; });
    req.on('end', () => {
      let body = {};
      try { body = JSON.parse(raw || '{}'); } catch { body = {}; }
      const sessionId = typeof body.sessionId === 'string' ? body.sessionId : '';
      const projectId = typeof body.projectId === 'string' ? body.projectId : '';
      try {
        // 仅在服务端解析出的 <base>/.opencode/workflows 下写文件，拒绝前端传入的绝对路径
        const result = initLocalWorkflows(ws, sessionId, projectId);
        res.writeHead(200, { 'Content-Type': 'application/json; charset=utf-8' });
        res.end(JSON.stringify({ ok: true, root: result.root, workflows: result.workflows }));
      } catch (e) {
        res.writeHead(500, { 'Content-Type': 'application/json; charset=utf-8' });
        res.end(JSON.stringify({ error: String((e && e.message) || e) }));
      }
    });
    return;
  }
  if (url.pathname === '/api/agents' && req.method === 'GET') {
    const c = loadDevflowConfig(configFile);
    const list = await Promise.all((c.agents.list || []).map(async (a) => ({
      ...a,
      autoFlag: isOpencodeAgent(a) ? await probeOpencodeAutoSupport(a.cmd) : '',
    })));
    res.writeHead(200, { 'Content-Type': 'application/json; charset=utf-8' });
    res.end(JSON.stringify({ default: c.agents.default, agents: list, chosen: !!c.agents.chosen }));
    return;
  }
  if (url.pathname === '/api/agents' && req.method === 'POST') {
    let raw = '';
    req.on('data', (c) => { raw += c; });
    req.on('end', async () => {
      let body = {};
      try { body = JSON.parse(raw || '{}'); } catch { body = {}; }
      try {
        const r = updateAgents(configFile, body.agents);
        const list = await Promise.all((r.list || []).map(async (a) => ({
          ...a,
          autoFlag: isOpencodeAgent(a) ? await probeOpencodeAutoSupport(a.cmd) : '',
        })));
        warmOpencodeAutoSupport(list);
        res.writeHead(200, { 'Content-Type': 'application/json; charset=utf-8' });
        res.end(JSON.stringify({ ok: true, default: r.default, agents: list }));
      } catch (e) {
        const code = (e && e.code === 'bad-agents') ? 400 : 500;
        res.writeHead(code, { 'Content-Type': 'application/json; charset=utf-8' });
        res.end(JSON.stringify({ error: (e && e.code) || 'error', message: String((e && e.message) || e) }));
      }
    });
    return;
  }
  if (url.pathname === '/api/agents/default' && req.method === 'POST') {
    let raw = '';
    req.on('data', (c) => { raw += c; });
    req.on('end', () => {
      let body = {};
      try { body = JSON.parse(raw || '{}'); } catch { body = {}; }
      try {
        const r = setDefaultAgent(configFile, body.id);
        res.writeHead(200, { 'Content-Type': 'application/json; charset=utf-8' });
        res.end(JSON.stringify({ ok: true, default: r.default }));
      } catch (e) {
        const code = (e && e.code === 'bad-agent') ? 400 : 500;
        res.writeHead(code, { 'Content-Type': 'application/json; charset=utf-8' });
        res.end(JSON.stringify({ error: (e && e.code) || 'error', message: String((e && e.message) || e) }));
      }
    });
    return;
  }
  if (url.pathname === '/api/void/install' && req.method === 'POST') {
    try {
      const r = installVoid({ appDir: APP_DIR });
      const binDir = String(r?.binDir || '').trim();
      if (binDir) {
        const cur = String(process.env.PATH || process.env.Path || '');
        if (!cur.toLowerCase().split(path.delimiter).includes(binDir.toLowerCase())) process.env.PATH = `${binDir}${path.delimiter}${cur}`;
      }
      res.writeHead(200, { 'Content-Type': 'application/json; charset=utf-8' });
      res.end(JSON.stringify({ ok: true, ...r }));
    } catch (e) {
      res.writeHead(500, { 'Content-Type': 'application/json; charset=utf-8' });
      res.end(JSON.stringify({ error: 'void-install-failed', message: String((e && e.message) || e) }));
    }
    return;
  }
  if (url.pathname === '/api/version' && req.method === 'GET') {
    res.writeHead(200, { 'Content-Type': 'application/json; charset=utf-8' });
    res.end(JSON.stringify({ version: VERSION, appDir: APP_DIR, port: actualPort || PORT, pid: process.pid }));
    return;
  }
  if (url.pathname === '/api/app-dir/reveal' && req.method === 'POST') {
    if (!isLocalReq(req)) { denyRemote(res); return; }
    if (!APP_DIR || !fs.existsSync(APP_DIR)) {
      res.writeHead(404, { 'Content-Type': 'application/json; charset=utf-8' });
      res.end(JSON.stringify({ error: 'not-found' }));
      return;
    }
    if (!revealInOs(APP_DIR, true)) {
      res.writeHead(501, { 'Content-Type': 'application/json; charset=utf-8' });
      res.end(JSON.stringify({ error: 'unsupported' }));
      return;
    }
    res.writeHead(200, { 'Content-Type': 'application/json; charset=utf-8' });
    res.end(JSON.stringify({ ok: true, path: APP_DIR }));
    return;
  }
  if (url.pathname === '/api/upgrade' && req.method === 'GET') {
    const manual = url.searchParams.get('manual') === '1';
    const r = await upgradeChecker.check(url.searchParams.get('refresh') === '1', { manual });
    const g = selfUpgrader.guard();
    res.writeHead(200, { 'Content-Type': 'application/json; charset=utf-8' });
    res.end(JSON.stringify({ ...r, canUpgrade: g.ok, upgradeReason: g.code || '', upgradeMessage: g.message || '' }));
    return;
  }
  if (url.pathname === '/api/upgrade/config' && req.method === 'GET') {
    res.writeHead(200, { 'Content-Type': 'application/json; charset=utf-8' });
    res.end(JSON.stringify(readUpgradeConfig(upgradeConfigPath)));
    return;
  }
  if (url.pathname === '/api/upgrade/config' && req.method === 'POST') {
    if (!isLocalReq(req)) { denyRemote(res); return; }
    let raw = '';
    req.on('data', (c) => { raw += c; });
    req.on('end', () => {
      let body = {};
      try { body = JSON.parse(raw || '{}'); } catch { body = {}; }
      const checked = checkLocalDir(body.dir);
      if (!checked.ok) {
        res.writeHead(400, { 'Content-Type': 'application/json; charset=utf-8' });
        res.end(JSON.stringify({ error: 'invalid-dir', message: t('upgrade.err_bad_dir') }));
        return;
      }
      try {
        const saved = writeUpgradeConfig(upgradeConfigPath, { dir: checked.dir });
        res.writeHead(200, { 'Content-Type': 'application/json; charset=utf-8' });
        res.end(JSON.stringify({ ok: true, dir: saved.dir }));
      } catch (e) {
        res.writeHead(500, { 'Content-Type': 'application/json; charset=utf-8' });
        res.end(JSON.stringify({ error: 'config-save-failed', message: String((e && e.message) || e) }));
      }
    });
    return;
  }
  if (url.pathname === '/api/upgrade/status' && req.method === 'GET') {
    res.writeHead(200, { 'Content-Type': 'application/json; charset=utf-8' });
    res.end(JSON.stringify(selfUpgrader.status()));
    return;
  }
  if (url.pathname === '/api/upgrade/start' && req.method === 'POST') {
    if (!isLocalReq(req)) { denyRemote(res); return; }
    try {
      const st = await selfUpgrader.start();
      res.writeHead(202, { 'Content-Type': 'application/json; charset=utf-8' });
      res.end(JSON.stringify(st));
    } catch (e) {
      const code = String((e && e.code) || 'upgrade-failed');
      const status = (code === 'env-port-pinned' || code === 'not-packaged') ? 409
        : (code === 'no-update' || code === 'no-asset') ? 400 : 500;
      res.writeHead(status, { 'Content-Type': 'application/json; charset=utf-8' });
      res.end(JSON.stringify({ ...selfUpgrader.status(), error: code, message: String((e && e.message) || e) }));
    }
    return;
  }
  if (url.pathname === '/api/notice' && req.method === 'GET') {
    const r = await notice.get(url.searchParams.get('lang'));
    res.writeHead(200, { 'Content-Type': 'application/json; charset=utf-8' });
    res.end(JSON.stringify(r));
    return;
  }
  if (url.pathname === '/api/settings' && req.method === 'GET') {
    const s = loadDevflowConfig(configFile).server;
    const canRestart = restartGuard({ appDir: APP_DIR }).ok;
    res.writeHead(200, { 'Content-Type': 'application/json; charset=utf-8' });
      res.end(JSON.stringify({ settings: { ...s, host: HOST, port: PORT }, envPort: process.env.DEVFLOW_PORT || null, currentPort: PORT, host: HOST, portSource: PORT_SOURCE, restartable: canRestart }));
    return;
  }
  if (url.pathname === '/api/settings' && req.method === 'POST') {
    let raw = '';
    req.on('data', (c) => { raw += c; });
    req.on('end', () => {
      let body = {};
      try { body = JSON.parse(raw || '{}'); } catch { body = {}; }
      const port = validPort(body.port);
      if (!port) { res.writeHead(400, { 'Content-Type': 'application/json' }); res.end(JSON.stringify({ error: 'invalid port' })); return; }
      try {
        writePortFile(port);
      } catch (e) {
        res.writeHead(500, { 'Content-Type': 'application/json; charset=utf-8' });
        res.end(JSON.stringify({ error: 'port-save-failed', message: String(e && e.message || e) }));
        return;
      }
      log.info(t('term.port_saved'));
      res.writeHead(200, { 'Content-Type': 'application/json; charset=utf-8' });
      res.end(JSON.stringify({ port, needRestart: true }));
    });
    return;
  }
  if (url.pathname === '/api/server/restart' && req.method === 'POST') {
    const g = restartGuard({ appDir: APP_DIR });
    if (!g.ok) {
      res.writeHead(409, { 'Content-Type': 'application/json; charset=utf-8' });
      res.end(JSON.stringify({ error: g.code, message: g.message }));
      return;
    }
    spawnRestart({ appDir: APP_DIR });
    log.info('restart requested; exiting so the launcher can bring it back');
    res.writeHead(200, { 'Content-Type': 'application/json; charset=utf-8' });
    res.end(JSON.stringify({ ok: true, restarting: true }));
    setTimeout(() => process.exit(0), 300);
    return;
  }
  if (url.pathname === '/api/server/quit' && req.method === 'POST') {
    if (!isLocalReq(req)) { denyRemote(res); return; }
    res.writeHead(200, { 'Content-Type': 'application/json; charset=utf-8' });
    res.end(JSON.stringify({ ok: true, quitting: true }));
    log.info('quit requested; killing all opencode processes then exiting');
    setTimeout(() => quitAfterKill({ sessionManager: ws?.sessionManager, logger: log }), 150);
    return;
  }
  // 升级切换专用退出接口：新版本启动器探测到旧版本端口后调用，旧版本退出后由启动器拉起新版本
  if (url.pathname === '/api/server/exit' && req.method === 'POST') {
    if (!isLocalReq(req)) { denyRemote(res); return; }
    res.writeHead(200, { 'Content-Type': 'application/json; charset=utf-8' });
    res.end(JSON.stringify({ ok: true, exiting: true }));
    log.info('exit requested for upgrade; killing all opencode processes then exiting');
    setTimeout(() => quitAfterKill({ sessionManager: ws?.sessionManager, logger: log }), 150);
    return;
  }
  if (url.pathname === '/api/settings/language' && req.method === 'POST') {
    let raw = '';
    req.on('data', (c) => { raw += c; });
    req.on('end', () => {
      let body = {};
      try { body = JSON.parse(raw || '{}'); } catch { body = {}; }
      if (!LOCALES.includes(body.language)) {
        res.writeHead(400, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ error: 'invalid language' }));
        return;
      }
      updateServerAttrs(configFile, { language: body.language });
      setLocale(body.language);
      res.writeHead(200, { 'Content-Type': 'application/json; charset=utf-8' });
      res.end(JSON.stringify({ language: body.language }));
    });
    return;
  }
  if (url.pathname === '/api/file-assoc' && req.method === 'GET') {
    const pref = loadFileAssocPref(ws?.paths?.dir);
    const st = await getFileAssocState({ appDir: APP_DIR });
    const extensions = st.extensions.map((x) => ({ ext: x.ext, isDefault: x.isDefault, enabled: pref.selected.includes(x.ext) }));
    res.writeHead(200, { 'Content-Type': 'application/json; charset=utf-8' });
    res.end(JSON.stringify({ available: st.available, enabled: !!pref.enabled, prompted: !!pref.prompted, extensions }));
    return;
  }
  if (url.pathname === '/api/file-assoc' && req.method === 'POST') {
    let raw = '';
    req.on('data', (c) => { raw += c; });
    req.on('end', async () => {
      let body = {};
      try { body = JSON.parse(raw || '{}'); } catch { body = {}; }
      const avail = fileAssocAvailable({ appDir: APP_DIR });
      if (!avail.ok) {
        res.writeHead(409, { 'Content-Type': 'application/json; charset=utf-8' });
        res.end(JSON.stringify({ error: 'not-available' }));
        return;
      }
      const next = saveFileAssocPref(ws?.paths?.dir, { enabled: !!body.enabled, prompted: true, selected: body.selected });
      runFileAssoc(APP_DIR, next.enabled ? 'apply' : 'remove', { port: currentPort });
      const st = await getFileAssocState({ appDir: APP_DIR });
      const extensions = st.extensions.map((x) => ({ ext: x.ext, isDefault: x.isDefault, enabled: next.selected.includes(x.ext) }));
      res.writeHead(200, { 'Content-Type': 'application/json; charset=utf-8' });
      res.end(JSON.stringify({ available: true, enabled: next.enabled, prompted: true, extensions }));
    });
    return;
  }
  if (url.pathname === '/api/remote/state' && req.method === 'GET') {
    const active = remoteActive();
    const local = isLocalReq(req);
    if (active && local && !remoteAccess.accessToken) {
      remoteAccess = { ...remoteAccess, accessToken: issueRemoteAccessToken(remoteAccess.expiresAt) };
      if (ws && ws.paths) saveRemoteAccess(ws.paths.remoteFile, remoteAccess);
    }
    const users = (() => { try { return ws?.auth ? ws.auth.listUsers().filter((u) => u.enabled && !u.revoked).length : 0; } catch { return 0; } })();
    res.writeHead(200, { 'Content-Type': 'application/json; charset=utf-8' });
    res.end(JSON.stringify({
      enabled: active,
      expiresAt: active ? remoteAccess.expiresAt : 0,
      webEnabled: active && remoteAccess.webEnabled === true,
      accessToken: active && local ? (remoteAccess.accessToken || '') : '',
      maxHours: Math.round(REMOTE_TTL_MAX_MS / 3600000),
      defaultHours: REMOTE_TTL_DEFAULT_MS / 3600000,
      host: HOST,
      port: actualPort || PORT,
      local,
      address: lanAddress(),
      users,
      needRestart: hostRestartNeeded({ current: HOST, masterOn: active || serverModeOn(), envHost: process.env.DEVFLOW_HOST }),
    }));
    return;
  }
  if (url.pathname === '/api/server-mode/state' && req.method === 'GET') {
    let name = '';
    try { name = ws && ws.engine && ws.engine.serverName ? ws.engine.serverName : loadServerName(ws?.paths?.serverModeFile || ''); } catch { name = ''; }
    res.writeHead(200, { 'Content-Type': 'application/json; charset=utf-8' });
    res.end(JSON.stringify({
      enabled: serverModeOn(),
      name,
      host: HOST,
      port: actualPort || PORT,
      local: isLocalReq(req),
      address: lanAddress(),
      needRestart: hostRestartNeeded({ current: HOST, masterOn: publicBindNeeded(), envHost: process.env.DEVFLOW_HOST }),
    }));
    return;
  }
  if (url.pathname === '/api/server-mode/name' && (req.method === 'POST' || req.method === 'PUT')) {
    if (!isLocalReq(req)) { denyRemote(res); return; }
    let body = {};
    try {
      const raw = await new Promise((resolve) => {
        let s = '';
        req.on('data', (c) => { s += c; });
        req.on('end', () => resolve(s));
        req.on('error', () => resolve(''));
      });
      body = raw ? JSON.parse(raw) : {};
      if (!body || typeof body !== 'object' || Array.isArray(body)) body = {};
    } catch { body = {}; }
    const effective = ws && ws.paths ? saveServerName(ws.paths.serverModeFile, body.name) : String(body.name || '').trim();
    if (ws && ws.engine) {
      try { await ws.engine.setServerName?.(effective); } catch { /* ignore */ }
    }
    res.writeHead(200, { 'Content-Type': 'application/json; charset=utf-8' });
    res.end(JSON.stringify({ ok: true, name: effective }));
    return;
  }
  if (url.pathname === '/api/server-mode/enable' && req.method === 'POST') {
    if (!isLocalReq(req)) { denyRemote(res); return; }
    serverModeEnabled = true;
    if (ws && ws.paths) saveServerMode(ws.paths.serverModeFile, true);
    if (ws && ws.engine) ws.engine.ensureGroup();
    if (ws && ws.engine) ws.engine._emit?.('synced', {});
    res.writeHead(200, { 'Content-Type': 'application/json; charset=utf-8' });
    res.end(JSON.stringify({
      enabled: true,
      name: ws && ws.engine ? ws.engine.serverName : '',
      host: HOST, port: actualPort || PORT, address: lanAddress(),
      needRestart: hostRestartNeeded({ current: HOST, masterOn: true, envHost: process.env.DEVFLOW_HOST }),
    }));
    return;
  }
  if (url.pathname === '/api/server-mode/disable' && req.method === 'POST') {
    if (!isLocalReq(req)) { denyRemote(res); return; }
    serverModeEnabled = false;
    if (ws && ws.paths) saveServerMode(ws.paths.serverModeFile, false);
    res.writeHead(200, { 'Content-Type': 'application/json; charset=utf-8' });
    res.end(JSON.stringify({
      enabled: false,
      needRestart: hostRestartNeeded({ current: HOST, masterOn: remoteActive(), envHost: process.env.DEVFLOW_HOST }),
    }));
    return;
  }
  if (url.pathname === '/api/master/stats' && req.method === 'GET') {
    if (!isLocalReq(req)) { denyRemote(res); return; }
    res.writeHead(200, { 'Content-Type': 'application/json; charset=utf-8' });
    res.end(JSON.stringify({ stats: ws ? ws.historyStats() : { totals: { messages: 0, chars: 0, sessions: 0, users: 0 }, users: [], sessions: [], months: [], days: [], authUsers: [] } }));
    return;
  }
  if (url.pathname === '/api/remote/enable' && req.method === 'POST') {
    if (!isLocalReq(req)) { denyRemote(res); return; }
    let body = {};
    try {
      const raw = await new Promise((resolve) => {
        let s = '';
        req.on('data', (c) => { s += c; });
        req.on('end', () => resolve(s));
        req.on('error', () => resolve(''));
      });
      body = raw ? JSON.parse(raw) : {};
      if (!body || typeof body !== 'object' || Array.isArray(body)) body = {};
    } catch { body = {}; }
    const ttlMs = resolveRemoteTtlMs(body);
    const expiresAt = Date.now() + ttlMs;
    const accessToken = issueRemoteAccessToken(expiresAt);
    remoteAccess = { enabled: true, expiresAt, webEnabled: false, accessToken };
    if (ws && ws.paths) saveRemoteAccess(ws.paths.remoteFile, remoteAccess);
    scheduleRemoteClose();
    const needRestart = hostRestartNeeded({ current: HOST, masterOn: true, envHost: process.env.DEVFLOW_HOST });
    res.writeHead(200, { 'Content-Type': 'application/json; charset=utf-8' });
    res.end(JSON.stringify({
      enabled: true, expiresAt: remoteAccess.expiresAt, webEnabled: false, accessToken,
      ttlHours: Math.round((ttlMs / 3600000) * 100) / 100,
      host: HOST, port: actualPort || PORT, address: lanAddress(), needRestart,
    }));
    return;
  }
  if (url.pathname === '/api/remote/web' && req.method === 'POST') {
    if (!isLocalReq(req)) { denyRemote(res); return; }
    let body = {};
    try {
      const raw = await new Promise((resolve) => {
        let s = '';
        req.on('data', (c) => { s += c; });
        req.on('end', () => resolve(s));
        req.on('error', () => resolve(''));
      });
      body = raw ? JSON.parse(raw) : {};
      if (!body || typeof body !== 'object' || Array.isArray(body)) body = {};
    } catch { body = {}; }
    if (!remoteActive()) {
      res.writeHead(409, { 'Content-Type': 'application/json; charset=utf-8' });
      res.end(JSON.stringify({ error: 'remote-disabled' }));
      return;
    }
    const nextWeb = body.enabled === true;
    let token = remoteAccess.accessToken || '';
    if (nextWeb && !token) token = issueRemoteAccessToken(remoteAccess.expiresAt);
    remoteAccess = { ...remoteAccess, webEnabled: nextWeb, accessToken: token };
    if (!nextWeb) remoteSessions.clear();
    if (ws && ws.paths) saveRemoteAccess(ws.paths.remoteFile, remoteAccess);
    res.writeHead(200, { 'Content-Type': 'application/json; charset=utf-8' });
    res.end(JSON.stringify({
      enabled: true, webEnabled: remoteAccess.webEnabled, expiresAt: remoteAccess.expiresAt, accessToken: token,
    }));
    return;
  }
  if (url.pathname === '/api/remote/disable' && req.method === 'POST') {
    if (!isLocalReq(req)) { denyRemote(res); return; }
    closeRemoteAccess();
    res.writeHead(200, { 'Content-Type': 'application/json; charset=utf-8' });
    res.end(JSON.stringify({ enabled: false, webEnabled: false, needRestart: hostRestartNeeded({ current: HOST, masterOn: serverModeOn(), envHost: process.env.DEVFLOW_HOST }) }));
    return;
  }
  if (url.pathname === '/api/config/xml' && req.method === 'GET') {
    ensureConfigFile(configFile);
    res.writeHead(200, { 'Content-Type': 'application/xml; charset=utf-8' });
    res.end(fs.readFileSync(configFile, 'utf8'));
    return;
  }
  if (url.pathname === '/api/config/xml' && req.method === 'POST') {
    let raw = '';
    req.on('data', (c) => { raw += c; });
    req.on('end', () => {
      let body = {};
      try { body = JSON.parse(raw || '{}'); } catch { body = {}; }
      const xml = typeof body.xml === 'string' ? body.xml : '';
      if (!xml || !/<devflow\b/i.test(xml)) {
        res.writeHead(400, { 'Content-Type': 'application/json' }); res.end(JSON.stringify({ error: 'invalid config xml' })); return;
      }
      const parsed = parseDevflowConfig(xml);
      fs.writeFileSync(configFile, xml, 'utf8');
      try {
        if (/<workflows\b/i.test(xml)) ws?.workflowStore?.migrateFromConfigXml();
        ws?.workflowSeedStore?.update(ws?.workflowStore?.readAll() || []);
      } catch { /* ignore */ }
      setLocale(parsed.server.language);
      for (const conn of (gateway?.conns || [])) conn.send({ type: S2C.CONFIG_CHANGED });
      res.writeHead(200, { 'Content-Type': 'application/json; charset=utf-8' });
      res.end(JSON.stringify({ ok: true, workflows: parsed.workflows }));
    });
    return;
  }
  if (url.pathname === '/api/workflows-seed' && req.method === 'GET') {
    res.writeHead(200, { 'Content-Type': 'application/json; charset=utf-8' });
    res.end(JSON.stringify(ws?.workflowSeedStore?.read() || { version: 0, updatedAt: 0, workflows: [] }));
    return;
  }
  if (url.pathname === '/api/workflows-restore' && req.method === 'POST') {
    let raw = '';
    req.on('data', (c) => { raw += c; });
    req.on('end', () => {
      let body = {};
      try { body = JSON.parse(raw || '{}'); } catch { body = {}; }
      const local = body.local === true;
      const sessionId = typeof body.sessionId === 'string' ? body.sessionId : '';
      const projectId = typeof body.projectId === 'string' ? body.projectId : '';
      const store = editorWorkflowStore(ws, sessionId, local, projectId);
      if (!store) { res.writeHead(409, { 'Content-Type': 'application/json' }); res.end(JSON.stringify({ error: 'not-ready' })); return; }
      const workflowId = typeof body.workflowId === 'string' ? body.workflowId : '';
      const all = body.all === true;
      if (!all && !workflowId) { res.writeHead(400, { 'Content-Type': 'application/json' }); res.end(JSON.stringify({ error: 'workflowId required' })); return; }
      let restored;
      try { restored = all ? store.overwriteAllFromSeed() : store.restoreFromSeed(workflowId); }
      catch (e) {
        const code = String((e && e.message) || 'restore-failed');
        res.writeHead(code === 'not-found' ? 404 : (code === 'no-default' || code === 'no-seed') ? 409 : 500, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ error: code }));
        return;
      }
      for (const conn of (gateway?.conns || [])) conn.send({ type: S2C.CONFIG_CHANGED });
      const workflows = store.readAll() || [];
      res.writeHead(200, { 'Content-Type': 'application/json; charset=utf-8' });
      res.end(JSON.stringify({ ok: true, restored, workflows }));
    });
    return;
  }
  if (url.pathname === '/api/workflows-language' && req.method === 'POST') {
    let raw = '';
    req.on('data', (c) => { raw += c; });
    req.on('end', () => {
      let body = {};
      try { body = JSON.parse(raw || '{}'); } catch { body = {}; }
      const local = body.local === true;
      const sessionId = typeof body.sessionId === 'string' ? body.sessionId : '';
      const projectId = typeof body.projectId === 'string' ? body.projectId : '';
      const workflowId = typeof body.workflowId === 'string' ? body.workflowId : '';
      const store = editorWorkflowStore(ws, sessionId, local, projectId) || ws?.workflowStore || null;
      if (!store) { res.writeHead(409, { 'Content-Type': 'application/json' }); res.end(JSON.stringify({ error: 'not-ready' })); return; }
      if (!workflowId) { res.writeHead(400, { 'Content-Type': 'application/json' }); res.end(JSON.stringify({ error: 'workflowId required' })); return; }
      const language = typeof body.language === 'string' ? body.language : '';
      let result;
      try { result = store.setLanguage(workflowId, language); }
      catch (e) {
        const code = String((e && e.message) || 'set-language-failed');
        res.writeHead(code === 'not-found' ? 404 : 500, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ error: code }));
        return;
      }
      for (const conn of (gateway?.conns || [])) conn.send({ type: S2C.CONFIG_CHANGED });
      res.writeHead(200, { 'Content-Type': 'application/json; charset=utf-8' });
      res.end(JSON.stringify({ ok: true, ...result, workflows: store.readAll() }));
    });
    return;
  }
  if (url.pathname === '/api/workflows' && req.method === 'POST') {
    let raw = '';
    req.on('data', (c) => { raw += c; });
    req.on('end', () => {
      let body = {};
      try { body = JSON.parse(raw || '{}'); } catch { body = {}; }
      let saved;
      try { saved = ws?.workflowStore?.writeAll(body.workflows) || []; }
      catch (e) { res.writeHead(400, { 'Content-Type': 'application/json' }); res.end(JSON.stringify({ error: 'invalid workflows', message: String(e && e.message || e) })); return; }
      for (const conn of (gateway?.conns || [])) conn.send({ type: S2C.CONFIG_CHANGED });
      res.writeHead(200, { 'Content-Type': 'application/json; charset=utf-8' });
      res.end(JSON.stringify({ workflows: saved }));
    });
    return;
  }
  if (url.pathname === '/api/workflows-prompt-add' && req.method === 'POST') {
    if (!ws) { res.writeHead(409, { 'Content-Type': 'application/json; charset=utf-8' }); res.end(JSON.stringify({ error: 'not-ready' })); return; }
    let raw = '';
    req.on('data', (c) => { raw += c; });
    req.on('end', () => {
      let body = {};
      try { body = JSON.parse(raw || '{}'); } catch { body = {}; }
      const sessionId = typeof body.sessionId === 'string' ? body.sessionId : '';
      const projectId = typeof body.projectId === 'string' ? body.projectId : '';
      const workflowId = typeof body.workflowId === 'string' ? body.workflowId : '';
      const stageId = typeof body.stageId === 'string' ? body.stageId : '';
      const workflowLabel = typeof body.workflowLabel === 'string' ? body.workflowLabel : '';
      const text = typeof body.text === 'string' ? body.text : '';
      const target = promptTargetStore(ws, sessionId, { workflowId, workflowLabel, stageId, projectId });
      const status = target ? target.store.addPrompt(target.workflowId, stageId, text).status : 'no-stage';
      if (status === 'ok') {
        for (const conn of (gateway?.conns || [])) conn.send({ type: S2C.CONFIG_CHANGED });
      }
      res.writeHead(200, { 'Content-Type': 'application/json; charset=utf-8' });
      res.end(JSON.stringify({ status, workflows: workflowsForSession(ws, sessionId, log, '', projectId) }));
    });
    return;
  }
  if (url.pathname === '/api/workflows-prompt-update' && req.method === 'POST') {
    if (!ws) { res.writeHead(409, { 'Content-Type': 'application/json; charset=utf-8' }); res.end(JSON.stringify({ error: 'not-ready' })); return; }
    let raw = '';
    req.on('data', (c) => { raw += c; });
    req.on('end', () => {
      let body = {};
      try { body = JSON.parse(raw || '{}'); } catch { body = {}; }
      const sessionId = typeof body.sessionId === 'string' ? body.sessionId : '';
      const projectId = typeof body.projectId === 'string' ? body.projectId : '';
      const workflowId = typeof body.workflowId === 'string' ? body.workflowId : '';
      const stageId = typeof body.stageId === 'string' ? body.stageId : '';
      const workflowLabel = typeof body.workflowLabel === 'string' ? body.workflowLabel : '';
      const text = typeof body.text === 'string' ? body.text : '';
      const target = promptTargetStore(ws, sessionId, { workflowId, workflowLabel, stageId, projectId });
      const result = target ? target.store.updatePrompt(target.workflowId, stageId, Number(body.index), text) : { status: 'no-stage' };
      if (result.status === 'ok') {
        for (const conn of (gateway?.conns || [])) conn.send({ type: S2C.CONFIG_CHANGED });
      }
      res.writeHead(200, { 'Content-Type': 'application/json; charset=utf-8' });
      res.end(JSON.stringify({ status: result.status, workflows: workflowsForSession(ws, sessionId, log, '', projectId) }));
    });
    return;
  }

  // 用量统计：按天写入 SQLite，存于当前端口档案目录（与个人数据一起按端口隔离）
  if (url.pathname === '/api/usage' && req.method === 'POST') {
    if (!ws) { res.writeHead(409, { 'Content-Type': 'application/json; charset=utf-8' }); res.end(JSON.stringify({ error: 'workspace-not-ready' })); return; }
    let raw = '';
    req.on('data', (c) => { raw += c; if (raw.length > 1024 * 1024) req.destroy(); });
    req.on('end', () => {
      let body = {};
      try { body = JSON.parse(raw || '{}'); } catch { body = {}; }
      const { record, error } = normalizeUsage(body);
      if (error) { res.writeHead(400, { 'Content-Type': 'application/json; charset=utf-8' }); res.end(JSON.stringify({ error })); return; }
      ws.usageStore.upsert(record);
      res.writeHead(200, { 'Content-Type': 'application/json; charset=utf-8' });
      res.end(JSON.stringify({ ok: true, date: record.date }));
    });
    return;
  }
  if (url.pathname === '/api/usage' && req.method === 'GET') {
    if (!ws) { res.writeHead(409, { 'Content-Type': 'application/json; charset=utf-8' }); res.end(JSON.stringify({ error: 'workspace-not-ready' })); return; }
    const rows = ws.usageStore.query({
      from: url.searchParams.get('from') || undefined,
      to: url.searchParams.get('to') || undefined,
      memberId: url.searchParams.get('memberId') || undefined,
      agent: url.searchParams.get('agent') || undefined,
    });
    res.writeHead(200, { 'Content-Type': 'application/json; charset=utf-8' });
    res.end(JSON.stringify({ usage: rows }));
    return;
  }

  // 未就绪：其余 /api/* 返回 409，静态页仍可打开以显示选择弹窗
  if (url.pathname.startsWith('/api/') && !ws) {
    res.writeHead(409, { 'Content-Type': 'application/json; charset=utf-8' });
    res.end(JSON.stringify({ error: 'not-ready' }));
    return;
  }

  if (url.pathname === '/api/history' && req.method === 'GET') {
    const projectId = url.searchParams.get('project') || '';
    const uid = remoteUserOf(req)?.id || '';
    const messages = projectId
      ? readHistory(ws.historyFileFor(projectId, uid))
      : ws.readHistoryAll(uid);
    res.writeHead(200, { 'Content-Type': 'application/json; charset=utf-8' });
    res.end(JSON.stringify({ messages, file: ws.historyFileFor(projectId, uid), projectId }));
    return;
  }
  if (url.pathname === '/api/history' && req.method === 'POST') {
    let raw = '';
    req.on('data', (c) => { raw += c; });
    req.on('end', () => {
      let body = {};
      try { body = JSON.parse(raw || '{}'); } catch { body = {}; }
      const projectId = typeof body.projectId === 'string' ? body.projectId : (url.searchParams.get('project') || '');
      const ru = remoteUserOf(req);
      const uid = ru?.id || '';
      if (Array.isArray(body.events)) {
        ws.inputStats?.recordMany({ userId: uid, userName: ru?.employeeId || ru?.username || '', projectId, events: body.events });
      }
      let messages;
      if (Array.isArray(body.ops) && body.ops.length) {
        messages = ws.applyHistoryOpsForUser(body.ops, uid);
      } else if (typeof body.append === 'string') {
        messages = appendHistory(ws.historyFileFor(projectId, uid), body.append);
      } else if (body.append && typeof body.append === 'object') {
        const sid = typeof body.append.sessionId === 'string' ? body.append.sessionId : '';
        const pid = projectId || (() => {
          try {
            const s = ws.sessionLedger?.read?.().sessions?.find((x) => x.id === sid);
            return s && s.projectId ? s.projectId : '';
          } catch { return ''; }
        })();
        messages = appendHistory(ws.historyFileFor(pid, uid), body.append);
      } else if (Array.isArray(body.messages)) {
        messages = ws.writeHistorySplit(body.messages, uid);
      } else if (Array.isArray(body.events)) {
        messages = ws.readHistoryAll(uid);
      } else {
        res.writeHead(400, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ error: 'messages[], ops[], or append required' }));
        return;
      }
      res.writeHead(200, { 'Content-Type': 'application/json; charset=utf-8' });
      res.end(JSON.stringify({ messages }));
    });
    return;
  }
  if (ws && ws.proxyEngine && ws.proxyEngine.matchPath(url.pathname)) {
    ws.proxyEngine.handleHttp(req, res, url);
    return;
  }
  if (url.pathname.startsWith('/api/opencode/')) { await ws.opencodeMount(req, res, url); return; }
  if (url.pathname.startsWith('/api/auth')) { await ws.authMount(req, res, url); return; }
  if (url.pathname === '/api/static-upload' || url.pathname.startsWith('/api/static-upload/')) {
    await ws.staticUploadMount(req, res, url);
    return;
  }
  if (url.pathname.startsWith('/api/llm')) { await ws.llmMount(req, res, url); return; }
  if (url.pathname.startsWith('/api/translate')) { await ws.translateMount(req, res, url); return; }
  if (url.pathname.startsWith('/api/collab')) { await ws.collabMount(req, res); return; }
  if (url.pathname.startsWith('/api/usage/')) { await ws.usageMount(req, res, url); return; }
  if (url.pathname.startsWith('/api/pipeline/remote/')) { await ws.remotePipelineMount(req, res, url); return; }
  if (url.pathname.startsWith('/api/pipeline/')) { await ws.pipelineMount(req, res); return; }
  if (url.pathname.startsWith('/api/scheduler/jobs') && /\/resume$/.test(url.pathname) && req.method === 'POST') {
    const id = decodeURIComponent(url.pathname.split('/')[4] || '');
    let out;
    try { out = await ws.resumeJobSession(id); }
    catch (e) { out = { ok: false, error: String((e && e.message) || e) }; }
    res.writeHead(out.ok ? 200 : 400, { 'Content-Type': 'application/json; charset=utf-8' });
    res.end(JSON.stringify(out));
    return;
  }
  if (url.pathname === '/api/scheduler/tasks/reload' && req.method === 'POST') {
    // 通过目录重新扫描加载定时任务：?dir=<目录> 指定来源；不传则用默认 workflows_timer 目录。
    const dir = url.searchParams.get('dir') || '';
    let out = null;
    try { out = ws.resyncTimerWorkflowTasks?.(true, dir) || null; } catch { /* ignore */ }
    res.writeHead(200, { 'Content-Type': 'application/json; charset=utf-8' });
    res.end(JSON.stringify({ ok: true, ...(out || {}) }));
    return;
  }
  if (url.pathname.startsWith('/api/scheduler/jobs') || url.pathname === '/api/scheduler/workers' || url.pathname === '/api/scheduler/leader' || url.pathname.startsWith('/api/scheduler/queue')) {
    await ws.scheduler.jobsMount(req, res); return;
  }
  if (url.pathname.startsWith('/api/monitor')) {
    if (!isLocalReq(req)) { denyRemote(res); return; }
    await ws.agentTaskMonitor.mount(req, res); return;
  }
  if (url.pathname.startsWith('/api/channels')) { await ws.channelsMount(req, res); return; }
  if (url.pathname.startsWith('/api/scheduler/agent/')) { await ws.scheduler.agentMount(req, res); return; }
  if (url.pathname.startsWith('/api/scheduler')) { await ws.scheduler.mount(req, res); return; }
  if (url.pathname.startsWith('/api/navicat')) { await ws.navicatMount(req, res, url); return; }
  if (url.pathname.startsWith('/api/report')) {
    if (!isLocalReq(req)) { denyRemote(res); return; }
    await ws.reportMount(req, res, url); return;
  }
  if (url.pathname.startsWith('/api/nginx')) { await ws.proxyMount(req, res, url); return; }
  if (url.pathname.startsWith('/api/ai-site')) { await ws.aiSite.mount(req, res, url); return; }
  if (url.pathname.startsWith('/api/disk-clean')) { await ws.diskCleanMount(req, res, url); return; }
  if (url.pathname === '/api/demo-site' || url.pathname.startsWith('/api/demo-site/')) {
    serveStatic({
      root: path.join(__dirname, 'demo-site'),
      req,
      res,
      urlPath: url.pathname.slice('/api/demo-site'.length) || '/',
      publicBase: '/api/demo-site',
    });
    return;
  }
  if (url.pathname.startsWith('/api/')) {
    await ws.httpApi(req, res);
    return;
  }
  if (isMarkdownViewerAsset(url.pathname)) {
    serveMarkdownViewerAsset(req, res, url.pathname);
    return;
  }
  createStaticServer(path.join(__dirname, '..', 'web', 'dist'))(req, res, () => {
    res.writeHead(404, { 'Content-Type': 'application/json' });
    res.end(JSON.stringify({ error: 'not found' }));
  });
});

// 配置热重载：config/devflow.xml 变更 → 重载语言并向已连浏览器推送（端口需重启才生效）
try {
  let cfgTimer = null;
  fs.watch(configFile, () => {
    clearTimeout(cfgTimer);
    cfgTimer = setTimeout(() => {
      try {
        const c = loadDevflowConfig(configFile);
        setLocale(c.server.language);
        for (const conn of (gateway?.conns || [])) conn.send({ type: S2C.CONFIG_CHANGED });
        log.info('config/devflow.xml reloaded');
      } catch (e) { log.warn?.('config reload failed', e && e.message); }
    }, 300);
  });
} catch (e) { log.warn?.('config watch failed', e && e.message); }

// 端口被占用时弹窗询问（不自动换端口）
let currentPort = PORT;
let conflictAttempts = 0;
const MAX_CONFLICT_ATTEMPTS = 5;
const PORT_CANDIDATES = [33333, 44444];

async function freeCandidatePorts() {
  const free = [];
  for (const p of PORT_CANDIDATES) {
    if (p === currentPort) continue;
    if (await isPortFree(HOST, p)) free.push(p);
  }
  return free;
}

async function handlePortConflict(port) {
  if (conflictAttempts++ >= MAX_CONFLICT_ATTEMPTS) {
    log.error(t('port.in_use.exit', { port }));
    process.exit(1);
  }
  if (process.platform !== 'win32') {
    log.error(t('port.in_use.unsupported', { port }));
    process.exit(1);
  }
  const candidates = await freeCandidatePorts();
  const r = await askPortConflict({
    port,
    candidates,
    title: t('port.in_use.title'),
    message: t('port.in_use.message', { port }),
    killLabel: t('port.in_use.kill', { port }),
    switchLabel: t('port.in_use.switch'),
    warnLabel: t('port.in_use.warn'),
    okLabel: t('common.ok'),
    cancelLabel: t('common.cancel'),
  });
  if (r && r.action === 'kill') {
    const pids = await findPidsOnPort(port);
    const killed = pids.length ? await killPids(pids) : [];
    if (killed.length) log.info(t('port.in_use.killed', { port, pids: killed.join(',') }));
    else log.warn(t('port.in_use.kill_failed', { err: `no process found on port ${port}` }));
    await new Promise((res) => setTimeout(res, 500));
    startListening(port);
    return;
  }
  if (r && r.action === 'switch' && Number.isInteger(r.port)) {
    try { writePortFile(r.port); log.info(t('port.in_use.switched', { port: r.port })); }
    catch (e) { log.warn('failed to persist port', e && e.message); }
    currentPort = r.port;
    startListening(r.port);
    return;
  }
  log.error(t('port.in_use.exit', { port }));
  process.exit(1);
}

function startListening(port = currentPort) {
  const onError = (err) => {
    server.removeListener('listening', onListening);
    if (err && err.code === 'EADDRINUSE') {
      log.warn(`port ${port} in use, asking user`);
      handlePortConflict(port);
    } else { log.error('listen error', err); process.exit(1); }
  };
  const onListening = () => {
    server.removeListener('error', onError);
    const actual = server.address().port;
    actualPort = actual;
    currentPort = actual;
    writeRuntimePort(actual);
    writeRuntimePid(process.pid);
    // 端口可能因冲突弹窗变化：配置路径与数据目录一律按「实际端口」重算
    configFile = resolveActiveConfigFile(APP_DIR, actual);
    BOOT_CFG = loadDevflowConfig(configFile);
    setLocale(BOOT_CFG.server.language);
    autoInstallSkillsAtStartup();
    const browseHost = HOST === '0.0.0.0' || HOST === '::' || !HOST ? '127.0.0.1' : HOST;
    log.info(`访问地址: http://${browseHost}:${actual}/`);
    log.info(`listening on http://${HOST}:${actual}  (ws: ws://${HOST}:${actual}/ws)  ${VERSION}`);

    try {
      const vr = installVoid({ appDir: APP_DIR });
      const binDir = String(vr?.binDir || '').trim();
      if (binDir) {
        const cur = String(process.env.PATH || process.env.Path || '');
        const low = cur.toLowerCase();
        if (!low.split(path.delimiter).includes(binDir.toLowerCase())) {
          process.env.PATH = `${binDir}${path.delimiter}${cur}`;
        }
      }
    } catch (e) { log.warn?.('void command install failed', (e && e.message) || e); }
    try {
      if (fileAssocAvailable({ appDir: APP_DIR }).ok) runFileAssoc(APP_DIR, 'apply', { port: actual });
    } catch { /* ignore */ }

    if (NODE) {   // 逃生通道：沿用 nodes/<name> 机制，不进端口数据目录
      const seedDir = instanceSeedDir(NODE);
      const identity = loadIdentity({ file: path.join(seedDir, 'identity.json'), host: HOST, port: actual });
      const stateRoot = instanceFpRoot(publicFingerprint(identity.publicKey));
      const paths = ensurePortDirs({
        ...portPaths(actual),
        id: `node-${NODE}`,
        dir: stateRoot,
        identityFile: path.join(seedDir, 'identity.json'),
        storeFile: path.join(stateRoot, 'collab.json'),
        uploadDir: path.join(stateRoot, 'upload'),
        downloadDir: path.join(stateRoot, 'download'),
        downloadsDir: path.join(stateRoot, 'downloads'),
        relayPluginsDir: path.join(stateRoot, 'downloads', 'relay-plugins'),
        schedulerDir: path.join(stateRoot, 'scheduler'),
        projectsFile: path.join(stateRoot, 'projects.json'),
        workflowsDir: path.join(stateRoot, 'workflows'),
        historyFile: path.join(stateRoot, 'message-history.jsonc'),
        skillsRoot: process.env.DEVFLOW_COLLAB_SKILLS || path.join(stateRoot, 'skills-opencode'),
        aiSiteDir: path.join(stateRoot, 'ai-site'),
        aiSiteRunsDir: path.join(stateRoot, 'ai-site', 'runs'),
      });
      initWorkspace(paths, actual);
      return;
    }

    const paths = ensurePortDirs(portPaths(actual));
    initWorkspace(paths, actual);
  };
  server.once('error', onError);
  server.once('listening', onListening);
  server.listen(port, HOST);
}
startListening();

export { server };
