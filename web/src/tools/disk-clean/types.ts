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
