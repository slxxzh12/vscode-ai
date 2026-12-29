import fs from 'node:fs';
import path from 'node:path';
import { dataHome } from './data-home.js';

// 端口数据根：<dataHome>/ports/<端口>
export function portRoot(port, root = dataHome()) {
  return path.join(root, 'ports', String(port));
}

// 纯路径推导：一个端口一份数据，全部在 ports/<端口>/ 下
export function portPaths(port, { root = dataHome() } = {}) {
  const dir = portRoot(port, root);
  return {
    id: String(port),
    port: Number(port),
    dir,
    projectsFile: path.join(dir, 'projects.json'),
    projectsDataDir: path.join(dir, 'projects'),
    workflowsFile: path.join(dir, 'workflows.json'),
    workflowsDir: path.join(dir, 'workflows'),
    workflowsTimerDir: path.join(dir, 'workflows_timer'),
    workflowExtraDirsFile: path.join(dir, 'workflow-extra-dirs.json'),
    shareWorkflowDir: path.join(dir, 'share_workflow'),
    schedulerDir: path.join(dir, 'scheduler'),
    collabDir: path.join(dir, 'collab'),
    statsCacheDir: path.join(dir, 'cache', 'collaboration'),
    statsFile: path.join(dir, 'cache', 'collaboration', 'stats.txt'),
    identityFile: path.join(dir, 'collab', 'identity.json'),
    storeFile: path.join(dir, 'collab', 'collab.json'),
    uploadDir: path.join(dir, 'upload'),
    downloadDir: path.join(dir, 'download'),
    downloadsDir: path.join(dir, 'downloads'),
    relayPluginsDir: path.join(dir, 'downloads', 'relay-plugins'),
    historyFile: path.join(dir, 'message-history.jsonc'),
    inputStatsFile: path.join(dir, 'input-stats.json'),
    sessionProjectsFile: path.join(dir, 'session-projects.json'),
    windowStateFile: path.join(dir, 'window-state.json'),
    sessionsFile: path.join(dir, 'sessions.json'),
    sessionLogsDir: path.join(dir, 'session-logs'),
    usagePeersFile: path.join(dir, 'usage-peers.json'),
    usageReportFile: path.join(dir, 'usage-report.json'),
    usageProbeFile: path.join(dir, 'usage-probe.json'),
    remoteFile: path.join(dir, 'collab', 'remote.json'),
    serverModeFile: path.join(dir, 'collab', 'server-mode.json'),
    fileAssocFile: path.join(dir, 'file-assoc.json'),
    codeGroupsFile: path.join(dir, 'code-groups.json'),
    codePrefsFile: path.join(dir, 'code-prefs.json'),
    docUpdateFile: path.join(dir, 'doc-update.json'),
    composerPrefsFile: path.join(dir, 'composer-prefs.json'),
    startupPrefsFile: path.join(dir, 'startup-prefs.json'),
    skillsRoot: path.join(dir, 'skills-opencode'),
    toolsDir: path.join(dir, 'tools'),
    postmanDir: path.join(dir, 'tools', 'postman'),
    notepadDir: path.join(dir, 'tools', 'notepad'),
    yamlDir: path.join(dir, 'tools', 'yaml'),
    jsDir: path.join(dir, 'tools', 'js'),
    translateDir: path.join(dir, 'tools', 'translate'),
    markdownDir: path.join(dir, 'tools', 'markdown'),
    navicatDir: path.join(dir, 'tools', 'navicat'),
    proxyDir: path.join(dir, 'proxy'),
    proxyCapturesDir: path.join(dir, 'proxy', 'captures'),
    proxyLogsDir: path.join(dir, 'logs'),
    proxyAccessLogFile: path.join(dir, 'logs', 'proxy-access.log'),
    aiSiteDir: path.join(dir, 'ai-site'),
    aiSiteRunsDir: path.join(dir, 'ai-site', 'runs'),
    demoPluginsDir: path.join(dir, 'demo_plugins'),
    authDir: path.join(dir, 'auth'),
    channelsDir: path.join(dir, 'channels'),
    diskCleanDir: path.join(dir, 'disk-clean'),
  };
}

export function ensurePortDirs(paths) {
  for (const d of [paths.dir, paths.projectsDataDir, paths.schedulerDir, paths.collabDir, paths.statsCacheDir, paths.uploadDir, paths.downloadDir, paths.downloadsDir, paths.workflowsDir, paths.workflowsTimerDir, paths.shareWorkflowDir, paths.skillsRoot, paths.sessionLogsDir, paths.postmanDir, paths.notepadDir, paths.yamlDir, paths.jsDir, paths.translateDir, paths.markdownDir, paths.navicatDir, paths.proxyDir, paths.proxyCapturesDir, paths.proxyLogsDir, paths.aiSiteDir, paths.aiSiteRunsDir, paths.demoPluginsDir, paths.authDir, paths.channelsDir, paths.diskCleanDir]) {
    fs.mkdirSync(d, { recursive: true });
  }
  return paths;
}
