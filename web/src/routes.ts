import { defineAsyncComponent } from 'vue';
import type { HistoryTab, Rail } from './windowState';

// —— URL hash 路由（页签可刷新直达：#rail、#rail/sub、#tools/<id>、#msgsearch）——
export const RAILS: Rail[] = ['explorer', 'stat', 'proxy'];
export const SIDE_TABS: HistoryTab[] = ['messages', 'files', 'tree'];
export const MSGSEARCH_HASH = '#msgsearch';

// 路由级懒加载：每个栏位/大页面单独一个 chunk，首屏只下载当前栏位需要的代码，
// 统计（echarts）、代理页、全屏搜索、更新/安装弹窗等按需加载。
export const RailCodeStats = defineAsyncComponent(() => import('./components/CodeStats.vue'));
export const RailProxyHub = defineAsyncComponent(() => import('./components/ProxyHubView.vue'));
export const ViewHistorySearch = defineAsyncComponent(() => import('./history-search/HistorySearchView.vue'));
export const DialogUpdateCheck = defineAsyncComponent(() => import('./components/UpdateCheckDialog.vue'));
export const DialogSkillsInstall = defineAsyncComponent(() => import('./components/SkillsInstallDialog.vue'));
export const DialogOpencodeInstall = defineAsyncComponent(() => import('./components/OpencodeInstallDialog.vue'));
export const DialogWorkflowAutoRun = defineAsyncComponent(() => import('./collaboration/WorkflowAutoRunDialog.vue'));
export const NoticeWorkflowPending = defineAsyncComponent(() => import('./collaboration/WorkflowPendingNotice.vue'));

export function parseHashSegs(hash: string): string[] {
  try { return decodeURIComponent(String(hash || '').replace(/^#/, '')).split('/').filter(Boolean); }
  catch { return []; }
}

export function hashRailOf(hash: string): Rail | null {
  const r = String(hash || '').replace(/^#\/?/, '').split('/')[0];
  if (r === 'jobs' || r === 'scheduler') return 'stat';
  return (RAILS as string[]).includes(r) ? (r as Rail) : null;
}

export function isSideTab(v: string | undefined): v is HistoryTab {
  return !!v && (SIDE_TABS as string[]).includes(v);
}

export function hashHistoryTabOf(hash: string): HistoryTab | null {
  const [r, sub] = parseHashSegs(hash);
  return (r === 'explorer' || r === 'history') && isSideTab(sub) ? sub : null;
}

export function hashToolOf(hash: string, toolIds: readonly string[]): string | null {
  const [r, sub] = parseHashSegs(hash);
  return r === 'tools' && sub && toolIds.includes(sub) ? sub : null;
}
