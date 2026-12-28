import { ref } from 'vue';
import type { ToolId } from './tools/catalog';

// 跨组件/跨挂载的「待处理意图」：组件可能因 rail 切换被卸载，一次性事件会丢，故用模块级标记。
export const pendingToolTab = ref<ToolId | null>(null);
export type ProxyTab = 'ai' | 'nginx' | 'static' | 'llm' | 'master' | 'auth';
export const pendingProxyTab = ref<ProxyTab | null>(null);
// 当前选中的代理子页签：与 URL hash 双向同步，刷新/深链可直达
export const activeProxyTab = ref<ProxyTab>('master');
// 定位到 ClientSettings 的「Server 下发的工作流任务」区域（提醒弹窗点「查看」时）
export const pendingWorkflowList = ref<number | null>(null);
export function requestWorkflowList() { pendingWorkflowList.value = Date.now(); }
export function clearWorkflowList() { pendingWorkflowList.value = null; }
export const pendingStartAgent = ref(false);
export const pendingStartAgentName = ref<string | null>(null);

// 在主区以「工具页签」打开（App 监听：切到 explorer + openTool）
export function requestToolTab(id: ToolId) { pendingToolTab.value = id; }
export function clearPendingToolTab() { pendingToolTab.value = null; }

// 打开合并后的「代理」页面并选中子页签（App 切 rail，ProxyHubView 消费）
export function requestProxyTab(tab: ProxyTab) { pendingProxyTab.value = tab; }
export function clearPendingProxyTab() { pendingProxyTab.value = null; }

export function requestStartAgent() { pendingStartAgent.value = true; }
export function clearPendingStartAgent() { pendingStartAgent.value = false; }
export function requestStartAgentNamed(name: string) { pendingStartAgentName.value = name; }
export function clearPendingStartAgentName() { pendingStartAgentName.value = null; }

// 打开设置弹窗并选中指定页签（磁盘清理磁贴点击后直达「清理」页）。
export type SettingsTab = 'general' | 'active' | 'cleanup' | 'about';
export const pendingSettingsTab = ref<SettingsTab | null>(null);
export function requestSettingsTab(tab: SettingsTab) { pendingSettingsTab.value = tab; }
export function clearPendingSettingsTab() { pendingSettingsTab.value = null; }

// 在中心区以「执行页签」打开 AI 工具运行（TerminalView 消费）
export const pendingRun = ref<{ runId: string; label: string } | null>(null);
export function requestRunTab(runId: string, label: string) { pendingRun.value = { runId, label }; }
export function clearPendingRun() { pendingRun.value = null; }

// 敏感信息扫描/磁盘清理等 → 用提示词启动 Agent：App 负责把目录加成项目并选中，TerminalView 负责新开 Agent 并发送或填入提示词
export const pendingAgentRun = ref<{ dir: string; prompt: string; draft?: boolean; workflow?: boolean } | null>(null);
export function requestAgentRun(dir: string, prompt: string, opts: { draft?: boolean; workflow?: boolean } = {}) {
  pendingAgentRun.value = { dir, prompt, draft: !!opts.draft, workflow: !!opts.workflow };
}
export function clearPendingAgentRun() { pendingAgentRun.value = null; }
// 为当前会话创建临时工作流并直接进入工作流状态（如系统清理分析）
export const pendingAgentWorkflow = ref('');
export function requestAgentWorkflow(text: string) { pendingAgentWorkflow.value = text; }
export function clearPendingAgentWorkflow() { pendingAgentWorkflow.value = ''; }
export const pendingAgentPrompt = ref('');
export function requestAgentPrompt(text: string) { pendingAgentPrompt.value = text; }
export function clearPendingAgentPrompt() { pendingAgentPrompt.value = ''; }
// 只把提示词填入 Agent 输入框，等待用户点击发送
export const pendingAgentDraft = ref('');
export function requestAgentDraft(text: string) { pendingAgentDraft.value = text; }
export function clearPendingAgentDraft() { pendingAgentDraft.value = ''; }

// 从任务队列点击会话：工作流加载好后自动开始跑（按 session 绑定）
export const pendingWorkflowRun = ref<{ sessionId: string; workflowId: string; workflowPath: string } | null>(null);
export function requestWorkflowRun(v: { sessionId: string; workflowId?: string; workflowPath?: string }) {
  pendingWorkflowRun.value = { sessionId: String(v.sessionId || ''), workflowId: String(v.workflowId || ''), workflowPath: String(v.workflowPath || '') };
}
export function clearPendingWorkflowRun() { pendingWorkflowRun.value = null; }
