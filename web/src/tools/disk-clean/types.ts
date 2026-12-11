export interface AgentScanOpencodeDir {
  path: string;
  dbBytes: number;
  logBytes: number;
  cacheBytes: number;
  sessions: number | null;
  oldSessions: number | null;
}

export interface AgentScanClaudeDir {
  path: string;
  totalBytes: number;
  oldFiles: number;
  oldSessions: number;
  reclaimBytes: number;
}

export interface AgentScanTool {
  id: 'opencode' | 'claude' | string;
  dirs: Array<AgentScanOpencodeDir | AgentScanClaudeDir>;
  oldSessions: number;
  oldFiles: number;
  reclaimBytes: number;
}

export interface AgentScan {
  days: number;
  cutoffMs: number;
  tools: AgentScanTool[];
  oldSessions: number;
  oldFiles: number;
  reclaimBytes: number;
}

export interface AgentCleanResult {
  status: 'running' | 'done' | 'error';
  removedSessions?: number;
  filesDeleted?: number;
  bytes?: number;
  opencode?: Array<{ path: string; sessions: number; dbBefore: number; dbAfter: number; files: number; fileBytes: number; vacuum: string }>;
  claude?: Array<{ path: string; sessions: number; files: number; fileBytes: number }>;
  error?: string;
}

// —— 系统清理（Windows 系统/应用/浏览器缓存）——
export type DiskGroup = 'system' | 'app' | 'browser' | 'custom';
export type DiskRisk = 'safe' | 'caution' | 'risky';
export type DiskStatus = 'pending' | 'scanning' | 'done' | 'error';

export interface DiskCategory {
  id: string;
  group: DiskGroup;
  risk: DiskRisk;
  defaultChecked: boolean;
  needsAdmin: boolean;
  minAgeDays?: number;
  status: DiskStatus;
  bytes: number;
  files: number;
  truncated: boolean;
  error: string | null;
}

export interface DiskScan {
  id: string;
  startedAt: number;
  categories: DiskCategory[];
}

export interface DiskSettings {
  exclusions: { dirs: string[]; patterns: string[] };
  customDirs: string[];
}

export interface DiskCleanResult {
  status: 'running' | 'done' | 'cancelled' | 'error' | 'interrupted';
  removed?: number;
  bytes?: number;
  skipped?: number;
  failed?: Array<{ path: string; reason: string }>;
  mode?: 'recycle' | 'permanent';
  elevated?: boolean;
  error?: string;
}
