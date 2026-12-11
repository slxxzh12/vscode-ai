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
  currentPath?: string | null;
  currentCategoryId?: string | null;
  runningFiles?: number;
  runningBytes?: number;
  lastProgressAt?: number | null;
  updatedAt?: number;
  cancelled?: boolean;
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
  total?: number;
  totalBytes?: number;
  current?: string;
  updatedAt?: string;
  failed?: Array<{ path: string; reason: string }>;
  mode?: 'recycle' | 'permanent';
  elevated?: boolean;
  error?: string;
}

export interface OpencodeScanDir {
  path: string;
  dbBytes: number;
  logBytes: number;
  cacheBytes: number;
  sessions: number | null;
  oldSessions: number | null;
}

export interface OpencodeScan {
  days: number;
  cutoffMs: number;
  dirs: OpencodeScanDir[];
  totalOldSessions: number;
  totalDbBytes: number;
  totalCacheBytes: number;
}

export interface OpencodeCleanResult {
  status: 'running' | 'done' | 'error';
  removedSessions?: number;
  filesDeleted?: number;
  bytes?: number;
  dirs?: Array<{ path: string; sessions: number; dbBefore: number; dbAfter: number; files: number; fileBytes: number; vacuum: string }>;
  error?: string;
}
